// Client for the BRP Systems customer API ("brponline", API ver3).
// This is the same API the Go Active! app and the facility's web booking use,
// so it takes the same e-mail/password you log in to Go Active! with.

import { stockholmDay } from './time.js';

export class BrpError extends Error {
  constructor(message, { status, body, method, path } = {}) {
    super(message);
    this.name = 'BrpError';
    this.status = status;
    this.body = body;
    this.method = method;
    this.path = path;
  }
}

/** Default endpoint templates. Everything is overridable in config.json → "endpoints". */
export const DEFAULT_ENDPOINTS = {
  basePath: '/brponline/api/ver3',
  login: 'POST /auth/login',
  refresh: 'POST /auth/refresh',
  // Tried in order after login when the login response doesn't name the customer.
  whoami: ['GET /auth/whoami', 'GET /customers/me'],
  businessUnits: 'GET /businessunits',

  // Classes / group activities (well established in ver3).
  classes: 'GET /businessunits/{businessUnit}/groupactivities?period.start={start}&period.end={end}',
  bookClass: 'POST /customers/{customerId}/bookings/groupactivities',
  bookClassBody: { groupActivity: '{id}', allowWaitingList: false },
  classBookings: 'GET /customers/{customerId}/bookings/groupactivities',
  cancelClass: 'DELETE /customers/{customerId}/bookings/groupactivities/{bookingId}',

  // Courts (resource bookings). These vary between BRP versions and set-ups:
  // run "Probe endpoints" in the app, then adjust these in config.json if needed.
  courtServices: 'GET /businessunits/{businessUnit}/products/services',
  courtSlots: 'GET /businessunits/{businessUnit}/services/{service}/slots?period.start={start}&period.end={end}',
  bookCourt: 'POST /customers/{customerId}/bookings/services',
  bookCourtBody: { service: '{service}', resource: '{resource}', start: '{start}', end: '{end}', slot: '{id}' },
  courtBookings: 'GET /customers/{customerId}/bookings/services',
  cancelCourt: 'DELETE /customers/{customerId}/bookings/services/{bookingId}',
};

/** Candidate court endpoints, used by probe() to find what this facility exposes. */
export const COURT_PROBES = [
  '/businessunits/{businessUnit}/products/services',
  '/businessunits/{businessUnit}/services',
  '/businessunits/{businessUnit}/resources',
  '/businessunits/{businessUnit}/bookableresources',
  '/businessunits/{businessUnit}/resourcegroups',
  '/businessunits/{businessUnit}/activitycategories',
  '/businessunits/{businessUnit}/products/groupactivities',
  '/customers/{customerId}/bookings',
  '/customers/{customerId}/bookings/services',
  '/customers/{customerId}/bookings/resources',
];

function fill(template, vars) {
  return template.replace(/\{(\w+)\}/g, (_, k) => {
    if (vars[k] === undefined || vars[k] === null) throw new Error(`Missing value for {${k}} in "${template}"`);
    return encodeURIComponent(String(vars[k]));
  });
}

function fillBody(body, vars) {
  if (body === null || body === undefined) return body;
  if (typeof body === 'string') {
    const whole = body.match(/^\{(\w+)\}$/);
    if (whole) return vars[whole[1]] ?? undefined; // keep type (numbers stay numbers)
    return body.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ''));
  }
  if (Array.isArray(body)) return body.map((b) => fillBody(b, vars));
  if (typeof body === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(body)) {
      const f = fillBody(v, vars);
      if (f !== undefined && f !== '') out[k] = f;
    }
    return out;
  }
  return body;
}

function splitSpec(spec) {
  const m = String(spec).trim().match(/^(GET|POST|PUT|PATCH|DELETE)\s+(\S+)$/i);
  return m ? { method: m[1].toUpperCase(), path: m[2] } : { method: 'GET', path: String(spec).trim() };
}

