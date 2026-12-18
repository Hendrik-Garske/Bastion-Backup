// Restore records: what was restored, with which software, onto which hardware.
import { h, api, can, dt, bytes, num, card, icon, table, pageHead, jobText } from './lib.js';

const kindText = { database_export: 'Datenbankexport', restore_files: 'Dateien', restore_image: 'Systemabbild', restore_vm: 'VM', test_vm: 'Starttest' };
const firmwareText = { uefi: 'UEFI', bios: 'BIOS' };

// hardware: "LENOVO ThinkPad T14 · S/N PF2X4K1"
export function hardwareLine(hw) {
  if (!hw) return '';
  const name = hw.model && hw.manufacturer && hw.model.startsWith(hw.manufacturer) ? hw.model : [hw.manufacturer, hw.model].filter(Boolean).join(' ');
  return [name, hw.serial ? 'S/N ' + hw.serial : '', hw.virtual && !name.includes(hw.virtual) ? hw.virtual + '-VM' : ''].filter(Boolean).join(' · ');
}

function kv(rows) {
  return h('dl', { class: 'kv' }, rows.filter(r => r && r[1] !== '' && r[1] != null).map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]));
}

function hardwareRows(hw) {
  if (!hw) return [];
  return [
    ['Hersteller', hw.manufacturer], ['Modell', hw.model], ['Seriennummer', hw.serial], ['UUID', hw.uuid ? h('code', {}, hw.uuid) : ''],
    ['Virtualisierung', hw.virtual || (hw.manufacturer || hw.model ? 'physischer Rechner' : '')],
    ['Firmware', [firmwareText[hw.firmware], hw.bios].filter(Boolean).join(' · ')],
    ['Prozessor', [hw.cpu, hw.threads ? hw.threads + ' Threads' : ''].filter(Boolean).join(' · ')],
    ['Arbeitsspeicher', hw.memory ? bytes(hw.memory) : ''],
    ['Datenträger', hw.disks?.length ? h('div', {}, hw.disks.map(d => h('div', {}, [d.name, d.model, d.serial ? 'S/N ' + d.serial : '', d.size ? bytes(d.size) : ''].filter(Boolean).join(' · ')))) : ''],
  ];
}

function hostBlock(title, host, withDisks) {
  if (!host) return null;
  return [h('h4', {}, title + ' · ' + host.name + (host.kind ? ' (' + host.kind + ')' : '')),
    kv([['Software', host.software], ['System', host.environment], ...hardwareRows(host.hardware).filter(([k]) => withDisks || k !== 'Datenträger')])];
}

// restoreDetails is the full record, for the job page and the list:
// what was restored, and source and target side by side with their hardware.
export function restoreDetails(r) {
  const rp = r.report || {};
  if (r.type === 'database_export') return h('div', { class: 'restore-record' }, kv([
    ['Datenbank', r.source || rp.items?.[0]], ['Gewählter Stand (UTC)', rp.items?.[1]?.replace('T', ' ').replace(/Z$/, '')],
    ['Erreichte Position', rp.items?.[2]?.replace('replayed_lsn=', 'LSN ').replace(/ last_commit=.*/, '').replace('replayed_position=/bundle/', '').replace(/:(\d+)$/, ' · Position $1')],
    rp.items?.[2]?.includes(' last_commit=') && ['Letzter Commit (UTC)', rp.items[2].split(' last_commit=')[1].replace(/\+00$/, '')], ['Exportagent', r.target_host], ['Datei', rp.target],
    ['Größe', bytes(rp.bytes)], ['Prüfsumme', h('code', { class: 'cert-pin' }, rp.items?.[3] || '–')],
    ['Auftrag', h('a', { href: '#/jobs/' + r.job_id }, '#' + r.job_id)], ['Benutzer', r.user],
  ]));
  const src = r.source_info;
  const vmSource = src?.kind;
  return h('div', { class: 'restore-record' },
    kv([
      ['Art', kindText[r.type] || jobText[r.type] || r.type],
      ['Inhalt', rp.items?.length ? rp.items.join(', ') : ''],
      ['Umfang', rp.files || rp.bytes ? [rp.files ? num(rp.files) + ' Dateien' : '', rp.bytes ? bytes(rp.bytes) : ''].filter(Boolean).join(' · ') : ''],
      ['Backup', r.snapshot_id ? h('span', {}, h('code', {}, r.snapshot_id), r.snapshot_time ? ' · Stand ' + dt(r.snapshot_time) : '') : ''],
      ['Zeitpunkt', dt(r.time) + (r.user ? ' · gestartet von ' + r.user : '')],
      ['Auftrag', h('a', { href: '#/jobs/' + r.job_id }, '#' + r.job_id)],
    ]),
    h('div', { class: 'restore-sides' },
      h('div', {},
        h('h3', {}, 'Quelle'),
        kv([['Rechner', src?.name || r.source], ['Art', vmSource || ''], ['System', src?.environment || r.source_os]]),
        src?.hardware ? [h('h4', {}, vmSource ? 'Virtuelle Hardware' : 'Hardware'), kv(hardwareRows(src.hardware))] :
          h('p', { class: 'small muted' }, 'Keine Hardwaredaten zu diesem Backup.'),
        hostBlock('Host', src?.host, false),
        src?.current ? h('p', { class: 'small muted' }, 'Aktuelle Hardware · Keine Hardwaredaten im Backup.') : null),
      h('div', {},
        h('h3', {}, 'Ziel'),
        kv([['Rechner', r.target_host], ['Ziel', rp.target], ['Bastion', rp.software], ['Umgebung', rp.environment]]),
        rp.hardware ? [h('h4', {}, rp.host ? 'Hardware der VM' : 'Hardware'), kv(hardwareRows(rp.hardware))] :
          h('p', { class: 'small muted' }, 'Keine Hardwaredaten gemeldet.'),
        hostBlock('Host', rp.host, false),
        firstBoot(rp.first_boot, rp.hardware))));
}

