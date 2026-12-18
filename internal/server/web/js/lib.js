// Bastion web UI – shared helpers, icons, charts and live events.
// DOM is built with h() so data is never interpreted as HTML.

export const $ = (s, root = document) => root.querySelector(s);
export const state = { me: null };

export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = !!v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

// ---------- icons (static markup, never user data) ----------
const P = {
  'nav-home': '<path d="M8 21H5a2 2 0 0 1-2-2V10l8-7a1.5 1.5 0 0 1 2 0l8 7v2"/><path class="accent" d="M11 21a6 6 0 1 1 11 0m-5.5-2 3-3.5"/><circle class="accent" cx="16.5" cy="19" r=".7"/>',
  'nav-monitor': '<rect x="2" y="3" width="20" height="14" rx="2.5"/><path d="M12 17v2M3 21h7m4 0h7"/><g class="accent"><path d="m6 7 3 2.5L6 12m6 0h4"/><circle cx="12" cy="21" r="1.6"/></g>',
  'nav-hdd': '<rect x="2" y="3" width="20" height="5" rx="1.4"/><path d="M3.5 8v12H10M20.5 8v2M9 11h4"/><path class="accent" d="m17.5 12-4.5 1.8v3c0 3 2.3 4.7 4.5 5.7 2.2-1 4.5-2.7 4.5-5.7v-3zM16 17l1.2 1.2 2.2-2.4"/>',
  'nav-list': '<path d="m2 5 1.6 1.6L7 3m-5 8 1.6 1.6L7 9m-5 9h5m4-13h10m-10 6h8"/><path class="accent" d="M10 19h2l2-4 3 7 2-4h3"/>',
  'nav-restore': '<path d="M3 4v5h5M3 9a9.5 9.5 0 1 1-.3 5.5"/><path class="accent" d="M12 7v5l3.5 2.5"/>',
  'nav-calendar': '<path d="M9 20H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2v3M3 9h17M7 2v4m9-4v4"/><g class="accent"><circle cx="17" cy="17" r="5"/><path d="M17 14.5V17l1.7 1"/></g>',
  'nav-db': '<ellipse cx="10.5" cy="5.5" rx="8.5" ry="3.5"/><path d="M2 5.5v11c0 1.8 3 3.2 7 3.5M2 11c0 2 3.8 3.5 8.5 3.5M19 5.5V10"/><g class="accent"><circle cx="13" cy="17" r="1.7"/><circle cx="20.5" cy="13" r="1.7"/><circle cx="20.5" cy="21" r="1.7"/><path d="m14.5 16 4.5-2.3M14.5 18l4.5 2.3"/></g>',
  'nav-send': '<path d="M21 2 3.5 9a.8.8 0 0 0 0 1.5L10 13l3 7a.8.8 0 0 0 1.5 0L22 3zM10 13l6-6"/><path class="accent" d="m3 16 2-2m-3 7 5-5m0 6 2-2"/>',
  'nav-life': '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="5"/><path class="accent" d="M3.5 6.7 7.8 9.3M6.7 3.5 9.3 7.8m5.4 0 2.6-4.3m-1.1 5.8 4.3-2.6m0 10.6-4.3-2.6m1.1 5.8-2.6-4.3m-5.4 0-2.6 4.3m1.1-5.8-4.3 2.6"/>',
  'nav-download': '<path d="M7 6H5l-3 8v5a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-5l-3-8h-2M2 14h6l1.5 3h5l1.5-3h6"/><path class="accent" d="M12 2v10m-4-4 4 4 4-4"/>',
  'nav-gear': '<path d="M10 2h4l.6 2.5 2 .8 2.2-1.2 2.5 3-1.5 2 .5 2.1 2.2 1.2-.8 3.7-2.5.2-1.4 1.8.5 2.4-3.5 1.6-1.6-1.9h-2.4l-1.6 1.9-3.5-1.6.5-2.4-1.4-1.8-2.5-.2-.8-3.7 2.2-1.2.5-2.1-1.5-2 2.5-3 2.2 1.2 2-.8z"/><circle class="accent" cx="12" cy="12" r="3.7"/>',
  terminal: '<rect x="2" y="4" width="20" height="16" rx="3"/><path d="m6 9 3 3-3 3m6 0h5"/>',
  copy: '<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M5 16H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v1"/>',
  vm: '<path d="M12 2 3 7v10l9 5 9-5V7zM3 7l9 5 9-5M12 12v10"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  menu: '<path d="M3 6h18M3 12h18M3 18h18"/>',
  home: '<path d="M3 11l9-8 9 8"/><path d="M5 10v10h14V10"/>',
  monitor: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  db: '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v6c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 11v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/>',
  send: '<path d="M22 2L11 13M22 2l-7 20-4-9-9-4z"/>',
  life: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/><path d="M5.6 5.6l3.6 3.6M14.8 14.8l3.6 3.6M18.4 5.6l-3.6 3.6M9.2 14.8l-3.6 3.6"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3h.1a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8v.1a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z"/>',
  logout: '<path d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4M16 17l5-5-5-5M21 12H9"/>',
  play: '<path d="M6 4l14 8-14 8z"/>',
  download: '<path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M7 10l5 5 5-5M12 15V3"/>',
  upload: '<path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M17 8l-5-5-5 5M12 3v12"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M21 12.8A9 9 0 1111.2 3a7 7 0 009.8 9.8z"/>',
  check: '<path d="M20 6L9 17l-5-5"/>',
  x: '<path d="M18 6L6 18M6 6l12 12"/>',
  alert: '<path d="M10.3 3.9L1.8 18a2 2 0 001.7 3h17a2 2 0 001.7-3L13.7 3.9a2 2 0 00-3.4 0zM12 9v4M12 17h.01"/>',
  folder: '<path d="M22 19a2 2 0 01-2 2H4a2 2 0 01-2-2V5a2 2 0 012-2h5l2 3h9a2 2 0 012 2z"/>',
  file: '<path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><path d="M14 2v6h6"/>',
  link: '<path d="M10 13a5 5 0 007.5.5l3-3a5 5 0 00-7-7l-1.7 1.7M14 11a5 5 0 00-7.5-.5l-3 3a5 5 0 007 7l1.7-1.7"/>',
  hdd: '<path d="M22 12H2M5.5 5.1L2 12v6a2 2 0 002 2h16a2 2 0 002-2v-6l-3.5-6.9A2 2 0 0016.8 4H7.2a2 2 0 00-1.7 1.1zM6 16h.01M10 16h.01"/>',
  refresh: '<path d="M23 4v6h-6M1 20v-6h6"/><path d="M3.5 9a9 9 0 0114.8-3.4L23 10M1 14l4.7 4.4A9 9 0 0020.5 15"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  windows: '<path fill="currentColor" stroke="none" d="M2 4.5 10.4 3.3V11H2zm10-1.4L22 1.7V11H12zM2 12.6h8.4v8L2 19.4zm10 0h10v9.7L12 20.8z"/>',
  linux: '<g stroke-width="1.45"><path d="M6 17c-2-2 2-6 2-9V6a4 4 0 0 1 8 0v2c0 3 4 6 2 9M9 10l-2 5m8-5 2 5M9 20q3 2 6 0"/><path d="M8 17q-2-3-4 0l-1 3 5 2q3 0 0-5zm8 0q2-3 4 0l1 3-5 2q-3 0 0-5zM10 8l2-1 2 1-2 1.5zM10.5 5.5v.1m3-.1v.1"/></g>',
  profile: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a5 5 0 015-5h6a5 5 0 015 5v2"/>',
  shield: '<path d="M12 2L4 6v6c0 5 3.4 9.4 8 10 4.6-.6 8-5 8-10V6z"/><path d="M8.5 12l2.5 2.5 4.5-5"/>',
  restore: '<path d="M3 12a9 9 0 109-9 9.7 9.7 0 00-6.7 2.8L3 8"/><path d="M3 3v5h5M12 7v5l3 3"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/>',
  server: '<rect x="2" y="3" width="20" height="8" rx="2"/><rect x="2" y="13" width="20" height="8" rx="2"/><path d="M6 7h.01M6 17h.01"/>',
  pin: '<path d="M12 17v5M5 17h14l-2-4V4H7v9z"/>',
};
export function icon(name, cls) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('class', 'ic' + (cls ? ' ' + cls : ''));
  s.setAttribute('aria-hidden', 'true');
  s.innerHTML = P[name] || '';
  return s;
}

