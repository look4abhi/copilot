// A small fake of the BRP ver3 API, used by the tests (and handy for trying the UI:
// `node test/mock-brp.js` then `BRP_HOST=http://127.0.0.1:4010 npm start`).

import http from 'node:http';
import { fileURLToPath } from 'node:url';

export function createMockBrp() {
  const state = { classBookings: [], courtBookings: [], logins: 0, tokenSeq: 0, expiredTokens: new Set() };
  const users = { 'me@example.com': { password: 'secret', customerId: 4242 } };
  const tokens = new Map();

  const day = (iso) => iso.slice(0, 10);

  const json = (res, status, data) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data));
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname.replace(/^\/brponline\/api\/ver3/, '');
    let body = '';
    for await (const c of req) body += c;
    body = body ? JSON.parse(body) : {};

    if (req.method === 'POST' && p === '/auth/login') {
      const u = users[body.username];
      if (!u || u.password !== body.password) return json(res, 401, { errorCode: 'INVALID_CREDENTIALS' });
      state.logins++;
      const t = `tok${++state.tokenSeq}`;
      tokens.set(t, u.customerId);
      return json(res, 200, { username: body.username, access_token: t, refresh_token: `r-${t}`, expires_in: 3600, token_type: 'Bearer' });
    }
    if (req.method === 'GET' && p === '/auth/whoami') {
      const t = (req.headers.authorization || '').replace('Bearer ', '');
      if (!tokens.has(t) || state.expiredTokens.has(t)) return json(res, 401, {});
      return json(res, 200, { id: tokens.get(t), firstName: 'Test' });
    }
    if (req.method === 'POST' && p === '/auth/refresh') {
      const old = String(body.refresh_token || '').replace(/^r-/, '');
      if (!tokens.has(old)) return json(res, 401, {});
      const t = `tok${++state.tokenSeq}`;
      tokens.set(t, tokens.get(old));
      return json(res, 200, { access_token: t, refresh_token: `r-${t}`, expires_in: 3600 });
    }

    const t = (req.headers.authorization || '').replace('Bearer ', '');
    if (!tokens.has(t) || state.expiredTokens.has(t)) return json(res, 401, { errorCode: 'UNAUTHORIZED' });
    const cid = tokens.get(t);

    let m;
    if (req.method === 'GET' && p === '/businessunits') {
      return json(res, 200, [{ id: 1, name: 'Enskede Rackethall' }, { id: 2, name: 'Other place' }]);
    }
    if (req.method === 'GET' && (m = p.match(/^\/businessunits\/(\d+)\/groupactivities$/))) {
      const d = day(url.searchParams.get('period.start') || '');
      const d2 = new Date(new Date(url.searchParams.get('period.start')).getTime() + 12 * 3600e3).toISOString().slice(0, 10);
      return json(res, 200, [
        { id: 900, name: 'Padel nybörjare', duration: { start: `${d2}T17:00:00.000Z`, end: `${d2}T18:00:00.000Z` },
          slots: { total: 8, reservedTotal: 3, leftToBook: 5 }, locations: [{ name: 'Bana 1' }], instructors: [{ name: 'Anna' }], bookableEarliest: '2000-01-01T00:00:00Z' },
        { id: 901, name: 'Squash drop-in', duration: { start: `${d2}T18:00:00.000Z`, end: `${d2}T19:00:00.000Z` },
          slots: { total: 4, leftToBook: 0 } },
      ].filter(() => d));
    }
    if (req.method === 'GET' && (m = p.match(/^\/businessunits\/(\d+)\/products\/services$/))) {
      return json(res, 200, [{ id: 10, name: 'Badminton 60 min' }, { id: 11, name: 'Tennis 60 min' }]);
    }
    if (req.method === 'GET' && (m = p.match(/^\/businessunits\/(\d+)\/services\/(\d+)\/slots$/))) {
      const service = Number(m[2]);
      const start = new Date(url.searchParams.get('period.start'));
      const out = [];
      for (const [h, court] of [[17, 1], [18, 1], [18, 2], [19, 3]]) {
        // 17:00 UTC = 18:00 Stockholm (winter)
        const s = new Date(start.getTime() + h * 3600e3);
        const e = new Date(s.getTime() + 3600e3);
        const id = `${service}-${court}-${s.toISOString()}`;
        const taken = state.courtBookings.some((b) => b.slot === id) || (h === 18 && court === 1);
        out.push({ id, resource: { id: court, name: `Bana ${court}` }, duration: { start: s.toISOString(), end: e.toISOString() }, available: !taken, price: { amount: 220 } });
      }
      return json(res, 200, out);
    }
    if ((m = p.match(/^\/customers\/(\d+)\/bookings\/(groupactivities|services)(?:\/(\w+))?$/))) {
      if (Number(m[1]) !== cid) return json(res, 403, { errorCode: 'FORBIDDEN' });
      const list = m[2] === 'services' ? state.courtBookings : state.classBookings;
      if (req.method === 'GET') return json(res, 200, list);
      if (req.method === 'POST') {
        const b = { id: list.length + 1, ...body, name: m[2] === 'services' ? 'Court booking' : 'Class booking', duration: { start: body.start || '2026-12-01T17:00:00Z' } };
        list.push(b);
        return json(res, 201, b);
      }
      if (req.method === 'DELETE') {
        const i = list.findIndex((b) => String(b.id) === m[3]);
        if (i === -1) return json(res, 404, {});
        list.splice(i, 1);
        return json(res, 200, {});
      }
    }
    json(res, 404, { errorCode: 'NOT_FOUND', path: p });
  });

  return { server, state };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { server } = createMockBrp();
  server.listen(4010, '127.0.0.1', () => console.log('Mock BRP on http://127.0.0.1:4010 (login me@example.com / secret)'));
}
