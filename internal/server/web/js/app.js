// Bastion web UI – bootstrap, login, navigation and routing.
import { $, h, api, icon, jobText, state, can, formData, closeModal, modalOpen, connectEvents, disconnectEvents, clearPageListeners } from './lib.js';
import { pageDashboard, pageAgents, pageAgent, pageVM, pageSnapshot } from './pages-machines.js';
import { pagePlans, pagePlanEdit, pageStorages, pageJobs, pageJob } from './pages-backup.js';
import { pageRollout, pageRescue, pageSettings } from './pages-admin.js';
import { pageRestores } from './restores.js';
import { pageDatabaseCopies } from './database-copies.js';
import { pageAcronis } from './acronis.js';
import { pageBackups } from './backups.js';
import { pageVMConsole, pagePlatforms } from './vm-console.js';
import { platformGroups } from './vm-model.js';

const nav = [
  ['', [['', 'home', 'Übersicht'], ['jobs', 'list', 'Aufträge'], ['history', 'calendar', 'Verlauf']]],
  ['Sicherung', [['vms', 'vm', 'Alle VMs'], ['hosts', 'server', 'Hosts und VMs'], ['agents', 'monitor', 'Maschinen'],
    ['plans', 'calendar', 'Backup-Pläne'], ['backups', 'hdd', 'Backups'], ['restores', 'restore', 'Wiederherstellungen']]],
  ['Verwaltung', [['platforms', 'server', 'Plattformen'], ['storages', 'db', 'Speicherorte'], ['rollout', 'send', 'Agent-Verteilung'],
    ['rescue', 'life', 'Rettungssysteme'], ['acronis', 'download', 'Acronis-Import'], ['settings', 'gear', 'Einstellungen']]],
];

const visibleLink = ([key]) => key !== 'acronis' || can('admin');

