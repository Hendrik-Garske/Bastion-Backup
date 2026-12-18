// The same inventory drives all three workspaces. A preview is an individual VM,
// whereas the selection is an explicit set of targets for a one-time backup.
import { state as app, h, api, icon, bytes, num, dt, can, modal, modalOpen, closeModal, toast, pager, onPage, table, card, pageHead } from './lib.js';
import { inventoryRows, selectMachines, pageRange } from './fleet.js';
import { vmPlans, vmBackupNow, restoreVMDialog, vmwareDialog } from './pages-machines.js';
import { vmSource, sources, platformGroups, vmKey, utcDay, utcLabel, eventState, daySeries, protection, backupGroups, csvCell } from './vm-model.js';

const labels = { current: 'Aktuell', stale: 'Veraltet', missing: 'Ohne Backup', broken: 'Prüffehler',
  failed: 'Fehlgeschlagen', unknown: 'Unbekannt', success: 'Gesichert' };
const symbols = { current: 'check', success: 'check', failed: 'x', broken: 'alert', stale: 'calendar', missing: 'alert' };
const describe = x => !x ? 'Kein Nachweis' : labels[eventState(x)] + (x.failures && !x.failed_job ? ' · auch Fehler an diesem Tag' : '');
const guestURL = a => `#/agents/${a.host.id}/vms/${encodeURIComponent(a.id)}`;
const pointURL = (p, a) => `#/snapshots/${p.snapshot_id}?vol=${encodeURIComponent(p.volume || a.name)}`;
const canSave = a => can('operator') && a.name && !a.gone && !a.host.removed && !a.host.imported;
const action = (label, ic, fn, primary = false) => h('button', { type: 'button', class: primary ? 'btn primary' : 'btn', onclick: fn },
  ic && icon(ic), label);
const link = (href, text) => h('a', { href }, text);
const meta = pairs => h('dl', { class: 'vm-meta' }, pairs.filter(Boolean).map(([k, v]) => [h('dt', {}, k), h('dd', {}, v ?? '–')]));
const status = key => h('span', { class: 'vm-status ' + key }, symbols[key] ? icon(symbols[key]) : '–', labels[key]);
const filter = (name, values, active, onChange) => h('select', { 'aria-label': name, onchange: e => onChange(e.target.value) },
  Object.entries(values).map(([value, label]) => h('option', { value, selected: value === active }, label)));

export async function pagePlatforms() {
  const [agents, targets] = await Promise.all([api('GET', '/api/agents'), api('GET', '/api/vm-targets')]);
  app.updateSources?.(agents);
  const hosts = agents.filter(a => !a.removed && !a.imported && (vmSource(a) || a.vms?.some(v => !v.gone)));
  const hostLink = a => link('#/agents/' + (a.agent_id || a.id), a.hostname);
  const online = a => h('span', { class: 'vm-status ' + (a.online ? 'current' : 'stale') }, a.online ? 'Online' : 'Offline');
  const providers = a => [...new Set([vmSource(a), ...(a.vms || []).filter(v => !v.gone).map(v => vmSource(a, v))])]
    .filter(Boolean).map(key => sources[key]).join(', ') || 'Unbekannt';
  return h('div', {}, pageHead('Plattformen', 'Verbundene Hosts und gemeldete Wiederherstellungsziele',
    can('admin') && action('VMware ESXi anbinden', 'plus', () => vmwareDialog(agents)),
    can('admin') && h('a', { class: 'btn primary', href: '#/rollout' }, icon('plus'), 'Host hinzufügen')),
    card('Quellhosts', table([
      ['Host', hostLink], ['Plattform', providers], ['Verbindung', online],
      ['Erkannte VMs', a => num((a.vms || []).filter(v => !v.gone).length)],
      ['Letzter Kontakt', a => a.last_seen ? dt(a.last_seen) : '–'],
    ], hosts, { stack: true, empty: 'Noch kein Host verbunden.' }),
    can('admin') && h('p', { class: 'muted' }, 'Für Hyper-V und Proxmox VE den Agent auf dem Host installieren. Für ESXi einen vorhandenen Windows- oder Linux-Agent als Proxy verwenden.')),
    card('Ziele für neue VMs', table([
      ['Zielhost', hostLink], ['Plattform', t => sources[t.target.kind] || t.target.kind],
      ['Verbindung', online], ['Cluster', t => t.target.cluster || '–'],
      ['Speicher · frei', ({ target }) => {
        const stores = [...(target.storages || []), ...(target.csvs || [])];
        return stores.length ? h('div', {}, stores.map(s => h('div', {}, s.path || s.name, ' · ', s.free == null ? 'unbekannt' : bytes(s.free)))) : 'Keine Angabe';
      }],
    ], targets, { stack: true, empty: 'Noch kein Zielhost gemeldet.' }),
    h('p', { class: 'muted' }, 'Für ESXi unter „Verbindung bearbeiten“ den Fingerabdruck prüfen und VM-Kopien erlauben. Der Proxy meldet das Ziel, sobald qemu-img und ein geeigneter Datastore verfügbar sind.')));
}

