// Übersicht, Maschinen und Details, Backup-Browser und Wiederherstellung.
import { bootTests, machineTests } from './boot-tests.js';
import { vmSource, sources, protection } from './vm-model.js';
import {
  state, h, api, icon, bytes, num, dt, ago, dur, badge, jobText, osText, can, toast, act, progress, table, modal, closeModal,
  confirmBox, formData, field, pageHead, card, fold, actionMenu, onPage, pager,
} from './lib.js';

import { summaries, healthPanel, healthBadge, backupActivity, capacityPanel, storagePanel, calendarPanel, forecast } from './dashboard.js';
import { platform, machineType, machineKinds as types, machineLabel, inventoryRows, selectMachines, healthKinds, pageRange } from './fleet.js';
export { machineType };

// ---------- jobs (shared) ----------
export function jobStatus(j) {
  if (j.status !== 'running') return badge(j.status);
  const extra = [Math.round(j.percent) + ' %'];
  if (j.speed) extra.push(bytes(j.speed) + '/s');
  if (j.eta) extra.push('noch ' + dur(j.eta));
  return h('div', { class: 'job-live' }, h('div', { class: 'row-between' }, badge('running'), h('span', { class: 'small muted' }, extra.join(' · '))), progress(j.percent));
}

export function jobTable(jobs, opts = {}) {
  const cols = [
    ['Auftrag', (j) => h('div', {}, h('a', { href: '#/jobs/' + j.id }, (jobText[j.type] || j.type) + ' #' + j.id), j.plan_name ? h('div', { class: 'small muted' }, j.plan_name) : null)],
    ['Maschine', (j) => j.agent_id ? h('a', { href: '#/agents/' + j.agent_id, onclick: (e) => e.stopPropagation() }, j.hostname) : h('span', { class: 'muted' }, j.hostname)],
    ['Status', jobStatus, 'w-status'],
    ['Zeit', (j) => h('span', { class: 'small', title: 'erstellt ' + dt(j.created) }, j.finished ? dt(j.finished) : j.started ? 'seit ' + dur(Date.now() / 1000 - j.started) : dt(j.created))],
  ];
  if (!opts.compact) cols.push(['Meldung', (j) => h('span', { class: 'small msg' }, j.message, j.status === 'queued' && j.not_before ? ' · ab ' + dt(j.not_before) : '', j.retry_id ? h('a', { href: '#/jobs/' + j.retry_id, onclick: e => e.stopPropagation() }, ' · Folgeauftrag #' + j.retry_id) : null)]);
  const t = table(cols, jobs || [], { onclick: (j) => location.hash = '#/jobs/' + j.id, key: (j) => j.id, prepend: opts.live, empty: opts.empty });
  if (opts.live) onPage('job', (j) => { t.update(j, !opts.filter || opts.filter(j)); });
  t.classList.add('stack-table');
  return t;
}

// ---------- Übersicht ----------
const isActive = (j) => ['queued', 'running', 'waiting'].includes(j.status);
const sectionLink = (title, href, label) => h('div', { class: 'row-between' },
  h('h2', {}, title), h('a', { href, class: 'small' }, label));

function attention(d, storages, stats) {
  const issues = [];
  const issue = (tone, title, detail, href) => h('a', { class: 'issue ' + tone, href },
    icon('alert'), h('div', {}, h('strong', {}, title), h('div', { class: 'small muted' }, detail)),
    h('span', { class: 'small' }, 'Details ›'));
  if (d.scrub?.bad > 0) issues.push(issue('bad', 'Integritätsprüfung fehlgeschlagen', d.scrub.message, '#/settings'));
  if (d.failed24) {
    const failed = d.recent.filter((j) => j.type === 'backup' && j.status === 'failed' && j.finished > Date.now() / 1000 - 86400);
    for (const j of failed) issues.push(issue('bad', j.hostname + ' · Backup fehlgeschlagen', j.message || dt(j.finished), '#/jobs/' + j.id));
    if (failed.length < d.failed24) issues.push(issue('bad', 'Fehlgeschlagene Backups', 'Alle fehlgeschlagenen Aufträge anzeigen', '#/jobs?status=failed&type=backup'));
  }
  for (const s of storages.filter((s) => !s.online)) issues.push(issue('bad', s.name, 'Speicherort nicht erreichbar', '#/storages?store=' + s.id));
  for (const w of d.warnings || []) {
    const split = w.indexOf('. ');
    issues.push(h('div', { class: 'issue warn' }, icon('alert'), split < 0 ? w :
      h('details', {}, h('summary', {}, w.slice(0, split + 1)), h('div', { class: 'muted' }, w.slice(split + 2)))));
  }
  for (const s of storages.filter(s => s.online && s.total > 0)) {
    const { days } = forecast(s, stats.history[s.id] || [], stats.at);
    if (s.free / s.total < 0.1) issues.push(issue('bad', s.name, 'Weniger als 10 % Speicher frei', '#/storages?store=' + s.id));
    else if (days !== null && days <= 14) issues.push(issue('warn', s.name, 'Bei gleichbleibendem Wachstum reicht der freie Platz für höchstens zwei Wochen.', '#/storages?store=' + s.id));
  }
  if (!issues.length) return null;
  return card('Systemhinweise', issues.slice(0, 4), issues.length > 4 ? fold(`Weitere Hinweise (${issues.length - 4})`, issues.slice(4)) : null);
}

function vmOverview(inventory, plans) {
  const rows = inventoryRows(inventory, (v, host) => vmPlans(v, host, plans).map(p => p.plan.name))
    .filter(r => r.a.vm && !r.a.gone && !r.a.host.removed);
  if (!rows.length) return null;
  const rank = { broken: 0, failed: 1, missing: 2, stale: 3, unknown: 4, current: 5 };
  rows.sort((a, b) => rank[protection(a)] - rank[protection(b)] || a.last - b.last);
  const issues = rows.filter(r => protection(r) !== 'current');
  const count = rows.length - issues.length;
  const descriptions = { missing: 'Ohne Backup', failed: 'Lauf fehlgeschlagen', broken: 'Prüffehler',
    stale: 'Veraltet', unknown: 'Status unbekannt', current: 'Aktuell' };
  const step = r => {
    const vm = r.a;
    const failed = vm.history?.at(-1)?.failed_job;
    if (failed) return h('a', { href: '#/jobs/' + failed }, 'Fehler ansehen');
    if (protection(r) === 'broken') return h('a', { href: vmHref(vm) }, 'Stände prüfen');
    if (!r.plan && can('admin')) return h('a', {
      href: '#/plans/new?' + new URLSearchParams({host: vm.host.id, vm: vm.id}) }, 'Plan erstellen');
    if (!vm.host.online) return h('a', { href: '#/agents/' + vm.host.id }, 'Host prüfen');
    return can('operator') && !vm.host.imported ? h('button', { class: 'btn small',
      onclick: () => vmBackupNow(vm.host, vm, plans) }, icon('play'), 'Jetzt sichern')
      : h('a', { href: vmHref(vm) }, 'Details');
  };
  const segments = Object.keys(rank).reverse().map(key => {
    const size = rows.filter(r => protection(r) === key).length;
    const label = num(size) + ' · ' + descriptions[key];
    return size ? h('a', { class: key, style: 'flex:' + size, title: label, 'aria-label': label,
      href: '#/vms?state=' + key }) : null;
  });
  return h('section', { class: 'protection-summary' },
    h('div', { class: 'row-between' }, h('h2', {}, `${num(count)} von ${num(rows.length)} VMs aktuell gesichert`),
      h('a', { href: '#/history', class: 'btn' }, icon('calendar'), '14 Tage vergleichen')),
    h('div', { class: 'protection-strip' }, segments),
    h('div', { class: 'row-between' }, h('b', {}, issues.length ? 'Handlungsbedarf · ' + num(issues.length) : 'Alle VM-Sicherungen aktuell'),
      h('a', { href: issues.length ? '#/vms?state=issues' : '#/vms' }, issues.length ? 'Fälle öffnen' : 'Alle VMs')),
    issues.length ? table([
      ['VM-Name', r => h('a', { href: vmHref(r.a) }, r.name)],
      ['Quellhost', r => r.address],
      ['Befund', r => h('span', { class: 'vm-status ' + protection(r) }, icon('alert'), descriptions[protection(r)])],
      ['Letzter Stand', r => r.last ? dt(r.last) : r.health === 'missing' ? 'Noch nie' : '–'],
      ['Nächster Schritt', step],
    ], issues.slice(0, 5), { stack: true }) : null);
}

function nextBackups(plans, storages) {
  const sortKey = x => x.next.replace(/^(\d\d)\.(\d\d)\.(\d{4})/, '$3-$2-$1');
  const scheduled = plans.filter(x => x.plan.enabled && x.next).sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
  return card(sectionLink('Nächste Sicherungen', '#/plans', 'Pläne öffnen'),
    table([['Start · Serverzeit', x => x.next], ['Backup-Plan', x => h('a', { href: '#/plans?selected=' + x.plan.id }, x.plan.name)],
      ['Maschinen', x => x.agents], ['Ziel', x => {
        const s = storages.find(s => x.plan.storage_id ? s.id === x.plan.storage_id : s.is_default);
        return s ? h('a', { href: '#/storages?store=' + s.id }, s.name) : '–';
      }]], scheduled.slice(0, 5), { empty: 'Keine weiteren Läufe geplant', stack: true }));
}

export async function pageDashboard() {
  const [d, stats, storages, active, inventory, plans] = await Promise.all([api('GET', '/api/dashboard'), api('GET', '/api/stats?days=30'),
    api('GET', '/api/storages'), api('GET', '/api/jobs?status=active&limit=300'),
    api('GET', '/api/agents?health=1&history=1'), api('GET', '/api/plans')]);
  state.updateSources?.(inventory.agents);
  const protectionSummary = vmOverview(inventory, plans);
  const health = healthPanel(stats, d.stale_days);
  const current = new Map(active.map((j) => [j.id, j]));
  const live = h('div');
  const renderActive = () => {
    const priority = { running: 0, waiting: 1, queued: 2 };
    const jobs = [...current.values()].sort((a, b) => priority[a.status] - priority[b.status]);
    const updates = new Map(), entries = [];
    for (const j of jobs) {
      const queuedUpdate = j.status === 'queued' && j.type === 'update' && j.agent_id;
      if (queuedUpdate && updates.has(j.agent_id)) {
        updates.get(j.agent_id).count++;
        continue;
      }
      if (entries.length >= 5) continue;
      const entry = { job: j, count: 1 };
      if (queuedUpdate) updates.set(j.agent_id, entry);
      entries.push(entry);
    }
    const recent = d.recent.filter(j => !isActive(j) && !current.has(j.id));
    const rows = entries.concat(recent.slice(0, 5 - entries.length).map(job => ({ job, count: 1 })));
    const path = ({ job: j, count }) => count > 1 ? '#/jobs?status=active&type=update&agent=' + encodeURIComponent(j.agent_id) : '#/jobs/' + j.id;
    live.replaceChildren(table([
      ['Maschine', row => h('a', { href: path(row) }, row.job.hostname || row.job.agent_id || 'Server')],
      ['Typ', ({ job }) => platformCell(job)],
      ['Auftrag', ({ job: j, count }) => (count > 1 ? count + ' × ' : '') + (jobText[j.type] || j.type)],
      ['Backup-Plan', ({ job }) => job.plan_name || '–'],
      ['Status', ({ job }) => jobStatus(job)],
      ['Dauer', ({ job }) => job.started ? dur((job.finished || Date.now() / 1000) - job.started) : '–'],
      ['Zeitpunkt', ({ job }) => dt(job.finished || job.started || job.created)],
    ], rows, { onclick: row => location.hash = path(row), empty: 'Keine Aufträge' }));
  };
  renderActive();
  let timer;
  const refresh = () => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      if (live.isConnected) window.dispatchEvent(new Event('bastion-refresh'));
    }, 1200);
  };
  onPage('job', (j) => {
    if (isActive(j)) current.set(j.id, j);
    else { current.delete(j.id); refresh(); }
    renderActive();
  });
  onPage('agent', refresh);

  return h('div', { class: 'dashboard' },
    pageHead('Übersicht', null,
      h('button', { class: 'icon-btn', title: 'Aktualisieren', onclick: () => window.dispatchEvent(new Event('bastion-refresh')) }, icon('refresh')),
      can('admin') && !d.agents ? h('a', { class: 'btn primary', href: '#/rollout' }, icon('plus'), 'Maschine hinzufügen') :
        can('admin') ? h('a', { class: 'btn primary', href: '#/plans/new' }, icon('plus'), 'Backup-Plan erstellen') : null),
    protectionSummary || summaries(d, health.count),
    attention(d, storages, stats),
    h('div', { class: 'grid overview-panels' }, nextBackups(plans, storages), capacityPanel(storages)),
    card(sectionLink('Aktuelle Aufträge', '#/jobs?status=all', 'Alle anzeigen'), live),
    protectionSummary ? summaries(d, health.count) : null,
    backupActivity(stats.days.slice(-14)),
    fold('Backup-Status · ' + health.count + ' Hinweise', h('div', { class: 'grid two dash-pair' }, health.summary, health.attention)),
    fold('Speicherbelegung und Prognose', storagePanel(storages, d, stats)),
    fold('Geplante Backups', calendarPanel(stats)));
}

