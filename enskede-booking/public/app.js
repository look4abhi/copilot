const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

let status = null;

async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || res.statusText);
    err.details = data.details;
    throw err;
  }
  return data;
}

function toast(msg, bad = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = `toast${bad ? ' bad' : ''}`;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.add('hidden'), bad ? 7000 : 3500);
}

const fail = (e) => toast(e.details ? `${e.message} – ${JSON.stringify(e.details).slice(0, 200)}` : e.message, true);

const fmtTime = (iso) => (iso ? new Date(iso).toLocaleTimeString('sv-SE', { timeZone: 'Europe/Stockholm', hour: '2-digit', minute: '2-digit' }) : '?');
const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'Europe/Stockholm', weekday: 'short', day: 'numeric', month: 'short' }) : '');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Stockholm' });
const DAYS = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

async function refreshStatus() {
  status = await api('GET', '/api/status');
  $('#login-view').classList.toggle('hidden', status.loggedIn);
  $('#app-view').classList.toggle('hidden', !status.loggedIn);
  $('#logout').classList.toggle('hidden', !status.loggedIn);
  $('#who').textContent = status.loggedIn ? `${status.username}${status.customerId ? ` · #${status.customerId}` : ' · customer id unknown'}` : '';
  if (status.host) $('#login-form [name=host]').placeholder = status.host;
  renderRules();
}

// ---------- Login ----------
$('#login-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const f = new FormData(ev.target);
  try {
    await api('POST', '/api/login', {
      username: f.get('username'), password: f.get('password'), host: f.get('host') || undefined, remember: f.get('remember') === 'on',
    });
    ev.target.reset();
    await refreshStatus();
    await loadFacilities();
  } catch (e) { fail(e); }
});

$('#discover').addEventListener('click', async () => {
  $('#discover-out').textContent = 'Looking…';
  try {
    const r = await api('POST', '/api/discover', {});
    $('#discover-out').textContent = r.hosts.length ? `Found: ${r.hosts.join(', ')}${r.webBase ? ` (web: ${r.webBase})` : ''}` : `Not found.\n${JSON.stringify(r.checked, null, 1)}`;
    if (r.hosts[0]) $('#login-form [name=host]').value = r.hosts[0];
  } catch (e) { $('#discover-out').textContent = e.message; }
});

$('#logout').addEventListener('click', async () => { await api('POST', '/api/logout'); refreshStatus(); });

// ---------- Facility / date ----------
async function loadFacilities() {
  try {
    const units = await api('GET', '/api/businessunits');
    $('#bu').innerHTML = units.map((u) => `<option value="${esc(u.id)}">${esc(u.name)}</option>`).join('');
    const pick = units.find((u) => String(u.id) === String(status.businessUnit))
      || units.find((u) => /enskede/i.test(u.name)) || units[0];
    if (pick) {
      $('#bu').value = pick.id;
      if (String(pick.id) !== String(status.businessUnit)) await saveBu();
    }
    await loadServices();
  } catch (e) { fail(e); }
}

async function saveBu() {
  await api('POST', '/api/settings', { businessUnit: Number($('#bu').value) || $('#bu').value });
  status.businessUnit = $('#bu').value;
}

$('#bu').addEventListener('change', async () => { await saveBu(); loadServices(); });
$('#date').value = today();
$('#date').min = today();

const qs = (extra = {}) => new URLSearchParams({ businessUnit: $('#bu').value, date: $('#date').value, ...extra });

// ---------- Courts ----------
async function loadServices() {
  try {
    const services = await api('GET', `/api/courts/services?${qs()}`);
    $('#service').innerHTML = services.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}${s.price !== null ? ` – ${s.price} kr` : ''}</option>`).join('');
    const want = localStorage.getItem('service');
    if (want && services.some((s) => String(s.id) === want)) $('#service').value = want;
  } catch (e) {
    $('#service').innerHTML = '';
    $('#slots').innerHTML = `<p class="muted">Couldn't list court services (${esc(e.message)}).</p>`;
  }
}

let lastSlots = [];
async function loadSlots() {
  const sel = $('#service');
  if (!sel.value) return toast('No court service selected', true);
  try { localStorage.setItem('service', sel.value); } catch { /* ignore */ }
  $('#slots').innerHTML = '<p class="muted">Loading…</p>';
  try {
    lastSlots = await api('GET', `/api/courts/slots?${qs({ service: sel.value, serviceName: sel.selectedOptions[0]?.text || '' })}`);
    renderSlots();
  } catch (e) { $('#slots').innerHTML = ''; fail(e); }
}

