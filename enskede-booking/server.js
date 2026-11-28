#!/usr/bin/env node
// Local web app for booking at Enskede Rackethall via BRP (Go Active!).
// Runs on your own computer and listens on 127.0.0.1 only. Your password is
// sent to BRP to log in and is never written to disk.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BrpClient, BrpError } from './src/brp.js';
import { discoverHost, DEFAULT_SITE } from './src/discover.js';
import { AutoBooker } from './src/autobook.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_FILE = process.env.CONFIG_FILE || path.join(DIR, 'config.json');
const PORT = Number(process.env.PORT || 5173);

const DEFAULT_CONFIG = {
  site: DEFAULT_SITE,
  host: '',            // BRP host, e.g. "xxxx.brpsystems.com". Found automatically if empty.
  businessUnit: null,  // facility id within BRP. Picked in the app.
  customerId: null,    // only needed if it can't be detected at login
  endpoints: {},       // overrides for the API paths, see src/brp.js
  autobook: [],
  autobookIntervalSec: 60,
  dryRun: false,
};

function loadConfig() {
  let file = {};
  try { file = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch (e) {
    if (e.code !== 'ENOENT') console.error(`Could not read ${CONFIG_FILE}: ${e.message}`);
  }
  const cfg = { ...DEFAULT_CONFIG, ...file };
  if (process.env.BRP_HOST) cfg.host = process.env.BRP_HOST;
  if (process.env.BRP_BUSINESS_UNIT) cfg.businessUnit = Number(process.env.BRP_BUSINESS_UNIT);
  return cfg;
}

function saveConfig(patch) {
  let file = {};
  try { file = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch { /* new file */ }
  Object.assign(file, patch);
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(file, null, 2) + '\n');
  config = loadConfig();
}

let config = loadConfig();
let client = null;

const newClient = (host) => new BrpClient({ host, endpoints: config.endpoints });

const autobooker = new AutoBooker({
  getClient: () => client,
  getConfig: () => config,
  stateFile: path.join(DIR, 'data', 'autobook-state.json'),
});

// ---------- HTTP plumbing ----------

function send(res, status, data) {
  const body = JSON.stringify(data, null, 2);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

async function readBody(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 1e6) throw new Error('Body too large');
  }
  return raw ? JSON.parse(raw) : {};
}

const STATIC = { '/': 'index.html', '/app.js': 'app.js', '/style.css': 'style.css' };
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

function requireLogin() {
  if (!client?.loggedIn) throw Object.assign(new Error('Not logged in'), { status: 401 });
  return client;
}

function bu(url) {
  const v = url.searchParams.get('businessUnit') || config.businessUnit;
  if (!v) throw Object.assign(new Error('Choose a facility (business unit) first'), { status: 400 });
  return v;
}

