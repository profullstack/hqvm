// hqvm web app. Plain ES modules, no build step, relative URLs only (it is also hosted under a sub-path).
// Deep links: #key=<key>               sign in
//             #key=<key>&console=<vm>  full-viewport console
//             #key=<key>&vm=<vm>       VM detail
//             #server=<url>            talk to another hqvm server
//             #fleet                   W3BS Fleet machines; #fleet=<machine> for one machine
//             #new                     open the New VM dialog (the desktop app also fires "hqvm:new-vm" on window)

// ---------------------------------------------------------------- helpers
const $ = (sel, root = document) => root.querySelector(sel);
const main = $('#main');

/** Tiny DOM builder: h('button', { type: 'button', onclick }, 'Label'). */
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'hidden' || k === 'open') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(Infinity).filter((x) => x != null && x !== false));
  return el;
}

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode: keep it in memory only */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* same */ } },
};

const fmtBytes = (n) => {
  if (!n) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n >= 10 || i === 0 ? Math.round(n) : n.toFixed(1)} ${u[i]}`;
};
const fmtMb = (mb) => (mb >= 1024 ? `${(mb / 1024).toFixed(mb % 1024 ? 1 : 0)} GB` : `${mb} MB`);
const isoName = (p) => (p ? String(p).split('/').pop() : null);
const fmtAgo = (iso) => {
  if (!iso) return '';
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`;
};
const fmtClock = (d) => new Date(d).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const stateTone = { running: 'success', paused: 'warning', stopped: undefined };
const enc = encodeURIComponent;

function toast(message, tone) {
  const list = $('.toasts');
  const li = h('li', { class: 'alert', 'data-tone': tone, role: tone === 'danger' ? 'alert' : undefined }, message);
  list.append(li);
  setTimeout(() => li.remove(), tone === 'danger' ? 9000 : 4000);
}
const fail = (e) => { if (!(e instanceof AuthError)) toast(e?.message || String(e), 'danger'); };

/** Run an async action from a button: disable it while it runs, show any error to the user. */
async function run(btn, fn, okMessage) {
  if (btn) { btn.disabled = true; btn.setAttribute('aria-busy', 'true'); }
  try {
    const r = await fn();
    if (okMessage) toast(okMessage, 'success');
    return r === undefined ? true : r;
  } catch (e) { fail(e); return undefined; } finally {
    if (btn) { btn.disabled = false; btn.removeAttribute('aria-busy'); }
  }
}

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast('Copied to the clipboard.', 'success'); } catch {
    const ta = h('textarea', { 'aria-hidden': 'true', style: 'position:fixed;opacity:0' }, text);
    document.body.append(ta); ta.select();
    const ok = document.execCommand && document.execCommand('copy');
    ta.remove();
    toast(ok ? 'Copied to the clipboard.' : `Copy it by hand: ${text}`, ok ? 'success' : 'warning');
  }
}

let fieldSeq = 0;
/** A labelled form control. */
function field(label, input, hint) {
  const id = input.id || `f${++fieldSeq}`;
  input.id = id;
  const wrap = h('div', null, h('label', { for: id }, label), input);
  if (hint) { const hid = `${id}-hint`; input.setAttribute('aria-describedby', hid); wrap.append(h('small', { id: hid, class: 'muted' }, hint)); }
  return wrap;
}
const option = (value, text, selected) => h('option', { value, selected: selected ? true : undefined }, text);

/** Modal dialog built on the native element. */
function openDialog(title, body, { wide } = {}) {
  const id = `dlg${++fieldSeq}`;
  const dlg = h('dialog', { 'aria-labelledby': id, closedby: 'any', style: wide ? 'inline-size:min(46rem,calc(100vw - 2rem))' : undefined },
    h('div', { class: 'stack' }, h('h2', { id }, title), body));
  document.body.append(dlg);
  dlg.addEventListener('close', () => dlg.remove());
  dlg.showModal();
  return dlg;
}

