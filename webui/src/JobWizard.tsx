import { useState } from "react";
import { server } from "./api";
import { useApp, useRun } from "./app";
import {
  kinds,
  share,
  warnAt,
  size,
  storeOf,
  targetOf,
  type Agent,
  type Plan,
  type PlanExtra,
  type PlanRow,
} from "./model";
import { build, describe, parse, weekdays, type Mode } from "./schedule";
import { platformName } from "./Platform";
import Paths from "./Explorer";
import { imageable } from "./inventory";
import { Bar, Check, Choice, Facts, Field, Modal, Note, Steps } from "./ui";

const names = [
  "Systeme",
  "Speicherziel",
  "Zeitplan",
  "Aufbewahrung",
  "Erweitert",
  "Übersicht",
  "Ordner",
];
const fresh: Plan = {
  id: 0,
  name: "",
  kind: "image",
  schedule: "0 22 * * *",
  paths: [],
  excludes: [],
  skip_volumes: [],
  keep_last: 7,
  keep_daily: 0,
  keep_weekly: 0,
  keep_monthly: 0,
  bandwidth_kbps: 0,
  use_snapshot: true,
  enabled: true,
  storage_id: 0,
  targets: [],
};
export function keeps(p: Plan) {
  const parts = [
    p.keep_last && p.keep_last + " letzte",
    p.keep_daily && p.keep_daily + " tägliche",
    p.keep_weekly && p.keep_weekly + " wöchentliche",
    p.keep_monthly && p.keep_monthly + " monatliche",
    p.extra?.keep_yearly && p.extra.keep_yearly + " jährliche",
  ].filter(Boolean);
  return parts.join(", ") || "Alle behalten";
}
export function starts(p: Plan, rows: PlanRow[] = []) {
  if (p.extra?.once)
    return (
      "Einmalig, " +
      new Date(p.extra.once).toLocaleString("de-DE", {
        dateStyle: "short",
        timeStyle: "short",
      })
    );
  if (p.extra?.after)
    return (
      "Nach " +
      (rows.find((r) => r.plan.id === p.extra!.after)?.plan.name ?? "Auftrag")
    );
  return describe(p.schedule);
}
const modes: [Mode, string][] = [
  ["manual", "Manuell"],
  ["once", "Einmalig"],
  ["hourly", "Stündlich"],
  ["daily", "Täglich"],
  ["weekly", "Wöchentlich"],
  ["monthly", "Monatlich"],
  ["after", "Nach einem anderen Auftrag"],
];
export default function JobWizard({
  row,
  agents: given,
}: {
  row?: PlanRow;
  agents?: Agent[];
}) {
  const { d, act, close } = useApp();
  const { busy, error, run } = useRun();
  // Nicht angezeigte Felder bleiben über die Kopie des Auftrags erhalten
  const [p, set] = useState<Plan>(() =>
    row
      ? row.plan
      : { ...fresh, targets: given?.filter(imageable).map(targetOf) ?? [] },
  );
  // Ordner nur, wenn der Auftrag einzelne Ordner sichert
  const pages = p.kind === "files" ? [0, 6, 1, 2, 3, 4, 5] : [0, 1, 2, 3, 4, 5];
  const [at, next] = useState(0),
    step = pages[at],
    [plan, time] = useState(() => {
      const s = parse(p.schedule);
      return {
        ...s,
        mode: p.extra?.once ? "once" : p.extra?.after ? "after" : s.mode,
      } as typeof s;
    }),
    [gfs, choose] = useState(
      () => p.keep_daily + p.keep_weekly + p.keep_monthly > 0,
    ),
    [transfer, move] = useState(true);
  const edit = (v: Partial<Plan>) => set((old) => ({ ...old, ...v }));
  const more = (v: PlanExtra) =>
    set((old) => ({ ...old, extra: { ...old.extra, ...v } }));
  // Durchsuchen lässt sich, wo ein Agent läuft
  const systems = d.agents.filter(
    (a) =>
      !a.parentId &&
      !a.proxy &&
      !a.imported &&
      p.targets?.some(
        (t) => t === "all" || t === targetOf(a) || t === "group:" + a.group,
      ),
  );
  const others = d.plans.filter((x) => x.plan.id !== p.id);
  const moved =
    !!row &&
    storeOf(d, row.plan.storage_id)?.id !== storeOf(d, p.storage_id)?.id;
  const complete: Plan = {
    ...p,
    name: p.name.trim(),
    schedule: build(plan),
    ...(gfs ? {} : { keep_daily: 0, keep_weekly: 0, keep_monthly: 0 }),
    extra: {
      ...p.extra,
      once: plan.mode === "once" ? p.extra?.once : undefined,
      after:
        plan.mode === "after"
          ? (p.extra?.after ?? others[0]?.plan.id)
          : undefined,
      keep_yearly: gfs ? p.extra?.keep_yearly : undefined,
    },
  };
  const all = keeps(complete) === "Alle behalten";
  const problem = [
    !p.name.trim()
      ? "Bitte einen Namen angeben."
      : !p.targets?.length
        ? "Bitte mindestens ein System auswählen."
        : "",
    storeOf(d, p.storage_id) ? "" : "Bitte ein Speicherziel auswählen.",
    plan.mode === "weekly" && !plan.days.length
      ? "Bitte mindestens einen Wochentag auswählen."
      : plan.mode === "once" && !p.extra?.once
        ? "Bitte einen Zeitpunkt angeben."
        : plan.mode === "after" && !others.length
          ? "Es gibt noch keinen anderen Auftrag."
          : !/^\d\d:\d\d$/.test(plan.time)
            ? "Bitte eine Uhrzeit angeben."
            : "",
    "",
    "",
    "",
    p.paths?.length ? "" : "Bitte mindestens einen Ordner auswählen.",
  ][step];
  return (
    <Modal wide title={row ? "Auftrag bearbeiten" : "Auftrag erstellen"}>
      <Steps names={pages.map((n) => names[n])} step={at} />
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (problem) return;
          if (at < pages.length - 1) next(at + 1);
          else void run(() => act.savePlan(complete, moved && transfer), close);
        }}
      >
        <div className="step">
          {step === 0 && (
            <>
              <Field label="Name des Auftrags">
                <input
                  autoFocus
                  required
                  maxLength={80}
                  value={p.name}
                  placeholder="Nachtsicherung"
                  onChange={(e) => edit({ name: e.target.value })}
                />
              </Field>
              {!row && (
                <div className="grid">
                  <Choice
                    on={p.kind === "image"}
                    title="Ganze Systeme und VMs"
                    hint="Lassen sich komplett wiederherstellen, auch einzelne Dateien"
                    pick={() => edit({ kind: "image", paths: [] })}
                  />
                  <Choice
                    on={p.kind === "files"}
                    title="Einzelne Ordner"
                    hint="Nur bestimmte Ordner oder Dateien"
                    pick={() =>
                      edit({
                        kind: "files",
                        // VMs lassen sich nur ganz sichern
                        targets: p.targets?.filter((t) => !t.startsWith("vm:")),
                      })
                    }
                  />
                </div>
              )}
              {p.kind === "vm" && (
                <Note>
                  {"Sicherung der VMs auf den ausgewählten Hosts" +
                    (p.paths?.length ? ": " + p.paths.join(", ") : "")}
                </Note>
              )}
              <Picker
                kind={p.kind}
                targets={p.targets ?? []}
                change={(targets) => edit({ targets })}
              />
            </>
          )}
          {step === 6 && (
            <>
              <Paths
                value={p.paths ?? []}
                change={(paths) => edit({ paths })}
                systems={systems}
                placeholder="Oder Pfad eintippen"
              />
              {(p.targets?.length ?? 0) > 1 && (
                <small>
                  Die Ordner gelten für alle ausgewählten Systeme. Fehlt einer,
                  steht das in der Meldung der Sicherung.
                </small>
              )}
            </>
          )}
          {step === 1 && (
            <>
              <div className="grid">
                {d.stores.map((s) => (
                  <Choice
                    key={s.id}
                    on={storeOf(d, p.storage_id)?.id === s.id}
                    title={s.name}
                    off={!s.online && "Offline"}
                    hint={
                      <>
                        <Bar value={share(s) ?? 0} warn={warnAt(s)} />
                        {size(s.free)} von {size(s.total)} frei
                      </>
                    }
                    pick={() => edit({ storage_id: s.id })}
                  />
                ))}
              </div>
              {moved && (
                <Check
                  checked={transfer}
                  onChange={(e) => move(e.target.checked)}
                >
                  Vorhandene Sicherungen auf das neue Ziel verschieben
                </Check>
              )}
            </>
          )}
          {step === 2 && (
            <>
              <Field label="Start">
                <select
                  value={plan.mode}
                  onChange={(e) =>
                    time({ ...plan, mode: e.target.value as Mode })
                  }
                >
                  {modes.map(([key, name]) => (
                    <option
                      key={key}
                      value={key}
                      disabled={server && (key === "once" || key === "after")}
                    >
                      {name}
                      {server && (key === "once" || key === "after")
                        ? " (noch nicht verfügbar)"
                        : ""}
                    </option>
                  ))}
                  {plan.mode === "cron" && (
                    <option value="cron">Eigener Zeitplan</option>
                  )}
                </select>
              </Field>
              {plan.mode === "cron" && (
                <Field
                  label="Cron-Ausdruck"
                  hint="Minute Stunde Tag Monat Wochentag"
                >
                  <input
                    required
                    value={plan.cron}
                    onChange={(e) => time({ ...plan, cron: e.target.value })}
                  />
                </Field>
              )}
              {plan.mode === "hourly" && (
                <Field label="Minute">
                  <input
                    type="number"
                    min={0}
                    max={59}
                    required
                    value={+plan.time.slice(3)}
                    onChange={(e) =>
                      time({
                        ...plan,
                        time: "00:" + e.target.value.padStart(2, "0").slice(-2),
                      })
                    }
                  />
                </Field>
              )}
              {plan.mode === "weekly" && (
                <fieldset>
                  <legend>Wochentage</legend>
                  <div className="days">
                    {[1, 2, 3, 4, 5, 6, 0].map((n) => (
                      <button
                        type="button"
                        key={n}
                        aria-pressed={plan.days.includes(n)}
                        onClick={() =>
                          time({
                            ...plan,
                            days: plan.days.includes(n)
                              ? plan.days.filter((x) => x !== n)
                              : [...plan.days, n],
                          })
                        }
                      >
                        {weekdays[n]}
                      </button>
                    ))}
                  </div>
                </fieldset>
              )}
              {plan.mode === "monthly" && (
                <Field
                  label="Tag im Monat"
                  hint={
                    plan.day > 28 &&
                    "In kürzeren Monaten ohne diesen Tag startet der Auftrag nicht."
                  }
                >
                  <input
                    type="number"
                    min={1}
                    max={31}
                    required
                    value={plan.day}
                    onChange={(e) => time({ ...plan, day: +e.target.value })}
                  />
                </Field>
              )}
              {["daily", "weekly", "monthly"].includes(plan.mode) && (
                <Field
                  label="Uhrzeit"
                  hint={d.zone && "Serverzeit (" + d.zone + ")"}
                >
                  <input
                    type="time"
                    required
                    value={plan.time}
                    onChange={(e) => time({ ...plan, time: e.target.value })}
                  />
                </Field>
              )}
              {plan.mode === "once" && (
                <Field label="Zeitpunkt">
                  <input
                    type="datetime-local"
                    required
                    value={p.extra?.once ?? ""}
                    onChange={(e) => more({ once: e.target.value })}
                  />
                </Field>
              )}
              {plan.mode === "after" && (
                <>
                  <Field label="Vorheriger Auftrag">
                    <select
                      value={p.extra?.after ?? others[0]?.plan.id}
                      onChange={(e) => more({ after: +e.target.value })}
                    >
                      {others.map(({ plan }) => (
                        <option key={plan.id} value={plan.id}>
                          {plan.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Check
                    checked={!p.extra?.always}
                    onChange={(e) => more({ always: !e.target.checked })}
                  >
                    Nur nach erfolgreichem Abschluss starten
                  </Check>
                </>
              )}
              <Check
                checked={p.enabled}
                onChange={(e) => edit({ enabled: e.target.checked })}
              >
                Zeitplan aktiv
              </Check>
            </>
          )}
          {step === 3 && (
            <>
              <div className="grid">
                <Choice
                  on={!gfs}
                  title="Letzte Sicherungen"
                  hint="Feste Anzahl, ältere werden gelöscht"
                  pick={() => {
                    choose(false);
                    if (!p.keep_last) edit({ keep_last: 7 });
                  }}
                />
                <Choice
                  on={gfs}
                  title="GFS-Prinzip"
                  hint="Tägliche, wöchentliche und monatliche Stände"
                  pick={() => {
                    choose(true);
                    if (!(p.keep_daily + p.keep_weekly + p.keep_monthly))
                      edit({
                        keep_last: 0,
                        keep_daily: 7,
                        keep_weekly: 4,
                        keep_monthly: 12,
                      });
                  }}
                />
              </div>
              <div className="grid four">
                <Amount
                  label="Letzte"
                  value={p.keep_last}
                  set={(keep_last) => edit({ keep_last })}
                />
                {gfs && (
                  <>
                    <Amount
                      label="Tägliche"
                      value={p.keep_daily}
                      set={(keep_daily) => edit({ keep_daily })}
                    />
                    <Amount
                      label="Wöchentliche"
                      value={p.keep_weekly}
                      set={(keep_weekly) => edit({ keep_weekly })}
                    />
                    <Amount
                      label="Monatliche"
                      value={p.keep_monthly}
                      set={(keep_monthly) => edit({ keep_monthly })}
                    />
                    {!server && (
                      <Amount
                        label="Jährliche"
                        value={p.extra?.keep_yearly ?? 0}
                        set={(keep_yearly) => more({ keep_yearly })}
                      />
                    )}
                  </>
                )}
              </div>
              {all ? (
                <Note tone="warn">
                  Ohne Anzahl bleiben alle Sicherungen erhalten. Der Speicher
                  füllt sich fortlaufend.
                </Note>
              ) : (
                server &&
                gfs && (
                  <p>
                    Jährliche Stände kann der Server noch nicht aufbewahren.
                  </p>
                )
              )}
            </>
          )}
          {step === 4 && (
            <>
              <Field
                label="Bandbreite je System (Mbit/s)"
                hint="0 = unbegrenzt"
              >
                <input
                  type="number"
                  min={0}
                  value={Math.round((p.bandwidth_kbps * 8.192) / 1000)}
                  onChange={(e) =>
                    edit({
                      bandwidth_kbps: Math.round(
                        (+e.target.value * 1000) / 8.192,
                      ),
                    })
                  }
                />
              </Field>
              <Check
                checked={p.use_snapshot}
                onChange={(e) => edit({ use_snapshot: e.target.checked })}
              >
                Momentaufnahme des Datenträgers verwenden (empfohlen)
              </Check>
              {p.kind !== "vm" && (
                <fieldset>
                  <legend>Laufwerke, Ordner und Dateien auslassen</legend>
                  <Paths
                    exclude
                    value={[...(p.skip_volumes ?? []), ...(p.excludes ?? [])]}
                    change={(list) => {
                      const volumes = p.skip_volumes ?? [];
                      edit({
                        skip_volumes:
                          p.skip_volumes &&
                          volumes.filter((x) => list.includes(x)),
                        excludes: list.filter((x) => !volumes.includes(x)),
                      });
                    }}
                    systems={systems}
                    roots={p.kind === "files" ? (p.paths ?? []) : undefined}
                    placeholder="Oder eintippen, z. B. *.iso"
                  />
                </fieldset>
              )}
              <p>Komprimierung und Verschlüsselung sind immer aktiv.</p>
              {server ? (
                <Note>
                  Prüfung direkt nach der Sicherung, eigene Benachrichtigungen,
                  Skripte und Sicherungszeitfenster sind im Server noch nicht
                  verfügbar.
                </Note>
              ) : (
                <>
                  <Check
                    checked={!!p.extra?.verify}
                    onChange={(e) => more({ verify: e.target.checked })}
                  >
                    Integrität nach der Sicherung prüfen
                  </Check>
                  <Field label="Benachrichtigung">
                    <select
                      value={p.extra?.notify ?? "failure"}
                      onChange={(e) =>
                        more({ notify: e.target.value as PlanExtra["notify"] })
                      }
                    >
                      <option value="failure">Nur bei Fehlern</option>
                      <option value="always">Bei Erfolg und Fehlern</option>
                      <option value="never">Keine</option>
                    </select>
                  </Field>
                  <div className="grid">
                    <Field label="Skript vor der Sicherung">
                      <input
                        value={p.extra?.before ?? ""}
                        placeholder="/opt/skripte/vorher.sh"
                        onChange={(e) => more({ before: e.target.value })}
                      />
                    </Field>
                    <Field label="Skript nach der Sicherung">
                      <input
                        value={p.extra?.behind ?? ""}
                        placeholder="/opt/skripte/danach.sh"
                        onChange={(e) => more({ behind: e.target.value })}
                      />
                    </Field>
                    <Field label="Zeitfenster von">
                      <input
                        type="time"
                        value={p.extra?.from ?? ""}
                        onChange={(e) => more({ from: e.target.value })}
                      />
                    </Field>
                    <Field label="Zeitfenster bis">
                      <input
                        type="time"
                        value={p.extra?.until ?? ""}
                        onChange={(e) => more({ until: e.target.value })}
                      />
                    </Field>
                  </div>
                </>
              )}
            </>
          )}
          {step === 5 && (
            <Facts
              rows={[
                ["Name", complete.name],
                ["Art", kinds[p.kind] ?? p.kind],
                p.kind === "files" && ["Ordner", p.paths?.join(", ")],
                ["Systeme", summary(d.agents, p.targets ?? [])],
                ["Speicherziel", storeOf(d, p.storage_id)?.name],
                ["Start", starts(complete, d.plans)],
                !p.enabled && ["Zeitplan", "Angehalten"],
                ["Aufbewahrung", keeps(complete)],
                p.bandwidth_kbps > 0 && [
                  "Bandbreite",
                  Math.round((p.bandwidth_kbps * 8.192) / 1000) + " Mbit/s",
                ],
                moved &&
                  transfer && ["Vorhandene Sicherungen", "Werden verschoben"],
              ]}
            />
          )}
        </div>
        {error && <Note tone="bad">{error}</Note>}
        <div className="actions">
          {problem && <small>{problem}</small>}
          {at > 0 && (
            <button type="button" onClick={() => next(at - 1)}>
              Zurück
            </button>
          )}
          <button className="primary" disabled={!!problem || busy}>
            {at < pages.length - 1
              ? "Weiter"
              : busy
                ? "Bitte warten …"
                : row
                  ? "Änderungen speichern"
                  : "Auftrag anlegen"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
function Amount({
  label,
  value,
  set,
}: {
  label: string;
  value: number;
  set: (n: number) => void;
}) {
  return (
    <Field label={label}>
      <input
        type="number"
        min={0}
        max={999}
        value={value}
        onChange={(e) => set(Math.max(0, Math.floor(+e.target.value) || 0))}
      />
    </Field>
  );
}
function label(agents: Agent[], t: string) {
  if (t === "all") return "Alle Systeme";
  if (t.startsWith("group:")) return "Gruppe " + t.slice(6);
  if (t.endsWith(":*"))
    return (
      "Alle VMs auf " +
      (agents.find((a) => a.id === t.slice(3, -2))?.hostname ?? "?")
    );
  return (
    agents.find((a) => targetOf(a) === t)?.hostname ?? "Nicht mehr vorhanden"
  );
}
const summary = (agents: Agent[], targets: string[]) =>
  targets
    .slice(0, 4)
    .map((t) => label(agents, t))
    .join(", ") +
  (targets.length > 4 ? " und " + (targets.length - 4) + " weitere" : "");
function Picker({
  kind,
  targets,
  change,
}: {
  kind: string;
  targets: string[];
  change: (t: string[]) => void;
}) {
  const { d } = useApp();
  const [q, query] = useState("");
  const term = q.trim().toLowerCase();
  const list = d.agents.filter(
    (a) =>
      (kind === "image" ? true : !a.parentId) &&
      (kind !== "vm" || a.hypervisor) &&
      (a.hostname + " " + platformName(a) + " " + (a.group ?? ""))
        .toLowerCase()
        .includes(term),
  );
  const known = new Set(d.agents.map(targetOf));
  // Gruppen, „Alle“ und verschwundene Systeme bleiben sichtbar und abwählbar
  const special = targets.filter((t) => !known.has(t));
  const flip = (t: string) =>
    change(
      targets.includes(t) ? targets.filter((x) => x !== t) : [...targets, t],
    );
  const covered = (a: Agent) =>
    !!a.parentId && targets.includes("vm:" + a.parentId + ":*");
  const open = list.filter((a) => imageable(a) && !covered(a)).map(targetOf);
  const every = open.length > 0 && open.every((t) => targets.includes(t));
  return (
    <>
      <div className="tools">
        <input
          type="search"
          aria-label="Systeme suchen"
          placeholder="Systeme suchen …"
          value={q}
          onChange={(e) => query(e.target.value)}
        />
        <button
          type="button"
          disabled={!open.length}
          onClick={() =>
            change(
              every
                ? targets.filter((t) => !open.includes(t))
                : [...new Set([...targets, ...open])],
            )
          }
        >
          {every ? "Treffer abwählen" : "Alle Treffer auswählen"}
        </button>
        <small>{targets.length} ausgewählt</small>
      </div>
      {special.length > 0 && (
        <div className="chips">
          {special.map((t) => (
            <button
              type="button"
              key={t}
              title="Auswahl entfernen"
              onClick={() => flip(t)}
            >
              {label(d.agents, t)} ×
            </button>
          ))}
        </div>
      )}
      <div className="picker">
        {list.map((a) => (
          <div key={a.id} className={a.parentId ? "sub" : undefined}>
            <Check
              checked={covered(a) || targets.includes(targetOf(a))}
              disabled={covered(a) || (!imageable(a) && kind !== "vm")}
              onChange={() => flip(targetOf(a))}
            >
              {a.hostname}
              <small>{platformName(a)}</small>
            </Check>
            {kind === "image" && a.hypervisor && (
              <Check
                checked={targets.includes("vm:" + a.id + ":*")}
                onChange={() => flip("vm:" + a.id + ":*")}
              >
                Alle VMs, auch künftige
              </Check>
            )}
          </div>
        ))}
        {!list.length && <p>Keine Treffer.</p>}
      </div>
    </>
  );
}
