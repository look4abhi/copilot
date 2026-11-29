// Auto-booking: checks rules on a timer and books the first matching free
// court/class, e.g. "Tuesday 19:00, any badminton court, 7 days ahead".

import fs from 'node:fs';
import path from 'node:path';
import { localParts, stockholmDatePlus } from './time.js';
import { sameCourt } from './brp.js';

/**
 * Rule shape (config.json → "autobook"):
 * {
 *   "name": "Tuesday badminton",
 *   "type": "court" | "class",
 *   "weekday": 2,             // 1 = Monday … 7 = Sunday
 *   "time": "19:00",          // start time, Stockholm
 *   "match": "badminton",     // case-insensitive text in court/class/service name (optional)
 *   "service": 123,           // court service id (court rules; optional if "match" names a service)
 *   "courts": ["Bana 3", "Bana 4"], // preferred courts in order (optional; "Bana 3" matches "Bana 03")
 *   "onlyPreferred": false,   // true: never fall back to other courts
 *   "daysAhead": 14,          // how far ahead to look (default 14)
 *   "enabled": true
 * }
 */

const dateWeekday = (date) => localParts(new Date(`${date}T12:00:00Z`)).weekday;

export function upcomingDates(rule, now = new Date()) {
  const days = rule.daysAhead ?? 14;
  const out = [];
  for (let i = 0; i <= days; i++) {
    const d = stockholmDatePlus(i, now);
    if (!rule.weekday || dateWeekday(d) === Number(rule.weekday)) out.push(d);
  }
  return out;
}

const startTime = (iso) => (iso ? localParts(new Date(iso)).time : null);

/** Pick the best candidate for a rule from normalised slots/classes. */
export function pickCandidate(rule, items, now = new Date()) {
  const text = (rule.match || '').toLowerCase();
  let list = items.filter((x) =>
    x.bookable &&
    x.start && new Date(x.start) > now &&
    (!rule.time || startTime(x.start) === rule.time) &&
    (!text || `${x.name} ${x.location || ''} ${x.serviceName || ''}`.toLowerCase().includes(text)));
  if (rule.type === 'class') {
    list = list.filter((x) => !x.bookableEarliest || new Date(x.bookableEarliest) <= now);
  }
  if (rule.courts?.length) {
    const rank = (x) => {
      const i = rule.courts.findIndex((c) => sameCourt(x.name, c));
      return i === -1 ? Infinity : i;
    };
    const preferred = list.filter((x) => rank(x) !== Infinity).sort((a, b) => rank(a) - rank(b));
    if (preferred.length) return preferred[0];
    if (rule.onlyPreferred) return null;
  }
  return list[0] || null;
}

export class AutoBooker {
  constructor({ getClient, getConfig, stateFile, log = console.log, onBooked }) {
    this.onBooked = onBooked;
    this.getClient = getClient;
    this.getConfig = getConfig;
    this.stateFile = stateFile;
    this.log = log;
    this.history = [];
    this.timer = null;
    this.running = false;
    this.done = this.loadState();
  }

  loadState() {
    try { return JSON.parse(fs.readFileSync(this.stateFile, 'utf8')); } catch { return {}; }
  }

  saveState() {
    fs.mkdirSync(path.dirname(this.stateFile), { recursive: true });
    fs.writeFileSync(this.stateFile, JSON.stringify(this.done, null, 2));
  }

  record(entry) {
    const e = { at: new Date().toISOString(), ...entry };
    this.history.unshift(e);
    this.history.length = Math.min(this.history.length, 100);
    this.log(`[autobook] ${e.rule}: ${e.message}`);
  }

  start(intervalSec) {
    this.stop();
    this.timer = setInterval(() => this.runOnce().catch((e) => this.log('[autobook]', e.message)), intervalSec * 1000);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async runOnce(now = new Date()) {
    if (this.running) return [];
    this.running = true;
    const results = [];
    try {
      const cfg = this.getConfig();
      const client = this.getClient();
      if (!client?.loggedIn) return results;
      const bu = cfg.businessUnit;
      if (!bu) {
        this.record({ rule: '-', message: 'No businessUnit set in config; skipping.' });
        return results;
      }
      for (const rule of cfg.autobook || []) {
        if (rule.enabled === false) continue;
        const label = rule.name || `${rule.type} ${rule.weekday}@${rule.time}`;
        for (const date of upcomingDates(rule, now)) {
          const key = `${label}|${date}`;
          if (this.done[key]) continue;
          try {
            const items = await this.itemsFor(client, rule, bu, date);
            const pick = pickCandidate(rule, items, now);
            if (!pick) continue;
            if (cfg.dryRun) {
              this.record({ rule: label, date, message: `DRY RUN – would book ${pick.name} ${pick.start}` });
              results.push({ rule: label, date, dryRun: true, pick });
              continue;
            }
            let order = null;
            if (rule.type === 'class') await client.bookClass(pick.id);
            else order = await client.bookCourt(pick, bu);
            const needsPayment = order?.status === 'payment-required';
            this.done[key] = { bookedAt: new Date().toISOString(), name: pick.name, start: pick.start, ...(order ? { orderId: order.orderId, url: order.url, leftToPay: order.leftToPay } : {}) };
            this.saveState();
            const what = `${pick.name} ${localParts(new Date(pick.start)).time}`;
            this.record({
              rule: label, date,
              message: needsPayment ? `Reserved ${what} – pay ${order.leftToPay} kr to confirm` : order ? `Reserved ${what} – open the link to confirm` : `Booked ${what}`,
              url: order?.url ?? undefined,
            });
            this.onBooked?.({ rule: label, date, pick, order });
            results.push({ rule: label, date, booked: true, pick, order });
          } catch (e) {
            this.record({ rule: label, date, message: `Error: ${e.message}` });
            results.push({ rule: label, date, error: e.message });
          }
        }
      }
    } finally {
      this.running = false;
    }
    return results;
  }

  async itemsFor(client, rule, bu, date) {
    if (rule.type === 'class') return client.classes(bu, date);
    let services = rule.service ? [{ id: rule.service, name: rule.serviceName || '' }] : await client.courtServices(bu);
    if (!rule.service && rule.match) {
      const m = services.filter((s) => String(s.name).toLowerCase().includes(rule.match.toLowerCase()));
      if (m.length) services = m;
    }
    const all = [];
    for (const s of services) {
      for (const slot of await client.courtSlots(bu, s.id, date, s.name)) all.push({ ...slot, serviceName: s.name });
    }
    return all;
  }
}