// ---------- Maschinen ----------
function platformCell(a) {
  const [symbol, label] = platform(a);
  return h('span', { class: 'platform', title: a.os_version || label }, icon(symbol, 'platform-' + symbol), label);
}

export function typeBadge(a) {
  const type = machineType(a);
  return h('span', { class: 'machine-kind ' + type }, icon(platform(a)[0], 'platform-' + platform(a)[0]), types[type]);
}
const machineHref = a => a.vm ? vmHref(a) : '#/agents/' + a.id;

function machineName({ a, name, group, type }) {
  const hint = [a.proxy ? 'VMware ESXi über ' + (a.proxy_host || 'Proxy') : types[type], group, a.id, ...(a.ips || [])].filter(Boolean).join(' · ');
  return h('div', { class: 'machine-name' },
    h('a', { href: machineHref(a), title: hint, onclick: e => e.stopPropagation() }, name),
    a.update_available && !a.removed ? h('span', { class: 'update-mark', title: 'Update verfügbar', 'aria-label': 'Update verfügbar' }, icon('refresh')) : null);
}

function lastBackup({ a, health, last }) {
  const time = last ? ago(last) : '–';
  return h('div', { class: 'last-backup', title: dt(last) },
    health === 'current' && a.last_status !== 'failed' ? h('span', { class: 'ok-t', title: 'Aktuell', 'aria-label': 'Aktuell' }, icon('check')) : null,
    health && health !== 'current' ? healthBadge(health) : null,
    last || !health ? time : null,
    a.last_status === 'failed' ? badge('bad', 'Lauf fehlgeschlagen') : null);
}

function machineStatus(a) {
  if (a.vm) return vmState(a);
  if (a.removed) return badge('warn', 'Deinstalliert');
  if (a.imported) return badge('info', 'Importiert');
  return h('span', { class: 'machine-status', title: a.online ? '' : 'Zuletzt online ' + ago(a.last_seen) },
    h('i', { class: 'dot' + (a.online ? ' on' : '') }), a.online ? 'Online' : 'Offline');
}

export async function pageAgents(query = '') {
  const [data, plans] = await Promise.all([api('GET', '/api/agents?health=1'), api('GET', '/api/plans')]);
  const { agents } = data;
  state.updateSources?.(agents);
  const groups = [...new Set(agents.map(a => a.group).filter(Boolean))].sort();
  const buildRows = () => inventoryRows(data, (v, host) => vmPlans(v, host, plans).map(p => p.plan.name));
  let rows = buildRows();
  const params = new URLSearchParams(query);
  const tabs = [['', 'Alle Backups'], ['issues', 'Hinweise'], ...healthKinds];
  const statuses = [['online', 'Online / Läuft'], ['offline', 'Offline / Aus'], ['unplanned', 'Ohne Plan'],
    ['failed', 'Letzter Lauf fehlgeschlagen'], ['update', 'Update verfügbar'], ['imported', 'Importiert'],
    ['gone', 'Entfernte VMs'], ['removed', 'Deinstalliert']];
  const sorts = { name: 'Maschine', system: 'Typ', address: 'IP / Host', status: 'Status', last: 'Letztes Backup', plan: 'Plan' };
  const pick = (key, keys) => keys.includes(params.get(key)) ? params.get(key) : '';
  const f = {
    q: params.get('q') || '', type: pick('type', Object.keys(types)), group: pick('group', groups),
    status: pick('status', statuses.map(s => s[0])), health: pick('health', tabs.map(t => t[0])),
    sort: pick('sort', Object.keys(sorts)) || 'name', desc: params.get('desc') === '1',
    page: Number(params.get('page')), size: Number(pick('size', ['25', '50', '100'])) || 25,
  };
  const list = h('div', { class: 'stack-table machine-list' });
  const summary = h('span');
  const top = h('div'), bottom = h('div');
  const reset = h('button', { type: 'button', class: 'btn', title: 'Filter löschen', 'aria-label': 'Filter löschen', onclick: () => {
    Object.assign(f, { q: '', type: '', status: '', group: '', health: '', page: 1 });
    for (const el of filters.querySelectorAll('input, select')) el.value = '';
    render();
  } }, icon('x'));
  const changeFilter = (key, value) => {
    f[key] = value;
    f.page = 1;
    render();
  };
  const healthSelect = h('select', { 'aria-label': 'Backup-Status', onchange: e => changeFilter('health', e.target.value) },
    tabs.map(([value, name]) => h('option', { value, selected: value === f.health }, name)));
  const filter = (key, label, options) => h('select', { 'aria-label': label, onchange: e => changeFilter(key, e.target.value) },
    [['', label], ...options].map(([value, name]) => h('option', { value, selected: value === f[key] }, name)));
  const changePage = (page, size) => {
    f.page = page;
    f.size = size;
    render();
    top.scrollIntoView({ block: 'start' });
  };
  const render = () => {
    const archived = ['gone', 'removed'].includes(f.status);
    if (archived) f.health = '';
    const { matches, counts } = selectMachines(rows, f);
    const range = pageRange(matches.length, f.page, f.size);
    f.page = range.page;
    const active = rows.filter(r => !['removed', 'gone'].includes(r.status));
    summary.textContent = num(active.length);
    summary.title = Object.entries(types).map(([k, label]) => {
      const n = active.filter(r => r.type === k).length;
      return num(n) + ' ' + label + (k !== 'server' && n !== 1 ? 's' : '');
    }).join(' · ');
    healthSelect.hidden = archived;
    healthSelect.value = f.health;
    tabs.forEach(([key, label], i) => {
      healthSelect.options[i].textContent = key ? label + ' (' + num(counts[key]) + ')' : label;
    });
    reset.hidden = !(f.q || f.type || f.status || f.group || f.health);
    top.replaceChildren(pager(range, matches.length, f.size, changePage));
    bottom.replaceChildren(...(range.pages > 1 ? [pager(range, matches.length, f.size, changePage)] : []));
    const cols = [
      [sorts.name, machineName],
      [sorts.system, r => platformCell(r.a)],
      [sorts.address, r => h('span', { class: 'muted', title: r.group || '' }, r.address || '–')],
      [sorts.status, r => machineStatus(r.a)],
      [sorts.last, lastBackup],
      [sorts.plan, r => archived ? '–' : r.plan ? h('span', { class: 'plan-text', title: r.plan }, r.plan) : h('span', { class: 'muted' }, 'Kein Plan')],
    ];
    if (can('operator') && !archived) cols.push(['', ({ a, name }) => a.imported ? null :
      h('button', { class: 'btn small', title: name + ' sichern', 'aria-label': name + ' sichern', onclick: e => {
        e.stopPropagation();
        a.vm ? vmBackupNow(a.host, a, plans) : backupNow(a, plans);
      } }, icon('play')), 'right']);
    const grid = table(cols, matches.slice(range.start, range.end), {
      onclick: r => location.hash = machineHref(r.a), empty: 'Keine Maschinen für diese Auswahl',
    });
    grid.querySelectorAll('th').forEach((th, i) => {
      const key = Object.keys(sorts)[i];
      if (!key) return;
      const selected = f.sort === key;
      if (selected) th.setAttribute('aria-sort', f.desc ? 'descending' : 'ascending');
      th.replaceChildren(h('button', { class: 'sort-heading', onclick: () => {
        f.desc = selected && !f.desc;
        changeFilter('sort', key);
      } },
        sorts[key], icon('down', selected && !f.desc ? 'ascending' : '')));
    });
    list.replaceChildren(grid);
    // Keep filters and page on return from a detail view without reloading on each keystroke.
    if (list.isConnected) {
      const next = new URLSearchParams();
      for (const [key, value] of Object.entries(f)) {
        if (!value || key === 'sort' && value === 'name' || key === 'size' && value === 25 || key === 'page' && value === 1) continue;
        next.set(key, value === true ? '1' : value);
      }
      history.replaceState(null, '', '#/agents' + (next.size ? '?' + next : ''));
    }
  };
  const filters = h('div', { class: 'toolbar machine-filters' },
    h('div', { class: 'search grow' }, icon('search'), h('input', { type: 'search', 'aria-label': 'Maschinen suchen',
      placeholder: 'Maschinen suchen', title: 'Name, IP, Kennung, Gruppe oder Plan', value: f.q, oninput: e => changeFilter('q', e.target.value) })),
    filter('type', 'Alle Typen', Object.entries(types)), filter('status', 'Alle Status', statuses), healthSelect,
    groups.length ? filter('group', 'Alle Gruppen', groups.map(g => [g, g])) : null, reset);
  render();
  onPage('agent', ev => {
    const a = agents.find(x => x.id === ev.id);
    if (!a || a.online === ev.online && !ev.removed) return;
    a.online = ev.online;
    if (ev.removed) a.removed = Date.now() / 1000;
    rows = buildRows();
    render();
  });
  return h('div', { class: 'inventory' },
    pageHead(h('span', { class: 'inventory-title' }, 'Maschinen', summary), null,
      can('admin') ? actionMenu(
        agents.some(a => !a.removed && a.update_available) ? h('button', { onclick: () =>
          confirmBox('Agents aktualisieren', (f.group ? 'Gruppe „' + f.group + '“' : 'Alle Gruppen') + ' – alle veralteten Agents erhalten das Update und starten neu.', 'Aktualisieren', () => api('POST', '/api/agents/all/update' + (f.group ? '?group=' + encodeURIComponent(f.group) : ''))) }, icon('refresh'), 'Agents aktualisieren') : null,
        h('button', { onclick: () => vmwareDialog(agents) }, icon('server'), 'VMware-Host'),
        h('button', { onclick: () => location.hash = '#/acronis' }, icon('download'), 'Acronis-Import')) : null,
      can('admin') ? h('a', { href: '#/rollout', class: 'btn primary' }, icon('plus'), 'Maschine hinzufügen') : null),
    card(null, filters, top, list, bottom));
}

// ---------- VMs (Hyper-V, Proxmox) ----------
const vmStateText = { Running: 'Läuft', Off: 'Aus', Saved: 'gespeichert', Paused: 'angehalten', Starting: 'startet', Stopping: 'fährt herunter' };
const consistency = { application: ['ok', 'anwendungskonsistent'], crash: ['warn', 'absturzkonsistent'], offline: ['info', 'ausgeschaltet gesichert'] };
const vmHref = (v) => `#/agents/${v.agent_id}/vms/${encodeURIComponent(v.id)}`;
const vmName = (v) => h('div', { class: 'cell-main vm-name' }, icon('vm', 'vm-ic'),
  h('div', {}, h('a', { href: vmHref(v), onclick: (e) => e.stopPropagation() }, v.name), h('div', { class: 'small muted' }, num(v.backups) + (v.backups === 1 ? ' Backup' : ' Backups'))));
const vmState = (v) => v.gone ? h('span', { class: 'badge warn', title: 'Seit ' + dt(v.gone) + ' nicht mehr auf dem Host. Die Backups bleiben erhalten.' }, 'nicht mehr auf dem Host')
  : h('span', { class: 'machine-status' }, h('i', { class: 'dot' + (v.state === 'Running' ? ' on' : '') }), vmStateText[v.state] || v.state || 'Unbekannt');
const vmLast = (v) => h('div', {}, v.last_backup ? ago(v.last_backup) : 'noch nie',
  v.consistency && consistency[v.consistency] ? h('div', {}, badge(...consistency[v.consistency])) : null);
function matchesGuest(plan, host, v) {
  const targets = plan.targets || [];
  if (plan.kind === 'image') return targets.includes('vm:' + host.id + ':' + v.id) || targets.includes('vm:' + host.id + ':*');
  return plan.kind === 'vm' && (targets.includes('all') || targets.includes('agent:' + host.id) || targets.includes('group:' + host.group))
    && (!plan.paths?.length || plan.paths.some((n) => n.toLowerCase() === v.name.toLowerCase()));
}
export function vmPlans(v, host, plans) {
  return plans.filter(({ plan }) => matchesGuest(plan, host, v));
}
const vmPlanCell = (list) => list.length ? h('span', { class: 'small' }, list.map((p) => p.plan.name).join(', ')) : h('span', { class: 'muted' }, 'Kein Plan');