function renderSlots() {
  const only = $('#only-free').checked;
  const list = lastSlots.filter((s) => !only || s.bookable);
  $('#slots').innerHTML = list.length ? list.map((s, i) => `
    <div class="slot ${s.bookable ? 'free' : ''}">
      <span class="t">${fmtTime(s.start)}–${fmtTime(s.end)}</span>
      <span>${esc(s.name)}</span>
      ${s.price !== null ? `<span class="muted small">${esc(s.price)} kr</span>` : ''}
      ${s.bookable ? `<button data-slot="${lastSlots.indexOf(s)}">Book</button>` : '<span class="muted small">Taken</span>'}
    </div>`).join('') : '<p class="muted">No times found for this day.</p>';
}

$('#slots').addEventListener('click', async (ev) => {
  const i = ev.target.dataset.slot;
  if (i === undefined) return;
  const s = lastSlots[i];
  if (!confirm(`Book ${s.name} ${fmtDate(s.start)} ${fmtTime(s.start)}–${fmtTime(s.end)}?`)) return;
  try {
    const order = await api('POST', `/api/courts/book?${qs()}`, { slot: s });
    showPending(order);
    loadSlots();
  } catch (e) { fail(e); }
});

function showPending(order) {
  const box = $('#pending');
  const what = `${esc(order.court)} ${fmtDate(order.start)} ${fmtTime(order.start)}`;
  box.innerHTML = `
    <div class="grow"><strong>${what} is reserved.</strong><br>
      <span class="muted">${order.status === 'payment-required' ? `Pay ${order.leftToPay} kr to confirm the booking.` : 'Open the link to confirm the booking.'}</span></div>
    ${order.url ? `<a class="button" href="${esc(order.url)}" target="_blank" rel="noopener">${order.status === 'payment-required' ? 'Pay now' : 'Confirm'}</a>` : ''}
    <button data-release="${esc(order.orderId)}">Release</button>`;
  box.classList.remove('hidden');
  if (order.url) window.open(order.url, '_blank', 'noopener');
}

$('#pending').addEventListener('click', async (ev) => {
  const id = ev.target.dataset.release;
  if (!id) return;
  try { await api('POST', '/api/orders/cancel', { orderId: id }); $('#pending').classList.add('hidden'); toast('Released'); loadSlots(); } catch (e) { fail(e); }
});
$('#load-slots').addEventListener('click', loadSlots);
$('#only-free').addEventListener('change', renderSlots);
$('#date').addEventListener('change', () => { if (lastSlots.length) loadSlots(); });

// ---------- Classes ----------
let lastClasses = [];
$('#load-classes').addEventListener('click', async () => {
  try {
    lastClasses = await api('GET', `/api/classes?${qs()}`);
    $('#classes').innerHTML = lastClasses.length ? lastClasses.map((c, i) => `
      <div class="item">
        <div><strong>${fmtTime(c.start)} ${esc(c.name)}</strong>
          <div class="meta">${esc([c.location, c.instructor].filter(Boolean).join(' · '))}
          ${c.left !== null ? ` · ${c.left} left` : ''}${c.cancelled ? ' · cancelled' : ''}</div></div>
        ${c.bookable ? `<button data-class="${i}">Book</button>` : '<span class="muted">Full</span>'}
      </div>`).join('') : '<p class="muted">No classes this day.</p>';
  } catch (e) { fail(e); }
});
$('#classes').addEventListener('click', async (ev) => {
  const i = ev.target.dataset.class;
  if (i === undefined) return;
  const c = lastClasses[i];
  if (!confirm(`Book ${c.name} at ${fmtTime(c.start)}?`)) return;
  try { await api('POST', '/api/classes/book', { id: c.id }); toast('Booked!'); } catch (e) { fail(e); }
});

// ---------- Bookings ----------
let lastBookings = [];
async function loadBookings() {
  try {
    lastBookings = await api('GET', '/api/bookings');
    $('#bookings').innerHTML = lastBookings.length ? lastBookings.map((b, i) => `
      <div class="item">
        <div><strong>${fmtDate(b.start)} ${fmtTime(b.start)}–${fmtTime(b.end)}</strong> ${esc(b.name)}
          <div class="meta">${b.kind}</div></div>
        <button data-cancel="${i}">Cancel</button>
      </div>`).join('') : '<p class="muted">No upcoming bookings.</p>';
  } catch (e) { fail(e); }
}
$('#load-bookings').addEventListener('click', loadBookings);
$('#bookings').addEventListener('click', async (ev) => {
  const i = ev.target.dataset.cancel;
  if (i === undefined) return;
  const b = lastBookings[i];
  if (!confirm(`Cancel ${b.name} ${fmtDate(b.start)} ${fmtTime(b.start)}? Late cancellations may be charged.`)) return;
  try { await api('POST', '/api/bookings/cancel', { kind: b.kind, id: b.id, bookingType: b.bookingType }); toast('Cancelled'); loadBookings(); } catch (e) { fail(e); }
});