// ---------- API ----------
export async function api(method, path, body) {
  const opt = { method, headers: { 'X-Bastion': '1' } };
  if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
  const r = await fetch(path, opt);
  if (r.status === 401 && !path.startsWith('/api/login')) { window.dispatchEvent(new Event('bastion-logout')); throw new Error('nicht angemeldet'); }
  if (!r.ok) throw new Error((await r.text()).trim() || r.statusText);
  const ct = r.headers.get('Content-Type') || '';
  return ct.includes('json') ? r.json() : r.text();
}

// ---------- formatting ----------
const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
export function bytes(n) {
  if (!n) return '0 B';
  let i = 0; while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return (n >= 100 || i === 0 ? Math.round(n) : n.toFixed(1)).toString().replace('.', ',') + ' ' + units[i];
}
export const num = (n) => (n || 0).toLocaleString('de-DE');
export function dt(ts) { return ts ? new Date(ts * 1000).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }) : '–'; }
export function ago(ts) {
  if (!ts) return 'nie';
  const s = Date.now() / 1000 - ts;
  if (s < 90) return 'gerade eben';
  if (s < 3600) return `vor ${Math.round(s / 60)} Min.`;
  if (s < 86400) return `vor ${Math.round(s / 3600)} Std.`;
  const days = Math.round(s / 86400);
  return days === 1 ? 'vor einem Tag' : `vor ${days} Tagen`;
}
export function dur(sec) {
  sec = Math.max(0, Math.round(sec));
  if (sec < 60) return `${sec} s`;
  if (sec < 3600) return `${Math.floor(sec / 60)} min ${sec % 60 ? (sec % 60) + ' s' : ''}`.trim();
  return `${Math.floor(sec / 3600)} h ${Math.round((sec % 3600) / 60)} min`;
}
export const statusText = { queued: 'geplant', running: 'läuft', waiting: 'wartet', success: 'erfolgreich', failed: 'fehlgeschlagen', canceled: 'abgebrochen', done: 'fertig' };
const statusClass = { success: 'ok', done: 'ok', failed: 'bad', canceled: 'warn', running: 'info', waiting: 'info', queued: '' };
export function badge(st, text) { return h('span', { class: 'badge ' + (statusClass[st] ?? st ?? '') }, text || statusText[st] || st || '–'); }
export const jobText = { database_export: 'Datenbankexport', test_vm: 'VM-Starttest', backup: 'Backup', restore_files: 'Datei-Wiederherstellung', restore_image: 'Image-Wiederherstellung', restore_vm: 'VM-Wiederherstellung', update: 'Agent-Update', uninstall: 'Deinstallation', storage_move: 'Backups verschieben', rescue_build: 'Rettungssystem bauen', verify: 'Restore-Prüfung', import_image: 'Acronis-Import', acronis_scan: 'Acronis durchsuchen', vmware_attach: 'VMware verbinden', vmware_detach: 'VMware trennen' };
export const osText = (os) => os === 'windows' ? 'Windows' : os === 'linux' ? 'Linux' : os === 'vmware' ? 'VMware ESXi' : (os || '?');
const ranks = { viewer: 1, operator: 2, admin: 3 };
export const can = (role) => (ranks[state.me?.role] || 0) >= ranks[role];

