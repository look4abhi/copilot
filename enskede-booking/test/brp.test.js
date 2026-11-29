import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMockBrp } from './mock-brp.js';
import { BrpClient, sameCourt, expandSuggestions } from '../src/brp.js';
import { AutoBooker, pickCandidate, upcomingDates } from '../src/autobook.js';
import { findApiHosts, findBookingSites } from '../src/discover.js';
import { stockholmDay, stockholmTime, localParts } from '../src/time.js';

async function withMock(fn) {
  const { server, state } = createMockBrp();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const host = `http://127.0.0.1:${server.address().port}`;
  try { await fn({ host, state }); } finally { server.close(); }
}

test('Stockholm time helpers handle winter, summer and DST days', () => {
  assert.equal(stockholmTime('2026-12-01', '19:00').toISOString(), '2026-12-01T18:00:00.000Z');
  assert.equal(stockholmTime('2026-07-01', '19:00').toISOString(), '2026-07-01T17:00:00.000Z');
  const { start, end } = stockholmDay('2026-03-29'); // 23-hour day
  assert.equal(start.toISOString(), '2026-03-28T23:00:00.000Z');
  assert.equal(end.toISOString(), '2026-03-29T22:00:00.000Z');
  assert.equal(localParts(new Date('2026-12-01T18:00:00Z')).weekday, 2); // Tuesday
});

test('discovery reads Enskede website and Go Active page', () => {
  assert.deepEqual(findBookingSites('<a href="https://enskederackethall.goactivebooking.com/book-service/931?facility=1">'),
    ['https://enskederackethall.goactivebooking.com']);
  assert.deepEqual(findApiHosts('document.goactivebooking = {"api3Url":"https://enskederackethall.brpsystems.com/brponline","appId":410}'),
    ['enskederackethall.brpsystems.com']);
});

test('court names match with or without leading zero', () => {
  assert.ok(sameCourt('Bana 03', 'Bana 3'));
  assert.ok(sameCourt('Bana 03', '3'));
  assert.ok(!sameCourt('Bana 13', 'Bana 3'));
  assert.ok(sameCourt('Bana 13', 'bana 13'));
});

test('suggestions expand into one slot per free court, price in kronor', () => {
  const slots = expandSuggestions([{ duration: { start: '2026-12-01T18:00:00.000Z', end: '2026-12-01T19:00:00.000Z' }, price: { amount: 23000 }, selectableResources: [{ id: 9, name: 'Bana 05' }, { id: 8, name: 'Bana 04' }] }], { id: 723, name: 'Badminton' });
  assert.deepEqual(slots.map((s) => [s.name, s.resource, s.price]), [['Bana 04', 8, 230], ['Bana 05', 9, 230]]);
});

test('public listing works without login', () => withMock(async ({ host }) => {
  const c = new BrpClient({ host });
  assert.equal((await c.businessUnits())[0].name, 'Enskede Rackethall');
  const services = await c.courtServices(1);
  assert.deepEqual(services.map((s) => s.name), ['Badminton kväll/helg 60 min', 'Tennis Kväll/Helg Hardcourt 60 min']);
  assert.equal(services[0].price, 230);
  assert.equal((await c.courts(723, 1)).length, 3);
  const slots = await c.courtSlots(1, 723, '2026-12-01', 'Badminton');
  assert.equal(slots.length, 11); // 4 hours × 3 courts, minus Bana 03 at 18:00
  assert.equal(localParts(new Date(slots[0].start)).time, '16:00');
}));

test('login uses "username" as customer id; book court → payment link; cancel', () => withMock(async ({ host, state }) => {
  const c = new BrpClient({ host, webBase: 'https://enskederackethall.goactivebooking.com' });
  await assert.rejects(c.login('me@example.com', 'wrong'), /401/);
  const who = await c.login('me@example.com', 'secret');
  assert.equal(who.customerId, 4242);
  assert.equal(who.name, 'Test Person');

  const [slot] = await c.courtSlots(1, 723, '2026-12-01');
  const order = await c.bookCourt(slot, 1);
  assert.equal(order.status, 'payment-required');
  assert.equal(order.leftToPay, 230);
  assert.match(order.url, /^https:\/\/pay\.example\/\d+\?return=https%3A%2F%2Fenskederackethall\.goactivebooking\.com%2Fpayment-receipt$/);
  assert.equal(state.orders.get(order.orderId).customerType, 3);
  // The court is held while the order is open
  assert.ok(!(await c.courtSlots(1, 723, '2026-12-01')).some((s) => s.resource === slot.resource && s.start === slot.start));

  // Booking the same court again fails cleanly and leaves no stray order behind
  const before = state.orders.size;
  await assert.rejects(c.bookCourt(slot, 1), /409/);
  assert.equal(state.orders.size, before);

  // Releasing an unpaid order frees the court
  await c.cancelOrder(order.orderId);
  assert.ok((await c.courtSlots(1, 723, '2026-12-01')).some((s) => s.resource === slot.resource && s.start === slot.start));

  // Pay → booking shows up → cancel it
  const o2 = await c.bookCourt(slot, 1);
  state.pay(o2.orderId);
  await c.bookClass(900);
  const mine = await c.bookings();
  assert.deepEqual(mine.map((b) => b.kind).sort(), ['class', 'court']);
  assert.match(mine.find((b) => b.kind === 'court').name, /Badminton kväll\/helg 60 min · Bana 03/);
  await c.cancel('court', mine.find((b) => b.kind === 'court').id);
  assert.equal(state.courtBookings.length, 0);
}));