export function vmBackupNow(host, v, plans) {
  const mine = vmPlans(v, host, plans);
  const sel = h('select', { name: 'plan' }, h('option', { value: 'vm' }, `Nur ${v.name}, einmalig (Standard-Speicherort, ohne Aufbewahrung)`),
    mine.map((p) => h('option', { value: p.plan.id }, `Plan ${p.plan.name} (${p.plan.kind === 'image' ? 'ausgewählte VMs auf ' + host.hostname : p.plan.paths?.length ? p.plan.paths.join(', ') : 'alle VMs des Hosts'})`)));
  modal(`Backup von ${v.name}`, h('div', {}, field('Umfang', sel),
    h('p', { class: 'small muted' }, `Die VM läuft weiter. Der Checkpoint auf ${host.hostname} ist temporär.`),
    !host.online ? h('div', { class: 'callout warn' }, icon('alert'), `${host.hostname} ist offline. Das Backup startet, sobald der Host erreichbar ist.`) : null),
    h('button', { class: 'btn primary', onclick: () => {
      closeModal();
      const body = sel.value === 'vm' ? { vms: [v.name] } : { plan_id: Number(sel.value), guest_plan: true };
      act(async () => { const r = await api('POST', `/api/agents/${host.id}/backup`, body); location.hash = '#/jobs/' + r.job_id; }, null, () => {});
    } }, icon('play'), 'Starten'));
}

function vmTable(vms, host, plans) {
  return table([
    ['VM', vmName],
    ['Zustand', vmState],
    ['Festplatten', (v) => h('span', { class: 'small' }, v.disk_bytes ? bytes(v.disk_bytes) : '–')],
    ['Letztes Backup', vmLast],
    ['Pläne', (v) => vmPlanCell(vmPlans(v, host, plans))],
    ['', (v) => can('operator') && !host.removed && !v.gone ? h('button', { class: 'btn small', onclick: (e) => { e.stopPropagation(); vmBackupNow(host, v, plans); } }, icon('play'), 'Sichern') : '', 'right'],
  ], vms, { stack: true, onclick: (v) => location.hash = vmHref(v), empty: 'Keine VMs' });
}

export async function pageVM(agentID, vmID) {
  vmID = decodeURIComponent(vmID);
  const [d, plans, agent] = await Promise.all([api('GET', `/api/agents/${agentID}/vms/${encodeURIComponent(vmID)}`), api('GET', '/api/plans'), api('GET', '/api/agents/' + agentID)]);
  const v = d.vm, i = d.info || {}, host = { ...agent.agent, plans: agent.plans || [] };
  const mem = i.dynamic_memory ? `${bytes(i.memory_startup)} (dynamisch ${bytes(i.memory_minimum)} – ${bytes(i.memory_maximum)})` : bytes(i.memory_startup || v.memory);
  return h('div', {},
    pageHead(h('span', { class: 'cell-main' }, v.name, typeBadge({ vm: true })),
      h('span', {}, (sources[vmSource(host, i)] || 'VM') + ' auf ', h('a', { href: '#/agents/' + agentID }, d.host.hostname), ` · ${v.gone ? 'nicht mehr auf dem Host' : vmStateText[v.state] || v.state || 'Zustand unbekannt'}`,
        v.seen ? ` · gemeldet ${ago(v.seen)}` : ''),
      can('operator') && !d.host.removed && !v.gone ? h('button', { class: 'btn primary', onclick: () => vmBackupNow(host, v, plans) }, icon('play'), 'Jetzt sichern') : null),
    v.gone ? h('div', { class: 'callout warn' }, icon('alert'), `Diese VM ist seit ${dt(v.gone)} nicht mehr auf ${d.host.hostname}. Ihre Backups bleiben erhalten, bis die Aufbewahrung sie löscht.`) : null,
    (i.tpm) ? h('div', { class: 'callout warn' }, icon('alert'), 'Die VM hat ein virtuelles TPM. Dessen Schlüssel werden noch nicht gesichert: BitLocker-Wiederherstellungsschlüssel bereithalten.') : null,
    card(`Backups (${d.backups.length})`, table([
      ['Zeitpunkt', (b) => h('div', {}, h('a', { href: `#/snapshots/${b.snapshot_id}?vol=${encodeURIComponent(b.volume || v.name)}` }, dt(b.time)),
        h('div', { class: 'small muted' }, b.plan_name || 'Manuell'))],
      ['Konsistenz', (b) => consistency[b.consistency] ? badge(...consistency[b.consistency]) : b.consistency],
      ['Größe', (b) => bytes(b.size), 'right nowrap'],
      ['', (b) => h('span', { class: 'actions backup-actions' }, b.keep ? h('span', { class: 'badge ok', title: 'Wird von der Aufbewahrung nicht gelöscht' }, icon('pin')) : null,
        can('admin') ? h('button', { class: 'btn small', disabled: b.unusable, title: b.unusable ? 'Prüfung fehlgeschlagen' : null, onclick: (e) => { e.stopPropagation(); restoreVMDialog({ id: b.snapshot_id, time: b.time, hostname: d.host.hostname, size: b.size }, b.volume || v.name); } }, icon('restore'), 'Wiederherstellen') : null,
        h('button', { class: 'btn small', onclick: (e) => { e.stopPropagation(); location.hash = `#/snapshots/${b.snapshot_id}?vol=${encodeURIComponent(b.volume || v.name)}`; } }, icon('search'), 'Durchsuchen')), 'right'],
    ], d.backups, { stack: true, onclick: (b) => location.hash = `#/snapshots/${b.snapshot_id}?vol=${encodeURIComponent(b.volume || v.name)}`, empty: 'Noch keine Backups dieser VM' })),
    can('admin') ? await bootTests(agentID, vmID, v.name, undefined, !!d.backups.length) : null,
    fold('Hardware, Datenträger und Netzwerk',
      h('div', { class: 'grid two-one' },
      card('Festplatten', (i.disks || []).length ? table([
        ['Anschluss', (x) => h('span', { class: 'small' }, `${x.controller} ${x.controller_number}:${x.location}`)],
        ['Datei', (x) => h('span', { class: 'small mono' }, x.path)],
        ['Größe', (x) => bytes(x.size), 'right'],
      ], i.disks) : h('div', { class: 'empty' }, 'Keine Angaben vom Host'),
      (i.nics || []).length ? h('div', {}, h('h3', {}, 'Netzwerk'), table([
        ['Karte', (x) => x.name],
        ['Switch', (x) => x.switch || h('span', { class: 'muted' }, 'nicht verbunden')],
        ['MAC', (x) => h('span', { class: 'small mono' }, (x.mac || '') + (x.static_mac ? ' (fest)' : ''))],
        ['VLAN', (x) => x.vlan || '–'],
      ], i.nics)) : null),
      card('Hardware',
        h('dl', { class: 'kv' },
          h('dt', {}, 'Generation'), h('dd', {}, i.generation || v.generation || '–', i.version ? h('span', { class: 'muted small' }, ` · Konfiguration ${i.version}`) : null),
          h('dt', {}, 'Prozessoren'), h('dd', {}, i.cpus || v.cpus || '–'),
          h('dt', {}, 'Arbeitsspeicher'), h('dd', {}, mem),
          h('dt', {}, 'Secure Boot'), h('dd', {}, i.secure_boot ? 'an' + (i.secure_boot_template ? ` (${i.secure_boot_template})` : '') : 'aus'),
          h('dt', {}, 'vTPM'), h('dd', {}, i.tpm ? 'ja' : 'nein'),
          h('dt', {}, 'Pläne'), h('dd', {}, vmPlanCell(vmPlans(v, host, plans))),
          h('dt', {}, 'Pfad'), h('dd', { class: 'small mono' }, i.path || '–'),
          h('dt', {}, 'VM-ID'), h('dd', { class: 'small mono' }, v.id))))),
    card('Aufträge (VM-Backups des Hosts)', jobTable(d.jobs, { live: true, filter: (j) => j.agent_id === agentID })));
}

// ---------- Laufwerksauswahl für Image-Backups ----------
// Volume keys compare like on the agent: "f:\" is "F:", "/data/" is "/data".
export const normVolume = (k) => /^[a-z]:[\\/]?\*?$/i.test(k.trim()) ? k.trim()[0].toUpperCase() + ':' : k.trim().replace(/(.)\/+$/, '$1');

// volumePicker shows the volumes the agents reported, checked = backed up.
// skip holds the normalized keys left out; hosts() returns the agents the
// selection applies to. Volumes needed to start the system cannot be
// deselected, the agent backs them up anyway.
export function volumePicker(skip, hosts, onChange) {
  const list = h('div', { class: 'target-list' });
  const note = h('div');
  function render() {
    const byKey = new Map();
    for (const a of hosts()) {
      for (const v of a.volumes || []) {
        const k = normVolume(v.key);
        const e = byKey.get(k) || { key: v.key, v, hosts: [], required: false, system: false };
        e.hosts.push(a.hostname);
        e.required ||= !!v.required;
        e.system ||= !!v.system_disk;
        byKey.set(k, e);
      }
    }
    const all = [...byKey.entries()].sort((x, y) => (y[1].required - x[1].required) || x[0].localeCompare(y[0], 'de', { numeric: true }));
    const multi = hosts().length > 1;
    list.replaceChildren(...all.map(([k, e]) => {
      const box = h('input', { type: 'checkbox', 'aria-label': 'Volume ' + e.key + ' sichern', checked: e.required || !skip.has(k), disabled: e.required, onchange: () => {
        if (box.checked) skip.delete(k); else skip.add(k);
        render(); onChange?.();
      } });
      const v = e.v;
      const where = multi ? e.hosts.join(', ') : `Datenträger ${v.disk}${v.disk_model ? ' · ' + v.disk_model : ''}`;
      return h('label', { class: 'target-row' + (box.checked ? ' selected' : '') }, box,
        h('span', {}, h('b', {}, e.key), h('span', { class: 'muted small' }, [v.label, (v.fs || '').toUpperCase(), v.used ? 'belegt ' + bytes(v.used) : ''].filter(Boolean).join(' · '))),
        h('span', { class: 'small' }, bytes(v.size)),
        h('span', { class: 'small muted' }, e.required ? 'zum Starten nötig' : where));
    }));
    if (!all.length) list.append(h('div', { class: 'empty' }, hosts().length ? 'Die gewählten Maschinen haben noch kein Datenträger-Layout gemeldet.' : 'Wähle zuerst Maschinen aus.'));
    const orphan = [...skip].filter((k) => !byKey.has(k));
    const dataOff = all.filter(([k, e]) => !e.required && skip.has(k) && e.system);
    note.replaceChildren(
      orphan.length ? h('div', { class: 'actions' }, h('span', { class: 'muted small' }, 'Ausgelassen, auf keiner gewählten Maschine vorhanden:'),
        ...orphan.map((k) => h('button', { type: 'button', class: 'btn small', onclick: () => { skip.delete(k); render(); onChange?.(); } }, k + ' ×'))) : null,
      dataOff.length ? h('p', { class: 'muted small' }, `${dataOff.map(([, e]) => e.key).join(', ')} liegt auf dem Systemdatenträger; bei einer Wiederherstellung wird die Partition nicht neu angelegt.`) : null);
  }
  render();
  return { render, element: h('div', {}, list, note) };
}

export function backupNow(a, plans) {
  if (a.proxy) return vmwareBackupNow(a, plans);
  const mine = plans.filter(({ plan }) => plan.kind !== 'vm' && (plan.targets || []).some((t) => t === 'all' || t === 'agent:' + a.id || t === 'group:' + a.group));
  const skip = new Set();
  const vols = volumePicker(skip, () => [a]);
  const volWrap = h('div', {}, h('p', { class: 'muted small' }, 'Laufwerke dieses Backups (nur für das einmalige Image):'), vols.element);
  const sel = h('select', { name: 'plan', onchange: () => volWrap.classList.toggle('hidden', sel.value !== '0') },
    mine.map((p) => h('option', { value: p.plan.id }, p.plan.name)), h('option', { value: 0 }, 'Einmaliges Image-Backup (Standard-Speicherort)'));
  volWrap.classList.toggle('hidden', sel.value !== '0');
  modal(`Backup von ${a.hostname}`, h('div', {}, field('Plan', sel), (a.volumes || []).length ? volWrap : null,
    !a.online ? h('div', { class: 'callout warn' }, icon('alert'), 'Die Maschine ist offline. Das Backup startet, sobald er erreichbar ist (Wake-on-LAN wird versucht).') : null),
    h('button', { class: 'btn primary', onclick: () => { closeModal(); act(() => api('POST', `/api/agents/${a.id}/backup`, { plan_id: Number(sel.value), skip_volumes: sel.value === '0' ? [...skip] : [] }), 'Backup eingeplant'); } }, icon('play'), 'Starten'));
}

// A VMware host: its VM plans, or all VMs once.
function vmwareBackupNow(a, plans) {
  const mine = plans.filter(({ plan }) => plan.kind === 'vm' && (plan.targets || []).some((t) => t === 'all' || t === 'agent:' + a.id || t === 'group:' + a.group));
  const vms = (a.vms || []).filter((v) => !v.gone).map((v) => v.name);
  const sel = h('select', { name: 'plan' }, mine.map((p) => h('option', { value: p.plan.id }, p.plan.name)),
    vms.length ? h('option', { value: 0 }, `Alle ${vms.length} VMs einmalig (Standard-Speicherort)`) : null);
  if (!sel.options.length) { toast('Noch keine VMs gemeldet – der Proxy verbindet sich gerade.', true); return; }
  modal(`Backup von ${a.hostname}`, h('div', {}, field('Plan', sel),
    !a.online ? h('div', { class: 'callout warn' }, icon('alert'), 'Der lesende Agent ist offline. Das Backup startet, sobald er wieder erreichbar ist.') : null),
    h('button', { class: 'btn primary', onclick: () => { closeModal(); act(() => api('POST', `/api/agents/${a.id}/backup`, sel.value === '0' ? { vms } : { plan_id: Number(sel.value) }), 'Backup eingeplant'); } }, icon('play'), 'Starten'));
}