// ---------- components ----------
export function toast(msg, bad) {
  const t = $('#toast');
  t.replaceChildren(icon(bad ? 'alert' : 'check'), h('span', {}, msg));
  t.className = 'toast show' + (bad ? ' bad' : '');
  clearTimeout(t._t);
  t._t = setTimeout(() => t.classList.remove('show'), bad ? 7000 : 3500);
}

export async function act(fn, okMsg, after) {
  try { const r = await fn(); if (okMsg) toast(okMsg); if (after) after(r); else window.dispatchEvent(new Event('bastion-refresh')); return r; }
  catch (e) { toast(e.message, true); }
}

export function progress(p, cls) {
  return h('div', { class: 'progress ' + (cls || ''), title: Math.round(p || 0) + ' %' }, h('div', { style: `width:${Math.max(0, Math.min(100, p || 0))}%` }));
}

export function meter(used, total, label) {
  const p = total ? used / total * 100 : 0;
  return h('div', { class: 'meter' }, progress(p, p > 90 ? 'bad' : p > 75 ? 'warn' : ''), label ? h('div', { class: 'small muted' }, label) : null);
}

// table: cols = [[title, render, cls?]], rows; onclick(row); key(row) for live updates
export function table(cols, rows, opts = {}) {
  if (!rows.length && !opts.prepend) return h('div', { class: 'empty' }, opts.empty || 'Keine Einträge');
  const tr = (r) => h('tr', { class: opts.onclick ? 'click' : '', 'data-key': opts.key ? opts.key(r) : null, onclick: opts.onclick ? () => opts.onclick(r) : null },
    cols.map((c) => h('td', { class: c[2] || '', 'data-label': typeof c[0] === 'string' ? c[0] : '' }, c[1](r))));
  const tbody = h('tbody', {}, rows.map(tr));
  const el = h('div', { class: 'table-wrap' + (opts.stack ? ' stack-table' : '') }, h('table', {}, h('thead', {}, h('tr', {}, cols.map((c) => h('th', { class: c[2] || '' }, c[0])))), tbody));
  const empty = h('div', { class: 'empty' }, opts.empty || 'Keine Einträge');
  const syncEmpty = () => {
    el.firstChild.hidden = !tbody.childElementCount;
    empty.hidden = !!tbody.childElementCount;
  };
  if (opts.prepend) { el.append(empty); syncEmpty(); }
  el.update = (r, show = true) => {
    const old = tbody.querySelector(`tr[data-key="${CSS.escape(String(opts.key(r)))}"]`);
    if (!show) old?.remove();
    else if (old) old.replaceWith(tr(r));
    else if (opts.prepend) tbody.prepend(tr(r));
    if (opts.prepend) syncEmpty();
  };
  return el;
}