const routes = {
  'GET /api/status': () => ({
    loggedIn: !!client?.loggedIn,
    username: client?.username ?? null,
    customerId: client?.customerId ?? null,
    host: client?.origin ?? (config.host || null),
    businessUnit: config.businessUnit,
    autobook: { rules: config.autobook, dryRun: config.dryRun, intervalSec: config.autobookIntervalSec, history: autobooker.history, done: autobooker.done },
  }),

  'POST /api/discover': async (req) => {
    const { site } = await readBody(req);
    const r = await discoverHost(site || config.site);
    if (r.hosts.length && !config.host) saveConfig({ host: r.hosts[0] });
    return r;
  },

  'POST /api/login': async (req) => {
    const { username, password, host, remember } = await readBody(req);
    if (!username || !password) throw Object.assign(new Error('E-mail and password are required'), { status: 400 });
    let h = host || config.host;
    if (!h) {
      const r = await discoverHost(config.site);
      h = r.hosts[0];
      if (!h) throw Object.assign(new Error('Could not find the BRP booking host on the website. Enter it manually (e.g. xxxx.brpsystems.com).'), { status: 400 });
    }
    const c = newClient(h);
    const who = await c.login(username, password, { remember: !!remember });
    if (config.customerId && c.customerId === null) c.customerId = config.customerId;
    client = c;
    if (h !== config.host) saveConfig({ host: h });
    return { ...who, customerId: c.customerId, host: c.origin };
  },

  'POST /api/logout': () => {
    client?.logout();
    client = null;
    return { ok: true };
  },

  'GET /api/businessunits': () => requireLogin().businessUnits(),

  'POST /api/settings': async (req) => {
    const body = await readBody(req);
    const allowed = ['businessUnit', 'customerId', 'host', 'site', 'dryRun', 'autobook', 'autobookIntervalSec', 'endpoints'];
    const patch = Object.fromEntries(Object.entries(body).filter(([k]) => allowed.includes(k)));
    saveConfig(patch);
    if (client && patch.customerId) client.customerId = patch.customerId;
    if (client && patch.endpoints) client.ep = { ...client.ep, ...config.endpoints };
    if (patch.autobookIntervalSec) autobooker.start(config.autobookIntervalSec);
    return { ok: true, config: { ...config } };
  },

  'GET /api/classes': (req, url) => requireLogin().classes(bu(url), url.searchParams.get('date')),
  'POST /api/classes/book': async (req) => requireLogin().bookClass((await readBody(req)).id),

  'GET /api/courts/services': (req, url) => requireLogin().courtServices(bu(url)),
  'GET /api/courts/slots': (req, url) =>
    requireLogin().courtSlots(bu(url), url.searchParams.get('service'), url.searchParams.get('date'), url.searchParams.get('serviceName') || ''),
  'POST /api/courts/book': async (req, url) => requireLogin().bookCourt((await readBody(req)).slot, bu(url)),

  'GET /api/bookings': () => requireLogin().bookings(),
  'POST /api/bookings/cancel': async (req) => {
    const { kind, id } = await readBody(req);
    return requireLogin().cancel(kind, id);
  },

  'GET /api/probe': (req, url) => requireLogin().probe(bu(url)),
  'POST /api/raw': async (req) => {
    const { method = 'GET', path: p, body } = await readBody(req);
    return requireLogin().raw(method, p, body);
  },

  'POST /api/autobook/run': () => autobooker.runOnce(),
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  // Basic CSRF/DNS-rebinding guard: only accept our own origin.
  const hostHeader = req.headers.host || '';
  if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(hostHeader)) return send(res, 403, { error: 'Forbidden host' });
  if (req.method !== 'GET' && req.headers.origin && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.origin)) {
    return send(res, 403, { error: 'Forbidden origin' });
  }

  if (req.method === 'GET' && STATIC[url.pathname]) {
    const file = path.join(DIR, 'public', STATIC[url.pathname]);
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] });
    return fs.createReadStream(file).pipe(res);
  }

  const handler = routes[`${req.method} ${url.pathname}`];
  if (!handler) return send(res, 404, { error: 'Not found' });
  try {
    send(res, 200, (await handler(req, url)) ?? { ok: true });
  } catch (e) {
    const status = e.status && e.status >= 400 && e.status < 600 ? e.status : 500;
    send(res, status, { error: e.message, details: e instanceof BrpError ? e.body : undefined });
  }
});

async function autoLogin() {
  const { BRP_USERNAME: u, BRP_PASSWORD: p } = process.env;
  if (!u || !p) return;
  try {
    let h = config.host;
    if (!h) h = (await discoverHost(config.site)).hosts[0];
    if (!h) throw new Error('no BRP host found; set BRP_HOST');
    const c = newClient(h);
    await c.login(u, p, { remember: true });
    if (config.customerId && c.customerId === null) c.customerId = config.customerId;
    client = c;
    console.log(`Logged in as ${c.username} (customer ${c.customerId ?? 'unknown'}) on ${c.origin}`);
  } catch (e) {
    console.error(`Auto-login failed: ${e.message}`);
  }
}

server.listen(PORT, '127.0.0.1', async () => {
  console.log(`Enskede booking app: http://127.0.0.1:${PORT}`);
  await autoLogin();
  autobooker.start(config.autobookIntervalSec || 60);
  if (client?.loggedIn) autobooker.runOnce().catch(() => {});
});
