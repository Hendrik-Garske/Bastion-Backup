import { useEffect, useState } from "react";
import {
  CalendarPlus,
  ChevronRight,
  CirclePlay,
  History,
  Pencil,
  Plug,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { server } from "./api";
import { useApp, useRun, type App } from "./app";
import { freshness, groupSystems, imageable, systemFilters } from "./inventory";
import {
  ago,
  date,
  gigabytes,
  machine,
  number,
  plansOf,
  size,
  storeOf,
  targetOf,
  title,
  type Agent,
  type Detail,
} from "./model";
import { OperatingSystem } from "./OperatingSystem";
import { Platform, PlatformLabel, platformName } from "./Platform";
import {
  Check,
  Choice,
  Facts,
  Field,
  Form,
  List,
  Menu,
  Modal,
  Note,
  Online,
  State,
  Status,
  type Item,
} from "./ui";

const updatable = (a: Agent) => !a.parentId && !a.proxy && !a.imported;

export function systemActions(
  { act, open, can }: App,
  a: Agent,
): (Item | false)[] {
  const admin = can("admin"),
    operator = can("operator");
  return [
    operator && {
      name: "Sicherung starten",
      icon: CirclePlay,
      off: !imageable(a) && "Von VMware-Hosts werden nur die VMs gesichert",
      run: () => open({ name: "backup", agents: [a] }),
    },
    can("files") && {
      name: "Wiederherstellung starten",
      icon: History,
      run: () => open({ name: "restore", agent: a }),
    },
    admin && {
      name: "Sicherungsauftrag zuweisen",
      icon: CalendarPlus,
      off: !imageable(a) && "Von VMware-Hosts werden nur die VMs gesichert",
      run: () => open({ name: "assign", agents: [a] }),
    },
    operator && {
      name: "System bearbeiten",
      icon: Pencil,
      off: server && !!a.parentId && "VMs werden auf dem Host verwaltet",
      run: () => open({ name: "edit", agent: a }),
    },
    admin &&
      !!a.proxy && {
        name: "Verbindung ändern",
        icon: Plug,
        run: () => open({ name: "connection", agent: a }),
      },
    admin && {
      name: "Agent aktualisieren",
      icon: RefreshCw,
      off: !updatable(a)
        ? "Kein eigener Agent"
        : server && !a.update_available && "Agent ist aktuell",
      run: () =>
        open({
          name: "confirm",
          title: "Agent aktualisieren",
          text: `Agent auf ${a.hostname} aktualisieren? Der Agent startet dabei neu.`,
          label: "Aktualisieren",
          run: () => act.update([a]),
        }),
    },
    admin && {
      name: "System entfernen",
      icon: Trash2,
      danger: true,
      off: server && !!a.parentId && "VMs werden auf dem Host verwaltet",
      run: () => open({ name: "remove", agent: a }),
    },
  ];
}
export default function Systems({ filter }: { filter: string }) {
  const app = useApp();
  const { d, go, open, can } = app;
  const [platform, choose] = useState(""),
    [expansion, toggle] = useState<Record<string, boolean>>({}),
    [selected, select] = useState<string[]>([]);
  // Auf- und Zugeklapptes gehört zur jeweiligen Ansicht
  useEffect(() => toggle({}), [filter, platform]);
  const chosen = d.agents.filter((a) => selected.includes(a.id));
  const pickable = can("operator");
  type Group = ReturnType<typeof groupSystems>[number];
  const lines = (page: Group[]) =>
    page.flatMap(({ host, items, auto }) =>
      (expansion[host.id] ?? auto) ? [host, ...items] : [host],
    );
  const test = systemFilters[filter];
  const only = test && ((a: Agent) => test(d, a));
  return (
    <section className="panel list">
      <h2>
        Systeme
        {can("admin") && (
          <button className="primary" onClick={() => open({ name: "add" })}>
            System hinzufügen
          </button>
        )}
      </h2>
      {chosen.length > 0 && <Bulk list={chosen} clear={() => select([])} />}
      <List<Group>
        onReset={() => toggle({})}
        find={(q) => groupSystems(d.agents, q, platform, only)}
        empty={
          filter || platform
            ? "Kein System passt zu dieser Auswahl."
            : "Noch keine Systeme vorhanden."
        }
        tools={
          <>
            <select
              aria-label="Plattform"
              value={platform}
              onChange={(e) => choose(e.target.value)}
            >
              <option value="">Alle Plattformen</option>
              {[...new Set(d.agents.map(platformName))].map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
            <div className="filters" role="group" aria-label="Schnellfilter">
              <button aria-pressed={!filter} onClick={() => go("Systeme")}>
                Alle
              </button>
              {Object.entries(systemFilters).map(([name, matches]) => {
                const n = d.agents.filter((a) => matches(d, a)).length;
                // Ohne Treffer gibt es nichts zu filtern
                return (
                  (n > 0 || name === filter) && (
                    <button
                      key={name}
                      aria-pressed={name === filter}
                      onClick={() => go("Systeme", name)}
                    >
                      {name} <small>{n}</small>
                    </button>
                  )
                );
              })}
            </div>
          </>
        }
        heads={(page) => {
          const ids = lines(page).map((a) => a.id);
          return [
            pickable && (
              <input
                type="checkbox"
                aria-label="Seite auswählen"
                checked={
                  !!ids.length && ids.every((id) => selected.includes(id))
                }
                onChange={(e) =>
                  select(
                    e.target.checked
                      ? [...new Set([...selected, ...ids])]
                      : selected.filter((id) => !ids.includes(id)),
                  )
                }
              />
            ),
            "Name",
            "Betriebssystem",
            "Letzte Sicherung",
            "Aktionen",
          ];
        }}
        row={(group, i, page) => {
          const n = group.items.length;
          const expanded = expansion[group.host.id] ?? group.auto;
          const { rank, name, platform: icon } = group.section;
          const before = page[i - 1]?.section;
          const first =
            !before ||
            before.rank !== rank ||
            before.name !== name ||
            before.platform !== icon;
          return [
            first && (
              <tr className="section" key={"section " + group.host.id}>
                <th colSpan={5} scope="colgroup">
                  {icon ? <PlatformLabel name={icon} label={name} /> : name}
                </th>
              </tr>
            ),
            ...lines([group]).map((a) => (
              <tr
                className={
                  "system" +
                  (a.parentId ? " guest" : "") +
                  (chosen.length ? " picking" : "")
                }
                key={a.id}
                onClick={(e) => {
                  // Bedienelemente der Zeile und markierter Text gehen vor
                  const on = e.target as Element;
                  if (
                    on.closest("button, input, [popover]") ||
                    getSelection()?.toString()
                  )
                    return;
                  open({ name: "system", agent: a });
                }}
              >
                <td>
                  {pickable && (
                    <input
                      type="checkbox"
                      aria-label={a.hostname}
                      checked={selected.includes(a.id)}
                      onChange={(e) =>
                        select(
                          e.target.checked
                            ? [...selected, a.id]
                            : selected.filter((id) => id !== a.id),
                        )
                      }
                    />
                  )}
                </td>
                <td>
                  <div className="hostname">
                    <Presence a={a} />
                    <button onClick={() => open({ name: "system", agent: a })}>
                      {a.hostname}
                    </button>
                    {!a.online && <small>{presence(a)}</small>}
                    {a === group.host && n > 0 && (
                      <button
                        className="expand"
                        aria-label={"VMs von " + a.hostname}
                        aria-expanded={expanded}
                        onClick={() =>
                          toggle({ ...expansion, [a.id]: !expanded })
                        }
                      >
                        <ChevronRight />
                        {n} {n === 1 ? "VM" : "VMs"}
                      </button>
                    )}
                    {a.update_available && (
                      <span
                        className="tag"
                        title="Neue Agent-Version verfügbar"
                      >
                        Update
                      </span>
                    )}
                  </div>
                </td>
                <td>
                  <OperatingSystem agent={a} />
                </td>
                <td>
                  <LastBackup a={a} />
                </td>
                <td>
                  <Menu
                    label={"Aktionen " + a.hostname}
                    items={systemActions(app, a)}
                  />
                </td>
              </tr>
            )),
          ];
        }}
      />
    </section>
  );
}
const presence = (a: Agent) =>
  a.vmState
    ? (vmStates[a.vmState.toLowerCase()] ?? a.vmState)
    : a.online
      ? "Online"
      : a.parentId
        ? "Aus"
        : "Offline";
// Der Normalfall braucht keinen Text, nur Abweichungen werden ausgeschrieben
const Presence = ({ a }: { a: Agent }) => (
  <span
    className={"presence" + (a.online ? " on" : "")}
    title={presence(a)}
    {...(a.online
      ? { role: "img", "aria-label": presence(a) }
      : { "aria-hidden": true })}
  />
);
function LastBackup({ a }: { a: Agent }) {
  const { d } = useApp();
  const state = freshness(d, a);
  if (state === "never") return <State tone="bad">Noch nie</State>;
  if (!a.last_backup) return "–";
  const text = <span title={date(a.last_backup)}>{ago(a.last_backup)}</span>;
  return state === "late" ? <State tone="warn">{text}</State> : text;
}
const vmStates: Record<string, string> = {
  running: "Läuft",
  poweredon: "Läuft",
  off: "Aus",
  poweredoff: "Aus",
  stopped: "Aus",
  saved: "Gespeichert",
  paused: "Angehalten",
  suspended: "Angehalten",
};
const VmState = ({ a }: { a: Agent }) => (
  <State tone={a.online ? "ok" : "off"}>
    {vmStates[a.vmState!.toLowerCase()] ?? a.vmState}
  </State>
);
function Bulk({ list, clear }: { list: Agent[]; clear: () => void }) {
  const { act, can, open } = useApp();
  const updates = list.filter(updatable),
    backups = list.filter(imageable);
  return (
    <div className="bulk" role="region" aria-label="Auswahl">
      <b>{list.length} ausgewählt</b>
      {backups.length < list.length && (
        <small>VMware-Hosts werden übersprungen</small>
      )}
      {can("operator") && (
        <button
          disabled={!backups.length}
          onClick={() => open({ name: "backup", agents: backups })}
        >
          Sicherung starten
        </button>
      )}
      {can("admin") && (
        <>
          <button
            disabled={!backups.length}
            onClick={() => open({ name: "assign", agents: backups })}
          >
            Auftrag zuweisen
          </button>
          <button
            disabled={!updates.length}
            onClick={() =>
              open({
                name: "confirm",
                title: "Agents aktualisieren",
                text: `${updates.length} Agents aktualisieren? Sie starten dabei neu.`,
                label: "Aktualisieren",
                run: () => act.update(updates),
              })
            }
          >
            Agents aktualisieren
          </button>
        </>
      )}
      <button onClick={clear}>Auswahl aufheben</button>
    </div>
  );
}
export function SystemDetails({ agent }: { agent: Agent }) {
  const app = useApp();
  const { d, act, open, can } = app;
  const a = d.agents.find((x) => x.id === agent.id) ?? agent;
  const [detail, load] = useState<Detail>(),
    [error, fail] = useState("");
  useEffect(() => {
    let closed = false;
    act
      .detail(a)
      .then((x) => !closed && load(x))
      .catch((e: Error) => !closed && fail(e.message));
    return () => {
      closed = true;
    };
  }, [a.id]);
  const wait = error ? "–" : "Wird geladen …";
  const host = d.agents.find((h) => h.id === a.parentId);
  // Erfolgreiche Sicherungen stehen schon unter „Letzte Sicherungen“
  const events = detail?.jobs.filter(
    (j) => j.type !== "backup" || j.status !== "success",
  );
  return (
    <Modal side title={a.hostname}>
      <div className="summary">
        <Platform agent={a} />
        {a.vmState ? <VmState a={a} /> : <Online on={a.online} />}
        <Menu
          label={"Weitere Aktionen " + a.hostname}
          items={systemActions(app, a).slice(2)}
        />
      </div>
      {can("files") && (
        <div className="actions left">
          {can("operator") && (
            <button
              className="primary"
              disabled={!imageable(a)}
              onClick={() => open({ name: "backup", agents: [a] })}
            >
              Sicherung starten
            </button>
          )}
          <button onClick={() => open({ name: "restore", agent: a })}>
            Wiederherstellen
          </button>
        </div>
      )}
      {error && <Note tone="bad">{error}</Note>}
      <h4>Allgemein</h4>
      <Facts
        rows={[
          [
            "Betriebssystem",
            (a.os_version || a.os) && <OperatingSystem agent={a} />,
          ],
          ["IP-Adresse", a.ips?.join(", ")],
          !!host && ["Host", host.hostname],
          !!a.cluster_name && ["Cluster", a.cluster_name],
          !!a.group && ["Gruppe", a.group],
        ]}
      />
      <h4>Hardware</h4>
      <Facts
        rows={[
          ["Prozessor", detail ? (detail.cpu ?? "Nicht gemeldet") : wait],
          [
            "Arbeitsspeicher",
            detail
              ? detail.memory
                ? number(gigabytes(detail.memory), 0) + " GB"
                : "Nicht gemeldet"
              : wait,
          ],
          ...(detail?.disks.length
            ? detail.disks.map((x): [string, string] => [x.name, size(x.size)])
            : [
                ["Festplatten", detail ? "Nicht gemeldet" : wait] as [
                  string,
                  string,
                ],
              ]),
          !!detail?.firmware && ["Firmware", detail.firmware.toUpperCase()],
        ]}
      />
      {!a.parentId && (
        <>
          <h4>Agent</h4>
          <Facts
            rows={[
              ["Version", a.version],
              !!a.proxy_host && ["Gelesen über", a.proxy_host],
              [
                "Letzter Kontakt",
                a.last_seen ? date(a.last_seen) : a.online ? "Verbunden" : "",
              ],
              ["Angebunden seit", detail ? date(detail.enrolled) : wait],
              !!detail?.macs.length && ["MAC-Adressen", detail.macs.join(", ")],
            ]}
          />
        </>
      )}
      <h4>Sicherungsaufträge</h4>
      <p>
        {plansOf(d, a)
          .map((p) => p.name)
          .join(", ") || "Kein Auftrag zugewiesen"}
      </p>
      <h4>Letzte Sicherungen</h4>
      <ul className="rows">
        {detail?.snapshots.slice(0, 5).map((s) => (
          <li key={s.id}>
            <span>{date(s.time)}</span>
            <small>{size(s.bytes)}</small>
            {can("files") && (
              <button
                aria-label={"Wiederherstellen vom " + date(s.time)}
                onClick={() => open({ name: "restore", agent: a, snapshot: s })}
              >
                Öffnen
              </button>
            )}
          </li>
        ))}
        {detail && !detail.snapshots.length && <li>Noch keine Sicherung</li>}
        {!detail && <li>{wait}</li>}
      </ul>
      <h4>Ereignisse</h4>
      <ul className="rows">
        {events?.slice(0, 8).map((j) => (
          <li key={j.id}>
            <span>
              {title(j)}
              {a.parentId ? " · " + machine(j) : ""}
              <small>{date(j.finished || j.started || j.created)}</small>
            </span>
            <Status s={j.status} />
          </li>
        ))}
        {events && !events.length && <li>Keine Ereignisse</li>}
      </ul>
    </Modal>
  );
}
export function BackupDialog({ agents }: { agents?: Agent[] }) {
  const { d, act } = useApp();
  const list = d.agents.filter(imageable);
  const [id, pick] = useState(list[0]?.id ?? "");
  const [plan, choose] = useState(0);
  const chosen = agents ?? list.filter((a) => a.id === id);
  const plans = (chosen[0] ? plansOf(d, chosen[0]) : []).filter((p) =>
    chosen.every((a) => plansOf(d, a).includes(p)),
  );
  const current = plans.find((p) => p.id === plan);
  const offline = chosen.filter((a) => !a.online);
  return (
    <Modal title="Sicherung starten">
      <Form
        label="Sicherung starten"
        off={!chosen.length}
        submit={() => act.backup(chosen, current?.id ?? 0)}
      >
        {agents ? (
          <p>
            {agents.length === 1
              ? agents[0].hostname
              : agents.length + " Systeme ausgewählt"}
          </p>
        ) : (
          <Field label="System">
            <select
              value={id}
              onChange={(e) => {
                pick(e.target.value);
                choose(0);
              }}
            >
              {list.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.hostname}
                </option>
              ))}
            </select>
          </Field>
        )}
        <Field
          label="Einstellungen"
          hint={
            current
              ? chosen.some((a) => a.parentId) &&
                "Sichert alle VMs dieses Auftrags auf demselben Host."
              : "Eine einmalige Sicherung bleibt erhalten, bis du sie löschst."
          }
        >
          <select value={plan} onChange={(e) => choose(+e.target.value)}>
            <option value={0}>Einmalige Vollsicherung</option>
            {plans.map((p) => (
              <option key={p.id} value={p.id}>
                Wie im Auftrag „{p.name}“
              </option>
            ))}
          </select>
        </Field>
        <Facts
          rows={[["Speicherziel", storeOf(d, current?.storage_id)?.name]]}
        />
        {offline.length > 0 && (
          <Note tone="warn">
            {offline.length === 1
              ? offline[0].hostname + " ist offline."
              : offline.length + " Systeme sind offline."}{" "}
            Die Sicherung startet, sobald der Agent wieder erreichbar ist.
          </Note>
        )}
      </Form>
    </Modal>
  );
}
export function AssignDialog({ agents }: { agents: Agent[] }) {
  const { d, act, open } = useApp();
  // VMs lassen sich nur Vollbackup-Aufträgen zuordnen
  const plans = d.plans.filter(({ plan }) => plan.kind === "image");
  return (
    <Modal title="Sicherungsauftrag zuweisen">
      <Form
        label="Zuweisen"
        off={!plans.length}
        extra={
          <button type="button" onClick={() => open({ name: "plan", agents })}>
            Neuer Auftrag
          </button>
        }
        submit={async (f) => {
          const plan = plans.find((p) => String(p.plan.id) === f.plan)!.plan;
          await act.savePlan({
            ...plan,
            targets: [
              ...new Set([...(plan.targets ?? []), ...agents.map(targetOf)]),
            ],
          });
          return (
            (agents.length === 1
              ? agents[0].hostname
              : agents.length + " Systeme") + " zugewiesen"
          );
        }}
      >
        <p>
          {agents.length === 1
            ? agents[0].hostname
            : agents.length + " Systeme ausgewählt"}
        </p>
        {plans.length ? (
          <Field label="Auftrag">
            <select name="plan">
              {plans.map(({ plan }) => (
                <option key={plan.id} value={plan.id}>
                  {plan.name}
                </option>
              ))}
            </select>
          </Field>
        ) : (
          <Note>Noch kein Auftrag für Vollbackups vorhanden.</Note>
        )}
      </Form>
    </Modal>
  );
}
export function EditDialog({ agent: a }: { agent: Agent }) {
  const { d, act } = useApp();
  const groups = [...new Set(d.agents.map((x) => x.group).filter(Boolean))];
  return (
    <Modal title={a.hostname + " bearbeiten"}>
      <Form
        label="Speichern"
        submit={(f) => act.edit(a, f.group, f.machine_type)}
      >
        <Field label="Geräteart">
          <select name="machine_type" defaultValue={a.machine_type ?? ""}>
            <option value="">Automatisch erkennen</option>
            <option value="server">Server</option>
            <option value="pc">PC</option>
            <option value="vm">VM</option>
          </select>
        </Field>
        <Field
          label="Gruppe"
          hint="Aufträge können ganze Gruppen sichern. Leer = keine Gruppe."
        >
          <input
            name="group"
            list="groups"
            maxLength={80}
            defaultValue={a.group}
          />
        </Field>
        <datalist id="groups">
          {groups.map((g) => (
            <option key={g} value={g} />
          ))}
        </datalist>
      </Form>
    </Modal>
  );
}
export function RemoveDialog({ agent: a }: { agent: Agent }) {
  const { d, act } = useApp();
  const guests = d.agents.filter((x) => x.parentId === a.id).length,
    approval = d.user.delete_approval;
  // Ein Agent lässt sich nur deinstallieren, solange er erreichbar ist
  const [uninstall, pick] = useState(a.online && !a.parentId),
    [drop, choose] = useState(false);
  return (
    <Modal title={a.hostname + " entfernen"}>
      <Form
        danger
        label="Entfernen"
        submit={() => act.remove(a, uninstall, drop && !uninstall)}
      >
        {!a.parentId && (
          <div className="grid">
            <Choice
              on={uninstall}
              title={a.proxy ? "Verbindung trennen" : "Agent deinstallieren"}
              hint="Sicherungen bleiben erhalten"
              off={!a.online && !a.proxy && "System ist offline"}
              pick={() => pick(true)}
            />
            <Choice
              on={!uninstall}
              title="Nur den Eintrag löschen"
              hint="Ein installierter Agent bleibt auf dem System"
              pick={() => pick(false)}
            />
          </div>
        )}
        {!uninstall && (
          <Check checked={drop} onChange={(e) => choose(e.target.checked)}>
            {approval
              ? "Auch das Löschen aller Sicherungen dieses Systems beantragen"
              : "Auch alle Sicherungen dieses Systems löschen"}
          </Check>
        )}
        {guests > 0 && (
          <Note tone="warn">
            {guests} VMs dieses Hosts verschwinden ebenfalls aus der Liste.
          </Note>
        )}
        {drop && !uninstall && (
          <Note tone="warn">
            {approval
              ? "Das System verschwindet sofort, die Sicherungen erst nach der Freigabe durch einen zweiten Administrator."
              : `Die Sicherungen von ${a.hostname} lassen sich danach nicht wiederherstellen.`}
          </Note>
        )}
      </Form>
    </Modal>
  );
}
