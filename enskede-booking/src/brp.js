// Client for the BRP Systems customer API ("brponline", API ver3) used by
// Enskede Rackethall's Go Active! app and web booking
// (https://enskederackethall.goactivebooking.com). Log in with the same
// e-mail and password as in Go Active!.
//
// The endpoints below are the ones the facility's own web booking calls
// (read from its JavaScript), checked against the live API where that is
// possible without logging in (facilities, services, courts, free times).

import { stockholmDay } from './time.js';

export const ENSKEDE = {
  host: 'enskederackethall.brpsystems.com',
  webBase: 'https://enskederackethall.goactivebooking.com',
  businessUnit: 1,
};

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

const first = (...vals) => vals.find((v) => v !== undefined && v !== null && v !== '');
const asList = (d) => (Array.isArray(d) ? d : Array.isArray(d?.items) ? d.items : []);
const qs = (params) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
};

/** BRP prices are in öre: {amount: 23000, currency: 'SEK'} → 230. */
export const priceKr = (p) => (p && typeof p.amount === 'number' ? p.amount / 100 : null);

/** "Bana 3" and "Bana 03" are the same court. */
export function sameCourt(name, wanted) {
  const n = String(name).toLowerCase();
  const w = String(wanted).toLowerCase().trim();
  const nd = n.match(/\d+/);
  const wd = w.match(/\d+/);
  if (wd && nd && /^\D*\d+\D*$/.test(w)) {
    return Number(nd[0]) === Number(wd[0]) && n.replace(/\d+/g, '').trim().startsWith(w.replace(/\d+/g, '').trim());
  }
  return n.includes(w);
}

/** Services named ":Badminton kväll/helg 60 min" → "Badminton kväll/helg 60 min". */
const cleanName = (s) => String(s ?? '').replace(/^[:\s]+/, '').trim();

export function normaliseClass(a) {
  const slots = a.slots || {};
  const left = first(slots.leftToBook, a.leftToBook);
  return {
    kind: 'class',
    id: a.id,
    name: first(a.name, a.groupActivityProduct?.name, 'Class'),
    start: a.duration?.start,
    end: a.duration?.end,
    location: (a.locations || []).map((l) => l.name).join(', '),
    instructor: (a.instructors || []).map((i) => i.name).join(', '),
    left: left ?? null,
    total: slots.total ?? null,
    bookableEarliest: a.bookableEarliest ?? null,
    bookableLatest: a.bookableLatest ?? null,
    cancelled: !!a.cancelled,
    bookable: !a.cancelled && (left === null || left === undefined || left > 0),
  };
}

/**
 * A "suggestion" is one start time with the courts free at that time.
 * Expand it into one slot per court so each can be booked on its own.
 */
export function expandSuggestions(suggestions, service) {
  const out = [];
  for (const s of suggestions) {
    for (const r of s.selectableResources || []) {
      out.push({
        kind: 'court',
        id: `${service.id}:${r.id}:${s.duration.start}`,
        service: service.id,
        serviceName: service.name,
        resource: r.id,
        name: r.name,
        start: s.duration.start,
        end: s.duration.end,
        price: priceKr(s.price),
        bookable: true,
      });
    }
  }
  return out.sort((a, b) => a.start.localeCompare(b.start) || a.name.localeCompare(b.name, 'sv', { numeric: true }));
}

export class BrpClient {
  /**
   * @param {object} [opts]
   * @param {string} [opts.host]    BRP host, default enskederackethall.brpsystems.com (a full URL also works)
   * @param {string} [opts.webBase] Go Active web booking origin, used as the return page after paying
   * @param {Function} [opts.fetch]
   */
  constructor({ host = ENSKEDE.host, webBase = ENSKEDE.webBase, fetch: fetchImpl = globalThis.fetch } = {}) {
    this.origin = /^https?:\/\//.test(host) ? host.replace(/\/+$/, '') : `https://${host}`;
    this.api = `${this.origin}/brponline/api/ver3`;
    this.webBase = webBase.replace(/\/+$/, '');
    this.fetch = fetchImpl;
    this.token = null;
    this.refreshToken = null;
    this.tokenExpires = 0;
    this.customerId = null;
    this.customer = null;
    this.username = null;
    this.creds = null;
  }

  get loggedIn() {
    return !!this.token;
  }