/** Ask before a destructive action. `typed` makes the user type that exact word. */
function confirmDialog({ title, text, label, typed }) {
  return new Promise((resolve) => {
    const input = typed ? h('input', { type: 'text', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', required: true }) : null;
    const ok = h('button', { type: 'submit', 'data-variant': 'danger', disabled: !!typed }, label);
    if (input) input.addEventListener('input', () => { ok.disabled = input.value !== typed; });
    let answer = false;
    const form = h('form', { class: 'stack', onsubmit: (e) => { e.preventDefault(); if (typed && input.value !== typed) return; answer = true; dlg.close(); } },
      h('p', null, text),
      input && field(`Type "${typed}" to confirm`, input),
      h('div', { class: 'cluster', 'data-justify': 'end' },
        h('button', { type: 'button', 'data-variant': 'secondary', onclick: () => dlg.close() }, 'Cancel'), ok));
    const dlg = openDialog(title, form);
    dlg.addEventListener('close', () => resolve(answer));
    (input || ok).focus();
  });
}

// ---------------------------------------------------------------- session + API
class AuthError extends Error {}
const session = { base: (store.get('hqvm.server') || location.origin).replace(/\/+$/, ''), key: store.get('hqvm.key') || '' };

/** Take key/server out of the URL hash (so the key does not sit in the address bar or history) and return the route. */
function readHash() {
  const p = new URLSearchParams(location.hash.replace(/^#/, ''));
  let changed = false;
  if (p.has('server')) { const s = p.get('server').trim().replace(/\/+$/, ''); if (/^https?:\/\//i.test(s)) { session.base = s; store.set('hqvm.server', s); } p.delete('server'); changed = true; }
  if (p.has('key')) { const k = p.get('key').trim(); if (k) { session.key = k; store.set('hqvm.key', k); } p.delete('key'); changed = true; }
  if (changed) {
    const rest = p.toString();
    history.replaceState(null, '', location.pathname + location.search + (rest ? `#${rest}` : ''));
  }
  if (p.get('console')) return { view: 'console', name: p.get('console') };
  if (p.get('vm')) return { view: 'vm', name: p.get('vm') };
  if (p.get('view') === 'isos') return { view: 'isos' };
  if (p.has('fleet')) return { view: 'fleet', machine: p.get('fleet') || null };
  if (p.has('new')) return { view: 'list', openNew: true };
  return { view: 'list' };
}

async function api(path, { method = 'GET', body, blob } = {}) {
  let res;
  try {
    res = await fetch(`${session.base}/api/v1${path}`, {
      method, cache: 'no-store',
      headers: { authorization: `Bearer ${session.key}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    const err = new Error(`Cannot reach ${session.base}. Is "hqvm serve" running there?`);
    err.network = true;
    throw err;
  }
  if (res.status === 401) {
    signOut('The server rejected that key. Paste the key that "hqvm serve" printed.');
    throw new AuthError('unauthorized');
  }
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.error || `The server answered HTTP ${res.status}.`);
  }
  if (blob) return res.blob();
  const data = await res.json().catch(() => null);
  return method !== 'GET' && res.status === 202 ? { ...data, accepted: true } : data;
}
const rpc = async (op, args = {}) => (await api('/rpc', { method: 'POST', body: { op, args } })).result;
/** The same operation, run on a W3BS Fleet machine. Every call is a 1-3 s round trip through w3bs.org. */
// W3BS Fleet allows about 10 command runs a minute for the whole account, and every fleet call is one run.
// So all of them go through one gate: background refreshes keep to 7 a minute and leave room for what the
// user clicks, and a call the fleet still refuses ("Up to 10 runs a minute") waits and goes again.
class Cancelled extends AuthError {} // the view that asked is gone: handled as silently as a sign-out
const fleetGate = { times: [], blockedUntil: 0 };
const FLEET_LIMIT_RE = /runs a minute|rate limit|too many requests/i;
const limitNote = (ms) => `Waiting for the fleet's limit of 10 runs a minute: ${Math.ceil(ms / 1000)} s.`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** opts: background (a refresh nobody clicked), read (safe to repeat if the connection drops), alive(), onWait(ms; 0 = going). */
async function fleetRun(fn, { background = false, read = false, alive, onWait } = {}) {
  for (let attempt = 0; ; attempt++) {
    for (;;) {
      if (alive && !alive()) throw new Cancelled('cancelled');
      const now = Date.now();
      fleetGate.times = fleetGate.times.filter((t) => now - t < 60000);
      const cap = background ? 7 : 10;
      const wait = Math.max(fleetGate.blockedUntil - now, fleetGate.times.length >= cap ? fleetGate.times[fleetGate.times.length - cap] + 60000 - now : 0);
      if (wait <= 0) break;
      onWait?.(wait);
      await sleep(Math.min(wait, 1000));
    }
    onWait?.(0);
    fleetGate.times.push(Date.now());
    try { return await fn(); } catch (e) {
      if (e instanceof AuthError || attempt >= 8) throw e;
      if (FLEET_LIMIT_RE.test(e?.message || '')) fleetGate.blockedUntil = Date.now() + 10000; // refused, so nothing ran: safe to send again
      else if (read && e?.network && attempt < 1) await sleep(800);
      else throw e;
    }
  }
}
/** The same operation, run on a W3BS Fleet machine. Every call is a 1-3 s round trip through w3bs.org. */
const rpcOn = (machine, op, args = {}, opts) => fleetRun(async () => (await api('/rpc', { method: 'POST', body: { op, args, on: machine } })).result, opts);
const fleetStatus = (machine, opts) => fleetRun(() => rpc('fleet_status', { machine }), { read: true, ...opts });
const vmAction = (name, action, body = {}) => api(`/vms/${enc(name)}/${action}`, { method: 'POST', body });
// GET /isos answers before its data is ready on some server builds, so read the store through rpc.
const isoList = () => rpc('iso_list');
const isoCatalog = () => rpc('iso_catalog');

function signOut(message) {
  session.key = '';
  store.del('hqvm.key');
  stopPolling();
  render(message);
}

// ---------------------------------------------------------------- shared data + polling
const data = { vms: [], host: null, history: {}, loaded: false };
let current = null; // { update?, destroy?, wantStats? } of the mounted view
let pollTimer = null;
let polling = false;
let tickNo = 0;

async function poll() {
  if (polling || !session.key || document.hidden) return;
  polling = true;
  try {
    const wantStats = current?.wantStats !== false;
    const [vms, stats] = await Promise.all([api('/vms'), wantStats ? api('/stats') : null]);
    data.vms = vms; data.loaded = true;
    if (stats) { data.host = stats.host; data.history = stats.history || {}; }
    setNet(null);
    tickNo++;
    current?.update?.();
  } catch (e) {
    if (!(e instanceof AuthError)) setNet(e.message);
  } finally { polling = false; }
}
function startPolling() { stopPolling(); pollTimer = setInterval(poll, 2000); }
function stopPolling() { clearInterval(pollTimer); pollTimer = null; }
function setNet(message) {
  const el = $('#net');
  if (!message) { el.hidden = true; return; }
  el.textContent = `${message} Retrying…`;
  el.hidden = false;
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });

/** Screenshots need the Authorization header, so fetch them and show a blob URL. */
function shotLoader(img, name) {
  let url = null, busy = false, dead = false;
  return {
    async load() {
      if (busy || dead) return;
      busy = true;
      try {
        const b = await api(`/vms/${enc(name)}/screenshot.png`, { blob: true });
        if (dead) return;
        const next = URL.createObjectURL(b);
        img.src = next; img.hidden = false;
        if (url) URL.revokeObjectURL(url);
        url = next;
      } catch { /* not running yet, or between states: keep the last frame */ } finally { busy = false; }
    },
    clear() { if (url) URL.revokeObjectURL(url); url = null; img.removeAttribute('src'); img.hidden = true; },
    destroy() { dead = true; if (url) URL.revokeObjectURL(url); },
  };
}

// ---------------------------------------------------------------- charts (@profullstack/charts)
/** Draw a chart into el; later calls with the same type update it in place. */
function chartSlot(el) {
  let chart = null, type = null;
  return {
    draw(t, d, opts) {
      const pf = window.pfcharts;
      if (!pf) { el.textContent = 'Charts could not be loaded.'; return; }
      try {
        if (chart && type === t) chart.update(d, opts);
        else { chart?.destroy?.(); el.replaceChildren(); chart = pf(el).chart(t, d, opts); type = t; }
      } catch (e) { el.textContent = `Chart error: ${e.message}`; chart = null; }
    },
    empty(text) { if (chart) { chart.destroy?.(); chart = null; type = null; } if (el.dataset.empty !== text) { el.dataset.empty = text; el.replaceChildren(text ? h('p', { class: 'muted' }, text) : ''); } },
    destroy() { chart?.destroy?.(); chart = null; },
  };
}

// ---------------------------------------------------------------- ISO helpers
/** The file name the server will give an ISO downloaded from this source. */
function isoTargetName(src, catalog) {
  const cat = catalog.find((c) => c.id === src);
  const url = cat ? cat.url : src;
  try { return new URL(url).pathname.split('/').pop().replace(/[^A-Za-z0-9._+-]/g, '_'); } catch { return null; }
}

/** Make sure an ISO (store name, catalog id or URL) is in the store; resolves to what to pass as `iso`. */
async function ensureIso(src, onProgress) {
  const [list, catalog] = await Promise.all([isoList(), isoCatalog()]);
  if (list.some((i) => i.name === src && i.status === 'ready')) return src;
  const isUrl = /^https?:\/\//i.test(src);
  if (!isUrl && !catalog.some((c) => c.id === src)) return src; // a path on the server: let it resolve
  const target = isoTargetName(src, catalog);
  const have = list.find((i) => i.name === target);
  if (have?.status === 'ready') return target;
  if (!have) {
    const r = await api('/isos', { method: 'POST', body: { src } });
    if (!r.accepted && r.name) return r.name;
  }
  onProgress?.(0, target);
  for (;;) {
    await new Promise((r) => setTimeout(r, 1200));
    const now = (await isoList()).find((i) => i.name === target);
    if (!now) throw new Error(`Downloading ${target} failed. Check the URL and the server's network.`);
    if (now.status === 'ready') return target;
    onProgress?.(now.progress ?? 0, target);
  }
}

/** One select for "which ISO": store, catalog or a pasted URL. value() returns the source or null. */
function isoPicker({ allowNone, current: cur, source, where = 'The server' } = {}) {
  const select = h('select', null, h('option', { value: '' }, 'Loading ISOs…'));
  const url = h('input', { type: 'url', inputmode: 'url', placeholder: 'https://example.com/installer.iso', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false' });
  const urlWrap = field('ISO URL', url, `${where} downloads it into its ISO store first.`);
  urlWrap.hidden = true;
  select.addEventListener('change', () => { urlWrap.hidden = select.value !== '__url'; if (!urlWrap.hidden) url.focus(); });
  const el = h('div', { class: 'stack', 'data-space': 'sm' }, field('ISO', select, 'Pick one from the store, download one from the catalog, or paste a URL.'), urlWrap);
  (async () => {
    try {
      const [list, catalog] = await (source ? source() : Promise.all([isoList(), isoCatalog()]));
      const ready = list.filter((i) => i.status === 'ready');
      const curName = isoName(cur);
      const w3bs = catalog.find((c) => c.id === 'w3bs-os');
      select.replaceChildren(
        allowNone ? option('', 'No ISO (empty CD drive)') : option('', 'Choose an ISO…'),
        w3bs ? h('optgroup', { label: 'W3BS OS' }, option(w3bs.id, `W3BS OS${w3bs.title.match(/ \d+(\.\d+)+/)?.[0] || ''} installer (w3bs.org/os)`)) : null,
        ready.length ? h('optgroup', { label: 'In the store' }, ready.map((i) => option(i.name, `${i.name} (${fmtBytes(i.bytes)})`, i.name === curName))) : null,
        h('optgroup', { label: 'Catalog (downloads first)' }, catalog.filter((c) => c !== w3bs).map((c) => option(c.id, c.title))),
        option('__url', 'Paste a URL…'));
    } catch (e) { select.replaceChildren(option('', 'Could not load ISOs')); fail(e); }
  })();
  return { el, value: () => (select.value === '__url' ? url.value.trim() || null : select.value || null) };
}

// "2222:22, 0:80/udp"  <->  [{ host, guest, proto }]
function parseForwards(text) {
  const out = [];
  for (const part of text.split(/[\s,]+/).filter(Boolean)) {
    const m = part.match(/^(\d+):(\d+)(?:\/(tcp|udp))?$/i);
    if (!m) throw new Error(`Port forward "${part}" is not host:guest (for example 2222:22, or 0:80 for a free host port).`);
    const host = Number(m[1]), guest = Number(m[2]);
    if (host > 65535 || guest < 1 || guest > 65535) throw new Error(`Port forward "${part}" has a port outside 1-65535.`);
    out.push({ host, guest, ...(m[3] ? { proto: m[3].toLowerCase() } : {}) });
  }
  return out;
}
const fmtForwards = (f) => (f || []).map((x) => `${x.host}:${x.guest}${x.proto && x.proto !== 'tcp' ? `/${x.proto}` : ''}`).join(', ');

// ---------------------------------------------------------------- view: sign in
function signInView(message) {
  const server = h('input', { type: 'url', inputmode: 'url', value: session.base, required: true, autocomplete: 'url', autocapitalize: 'none', spellcheck: 'false' });
  const key = h('input', { type: 'password', required: true, autocomplete: 'current-password', autocapitalize: 'none', spellcheck: 'false', placeholder: 'hqvm_…' });
  const errorBox = h('p', { class: 'alert', 'data-tone': 'danger', role: 'alert', hidden: !message }, message || '');
  const submit = h('button', { type: 'submit' }, 'Sign in');
  const form = h('form', { class: 'card stack', onsubmit: async (e) => {
    e.preventDefault();
    const base = server.value.trim().replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(base)) { errorBox.textContent = 'The server URL must start with http:// or https://.'; errorBox.hidden = false; server.setAttribute('aria-invalid', 'true'); return; }
    server.removeAttribute('aria-invalid');
    submit.disabled = true; errorBox.hidden = true;
    try {
      const res = await fetch(`${base}/api/v1/host`, { headers: { authorization: `Bearer ${key.value.trim()}` }, cache: 'no-store' }).catch(() => null);
      if (!res) throw new Error(`Cannot reach ${base}. Is "hqvm serve" running there?`);
      if (res.status === 401) throw new Error('The server rejected that key. Paste the key that "hqvm serve" printed.');
      if (!res.ok) throw new Error(`The server answered HTTP ${res.status}. Is that an hqvm server?`);
      session.base = base; session.key = key.value.trim();
      store.set('hqvm.server', base); store.set('hqvm.key', session.key);
      render();
    } catch (err) { errorBox.textContent = err.message; errorBox.hidden = false; key.focus(); } finally { submit.disabled = false; }
  } },
    h('header', { class: 'stack', 'data-space': 'sm' },
      h('h1', null, 'Sign in to hqvm'),
      h('p', { class: 'muted' }, 'Run ', h('code', null, 'hqvm serve'), ' on the machine with your VMs. It prints a link that signs you in, or paste its key here.')),
    errorBox,
    field('Server URL', server, 'Where hqvm serve is listening. Saved in this browser.'),
    field('Key', key, 'The key hqvm serve printed (also in ~/.config/hqvm/key).'),
    submit);
  // A failed CoinPay sign-in comes back as #signin_error=<message>.
  const failed = /(?:^#|&)signin_error=([^&]*)/.exec(location.hash);
  if (failed) {
    errorBox.textContent = decodeURIComponent(failed[1]); errorBox.hidden = false;
    history.replaceState(null, '', location.pathname + location.search);
  }
  // Sign in with CoinPay (OAuth 2.1). Offered by the server only when this page is open on the
  // machine itself, because the redirect is a loopback address.
  const coinpay = h('div', { class: 'stack', 'data-space': 'sm', hidden: true });
  fetch('./api/auth/status', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).then((st) => {
    if (!st || !st.coinpay || !st.coinpay.available) return;
    const owner = st.coinpay.owner;
    coinpay.append(
      h('a', { class: 'button', 'data-variant': 'secondary', href: './api/auth/coinpay/start' }, 'Sign in with CoinPay'),
      h('p', { class: 'muted' }, owner ? `Only the connected CoinPay account${owner.name ? ` (${owner.name})` : ''} can sign in.` : 'The first CoinPay account to sign in here becomes the owner of this hqvm.'));
    coinpay.hidden = false;
  }).catch(() => {});
  form.append(coinpay);
  main.replaceChildren(h('div', { class: 'prose' }, form));
  key.focus();
  return {};
}

// ---------------------------------------------------------------- view: VM list
function vmButtons(vm) {
  const b = (label, fn, variant, ok) => h('button', { type: 'button', 'data-variant': variant, onclick: (e) => run(e.currentTarget, fn, ok).then(poll) }, label);
  const out = [];
  if (vm.state === 'stopped') out.push(b('Start', () => vmAction(vm.name, 'start'), undefined, `${vm.name} started.`));
  else {
    out.push(h('a', { class: 'button', href: `#console=${enc(vm.name)}` }, 'Console'));
    out.push(b('Stop', () => vmAction(vm.name, 'stop'), 'secondary', `${vm.name} stopped.`));
    out.push(vm.state === 'paused' ? b('Resume', () => vmAction(vm.name, 'resume'), 'secondary') : b('Pause', () => vmAction(vm.name, 'pause'), 'secondary'));
  }
  return out;
}

function listView() {
  const hostLine = h('p', { class: 'muted' }, 'Loading…');
  const slots = { mem: h('div', { class: 'chart-box' }), load: h('div', { class: 'chart-box' }), states: h('div', { class: 'chart-box' }), guest: h('div', { class: 'chart-box' }) };
  const charts = Object.fromEntries(Object.entries(slots).map(([k, el]) => [k, chartSlot(el)]));
  const grid = h('div', { class: 'grid', 'data-columns': '3' });
  const empty = h('div', { class: 'card stack', hidden: true },
    h('h2', null, 'No virtual machines yet'),
    h('p', { class: 'muted' }, 'Create one and boot it from an installer ISO.'),
    h('div', null, h('button', { type: 'button', onclick: () => createDialog() }, 'New VM')));
  const cards = new Map();

  main.replaceChildren(
    h('header', { class: 'cluster', 'data-justify': 'between' },
      h('div', { class: 'stack', 'data-space': 'sm' }, h('h1', null, 'Virtual machines'), hostLine),
      h('button', { type: 'button', onclick: () => createDialog() }, 'New VM')),
    h('section', { class: 'grid', 'data-columns': '4', 'aria-label': 'Host summary' },
      h('article', { class: 'card' }, slots.mem), h('article', { class: 'card' }, slots.load),
      h('article', { class: 'card' }, slots.states), h('article', { class: 'card' }, slots.guest)),
    h('section', { class: 'stack', 'aria-label': 'Virtual machines' }, grid, empty));

  function makeCard(vm) {
    const badge = h('span', { class: 'badge' });
    const img = h('img', { alt: `Screen of ${vm.name}`, hidden: true });
    const placeholder = h('span', null, 'Stopped');
    const screen = h('a', { class: 'screen', href: `#console=${enc(vm.name)}`, 'aria-label': `Open the console of ${vm.name}` }, img, placeholder);
    const facts = h('dl', { class: 'facts' });
    const sparkEl = h('div', { class: 'spark' });
    const buttons = h('div', { class: 'cluster' });
    const el = h('article', { class: 'card stack vm-card', 'data-space': 'sm' },
      h('header', { class: 'cluster', 'data-justify': 'between' }, h('h2', null, h('a', { href: `#vm=${enc(vm.name)}` }, vm.name)), badge),
      screen, facts, sparkEl, buttons);
    return { el, badge, img, placeholder, screen, facts, buttons, spark: chartSlot(sparkEl), shot: shotLoader(img, vm.name), state: null, born: tickNo };
  }

  function update() {
    const { host, vms, history } = data;
    if (host) {
      hostLine.replaceChildren(`${host.hostname} · ${host.cpus} CPUs · ${fmtMb(host.memoryMb)} · `,
        h('span', { class: 'badge', 'data-tone': host.kvm ? 'success' : 'warning' }, host.kvm ? 'KVM' : 'No KVM (slow emulation)'),
        host.qemu ? ` · ${host.qemu.replace(/^QEMU emulator version /, 'QEMU ').replace(/\s*\(.*$/, '')}` : ' · QEMU is not installed on the server');
      const usedMb = host.memoryMb - host.freeMemoryMb;
      charts.mem.draw('gauge', { value: Math.round((usedMb / host.memoryMb) * 100), min: 0, max: 100 },
        { title: 'Host memory', label: `${Math.round(usedMb / 1024)} of ${Math.round(host.memoryMb / 1024)} GB`, format: (v) => `${Math.round(v)}%`, height: 170, table: false });
      charts.load.draw('gauge', { value: host.load[0], min: 0, max: Math.max(host.cpus, Math.ceil(host.load[0])) },
        { title: 'Host load', label: `1 min load, ${host.cpus} CPUs`, height: 170, table: false });
      const counts = { Running: 0, Paused: 0, Stopped: 0 };
      for (const v of vms) counts[v.state[0].toUpperCase() + v.state.slice(1)]++;
      if (vms.length) charts.states.draw('donut', Object.fromEntries(Object.entries(counts).filter(([, n]) => n)), { title: 'VMs by state', centerLabel: `${vms.length} VM${vms.length === 1 ? '' : 's'}`, height: 170, table: false });
      else charts.states.empty('VMs by state: none yet.');
      // Total guest memory over time: add up every VM's samples, aligned from the newest.
      const series = Object.values(history).filter((s) => s.length);
      const len = Math.min(60, ...series.map((s) => s.length));
      const trend = series.length ? Array.from({ length: len }, (_, i) => series.reduce((sum, s) => sum + s[s.length - len + i].rssMb, 0)) : [];
      if (trend.length) charts.guest.draw('stat', { value: trend[trend.length - 1], previous: trend[0], trend }, { title: 'Guest memory in use', suffix: ' MB', goodWhen: 'down', height: 170, table: false });
      else charts.guest.empty('Guest memory: no VM is running.');
    }
    if (!data.loaded) return;
    empty.hidden = vms.length > 0;
    grid.hidden = vms.length === 0;
    const seen = new Set();
    for (const vm of vms) {
      seen.add(vm.name);
      let c = cards.get(vm.name);
      if (!c) { c = makeCard(vm); cards.set(vm.name, c); grid.append(c.el); }
      const hist = history[vm.name] || [];
      const last = hist[hist.length - 1];
      const loaded = () => { if (c.img.src) c.placeholder.hidden = true; };
      if (c.state !== vm.state) {
        c.state = vm.state;
        c.badge.textContent = vm.state;
        if (stateTone[vm.state]) c.badge.dataset.tone = stateTone[vm.state]; else delete c.badge.dataset.tone;
        c.buttons.replaceChildren(...vmButtons(vm), h('a', { class: 'button', 'data-variant': 'ghost', href: `#vm=${enc(vm.name)}` }, 'Details'));
        c.placeholder.textContent = vm.state === 'stopped' ? 'Stopped' : 'Loading screen…';
        c.placeholder.hidden = false;
        if (vm.state === 'stopped') { c.shot.clear(); c.screen.removeAttribute('href'); c.screen.setAttribute('aria-disabled', 'true'); } else { c.screen.href = `#console=${enc(vm.name)}`; c.screen.removeAttribute('aria-disabled'); c.shot.load().then(loaded); }
      } else if (vm.state !== 'stopped' && (tickNo - c.born) % 3 === 0) c.shot.load().then(loaded);
      const fw = vm.forwards || [];
      c.facts.replaceChildren(
        h('dt', null, 'CPU'), h('dd', null, `${vm.cpus} vCPU${vm.cpus === 1 ? '' : 's'}${last && vm.state !== 'stopped' ? ` · ${last.cpuPct}%` : ''}`),
        h('dt', null, 'Memory'), h('dd', null, `${fmtMb(vm.memoryMb)}${last && vm.state !== 'stopped' ? ` · ${last.rssMb} MB in use` : ''}`),
        h('dt', null, 'Disk'), h('dd', null, `${vm.diskGb} GB (${fmtBytes(vm.diskBytes)} used)`),
        h('dt', null, 'ISO'), h('dd', null, isoName(vm.iso) || 'none'),
        h('dt', null, 'Forwards'), h('dd', { class: 'mono' }, fw.length ? fw.map((f) => `127.0.0.1:${f.host} -> ${f.guest}`).join(', ') : 'none'));
      if (hist.length > 1 && vm.state !== 'stopped') c.spark.draw('sparkline', hist.slice(-60).map((p) => p.cpuPct), { height: 40, title: `CPU % of ${vm.name}` });
      else c.spark.empty(vm.state === 'stopped' ? '' : 'Collecting CPU samples…');
    }
    for (const [name, c] of cards) if (!seen.has(name)) { c.shot.destroy(); c.spark.destroy(); c.el.remove(); cards.delete(name); }
  }
  return { update, destroy() { for (const c of cards.values()) { c.shot.destroy(); c.spark.destroy(); } Object.values(charts).forEach((c) => c.destroy()); } };
}

// ---------------------------------------------------------------- create VM dialog
/** `machine` creates the VM on that W3BS Fleet machine (with its ISO store and catalog) instead of this server. */
function createDialog({ machine, isoSource, onCreated } = {}) {
  const name = h('input', { type: 'text', required: true, pattern: '[a-z0-9][a-z0-9._\\-]{0,62}', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false' });
  const cpus = h('input', { type: 'number', min: '1', max: String((!machine && data.host?.cpus) || 64), value: '2', required: true, inputmode: 'numeric' });
  const mem = h('input', { type: 'number', min: '128', value: '2048', required: true, inputmode: 'numeric' });
  const disk = h('input', { type: 'number', min: '1', value: '20', required: true, inputmode: 'numeric' });
  const firmware = h('select', null, option('bios', 'BIOS'), option('uefi', 'UEFI'));
  const boot = h('select', null, option('auto', 'Auto (disk first, then CD)'), option('disk', 'Disk'), option('cdrom', 'CD / ISO'));
  const compat = h('input', { type: 'checkbox', role: 'switch' });
  const startNow = h('input', { type: 'checkbox', role: 'switch', checked: true });
  const forwards = h('input', { type: 'text', placeholder: '2222:22, 8080:80', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false' });
  const notes = h('input', { type: 'text', autocomplete: 'off' });
  const picker = isoPicker({ allowNone: true, source: isoSource, where: machine || 'The server' });
  const errorBox = h('p', { class: 'alert', 'data-tone': 'danger', role: 'alert', hidden: true });
  const progress = h('progress', { max: '100', value: '0', 'aria-label': 'ISO download' });
  const progressText = h('span', { class: 'muted' });
  const progressWrap = h('div', { class: 'stack', 'data-space': 'sm', role: 'status', hidden: true }, progressText, progress);
  const submit = h('button', { type: 'submit' }, 'Create VM');
  const showError = (msg) => { errorBox.textContent = msg; errorBox.hidden = false; errorBox.scrollIntoView({ block: 'nearest' }); };

  const form = h('form', { class: 'stack', onsubmit: async (e) => {
    e.preventDefault();
    errorBox.hidden = true;
    let fw;
    try { fw = parseForwards(forwards.value); } catch (err) { forwards.setAttribute('aria-invalid', 'true'); showError(err.message); return; }
    forwards.removeAttribute('aria-invalid');
    submit.disabled = true;
    try {
      let iso = picker.value();
      if (machine) {
        // The fleet machine resolves the ISO itself (store name, catalog id or URL) inside one long call.
        progressWrap.hidden = false; progress.removeAttribute('value');
        progressText.textContent = iso ? `Creating on ${machine}… If the ISO is not in its store yet it downloads there first, which can take minutes. Keep this page open.` : `Creating on ${machine}…`;
      } else if (iso) {
        iso = await ensureIso(iso, (pct, file) => { progressWrap.hidden = false; progress.value = pct; progressText.textContent = `Downloading ${file}: ${pct}%`; });
        progressWrap.hidden = true;
      }
      const body = { name: name.value.trim(), cpus: Number(cpus.value), memoryMb: Number(mem.value), diskGb: Number(disk.value), firmware: firmware.value, boot: boot.value, compat: compat.checked, start: startNow.checked };
      if (iso) body.iso = iso;
      if (fw.length) body.forwards = fw;
      if (notes.value.trim()) body.notes = notes.value.trim();
      if (machine) await rpcOn(machine, 'create', body, { onWait: (ms) => { progressText.textContent = ms ? limitNote(ms) : `Creating ${body.name} on ${machine}… If its ISO is not in that store yet it downloads there first, which can take minutes. Keep this page open.`; } }); else await api('/vms', { method: 'POST', body });
      dlg.close();
      toast(`${body.name} created${body.start ? ' and started' : ''}${machine ? ` on ${machine}` : ''}.`, 'success');
      if (machine) onCreated?.(body); else location.hash = `#vm=${enc(body.name)}`;
    } catch (err) { if (!(err instanceof AuthError)) showError(err.message); else dlg.close(); } finally { submit.disabled = false; progressWrap.hidden = true; }
  } },
    field('Name', name, 'Lowercase letters, digits, dot, dash, underscore.'),
    h('div', { class: 'grid', 'data-columns': '3' }, field('CPUs', cpus), field('Memory (MB)', mem), field('Disk (GB)', disk)),
    h('div', { class: 'grid', 'data-columns': '2' }, field('Firmware', firmware), field('Boot order', boot)),
    picker.el,
    h('div', null, h('label', null, compat, 'Windows / no virtio drivers'),
      h('small', { class: 'muted' }, 'Uses a SATA disk, an e1000 network card and standard VGA, for guests that ship without virtio drivers.')),
    field('Port forwards', forwards, 'host:guest pairs, comma separated. Host port 0 picks a free one. Leave empty to forward a free host port to guest port 22 (SSH).'),
    field('Notes', notes),
    h('label', null, startNow, 'Start now'),
    progressWrap, errorBox,
    h('div', { class: 'cluster', 'data-justify': 'end' },
      h('button', { type: 'button', 'data-variant': 'secondary', onclick: () => dlg.close() }, 'Cancel'), submit));
  const dlg = openDialog(machine ? `New virtual machine on ${machine}` : 'New virtual machine', form, { wide: true });
  name.focus();
}

// ---------------------------------------------------------------- view: VM detail
function vmView(name) {
  let vm = data.vms.find((v) => v.name === name) || null;
  let lastState = null, lastConfig = '', lastIso, destroyed = false, serialOpen = false;
  const crumbs = h('nav', { class: 'breadcrumbs', 'aria-label': 'Breadcrumb' }, h('ol', null, h('li', null, h('a', { href: '#' }, 'VMs')), h('li', null, h('a', { href: `#vm=${enc(name)}`, 'aria-current': 'page' }, name))));
  const badge = h('span', { class: 'badge' }, '…');
  const sub = h('p', { class: 'muted' });
  const actions = h('div', { class: 'cluster' });
  const body = h('div', { class: 'stack', 'data-space': 'lg', hidden: true });
  const missing = h('div', { class: 'alert', 'data-tone': 'danger', role: 'alert', hidden: true });
  main.replaceChildren(crumbs, h('header', { class: 'stack', 'data-space': 'sm' }, h('div', { class: 'cluster' }, h('h1', null, name), badge), sub, actions), missing, body);

  // Screen + charts
  const img = h('img', { alt: `Screen of ${name}`, hidden: true });
  const screenNote = h('span', null, 'Stopped');
  const screen = h('a', { class: 'screen', href: `#console=${enc(name)}`, 'aria-label': `Open the console of ${name}` }, img, screenNote);
  const shot = shotLoader(img, name);
  const cpuEl = h('div', { class: 'chart-box' }), memEl = h('div', { class: 'chart-box' });
  const cpuChart = chartSlot(cpuEl), memChart = chartSlot(memEl);

  // Configuration form
  const f = {
    cpus: h('input', { type: 'number', min: '1', required: true, inputmode: 'numeric' }),
    memoryMb: h('input', { type: 'number', min: '128', required: true, inputmode: 'numeric' }),
    boot: h('select', null, option('auto', 'Auto (disk first, then CD)'), option('disk', 'Disk'), option('cdrom', 'CD / ISO')),
    firmware: h('select', null, option('bios', 'BIOS'), option('uefi', 'UEFI')),
    compat: h('input', { type: 'checkbox', role: 'switch' }),
    forwards: h('input', { type: 'text', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false' }),
    notes: h('textarea', { rows: '2' }),
  };
  let dirty = false;
  const saveBtn = h('button', { type: 'submit' }, 'Save changes');
  const configForm = h('form', { class: 'stack', oninput: () => { dirty = true; }, onsubmit: (e) => {
    e.preventDefault();
    run(saveBtn, async () => {
      const patch = {};
      if (Number(f.cpus.value) !== vm.cpus) patch.cpus = Number(f.cpus.value);
      if (Number(f.memoryMb.value) !== vm.memoryMb) patch.memoryMb = Number(f.memoryMb.value);
      if (f.boot.value !== vm.boot) patch.boot = f.boot.value;
      if (f.firmware.value !== vm.firmware) patch.firmware = f.firmware.value;
      if (f.compat.checked !== !!vm.compat) patch.compat = f.compat.checked;
      if (f.notes.value !== (vm.notes || '')) patch.notes = f.notes.value;
      const fw = parseForwards(f.forwards.value);
      if (fmtForwards(fw) !== fmtForwards(vm.forwards)) patch.forwards = fw;
      if (!Object.keys(patch).length) { toast('Nothing to save.'); dirty = false; return; }
      await api(`/vms/${enc(name)}`, { method: 'PATCH', body: patch });
      dirty = false; lastConfig = '';
      toast(vm.state === 'stopped' ? 'Saved.' : 'Saved. Hardware changes apply the next time the VM starts.', 'success');
      await poll();
    });
  } },
    h('div', { class: 'grid', 'data-columns': '2' }, field('CPUs', f.cpus), field('Memory (MB)', f.memoryMb), field('Boot order', f.boot), field('Firmware', f.firmware)),
    h('label', null, f.compat, 'Windows / no virtio drivers'),
    field('Port forwards', f.forwards, 'host:guest pairs, comma separated (0 as host picks a free port). Example: 2222:22, 8080:80'),
    field('Notes', f.notes),
    h('div', { class: 'cluster' }, saveBtn, h('small', { class: 'muted' }, 'Hardware changes apply on the next start.')));

  // ISO
  const isoNow = h('p');
  let picker = null;
  const pickerHost = h('div');
  const isoProgress = h('progress', { max: '100', value: '0', 'aria-label': 'ISO download' });
  const isoProgressText = h('span', { class: 'muted' });
  const isoProgressWrap = h('div', { class: 'stack', 'data-space': 'sm', role: 'status', hidden: true }, isoProgressText, isoProgress);
  const attachBtn = h('button', { type: 'button', onclick: () => run(attachBtn, async () => {
    const src = picker?.value();
    if (!src) throw new Error('Choose an ISO to attach first.');
    const iso = await ensureIso(src, (pct, file) => { isoProgressWrap.hidden = false; isoProgress.value = pct; isoProgressText.textContent = `Downloading ${file}: ${pct}%`; });
    isoProgressWrap.hidden = true;
    await vmAction(name, 'iso_attach', { iso });
    toast(`${isoName(iso)} is in the CD drive.`, 'success');
    await poll();
  }).finally(() => { isoProgressWrap.hidden = true; }) }, 'Attach');
  const ejectBtn = h('button', { type: 'button', 'data-variant': 'secondary', onclick: () => run(ejectBtn, () => vmAction(name, 'iso_eject'), 'CD ejected.').then(poll) }, 'Eject');

  // Network
  const netList = h('ul', { class: 'stack', role: 'list', 'data-space': 'sm' });

  // Snapshots
  const snapBody = h('tbody');
  const snapEmpty = h('p', { class: 'muted' }, 'No snapshots yet.');
  const snapTable = h('div', { class: 'table-wrap', hidden: true }, h('table', null, h('caption', { class: 'sr-only' }, `Snapshots of ${name}`),
    h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'Name'), h('th', { scope: 'col' }, 'Taken'), h('th', { scope: 'col' }, 'Memory state'), h('th', { scope: 'col' }, 'Actions'))), snapBody));
  const snapName = h('input', { type: 'text', required: true, pattern: '[A-Za-z0-9._\\-]+', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', placeholder: 'before-upgrade' });
  const snapBtn = h('button', { type: 'submit' }, 'Take snapshot');
  async function loadSnaps() {
    try {
      const list = await api(`/vms/${enc(name)}/snapshots`);
      if (destroyed) return;
      snapEmpty.hidden = list.length > 0; snapTable.hidden = list.length === 0;
      snapBody.replaceChildren(...list.map((s) => {
        const restore = h('button', { type: 'button', 'data-variant': 'secondary', 'aria-label': `Restore snapshot ${s.name}`, onclick: async () => {
          if (!(await confirmDialog({ title: 'Restore snapshot?', text: `Roll ${name} back to "${s.name}". Everything since then is lost.`, label: 'Restore' }))) return;
          await run(restore, () => vmAction(name, 'snapshot_restore', { snapshot: s.name }), `Restored "${s.name}".`); poll();
        } }, 'Restore');
        const del = h('button', { type: 'button', 'data-variant': 'danger', 'aria-label': `Delete snapshot ${s.name}`, onclick: async () => {
          if (!(await confirmDialog({ title: 'Delete snapshot?', text: `Delete the snapshot "${s.name}" of ${name}. This cannot be undone.`, label: 'Delete' }))) return;
          await run(del, () => vmAction(name, 'snapshot_delete', { snapshot: s.name }), `Deleted "${s.name}".`); loadSnaps();
        } }, 'Delete');
        return h('tr', null, h('th', { scope: 'row' }, s.name), h('td', null, s.date && !Number.isNaN(Date.parse(s.date)) ? new Date(s.date).toLocaleString() : s.date || ''), h('td', null, s.vmStateBytes ? fmtBytes(s.vmStateBytes) : 'disk only'), h('td', null, h('div', { class: 'cluster' }, restore, del)));
      }));
    } catch (e) { if (!destroyed && !/no VM named/i.test(e.message)) fail(e); }
  }
  const snapForm = h('form', { class: 'row-form', onsubmit: (e) => {
    e.preventDefault();
    run(snapBtn, async () => { await vmAction(name, 'snapshot_create', { snapshot: snapName.value.trim() }); snapForm.reset(); await loadSnaps(); }, 'Snapshot taken.');
  } }, field('New snapshot name', snapName), snapBtn);

  // Disk: resize + clone
  const diskNow = h('p');
  const sizeIn = h('input', { type: 'number', min: '1', required: true, inputmode: 'numeric' });
  const resizeBtn = h('button', { type: 'submit', 'data-variant': 'secondary' }, 'Grow disk');
  const resizeForm = h('form', { class: 'row-form', onsubmit: (e) => { e.preventDefault(); run(resizeBtn, () => vmAction(name, 'resize', { diskGb: Number(sizeIn.value) }), 'Disk resized. Grow the partition inside the guest.').then(() => { lastConfig = ''; return poll(); }); } },
    field('New size (GB)', sizeIn), resizeBtn);
  const cloneIn = h('input', { type: 'text', required: true, pattern: '[a-z0-9][a-z0-9._\\-]{0,62}', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', placeholder: `${name}-copy` });
  const cloneBtn = h('button', { type: 'submit', 'data-variant': 'secondary' }, 'Clone');
  const cloneForm = h('form', { class: 'row-form', onsubmit: (e) => {
    e.preventDefault();
    const to = cloneIn.value.trim();
    run(cloneBtn, () => vmAction(name, 'clone', { to }), `Cloned to ${to}.`).then((r) => { if (r) location.hash = `#vm=${enc(to)}`; });
  } }, field('Clone to a new VM named', cloneIn), cloneBtn);
  const stoppedOnly = h('p', { class: 'alert', 'data-tone': 'warning', role: 'note' }, 'Stop the VM to resize its disk or clone it.');

  // Serial log
  const log = h('pre', { class: 'log', tabindex: '0', 'aria-label': 'Serial console log' }, '');
  async function loadSerial(btn) {
    await run(btn, async () => {
      const r = await rpc('serial', { name, lines: 200 });
      const text = typeof r === 'string' ? r : Array.isArray(r) ? r.join('\n') : r?.text ?? r?.log ?? (Array.isArray(r?.lines) ? r.lines.join('\n') : JSON.stringify(r, null, 2));
      const atEnd = log.scrollTop + log.clientHeight >= log.scrollHeight - 8;
      log.textContent = text || '(the serial log is empty: the guest has not written to its serial port)';
      if (atEnd) log.scrollTop = log.scrollHeight;
    });
  }
  const serialBtn = h('button', { type: 'button', 'data-variant': 'secondary', onclick: () => loadSerial(serialBtn) }, 'Refresh');
  const serial = h('details', { class: 'card', ontoggle: (e) => { serialOpen = e.currentTarget.open; if (serialOpen) loadSerial(); } },
    h('summary', null, h('strong', null, 'Serial log')),
    h('div', { class: 'stack', 'data-space': 'sm' }, h('div', { class: 'cluster', 'data-justify': 'between' }, h('span', { class: 'muted' }, 'Last 200 lines, refreshed while this is open.'), serialBtn), log));

  // Delete
  const delBtn = h('button', { type: 'button', 'data-variant': 'danger', onclick: async () => {
    const running = vm?.state !== 'stopped';
    if (!(await confirmDialog({ title: `Delete ${name}?`, text: `This deletes the VM "${name}", its disk and its snapshots${running ? ', and powers it off first' : ''}. It cannot be undone.`, label: 'Delete VM', typed: name }))) return;
    const ok = await run(delBtn, () => api(`/vms/${enc(name)}${running ? '?force=1' : ''}`, { method: 'DELETE' }), `${name} deleted.`);
    if (ok) location.hash = '#';
  } }, 'Delete VM');

  const card = (title, ...kids) => h('section', { class: 'card stack', 'aria-label': title }, h('h2', null, title), ...kids);
  body.append(
    h('div', { class: 'grid', 'data-columns': '2' },
      card('Screen', screen, h('p', { class: 'muted' }, 'Refreshes every few seconds. Open the console to use the VM.')),
      card('Live use', cpuEl, memEl)),
    h('div', { class: 'grid', 'data-columns': '2' },
      card('Configuration', configForm),
      h('div', { class: 'stack' },
        card('CD / ISO', isoNow, pickerHost, isoProgressWrap, h('div', { class: 'cluster' }, attachBtn, ejectBtn), h('small', { class: 'muted' }, 'Attach and eject work while the VM is running.')),
        card('Network', netList))),
    card('Snapshots', snapEmpty, snapTable, snapForm, h('small', { class: 'muted' }, 'On a running VM the memory is saved too, so a restore resumes where it was.')),
    card('Disk', diskNow, stoppedOnly, resizeForm, cloneForm),
    serial,
    card('Danger zone', h('p', { class: 'muted' }, 'Deleting a VM removes its disk and snapshots for good.'), h('div', null, delBtn)));
  loadSnaps();

  function fillConfig() {
    f.cpus.value = vm.cpus; f.memoryMb.value = vm.memoryMb; f.boot.value = vm.boot; f.firmware.value = vm.firmware;
    f.compat.checked = !!vm.compat; f.forwards.value = fmtForwards(vm.forwards); f.notes.value = vm.notes || '';
    sizeIn.min = String(vm.diskGb + 1); if (!sizeIn.value || Number(sizeIn.value) <= vm.diskGb) sizeIn.value = vm.diskGb + 1;
  }

  function update() {
    if (!data.loaded) return;
    const next = data.vms.find((v) => v.name === name);
    if (!next) {
      missing.textContent = `There is no VM named "${name}" on this server. It may have been deleted.`;
      missing.hidden = false; body.hidden = true; actions.replaceChildren(h('a', { class: 'button', href: '#' }, 'Back to the VM list')); badge.hidden = true; sub.textContent = ''; lastState = null;
      return;
    }
    vm = next; missing.hidden = true; body.hidden = false; badge.hidden = false;
    const stopped = vm.state === 'stopped';
    const shown = () => { if (img.src) screenNote.hidden = true; };
    if (lastState !== vm.state) {
      lastState = vm.state;
      badge.textContent = vm.state;
      if (stateTone[vm.state]) badge.dataset.tone = stateTone[vm.state]; else delete badge.dataset.tone;
      const extra = stopped ? [] : [
        h('button', { type: 'button', 'data-variant': 'secondary', onclick: async (e) => { const b = e.currentTarget; if (await confirmDialog({ title: 'Reset the VM?', text: `Hard reset ${name}, like pressing the reset button. Unsaved work in the guest is lost.`, label: 'Reset' })) run(b, () => vmAction(name, 'reset'), `${name} was reset.`); } }, 'Reset'),
        h('button', { type: 'button', 'data-variant': 'danger', onclick: async (e) => { const b = e.currentTarget; if (await confirmDialog({ title: 'Power off now?', text: `Cut the power to ${name} without shutting the guest down.`, label: 'Power off' })) run(b, () => vmAction(name, 'kill'), `${name} powered off.`).then(poll); } }, 'Power off'),
      ];
      actions.replaceChildren(...vmButtons(vm), ...extra);
      screenNote.textContent = stopped ? 'Stopped' : 'Loading screen…'; screenNote.hidden = false;
      if (stopped) { shot.clear(); screen.removeAttribute('href'); screen.setAttribute('aria-disabled', 'true'); } else { screen.href = `#console=${enc(name)}`; screen.removeAttribute('aria-disabled'); shot.load().then(shown); }
      stoppedOnly.hidden = stopped;
      for (const el of [sizeIn, resizeBtn, cloneIn, cloneBtn]) el.disabled = !stopped;
    } else if (!stopped && tickNo % 2 === 0) shot.load().then(shown);
    sub.textContent = [`${String(vm.accel || '').toUpperCase()} acceleration`, stopped ? 'not running' : `up ${fmtAgo(vm.startedAt)}`, vm.pid ? `pid ${vm.pid}` : null, `created ${new Date(vm.createdAt).toLocaleString()}`].filter(Boolean).join(' · ');

    const cfg = JSON.stringify([vm.cpus, vm.memoryMb, vm.boot, vm.firmware, vm.compat, vm.forwards, vm.notes, vm.diskGb, vm.iso]);
    if (cfg !== lastConfig) {
      lastConfig = cfg;
      if (!dirty) fillConfig();
      isoNow.replaceChildren('In the drive: ', vm.iso ? h('code', null, isoName(vm.iso)) : h('span', { class: 'muted' }, 'nothing'));
      ejectBtn.disabled = !vm.iso;
      if (lastIso !== vm.iso || !picker) { lastIso = vm.iso; picker = isoPicker({ current: vm.iso }); pickerHost.replaceChildren(picker.el); }
      const fw = vm.forwards || [];
      netList.replaceChildren(...(fw.length ? fw.map((x) => {
        const addr = `127.0.0.1:${x.host}`;
        const ssh = x.guest === 22 && (x.proto || 'tcp') === 'tcp' ? `ssh -p ${x.host} user@127.0.0.1` : null;
        return h('li', { class: 'stack', 'data-space': 'sm' },
          h('div', { class: 'copy-line' }, h('code', null, `${addr} -> ${x.guest}${x.proto === 'udp' ? '/udp' : ''}`),
            h('button', { type: 'button', 'data-variant': 'ghost', 'aria-label': `Copy ${addr}`, onclick: () => copyText(addr) }, 'Copy')),
          ssh && h('div', { class: 'copy-line' }, h('code', null, ssh), h('button', { type: 'button', 'data-variant': 'secondary', 'aria-label': 'Copy the ssh command', onclick: () => copyText(ssh) }, 'Copy ssh')));
      }) : [h('li', { class: 'muted' }, 'No port forwards. Add host:guest pairs in the configuration.')]),
      h('li', null, h('small', { class: 'muted' }, 'Forwards listen on the server\'s 127.0.0.1. Replace "user" with a guest account.')));
    }
    diskNow.textContent = `${vm.diskGb} GB virtual disk, ${fmtBytes(vm.diskBytes)} used on the host.`;

    const hist = data.history[name] || [];
    if (hist.length > 1 && !stopped) {
      const last = hist[hist.length - 1];
      cpuChart.draw('line', hist.map((p) => ({ time: new Date(p.ts), 'CPU %': p.cpuPct })), { title: `CPU: ${last.cpuPct}% (100% = one host core)`, height: 180, xFormat: fmtClock, format: (v) => `${v}%`, zero: true, legend: false });
      memChart.draw('area', hist.map((p) => ({ time: new Date(p.ts), 'Memory MB': p.rssMb })), { title: `Memory: ${last.rssMb} MB of ${fmtMb(vm.memoryMb)}`, height: 180, xFormat: fmtClock, format: (v) => `${Math.round(v)} MB`, zero: true, legend: false });
    } else {
      cpuChart.empty(stopped ? 'CPU: the VM is not running.' : 'CPU: collecting samples…');
      memChart.empty(stopped ? 'Memory: the VM is not running.' : 'Memory: collecting samples…');
    }
    if (serialOpen && tickNo % 2 === 0) loadSerial();
  }
  return { update, destroy() { destroyed = true; shot.destroy(); cpuChart.destroy(); memChart.destroy(); } };
}

// ---------------------------------------------------------------- view: ISO manager
function isosView() {
  const tbody = h('tbody');
  const empty = h('p', { class: 'muted', hidden: true }, 'The ISO store is empty. Download one from the catalog below or add one by URL.');
  const table = h('div', { class: 'table-wrap' }, h('table', null, h('caption', { class: 'sr-only' }, 'ISOs in the store'),
    h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'Name'), h('th', { scope: 'col' }, 'Size'), h('th', { scope: 'col' }, 'Status'), h('th', { scope: 'col' }, 'Actions'))), tbody));
  const catList = h('ul', { class: 'stack', role: 'list', 'data-space': 'sm' });
  const src = h('input', { type: 'text', required: true, placeholder: 'https://example.com/installer.iso', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', inputmode: 'url' });
  const addBtn = h('button', { type: 'submit' }, 'Add ISO');
  let destroyed = false, timer = null, catalog = [], sig = '', catSig = '';

  const add = (source, btn) => run(btn, async () => {
    const r = await api('/isos', { method: 'POST', body: { src: source } });
    toast(r.accepted ? `Downloading ${isoTargetName(source, catalog) || source}…` : `${r.name} is in the store.`, r.accepted ? undefined : 'success');
    await load();
  });

  async function load() {
    clearTimeout(timer);
    try {
      const list = await isoList();
      if (destroyed) return;
      setNet(null);
      const next = JSON.stringify(list.map((i) => [i.name, i.status, i.bytes]));
      if (next !== sig) {
        sig = next;
        empty.hidden = list.length > 0; table.hidden = list.length === 0;
        tbody.replaceChildren(...list.map((i) => {
          const del = h('button', { type: 'button', 'data-variant': 'danger', 'aria-label': `Delete ${i.name}`, disabled: i.status !== 'ready', onclick: async () => {
            const users = data.vms.filter((v) => isoName(v.iso) === i.name).map((v) => v.name);
            if (!(await confirmDialog({ title: 'Delete ISO?', text: `Delete ${i.name} from the store.${users.length ? ` It is in the CD drive of: ${users.join(', ')}.` : ''}`, label: 'Delete' }))) return;
            await run(del, () => api(`/isos/${enc(i.name)}`, { method: 'DELETE' }), `${i.name} deleted.`); load();
          } }, 'Delete');
          const status = i.status === 'downloading'
            ? h('div', { class: 'stack', 'data-space': 'sm' }, h('progress', { max: '100', value: String(i.progress ?? 0), 'aria-label': `Downloading ${i.name}`, 'data-iso': i.name }), h('small', { 'data-iso-pct': i.name }, `Downloading: ${i.progress ?? 0}%`))
            : h('span', { class: 'badge', 'data-tone': 'success' }, 'ready');
          return h('tr', null, h('th', { scope: 'row', class: 'mono' }, i.name), h('td', null, i.status === 'ready' ? fmtBytes(i.bytes) : ''), h('td', null, status), h('td', null, del));
        }));
      }
      for (const i of list) if (i.status === 'downloading') {
        const p = tbody.querySelector(`progress[data-iso="${CSS.escape(i.name)}"]`); if (p) p.value = i.progress ?? 0;
        const t = tbody.querySelector(`[data-iso-pct="${CSS.escape(i.name)}"]`); if (t) t.textContent = `Downloading: ${i.progress ?? 0}%`;
      }
      const names = new Set(list.map((i) => i.name));
      const nextCat = JSON.stringify(catalog.map((c) => [c.id, names.has(isoTargetName(c.id, catalog))]));
      if (nextCat !== catSig) {
        catSig = nextCat;
        catList.replaceChildren(...catalog.map((c) => {
          const have = names.has(isoTargetName(c.id, catalog));
          const b = h('button', { type: 'button', 'data-variant': 'secondary', disabled: have, 'aria-label': have ? `${c.title} is in the store` : `Download ${c.title}`, onclick: () => add(c.id, b) }, have ? 'In the store' : 'Download');
          return h('li', { class: 'cluster', 'data-justify': 'between' }, h('div', null, h('strong', null, c.title), h('br'), h('small', { class: 'muted mono' }, c.id)), b);
        }));
      }
      timer = setTimeout(load, list.some((i) => i.status === 'downloading') ? 1000 : 5000);
    } catch (e) {
      if (e instanceof AuthError || destroyed) return;
      if (e.network) setNet(e.message); else fail(e);
      timer = setTimeout(load, 5000);
    }
  }

  main.replaceChildren(
    h('header', { class: 'stack', 'data-space': 'sm' }, h('h1', null, 'ISOs'), h('p', { class: 'muted' }, 'Installer and live images kept on the server. Attach one to a VM to boot from it.')),
    h('section', { class: 'card stack', 'aria-label': 'ISO store' }, h('h2', null, 'In the store'), empty, table),
    h('section', { class: 'card stack', 'aria-label': 'Add an ISO' }, h('h2', null, 'Add by URL'),
      h('form', { class: 'row-form', onsubmit: (e) => { e.preventDefault(); add(src.value.trim(), addBtn).then((ok) => { if (ok) src.value = ''; }); } },
        field('URL, catalog id or a path on the server', src), addBtn)),
    h('section', { class: 'card stack', 'aria-label': 'Catalog' }, h('h2', null, 'Catalog'), catList));
  isoCatalog().then((c) => { catalog = c; load(); }).catch((e) => { fail(e); load(); });
  return { destroy() { destroyed = true; clearTimeout(timer); } };
}

// ---------------------------------------------------------------- views: W3BS Fleet
// Machines in the owner's W3BS Fleet (w3bs.org/fleet). The server reaches them through the `w3bs` CLI, so
// every call is slow (1-3 s, minutes for downloads): nothing here blocks the page, each card has its own
// pending state and shows its own errors.
const FLEET_URL = 'https://w3bs.org/fleet';
const fleetCache = { machines: null, status: new Map(), at: new Map(), catalog: new Map() };
const cachedStatus = (machine) => (Date.now() - (fleetCache.at.get(machine) || 0) < 300000 ? fleetCache.status.get(machine) : null);
const keepStatus = (st) => { fleetCache.status.set(st.machine, st); fleetCache.at.set(st.machine, Date.now()); return st; };
const fmtElapsed = (ms) => { const s = Math.floor(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const shortQemu = (q) => String(q).replace(/^QEMU emulator version /, '').replace(/\s*\(.*$/, '');
const fleetLink = () => h('a', { href: FLEET_URL, target: '_blank', rel: 'noopener' }, 'w3bs.org/fleet');
const execOffHelp = () => h('p', null, 'Run commands is off. On the machine: ', h('code', null, 'w3bs fleet allow-exec on'), ', then grant Run commands at ', fleetLink(), '.');
const skeletonLines = (label, n = 4) => h('div', { class: 'stack', 'data-space': 'sm', 'aria-busy': 'true', 'aria-label': label }, Array.from({ length: n }, () => h('span', { class: 'skeleton' }, '…')));

/**
 * One pending state for a card: while fn runs, every button in `scope` is disabled, `statusEl` says what is
 * happening (with a clock for long calls) and a failure lands in `errEl`, next to what caused it.
 */
function cardBusy(scope, statusEl, errEl) {
  let busy = false;
  const act = async (label, fn, okMessage) => {
    if (busy) return undefined;
    busy = true;
    const started = Date.now();
    const off = [...scope.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled)')];
    for (const b of off) b.disabled = true;
    scope.setAttribute('aria-busy', 'true');
    errEl.hidden = true;
    let waiting = 0;
    const tick = () => { statusEl.textContent = waiting ? `${label} ${limitNote(waiting)}` : `${label} ${fmtElapsed(Date.now() - started)}`; };
    const onWait = (ms) => { waiting = ms; tick(); };
    tick(); statusEl.hidden = false;
    const clock = setInterval(tick, 1000);
    try {
      const r = await fn({ onWait });
      if (okMessage) toast(okMessage, 'success');
      return r === undefined ? true : r;
    } catch (e) {
      if (!(e instanceof AuthError)) { errEl.textContent = e?.message || String(e); errEl.hidden = false; }
      return undefined;
    } finally {
      clearInterval(clock);
      busy = false;
      statusEl.hidden = true;
      scope.removeAttribute('aria-busy');
      for (const b of off) b.disabled = false;
    }
  };
  act.busy = () => busy;
  return act;
}

/** What fleet_status found, as a facts list plus the fix it names. */
function fleetStatusFacts(st) {
  return h('div', { class: 'stack', 'data-space': 'sm' },
    h('dl', { class: 'facts' },
      h('dt', null, 'hqvm'), h('dd', null, st.hqvm ? h('code', null, st.hqvm) : h('span', { class: 'badge', 'data-tone': 'warning' }, 'not installed')),
      h('dt', null, 'QEMU'), h('dd', null, st.qemu ? shortQemu(st.qemu) : h('span', { class: 'badge', 'data-tone': 'warning' }, 'not installed')),
      h('dt', null, 'KVM'), h('dd', null, h('span', { class: 'badge', 'data-tone': st.kvm ? 'success' : 'warning' }, st.kvm ? 'yes' : 'no'), st.kvm ? '' : ' (slow emulation)'),
      h('dt', null, 'Node.js'), h('dd', null, st.node || 'not found'),
      h('dt', null, 'VMs'), h('dd', null, st.vms == null ? 'unknown until hqvm is installed' : `${st.running ?? 0} of ${st.vms} running`)),
    st.hint && h('p', { class: 'alert', 'data-tone': 'warning', role: 'note' }, st.hint));
}

/** Install / Upgrade hqvm on a machine: a button plus a region for the progress, the result and any error. */
function fleetInstaller(machine, onDone) {
  const out = h('div', { class: 'stack', 'data-space': 'sm', hidden: true });
  const btn = h('button', { type: 'button', 'data-variant': 'secondary', onclick: async () => {
    const started = Date.now();
    const clockText = h('span');
    let waiting = 0;
    const tick = () => { clockText.textContent = waiting ? limitNote(waiting) : `Installing hqvm on ${machine}… ${fmtElapsed(Date.now() - started)}. npm runs there as the fleet agent's user; this can take a few minutes.`; };
    tick();
    const clock = setInterval(tick, 1000);
    out.replaceChildren(h('div', { class: 'stack', 'data-space': 'sm', role: 'status' }, clockText, h('progress', { 'aria-label': `Installing hqvm on ${machine}` })));
    out.hidden = false;
    btn.disabled = true; btn.setAttribute('aria-busy', 'true');
    try {
      const r = await fleetRun(() => rpc('fleet_install', { machine }), { onWait: (ms) => { waiting = ms; tick(); } });
      const { log, ...st } = r;
      keepStatus(st);
      out.replaceChildren(h('p', { class: 'alert', 'data-tone': 'success', role: 'status' }, `hqvm ${st.hqvm || ''} is installed on ${machine}.`), log ? h('pre', { class: 'log', tabindex: '0', 'aria-label': 'Install log' }, log) : '');
      onDone?.(st);
    } catch (e) {
      if (!(e instanceof AuthError)) out.replaceChildren(h('p', { class: 'alert', 'data-tone': 'danger', role: 'alert' }, e?.message || String(e)));
    } finally { clearInterval(clock); btn.disabled = false; btn.removeAttribute('aria-busy'); }
  } }, 'Install hqvm');
  return { btn, out, label(st) { btn.textContent = st?.hqvm ? 'Upgrade hqvm' : 'Install hqvm'; } };
}

function fleetView() {
  let destroyed = false, loading = false;
  const errBox = h('div', { class: 'alert stack', 'data-tone': 'danger', role: 'alert', hidden: true });
  const summary = h('p', { class: 'muted' }, 'Machines in your W3BS Fleet. hqvm runs on each one through its fleet agent, so this works behind NAT.');
  const grid = h('div', { class: 'grid', 'data-columns': '3' });
  const refreshBtn = h('button', { type: 'button', 'data-variant': 'secondary', onclick: () => load(true) }, 'Refresh');
  const cards = new Map();
  main.replaceChildren(
    h('header', { class: 'cluster', 'data-justify': 'between' },
      h('div', { class: 'stack', 'data-space': 'sm' }, h('h1', null, 'Fleet'), summary), refreshBtn),
    errBox,
    h('section', { class: 'stack', 'aria-label': 'Fleet machines' }, grid));

  function makeCard(m) {
    const badge = h('span', { class: 'badge' });
    const title = h('h2');
    const facts = h('dl', { class: 'facts' });
    const body = h('div', { class: 'stack', 'data-space': 'sm' });
    const buttons = h('div', { class: 'cluster' });
    const manage = h('a', { class: 'button', href: `#fleet=${enc(m.name)}` }, 'Manage VMs');
    const installer = fleetInstaller(m.name, (st) => { c.showStatus(st); });
    const el = h('article', { class: 'card stack fleet-card', 'data-space': 'sm' },
      h('header', { class: 'cluster', 'data-justify': 'between' }, title, badge), facts, body, buttons, installer.out);
    const c = {
      el, m,
      setMachine(next) {
        c.m = m = next;
        title.replaceChildren(m.canRun ? h('a', { href: `#fleet=${enc(m.name)}` }, m.name) : m.name);
        badge.textContent = m.online ? 'online' : 'offline';
        if (m.online) badge.dataset.tone = 'success'; else delete badge.dataset.tone;
        facts.replaceChildren(
          ...(m.hostname && m.hostname !== m.name ? [h('dt', null, 'Hostname'), h('dd', null, m.hostname)] : []),
          ...(m.os ? [h('dt', null, 'OS'), h('dd', null, m.os)] : []),
          h('dt', null, 'Last seen'), h('dd', null, m.lastSeen ? h('time', { datetime: m.lastSeen, title: new Date(m.lastSeen).toLocaleString() }, `${fmtAgo(m.lastSeen)} ago`) : 'never'));
        if (!m.canRun) { body.replaceChildren(execOffHelp()); buttons.replaceChildren(h('a', { class: 'button', 'data-variant': 'secondary', href: FLEET_URL, target: '_blank', rel: 'noopener' }, 'Open w3bs.org/fleet')); }
      },
      showStatus(st) {
        installer.label(st);
        manage.textContent = st.vms ? `Manage ${st.vms} VM${st.vms === 1 ? '' : 's'}` : 'Manage VMs';
        body.replaceChildren(fleetStatusFacts(st));
        buttons.replaceChildren(st.hqvm ? manage : '', installer.btn);
      },
      async loadStatus(fresh) {
        if (!m.canRun) return;
        if (!m.online) { body.replaceChildren(h('p', { class: 'muted' }, 'Offline: its status shows when the fleet agent is back.')); buttons.replaceChildren(); return; }
        const cached = cachedStatus(m.name);
        if (cached && !fresh) { c.showStatus(cached); return; }
        const say = h('small', { class: 'muted', role: 'status' }, 'Asking the machine what it has…');
        body.replaceChildren(skeletonLines(`Checking ${m.name}`), say); buttons.replaceChildren();
        el.setAttribute('aria-busy', 'true');
        try {
          const st = keepStatus(await fleetStatus(m.name, { background: true, alive: () => !destroyed, onWait: (ms) => { say.textContent = ms ? limitNote(ms) : 'Asking the machine what it has…'; } }));
          if (!destroyed) c.showStatus(st);
        } catch (e) {
          if (destroyed || e instanceof AuthError) return;
          body.replaceChildren(h('p', { class: 'alert', 'data-tone': 'danger', role: 'alert' }, e.message));
          buttons.replaceChildren(h('button', { type: 'button', 'data-variant': 'secondary', onclick: () => c.loadStatus(true) }, 'Try again'));
        } finally { el.removeAttribute('aria-busy'); }
      },
    };
    c.setMachine(m);
    return c;
  }

  function show(machines) {
    const order = [...machines].sort((a, b) => (b.canRun - a.canRun) || (b.online - a.online) || a.name.localeCompare(b.name));
    const seen = new Set();
    for (const m of order) {
      seen.add(m.name);
      let c = cards.get(m.name);
      if (!c) { c = makeCard(m); cards.set(m.name, c); } else c.setMachine(m);
      grid.append(c.el);
    }
    for (const [name, c] of cards) if (!seen.has(name)) { c.el.remove(); cards.delete(name); }
    const can = machines.filter((m) => m.canRun).length, on = machines.filter((m) => m.online).length;
    summary.textContent = machines.length
      ? `${machines.length} machine${machines.length === 1 ? '' : 's'} in your W3BS Fleet · ${on} online · ${can} allow${can === 1 ? 's' : ''} Run commands`
      : 'Your W3BS Fleet has no machines yet.';
  }

  async function load(fresh) {
    if (loading) return;
    loading = true;
    refreshBtn.disabled = true; refreshBtn.setAttribute('aria-busy', 'true');
    errBox.hidden = true;
    if (!fleetCache.machines && !cards.size) grid.replaceChildren(...Array.from({ length: 3 }, () => h('article', { class: 'card' }, skeletonLines('Loading the fleet', 5))));
    try {
      const machines = await rpc('fleet_list').catch(async (e) => { if (!e?.network) throw e; await sleep(800); return rpc('fleet_list'); });
      if (destroyed) return;
      fleetCache.machines = machines;
      if (!cards.size) grid.replaceChildren();
      show(machines);
      if (!machines.length) grid.replaceChildren(h('div', { class: 'card stack' }, h('h2', null, 'No machines yet'), h('p', { class: 'muted' }, 'Add a machine at ', fleetLink(), ': install the w3bs CLI on it and run ', h('code', null, 'w3bs fleet join'), '.')));
      // Each status is its own slow round trip: ask them all at once, each card fills in when its answer lands.
      await Promise.all([...cards.values()].map((c) => c.loadStatus(fresh)));
    } catch (e) {
      if (destroyed || e instanceof AuthError) return;
      if (!cards.size) grid.replaceChildren();
      // The server names the fix (install the w3bs CLI, or log in): show it as it is.
      errBox.replaceChildren(h('strong', null, 'The server could not list your W3BS Fleet.'), h('p', null, e.message),
        h('p', null, 'The fix runs on the machine where ', h('code', null, 'hqvm serve'), ' is running (', session.base.replace(/^https?:\/\//, ''), '). Your machines are listed at ', fleetLink(), '.'),
        h('div', null, h('button', { type: 'button', 'data-variant': 'secondary', onclick: () => load(true) }, 'Try again')));
      errBox.hidden = false;
    } finally { loading = false; refreshBtn.disabled = false; refreshBtn.removeAttribute('aria-busy'); }
  }

  if (fleetCache.machines) show(fleetCache.machines);
  load(false);
  return { wantStats: false, destroy() { destroyed = true; } };
}

/** A VM on a fleet machine: the local card's facts, plus remote control by screenshot and keystrokes. */
function fleetVmCard(machine, vm0, ctx) {
  let vm = vm0, state = null, dead = false, live = false, shotBusy = false, shotTimer = null, snapsLoaded = false, picker = null, lastIso;
  const name = vm.name;
  const on = (op, args = {}, opts) => rpcOn(machine, op, { name, ...args }, { alive: () => !dead, ...opts });
  const badge = h('span', { class: 'badge' });
  const img = h('img', { alt: `Screen of ${name} on ${machine}`, hidden: true });
  const note = h('span', null, 'Stopped');
  const screen = h('button', { type: 'button', class: 'screen', onclick: () => { if (vm.state === 'stopped') return; live = true; syncShot(); loadShot(); } }, img, note);
  const shotInfo = h('small', { class: 'muted', role: 'status' });
  const liveBtn = h('button', { type: 'button', 'data-variant': 'ghost', onclick: () => { live = !live; syncShot(); if (live) loadShot(); else clearTimeout(shotTimer); } });
  const facts = h('dl', { class: 'facts' });
  const status = h('p', { class: 'muted', role: 'status', hidden: true });
  const err = h('p', { class: 'alert', 'data-tone': 'danger', role: 'alert', hidden: true });
  const buttons = h('div', { class: 'cluster' });

  // Type text + special keys: enough to drive an installer from the screenshot.
  const text = h('textarea', { rows: '2', autocapitalize: 'none', autocomplete: 'off', spellcheck: 'false' });
  const enter = h('input', { type: 'checkbox', role: 'switch', checked: true });
  const typeBtn = h('button', { type: 'submit' }, 'Type it');
  const afterKeys = () => { if (live) { clearTimeout(shotTimer); shotTimer = setTimeout(loadShot, 700); } };
  const keyBtn = (label, keys) => h('button', { type: 'button', 'data-variant': 'secondary', 'aria-label': `Send ${label} to ${name}`, onclick: () => act(`Sending ${label}…`, (o) => on('send_keys', { keys }, o)).then(afterKeys) }, label);
  const control = h('details', null, h('summary', null, 'Keyboard'),
    h('div', { class: 'stack', 'data-space': 'sm' },
      h('form', { class: 'stack', 'data-space': 'sm', onsubmit: (e) => {
        e.preventDefault();
        if (!text.value && !enter.checked) return;
        const t = text.value.replace(/\r\n/g, '\n') + (enter.checked ? '\n' : '');
        act('Typing…', async (o) => { await on('type_text', { text: t }, o); text.value = ''; }).then(afterKeys);
      } },
        field(`Type text into ${name}`, text, 'Typed as keystrokes on a US keyboard layout.'),
        h('div', { class: 'cluster', 'data-justify': 'between' }, h('label', null, enter, 'Press Enter after'), typeBtn)),
      h('div', { class: 'cluster', role: 'group', 'aria-label': 'Special keys' },
        keyBtn('Enter', ['ret']), keyBtn('Esc', ['esc']), keyBtn('Tab', ['tab']), keyBtn('Up', ['up']), keyBtn('Down', ['down']), keyBtn('Ctrl+Alt+Del', ['ctrl-alt-delete']))));

  // Snapshots: loaded when the section is opened.
  const snapList = h('div', null, h('p', { class: 'muted' }, 'Open to load.'));
  const snapName = h('input', { type: 'text', required: true, pattern: '[A-Za-z0-9._\\-]+', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', placeholder: 'before-upgrade' });
  async function loadSnaps() {
    snapsLoaded = true;
    snapList.replaceChildren(skeletonLines(`Loading the snapshots of ${name}`, 2));
    try {
      const list = await on('snapshots', {}, { read: true });
      if (dead) return;
      snapList.replaceChildren(list.length
        ? h('div', { class: 'table-wrap' }, h('table', null, h('caption', { class: 'sr-only' }, `Snapshots of ${name}`),
          h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'Name'), h('th', { scope: 'col' }, 'Taken'), h('th', { scope: 'col' }, 'Memory state'))),
          h('tbody', null, list.map((s) => h('tr', null, h('th', { scope: 'row' }, s.name), h('td', null, s.date && !Number.isNaN(Date.parse(s.date)) ? new Date(s.date).toLocaleString() : s.date || ''), h('td', null, s.vmStateBytes ? fmtBytes(s.vmStateBytes) : 'disk only'))))))
        : h('p', { class: 'muted' }, 'No snapshots yet.'));
    } catch (e) { if (!dead && !(e instanceof AuthError)) snapList.replaceChildren(h('p', { class: 'alert', 'data-tone': 'danger', role: 'alert' }, e.message)); }
  }
  const snaps = h('details', { ontoggle: (e) => { if (e.currentTarget.open && !snapsLoaded) loadSnaps(); } }, h('summary', null, 'Snapshots'),
    h('div', { class: 'stack', 'data-space': 'sm' }, snapList,
      h('form', { class: 'row-form', onsubmit: (e) => {
        e.preventDefault();
        const s = snapName.value.trim();
        act(`Taking snapshot "${s}"…`, async (o) => { await on('snapshot_create', { snapshot: s }, o); snapName.form.reset(); }, `Snapshot "${s}" taken on ${machine}.`).then((ok) => { if (ok) loadSnaps(); });
      } }, field('New snapshot name', snapName), h('button', { type: 'submit', 'data-variant': 'secondary' }, 'Take snapshot'))));

  // CD / ISO: from this machine's store and catalog.
  const isoNow = h('p');
  const pickerHost = h('div');
  const ejectBtn = h('button', { type: 'button', 'data-variant': 'secondary', onclick: () => act('Ejecting…', (o) => on('iso_eject', {}, o), 'CD ejected.').then((ok) => { if (ok) ctx.reload(); }) }, 'Eject');
  const attachBtn = h('button', { type: 'button', onclick: () => {
    const src = picker?.value();
    if (!src) { err.textContent = 'Choose an ISO to attach first.'; err.hidden = false; return; }
    act(`Attaching ${isoName(src)}… If it is not in the store of ${machine} yet it downloads there first.`, (o) => on('iso_attach', { iso: src }, o), `${isoName(src)} is in the CD drive of ${name}.`).then((ok) => { if (ok) { ctx.isoChanged(); ctx.reload(); } });
  } }, 'Attach');
  const mountPicker = () => { lastIso = vm.iso; picker = isoPicker({ current: vm.iso, source: ctx.isoSource, where: machine }); pickerHost.replaceChildren(picker.el); };
  const cd = h('details', { ontoggle: (e) => { if (e.currentTarget.open && !picker) mountPicker(); } }, h('summary', null, 'CD / ISO'),
    h('div', { class: 'stack', 'data-space': 'sm' }, isoNow, pickerHost, h('div', { class: 'cluster' }, attachBtn, ejectBtn)));

  const el = h('article', { class: 'card stack vm-card', 'data-space': 'sm' },
    h('header', { class: 'cluster', 'data-justify': 'between' }, h('h2', null, name), badge),
    screen, h('div', { class: 'cluster', 'data-justify': 'between' }, shotInfo, liveBtn),
    facts, status, err, buttons, control, snaps, cd);
  const act = cardBusy(el, status, err);

  function syncShot() {
    const stopped = vm.state === 'stopped';
    liveBtn.hidden = stopped || (!live && !img.src);
    liveBtn.textContent = live ? 'Pause preview' : 'Resume preview';
    screen.setAttribute('aria-label', stopped ? `${name} is stopped` : live ? `Refresh the screen of ${name} now` : `Show the screen of ${name}`);
    screen.disabled = stopped;
    if (stopped) { shotInfo.textContent = ''; return; }
    if (!live) shotInfo.textContent = img.src ? 'Preview paused.' : 'Select the screen to load a screenshot.';
    else if (!img.src) shotInfo.textContent = 'Loading the screen…';
  }
  async function loadShot() {
    clearTimeout(shotTimer);
    if (dead || shotBusy || !live || vm.state === 'stopped') return;
    if (document.hidden) { shotTimer = setTimeout(loadShot, 5000); return; }
    shotBusy = true;
    if (!img.src) { note.textContent = 'Loading screen…'; note.hidden = false; }
    try {
      const r = await on('screenshot', {}, { background: true, read: true, onWait: (ms) => { if (ms) shotInfo.textContent = limitNote(ms); } });
      if (dead) return;
      img.src = `data:${r.mime || 'image/png'};base64,${r.base64}`;
      img.hidden = false; note.hidden = true;
      shotInfo.textContent = `Screenshot from ${fmtClock(Date.now())}. Refreshes about every 5 s, slower when the fleet's limit of 10 runs a minute is reached.`;
    } catch (e) {
      if (dead || e instanceof AuthError) return;
      shotInfo.textContent = `No screenshot: ${e.message}`;
    } finally {
      shotBusy = false;
      if (!dead && live && vm.state !== 'stopped') shotTimer = setTimeout(loadShot, 5000);
      if (!dead) syncShot();
    }
  }

  const b = (label, pending, fn, variant, ok, after) => h('button', { type: 'button', 'data-variant': variant, onclick: () => act(pending, fn, ok).then((r) => { if (r) { after?.(); ctx.reload(); } }) }, label);
  function drawButtons() {
    const out = [];
    if (vm.state === 'stopped') out.push(b('Start', `Starting ${name}…`, (o) => on('start', {}, o), undefined, `${name} started on ${machine}.`, () => { live = true; }));
    else {
      out.push(b('Stop', `Shutting ${name} down…`, (o) => on('stop', {}, o), 'secondary', `${name} stopped.`));
      out.push(vm.state === 'paused' ? b('Resume', `Resuming ${name}…`, (o) => on('resume', {}, o), 'secondary') : b('Pause', `Pausing ${name}…`, (o) => on('pause', {}, o), 'secondary'));
      out.push(h('button', { type: 'button', 'data-variant': 'danger', onclick: async () => {
        if (!(await confirmDialog({ title: 'Power off now?', text: `Cut the power to ${name} on ${machine} without shutting the guest down.`, label: 'Power off' }))) return;
        if (await act(`Powering ${name} off…`, (o) => on('kill', {}, o), `${name} powered off.`)) ctx.reload();
      } }, 'Kill'));
    }
    out.push(h('button', { type: 'button', 'data-variant': 'danger', onclick: async () => {
      const running = vm.state !== 'stopped';
      if (!(await confirmDialog({ title: `Delete ${name}?`, text: `This deletes the VM "${name}" on ${machine}, its disk and its snapshots${running ? ', and powers it off first' : ''}. It cannot be undone.`, label: 'Delete VM', typed: name }))) return;
      if (await act(`Deleting ${name}…`, (o) => on('remove', running ? { force: true } : {}, o), `${name} deleted on ${machine}.`)) ctx.reload();
    } }, 'Delete'));
    buttons.replaceChildren(...out);
  }

  function update(next) {
    vm = next;
    if (state !== vm.state && !act.busy()) {
      const was = state;
      state = vm.state;
      badge.textContent = vm.state;
      if (stateTone[vm.state]) badge.dataset.tone = stateTone[vm.state]; else delete badge.dataset.tone;
      drawButtons();
      const stopped = vm.state === 'stopped';
      for (const x of [text, enter, typeBtn, ...control.querySelectorAll('[role="group"] button')]) x.disabled = stopped;
      if (stopped) { live = false; clearTimeout(shotTimer); img.removeAttribute('src'); img.hidden = true; note.textContent = 'Stopped'; note.hidden = false; }
      else if (!img.src) { note.textContent = live ? 'Loading screen…' : 'Show screen'; note.hidden = false; }
      syncShot();
      if (live && was !== null) loadShot();
    }
    const fw = vm.forwards || [];
    facts.replaceChildren(
      h('dt', null, 'CPU'), h('dd', null, `${vm.cpus} vCPU${vm.cpus === 1 ? '' : 's'}`),
      h('dt', null, 'Memory'), h('dd', null, fmtMb(vm.memoryMb)),
      h('dt', null, 'Disk'), h('dd', null, `${vm.diskGb} GB (${fmtBytes(vm.diskBytes)} used)`),
      h('dt', null, 'ISO'), h('dd', null, isoName(vm.iso) || 'none'),
      h('dt', null, 'Forwards'), h('dd', { class: 'mono' }, fw.length ? fw.map((f) => `127.0.0.1:${f.host} -> ${f.guest}`).join(', ') : 'none'));
    isoNow.replaceChildren('In the drive: ', vm.iso ? h('code', null, isoName(vm.iso)) : h('span', { class: 'muted' }, 'nothing'));
    if (!act.busy()) ejectBtn.disabled = !vm.iso;
    if (picker && lastIso !== vm.iso) mountPicker();
  }
  update(vm);
  return { el, update, busy: () => act.busy(), destroy() { dead = true; clearTimeout(shotTimer); } };
}

function fleetMachineView(machine) {
  let destroyed = false, status = cachedStatus(machine) || null, listTimer = null, listBusy = false, isoCache = null, isoTimer = null;
  const on = (op, args, opts) => rpcOn(machine, op, args, { alive: () => !destroyed, ...opts });
  const known = fleetCache.machines?.find((m) => m.name === machine);
  const badge = h('span', { class: 'badge', hidden: !known }, known?.online ? 'online' : 'offline');
  if (known?.online) badge.dataset.tone = 'success';
  const crumbs = h('nav', { class: 'breadcrumbs', 'aria-label': 'Breadcrumb' }, h('ol', null, h('li', null, h('a', { href: '#fleet' }, 'Fleet')), h('li', null, h('a', { href: `#fleet=${enc(machine)}`, 'aria-current': 'page' }, machine))));
  const statusBody = h('div');
  const installer = fleetInstaller(machine, (st) => { showStatus(st); loadVms(); loadIsos(); });
  const refreshBtn = h('button', { type: 'button', 'data-variant': 'secondary', onclick: () => refreshAll(true) }, 'Refresh');
  const newBtn = h('button', { type: 'button', hidden: true, onclick: () => createDialog({ machine, isoSource, onCreated: () => { isoCache = null; loadVms(); loadIsos(); } }) }, 'New VM');
  const vmErr = h('div', { class: 'alert stack', 'data-tone': 'danger', role: 'alert', hidden: true });
  const vmGrid = h('div', { class: 'grid', 'data-columns': '3' });
  const vmEmpty = h('div', { class: 'card stack', hidden: true }, h('h2', null, 'No virtual machines on this machine yet'),
    h('p', { class: 'muted' }, 'Create one and boot it from the W3BS OS installer or any other ISO.'),
    h('div', null, h('button', { type: 'button', onclick: () => newBtn.click() }, 'New VM')));
  const vmNote = h('small', { class: 'muted', role: 'status' });
  const sections = h('div', { class: 'stack', 'data-space': 'lg', hidden: true });
  const cards = new Map();

  /** This machine's ISO store and catalog, fetched once and shared by every picker on the page. */
  function isoSource(background) {
    if (!isoCache) {
      // The catalog only changes with the hqvm version there: ask once per machine, not on every refresh.
      const cat = fleetCache.catalog.get(machine);
      isoCache = Promise.all([on('iso_list', {}, { read: true, background: background === true }), cat || on('iso_catalog', {}, { read: true }).then((c) => { fleetCache.catalog.set(machine, c); return c; })]);
      isoCache.catch(() => { isoCache = null; });
    }
    return isoCache;
  }

  function showStatus(st) {
    status = st;
    installer.label(st);
    statusBody.replaceChildren(fleetStatusFacts(st));
    sections.hidden = !st.hqvm;
    newBtn.hidden = !st.hqvm;
  }
  async function loadStatus(fresh) {
    if (status && !fresh) return;
    const say = h('small', { class: 'muted', role: 'status' }, 'Asking the machine what it has…');
    if (!status) statusBody.replaceChildren(skeletonLines(`Checking ${machine}`), say);
    try {
      const st = keepStatus(await fleetStatus(machine, { alive: () => !destroyed, onWait: (ms) => { say.textContent = ms ? limitNote(ms) : 'Asking the machine what it has…'; } }));
      if (!destroyed) showStatus(st);
    } catch (e) {
      if (destroyed || e instanceof AuthError) return;
      statusBody.replaceChildren(h('p', { class: 'alert', 'data-tone': 'danger', role: 'alert' }, e.message),
        /Run commands|allow-exec/i.test(e.message) ? execOffHelp() : '');
      if (!status) { sections.hidden = true; newBtn.hidden = true; }
    }
  }

  async function loadVms(background) {
    clearTimeout(listTimer);
    if (destroyed || listBusy) return;
    if (document.hidden || (status && !status.hqvm)) { listTimer = setTimeout(autoVms, 30000); return; }
    listBusy = true;
    if (!cards.size && vmEmpty.hidden) vmGrid.replaceChildren(...Array.from({ length: 2 }, () => h('article', { class: 'card' }, skeletonLines(`Loading the VMs on ${machine}`, 6))));
    vmNote.textContent = `Asking ${machine}…`;
    try {
      const vms = await on('list', {}, { read: true, background: background === true, onWait: (ms) => { vmNote.textContent = ms ? limitNote(ms) : `Asking ${machine}…`; } });
      if (destroyed) return;
      vmErr.hidden = true;
      if (!cards.size) vmGrid.replaceChildren();
      const seen = new Set();
      for (const vm of vms) {
        seen.add(vm.name);
        let c = cards.get(vm.name);
        if (!c) { c = fleetVmCard(machine, vm, { reload: () => loadVms(), isoSource, isoChanged: () => { isoCache = null; loadIsos(); } }); cards.set(vm.name, c); vmGrid.append(c.el); } else c.update(vm);
      }
      for (const [name, c] of cards) if (!seen.has(name)) { c.destroy(); c.el.remove(); cards.delete(name); }
      vmEmpty.hidden = vms.length > 0; vmGrid.hidden = vms.length === 0;
      const running = vms.filter((v) => v.state !== 'stopped').length;
      vmNote.textContent = `${running} of ${vms.length} running · checked at ${fmtClock(Date.now())}, again every 30 s`;
    } catch (e) {
      if (destroyed || e instanceof AuthError) return;
      if (!cards.size) vmGrid.replaceChildren();
      vmErr.replaceChildren(h('p', null, e.message), h('div', null, h('button', { type: 'button', 'data-variant': 'secondary', onclick: () => loadVms() }, 'Try again')));
      vmErr.hidden = false;
      vmNote.textContent = '';
    } finally { listBusy = false; if (!destroyed) listTimer = setTimeout(autoVms, 30000); }
  }
  const autoVms = () => loadVms(true);

  // This machine's ISO store.
  const isoBody = h('tbody');
  const isoEmpty = h('p', { class: 'muted', hidden: true }, 'The ISO store on this machine is empty. Download the W3BS OS installer or add an ISO by URL.');
  const isoTable = h('div', { class: 'table-wrap', hidden: true }, h('table', null, h('caption', { class: 'sr-only' }, `ISOs in the store of ${machine}`),
    h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'Name'), h('th', { scope: 'col' }, 'Size'), h('th', { scope: 'col' }, 'Status'), h('th', { scope: 'col' }, 'Actions'))), isoBody));
  const isoErr = h('p', { class: 'alert', 'data-tone': 'danger', role: 'alert', hidden: true });
  const isoPending = h('ul', { class: 'stack', role: 'list', 'data-space': 'sm' });
  const catList = h('ul', { class: 'stack', role: 'list', 'data-space': 'sm' });
  const isoSrc = h('input', { type: 'text', required: true, placeholder: 'https://example.com/installer.iso', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', inputmode: 'url' });
  const pending = new Map(); // source -> the row that says it is downloading

  /** iso_add stays open until the download is done (minutes): keep a visible row for it the whole time. */
  async function addIso(src) {
    if (!src || pending.has(src)) return;
    const started = Date.now();
    const label = h('span');
    const row = h('li', { class: 'alert stack', 'data-space': 'sm', role: 'status' }, label, h('progress', { 'aria-label': `Downloading ${src} on ${machine}` }));
    let waiting = 0;
    const tick = () => { label.textContent = waiting ? limitNote(waiting) : `Downloading ${src} on ${machine}… ${fmtElapsed(Date.now() - started)}. Large ISOs take minutes; the request stays open, so keep this page open.`; };
    tick();
    const clock = setInterval(tick, 1000);
    pending.set(src, row); isoPending.append(row);
    isoErr.hidden = true;
    drawCatalog();
    scheduleIsos(15000);
    try {
      const r = await on('iso_add', { src }, { onWait: (ms) => { waiting = ms; tick(); } });
      toast(`${r?.name || src} is in the ISO store of ${machine}.`, 'success');
    } catch (e) {
      if (!destroyed && !(e instanceof AuthError)) { isoErr.textContent = `Adding ${src} on ${machine} failed: ${e.message}`; isoErr.hidden = false; }
    } finally {
      clearInterval(clock); row.remove(); pending.delete(src);
      isoCache = null;
      if (!destroyed) loadIsos();
    }
  }
  let lastIsos = [], lastCatalog = [];
  function drawCatalog() {
    const names = new Set(lastIsos.map((i) => i.name));
    const order = [...lastCatalog].sort((a, b) => (b.id === 'w3bs-os') - (a.id === 'w3bs-os'));
    catList.replaceChildren(...order.map((c) => {
      const have = names.has(isoTargetName(c.id, lastCatalog)), busy = pending.has(c.id);
      const w3bs = c.id === 'w3bs-os';
      const btn = h('button', { type: 'button', 'data-variant': w3bs && !have ? undefined : 'secondary', disabled: have || busy, 'aria-label': have ? `${c.title} is in the store` : `Download ${c.title} on ${machine}`, onclick: () => addIso(c.id) }, have ? 'In the store' : busy ? 'Downloading…' : 'Download');
      return h('li', { class: 'cluster', 'data-justify': 'between' }, h('div', null, h('strong', null, w3bs ? 'W3BS OS' : c.title), w3bs ? [' ', h('span', { class: 'badge' }, 'installer ISO')] : '', h('br'), h('small', { class: 'muted' }, w3bs ? `${c.title} · ` : '', h('span', { class: 'mono' }, c.id))), btn);
    }));
  }
  function scheduleIsos(ms) { clearTimeout(isoTimer); if (!destroyed) isoTimer = setTimeout(() => loadIsos(true), ms); }
  async function loadIsos(background) {
    clearTimeout(isoTimer);
    if (destroyed || (status && !status.hqvm)) return;
    if (!lastCatalog.length) catList.replaceChildren(h('li', null, skeletonLines(`Loading the ISOs on ${machine}`, 3)));
    try {
      isoCache = null;
      const [list, catalog] = await isoSource(background);
      if (destroyed) return;
      lastIsos = list; lastCatalog = catalog;
      isoEmpty.hidden = list.length > 0; isoTable.hidden = list.length === 0;
      isoBody.replaceChildren(...list.map((i) => {
        const del = h('button', { type: 'button', 'data-variant': 'danger', 'aria-label': `Delete ${i.name} on ${machine}`, disabled: i.status !== 'ready', onclick: async () => {
          if (!(await confirmDialog({ title: 'Delete ISO?', text: `Delete ${i.name} from the ISO store of ${machine}.`, label: 'Delete' }))) return;
          del.disabled = true; del.setAttribute('aria-busy', 'true'); del.textContent = 'Deleting…'; isoErr.hidden = true;
          try { await on('iso_remove', { name: i.name }, { onWait: (ms) => { if (ms) del.textContent = `Waiting ${Math.ceil(ms / 1000)} s…`; else del.textContent = 'Deleting…'; } }); toast(`${i.name} deleted on ${machine}.`, 'success'); }
          catch (e) { if (!(e instanceof AuthError)) { isoErr.textContent = e.message; isoErr.hidden = false; } }
          loadIsos();
        } }, 'Delete');
        const st = i.status === 'downloading'
          ? h('div', { class: 'stack', 'data-space': 'sm' }, h('progress', { max: '100', value: String(i.progress ?? 0), 'aria-label': `Downloading ${i.name}` }), h('small', null, `Downloading on ${machine}: ${i.progress ?? 0}%`))
          : h('span', { class: 'badge', 'data-tone': 'success' }, 'ready');
        return h('tr', null, h('th', { scope: 'row', class: 'mono' }, i.name), h('td', null, i.status === 'ready' ? fmtBytes(i.bytes) : ''), h('td', null, st), h('td', null, del));
      }));
      drawCatalog();
    } catch (e) {
      if (destroyed || e instanceof AuthError) return;
      if (!lastCatalog.length) catList.replaceChildren();
      isoErr.textContent = e.message; isoErr.hidden = false;
    }
    if (pending.size || lastIsos.some((i) => i.status === 'downloading')) scheduleIsos(15000);
  }

  function refreshAll(fresh) {
    refreshBtn.disabled = true; refreshBtn.setAttribute('aria-busy', 'true');
    Promise.allSettled([loadStatus(fresh), loadVms(), loadIsos()]).then(() => { refreshBtn.disabled = false; refreshBtn.removeAttribute('aria-busy'); });
  }

  sections.append(
    h('section', { class: 'stack', 'aria-label': `Virtual machines on ${machine}` },
      h('header', { class: 'cluster', 'data-justify': 'between' }, h('h2', null, 'Virtual machines'), vmNote),
      h('p', { class: 'alert', role: 'note' }, 'Drive these VMs with the screenshot preview and the keyboard controls on each card. The live console (noVNC) is only available when you open hqvm from this machine\'s own ', h('code', null, 'hqvm serve'), ': the fleet channel carries commands, not a video stream.'),
      vmErr, vmGrid, vmEmpty),
    h('section', { class: 'card stack', 'aria-label': `ISO store of ${machine}` }, h('h2', null, `ISO store on ${machine}`), isoErr, isoPending, isoEmpty, isoTable,
      h('h3', null, 'Catalog'), catList,
      h('form', { class: 'row-form', onsubmit: (e) => { e.preventDefault(); const s = isoSrc.value.trim(); isoSrc.value = ''; addIso(s); } },
        field('Add by URL, catalog id or a path on that machine', isoSrc, `${machine} downloads it into its own store.`), h('button', { type: 'submit' }, 'Add ISO'))));

  main.replaceChildren(crumbs,
    h('header', { class: 'cluster', 'data-justify': 'between' },
      h('div', { class: 'cluster' }, h('h1', null, machine), badge),
      h('div', { class: 'cluster' }, newBtn, refreshBtn)),
    h('section', { class: 'card stack', 'aria-label': `Status of ${machine}` }, h('h2', null, 'Status'), statusBody, h('div', { class: 'cluster' }, installer.btn), installer.out),
    sections);
  installer.label(status);
  if (status) showStatus(status);
  refreshAll(false);
  return { wantStats: false, destroy() { destroyed = true; clearTimeout(listTimer); clearTimeout(isoTimer); for (const c of cards.values()) c.destroy(); } };
}

// ---------------------------------------------------------------- view: console (noVNC)
function consoleView(name) {
  let rfb = null, destroyed = false, retry = 0, retryTimer = null, connected = false, connecting = false;
  const status = h('span', { class: 'badge', role: 'status' }, 'connecting');
  const setStatus = (text, tone) => { status.textContent = text; if (tone) status.dataset.tone = tone; else delete status.dataset.tone; };
  const screenEl = h('div', { class: 'console-screen' });
  const overlay = h('div', { class: 'console-overlay', hidden: true });
  const stage = h('div', { class: 'console-stage' }, screenEl, overlay);
  const refocus = () => { try { rfb?.focus(); } catch { /* not connected */ } };

  const keyBtn = (label, keys) => h('button', { type: 'button', 'data-variant': 'secondary', 'aria-label': `Send ${label}`, onclick: (e) => run(e.currentTarget, () => vmAction(name, 'send_keys', { keys })).then(refocus) }, label);
  const cad = h('button', { type: 'button', 'data-variant': 'secondary', 'aria-label': 'Send Ctrl+Alt+Del', onclick: () => {
    if (rfb && connected) { rfb.sendCtrlAltDel(); refocus(); } else run(cad, () => vmAction(name, 'send_keys', { keys: ['ctrl-alt-delete'] }));
  } }, 'Ctrl+Alt+Del');

  // Type text: for phones (no hardware keyboard) and for pasting.
  const text = h('textarea', { rows: '3', autocapitalize: 'none', autocomplete: 'off', spellcheck: 'false' });
  const enter = h('input', { type: 'checkbox', role: 'switch', checked: true });
  const sendBtn = h('button', { type: 'submit' }, 'Type it');
  const pop = h('div', { id: 'type-pop', popover: 'auto', 'aria-label': 'Type text into the VM' },
    h('form', { class: 'stack', 'data-space': 'sm', onsubmit: (e) => {
      e.preventDefault();
      if (!text.value && !enter.checked) return;
      run(sendBtn, async () => {
        await vmAction(name, 'type_text', { text: text.value.replace(/\r\n/g, '\n') + (enter.checked ? '\n' : '') });
        text.value = '';
        try { pop.hidePopover(); } catch { /* already closed */ }
        refocus();
      });
    } },
      field('Text to type into the VM', text, 'Typed as keystrokes on a US keyboard layout. For the clipboard, use Paste to VM.'),
      h('label', null, enter, 'Press Enter after'),
      h('div', { class: 'cluster', 'data-justify': 'end' }, sendBtn)));
  const typeBtn = h('button', { type: 'button', popovertarget: 'type-pop' }, 'Type text');
  pop.addEventListener('toggle', (e) => { if (e.newState === 'open') text.focus(); });

  // Shared clipboard: the VM's clipboard through the guest agent (clipboard_get / clipboard_set),
  // this browser's through navigator.clipboard. Ctrl+V in the console carries the host clipboard
  // in before the keys reach the VM; Ctrl+C and a slow poll carry the VM's out. Without a guest
  // agent the buttons say why and Paste falls back to typing.
  const CLIP_MAX = 256 * 1024;
  let clipState = 'unknown', clipWhy = '', lastGuest = null, lastHost = null, clipBusy = false, clipTick = 0;
  const clipOff = (e) => { clipState = 'off'; clipWhy = e.message; };
  async function pushToVm(text) {
    await vmAction(name, 'clipboard_set', { text });
    clipState = 'ok'; lastHost = text; lastGuest = text;
  }
  /** VM clipboard -> this browser. quiet: background sync, never toasts, may be refused by the browser. */
  async function pullFromVm(quiet) {
    if (clipBusy) return null;
    clipBusy = true;
    try {
      const { text } = await vmAction(name, 'clipboard_get');
      clipState = 'ok';
      if (!quiet) return text;
      if (text && text !== lastGuest && text.length <= CLIP_MAX) {
        await navigator.clipboard.writeText(text); // rejects without focus or permission: try again next time
        lastGuest = text; lastHost = text;
      }
      return text;
    } catch (e) {
      if (!quiet) throw e;
      if (e.name !== 'NotAllowedError') clipOff(e);
      return null;
    } finally { clipBusy = false; }
  }
  const hostText = async () => { try { return await navigator.clipboard.readText(); } catch { return null; } };
  const copyBtn = h('button', { type: 'button', 'data-variant': 'secondary', title: 'Copy the VM clipboard to this computer', onclick: () => run(copyBtn, async () => {
    let text;
    try { text = await pullFromVm(false); } catch (e) { clipOff(e); throw new Error(`The clipboard is not shared with this VM: ${e.message}.`); }
    if (text === null) return;
    if (!text) { toast('The VM clipboard is empty. Copy something inside the VM first.', 'warning'); return; }
    lastGuest = text; lastHost = text;
    await copyText(text);
  }).then(refocus) }, 'Copy from VM');
  const pasteBtn = h('button', { type: 'button', 'data-variant': 'secondary', title: 'Put this computer\'s clipboard on the VM clipboard', onclick: () => run(pasteBtn, async () => {
    const text = await hostText();
    if (text === null) throw new Error('This browser did not let hqvm read the clipboard. Allow it for this page, or use Type text');
    if (!text) { toast('Your clipboard has no text.', 'warning'); return; }
    if (text.length > CLIP_MAX) throw new Error('That is too much text for the VM clipboard (256 KB at most)');
    try {
      await pushToVm(text);
      toast('On the VM clipboard. Paste inside the VM (Ctrl+V, or Ctrl+Shift+V in a terminal).', 'success');
    } catch (e) {
      clipOff(e);
      toast(`The clipboard is not shared with this VM (${e.message}). Typing the text instead.`, 'warning');
      await vmAction(name, 'type_text', { text: text.replace(/\r\n/g, '\n') });
    }
  }).then(refocus) }, 'Paste to VM');
  // Capture phase, so this runs before noVNC's own key handler on the canvas.
  const onClipKey = (e) => {
    if (!connected || !e.ctrlKey || e.altKey || e.metaKey || e.repeat) return;
    const k = e.key.toLowerCase();
    if ((k === 'c' || k === 'x') && clipState !== 'off') { setTimeout(() => pullFromVm(true), 400); return; }
    if (k !== 'v' || clipState === 'off' || !navigator.clipboard?.readText) return;
    e.preventDefault(); e.stopImmediatePropagation();
    const combo = e.shiftKey ? 'ctrl-shift-v' : 'ctrl-v';
    (async () => {
      const text = await hostText();
      if (text && text !== lastHost && text.length <= CLIP_MAX) { try { await pushToVm(text); } catch (err) { clipOff(err); } }
      try { await vmAction(name, 'send_keys', { keys: [combo] }); } catch (err) { toast(err.message, 'danger'); }
    })();
  };
  stage.addEventListener('keydown', onClipKey, true);
  const clipTimer = setInterval(() => {
    clipTick++;
    if (!connected || document.hidden || !document.hasFocus()) return;
    if (clipState === 'ok' || clipTick % 10 === 0) pullFromVm(true); // not shared (yet): ask again every 20 s
  }, 2000);
  // Coming back to this window: carry what was copied elsewhere into the VM, when the browser
  // already lets this page read the clipboard (no prompt is ever raised from here).
  const onClipFocus = async () => {
    if (!connected || clipState !== 'ok') return;
    try { if ((await navigator.permissions.query({ name: 'clipboard-read' })).state !== 'granted') return; } catch { return; }
    const text = await hostText();
    if (text && text !== lastHost && text.length <= CLIP_MAX) { try { await pushToVm(text); } catch (e) { clipOff(e); } }
  };
  window.addEventListener('focus', onClipFocus);
  stage.addEventListener('pointerenter', onClipFocus);

  const fsBtn = h('button', { type: 'button', 'data-variant': 'secondary', hidden: !document.fullscreenEnabled, onclick: () => {
    (document.fullscreenElement ? document.exitFullscreen() : root.requestFullscreen()).catch((e) => toast(`Fullscreen is not available: ${e.message}`, 'warning')).finally(refocus);
  } }, 'Fullscreen');
  const shotBtn = h('button', { type: 'button', 'data-variant': 'secondary', onclick: () => run(shotBtn, async () => {
    const b = await api(`/vms/${enc(name)}/screenshot.png`, { blob: true });
    const url = URL.createObjectURL(b);
    const a = h('a', { href: url, download: `${name}-${new Date().toISOString().replace(/[:.]/g, '-')}.png` });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }, 'Screenshot saved.') }, 'Screenshot');
  const reBtn = h('button', { type: 'button', 'data-variant': 'secondary', onclick: () => { retry = 0; connect(); } }, 'Reconnect');

  const bar = h('div', { class: 'console-bar', role: 'toolbar', 'aria-label': `Console of ${name}` },
    h('a', { class: 'button', 'data-variant': 'ghost', href: `#vm=${enc(name)}`, 'aria-label': `Back to ${name}` }, '‹ Back'),
    h('strong', null, name), status,
    cad, typeBtn, pasteBtn, copyBtn, keyBtn('Esc', ['esc']), keyBtn('Tab', ['tab']), keyBtn('F2', ['f2']), keyBtn('F12', ['f12']), keyBtn('Enter', ['ret']),
    h('span', { class: 'spacer' }), fsBtn, shotBtn, reBtn);
  const root = h('section', { class: 'console', 'aria-label': `Console of ${name}` }, bar, stage, pop);
  main.replaceChildren(root);

  function showOverlay(message, ...buttons) {
    overlay.replaceChildren(h('p', { role: 'alert' }, message), buttons.length ? h('div', { class: 'cluster', 'data-justify': 'center' }, ...buttons) : '');
    overlay.hidden = false;
  }
  function teardown() {
    clearTimeout(retryTimer);
    if (rfb) { const old = rfb; rfb = null; try { old.disconnect(); } catch { /* already closed */ } }
    connected = false;
    screenEl.replaceChildren();
  }
  function scheduleRetry(why) {
    if (destroyed) return;
    const wait = Math.min(10, 2 ** retry++);
    setStatus(`retry in ${wait}s`, 'warning');
    showOverlay(`${why} Reconnecting in ${wait} second${wait === 1 ? '' : 's'}…`, h('button', { type: 'button', onclick: () => { retry = 0; connect(); } }, 'Reconnect now'));
    clearTimeout(retryTimer);
    retryTimer = setTimeout(connect, wait * 1000);
  }

  async function connect() {
    if (destroyed || connecting) return;
    connecting = true;
    try {
      teardown();
      setStatus('connecting');
      let ticket;
      try {
        ticket = await api(`/vms/${enc(name)}/console`, { method: 'POST', body: {} }); // a fresh ticket per connection
      } catch (e) {
        if (destroyed || e instanceof AuthError) return;
        if (/not running/i.test(e.message)) {
          setStatus('stopped');
          const start = h('button', { type: 'button', onclick: () => run(start, () => vmAction(name, 'start')).then((r) => { if (r) { retry = 0; setTimeout(connect, 800); } }) }, 'Start VM');
          if (!overlay.dataset.stopped) { overlay.dataset.stopped = '1'; showOverlay(`${name} is not running.`, start); }
          retryTimer = setTimeout(connect, 4000); // someone else may start it
          return;
        }
        if (/no VM named|not found/i.test(e.message)) { setStatus('missing', 'danger'); showOverlay(e.message, h('a', { class: 'button', href: '#' }, 'Back to the VM list')); return; }
        scheduleRetry(e.message);
        return;
      }
      if (destroyed) return;
      delete overlay.dataset.stopped;
      overlay.hidden = true;
      try {
        const { default: RFB } = await import('./vendor/novnc/core/rfb.js');
        if (destroyed) return;
        const url = session.base.replace(/^http/i, 'ws') + ticket.path;
        const r = new RFB(screenEl, url, { shared: true });
        rfb = r;
        r.scaleViewport = true;
        r.resizeSession = false;
        r.focusOnClick = true;
        r.background = '#000';
        r.addEventListener('connect', () => { if (rfb !== r) return; connected = true; retry = 0; setStatus('connected', 'success'); overlay.hidden = true; r.focus(); clipState = 'unknown'; pullFromVm(true); });
        r.addEventListener('disconnect', (e) => {
          if (rfb !== r) return;
          rfb = null; connected = false;
          scheduleRetry(e.detail?.clean ? 'The console closed (the VM may have stopped).' : 'The console connection dropped.');
        });
        r.addEventListener('securityfailure', (e) => toast(`Console security failure: ${e.detail?.reason || 'unknown'}`, 'danger'));
        r.addEventListener('credentialsrequired', () => toast('This VM asks for a VNC password, which hqvm does not set. Check the server.', 'danger'));
      } catch (e) {
        scheduleRetry(`Could not open the console: ${e.message}.`);
      }
    } finally { connecting = false; }
  }
  connect();
  const onVis = () => { if (!document.hidden && !connected && !rfb) { retry = 0; connect(); } };
  document.addEventListener('visibilitychange', onVis);
  return {
    wantStats: false,
    destroy() {
      destroyed = true;
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('focus', onClipFocus);
      clearInterval(clipTimer);
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      teardown();
    },
  };
}

// ---------------------------------------------------------------- router
function render(message) {
  current?.destroy?.();
  current = null;
  for (const d of document.querySelectorAll('dialog[open]')) d.close();
  const route = readHash();
  const bar = $('#appbar');
  if (!session.key) {
    document.documentElement.dataset.view = 'signin';
    bar.hidden = true; setNet(null);
    document.title = 'Sign in · hqvm';
    current = signInView(message);
    return;
  }
  document.documentElement.dataset.view = route.view;
  bar.hidden = route.view === 'console';
  $('#server-name').textContent = session.base.replace(/^https?:\/\//, '');
  for (const a of bar.querySelectorAll('[data-nav]')) {
    if (a.dataset.nav === route.view || (a.dataset.nav === 'list' && route.view === 'vm')) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  if (route.view === 'console') { document.title = `${route.name} console · hqvm`; current = consoleView(route.name); }
  else if (route.view === 'vm') { document.title = `${route.name} · hqvm`; current = vmView(route.name); }
  else if (route.view === 'isos') { document.title = 'ISOs · hqvm'; current = isosView(); }
  else if (route.view === 'fleet') { document.title = `${route.machine || 'Fleet'} · hqvm`; current = route.machine ? fleetMachineView(route.machine) : fleetView(); }
  else { document.title = 'hqvm'; current = listView(); }
  current?.update?.();
  if (!pollTimer) startPolling();
  poll();
  if (route.view !== 'console') window.scrollTo(0, 0);
  if (route.openNew) {
    // #new is a one-shot command (the desktop app's "New VM" menu item): drop it so it can fire again.
    history.replaceState(null, '', location.pathname + location.search);
    createDialog();
  }
}

$('#signout').addEventListener('click', () => signOut());
window.addEventListener('hashchange', () => render());
window.addEventListener('hqvm:new-vm', () => {
  if (!session.key || document.querySelector('dialog[open]')) return;
  if (readHash().view === 'console') location.hash = '#new'; else createDialog();
});
window.addEventListener('unhandledrejection', (e) => { if (!(e.reason instanceof AuthError)) toast(e.reason?.message || 'Something went wrong.', 'danger'); });

if ('serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('./sw.js').catch(() => { /* the app works without it */ });
}

// charts.global.js is a deferred classic script; module scripts run after it, so window.pfcharts is ready here.
render();