function decodeJwt(token) {
  try {
    const part = token.split('.')[1];
    return JSON.parse(Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
  } catch {
    return null;
  }
}

function pickCustomerId(obj) {
  if (!obj || typeof obj !== 'object') return null;
  for (const k of ['customerId', 'customer_id', 'cid', 'customerNumber']) {
    if (obj[k] !== undefined && obj[k] !== null && obj[k] !== '') return obj[k];
  }
  if (obj.customer && typeof obj.customer === 'object') return pickCustomerId(obj.customer) ?? obj.customer.id ?? null;
  if (typeof obj.customer === 'number' || typeof obj.customer === 'string') return obj.customer;
  if (obj.id !== undefined && /^\d+$/.test(String(obj.id))) return obj.id;
  if (obj.sub !== undefined && /^\d+$/.test(String(obj.sub))) return obj.sub;
  return null;
}

const first = (...vals) => vals.find((v) => v !== undefined && v !== null && v !== '');

/** Normalise a group activity (class) from BRP into a flat shape for the UI. */
export function normaliseClass(a) {
  const slots = a.slots || {};
  const left = first(slots.leftToBook, slots.left, a.leftToBook);
  return {
    kind: 'class',
    id: a.id,
    name: first(a.name, a.groupActivityProduct?.name, a.product?.name, 'Class'),
    start: first(a.duration?.start, a.start, a.startTime),
    end: first(a.duration?.end, a.end, a.endTime),
    location: (a.locations || []).map((l) => l.name).join(', ') || first(a.location?.name, a.room?.name, ''),
    instructor: (a.instructors || []).map((i) => i.name).join(', '),
    left: left ?? null,
    total: first(slots.total, a.capacity) ?? null,
    bookableEarliest: first(a.bookableEarliest, a.bookableFrom) ?? null,
    bookableLatest: first(a.bookableLatest, a.bookableTo) ?? null,
    cancelled: !!a.cancelled,
    bookable: !a.cancelled && (left === null || left === undefined || left > 0),
    raw: a,
  };
}

/** Normalise a court slot. Tolerant of the different shapes BRP set-ups return. */
export function normaliseSlot(s, extra = {}) {
  const start = first(s.duration?.start, s.start, s.startTime, s.from, s.begin);
  const end = first(s.duration?.end, s.end, s.endTime, s.to);
  const resource = s.resource || s.bookableResource || s.court || {};
  const available = first(s.available, s.isAvailable, s.bookable, s.free,
    s.status ? /free|available|ledig/i.test(s.status) : undefined, true);
  return {
    kind: 'court',
    id: first(s.id, s.slotId, s.key),
    service: first(extra.service, s.service?.id, s.serviceId, s.product?.id),
    resource: first(resource.id, s.resourceId, s.courtId),
    name: first(resource.name, s.resourceName, s.courtName, s.name, extra.serviceName, 'Court'),
    start,
    end,
    price: first(s.price?.amount, s.price, s.cost) ?? null,
    bookable: !!available,
    raw: s,
  };
}

function asList(data) {
  if (Array.isArray(data)) return data;
  if (data && typeof data === 'object') {
    for (const k of ['items', 'results', 'data', 'slots', 'content', 'list']) {
      if (Array.isArray(data[k])) return data[k];
    }
  }
  return [];
}

export class BrpClient {
  /**
   * @param {object} opts
   * @param {string} opts.host  e.g. "enskede.brpsystems.com" or a full https URL
   * @param {object} [opts.endpoints] overrides for DEFAULT_ENDPOINTS
   * @param {Function} [opts.fetch]
   */
  constructor({ host, endpoints = {}, fetch: fetchImpl = globalThis.fetch } = {}) {
    if (!host) throw new Error('BRP host is required (e.g. "xxxx.brpsystems.com").');
    this.origin = /^https?:\/\//.test(host) ? host.replace(/\/+$/, '') : `https://${host}`;
    this.ep = { ...DEFAULT_ENDPOINTS, ...endpoints };
    this.fetch = fetchImpl;
    this.token = null;
    this.refreshToken = null;
    this.tokenExpires = 0;
    this.customerId = null;
    this.username = null;
  }

  get loggedIn() {
    return !!this.token;
  }

  url(path) {
    return `${this.origin}${this.ep.basePath}${path}`;
  }

  async request(method, path, { body, auth = true, retry = true } = {}) {
    if (auth && this.token && this.refreshToken && Date.now() > this.tokenExpires - 30e3) {
      await this.refresh().catch(() => {});
    }
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (auth && this.token) headers.Authorization = `Bearer ${this.token}`;

    const res = await this.fetch(this.url(path), {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data = text;
    try { data = text ? JSON.parse(text) : null; } catch { /* keep text */ }

    if (res.status === 401 && auth && retry && (this.refreshToken || this.creds)) {
      await this.refresh().catch(async (e) => {
        if (!this.creds) throw e;
        await this.login(this.creds.username, this.creds.password, { remember: true });
      });
      return this.request(method, path, { body, auth, retry: false });
    }
    if (!res.ok) {
      const msg = (data && typeof data === 'object' && (data.errorCode || data.message || data.error)) || res.statusText;
      throw new BrpError(`${method} ${path} → ${res.status} ${msg}`, { status: res.status, body: data, method, path });
    }
    return data;
  }

  async call(specKey, vars = {}, body) {
    const { method, path } = splitSpec(this.ep[specKey]);
    return this.request(method, fill(path, { customerId: this.customerId, ...vars }), { body });
  }

  setTokens(data) {
    this.token = first(data.access_token, data.accessToken, data.token);
    this.refreshToken = first(data.refresh_token, data.refreshToken, this.refreshToken) ?? null;
    const expiresIn = Number(first(data.expires_in, data.expiresIn, 3600));
    this.tokenExpires = Date.now() + expiresIn * 1000;
    if (!this.token) throw new BrpError('Login response had no access token', { body: data });
  }

  /** remember: keep the credentials in memory so an expired session can be renewed (auto-booking). */
  async login(username, password, { remember = false } = {}) {
    const { method, path } = splitSpec(this.ep.login);
    const data = await this.request(method, path, { body: { username, password }, auth: false });
    this.setTokens(data);
    this.username = data.username || username;
    this.creds = remember ? { username, password } : null;
    this.customerId = pickCustomerId(data) ?? pickCustomerId(decodeJwt(this.token));
    if (this.customerId === null) {
      for (const spec of [].concat(this.ep.whoami || [])) {
        const w = splitSpec(spec);
        try {
          this.customerId = pickCustomerId(await this.request(w.method, w.path));
          if (this.customerId !== null) break;
        } catch { /* try next */ }
      }
    }
    return { username: this.username, customerId: this.customerId };
  }

  async refresh() {
    if (!this.refreshToken) throw new BrpError('No refresh token');
    const { method, path } = splitSpec(this.ep.refresh);
    const data = await this.request(method, path, { body: { refresh_token: this.refreshToken }, auth: false, retry: false });
    this.setTokens(data);
  }

  logout() {
    this.token = this.refreshToken = this.customerId = this.username = this.creds = null;
  }

  requireCustomer() {
    if (this.customerId === null) {
      throw new BrpError('Logged in, but could not work out your customer id. Set "customerId" in config.json.');
    }
  }

  // ---- Facilities ----
  async businessUnits() {
    return asList(await this.call('businessUnits')).map((b) => ({ id: b.id, name: b.name, raw: b }));
  }

  // ---- Classes ----
  async classes(businessUnit, date) {
    const { start, end } = stockholmDay(date);
    const data = await this.call('classes', { businessUnit, start: start.toISOString(), end: end.toISOString() });
    return asList(data).map(normaliseClass).sort((a, b) => String(a.start).localeCompare(String(b.start)));
  }

  async bookClass(id) {
    this.requireCustomer();
    return this.call('bookClass', {}, fillBody(this.ep.bookClassBody, { id: Number(id) || id }));
  }

  // ---- Courts ----
  async courtServices(businessUnit) {
    return asList(await this.call('courtServices', { businessUnit })).map((s) => ({ id: s.id, name: s.name, raw: s }));
  }

  async courtSlots(businessUnit, service, date, serviceName) {
    const { start, end } = stockholmDay(date);
    const data = await this.call('courtSlots', { businessUnit, service, date, start: start.toISOString(), end: end.toISOString() });
    return asList(data)
      .map((s) => normaliseSlot(s, { service, serviceName }))
      .sort((a, b) => String(a.start).localeCompare(String(b.start)) || String(a.name).localeCompare(String(b.name)));
  }

  async bookCourt(slot, businessUnit) {
    this.requireCustomer();
    const vars = { businessUnit, id: slot.id, service: slot.service, resource: slot.resource, start: slot.start, end: slot.end };
    return this.call('bookCourt', {}, fillBody(this.ep.bookCourtBody, vars));
  }

  // ---- My bookings ----
  async bookings() {
    this.requireCustomer();
    const out = [];
    for (const [key, kind] of [['classBookings', 'class'], ['courtBookings', 'court']]) {
      try {
        for (const b of asList(await this.call(key))) {
          const act = b.groupActivity || b.service || b.resourceBooking || b;
          out.push({
            kind,
            id: b.id,
            name: first(act.name, b.name, b.resource?.name, kind === 'class' ? 'Class' : 'Court'),
            start: first(b.duration?.start, act.duration?.start, b.start, act.start),
            end: first(b.duration?.end, act.duration?.end, b.end, act.end),
            raw: b,
          });
        }
      } catch (e) {
        if (kind === 'class') throw e; // court listing may simply not exist on this set-up
      }
    }
    return out.sort((a, b) => String(a.start).localeCompare(String(b.start)));
  }

  async cancel(kind, bookingId) {
    this.requireCustomer();
    return this.call(kind === 'court' ? 'cancelCourt' : 'cancelClass', { bookingId });
  }

  // ---- Diagnostics ----
  async probe(businessUnit) {
    const results = [];
    for (const tpl of COURT_PROBES) {
      let path;
      try {
        path = fill(tpl, { businessUnit, customerId: this.customerId });
      } catch {
        results.push({ path: tpl, status: 'skipped (missing value)' });
        continue;
      }
      try {
        const data = await this.request('GET', path);
        const list = asList(data);
        results.push({
          path, status: 200,
          count: Array.isArray(data) || list.length ? list.length : null,
          sample: JSON.stringify(list[0] ?? data)?.slice(0, 400),
        });
      } catch (e) {
        results.push({ path, status: e.status ?? 'error', error: e.message });
      }
    }
    return results;
  }

  raw(method, path, body) {
    return this.request(method.toUpperCase(), path.startsWith('/') ? path : `/${path}`, { body });
  }
}