function backupSelection(guests, stores, onAccepted) {
  let groups;
  try { groups = backupGroups(guests); } catch (e) { toast(e.message, true); return; }
  const repo = stores.find(x => x.is_default);
  const results = h('div', { class: 'vm-batch', 'aria-live': 'polite' });
  const start = action('Sicherung starten', 'play', async () => {
    start.disabled = true;
    start.textContent = 'Wird eingeplant …';
    const cancel = start.previousElementSibling;
    cancel.textContent = 'Weitere stoppen';
    const accepted = [];
    // One request per host. A timeout does not imply the server rejected it.
    for (const { host, names } of groups) {
      if (!modalOpen() || !start.isConnected) break;
      const row = h('p', {}, h('b', {}, host.hostname), ' · ', names.join(', '), ' — ');
      results.append(row);
      try {
        const response = await api('POST', '/api/agents/' + host.id + '/backup', { vms: names });
        accepted.push(host.id);
        row.append(link('#/jobs/' + response.job_id, 'Auftrag #' + response.job_id + ' angenommen'));
      } catch (e) {
        row.append(h('span', { class: 'bad-t' }, e.message + ' · '), link('#/jobs', 'Aufträge prüfen'));
      }
    }
    onAccepted(accepted);
    results.prepend(h('strong', {}, accepted.length + ' von ' + groups.length + ' Aufträgen angenommen'));
    if (!modalOpen() || !start.isConnected) {
      toast(accepted.length + ' Aufträge angenommen. Bitte die Auftragsliste prüfen.');
      return;
    }
    start.remove();
    cancel.textContent = 'Schließen';
    results.querySelectorAll('a').forEach(a => a.addEventListener('click', closeModal));
  }, true);
  modal('Einmalige Sicherung', h('div', {},
    h('p', {}, 'Ziel · ', h('b', {}, repo?.name || 'Standard-Speicherort')),
    meta(groups.map(({ host, names }) => [host.hostname + (host.online ? '' : ' · offline'), names.join(', ')])),
    h('div', { class: 'callout warn' }, icon('alert'), 'Die Aufbewahrung der Backup-Pläne gilt für diese einmalige Auswahl nicht. Offline-Hosts warten bis zur nächsten Verbindung.'),
    results), start);
}

