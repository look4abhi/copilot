// A fake of the BRP ver3 API, shaped like Enskede Rackethall's real responses.
// Used by the tests; also handy for trying the UI without touching real bookings:
//   node test/mock-brp.js
//   BRP_HOST=http://127.0.0.1:4010 npm start      (log in as me@example.com / secret)

import http from 'node:http';
import { fileURLToPath } from 'node:url';

export function createMockBrp() {
  const state = { orders: new Map(), courtBookings: [], classBookings: [], logins: 0, seq: 0, expired: new Set(), refreshCalls: [] };
  const users = { 'me@example.com': { password: 'secret', customerId: 4242 } };
  const tokens = new Map();

  const services = [
    { id: 723, name: ':Badminton kväll/helg 60 min', time: 60, price: { amount: 23000, currency: 'SEK' }, mainResourceRequirement: { id: 78, label: 'Lokal' } },
    { id: 727, name: ':Tennis Kväll/Helg Hardcourt 60 min', time: 60, price: { amount: 38000, currency: 'SEK' }, mainResourceRequirement: { id: 78, label: 'Lokal' } },
    { id: 9999, name: 'Presentkort', price: { amount: 50000, currency: 'SEK' } }, // not a court
  ];
  const courts = [{ id: 7, name: 'Bana 03' }, { id: 8, name: 'Bana 04' }, { id: 9, name: 'Bana 05' }];

  const json = (res, status, data) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(data === undefined ? '' : JSON.stringify(data));
  };
  const issue = (cid) => {
    const t = `tok${++state.seq}`;
    tokens.set(t, cid);
    return { username: String(cid), access_token: t, refresh_token: `r-${t}`, expires_in: 3600, token_type: 'bearer' };
  };
  const taken = (service, resource, start) =>
    [...state.orders.values()].some((o) => o.serviceItems.some((i) => i.service === service && i.resource === resource && i.start === start))
    || state.courtBookings.some((b) => b.service === service && b.resource === resource && b.start === start);

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    let raw = '';
    for await (const c of req) raw += c;
    const body = raw ? JSON.parse(raw) : {};

    if (req.method === 'POST' && url.pathname === '/brponline/oauth/access_token') {
      state.refreshCalls.push(Object.fromEntries(url.searchParams));
      const old = (url.searchParams.get('refresh_token') || '').replace(/^r-/, '');
      if (url.searchParams.get('grant_type') !== 'refresh_token' || !tokens.has(old)) return json(res, 401, { error: 'invalid_grant' });
      return json(res, 200, issue(tokens.get(old)));
    }

    const p = url.pathname.replace(/^\/brponline\/api\/ver3/, '');
    const q = url.searchParams;
    let m;

    if (req.method === 'POST' && p === '/auth/login') {
      const u = users[body.username];
      if (!u || u.password !== body.password) return json(res, 401);
      state.logins++;
      return json(res, 200, issue(u.customerId));
    }
    // Public endpoints
    if (req.method === 'GET' && p === '/businessunits') return json(res, 200, [{ id: 1, name: 'Enskede Rackethall' }]);
    if (req.method === 'GET' && p === '/products/services') return json(res, 200, services);
    if (req.method === 'GET' && (m = p.match(/^\/products\/services\/(\d+)\/resources$/))) {
      return json(res, 200, [{ resourceRequirement: { id: 78, label: 'Lokal' }, resources: courts }]);
    }
    if (req.method === 'GET' && (m = p.match(/^\/products\/services\/(\d+)\/suggestions$/))) {
      const service = Number(m[1]);
      const dayStart = new Date(q.get('period.start'));
      const out = [];
      for (const h of [16, 17, 18, 19]) { // hours after Stockholm midnight → 16:00…19:00 local
        const s = new Date(dayStart.getTime() + h * 3600e3).toISOString();
        const e = new Date(dayStart.getTime() + (h + 1) * 3600e3).toISOString();
        const free = courts.filter((c) => !taken(service, c.id, s) && !(h === 18 && c.id === 7));
        if (free.length) out.push({ availableSlots: free.length, duration: { start: s, end: e }, price: services.find((x) => x.id === service).price, selectableResources: free.map((c) => ({ ...c, type: 'OTHER' })) });
      }
      return json(res, 200, out);
    }
    if (req.method === 'GET' && (m = p.match(/^\/businessunits\/(\d+)\/groupactivities$/))) {
      const d = new Date(new Date(q.get('period.start')).getTime() + 12 * 3600e3).toISOString().slice(0, 10);
      return json(res, 200, [
        { id: 900, name: 'Padel nybörjare', duration: { start: `${d}T17:00:00.000Z`, end: `${d}T18:00:00.000Z` }, slots: { total: 8, leftToBook: 5 }, locations: [{ name: 'Bana 1' }], instructors: [{ name: 'Anna' }] },
        { id: 901, name: 'Squash drop-in', duration: { start: `${d}T18:00:00.000Z`, end: `${d}T19:00:00.000Z` }, slots: { total: 4, leftToBook: 0 } },
      ]);
    }

    // Authenticated endpoints
    const t = (req.headers.authorization || '').replace(/^Bearer /, '');
    if (!tokens.has(t) || state.expired.has(t)) return json(res, 401, { errorCode: 'UNAUTHORIZED' });
    const cid = tokens.get(t);

    if (req.method === 'GET' && p === `/customers/${cid}`) return json(res, 200, { id: cid, firstName: 'Test', lastName: 'Person', customerType: { id: 3 } });
    if (req.method === 'POST' && p === '/orders') {
      if (body.customer !== cid || body.businessUnit !== 1) return json(res, 400, { errorCode: 'BAD_ORDER' });
      const o = { id: 5000 + state.orders.size + 1, customerType: body.customerType, serviceItems: [], leftToPay: { amount: 0, currency: 'SEK' } };
      state.orders.set(o.id, o);
      return json(res, 201, o);
    }
    if ((m = p.match(/^\/orders\/(\d+)(\/items\/services)?$/))) {
      const o = state.orders.get(Number(m[1]));
      if (!o) return json(res, 404, { errorCode: 'ORDER_NOT_FOUND' });
      if (req.method === 'POST' && m[2]) {
        const svc = services.find((s) => s.id === body.serviceProduct);
        if (!svc || !body.start || !body.resource || body.quantity !== 1) return json(res, 400, { errorCode: 'BAD_ITEM' });
        if (taken(svc.id, body.resource, body.start)) return json(res, 409, { errorCode: 'RESOURCE_NOT_AVAILABLE' });
        o.serviceItems.push({ service: svc.id, resource: body.resource, start: body.start });
        o.leftToPay = { amount: o.leftToPay.amount + svc.price.amount, currency: 'SEK' };
        return json(res, 201, o);
      }
      if (req.method === 'GET' && !m[2]) return json(res, 200, o);
      if (req.method === 'DELETE' && !m[2]) { state.orders.delete(o.id); return json(res, 204); }
    }
    if (req.method === 'POST' && p === '/services/generatelink/payment') return json(res, 200, { url: `https://pay.example/${body.order}?return=${encodeURIComponent(body.returnUrl)}` });
    if (req.method === 'POST' && p === '/services/generatelink/confirmorder') return json(res, 200, { url: `https://confirm.example/${body.order}` });

    if ((m = p.match(/^\/customers\/(\d+)\/bookings\/(groupactivities|services)(?:\/(\d+))?$/))) {
      if (Number(m[1]) !== cid) return json(res, 403, { errorCode: 'FORBIDDEN' });
      const list = m[2] === 'services' ? state.courtBookings : state.classBookings;
      if (req.method === 'GET') return json(res, 200, list);
      if (req.method === 'POST' && m[2] === 'groupactivities') {
        const b = { id: list.length + 1, type: 'ordinary', groupActivity: { id: body.groupActivity, name: 'Padel nybörjare' }, duration: { start: '2026-12-01T17:00:00Z', end: '2026-12-01T18:00:00Z' } };
        list.push(b);
        return json(res, 201, b);
      }
      if (req.method === 'DELETE') {
        const i = list.findIndex((b) => String(b.id) === m[3]);
        if (i === -1) return json(res, 404);
        list.splice(i, 1);
        return json(res, 204);
      }
    }
    json(res, 404, { errorCode: 'NOT_FOUND', path: p });
  });

  /** Simulate the customer paying an order: it becomes a court booking. */
  state.pay = (orderId) => {
    const o = state.orders.get(orderId);
    for (const i of o.serviceItems) {
      state.courtBookings.push({ id: state.courtBookings.length + 100, ...i, service: i.service, serviceProduct: { name: ':Badminton kväll/helg 60 min' }, resources: [courts.find((c) => c.id === i.resource)], duration: { start: i.start, end: new Date(new Date(i.start).getTime() + 3600e3).toISOString() } });
    }
    state.orders.delete(orderId);
  };

  return { server, state };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { server } = createMockBrp();
  server.listen(4010, '127.0.0.1', () => console.log('Mock BRP on http://127.0.0.1:4010 (login me@example.com / secret)'));
}