// ---------- Auto-book ----------
function renderRules() {
  if (!status) return;
  const { rules = [], history = [], dryRun } = status.autobook;
  $('#dry-run').checked = !!dryRun;
  $('#rules').innerHTML = rules.length ? rules.map((r, i) => `
    <div class="item">
      <div><strong>${esc(r.name)}</strong>
        <div class="meta">${r.type} · ${DAYS[r.weekday] || 'any day'} ${esc(r.time)}${r.match ? ` · “${esc(r.match)}”` : ''}${r.courts?.length ? ` · prefer ${esc(r.courts.join(', '))}` : ''} · ${r.daysAhead ?? 14} days ahead${r.enabled === false ? ' · paused' : ''}</div></div>
      <span><button data-toggle="${i}">${r.enabled === false ? 'Resume' : 'Pause'}</button> <button data-del="${i}">Delete</button></span>
    </div>`).join('') : '<p class="muted">No rules yet.</p>';
  $('#history').innerHTML = history.map((h) => `<div>${esc(new Date(h.at).toLocaleString('sv-SE'))} – <strong>${esc(h.rule)}</strong> ${esc(h.date || '')}: ${esc(h.message)}${h.url ? ` <a href="${esc(h.url)}" target="_blank" rel="noopener">Pay / confirm</a>` : ''}</div>`).join('') || '<p class="muted">Nothing yet.</p>';
}

async function saveRules(rules) {
  await api('POST', '/api/settings', { autobook: rules });
  await refreshStatus();
}

$('#rule-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const f = Object.fromEntries(new FormData(ev.target));
  const rule = {
    name: f.name, type: f.type, weekday: Number(f.weekday), time: f.time,
    match: f.match || undefined,
    courts: f.courts ? f.courts.split(',').map((s) => s.trim()).filter(Boolean) : undefined,
    daysAhead: Number(f.daysAhead || 14), enabled: true,
  };
  if (rule.type === 'court' && $('#service').value && !rule.match) {
    rule.service = Number($('#service').value) || $('#service').value;
    rule.serviceName = $('#service').selectedOptions[0]?.text;
  }
  try { await saveRules([...status.autobook.rules, rule]); ev.target.reset(); toast('Rule added'); } catch (e) { fail(e); }
});

$('#rules').addEventListener('click', async (ev) => {
  const rules = [...status.autobook.rules];
  if (ev.target.dataset.del !== undefined) rules.splice(+ev.target.dataset.del, 1);
  else if (ev.target.dataset.toggle !== undefined) {
    const r = rules[+ev.target.dataset.toggle];
    r.enabled = r.enabled === false;
  } else return;
  try { await saveRules(rules); } catch (e) { fail(e); }
});

$('#dry-run').addEventListener('change', async (ev) => {
  try { await api('POST', '/api/settings', { dryRun: ev.target.checked }); } catch (e) { fail(e); }
});

$('#run-now').addEventListener('click', async () => {
  try {
    const r = await api('POST', '/api/autobook/run');
    toast(r.length ? `${r.filter((x) => x.booked).length} reserved, ${r.filter((x) => x.dryRun).length} dry-run, ${r.filter((x) => x.error).length} errors` : 'Nothing to book right now');
    refreshStatus();
  } catch (e) { fail(e); }
});

// ---------- Advanced ----------
$('#raw-send').addEventListener('click', async () => {
  let body;
  try { body = $('#raw-body').value.trim() ? JSON.parse($('#raw-body').value) : undefined; } catch { return toast('Body is not valid JSON', true); }
  try {
    const r = await api('POST', '/api/raw', { method: $('#raw-method').value, path: $('#raw-path').value || '/', body });
    $('#raw-out').textContent = JSON.stringify(r, null, 2);
  } catch (e) { $('#raw-out').textContent = `${e.message}\n${JSON.stringify(e.details, null, 2) ?? ''}`; }
});

// ---------- Tabs ----------
$$('.tabs button').forEach((b) => b.addEventListener('click', () => {
  $$('.tabs button').forEach((x) => x.classList.toggle('active', x === b));
  $$('.tab').forEach((t) => t.classList.toggle('hidden', t.id !== `tab-${b.dataset.tab}`));
  if (b.dataset.tab === 'bookings') loadBookings();
  if (b.dataset.tab === 'auto') refreshStatus();
}));

// ---------- Start ----------
refreshStatus().then(() => { if (status.loggedIn) loadFacilities(); }).catch(fail);
