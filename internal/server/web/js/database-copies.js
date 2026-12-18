// The server lists metadata from configured recovery agents. It has no
// database credentials and never accepts an output path or an SQL command.
import { h, api, can, field, card, icon, table, pageHead, modal, closeModal, toast } from './lib.js';

const names = { postgresql: 'PostgreSQL', mysql: 'MySQL', mariadb: 'MariaDB' };
const utc = value => value.replace('T', ' ').replace(/Z$/, '');
function dateCell(value) {
  const [day, time] = utc(value).split(' ');
  return h('div', {}, day.split('-').reverse().join('.'), h('div', { class: 'small muted' }, time));
}
const limit = 'Laborbetrieb für PostgreSQL 17, MySQL 8.4 und MariaDB 11 · maximal 2 GiB pro Paket und 2 GiB für die temporäre Instanz.';
const pair = (key, value) => [h('dt', {}, key), h('dd', {}, value)];

export async function pageDatabaseCopies() {
  if (!can('admin')) return h('div', { class: 'empty' }, 'Datenbankkopien sind Administratoren vorbehalten.');
  const hosts = await api('GET', '/api/database-copies');
  const rows = hosts.flatMap(host => host.entries.flatMap(entry =>
    entry.databases.map(database => ({ host, entry, database }))));
  rows.sort((a, b) => a.database.localeCompare(b.database) || b.entry.base_at.localeCompare(a.entry.base_at));
  return h('div', {}, pageHead('Datenbankkopien', 'Einzelne Datenbank aus einer nativen Sicherung exportieren',
    h('a', { class: 'btn', href: '#/restores' }, icon('restore'), 'Wiederherstellungen')),
    hosts.filter(host => host.rejected).map(host => h('p', { class: 'callout warn' }, icon('alert'),
      host.hostname + ' · ' + host.rejected + ' Paket(e) ausgeblendet. Manifest, Protokollfolge und Anzahl der Pakete prüfen.')),
    rows.length > 0 && card(null, table([
      ['Datenbank', r => h('b', {}, r.database)],
      ['Instanz', r => h('div', {}, r.entry.instance, h('div', { class: 'small muted' }, names[r.entry.engine]))],
      ['Basis (UTC)', r => dateCell(r.entry.base_at)],
      ['Letzter Stand (UTC)', r => dateCell(r.entry.points.at(-1).time)],
      ['Protokolle', r => r.entry.log_count + (r.entry.engine === 'postgresql' ? ' WAL-Segmente' : ' Binlog-Dateien')],
      ['Exportagent', r => r.host.hostname + (r.host.online ? '' : ' · offline')],
      ['Aktion', r => h('button', { class: 'btn small', disabled: !r.host.online,
        onclick: () => selectCopy(r) }, 'Stand auswählen')],
    ], rows, { stack: true })),
    !rows.length && card('Noch keine Datenbank verfügbar',
      h('p', {}, 'Ein Exportagent kann eine Datenbank aus einer bereits zurückgeholten Sicherung exportieren. Eine VM-Sicherung allein enthält kein passendes Protokollverzeichnis.'),
      h('ol', {}, h('li', {}, 'Auf einem separaten Agent den Arbeitsbereich BASTION_PITR_DIR mit den Ordnern incoming und exports einrichten.'),
        h('li', {}, 'Das vollständige Paket mit Manifest, Basissicherung und Protokollen in einem Unterordner von incoming bereitstellen.'),
        h('li', {}, 'Die nächste Meldung des Agenten abwarten und diese Ansicht erneut öffnen.'))),
    h('p', { class: 'muted small' }, 'Die Datenbank läuft zur Wiederherstellung vorübergehend ohne Netz. Der Agent speichert eine Exportdatei. Die Quelldatenbank bleibt unverändert.'),
    h('p', { class: 'muted small' }, limit));
}