function machineDisks(layout) {
  if (!layout?.disks?.length) return null;
  const disks = [...layout.disks].sort((a, b) => a.number - b.number);
  const partition = p => {
    const known = p.used > 0 && p.size > 0;
    const percent = known ? Math.min(100, 100 * p.used / p.size) : 0;
    const name = p.mount || p.label || p.role || 'Partition';
    return h('div', { class: 'drive' },
      h('div', { class: 'row-between' }, h('strong', {}, name),
        h('span', { class: 'small muted' }, known ? bytes(p.used) + ' von ' + bytes(p.size) + ' belegt' : bytes(p.size))),
      known ? progress(percent, percent >= 90 ? 'bad' : '') : null);
  };
  return card(h('h2', {}, icon('hdd'), 'Datenträger'), disks.map(d => {
    const parts = d.partitions || [];
    const visible = parts.filter(p => p.mount || p.volume || p.role === 'data' || p.role === 'system');
    return h('div', { class: 'drive-group' },
      h('details', {}, h('summary', {}, 'Datenträger ' + d.number, d.system ? badge('info', 'System') : null,
        h('span', { class: 'small muted' }, bytes(d.size))),
        h('div', { class: 'disk-meta small muted' }, [d.model, d.style?.toUpperCase(), layout.firmware?.toUpperCase()].filter(Boolean).join(' · ')),
        parts.map(p => h('div', { class: 'row-between small' },
          [p.mount, p.label, p.role, p.fs, p.volume ? 'zur Sicherung vorgesehen' : ''].filter(Boolean).join(' · '), bytes(p.size)))),
      visible.map(partition));
  }));
}

function machineInfo(d, vmware) {
  const a = d.agent;
  const pair = (key, value) => value ? [h('dt', {}, key), h('dd', {}, value)] : null;
  return h('aside', { class: 'machine-info' },
    card(h('h2', {}, icon('monitor'), 'System'),
      h('dl', { class: 'kv' },
        pair('Betriebssystem', a.os_version || osText(a.os)),
        pair('Agent-Version', a.version),
        pair('Gruppe', a.group),
        a.proxy && vmware ? pair('VM-Kopien', vmware.restore_enabled ? (a.hypervisor ? 'Freigegeben' : 'Freigegeben · Ziel noch nicht gemeldet') : 'Gesperrt') : null,
        a.proxy ? pair('Proxy', h('a', { href: '#/agents/' + a.proxy }, a.proxy_host || a.proxy)) : null),
      h('details', {}, h('summary', {}, 'Technische Details'),
        h('dl', { class: 'kv' }, pair('Angemeldet', dt(d.enrolled)), pair('MAC', d.macs?.join(', ')),
          pair('Agent-ID', h('code', {}, a.id)), pair('Architektur', a.arch),
          pair('VMware-Benutzer', vmware?.user),
          pair('SHA-256', vmware?.thumbprint && h('code', { class: 'cert-pin' }, vmware.thumbprint))))),
    machineDisks(d.layout));
}

function machineHistory(d, plans, tests) {
  const a = d.agent;
  const jobs = new Map(d.jobs.map(j => [j.id, j]));
  const recent = h('div');
  const renderJobs = () => {
    const rows = [...jobs.values()].sort((x, y) => y.id - x.id).slice(0, 10);
    recent.replaceChildren(table([
      ['Auftrag', j => h('a', { href: '#/jobs/' + j.id }, jobText[j.type] || j.type, h('span', { class: 'muted small' }, ' #' + j.id))],
      ['Status', jobStatus],
      ['Zeitpunkt', j => dt(j.finished || j.started || j.created)],
      ['Meldung', j => h('span', { class: 'small muted job-message', title: j.message }, j.message || j.plan_name || '–')],
    ], rows, { onclick: j => location.hash = '#/jobs/' + j.id, empty: 'Noch keine Aufträge' }),
    h('a', { class: 'history-all', href: '#/jobs?status=all&agent=' + encodeURIComponent(a.id) }, 'Alle Aufträge', icon('down')));
  };
  renderJobs();
  onPage('job', j => {
    if (j.agent_id !== a.id) return;
    jobs.set(j.id, j);
    if (jobs.size > 30) jobs.delete(Math.min(...jobs.keys()));
    renderJobs();
  });
  const snapshots = h('div');
  const draw = (page, size) => {
    const range = pageRange(d.snapshots.length, page, size);
    snapshots.replaceChildren(snapshotTable(d.snapshots.slice(range.start, range.end), a));
    if (d.snapshots.length > 25) snapshots.append(pager(range, d.snapshots.length, size, draw));
  };
  draw(1, 25);
  const tabs = h('div', { class: 'tabs', role: 'group', 'aria-label': 'Maschinenansicht' });
  const body = h('div', { class: 'history-body' });
  const add = (name, view, count) => {
    const button = h('button', { type: 'button', onclick: () => {
      for (const other of tabs.children) {
        other.classList.toggle('active', other === button);
        other.setAttribute('aria-pressed', String(other === button));
      }
      body.replaceChildren(view);
    } }, name, count != null ? h('span', {}, count) : null);
    tabs.append(button);
    return button;
  };
  const backups = add('Backups', h('div', {}, d.snapshots.length ? timeline(d.snapshots) : null, snapshots), d.snapshots.length === 500 ? '500+' : d.snapshots.length);
  const activity = add('Aufträge', recent);
  const guests = d.vms?.length ? add('Virtuelle Maschinen', vmTable(d.vms, { ...a, plans: d.plans || [] }, plans), d.vms.length) : null;
  if (tests) add('Wiederherstellungstest', tests);
  (guests || (d.snapshots.length && !d.jobs.some(j => j.status === 'running') ? backups : activity)).click();
  return h('section', { class: 'card machine-history' }, tabs, body);
}

function machineSummary(d) {
  const latest = d.snapshots[0];
  const names = d.plans || [];
  const metric = (symbol, label, value, tone = '') => h('div', { class: 'machine-metric ' + tone },
    h('span', {}, icon(symbol)), h('div', {}, h('div', { class: 'small muted' }, label), h('strong', {}, value)));
  return h('section', { class: 'card machine-summary' },
    metric('shield', 'Letztes Backup', latest ? h('a', { href: '#/snapshots/' + latest.id }, dt(latest.time),
      latest.verified && !latest.verify_ok ? badge('bad', 'Prüffehler') : null) : 'Noch kein Backup', latest ? '' : 'missing'),
    metric('calendar', names.length > 1 ? 'Backup-Pläne' : 'Backup-Plan', names.length
      ? h('a', { href: '#/plans', title: names.join(', ') }, names[0], names.length > 1 ? ' +' + (names.length - 1) : '')
      : 'Nicht zugewiesen'),
    metric('refresh', 'Letzter Kontakt', d.agent.last_seen ? dt(d.agent.last_seen) : '–'));
}

const kindText = { image: 'Image', files: 'Dateien', vm: 'VMs' };

function timeline(snaps) {
  if (!snaps.length) return h('div', { class: 'empty' }, 'Noch keine Backups');
  const now = Date.now() / 1000, span = 30 * 86400;
  return h('div', { class: 'timeline' },
    h('div', { class: 'tl-bar' }, snaps.filter((s) => now - s.time < span).map((s) => h('a', {
      href: '#/snapshots/' + s.id, class: 'tl-dot ' + (s.kind === 'files' ? 'files' : 'img'),
      style: `left:${100 - (now - s.time) / span * 100}%`, title: `${dt(s.time)} · ${kindText[s.kind] || 'Dateien'} · ${bytes(s.bytes)}`,
    }))),
    h('div', { class: 'tl-axis small muted' }, h('span', {}, 'vor 30 Tagen'), h('span', {}, 'vor 15 Tagen'), h('span', {}, 'heute')));
}

export async function pageAgent(id) {
  const [d, plans] = await Promise.all([api('GET', '/api/agents/' + id), api('GET', '/api/plans')]);
  const a = d.agent;
  const images = d.snapshots.filter((s) => s.kind === 'image');
  const tests = can('admin') && Object.keys(d.test_scopes || {}).length
    ? await machineTests(id, a.hostname, d.test_scopes, a.removed) : null;
  const vmware = a.proxy ? (await api('GET', '/api/vmware')).find(v => v.id === id) : null;
  const [symbol, system] = platform({ ...a, vms: d.vms });
  const kind = types[machineType({ ...a, vms: d.vms })];
  return h('div', { class: 'machine-detail' },
    h('a', { class: 'machine-back', href: '#/agents' }, icon('down'), 'Maschinen'),
    pageHead(h('span', { class: 'machine-title' },
      h('span', { class: 'machine-symbol', title: kind }, icon(symbol, 'platform-' + symbol)),
      h('span', {}, machineLabel(a.hostname, a.id)), machineStatus(a)),
      h('span', { class: 'machine-sub' }, [system, ...(a.ips || [])].filter(Boolean).join(' · ')),
      cloneNotice(d.clones),
      can('operator') && !a.removed && !a.imported ? h('button', { class: 'btn primary', onclick: () => backupNow({ ...a, vms: d.vms }, plans) }, icon('play'), 'Jetzt sichern') : null,
      can('admin') && images.length ? h('button', { class: 'btn', onclick: () => restoreImageDialog(images[0], a) }, icon('restore'), 'Wiederherstellen') : null,
      can('admin') && !a.removed && vmware ? h('button', { class: 'btn', onclick: async () => vmwareDialog(await api('GET', '/api/agents'), vmware) }, icon('gear'), 'Verbindung bearbeiten') : null,
      actionMenu(
          can('operator') ? h('button', { onclick: () => groupDialog({ ...a, vms: d.vms }) }, icon('gear'), 'Typ und Gruppe') : null,
          can('admin') && !a.removed && !a.imported && !a.proxy ? h('button', { onclick: () => act(() => api('POST', `/api/agents/${id}/update`), 'Update eingeplant') }, icon('refresh'), 'Agent aktualisieren') : null,
          can('admin') && !a.removed && !a.imported && !a.proxy ? h('button', { class: 'danger-t', onclick: () => confirmBox('Agent deinstallieren', `Der Agent wird von ${a.hostname} entfernt. Backups bleiben erhalten.`, 'Deinstallieren', () => api('POST', `/api/agents/${id}/uninstall`), true) }, icon('x'), 'Agent deinstallieren') : null,
          can('admin') ? h('button', { class: 'danger-t', onclick: () => confirmBox('Maschine entfernen', `${a.hostname} wird aus der Verwaltung entfernt. Backups bleiben bis zur Aufbewahrungsgrenze.`, 'Entfernen', async () => { await api('DELETE', '/api/agents/' + id); location.hash = '#/agents'; }, true) }, icon('trash'), 'Aus Verwaltung entfernen') : null)),
    d.replaces && can('admin') ? h('div', { class: 'callout warn' }, icon('alert'),
      h('span', {}, `Dieser Agent wurde vermutlich auf ${d.replaces.hostname} neu installiert (gleicher Name und gleiche MAC-Adresse wie `,
        h('a', { href: '#/agents/' + d.replaces.id }, 'der bisherige Eintrag'),
        `, ${d.replaces.snapshots} Backups). Den Verlauf nur übernehmen, wenn es wirklich dieselbe Maschine ist. `),
      h('button', { class: 'btn small', onclick: () => confirmBox('Verlauf übernehmen', `Backups, Aufträge, Pläne und Gruppe des bisherigen Eintrags von ${d.replaces.hostname} gehen auf diesen Agent über; der bisherige Eintrag wird entfernt.`, 'Übernehmen', () => api('POST', `/api/agents/${id}/merge`)) }, 'Verlauf übernehmen')) : null,
    vmwareNotice(vmware),
    a.imported ? h('div', { class: 'callout' }, icon('download'), 'Importierte Backups · Kein Agent installiert') : null,
    a.removed ? h('div', { class: 'callout warn' }, icon('alert'), 'Agent deinstalliert am ' + dt(a.removed) + '. Backups bleiben verfügbar.') : null,
    machineSummary(d),
    h('div', { class: 'machine-columns' }, machineHistory(d, plans, tests), machineInfo(d, vmware)));
}