function exportRows(rows) {
  const values = [['VM', 'Host', 'Plattform', 'Sicherungsstatus', 'Letzter Stand (UTC)', 'Plan'],
    ...rows.map(r => [r.name, r.address, r.system, labels[r.protection], r.last ? utcLabel(r.last) : '', r.plan])];
  const csv = values.map(line => line.map(csvCell).join(';')).join('\r\n');
  const url = URL.createObjectURL(new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8' }));
  h('a', { href: url, download: 'Bastion-VMs.csv' }).click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function dateHeader(day) {
  return new Date(day * 86400000).toLocaleDateString('de-DE', { timeZone: 'UTC', day: '2-digit', month: '2-digit' });
}

function dayDetail(r, i, start, open) {
  const x = r.days[i];
  const stamp = x ? utcLabel(x.at) + ' UTC' : dateHeader(start + i);
  const failure = x?.failed_job || x?.last_failure;
  const count = x?.failures || 0;
  const note = !x ? ' · Kein erhaltener Sicherungspunkt oder eindeutig zugeordneter Fehler.'
    : count ? ' · ' + count + (count === 1 ? ' fehlgeschlagener Einzelauftrag' : ' fehlgeschlagene Einzelaufträge') : '';
  return h('div', { class: 'vm-day-detail', 'aria-live': 'polite' },
    h('div', {}, h('b', {}, r.name + ' · ' + stamp), h('p', {}, describe(x), note),
      h('small', {}, 'Letzter verfügbarer Stand · ' + (r.last ? dt(r.last) : 'Keiner'))),
    h('div', { class: 'actions' }, failure && link('#/jobs/' + failure, 'Fehler in Auftrag #' + failure),
      x?.snapshot && action('Stand ansehen', 'restore', () => open(r, x.snapshot)), link(guestURL(r.a), 'VM öffnen')));
}

export async function pageVMConsole(view, query = '') {
  const timeline = view === 'history';
  const grouped = view === 'hosts';
  const params = new URLSearchParams(query);
  const path = '/api/agents?health=1&history=1';
  const [inventory, plans, stores] = await Promise.all([api('GET', path), api('GET', '/api/plans'), api('GET', '/api/storages')]);
  const start = utcDay(inventory.at) - 13;
  const rows = inventoryRows(inventory, (v, host) => vmPlans(v, host, plans).map(p => p.plan.name))
    .filter(r => r.a.vm).map(r => {
      const platform = vmSource(r.a.host, r.a);
      const system = sources[platform] || 'Unbekannt';
      return { ...r, key: vmKey(r.a), platform, system, search: r.search + ' ' + system.toLowerCase(),
        days: daySeries(r.a.history, inventory.at), protection: protection(r) };
    });
  const issue = r => r.protection !== 'current';
  const states = timeline ? { '': 'Alle VMs', errors: 'Mit Fehlern', gaps: 'Tage ohne Nachweis', issues: 'Handlungsbedarf' }
    : { '': 'Alle Sicherungsstände', issues: 'Handlungsbedarf', unknown: 'Status unbekannt', current: 'Aktuell', failed: 'Fehlgeschlagen', stale: 'Veraltet', missing: 'Ohne Backup', broken: 'Prüffehler' };
  const supported = new Set(platformGroups(inventory.agents).map(([id]) => id));
  const platforms = { '': 'Alle Plattformen', ...Object.fromEntries(Object.entries(sources).filter(([id]) => supported.has(id))) };
  const f = { q: params.get('q') || '', status: '', sort: 'name', desc: false, page: 1, size: 25 };
  let platform = params.get('platform') || '';
  if (!Object.hasOwn(platforms, platform)) platform = '';
  let state = Object.hasOwn(states, params.get('state')) ? params.get('state') : '';
  let active, selectedDay, detailSeq = 0;
  let matches = [];
  const checked = new Set(), folded = new Set();
  const root = h('section', { class: 'vm-work', 'aria-label': timeline ? 'Sicherungsverlauf' : 'Virtuelle Maschinen' });
  const results = h('div', { class: 'vm-grid' });
  const panel = h('aside', { class: 'vm-aside', hidden: true, 'aria-label': 'VM-Vorschau' });
  const details = h('div', { class: 'vm-detail-slot' });
  const pages = h('div', { class: 'vm-pages' });
  const save = action('Sichern', 'play', () => {
    const chosen = rows.filter(r => checked.has(r.key)).map(r => r.a);
    if (!chosen.length && active) return vmBackupNow(active.a.host, active.a, plans);
    if (chosen.length) backupSelection(chosen, stores, accepted => {
      for (const a of chosen) if (accepted.includes(a.host.id)) checked.delete(vmKey(a));
      render();
    });
  });
  const restore = action('Wiederherstellen', 'restore', () => {
    const item = checked.size ? rows.find(r => checked.has(r.key)) : active;
    if (item) show(item, 'points');
  });
  const search = h('input', { type: 'search', placeholder: 'VM, Host oder Plan', 'aria-label': 'VM, Host oder Plan', value: f.q,
    oninput: e => { f.q = e.target.value; resetList(); } });
  const tools = h('div', { class: 'vm-tools' },
    !timeline && can('admin') && restore, !timeline && can('operator') && save,
    search, filter('Sicherungsstatus', states, state, value => { state = value; resetList(); }),
    filter('Plattform', platforms, platform, value => { platform = value; resetList(); }),
    h('span', { class: 'vm-space' }),
    h('button', { type: 'button', class: 'icon-btn', title: 'Treffer als CSV exportieren', 'aria-label': 'Treffer als CSV exportieren', onclick: () => exportRows(matches) }, icon('download')),
    h('button', { type: 'button', class: 'icon-btn', title: 'Aktualisieren', 'aria-label': 'Aktualisieren', onclick: () => window.dispatchEvent(new Event('bastion-refresh')) }, icon('refresh')));
  const legend = h('div', { class: 'vm-legend' }, h('b', {}, 'Letzter Nachweis pro VM und Tag (UTC)'),
    ['success', 'failed', 'broken'].map(status),
    h('span', { class: 'vm-status stale' }, icon('alert'), 'Später gesichert'), h('span', {}, '– Kein Nachweis'));
  const update = h('div', { class: 'vm-update', hidden: true, role: 'status' },
    'Neue Daten verfügbar. ', action('Aktualisieren', 'refresh', () => window.dispatchEvent(new Event('bastion-refresh'))));
  root.append(tools, update);
  if (timeline) root.append(legend);
  root.append(h('div', { class: 'vm-panels' }, results, panel), details, pages);

  function resetList() {
    checked.clear();
    close();
    f.page = 1;
    selectedDay = null;
    results.scrollTop = 0;
    render();
  }

  function close() {
    detailSeq++;
    panel.hidden = true;
    panel.replaceChildren();
    active = null;
  }
  function dismiss() {
    const key = active?.key;
    close();
    render();
    [...results.querySelectorAll('tr[data-key]')].find(row => row.dataset.key === key)?.querySelector('.vm-name')?.focus({ preventScroll: true });
  }

  async function show(r, next = 'detail', snapshot = '') {
    const seq = ++detailSeq;
    active = r;
    checked.clear();
    panel.hidden = false;
    panel.replaceChildren(h('p', { class: 'empty', role: 'status' }, 'Sicherungsstände werden geladen …'));
    render();
    try {
      const data = await api('GET', '/api/agents/' + r.a.host.id + '/vms/' + encodeURIComponent(r.a.id));
      if (seq !== detailSeq) return;
      if (snapshot && !data.backups.some(p => p.snapshot_id === snapshot)) {
        throw Error('Dieser Sicherungspunkt ist nicht mehr verfügbar. Bitte den Verlauf aktualisieren.');
      }
      renderInspector(panel, r, data, plans, stores, next, snapshot, dismiss);
    } catch (e) {
      if (seq !== detailSeq) return;
      panel.replaceChildren(h('div', { class: 'empty', role: 'alert' }, e.message, action('Schließen', 'x', dismiss)));
    }
  }

  function mark(r, value) {
    if (value) checked.add(r.key); else checked.delete(r.key);
    if (active) close();
    render();
    results.querySelectorAll('[data-guest]').forEach(x => { if (x.dataset.guest === r.key) x.focus({preventScroll:true}); });
  }

  function dayCell(r, x, i) {
    const title = r.name + ' · ' + dateHeader(start + i) + ' · ' + describe(x);
    return h('td', { class: 'vm-day' }, h('button', { type: 'button', title, 'aria-label': title,
      'aria-pressed': String(selectedDay?.key === r.key && selectedDay.i === i), class: 'vm-mark ' + eventState(x) + (x?.last_failure ? ' recovered' : ''),
      onclick: () => {
        selectedDay = { key: r.key, i };
        for (const btn of results.querySelectorAll('.vm-mark')) btn.setAttribute('aria-pressed', 'false');
        details.replaceChildren(dayDetail(r, i, start, (row, id) => show(row, 'points', id)));
        results.querySelectorAll('.vm-day button').forEach(b => {
          if (b.title === title && b.closest('tr').dataset.key === r.key) b.setAttribute('aria-pressed', 'true');
        });
      } }, x ? icon(x.last_failure && !x.unusable ? 'alert' : symbols[eventState(x)]) : '–'));
  }

  function guestRow(r) {
    const a = r.a;
    const selected = active?.key === r.key;
    const toggle = () => show(r, 'detail');
    const days = r.days.slice(-7);
    const week = h('span', { class: 'vm-week', role: 'img', 'aria-label': days.map((x, i) => dateHeader(start + 7 + i) + ' ' + describe(x)).join(', ') },
      days.map((x, i) => h('i', { class: eventState(x), title: dateHeader(start + 7 + i) + ' · ' + describe(x) })));
    return h('tr', { class: (selected ? 'vm-selected ' : '') + (checked.has(r.key) ? 'vm-checked' : ''), 'data-key': r.key,
      onclick: e => { if (!e.target.closest('button,input,a')) toggle(); } },
      !timeline && can('operator') && h('td', { class: 'vm-box' }, h('input', { type: 'checkbox', 'data-guest': r.key, checked: checked.has(r.key), disabled: !canSave(a), 'aria-label': r.name + ' auf ' + r.address + ' auswählen', onchange: e => mark(r, e.target.checked) })),
      h('td', { class: 'vm-label' }, h('button', { type: 'button', class: 'vm-name', 'aria-current': selected ? 'true' : null,
        title: r.name + ' · ' + r.address, onclick: toggle }, icon('vm'), h('span', {}, r.name))),
      timeline ? r.days.map((x, i) => dayCell(r, x, i)) : [h('td', {}, r.system), h('td', { class: 'vm-extra' }, r.address)],
      h('td', {}, status(r.protection)),
      !timeline && [h('td', { class: 'vm-week-cell' }, week),
        h('td', { title: dt(r.last) }, r.last ? dt(r.last) : r.health === 'missing' ? 'Noch nie' : '–'),
        h('td', { class: 'vm-extra vm-size' }, a.disk_bytes ? bytes(a.disk_bytes) : '–'),
        h('td', { class: 'vm-extra vm-plan', title: r.plan }, r.plan || '–')]);
  }
  function render() {
    const filtered = rows.filter(r => (!platform || r.platform === platform) &&
      (!state || (state === 'errors' ? r.days.some(x => x?.failures || x?.unusable)
        : state === 'gaps' ? r.days.some(x => !x) : state === 'issues' ? issue(r) : state === r.protection)));
    matches = selectMachines(filtered, f).matches;
    if (grouped) matches.sort((a, b) => a.address.localeCompare(b.address, 'de') || a.a.host.id.localeCompare(b.a.host.id));
    const range = pageRange(matches.length, f.page, f.size);
    f.page = range.page;
    const batch = matches.slice(range.start, range.end);
    const visible = batch.filter(r => !grouped || !folded.has(r.a.host.id));
    const selectable = visible.filter(r => canSave(r.a));
    const markPage = h('input', { type: 'checkbox', 'aria-label': 'Alle sichtbaren VMs dieser Seite auswählen',
      checked: selectable.length > 0 && selectable.every(r => checked.has(r.key)), disabled: !selectable.length,
      onchange: e => {
        for (const r of selectable) {
          if (e.target.checked) checked.add(r.key); else checked.delete(r.key);
        }
        close();
        render();
        results.querySelector('thead input')?.focus();
      } });
    markPage.indeterminate = !markPage.checked && selectable.some(r => checked.has(r.key));
    save.replaceChildren(icon('play'), checked.size ? 'Sichern (' + checked.size + ')' : 'Sichern');
    save.disabled = !checked.size && (!active || !canSave(active.a));
    const chosen = checked.size ? rows.find(r => checked.has(r.key)) : active;
    restore.disabled = checked.size > 1 || !chosen?.a.backups;
    const sort = (key, text, cls = '') => {
      const current = f.sort === key;
      return h('th', { scope: 'col', class: cls, 'aria-sort': current ? (f.desc ? 'descending' : 'ascending') : null },
        h('button', { type: 'button', 'data-sort': key, onclick: () => {
          f.desc = current && !f.desc; f.sort = key; f.page = 1;
          render(); results.querySelector('[data-sort=' + key + ']')?.focus();
        } }, text, current ? icon('down', f.desc ? '' : 'ascending') : null));
    };
    const headings = h('tr', {},
      !timeline && can('operator') && h('th', { scope: 'col', class: 'vm-box' }, markPage),
      sort('name', 'VM-Name', 'vm-label'),
      timeline ? Array.from({ length: 14 }, (_, i) => h('th', { scope: 'col', class: 'vm-day' }, dateHeader(start + i)))
        : [sort('system', 'Plattform'), sort('address', 'Quellhost', 'vm-extra')],
      sort('protection', timeline ? 'Stand heute' : 'Sicherungsstatus'),
      !timeline && [h('th', { scope: 'col', class: 'vm-week-cell' }, '7 Tage'), sort('last', 'Letzter Stand'),
        h('th', { scope: 'col', class: 'vm-extra vm-size' }, 'Platten'), sort('plan', 'Backup-Plan', 'vm-extra')]);
    const body = h('tbody');
    let host;
    for (const r of batch) {
      const a = r.a.host;
      if (grouped && a.id !== host) {
        host = a.id;
        const open = !folded.has(a.id);
        body.append(h('tr', { class: 'vm-host' }, h('th', { colspan: headings.childElementCount, scope: 'rowgroup' },
          h('button', { type: 'button', 'aria-expanded': String(open), onclick: () => {
            if (open) folded.add(a.id); else folded.delete(a.id);
            if (active?.a.host.id === a.id) close();
            render();
          } }, icon('down', open ? '' : 'side'), a.hostname, ' · ', r.system),
          h('small', {}, a.online ? 'Online' : 'Offline'), link('#/agents/' + a.id, 'Host öffnen'))));
      }
      if (!grouped || !folded.has(a.id)) body.append(guestRow(r));
    }
    const grid = h('table', { class: 'vm-table' + (timeline ? ' vm-calendar' : '') }, h('thead', {}, headings), body);
    results.replaceChildren(grid);
    if (!matches.length) results.append(h('div', { class: 'empty' }, rows.length ? 'Keine VMs für diese Filter. ' : 'Noch keine virtuellen Maschinen gemeldet. ',
      rows.length ? link('#/' + view, 'Filter zurücksetzen') : link('#/agents', 'Maschinen ansehen'),
      !rows.length && can('admin') ? [' · ', link('#/rollout', 'Host hinzufügen')] : null));
    if (selectedDay && !matches.some(r => r.key === selectedDay.key)) selectedDay = null;
    if (!selectedDay) details.replaceChildren();
    pages.replaceChildren(h('span', { class: 'small muted' }, checked.size ? num(checked.size) + ' ausgewählt' : 'Stand ' + dt(inventory.at)),
      pager(range, matches.length, f.size, (page, size) => {
        f.page = page; f.size = size; selectedDay = null;
        close(); render(); results.scrollTop = 0;
      }));
    const current = new URLSearchParams();
    if (platform) current.set('platform', platform);
    if (f.q) current.set('q', f.q);
    if (state) current.set('state', state);
    if (root.isConnected) {
      const hash = '#/' + view + (current.size ? '?' + current : '');
      if (hash !== location.hash) {
        history.replaceState(null, '', hash);
        app.updateSources?.(inventory.agents);
      }
    }
  }

  root.addEventListener('keydown', e => {
    if (e.key === 'Escape' && active) {
      dismiss();
    }
  });
  const changed = () => { if (root.isConnected) update.hidden = false; };
  onPage('agent', changed);
  onPage('job', j => { if (j.type === 'backup' && j.finished) changed(); });
  render();
  if (location.hash.startsWith('#/' + view)) app.updateSources?.(inventory.agents);
  return root;
}

function renderInspector(panel, r, data, plans, stores, initial, snapshot, dismiss) {
  const { vm, backups, host, info } = data;
  const a = r.a;
  const assigned = vmPlans(a, a.host, plans);
  const title = h('div', { class: 'vm-title' }, icon('vm'), h('div', {}, h('h1', {}, link(guestURL(a), r.name)),
    h('span', {}, r.system + ' · ' + host.hostname)),
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Vorschau schließen', title: 'Vorschau schließen', onclick: dismiss }, icon('x')));
  const tabs = h('div', { class: 'vm-tabs' });
  const content = h('div', { class: 'vm-detail-body' });
  const footer = h('div', { class: 'vm-footer' });
  panel.replaceChildren(title, tabs, content, footer);
  let point = backups.find(x => x.snapshot_id === snapshot) || backups[0];
  const repo = p => stores.find(s => p.storage_id ? s.id === p.storage_id : s.is_default);
  const checked = p => p.unusable ? 'Prüffehler' : p.verified ? 'Geprüft' : 'Offen';
  const restore = (copy = false) => {
    if (!point || point.unusable) return;
    restoreVMDialog({ id: point.snapshot_id, time: point.time, hostname: host.hostname, size: point.size },
      point.volume || vm.name, null, copy ? 'new' : 'test');
  };
  function render(tab) {
    const button = (key, name, disabled) => h('button', { type: 'button', disabled,
      'aria-pressed': String(tab === key), onclick: () => render(key) }, name);
    tabs.replaceChildren(button('detail', 'Details'), button('points', 'Sicherungen', false));
    if (can('admin')) {
      const copy = action('Als neue VM', null, () => restore(true));
      copy.disabled = !point || point.unusable;
      tabs.append(copy);
    }
    content.replaceChildren();
    footer.replaceChildren();
    if (tab === 'detail') {
      const plan = assigned.find(p => p.plan.enabled) || assigned[0];
      const latest = backups[0];
      const last = a.history?.at(-1);
      content.append(h('div', { class: 'vm-between' }, h('b', {}, 'Sicherungsstatus'), status(r.protection)),
        h('strong', { class: 'vm-datetime' }, latest ? dt(latest.time) : 'Noch keine Sicherung'),
        h('div', { class: 'muted small' }, latest ? 'Letzter Stand · ' + (repo(latest)?.name || 'Speicher unbekannt') : 'Kein Stand verfügbar'),
        h('h2', {}, 'Schutz'),
        meta([['Backup-Pläne', assigned.length ? assigned.map(x => h('div', {}, link('#/plans?selected=' + x.plan.id, x.plan.name),
          x.plan.enabled ? '' : ' · pausiert')) : can('admin') ? link('#/plans/new?host=' + encodeURIComponent(a.host.id) + '&vm=' + encodeURIComponent(vm.id), 'Plan erstellen') : 'Kein Plan'],
          plan && ['Nächster Lauf', plan.plan.enabled ? plan.next || 'Manuell' : 'Pausiert'],
          plan && ['Aufbewahrung', [plan.plan.keep_last + ' letzte', plan.plan.keep_daily + ' tägliche',
            plan.plan.keep_weekly + ' wöchentliche', plan.plan.keep_monthly + ' monatliche'].join(' · ')],
          ['Sicherungspunkte', num(backups.length)],
          latest && ['Datenprüfung', checked(latest) + (latest.verified ? ' · ' + dt(latest.verified) : '')],
          last?.failed_job && ['Letzter Fehler', link('#/jobs/' + last.failed_job, 'Auftrag #' + last.failed_job)]]),
        h('h2', {}, 'Virtuelle Maschine'),
        meta([['Quellhost', link('#/agents/' + a.host.id, host.hostname + (host.online ? ' · online' : ' · offline'))],
          info?.os_type && ['Gastsystem', info.os_type],
          ['Prozessoren', vm.cpus || '–'], ['Arbeitsspeicher', vm.memory ? bytes(vm.memory) : '–'],
          ['Festplatten', vm.disk_bytes ? bytes(vm.disk_bytes) : '–'],
          ['Inventar', link(guestURL(a), 'Alle Details öffnen')]]));
      if (canSave(a)) footer.append(action('Jetzt sichern', 'play', () => vmBackupNow(a.host, a, plans)));
      footer.append(action('Sicherungen (' + backups.length + ')', 'hdd', () => render('points'), true));
      return;
    }
    if (!point) {
      content.append(h('div', { class: 'empty' }, 'Keine Sicherungspunkte verfügbar.'));
      footer.append(action('Zurück', null, () => render('detail')));
      return;
    }
    const list = h('div', { class: 'vm-points', role: 'group', 'aria-label': 'Sicherungspunkt wählen' });
    const selection = h('div');
    const select = p => {
      point = p;
      for (const el of list.children) el.setAttribute('aria-pressed', String(el.dataset.id === p.snapshot_id));
      if (can('admin')) tabs.lastChild.disabled = p.unusable;
      const store = repo(p);
      selection.replaceChildren(h('h2', {}, 'Gewählter Stand'), meta([
        ['Sicherung', link(pointURL(p, a), dt(p.time))], ['Quelle', p.volume || r.name],
        ['Speicherort', store ? link('#/storages?store=' + store.id, store.name) : 'Unbekannt'],
        ['Plan', p.plan_name || 'Einmalig'], ['VM-Größe', bytes(p.size)],
        ['Konsistenz', ({ application: 'Anwendungskonsistent', crash: 'Absturzkonsistent', offline: 'Ausgeschaltet gesichert' })[p.consistency] || p.consistency || 'Unbekannt'],
        ['Datenprüfung', checked(p) + (p.verified ? ' · ' + dt(p.verified) : '')],
        p.keep && ['Aufbewahrung', 'Dauerhaft behalten']]));
      footer.replaceChildren(link(pointURL(p, a), 'Sicherung öffnen'));
      if (can('admin')) {
        const run = action('Wiederherstellen', 'restore', () => restore(), true);
        run.disabled = p.unusable;
        footer.append(run);
      }
    };
    for (const p of backups) list.append(h('button', { type: 'button', 'data-id': p.snapshot_id, onclick: () => select(p) },
      h('span', {}, dt(p.time)), h('span', {}, bytes(p.size)), h('span', { class: p.unusable ? 'bad-t' : p.verified ? 'ok-t' : 'muted' }, checked(p))));
    content.append(h('div', { class: 'vm-points-head' }, h('span', {}, 'Zeitpunkt'), h('span', {}, 'Größe'), h('span', {}, 'Prüfung')), list, selection);
    select(point);
    list.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest' });
  }
  render(initial);
  if (matchMedia('(max-width: 880px)').matches) title.querySelector('button').focus();
}