// firstBoot: what the restored system reported when it started (agent of the
// restored Windows/Linux). Hardware shown only when it differs from above.
function firstBoot(fb, shown) {
  if (!fb) return h('p', { class: 'small muted' }, 'Erster Start des wiederhergestellten Systems noch nicht gemeldet.');
  const same = shown && fb.hardware && JSON.stringify(shown) === JSON.stringify(fb.hardware);
  return [h('h4', {}, 'Erster Start · ' + dt(fb.time)),
    kv([['Rechner', h('a', { href: '#/agents/' + fb.agent_id }, fb.hostname || fb.agent_id)], ['System', fb.environment], ['Bastion', fb.software]]),
    fb.hardware && !same ? kv(hardwareRows(fb.hardware)) : null,
    fb.guessed ? h('p', { class: 'small muted' }, 'Zugeordnet, weil der Rechner kurz nach der Wiederherstellung mit der Identität des gesicherten Rechners auftauchte (Rettungsmedium ohne Hinweis-Datei).') : null];
}

export function restoreCard(r) {
  return card('Wiederherstellungsprotokoll', restoreDetails(r));
}

export async function pageRestores(query) {
  const params = new URLSearchParams(query || '');
  const q = params.get('q') || '';
  const list = await api('GET', '/api/restores' + (q ? '?' + new URLSearchParams({ q }) : ''));
  const search = h('input', { type: 'search', value: q, placeholder: 'Rechner, Modell, Seriennummer …', 'aria-label': 'Suchen' });
  search.addEventListener('change', () => { location.hash = '#/restores' + (search.value.trim() ? '?' + new URLSearchParams({ q: search.value.trim() }) : ''); });
  const detail = h('div');
  const show = (r) => {
    detail.replaceChildren(card(h('div', { class: 'row-between' }, h('h2', {}, `${r.source || 'Backup'} → ${r.target_host || r.report?.target || '–'}`),
      h('button', { class: 'btn', onclick: () => detail.replaceChildren() }, icon('x'), 'Schließen')), restoreDetails(r)));
    detail.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  return h('div', {},
    pageHead('Wiederherstellungen', 'Erfolgreiche Wiederherstellungen',
      search, can('admin') && h('a', { class: 'btn', href: '#/database-copies' }, icon('db'), 'Datenbankkopien'),
      h('a', { class: 'btn', href: '/api/restores.csv' }, icon('download'), 'CSV exportieren')),
    card(null, table([
      ['Zeit', r => dt(r.time)],
      ['Art', r => kindText[r.type] || r.type],
      ['Quelle', r => h('div', {}, h('b', {}, r.source || '–'), h('div', { class: 'small muted' }, [hardwareLine(r.source_info?.hardware || r.source_info?.host?.hardware), r.snapshot_time ? 'Stand ' + dt(r.snapshot_time) : ''].filter(Boolean).join(' · ')))],
      ['Ziel', r => h('div', {}, h('b', {}, r.target_host || r.report?.target || '–'), h('div', { class: 'small muted' }, [hardwareLine(r.report?.hardware), r.report?.host ? 'Host ' + r.report.host.name : ''].filter(Boolean).join(' · ')))],
      ['Software', r => h('div', { class: 'small' }, r.report?.software || '–', h('div', { class: 'muted' }, r.report?.environment || ''))],
      ['Benutzer', r => r.user || '–'],
    ], list, { onclick: show, stack: true, empty: q ? 'Keine Wiederherstellung passt zur Suche.' : 'Noch keine erfolgreiche Wiederherstellung protokolliert.' })),
    detail);
}