// VMware ESXi: the host runs no agent; an agent elsewhere (proxy) reads its
// VMs through the vSphere API. The host is a machine of its own in Bastion.
function vmwareNotice(v) {
  if (!v) return null;
  const failed = v.attach_status === 'failed';
  const pending = ['queued', 'running'].includes(v.attach_status);
  if (!failed && !pending && v.proxy_online) return null;
  const offline = !v.proxy_online && 'Proxy offline';
  const status = failed ? 'VMware-Verbindung fehlgeschlagen' : pending && 'Verbindung wird eingerichtet …';
  const message = [offline, status].filter(Boolean).join(' · ');
  return h('div', { class: 'callout' + (failed || offline ? ' warn' : '') },
    icon(failed || offline ? 'alert' : 'refresh'),
    failed && v.attach_message
      ? h('details', {}, h('summary', {}, message), h('div', { class: 'small' }, v.attach_message))
      : message);
}

export function vmwareDialog(agents, v = null) {
  const proxies = agents.filter((a) => !a.removed && !a.imported && !a.proxy && (a.os === 'windows' || a.os === 'linux'))
    .sort((a, b) => b.online - a.online || a.hostname.localeCompare(b.hostname));
  if (!proxies.length) { toast('Windows- oder Linux-Agent als Proxy erforderlich.', true); return; }
  const name = h('input', { value: v?.name || '', placeholder: 'z. B. esxi01' });
  const host = h('input', { value: v?.host || '', class: 'mono', placeholder: 'esxi01.firma.local oder 192.168.1.20' });
  const user = h('input', { value: v?.user || 'root', autocomplete: 'off' });
  const pass = h('input', { type: 'password', autocomplete: 'new-password', placeholder: v ? 'unverändert' : '' });
  const proxy = h('select', {}, proxies.map((a) => h('option', { value: a.id, selected: a.id === v?.proxy }, a.hostname + (a.online ? '' : ' (offline)'))));
  const reset = h('input', { type: 'checkbox' });
  const enable = h('input', { type: 'checkbox', checked: !!v?.restore_enabled });
  const syncGrant = () => {
    enable.disabled = !v?.thumbprint || reset.checked || host.value.trim().toLowerCase() !== v.host.toLowerCase();
    if (enable.disabled) enable.checked = false;
  };
  host.oninput = reset.onchange = syncGrant;
  syncGrant();
  modal(v ? 'VMware-Host bearbeiten' : 'VMware-Host hinzufügen', h('div', {},
    h('div', { class: 'form-grid' }, field('Name in Bastion', name), field('Adresse (ESXi oder vCenter)', host)),
    h('div', { class: 'form-grid' }, field('Benutzer', user), field('Passwort', pass)),
    field('Agent (Proxy)', proxy, 'Benötigt HTTPS-Zugriff auf den Host (Port 443).'),
    fold('Zugangsdaten und Zertifikat', h('p', {}, 'Nur der Proxy erhält das verschlüsselt gespeicherte Passwort. Bastion merkt sich das Zertifikat bei der ersten Verbindung.')),
    v ? h('label', { class: 'check' }, reset, ' Neues Zertifikat des Hosts annehmen (nach einer Erneuerung)') : null,
    v?.thumbprint ? h('div', {},
      h('label', { class: 'check' }, enable, 'Fingerabdruck geprüft. Isolierte VM-Kopien auf diesem ESXi-Host erlauben.'),
      h('code', { class: 'cert-pin' }, v.thumbprint),
      h('p', { class: 'small muted' }, 'Direkte ESXi-Verbindung mit Importrechten erforderlich. Der Proxy braucht qemu-img und freien Arbeitsbereich. Neue VMs bleiben ausgeschaltet und haben keine Netzwerkkarten.'))
      : h('p', { class: 'small muted' }, 'Nach der ersten Verbindung kannst du hier den Fingerabdruck prüfen und ESXi als Ziel für VM-Kopien freigeben.'),
    h('div', { class: 'callout' }, icon('shield'), h('span', {}, 'Snapshots erfordern eine VMware-Lizenz mit API-Zugriff.'))),
  h('button', { class: 'btn primary', onclick: async () => {
    const body = { name: name.value, host: host.value, user: user.value, password: pass.value, proxy: proxy.value, reset_thumbprint: reset.checked,
      restore_enabled: enable.checked, confirm_thumbprint: enable.checked ? v.thumbprint : '' };
    try {
      const r = v ? await api('PUT', '/api/vmware/' + v.id, body) : await api('POST', '/api/vmware', body);
      closeModal();
      toast(v ? 'Gespeichert – Verbindung wird neu eingerichtet' : 'VMware-Host angelegt – der Agent verbindet sich jetzt');
      if (!v) location.hash = '#/agents/' + r.id; else window.dispatchEvent(new Event('bastion-refresh'));
    } catch (e) { toast(e.message, true); }
  } }, v ? 'Speichern' : 'Hinzufügen'), true);
}

// Acronis-Import: a Windows machine with the Acronis agent and the Bastion
// agent opens the archive (.tibx) through acrocmd and stores its newest
// backup as an image backup. VHDX files (converted backups) work without
// Acronis.
export function importDialog(agents) {
  const readers = agents.filter((a) => a.os === 'windows' && !a.removed && !a.imported && !a.vm);
  if (!readers.length) { toast('Für den Import wird ein Windows-Agent gebraucht (mit installiertem Acronis-Agent für .tibx).', true); return; }
  const reader = h('select', {}, readers.map((a) => h('option', { value: a.id }, a.hostname + (a.online ? '' : ' (offline)'))));
  const mode = h('select', {}, h('option', { value: 'tibx' }, 'Acronis-Archiv (.tibx) auf einer Freigabe'), h('option', { value: 'vhdx' }, 'In VHDX konvertiertes Backup'));
  const archive = h('input', { placeholder: '\\\\nas\\acronis\\PC-BUCHHALTUNG.tibx' });
  const user = h('input', { placeholder: 'z. B. NAS\\backup (leer = Rechte des Agents)', autocomplete: 'off' });
  const pass = h('input', { type: 'password', autocomplete: 'new-password' });
  const arcPass = h('input', { type: 'password', autocomplete: 'new-password', placeholder: 'nur bei verschlüsselten Archiven' });
  const files = h('textarea', { rows: 3, placeholder: 'D:\\Acronis-Export\\PC-BUCHHALTUNG.vhdx' });
  const tibxFields = h('div', {},
    field('Archivdatei', archive, 'Vollständiger Pfad zur .tibx-Datei. Importiert wird das neueste Backup im Archiv.'),
    field('Benutzer der Freigabe', user), field('Passwort der Freigabe', pass), field('Archiv-Passwort', arcPass));
  const vhdxFields = h('div', { hidden: true }, field('VHDX-Dateien', files, 'Eine Datei pro Zeile, alle Platten desselben Rechners, die Systemplatte zuerst.'));
  const targets = agents.filter((a) => !a.removed && !a.vm);
  const target = h('select', {}, h('option', { value: '' }, 'Neuer Eintrag (Name aus dem Backup)'),
    targets.map((a) => h('option', { value: a.id }, a.hostname + (a.imported ? ' (importiert)' : ''))));
  const name = h('input', { placeholder: 'leer = Rechnername aus dem Backup' });
  const nameField = field('Name des neuen Eintrags', name);
  target.onchange = () => { nameField.classList.toggle('hidden', target.value !== ''); };
  const when = h('input', { type: 'datetime-local' });
  const whenHint = h('small', {}, 'Leer lassen: Datum des Backups aus dem Archiv.');
  mode.onchange = () => {
    tibxFields.hidden = mode.value !== 'tibx';
    vhdxFields.hidden = mode.value === 'tibx';
    whenHint.textContent = mode.value === 'tibx' ? 'Leer lassen: Datum des Backups aus dem Archiv.' : 'Leer lassen: jetzt.';
  };
  modal('Acronis-Backup importieren', h('div', {},
    h('div', { class: 'callout' }, icon('alert'), h('span', {},
      'Der lesende Rechner braucht neben dem Bastion-Agent den Acronis-Agent (Cyber Protect): Acronis öffnet das Archiv, Bastion liest die eingehängten Laufwerke ',
      'und speichert sie als Image-Backup – durchsuchbar, als Bare-Metal oder als VM wiederherstellbar.')),
    field('Lesender Windows-Agent', reader, 'Mit Acronis-Agent; muss die Freigabe erreichen.'),
    field('Quelle', mode), tibxFields, vhdxFields,
    field('Zielmaschine', target, 'Läuft auf dem Rechner schon ein Bastion-Agent, ihn auswählen.'),
    nameField,
    h('label', { class: 'field' }, h('span', {}, 'Datum des Backups'), when, whenHint)),
  h('button', { class: 'btn primary', onclick: () => {
    const body = { agent_id: reader.value, target: target.value, hostname: name.value.trim(), source: 'Acronis',
      time: when.value ? Math.floor(new Date(when.value).getTime() / 1000) : 0 };
    if (mode.value === 'tibx') {
      if (!archive.value.trim()) { toast('Bitte den Pfad zur .tibx-Datei angeben', true); return; }
      Object.assign(body, { archive: archive.value.trim(), share_user: user.value.trim(), share_password: pass.value, archive_password: arcPass.value });
    } else {
      body.files = files.value.split('\n').map((x) => x.trim()).filter(Boolean);
      if (!body.files.length) { toast('Bitte mindestens eine VHDX-Datei angeben', true); return; }
    }
    closeModal();
    act(() => api('POST', '/api/import', body), 'Import gestartet – Fortschritt unter Aufträge');
  } }, icon('download'), 'Importieren'), true);
}

function groupDialog(a) {
  const inp = h('input', { value: a.group || '', placeholder: 'z. B. Buchhaltung' });
  const type = h('select', {}, h('option', { value: '' }, 'Automatisch · ' + types[machineType({ ...a, machine_type: '' })]),
    Object.entries(types).map(([value, name]) => h('option', { value, selected: value === a.machine_type }, name)));
  modal('Typ und Gruppe', h('div', {}, field('Maschinentyp', type, 'Die Auswahl ändert nur die Anzeige.'), field('Gruppe', inp)),
    h('button', { class: 'btn primary', onclick: () => { closeModal(); act(() => api('PATCH', '/api/agents/' + a.id, { group: inp.value, machine_type: type.value }), 'Gespeichert'); } }, 'Speichern'));
}

function snapshotTable(snaps, agent) {
  return table([
    ['Zeitpunkt', (s) => h('a', { href: '#/snapshots/' + s.id }, dt(s.time))],
    ['Art', (s) => s.kind === 'image' ? badge('info', 'Image') : s.kind === 'vm' ? badge('info', 'VM') : badge('', 'Dateien')],
    ['Plan', (s) => s.imported ? badge('info', s.imported + '-Import') : s.plan_name || h('span', { class: 'muted' }, 'manuell')],
    ['Dateien', (s) => num(s.files), 'right'],
    ['Größe', (s) => bytes(s.bytes), 'right'],
    ['Neu', (s) => bytes(s.new_bytes), 'right'],
    ['Aktionen', (s) => h('span', { class: 'actions' },
      s.keep ? h('span', { class: 'badge ok', title: 'Wird von der Aufbewahrung nicht gelöscht' }, icon('pin')) : null,
      s.verified ? h('span', { class: 'badge ' + (s.verify_ok ? 'ok' : 'bad'), title: `Restore-Prüfung ${dt(s.verified)}: ${s.verify_msg || ''}` }, s.verify_ok ? 'geprüft' : 'Prüfung fehlgeschlagen') : null,
      h('a', { class: 'icon-btn', title: 'Durchsuchen', 'aria-label': 'Backup durchsuchen · ' + dt(s.time),
        href: '#/snapshots/' + s.id, onclick: e => e.stopPropagation() }, icon('search')),
      can('admin') && s.kind === 'image' ? h('button', { class: 'icon-btn', title: 'Wiederherstellen',
        'aria-label': 'Backup wiederherstellen · ' + dt(s.time), onclick: (e) => { e.stopPropagation(); restoreImageDialog(s, agent); } }, icon('restore')) : null), 'right'],
  ], snaps, { stack: true, onclick: (s) => location.hash = '#/snapshots/' + s.id, empty: 'Noch keine Backups' });
}

// ---------- Backup-Browser ----------
const browse = { snap: null, vol: '', path: '', sel: new Set(), q: '' };