test('refreshes tokens via /oauth/access_token, falls back to re-login', () => withMock(async ({ host, state }) => {
  const c = new BrpClient({ host });
  await c.login('me@example.com', 'secret', { remember: true });
  state.expired.add(c.token);
  await c.bookings();
  assert.equal(state.refreshCalls.length, 1);
  assert.equal(state.refreshCalls[0].grant_type, 'refresh_token');

  c.refreshToken = 'r-bogus';
  state.expired.add(c.token);
  await c.bookings();
  assert.equal(state.logins, 2);
}));

test('pickCandidate respects time, text and court preference', () => {
  const now = new Date('2026-11-28T12:00:00Z');
  const mk = (name, start, bookable = true) => ({ name, start, bookable, serviceName: 'Badminton' });
  const items = [
    mk('Bana 01', '2026-12-01T18:00:00Z'),
    mk('Bana 03', '2026-12-01T18:00:00Z'),
    mk('Bana 04', '2026-12-01T18:00:00Z', false),
    mk('Bana 02', '2026-12-01T17:00:00Z'),
  ];
  const rule = { type: 'court', time: '19:00', match: 'badminton', courts: ['Bana 4', 'Bana 3'] };
  assert.equal(pickCandidate(rule, items, now).name, 'Bana 03');
  assert.equal(pickCandidate({ ...rule, courts: [] }, items, now).name, 'Bana 01');
  assert.equal(pickCandidate({ ...rule, time: '21:00' }, items, now), null);
  assert.equal(pickCandidate({ ...rule, courts: ['Bana 9'], onlyPreferred: true }, items, now), null);
});

test('upcomingDates only returns the rule weekday', () => {
  assert.deepEqual(upcomingDates({ weekday: 2, daysAhead: 14 }, new Date('2026-11-28T12:00:00Z')), ['2026-12-01', '2026-12-08']);
});

test('auto-booker reserves once per date and reports the payment link', () => withMock(async ({ host, state }) => {
  const c = new BrpClient({ host });
  await c.login('me@example.com', 'secret');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'enskede-'));
  const cfg = { businessUnit: 1, autobook: [{ name: 'Tue badminton', type: 'court', weekday: 2, time: '19:00', match: 'badminton', courts: ['Bana 5'], daysAhead: 7 }] };
  const seen = [];
  const ab = new AutoBooker({ getClient: () => c, getConfig: () => cfg, stateFile: path.join(dir, 's.json'), log: () => {}, onBooked: (x) => seen.push(x) });
  const now = new Date('2026-11-28T12:00:00Z');

  let r = await ab.runOnce(now);
  assert.equal(r.length, 1);
  assert.equal(r[0].pick.name, 'Bana 05');
  assert.equal(localParts(new Date(r[0].pick.start)).time, '19:00');
  assert.equal(r[0].order.status, 'payment-required');
  assert.match(ab.history[0].message, /Reserved Bana 05 19:00 – pay 230 kr/);
  assert.ok(ab.history[0].url);
  assert.equal(seen.length, 1);
  assert.equal(state.orders.size, 1);

  r = await ab.runOnce(now);
  assert.equal(r.length, 0); // not again for the same Tuesday
  assert.ok(JSON.parse(fs.readFileSync(path.join(dir, 's.json'), 'utf8'))['Tue badminton|2026-12-01'].url);

  cfg.dryRun = true;
  cfg.autobook[0] = { ...cfg.autobook[0], name: 'Other', time: '17:00' };
  r = await ab.runOnce(now);
  assert.equal(r[0].dryRun, true);
  assert.equal(state.orders.size, 1);
}));