function selectCopy({ host, entry, database }) {
  const pg = entry.engine === 'postgresql';
  const last = entry.points.at(-1);
  const suffix = pg ? '.dump' : '.sql';
  const points = h('select', { name: 'point' }, [...entry.points].reverse().map(point =>
    h('option', { value: point.time }, utc(point.time))),
    pg && h('option', { value: 'custom' }, 'Andere UTC-Zeit im Intervall …'));
  const time = h('input', { name: 'at', type: 'datetime-local', step: '1', required: true,
    min: entry.base_at.slice(0, 19), max: last.time.slice(0, 19), value: last.time.slice(0, 19) });
  const custom = field('Datum und Uhrzeit (UTC)', time);
  custom.hidden = time.disabled = true;
  const boundary = h('div', { class: 'small muted', 'aria-live': 'polite' });
  points.onchange = () => {
    custom.hidden = time.disabled = points.value !== 'custom';
    const chosen = entry.points.find(point => point.time === points.value);
    boundary.textContent = !pg && chosen ? chosen.log + ' · Position ' + chosen.position : '';
  };
  points.onchange();
  const copy = h('input', { name: 'copy', required: true, maxlength: 63, pattern: '[a-zA-Z_][a-zA-Z0-9_]*',
    value: database.slice(0, 42) + '_copy_' + last.time.slice(0, 19).replace(/[-T:]/g, '') });
  const form = h('form', { onsubmit: e => e.preventDefault() },
    h('div', { class: 'restore-source' }, icon('db'), h('b', {}, database),
      h('span', {}, names[entry.engine] + ' · ' + entry.instance)),
    h('dl', { class: 'kv' }, pair('Basis (UTC)', utc(entry.base_at)), pair('Letzter Stand (UTC)', utc(last.time)),
      pair('Protokolle', entry.log_count + (pg ? ' WAL-Segmente' : ' Binlog-Dateien'))),
    field('Wiederherstellungspunkt (UTC)', points, pg
      ? 'Der Agent spielt die WAL-Segmente bis zur gewählten Zeit ein und exportiert nur diese Datenbank.'
      : 'Nur erfasste Transaktionsgrenzen sind wählbar. Die Position bezeichnet das Ende der letzten übernommenen Transaktion.'),
    !pg && boundary, custom, field('Name der Kopie', copy, 'Auf ' + host.hostname + ' im Ordner exports als ' + suffix + '-Datei. Vorhandene Dateien bleiben erhalten.'));
  const edit = () => modal('Stand auswählen', form, h('button', { class: 'btn primary', onclick: () => {
    if (!form.reportValidity()) return;
    const at = points.value === 'custom' ? new Date(time.value + 'Z').toISOString() : points.value;
    if (Date.parse(at) < Date.parse(entry.base_at) || Date.parse(at) > Date.parse(last.time)) return toast('Zeitpunkt außerhalb des Intervalls.', true);
    if (copy.value.toLowerCase() === database.toLowerCase()) return toast('Für die Kopie einen neuen Namen vergeben.', true);
    const request = { agent_id: host.agent_id, bundle: entry.id, database, at, copy: copy.value };
    const position = entry.points.find(p => p.time === at);
    modal('Datenbankexport prüfen', h('div', { class: 'review' },
      h('dl', { class: 'kv' }, pair('Datenbank', database), pair('Instanz', entry.instance + ' · ' + names[entry.engine]),
        pair('Gewählter Stand (UTC)', utc(at)), !pg && pair('Transaktionsgrenze', position.log + ' / ' + position.position),
        pair('Exportagent', host.hostname), pair('Datei', 'exports/' + request.copy + suffix)),
      h('p', { class: 'small muted' }, 'Der Agent prüft die Sicherungsdateien vor dem Einspielen. Die erreichte Position steht anschließend im Auftrag.')), [
      h('button', { class: 'btn', onclick: edit }, 'Zurück'),
      h('button', { class: 'btn primary', onclick: async e => {
        const button = e.currentTarget;
        button.disabled = true;
        try {
          const result = await api('POST', '/api/database-copies', request);
          closeModal();
          location.hash = '#/jobs/' + result.job_id;
        } catch (error) { button.disabled = false; toast(error.message, true); }
      } }, 'Export starten'),
    ]);
  } }, 'Weiter zur Prüfung'));
  edit();
}