export async function pageSnapshot(id, wantVol) {
  const d = await api('GET', '/api/snapshots/' + id);
  const s = d.snapshot;
  if (browse.snap !== id) { browse.snap = id; browse.vol = d.volumes[0]?.key || ''; browse.path = ''; browse.sel.clear(); browse.q = ''; }
  // opened from the page of a VM: show its volume
  wantVol = wantVol && decodeURIComponent(wantVol);
  if (wantVol && wantVol !== browse.vol && d.volumes.some((v) => v.key === wantVol)) { browse.vol = wantVol; browse.path = ''; browse.sel.clear(); browse.q = ''; history.replaceState(null, '', '#/snapshots/' + id); }
  const vol = d.volumes.find((v) => v.key === browse.vol) || {};
  const listBox = h('div', { class: 'files' }, h('div', { class: 'empty' }, h('span', { class: 'spinner' }), ' Lade …'));
  const selInfo = h('span', { class: 'muted small' });
  const restoreBtn = h('button', { class: 'btn primary', onclick: () => restoreFilesDialog(s, vol, [...browse.sel]) }, icon('restore'), 'Auswahl wiederherstellen');
  const allFiles = h('button', { class: 'btn', onclick: () => restoreFilesDialog(s, vol, []) }, 'Alle Dateien wiederherstellen');
  const updateSel = () => { allFiles.classList.toggle('hidden', !!browse.sel.size); selInfo.textContent = browse.sel.size ? `${browse.sel.size} ausgewählt` : ''; restoreBtn.classList.toggle('hidden', !browse.sel.size); };
  updateSel();

  const rowCols = (showPath) => [
    ['', (e) => h('input', { type: 'checkbox', 'aria-label': e.name + ' auswählen', checked: browse.sel.has(e.path), onclick: (ev) => ev.stopPropagation(), onchange: (ev) => { ev.target.checked ? browse.sel.add(e.path) : browse.sel.delete(e.path); updateSel(); } }), 'w-check'],
    ['Name', (e) => h('span', { class: 'cell-main' }, icon(e.type === 'd' ? 'folder' : e.type === 'l' ? 'link' : 'file', e.type === 'd' ? 'folder-ic' : 'file-ic'),
      h('span', {}, e.name, showPath ? h('div', { class: 'small muted' }, e.path) : null))],
    ['Größe', (e) => e.type === 'd' ? h('span', { class: 'muted small' }, num(e.items) + ' Einträge') : bytes(e.size), 'right'],
    ['Geändert', (e) => dt(e.mtime)],
    ['', (e) => e.type === 'l' ? '' : h('a', { class: 'btn small', href: `/api/snapshots/${id}/download?vol=${encodeURIComponent(browse.vol)}&path=${encodeURIComponent(e.path)}`, onclick: (ev) => ev.stopPropagation(), title: e.type === 'd' ? 'Als ZIP herunterladen' : 'Herunterladen' }, icon('download'), e.type === 'd' ? 'ZIP' : ''), 'right'],
  ];
  const open = (e) => { if (e.type === 'd') { browse.path = e.path; browse.q = ''; searchInput.value = ''; load(); } };

  let request = 0;
  const load = async (append) => {
    const revision = ++request;
    if (!can('operator')) { listBox.replaceChildren(h('div', { class: 'empty' }, 'Zum Durchsuchen ist die Rolle Operator nötig.')); return; }
    try {
      if (browse.q.length >= 2) {
        const r = await api('GET', `/api/snapshots/${id}/search?vol=${encodeURIComponent(browse.vol)}&q=${encodeURIComponent(browse.q)}`);
        if (revision !== request) return;
        listBox.replaceChildren(h('div', { class: 'small muted pad' }, r.total > r.entries.length ? `${num(r.total)} Treffer, die ersten ${r.entries.length} werden angezeigt` : `${num(r.total)} Treffer`),
          table(rowCols(true), r.entries, { onclick: (e) => { if (e.type === 'd') open(e); }, empty: 'Nichts gefunden' }));
        return;
      }
      const offset = append ? listBox._n || 0 : 0;
      const r = await api('GET', `/api/snapshots/${id}/ls?vol=${encodeURIComponent(browse.vol)}&path=${encodeURIComponent(browse.path)}&offset=${offset}&limit=500`);
      if (revision !== request) return;
      const parts = browse.path ? browse.path.split('/') : [];
      const crumbs = h('div', { class: 'crumbs' },
        h('button', { onclick: () => { browse.path = ''; load(); } }, icon('hdd'), browse.vol), parts.map((p, i) => [h('span', { class: 'sep' }, '›'), h('button', { onclick: () => { browse.path = parts.slice(0, i + 1).join('/'); load(); } }, p)]));
      if (!append) { listBox._rows = []; }
      listBox._rows.push(...r.entries);
      listBox._n = offset + r.entries.length;
      const more = listBox._n < r.total ? h('button', { class: 'btn block', onclick: () => load(true) }, `Weitere ${Math.min(500, r.total - listBox._n)} von ${num(r.total - listBox._n)} laden`) : null;
      listBox.replaceChildren(crumbs, table(rowCols(false), listBox._rows, { onclick: open, empty: 'Ordner ist leer' }), ...(more ? [more] : []));
    } catch (e) { if (revision === request) listBox.replaceChildren(h('div', { class: 'callout bad' }, icon('alert'), e.message)); }
  };
  let timer;
  const searchInput = h('input', { 'aria-label': 'Im Backup suchen', placeholder: 'Im Backup suchen', value: browse.q, oninput: (e) => { clearTimeout(timer); timer = setTimeout(() => { if (!searchInput.isConnected) return; browse.q = e.target.value.trim(); load(); }, 300); } });
  load();
  const isSystem = (s.layout?.disks || []).some((dk) => (dk.partitions || []).some((p) => p.volume === vol.key && p.role === 'system'));
  const time = Date.parse(s.time) / 1000;

  return h('div', {},
    pageHead(`Backup vom ${dt(time)}`, h('span', {}, h('a', { href: '#/agents/' + s.agent_id }, s.hostname), ` · ${{ image: 'Image-Backup', vm: 'VM-Backup' }[s.kind] || 'Datei-Backup'} · ${s.id}`),
      can('admin') && s.kind === 'image' ? h('button', { class: 'btn primary', onclick: () => restoreImageDialog({ id: s.id, kind: s.kind, time }, { id: s.agent_id, hostname: s.hostname }, d) }, icon('restore'), 'Wiederherstellen') : null,
      can('admin') && s.kind === 'vm' && vol.key ? h('button', { class: 'btn primary', disabled: !!s.damaged || !!s.verified && !s.verify_ok, onclick: () => restoreVMDialog({ id: s.id, time, hostname: s.hostname, size: vol.size }, vol.key) }, icon('restore'), 'Wiederherstellen') : null,
      actionMenu(
      can('operator') ? h('button', { title: 'Liest das Backup vollständig wie bei einer Wiederherstellung und prüft jeden Datenblock', onclick: () => act(() => api('POST', `/api/snapshots/${s.id}/verify`), 'Prüfung gestartet – Fortschritt unter Aufträge') }, icon('shield'), 'Backup prüfen') : null,
      can('operator') ? h('button', { onclick: () => act(() => api('POST', `/api/snapshots/${s.id}/keep`, { keep: true }), 'Wird dauerhaft behalten') }, icon('pin'), 'Dauerhaft behalten') : null,
      can('admin') ? h('button', { class: 'danger-t', onclick: () => confirmBox('Backup löschen', 'Das Backup wird gelöscht. Der Speicher wird bei der nächsten Bereinigung frei.', 'Löschen', async () => { await api('DELETE', '/api/snapshots/' + s.id); location.hash = '#/agents/' + s.agent_id; }, true) }, icon('trash'), 'Backup löschen') : null)),
    (s.warnings || []).length ? h('div', { class: 'callout warn' }, icon('alert'), h('div', {}, s.warnings.map((w) => h('div', {}, w)))) : null,
    d.verified ? h('div', { class: 'callout ' + (d.verify_ok ? 'ok' : 'bad') }, icon(d.verify_ok ? 'check' : 'alert'), `Restore-Prüfung vom ${dt(d.verified)}: ${d.verify_msg}`) : null,
    card(null,
      h('div', { class: 'tabs' }, d.volumes.map((v) => h('button', { class: v.key === browse.vol ? 'active' : '', onclick: () => { browse.vol = v.key; browse.path = ''; browse.sel.clear(); browse.q = ''; window.dispatchEvent(new Event('bastion-refresh')); } },
        icon('hdd'), `${v.key}`, h('span', { class: 'muted small' }, ' ' + bytes(v.bytes))))),
      h('div', { class: 'vol-info small muted' }, [`${num(vol.files)} Dateien`, bytes(vol.bytes), vol.fs, vol.snapshot && 'Snapshot ' + vol.snapshot, vol.errors ? `${vol.errors} Dateien nicht lesbar` : ''].filter(Boolean).join(' · ')),
      h('div', { class: 'toolbar' }, h('div', { class: 'search grow' }, icon('search'), searchInput),
        can('operator') ? h('div', { class: 'actions' }, selInfo, restoreBtn, !isSystem && vol.key ? allFiles : null) : null),
      listBox));
}

// Keep the original form intact so going back never resets the chosen target.
function restoreSteps(title, form, review, submit, wide = false) {
  const edit = () => modal(title, form, h('button', { class: 'btn primary', onclick: () => {
    const data = formData(form);
    const summary = review(data);
    if (!summary) return;
    const { rows, label, warning } = summary;
    const content = h('div', { class: 'review' },
      h('dl', { class: 'kv' }, rows.filter(Boolean).map(([name, value]) => [h('dt', {}, name), h('dd', {}, value)])),
      warning ? h('div', { class: 'callout bad' }, icon('alert'), warning) : null);
    modal('Wiederherstellung prüfen', content, [
      h('button', { class: 'btn', onclick: edit }, 'Zurück'),
      h('button', { class: 'btn ' + (warning ? 'danger' : 'primary'), onclick: async (e) => {
        e.currentTarget.disabled = true;
        closeModal();
        try { await submit(data); } catch (err) { toast(err.message, true); }
      } }, icon('restore'), label),
    ], wide);
  } }, 'Weiter zur Prüfung'), wide);
  edit();
}

async function restoreFilesDialog(s, vol, paths) {
  let agents;
  try { agents = await api('GET', '/api/agents'); }
  catch (err) { toast(err.message, true); return; }
  const vmFiles = vol.fs === 'hyperv' || s.kind === 'vm';
  const target = h('input', { name: 'target', placeholder: s.os === 'windows' ? 'C:\\Wiederhergestellt' : '/root/wiederhergestellt' });
  const tWrap = field('Zielordner', target);
  tWrap.classList.add('hidden');
  const form = h('form', { onsubmit: (e) => e.preventDefault() },
    h('div', { class: 'callout' }, icon('restore'), paths.length ? `${paths.length} Einträge aus ${vol.key}` : `Komplettes Volume ${vol.key}`),
    field('Zielmaschine', h('select', { name: 'agent_id' }, agents.filter((a) => (vmFiles || a.os === s.os) && !a.removed).map((a) => h('option', { value: a.id, selected: a.id === s.agent_id }, a.hostname + (a.online ? '' : ' (offline)'))))),
    field('Ziel', h('select', { name: 'mode' }, h('option', { value: 'orig' }, 'Ursprünglicher Ort (' + vol.root + ')'), h('option', { value: 'alt' }, 'Anderer Ordner'))),
    tWrap,
    field('Vorhandene Dateien', h('select', { name: 'overwrite' },
      h('option', { value: 'always' }, 'überschreiben (geöffnete Dateien beim Neustart ersetzen)'),
      h('option', { value: 'rename' }, 'behalten, Wiederherstellung umbenennen'),
      h('option', { value: 'never' }, 'nicht überschreiben'))),
    !paths.length && !vmFiles ? h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'format' }), 'Volume vorher formatieren (exakter Stand des Backups)') : null);
  const machine = form.elements.agent_id;
  const mode = form.elements.mode;
  const syncTarget = () => {
    const other = vmFiles || machine.value !== s.agent_id;
    mode.options[0].disabled = other;
    if (other) mode.value = 'alt';
    tWrap.classList.toggle('hidden', mode.value !== 'alt');
    if (form.elements.format) {
      form.elements.format.disabled = mode.value === 'alt';
      if (form.elements.format.disabled) form.elements.format.checked = false;
    }
  };
  machine.addEventListener('change', syncTarget);
  mode.addEventListener('change', syncTarget);
  syncTarget();
  restoreSteps('Dateien wiederherstellen', form, (f) => {
    if (!f.agent_id) return toast('Kein passender Zielrechner verfügbar.', true);
    if (f.mode === 'alt' && !f.target.trim()) return toast('Bitte einen Zielordner angeben.', true);
    return {
      rows: [
        ['Backup', s.hostname + ' · ' + dt(Date.parse(s.time) / 1000)],
        ['Quelle', vol.key],
        ['Auswahl', paths.length ? h('ul', {}, paths.map((path) => h('li', {}, path))) : 'Gesamtes Volume'],
        ['Zielrechner', machine.selectedOptions[0].textContent],
        ['Zielordner', f.mode === 'alt' ? f.target : vol.root],
        ['Vorhandene Dateien', form.elements.overwrite.selectedOptions[0].textContent],
      ],
      label: 'Wiederherstellen',
      warning: f.format ? 'Das Zielvolume wird formatiert. Alle darauf gespeicherten Daten gehen verloren.'
        : f.overwrite === 'always' ? 'Gleichnamige Dateien am Ziel werden überschrieben.' : '',
    };
  }, async (f) => {
    const r = await api('POST', `/api/snapshots/${s.id}/restore`, { agent_id: f.agent_id, volume: vol.key, paths, overwrite: f.overwrite, target: f.mode === 'alt' ? f.target : '', format: !!f.format });
    location.hash = '#/jobs/' + r.job_id;
  });
}