export function pager(range, total, size, change) {
  const { page, pages, start, end } = range;
  const step = (delta, label) => h('button', { type: 'button', class: 'btn small page-step', title: label,
    'aria-label': label, disabled: delta < 0 ? page === 1 : page === pages,
    onclick: () => change(page + delta, size) }, icon('down', delta < 0 ? 'prev' : 'next'));
  return h('div', { class: 'pager small muted' },
    h('span', { role: 'status' }, total ? (start + 1) + '–' + end + ' von ' + num(total) : '0 Treffer'),
    h('select', { 'aria-label': 'Einträge pro Seite', onchange: e => change(1, Number(e.target.value)) },
      [25, 50, 100].map(n => h('option', { value: n, selected: n === size }, n + ' pro Seite'))),
    pages > 1 ? [step(-1, 'Vorherige Seite'),
      h('select', { 'aria-label': 'Seite', onchange: e => change(Number(e.target.value), size) },
        Array.from({ length: pages }, (_, i) => h('option', { value: i + 1, selected: i + 1 === page }, (i + 1) + ' / ' + pages))),
      step(1, 'Nächste Seite')] : null);
}

export function copyBox(text) {
  return h('div', { class: 'copy' }, h('code', {}, text),
    h('button', { type: 'button', class: 'btn small', onclick: async () => {
      try { await navigator.clipboard.writeText(text); toast('Kopiert'); }
      catch { toast('Kopieren nicht möglich. Bitte den Text markieren und kopieren.', true); }
    } }, 'Kopieren'));
}

