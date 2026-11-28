import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMockBrp } from './mock-brp.js';
import { BrpClient } from '../src/brp.js';
import { AutoBooker, pickCandidate, upcomingDates } from '../src/autobook.js';
import { findBrpHosts } from '../src/discover.js';
import { stockholmDay, stockholmTime, localParts } from '../src/time.js';

async function withMock(fn) {
  const { server, state } = createMockBrp();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const host = `http://127.0.0.1:${server.address().port}`;
  try { await fn({ host, state }); } finally { server.close(); }
}

test('Stockholm time helpers handle winter and summer offsets', () => {
  assert.equal(stockholmTime('2026-12-01', '19:00').toISOString(), '2026-12-01T18:00:00.000Z');
  assert.equal(stockholmTime('2026-07-01', '19:00').toISOString(), '2026-07-01T17:00:00.000Z');
  const { start, end } = stockholmDay('2026-03-29'); // DST starts: 23-hour day
  assert.equal(start.toISOString(), '2026-03-28T23:00:00.000Z');
  assert.equal(end.toISOString(), '2026-03-29T22:00:00.000Z');
  assert.equal(localParts(new Date('2026-12-01T18:00:00Z')).weekday, 2); // Tuesday
});

test('finds BRP hosts in website HTML', () => {
  const html = '<a href="https://enskede.brpsystems.com/brponline/index.html#/boka">Boka</a> <a href="https://boka.example.se/brponline/x">';
  assert.deepEqual(findBrpHosts(html), ['enskede.brpsystems.com', 'boka.example.se']);
});

test('login, list, book and cancel courts and classes', () => withMock(async ({ host, state }) => {
  const c = new BrpClient({ host });
  await assert.rejects(c.login('me@example.com', 'wrong'), /401/);
  const who = await c.login('me@example.com', 'secret');
  assert.equal(who.customerId, 4242); // resolved via /auth/whoami

  const units = await c.businessUnits();
  assert.equal(units[0].name, 'Enskede Rackethall');

  const services = await c.courtServices(1);
  assert.equal(services.length, 2);
  const slots = await c.courtSlots(1, 10, '2026-12-01', 'Badminton 60 min');
  assert.equal(slots.length, 4);
  assert.equal(slots.filter((s) => s.bookable).length, 3);
  const free = slots.find((s) => s.bookable);
  assert.equal(free.name, 'Bana 1');
  await c.bookCourt(free, 1);
  assert.equal(state.courtBookings.length, 1);
  assert.equal(state.courtBookings[0].service, 10);
  assert.equal(state.courtBookings[0].resource, 1);
  assert.equal((await c.courtSlots(1, 10, '2026-12-01')).filter((s) => s.bookable).length, 2);

  const classes = await c.classes(1, '2026-12-01');
  assert.equal(classes[0].name, 'Padel nybörjare');
  assert.equal(classes[1].bookable, false);
  await c.bookClass(classes[0].id);
  assert.deepEqual(state.classBookings[0].groupActivity, 900);

  const mine = await c.bookings();
  assert.equal(mine.length, 2);
  await c.cancel('court', mine.find((b) => b.kind === 'court').id);
  assert.equal(state.courtBookings.length, 0);
}));

test('renews an expired session with remembered credentials', () => withMock(async ({ host, state }) => {
  const c = new BrpClient({ host });
  await c.login('me@example.com', 'secret', { remember: true });
  c.refreshToken = null; // e.g. facility doesn't issue refresh tokens
  state.expiredTokens.add(c.token);
  const units = await c.businessUnits();
  assert.equal(units.length, 2);
  assert.equal(state.logins, 2);
}));

test('pickCandidate respects time, text and court preference', () => {
  const now = new Date('2026-11-28T12:00:00Z');
  const mk = (name, start, bookable = true) => ({ name, start, bookable, serviceName: 'Badminton' });
  const items = [
    mk('Bana 1', '2026-12-01T18:00:00Z'),
    mk('Bana 3', '2026-12-01T18:00:00Z'),
    mk('Bana 4', '2026-12-01T18:00:00Z', false),
    mk('Bana 2', '2026-12-01T17:00:00Z'),
  ];
  const rule = { type: 'court', time: '19:00', match: 'badminton', courts: ['Bana 4', 'Bana 3'] };
  assert.equal(pickCandidate(rule, items, now).name, 'Bana 3');
  assert.equal(pickCandidate({ ...rule, courts: [] }, items, now).name, 'Bana 1');
  assert.equal(pickCandidate({ ...rule, time: '21:00' }, items, now), null);
  assert.equal(pickCandidate({ ...rule, courts: ['Bana 9'], onlyPreferred: true }, items, now), null);
});

test('upcomingDates only returns the rule weekday', () => {
  const dates = upcomingDates({ weekday: 2, daysAhead: 14 }, new Date('2026-11-28T12:00:00Z'));
  assert.deepEqual(dates, ['2026-12-01', '2026-12-08']);
});

test('auto-booker books once per date and remembers it', () => withMock(async ({ host, state }) => {
  const c = new BrpClient({ host });
  await c.login('me@example.com', 'secret');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'enskede-'));
  const cfg = {
    businessUnit: 1,
    autobook: [{ name: 'Tue badminton', type: 'court', weekday: 2, time: '19:00', match: 'badminton', courts: ['Bana 3'], daysAhead: 7 }],
  };
  const ab = new AutoBooker({ getClient: () => c, getConfig: () => cfg, stateFile: path.join(dir, 's.json'), log: () => {} });
  const now = new Date('2026-11-28T12:00:00Z');
  let r = await ab.runOnce(now);
  assert.equal(r.length, 1);
  assert.equal(r[0].booked, true);
  assert.equal(r[0].pick.name, 'Bana 3'); // the only 19:00 slot, and preferred
  assert.equal(state.courtBookings.length, 1);

  r = await ab.runOnce(now);
  assert.equal(r.length, 0); // already booked for that Tuesday
  assert.ok(JSON.parse(fs.readFileSync(path.join(dir, 's.json'), 'utf8'))['Tue badminton|2026-12-01']);

  cfg.dryRun = true;
  cfg.autobook[0] = { ...cfg.autobook[0], name: 'Other', time: '17:00' };
  r = await ab.runOnce(now);
  assert.equal(r[0].dryRun, true);
  assert.equal(state.courtBookings.length, 1);
}));