// Keep a single form value for review and submission. A row is a real radio
// control, so keyboard navigation and a change of destination work together.
function destinationTable(caption, headings, items, model) {
  const radios = [];
  const body = h('tbody');
  for (const { value, cells, label, disabled } of items) {
    const radio = h('input', { type: 'radio', 'data-picker': true, 'aria-label': label, checked: value === model.value,
      disabled, onchange: () => {
        for (const other of radios) other.checked = radio === other;
        model.value = value;
        model.dispatchEvent(new Event('change'));
      } });
    radio.name = 'picker-' + model.name;
    radios.push(radio);
    body.append(h('tr', { onclick: e => { if (e.target !== radio) radio.click(); } },
      h('td', {}, radio), cells.map(text => h('td', {}, text))));
  }
  model.hidden = true;
  return h('div', { class: 'destination-table' }, model,
    h('table', {}, h('caption', {}, caption), h('thead', {}, h('tr', {}, h('th', { 'aria-label': 'Auswahl' }),
      headings.map(text => h('th', { scope: 'col' }, text)))), body),
    !items.length && h('p', { class: 'callout warn' }, 'Keine geeigneten Ziele gemeldet.'));
}

// The target determines which choices are available for this backup.
export async function restoreVMDialog(snap, vmName, image = null, initialMode = 'test') {
  let targets;
  try { targets = await api('GET', '/api/vm-targets'); }
  catch (err) { toast(err.message, true); return; }
  if (image) {
    targets = targets.filter((x) => x.online && x.target.image_vm);
    if (!targets.length) return toast('Kein aktiver Hyper-V- oder Proxmox-Host mit Bastion-Agent (Proxmox braucht einen ISO-Speicher).', true);
  }
  targets = targets.filter(t => ['hyperv', 'proxmox'].includes(t.target.kind) || (!image && t.target.kind === 'vmware' && t.target.target_id));
  let media = !targets.some(t => t.online);
  const opts = h('div', {});
  const common = h('div', {});
  const agentSel = h('select', { name: 'agent_id' },
    targets.map((t) => h('option', { value: t.agent_id }, `${t.hostname} (${t.target.cluster || sources[t.target.kind]})${t.online ? '' : ' – offline'}`)));
  agentSel.value = (targets.find(t => t.online && t.hostname === snap.hostname)
    || targets.find(t => t.online && t.target.kind !== 'vmware')
    || targets.find(t => t.online))?.agent_id || '';
  const destination = destinationTable('Zielhost', ['Host', 'Plattform', 'Verfügbarkeit'], targets.map(t => ({
    value: t.agent_id, label: t.hostname, disabled: !t.online, cells: [t.hostname, sources[t.target.kind], t.online ? 'Online' : 'Offline'],
  })), agentSel);
  const choice = (isMedia, ic, label, hint) => h('button', {
    type: 'button', class: 'choice', disabled: !isMedia && !targets.some(t => t.online),
    onclick: () => { if (media !== isMedia) { media = isMedia; render(); } },
  }, icon(ic), h('b', {}, label), h('span', { class: 'small muted' }, hint));
  const choices = h('div', { class: 'choices', role: 'group', 'aria-label': 'Wiederherstellungsart' },
    choice(false, 'vm', 'Virtuelle Maschine', targets.length ? 'Auf einem verbundenen Host' : 'Kein Zielhost eingerichtet'),
    choice(true, 'life', 'Über Rettungsmedium', 'USB, ISO oder Netzwerk (PXE)'));
  const none = () => h('option', { value: '' }, 'nicht verbunden');
  const managed = image && !image.snapshot.imported;
  const modeNames = { test: 'Test', replace: 'Original ersetzen', new: 'Als neue VM' };
  const hints = {
    test: 'Ohne Netzwerk',
    replace: managed ? 'Agent-ID behalten' : 'Original abschalten',
    new: managed ? 'Neue Agent-ID' : 'Als getrennte Kopie',
  };
  const intent = h('input', { type: 'hidden', name: 'restore_mode', value: initialMode });
  const modeHint = h('div', { class: 'restore-mode-hint small muted' });
  const modes = h('div', { class: 'choices restore-modes', role: 'group', 'aria-label': 'Verwendungszweck' },
    Object.entries(modeNames).map(([key, name]) => h('button', {
      type: 'button', class: 'choice', 'data-mode': key,
      disabled: key === 'replace' && !!image?.snapshot.imported,
      title: key === 'replace' && image?.snapshot.imported ? 'Import ohne übertragbare Agent-ID' : null,
      onclick: () => { intent.value = key; syncMode(); },
    }, icon({ test: 'shield', replace: 'restore', new: 'plus' }[key]), h('b', {}, name), h('span', { class: 'small muted' }, hints[key]))));
  const modeBox = h('div', {}, intent, modes, modeHint);
  function syncMode() {
    modeBox.hidden = media;
    if (media) return;
    const esxi = targets.find(t => t.agent_id === agentSel.value)?.target.kind === 'vmware';
    if (esxi && intent.value === 'replace') intent.value = 'new';
    const mode = intent.value;
    for (const button of modes.children) {
      if (button.dataset.mode === 'replace') {
        button.disabled = esxi || !!image?.snapshot.imported;
        button.title = esxi ? 'ESXi erlaubt nur isolierte Kopien' : image?.snapshot.imported ? 'Import ohne übertragbare Agent-ID' : '';
      }
      const active = button.dataset.mode === mode;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    }
    const isolated = mode === 'test' || (mode === 'new' && !managed);
    const network = form.elements.network;
    vmOnly.classList.toggle('hidden', esxi);
    const start = form.elements.start;
    start.disabled = esxi;
    if (esxi) start.checked = false;
    if (isolated) network.value = '';
    network.disabled = isolated;
    const mac = form.elements.keep_mac;
    if (mac) {
      mac.disabled = mode !== 'replace';
      if (mac.disabled) mac.checked = false;
      mac.closest('label').classList.toggle('hidden', mac.disabled);
    }
    modeHint.textContent = esxi ? 'ESXi legt eine ausgeschaltete Kopie ohne Netzwerkkarten an. Das Original bleibt erhalten.'
      : mode === 'test' ? 'Die Test-VM bleibt nach dem Anlegen vom Netzwerk getrennt.'
      : mode === 'replace' ? (managed ? 'Original ausschalten. Letzter Agent-Kontakt vor mindestens 10 Minuten.' : 'Original vor dem Start abschalten. Die Gastkonfiguration bleibt erhalten.')
      : managed ? 'Vor dem Verbinden Computername und IP im Gast prüfen.' : 'Vor dem Verbinden Namen und IP anpassen und den Gast-Agent neu anmelden.';
  }
  const render = () => {
    [...choices.children].forEach((button, index) => {
      button.classList.toggle('active', index === Number(media));
      button.setAttribute('aria-pressed', String(index === Number(media)));
    });
    destination.classList.toggle('hidden', media);
    vmOnly.classList.toggle('hidden', media);
    common.classList.toggle('hidden', media);
    if (media) {
      syncMode();
      opts.replaceChildren(h('div', { class: 'steps' },
        h('div', {}, h('b', {}, '1'), 'Zielrechner oder leere VM vom Bastion-Rettungsmedium starten (USB, ISO oder PXE).'),
        h('div', {}, h('b', {}, '2'), 'Den erzeugten Code unter „Wiederherstellungs-Code“ eingeben.'),
        h('div', {}, h('b', {}, '3'), 'Zieldatenträger wählen: Die Platten der VM werden 1:1 darauf geschrieben, er muss mindestens so groß sein wie die Platte im Backup.')),
        h('div', { class: 'callout warn' }, icon('alert'), 'Die Maschine muss mit der Firmware der VM starten: Generation 2 mit UEFI, Generation 1 mit BIOS. Windows bringt Treiber für SATA/AHCI mit; für RAID-Controller oder spezielle NVMe-Controller ggf. nicht.'));
      return;
    }
    const t = targets.find((x) => x.agent_id === agentSel.value).target;
    const capacity = free => !snap.size || free == null ? '–' : free < snap.size ? 'Zu klein' : bytes(free - snap.size);
    const hardware = () => h('div', { class: 'grid two' },
      field('Virtuelle CPUs', h('input', { name: 'cpus', type: 'number', min: 1, max: 64, value: 4 })),
      field('Arbeitsspeicher (MiB)', h('input', { name: 'memory_mib', type: 'number', min: 2048, max: 1048576, value: 8192 })));
    const imageWarn = () => h('div', { class: 'callout warn' }, 'Bei BitLocker den Wiederherstellungsschlüssel bereithalten.');
    if (t.kind === 'proxmox' || t.kind === 'vmware') {
      const esxi = t.kind === 'vmware';
      const bridges = () => (t.bridges || []).map((b) => h('option', { value: b }, b));
      const stores = t.storages || [];
      const storage = h('select', { name: 'storage' }, stores.map(st => h('option', { value: st.name }, st.name)));
      storage.value = stores.find(st => !snap.size || st.free == null || st.free >= snap.size)?.name || '';
      opts.replaceChildren(h('div', {},
        esxi && h('input', { type: 'hidden', name: 'target_id', value: t.target_id }),
        destinationTable(esxi ? 'ESXi-Datastore' : 'Speicher für die Platten', ['Speicher', 'Typ', 'Frei', 'Nach Kopie¹'], stores.map(st => ({
          value: st.name, label: st.name, disabled: !!snap.size && st.free != null && st.free < snap.size,
          cells: [st.name, st.type, st.free == null ? 'Unbekannt' : bytes(st.free), capacity(st.free)],
        })), storage),
        h('p', { class: 'muted small' }, snap.size ? '¹ Schätzung mit ' + bytes(snap.size) + ' aus der Sicherung. Der Zielhost prüft die tatsächliche Belegung.' : '¹ Für diese Sicherung ist keine Schätzung verfügbar.'),
        image && hardware(),
        image && field('Temporäres Wiederherstellungsnetz', h('select', { name: 'recovery_switch' },
          h('option', { value: '' }, 'Bridge wählen …'), bridges()), 'Nur für das Rettungssystem · DHCP und Bastion-Zugriff erforderlich.'),
        esxi ? h('input', { type: 'hidden', name: 'network', value: '' })
          : field(image ? 'Netzwerk nach Wiederherstellung' : 'Netzwerk', h('select', { name: 'network' }, none(), bridges())),
        h('div', { class: 'grid two' },
          esxi ? h('div', { class: 'field' }, h('span', {}, 'Arbeitsbereich auf dem Proxy'),
            h('b', {}, bytes(t.staging_free) + ' frei'), h('small', {}, 'Der Proxy prüft den Platz für die VMDKs und die größte Rohplatte vor dem Import.'))
            : field('VM-ID', h('input', { name: 'vmid', type: 'number', min: 100, max: 999999999, placeholder: 'nächste freie' })),
          !image && field('Gastsystem', h('select', { name: 'os_type' }, h('option', { value: '' }, 'automatisch'), h('option', { value: 'windows' }, 'Windows'), h('option', { value: 'linux' }, 'Linux')),
            esxi ? 'Vor dem Start LSI-Logic-SCSI-Treiber prüfen. TPM und Secure Boot werden nicht übernommen. BitLocker-Schlüssel bereithalten.' : 'Bei abweichender Hardware die Treiber für Datenträger und Netzwerk vor dem ersten Start prüfen.')),
        image && h('p', { class: 'small muted' }, 'Windows bekommt SATA-Platten und eine e1000-Netzwerkkarte, Linux VirtIO.'),
        image && imageWarn()));
    } else {
      const switches = () => (t.switches || []).map((sw) => h('option', { value: sw }, sw));
      const storage = h('div', {});
      const csv = h('select', { name: 'csv' },
        h('option', { value: '' }, 'Nur auf diesem Host'),
        (t.csvs || []).map((v) => h('option', { value: v.id }, v.path + ' · ' + bytes(v.free) + ' frei')));
      const updateStorage = () => storage.replaceChildren(csv.value
        ? h('input', { type: 'hidden', name: 'cluster', value: t.cluster })
        : field('Ordner', h('input', { name: 'path', placeholder: t.path || 'Standard des Hosts' }), 'Darin entsteht ein Unterordner mit dem Namen der VM.'));
      csv.onchange = updateStorage;
      updateStorage();
      opts.replaceChildren(h('div', { class: 'form-grid' },
        t.cluster_error && h('div', { class: 'callout warn' }, t.cluster_error),
        t.csvs?.length ? destinationTable('Cluster-Speicher (CSV)', ['Ort', 'Frei', 'Nach Kopie (ca.)'], [
          { value: '', label: 'Nur auf diesem Host', cells: ['Nur auf diesem Host', '–', '–'] },
          ...t.csvs.map(v => ({ value: v.id, label: v.path, disabled: !!snap.size && v.free != null && v.free < snap.size,
            cells: [v.path, v.free == null ? 'Unbekannt' : bytes(v.free), capacity(v.free)] })),
        ], csv) : null,
        t.csvs?.length && h('small', { class: 'muted' }, 'Auf einem CSV wird die VM als hochverfügbare Clusterrolle registriert.'),
        storage,
        image && hardware(),
        image && field('Temporäres Wiederherstellungsnetz', h('select', { name: 'recovery_switch' },
          h('option', { value: '' }, 'Switch wählen …'), switches()), 'Nur für das Rettungssystem · DHCP und Bastion-Zugriff erforderlich.'),
        field('Netzwerk nach Wiederherstellung', h('select', { name: 'network' }, none(), switches())),
        image && imageWarn()));
    }
    syncMode();
  };
  common.append(
    field('Name der neuen VM', h('input', { name: 'name', value: vmName + '-restore' })));
  const form = h('form', { onsubmit: (e) => e.preventDefault() },
    h('div', { class: 'restore-source' }, icon('server'), h('b', {}, vmName), h('span', {}, snap.hostname + ' · ' + dt(snap.time))),
    image ? h('div', { class: 'steps' },
      h('div', {}, image.snapshot.layout.firmware === 'uefi' ? 'Generation 2 · UEFI' : 'Generation 1 · BIOS'),
      image.image_disks.map((d) => h('div', {}, 'Datenträger ' + d.number + ' → ' + bytes(d.size) + ' VHDX' + (d.system ? ' (System)' : '')))) : choices,
    modeBox, destination, common,
    opts,
    h('div', { class: 'vm-only' },
      !image && h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'keep_mac' }), 'MAC-Adressen übernehmen (nur, wenn das Original nicht mehr läuft)'),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'start' }), 'Nach dem Anlegen starten')));
  const vmOnly = form.querySelector('.vm-only');
  agentSel.onchange = render;
  render();
  restoreSteps('Wiederherstellen', form, (f) => {
    if (!media && !targets.some(t => t.online && t.agent_id === f.agent_id)) return toast('Erreichbaren Zielhost auswählen', true);
    if (!media && form.elements.storage && !f.storage) return toast('Speicher mit ausreichend Platz auswählen', true);
    if (image && !f.recovery_switch) return toast('Temporäres Wiederherstellungsnetz auswählen', true);
    if (!media && !form.reportValidity()) return;
    if (!media && !f.name.trim()) return toast('Bitte einen Namen angeben', true);
    if (!media && f.target_id && (!/^[a-z0-9](?:[a-z0-9_. -]{0,78}[a-z0-9_-])?$/i.test(f.name.trim()) || f.name.includes('..'))) {
      return toast('ESXi-Name ungültig. Mit Buchstabe oder Ziffer beginnen, maximal 80 Zeichen aus A–Z, a–z, 0–9, Punkt, Leerzeichen, _ und -.', true);
    }
    return {
      rows: [
        !media && ['Modus', modeNames[f.restore_mode]],
        ['Backup', snap.hostname + ' · ' + dt(snap.time)], ['VM', vmName],
        ['Ziel', media ? 'Rettungsmedium (USB, ISO oder PXE)' : agentSel.selectedOptions[0].textContent],
        f.csv && ['Clusterrolle', f.cluster],
        f.csv && ['CSV', form.elements.csv.selectedOptions[0].textContent],
        image && ['Hardware', f.cpus + ' CPUs · ' + f.memory_mib + ' MiB'],
        image && ['Wiederherstellungsnetz', f.recovery_switch],
        !media && ['Neue VM', f.name], f.storage && ['Speicher', f.storage],
        f.path && ['Ordner', f.path], f.vmid && ['VM-ID', f.vmid],
        !media && ['Netzwerk', f.target_id ? 'Keine Netzwerkkarten' : f.network || 'Nicht verbunden'],
        !media && f.target_id && ['Controller', 'LSI Logic SCSI'],
        !media && f.target_id && ['TPM und Secure Boot', 'Werden nicht übernommen'],
        !media && f.target_id && ['Gastsystem', { windows: 'Windows', linux: 'Linux' }[f.os_type] || 'Automatisch'],
        !media && !f.target_id && ['MAC-Adressen', f.keep_mac ? 'Übernehmen' : 'Neu vergeben'],
        !media && ['Nach dem Anlegen starten', f.start ? 'Ja' : 'Nein'],
      ],
      label: media ? 'Code erzeugen' : 'VM anlegen',
      warning: media ? 'Die Zielplatte wird später am Rettungsmedium ausgewählt und überschrieben.'
        : f.restore_mode === 'replace' ? (managed
          ? 'Das Original muss ausgeschaltet bleiben. Beim ersten Kontakt der Ersatz-VM verliert der bisherige Agent seinen Zugang. Backups und Pläne bleiben erhalten.'
          : 'Das Original muss abgeschaltet bleiben. Der Gast behält seine Konfiguration.')
        : f.restore_mode === 'new' && !managed ? 'Vor dem Verbinden den Gast-Agent neu anmelden und Namen sowie IP prüfen.'
        : image && f.network ? 'Vor dem Verbinden Namens- und IP-Konflikte mit dem Original ausschließen.'
        : f.keep_mac ? 'Das Original darf mit denselben MAC-Adressen nicht mehr laufen.' : '',
    };
  }, async (f) => {
    if (media) {
      const r = await api('POST', `/api/snapshots/${snap.id}/restore-image`, { mode: 'media', volume: vmName });
      modal('Code für das Rettungsmedium', h('div', {},
        h('p', {}, `Zielrechner vom Bastion-Rettungsmedium (USB/ISO) oder per Netzwerk (PXE) starten und im Menü „Wiederherstellungs-Code“ diesen Code eingeben. Danach den Datenträger für ${vmName} wählen.`),
        h('div', { class: 'code-big' }, r.code),
        h('p', { class: 'small muted' }, 'Der Code ist 48 Stunden gültig. Alternativ im Rettungssystem anmelden und das Backup direkt auswählen.')),
        h('button', { class: 'btn primary', onclick: () => { closeModal(); location.hash = '#/jobs/' + r.job_id; } }, 'Zum Auftrag'));
      return;
    }
    const current = (await api('GET', '/api/vm-targets')).find(t => t.online && t.agent_id === f.agent_id);
    const previous = targets.find(t => t.agent_id === f.agent_id);
    if (!current || current.target.kind !== previous?.target.kind || current.target.target_id !== previous?.target.target_id) throw Error('Zielhost nicht mehr verfügbar. Erneut prüfen.');
    const medium = f.csv ? current.target.csvs?.find(c => c.id === f.csv) : current.target.storages?.find(st => st.name === f.storage);
    if ((f.csv || f.storage) && (!medium || (snap.size && medium.free != null && medium.free < snap.size))) {
      throw Error('Speicher nicht mehr verfügbar oder zu klein. Erneut prüfen.');
    }
    const r = await api('POST', `/api/snapshots/${snap.id}/restore-vm`, { ...f, volume: image ? '' : vmName, vmid: f.vmid || 0 });
    location.hash = '#/jobs/' + r.job_id;
  }, true);
}