let previousFocus;
export function modal(title, body, buttons, wide) {
  const box = $('#modal-box');
  if (!modalOpen()) previousFocus = document.activeElement;
  $('#app').inert = true;
  box.className = 'modal-box' + (wide ? ' wide' : '');
  box.replaceChildren(h('div', { class: 'modal-head' }, h('h2', { id: 'modal-title' }, title), h('button', { class: 'icon-btn', onclick: closeModal, title: 'Schließen' }, icon('x'))),
    h('div', { class: 'modal-body' }, body), h('div', { class: 'modal-actions' }, h('button', { class: 'btn', onclick: closeModal }, 'Abbrechen'), buttons || []));
  $('#modal').classList.add('open');
  $('#modal').scrollTop = 0;
  const focus = [...box.querySelectorAll('input:not([type=hidden]),select,textarea')]
    .find(el => !el.disabled && el.getClientRects().length && (el.type !== 'radio' || el.checked));
  (focus || box).focus({ preventScroll: true });
}
export function closeModal() {
  $('#modal').classList.remove('open');
  $('#app').inert = false;
  previousFocus?.focus();
  previousFocus = null;
}
export const modalOpen = () => $('#modal').classList.contains('open');

export function confirmBox(title, text, okText, fn, danger) {
  modal(title, h('p', {}, text), h('button', { class: 'btn ' + (danger ? 'danger' : 'primary'), onclick: async () => { closeModal(); await act(fn); } }, okText));
}

export function formData(form) {
  const o = {};
  for (const el of form.querySelectorAll('[name]')) {
    if (el.hasAttribute('data-picker')) continue;
    if (el.type === 'checkbox' || el.type === 'radio') o[el.name] = el.checked;
    else if (el.type === 'number') o[el.name] = el.value === '' ? 0 : Number(el.value);
    else o[el.name] = el.value;
  }
  return o;
}

export function field(label, input, hint) { return h('label', { class: 'field' }, h('span', {}, label), input, hint ? h('small', {}, hint) : null); }

export function pageHead(title, sub, ...actions) {
  return h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, title), sub ? h('div', { class: 'muted' }, sub) : null), h('div', { class: 'actions' }, actions));
}

export function card(title, ...body) {
  return h('section', { class: 'card' }, title ? h('div', { class: 'card-head' }, typeof title === 'string' ? h('h2', {}, title) : title) : null, body);
}

// A disclosure with ordinary buttons, including keyboard navigation.
export function actionMenu(...items) {
  const panel = h('div', { class: 'menu-list', hidden: true }, items);
  const buttons = [...panel.querySelectorAll('button')];
  if (!buttons.length) return null;
  const trigger = h('button', { type: 'button', class: 'btn', 'aria-expanded': 'false' }, 'Mehr', icon('down'));
  const root = h('div', { class: 'menu' }, trigger, panel);
  const close = () => {
    panel.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outside);
  };
  const outside = (e) => { if (!root.contains(e.target)) close(); };
  const open = () => {
    panel.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    const rect = trigger.getBoundingClientRect();
    panel.style.right = Math.min(0, rect.right - panel.offsetWidth - 12) + 'px';
    document.addEventListener('pointerdown', outside);
  };
  trigger.addEventListener('click', () => panel.hidden ? open() : close());
  panel.addEventListener('click', (e) => {
    if (e.target.closest('button')) { close(); trigger.focus(); }
  }, true);
  root.addEventListener('focusout', (e) => { if (!root.contains(e.relatedTarget)) close(); });
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { close(); trigger.focus(); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    if (panel.hidden) open();
    const index = buttons.indexOf(document.activeElement);
    const next = e.key === 'ArrowDown' ? index + 1 : (index <= 0 ? buttons.length : index) - 1;
    buttons[next % buttons.length].focus();
  });
  return root;
}

export function fold(title, ...body) {
  return h('details', { class: 'fold' }, h('summary', {}, title), body);
}

export function kpi(ic, label, value, sub, tone) {
  return h('div', { class: 'kpi ' + (tone || '') }, h('div', { class: 'kpi-ic' }, icon(ic)),
    h('div', {}, h('div', { class: 'kpi-l' }, label), h('div', { class: 'kpi-v' }, value), sub ? h('div', { class: 'kpi-s' }, sub) : null));
}