const routes = [
  [/^#\/database-copies$/, pageDatabaseCopies],
  [/^#\/platforms$/, pagePlatforms],
  [/^#\/(vms|hosts|history)(?:\?(.*))?$/, pageVMConsole],
  [/^#?\/?$/, pageDashboard], [/^#\/agents(?:\?(.*))?$/, pageAgents], [/^#\/agents\/(\w+)$/, pageAgent], [/^#\/agents\/(\w+)\/vms\/([^/?]+)$/, pageVM],
  [/^#\/snapshots\/([\w-]+)(?:\?vol=(.*))?$/, pageSnapshot], [/^#\/plans(?:\?(.*))?$/, pagePlans], [/^#\/plans\/(new|\d+)(?:\?(.*))?$/, pagePlanEdit],
  [/^#\/storages(?:\?(.*))?$/, pageStorages], [/^#\/jobs(?:\?(.*))?$/, pageJobs], [/^#\/jobs\/(\d+)$/, pageJob], [/^#\/restores(?:\?(.*))?$/, pageRestores], [/^#\/backups(?:\?(.*))?$/, pageBackups],
  [/^#\/rollout$/, pageRollout], [/^#\/acronis$/, () => can('admin') ? pageAcronis() : h('div', { class: 'empty' }, 'Der Acronis-Import ist nur für Administratoren verfügbar.')], [/^#\/rescue$/, pageRescue], [/^#\/settings$/, pageSettings],
];

// ---------- theme ----------
function applyTheme(t) {
  const dark = t === 'dark';
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  $('#theme-btn').title = dark ? 'Hellen Modus verwenden' : 'Dunklen Modus verwenden';
  $('#theme-btn').replaceChildren(icon(dark ? 'sun' : 'moon'));
}
$('#theme-btn').addEventListener('click', () => {
  const cur = document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  const next = cur === 'dark' ? 'light' : 'dark';
  try { localStorage.setItem('bastion-theme', next); } catch { /* private mode */ }
  applyTheme(next);
});
try { applyTheme(localStorage.getItem('bastion-theme')); } catch { applyTheme(null); }

$('#logout').append(icon('logout'));
$('#menu-btn').replaceChildren(icon('menu'));
function toggleMenu(open) {
  $('#sidebar').classList.toggle('open', open);
  const narrow = matchMedia('(max-width: 1080px)').matches;
  $('#menu-btn').setAttribute('aria-expanded', String(narrow ? open : !$('#app').classList.contains('compact-nav')));
  $('.main-wrap').inert = open;
  if (open) $('#nav a.active')?.focus();
}
$('#menu-btn').addEventListener('click', () => {
  if (matchMedia('(max-width: 1080px)').matches) return toggleMenu(!$('#sidebar').classList.contains('open'));
  const compact = $('#app').classList.toggle('compact-nav');
  $('#menu-btn').setAttribute('aria-expanded', String(!compact));
});
matchMedia('(max-width: 1080px)').addEventListener('change', () => toggleMenu(false));
$('#shade').addEventListener('click', () => toggleMenu(false));
$('#nav').addEventListener('click', () => toggleMenu(false));
$('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (modalOpen()) closeModal();
  else if ($('#sidebar').classList.contains('open')) { toggleMenu(false); $('#menu-btn').focus(); }
});

// Search is scoped to the current session and loads its index on demand.
const query = h('input', { type: 'search', placeholder: 'Maschinen, Pläne und Aufträge suchen …', 'aria-label': 'Globale Suche' });
const results = h('div', { class: 'search-results', hidden: true });
const search = h('div', { class: 'global-search' }, icon('search'), query, results);
$('#crumb').replaceChildren(search);
document.addEventListener('keydown', e => {
  if (e.key === '/' && state.me && !modalOpen() && !e.ctrlKey && !e.altKey && !e.metaKey &&
      !e.target.closest('input,textarea,select,[contenteditable]')) {
    e.preventDefault();
    query.focus();
  }
});
let searchTimer, index;
function dismissSearch() {
  clearTimeout(searchTimer);
  query.value = '';
  results.hidden = true;
  results.replaceChildren();
  index = null;
}
async function searchItems() {
  const [agents, stores, jobs, plans] = await Promise.all(['/api/agents', '/api/storages', '/api/jobs?status=all&limit=100', '/api/plans'].map(path => api('GET', path)));
  const items = nav.flatMap(([, links]) => links.filter(visibleLink));
  for (const a of agents) {
    const path = 'agents/' + a.id;
    items.push([path, 'monitor', a.hostname || a.id, (a.ips || []).join(' ')]);
    for (const v of a.vms || []) items.push([path + '/vms/' + encodeURIComponent(v.id), 'vm', v.name || v.id, a.hostname]);
  }
  for (const s of stores) items.push(['storages?store=' + s.id, 'db', s.name, 'Speicherort']);
  for (const { plan } of plans) items.push(['plans?selected=' + plan.id, 'calendar', plan.name, 'Backup-Plan']);
  for (const j of jobs) items.push(['jobs/' + j.id, 'list', '#' + j.id + ' · ' + (j.plan_name || jobText[j.type] || j.type), j.hostname]);
  return items;
}
query.addEventListener('input', () => {
  clearTimeout(searchTimer);
  const term = query.value.trim().toLowerCase();
  results.hidden = true;
  if (!term) return;
  searchTimer = setTimeout(async () => {
    const pending = index ||= searchItems();
    const items = await pending.catch(() => null);
    if (pending !== index || term !== query.value.trim().toLowerCase()) return;
    if (!items) index = null;
    const matches = (items || []).filter(([, , label, extra]) => [label, extra].join(' ').toLowerCase().includes(term));
    results.replaceChildren(...matches.slice(0, 10).map(([path, ic, label, extra]) =>
      h('a', { href: '#/' + path }, icon(ic), label, h('small', {}, extra))));
    if (!matches.length) results.append(items ? 'Keine Treffer' : 'Suche nicht verfügbar');
    results.hidden = false;
  }, 160);
});
search.addEventListener('keydown', e => {
  if (e.key === 'Escape') { dismissSearch(); query.focus(); }
  if (results.hidden) return;
  if (e.key === 'Enter' && e.target === query) results.querySelector('a')?.click();
  if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
    e.preventDefault();
    const links = [query, ...results.children];
    links[(links.indexOf(e.target) + (e.key === 'ArrowDown' ? 1 : -1) + links.length) % links.length].focus();
  }
});
results.addEventListener('click', () => setTimeout(dismissSearch));
document.addEventListener('pointerdown', e => { if (!search.contains(e.target)) dismissSearch(); });
search.addEventListener('focusout', e => { if (e.relatedTarget && !search.contains(e.relatedTarget)) dismissSearch(); });

// ---------- login ----------
function showLogin() {
  seq++;
  clearPageListeners();
  disconnectEvents();
  closeModal();
  toggleMenu(false);
  dismissSearch();
  state.me = null;
  state.updateSources = null;
  $('#main').replaceChildren();
  $('#modal-box').replaceChildren();
  $('#app').classList.add('hidden');
  $('#login').classList.remove('hidden');
  setTimeout(() => $('#login-form [name=name]').focus(), 50);
}
window.addEventListener('bastion-logout', showLogin);

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const d = formData(e.target);
  try {
    await api('POST', '/api/login', { name: d.name, password: d.password });
    $('#login-error').textContent = '';
    e.target.reset();
    start();
  } catch (err) { $('#login-error').textContent = err.message; }
});
$('#logout').addEventListener('click', async () => { await api('POST', '/api/logout'); showLogin(); });

async function start() {
  try { state.me = await api('GET', '/api/me'); } catch { return; }
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden');
  const link = ([key, symbol, name]) => h('a', { href: '#/' + key, 'data-nav': key, title: name, 'aria-label': name },
    icon(symbol), h('span', {}, name));
  const sections = nav.map(([name, items]) => h('div', { class: 'nav-group' },
    name ? h('div', { class: 'nav-label' }, name) : null, items.filter(visibleLink).map(link)));
  const connected = h('div', { class: 'nav-group', hidden: true });
  $('#nav').replaceChildren(sections[0], sections[1], connected, sections[2]);
  function updateSources(agents) {
    const groups = platformGroups(agents);
    connected.hidden = !groups.length;
    connected.replaceChildren(h('div', { class: 'nav-label' }, 'Angebunden'),
      ...groups.map(([key, name, count]) => {
        const a = link(['vms?platform=' + key, 'server', name]);
        a.append(h('small', {}, count));
        return a;
      }));
    highlight();
  }
  state.updateSources = updateSources;
  if (can('admin')) api('GET', '/api/database-copies').then(hosts => {
    if (connected.isConnected && hosts.length) {
      sections[1].append(link(['database-copies', 'db', 'Datenbankkopien']));
      highlight();
    }
  }).catch(() => {});
  if (location.hash.length > 2 && !/^#\/(vms|hosts|history|agents|platforms)(\?|$)/.test(location.hash)) {
    api('GET', '/api/agents').then(agents => {
      if (connected.isConnected && !connected.childElementCount) updateSources(agents);
    }).catch(() => {}); // Missing optional shortcuts must not block other pages.
  }
  $('#me').replaceChildren(icon('profile'), h('div', {}, h('b', {}, state.me.name), h('small', {}, state.me.role + ' · v' + state.me.version)));
  connectEvents();
  route();
}

// ---------- routing ----------
function highlight() {
  if (!state.me) return;
  const hash = location.hash || '#/';
  let active = '';
  let section = hash.startsWith('#/snapshots') ? 'backups' : (hash.match(/^#\/([\w-]+)/) || [, ''])[1];
  const platform = new URLSearchParams(hash.split('?')[1]).get('platform');
  if (section === 'vms' && platform && [...document.querySelectorAll('[data-nav]')].some(a => a.dataset.nav === 'vms?platform=' + platform))
    section += '?platform=' + platform;
  for (const a of document.querySelectorAll('[data-nav]')) {
    const isActive = a.dataset.nav === section;
    a.classList.toggle('active', isActive);
    if (isActive) {
      active = a.title;
      a.setAttribute('aria-current', 'page');
    } else a.removeAttribute('aria-current');
  }
  $('#section-name').textContent = active;
  document.title = (active || 'Übersicht') + ' · Bastion Backup';
}
let seq = 0;
async function route(keepScroll) {
  if (!state.me) return;
  const hash = location.hash || '#/';
  const my = ++seq;
  clearPageListeners();
  toggleMenu(false);
  highlight();
  if (!keepScroll) { dismissSearch(); if (modalOpen()) closeModal(); }
  for (const [re, fn] of routes) {
    const m = hash.match(re);
    if (!m) continue;
    try {
      const el = await fn(...m.slice(1));
      if (my !== seq || !el) return;
      const y = window.scrollY;
      $('#main').replaceChildren(el);
      if (keepScroll) window.scrollTo(0, y); else window.scrollTo(0, 0);
    } catch (e) {
      if (my === seq) $('#main').replaceChildren(h('div', { class: 'callout bad' }, icon('alert'), h('span', {}, e.message)));
    }
    return;
  }
  $('#main').replaceChildren(h('div', { class: 'empty' }, 'Seite nicht gefunden'));
}
window.addEventListener('hashchange', () => route());
window.addEventListener('bastion-refresh', () => { if (!modalOpen()) route(true); });

start().catch(showLogin);