export async function restoreImageDialog(snap, agent, detail) {
  detail = detail || await api('GET', '/api/snapshots/' + snap.id);
  let mode = 'live';
  const opt = (m, ic, title, text) => h('button', { type: 'button', class: 'choice' + (m === mode ? ' active' : ''), onclick: (e) => {
    mode = m; e.currentTarget.parentNode.querySelectorAll('.choice').forEach((c) => c.classList.remove('active')); e.currentTarget.classList.add('active'); liveOpts.classList.toggle('hidden', m !== 'live');
  } }, icon(ic), h('b', {}, title), h('span', { class: 'small muted' }, text));
  const liveOpts = h('div', {},
    field('Vorwarnzeit für den Benutzer (Sekunden)', h('input', { type: 'number', name: 'delay_sec', value: 120, min: 0 })),
    field('Meldung an den Benutzer', h('input', { name: 'message', value: 'Ihr Computer wird in Kürze für eine Systemwiederherstellung neu gestartet. Bitte speichern Sie Ihre Arbeit.' })));
  const form = h('form', { onsubmit: (e) => e.preventDefault() },
    h('div', { class: 'steps' },
      h('div', {}, h('b', {}, '1'), `Backup vom ${dt(snap.time)} von ${agent.hostname}`),
      detail.system_disk ? h('div', {}, h('b', {}, '2'), `Zielplatte mindestens ${bytes(detail.required_disk)} (Original ${bytes(detail.system_disk.size)}) – kleinere Platten sind möglich`) : null,
      h('div', {}, h('b', {}, '3'), 'Partitionen werden passend angelegt, das System wird startfähig gemacht')),
    h('div', { class: 'choices' },
      h('button', { type: 'button', class: 'choice', style: 'grid-column: 1 / -1', disabled: !detail.image_disks?.length,
        onclick: () => restoreVMDialog({ ...snap, hostname: agent.hostname }, agent.hostname, detail) },
        icon('vm'), h('b', {}, 'Als neue VM'), h('span', { class: 'small muted' }, detail.image_error || 'Hyper-V, Hyper-V-Cluster (S2D/CSV) oder Proxmox VE')),
      opt('live', 'play', 'Im laufenden Betrieb', 'Maschine startet von selbst in die Wiederherstellung – kein USB-Stick nötig'),
      opt('media', 'life', 'USB / ISO / PXE', 'Maschine startet nicht mehr oder hat eine neue Festplatte')),
    liveOpts,
    h('div', { class: 'callout bad' }, icon('alert'), 'Alle Daten auf dem Systemdatenträger werden durch den Stand des Backups ersetzt.'));
  restoreSteps('Image wiederherstellen', form, (f) => ({
    rows: [
      ['Backup', agent.hostname + ' · ' + dt(snap.time)],
      ['Ziel', mode === 'media' ? 'Auswahl am Rettungsmedium' : agent.hostname],
      detail.system_disk && ['Mindestgröße', bytes(detail.required_disk)],
      mode === 'live' && ['Vorwarnzeit', f.delay_sec + ' Sekunden'],
      mode === 'live' && ['Meldung', f.message],
    ],
    label: mode === 'media' ? 'Code erzeugen' : 'Wiederherstellung starten',
    warning: 'Bei der Wiederherstellung werden alle Daten auf dem Systemdatenträger ersetzt.',
  }), async (f) => {
    const r = await api('POST', `/api/snapshots/${snap.id}/restore-image`, { agent_id: agent.id, mode, delay_sec: f.delay_sec, message: f.message });
    if (mode === 'media') {
      modal('Code für das Rettungsmedium', h('div', {},
        h('p', {}, 'Maschine vom Bastion-Rettungsmedium (USB/ISO) oder per Netzwerk (PXE) starten und im Menü „Wiederherstellungs-Code“ diesen Code eingeben:'),
        h('div', { class: 'code-big' }, r.code),
        h('p', { class: 'small muted' }, 'Der Code ist 48 Stunden gültig. Alternativ im Rettungssystem anmelden und das Backup direkt auswählen.')),
        h('button', { class: 'btn primary', onclick: () => { closeModal(); location.hash = '#/jobs/' + r.job_id; } }, 'Zum Auftrag'));
    } else location.hash = '#/jobs/' + r.job_id;
  }, true);
}

// Clone detection (server: clones.go): this agent was split off a machine
// whose identity it carried, other machines were split off it, or a second
// machine with an older agent polls with its identity.
// Shown in the header next to the actions; the details open as a popover.
function cloneNotice(c) {
  if (!c) return null;
  const link = a => h('a', { href: '#/agents/' + a.id }, a.hostname || a.id);
  const items = [];
  if (c.clone_of) items.push(h('div', {}, 'Original · ', link(c.clone_of)));
  for (const copy of c.clones || []) items.push(h('div', {}, dt(copy.enrolled), ' · ', link(copy),
    copy.hardware ? ' · ' + copy.hardware : ''));
  if (c.unsplit) items.push(h('div', {}, dt(c.unsplit.seen), ' · ', c.unsplit.info?.ips?.join(', ') || 'IP unbekannt',
    ' · Aufträge für die Kopie gesperrt'));
  if (!items.length) return null;
  const notice = h('details', { class: 'clone-notice' },
    h('summary', {}, icon('alert'), 'Klon erkannt', icon('down')), h('div', { class: 'small' }, items));
  const outside = (e) => { if (!notice.contains(e.target)) notice.open = false; };
  const escape = (e) => { if (e.key === 'Escape') { notice.open = false; notice.querySelector('summary').focus(); } };
  notice.addEventListener('toggle', () => {
    // Opens to the left beside the actions; to the right when the header wraps it to the left edge.
    const pop = notice.lastElementChild;
    pop.classList.remove('to-right');
    if (notice.open && pop.getBoundingClientRect().left < 8) pop.classList.add('to-right');
    const on = notice.open ? 'addEventListener' : 'removeEventListener';
    document[on]('pointerdown', outside);
    document[on]('keydown', escape);
  });
  return notice;
}