// ---------- charts (inline SVG) ----------
function svg(tag, attrs, ...kids) {
  const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, v);
  for (const k of kids.flat()) if (k != null) e.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return e;
}

// stacked bar chart: series = [{key, cls, label}], data = [{label, [key]: n}]
export function barChart(data, series, height = 160) {
  const W = 640, H = height, pad = 36, bw = (W - pad) / data.length;
  const max = Math.max(2, ...data.map((d) => series.reduce((s, x) => s + (d[x.key] || 0), 0)));
  const g = svg('svg', { viewBox: `0 0 ${W} ${H + 22}`, class: 'chart', preserveAspectRatio: 'none' });
  for (let i = 0; i <= 2; i++) {
    const y = H - (H - 10) * i / 2;
    g.append(svg('line', { x1: pad, x2: W, y1: y, y2: y, class: 'gl' }), svg('text', { x: 0, y: y + 4, class: 'axis' }, Math.round(max * i / 2)));
  }
  data.forEach((d, i) => {
    let y = H;
    const x = pad + i * bw + bw * 0.18;
    for (const s of series) {
      const v = d[s.key] || 0;
      if (!v) continue;
      const hgt = (H - 10) * v / max;
      y -= hgt;
      const r = svg('rect', { x, y, width: bw * 0.64, height: hgt, rx: 3, class: 'bar ' + s.cls });
      r.append(svg('title', {}, `${d.label}: ${v} ${s.label}`));
      g.append(r);
    }
    if (data.length <= 16) g.append(svg('text', { x: x + bw * 0.32, y: H + 16, class: 'axis', 'text-anchor': 'middle' }, d.short || d.label));
  });
  return h('div', { class: 'chart-wrap' }, g,
    h('div', { class: 'legend' }, series.map((s) => h('span', {}, h('i', { class: 'dot-l ' + s.cls }), s.label))));
}

export function donut(parts, center) {
  const total = parts.reduce((s, p) => s + p.value, 0) || 1;
  const g = svg('svg', { viewBox: '0 0 42 42', class: 'donut' });
  g.append(svg('circle', { cx: 21, cy: 21, r: 15.9, class: 'donut-bg' }));
  let off = 25;
  for (const p of parts) {
    const pct = p.value / total * 100;
    g.append(svg('circle', { cx: 21, cy: 21, r: 15.9, class: 'donut-seg ' + p.cls, 'stroke-dasharray': `${pct} ${100 - pct}`, 'stroke-dashoffset': off }));
    off -= pct;
  }
  if (center) g.append(svg('text', { x: 21, y: 23, 'text-anchor': 'middle', class: 'donut-t' }, center));
  return g;
}

// ---------- live events (SSE) ----------
const listeners = new Map();
let es = null;
export function on(type, fn) {
  if (!listeners.has(type)) listeners.set(type, new Set());
  listeners.get(type).add(fn);
  return () => listeners.get(type)?.delete(fn);
}
export function clearPageListeners() { for (const s of listeners.values()) for (const f of [...s]) if (f.page) s.delete(f); }
export function onPage(type, fn) { fn.page = true; return on(type, fn); }
export function connectEvents() {
  if (es) return;
  es = new EventSource('/api/events');
  const connection = (live) => {
    document.body.classList.toggle('live', live);
    $('.live-ind span').textContent = live ? 'Verbunden' : 'Verbindung unterbrochen';
  };
  es.onopen = () => connection(true);
  es.onerror = () => connection(false);
  es.onmessage = (m) => {
    try {
      const ev = JSON.parse(m.data);
      for (const fn of listeners.get(ev.type) || []) fn(ev.data);
      for (const fn of listeners.get('*') || []) fn(ev);
    } catch { /* ignore */ }
  };
}
export function disconnectEvents() { if (es) { es.close(); es = null; document.body.classList.remove('live'); $('.live-ind span').textContent = 'Verbindung wird aufgebaut'; } }