  async request(method, path, { body, auth = true, retry = true, headers: extra = {}, url } = {}) {
    if (auth && this.token && Date.now() > this.tokenExpires - 30e3) await this.renew().catch(() => {});
    const headers = { Accept: 'application/json', ...extra };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (auth && this.token) headers.Authorization = `Bearer ${this.token}`;

    const res = await this.fetch(url || this.api + (path.startsWith('/') ? path : `/${path}`), {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data = text;
    try { data = text ? JSON.parse(text) : null; } catch { /* keep text */ }

    if (res.status === 401 && auth && retry && (this.refreshToken || this.creds)) {
      if (headers.Authorization === `Bearer ${this.token}`) await this.renew(); // else already renewed meanwhile
      return this.request(method, path, { body, auth, retry: false, headers: extra, url });
    }
    if (!res.ok) {
      const code = data && typeof data === 'object' ? first(data.errorCode, data.code, data.message, data.error) : null;
      throw new BrpError(`${method} ${path} → ${res.status} ${code || res.statusText}`, { status: res.status, body: data, method, path });
    }
    return data;
  }

  setTokens(data) {
    this.token = data.access_token;
    if (!this.token) throw new BrpError('Login response had no access token', { body: data });
    this.refreshToken = first(data.refresh_token, this.refreshToken) ?? null;
    this.tokenExpires = Date.now() + Number(data.expires_in || 3600) * 1000;
  }

  /** remember: keep the credentials in memory so an expired session can be renewed (auto-booking). */
  async login(username, password, { remember = false } = {}) {
    const data = await this.request('POST', '/auth/login', { body: { username, password }, auth: false });
    this.setTokens(data);
    // BRP returns the customer id in "username".
    this.customerId = Number.parseInt(data.username, 10) || null;
    this.username = username;
    this.creds = remember ? { username, password } : null;
    if (this.customerId) {
      try { this.customer = await this.request('GET', `/customers/${this.customerId}`); } catch { this.customer = null; }
    }
    return { username, customerId: this.customerId, name: this.customer ? `${this.customer.firstName ?? ''} ${this.customer.lastName ?? ''}`.trim() : null };
  }

  async refresh() {
    if (!this.refreshToken) throw new BrpError('No refresh token');
    const data = await this.request('POST', '', {
      auth: false,
      retry: false,
      url: `${this.origin}/brponline/oauth/access_token${qs({ grant_type: 'refresh_token', refresh_token: this.refreshToken })}`,
    });
    this.setTokens(data);
  }

  /** Get a fresh token. Concurrent callers share one renewal. */
  renew() {
    this.renewing ??= (async () => {
      try {
        await this.refresh();
      } catch (e) {
        if (!this.creds) throw e;
        await this.login(this.creds.username, this.creds.password, { remember: true });
      }
    })().finally(() => { this.renewing = null; });
    return this.renewing;
  }

  logout() {
    this.token = this.refreshToken = this.customerId = this.customer = this.username = this.creds = null;
  }

  requireCustomer() {
    if (!this.customerId) throw new BrpError('Not logged in');
  }

  // ---- Facilities (public) ----
  async businessUnits() {
    return asList(await this.request('GET', '/businessunits', { auth: false })).map((b) => ({ id: b.id, name: b.name }));
  }

  // ---- Courts (public listing) ----
  async courtServices(businessUnit) {
    const list = asList(await this.request('GET', `/products/services${qs({ businessUnit })}`, { auth: false }));
    return list
      .filter((s) => s.mainResourceRequirement) // bookable on a court
      .map((s) => ({ id: s.id, name: cleanName(s.name), minutes: s.time ?? null, price: priceKr(s.price) }))
      .sort((a, b) => a.name.localeCompare(b.name, 'sv'));
  }

  async courts(service, businessUnit) {
    const groups = asList(await this.request('GET', `/products/services/${service}/resources${qs({ businessUnit })}`, { auth: false }));
    return groups.flatMap((g) => (g.resources || []).map((r) => ({ id: r.id, name: r.name })));
  }

  /** Free court times for a Stockholm date. Only free times are returned by BRP. */
  async courtSlots(businessUnit, service, date, serviceName = '') {
    const { start, end } = stockholmDay(date);
    const path = `/products/services/${service}/suggestions${qs({
      businessUnit, 'period.start': start.toISOString(), 'period.end': end.toISOString(), renderPrice: 'true',
    })}`;
    // With a login BRP can show member prices; without, the public price.
    const data = await this.request('GET', path, { auth: this.loggedIn });
    return expandSuggestions(asList(data), { id: Number(service), name: serviceName });
  }

  /**
   * Book a court. Enskede requires online payment for courts, so this reserves the
   * court in an order and returns BRP's payment link. The booking is final once paid
   * (or immediately, if nothing is left to pay, e.g. covered by a value card/membership).
   */
  async bookCourt(slot, businessUnit) {
    this.requireCustomer();
    let order = await this.request('POST', '/orders', {
      body: { businessUnit: Number(businessUnit), customer: this.customerId, customerType: this.customer?.customerType?.id || 1 },
    });
    const keyHeaders = order.orderKey ? { 'BRP-ORDER-KEY': order.orderKey } : {};
    try {
      await this.request('POST', `/orders/${order.id}/items/services`, {
        body: { serviceProduct: Number(slot.service), start: slot.start, resource: Number(slot.resource), quantity: 1 },
        headers: keyHeaders,
      });
      order = await this.request('GET', `/orders/${order.id}`, { headers: keyHeaders });
      const left = priceKr(order.leftToPay) ?? 0;
      const returnUrl = `${this.webBase}/payment-receipt`;
      const link = left === 0
        ? await this.request('POST', '/services/generatelink/confirmorder', { body: { order: order.id, returnUrl } })
        : await this.request('POST', '/services/generatelink/payment', { body: { order: order.id, returnUrl } });
      return {
        orderId: order.id,
        leftToPay: left,
        url: link?.url ?? null,
        status: left === 0 ? 'confirm' : 'payment-required',
        court: slot.name,
        start: slot.start,
      };
    } catch (e) {
      // Don't leave a half-built order holding the court.
      await this.request('DELETE', `/orders/${order.id}`, { headers: keyHeaders }).catch(() => {});
      throw e;
    }
  }

  /** Drop an unpaid order, releasing its court. */
  cancelOrder(orderId) {
    return this.request('DELETE', `/orders/${orderId}`);
  }

  // ---- Classes ----
  async classes(businessUnit, date) {
    const { start, end } = stockholmDay(date);
    const path = `/businessunits/${businessUnit}/groupactivities${qs({
      'period.start': start.toISOString(), 'period.end': end.toISOString(), customer: this.customerId ?? undefined,
    })}`;
    const data = await this.request('GET', path, { auth: this.loggedIn });
    return asList(data).map(normaliseClass).sort((a, b) => String(a.start).localeCompare(String(b.start)));
  }

  async bookClass(id) {
    this.requireCustomer();
    return this.request('POST', `/customers/${this.customerId}/bookings/groupactivities`, {
      body: { groupActivity: Number(id), allowWaitingList: false },
    });
  }

  // ---- My bookings ----
  async bookings() {
    this.requireCustomer();
    const [classes, courts] = await Promise.all([
      this.request('GET', `/customers/${this.customerId}/bookings/groupactivities`),
      this.request('GET', `/customers/${this.customerId}/bookings/services`),
    ]);
    const out = [];
    for (const b of asList(classes)) {
      const a = b.groupActivity || {};
      out.push({ kind: 'class', id: b.id, bookingType: b.type, name: first(a.name, b.name, 'Class'),
        start: first(b.duration?.start, a.duration?.start), end: first(b.duration?.end, a.duration?.end) });
    }
    for (const b of asList(courts)) {
      const res = (b.resources || []).map((r) => r.name).join(', ') || b.resource?.name;
      out.push({ kind: 'court', id: b.id, name: [cleanName(first(b.service?.name, b.serviceProduct?.name, b.name, 'Court')), res].filter(Boolean).join(' · '),
        start: first(b.duration?.start, b.start), end: first(b.duration?.end, b.end) });
    }
    return out.sort((a, b) => String(a.start).localeCompare(String(b.start)));
  }

  cancel(kind, bookingId, { bookingType } = {}) {
    this.requireCustomer();
    if (kind === 'court') {
      return this.request('DELETE', `/customers/${this.customerId}/bookings/services/${bookingId}${qs({ tryToRefund: true })}`);
    }
    return this.request('DELETE', `/customers/${this.customerId}/bookings/groupactivities/${bookingId}${qs({ bookingType })}`);
  }

  /** Call any ver3 path, for exploring (Advanced tab). */
  raw(method, path, body) {
    return this.request(String(method).toUpperCase(), path, { body, auth: this.loggedIn });
  }
}
