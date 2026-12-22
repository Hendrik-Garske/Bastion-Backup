import { useState, type ReactNode } from "react";
import { Download, Trash2 } from "lucide-react";
import { allowed, server } from "./api";
import Load from "./Load";
import { useApp, useRun } from "./app";
import {
  csv,
  date,
  machine,
  now,
  number,
  roles,
  size,
  title,
  type Audit,
  type Certificate,
  type Request,
} from "./model";
import {
  Check,
  Facts,
  Field,
  Form,
  List,
  Menu,
  Missing,
  Modal,
  Note,
  State,
  Tabs,
  Two,
} from "./ui";

export const adminTabs = [
  "Allgemein",
  "Auslastung",
  "Benutzer",
  "Freigaben",
  "Protokolle",
  "Benachrichtigungen",
  "Netzwerk",
  "Zertifikate",
  "Updates und Wartung",
];
export default function Admin({
  tab,
  system,
}: {
  tab: string;
  system: () => void;
}) {
  const { go, can } = useApp();
  const tabs = can("admin") ? adminTabs : adminTabs.slice(0, 2);
  const Page =
    {
      Auslastung: Usage,
      Benutzer: Users,
      Freigaben: Requests,
      Protokolle: Logs,
      Benachrichtigungen: Mail,
      Netzwerk: Network,
      Zertifikate: Certificates,
      "Updates und Wartung": Maintenance,
    }[tabs.includes(tab) ? tab : ""] ?? null;
  return (
    <section className="panel list">
      <h2>Verwaltung</h2>
      <Tabs
        tabs={tabs}
        tab={Page ? tab : tabs[0]}
        go={(t) => go("Verwaltung", t)}
      />
      {Page ? <Page key={tab} /> : <General system={system} />}
    </section>
  );
}
type Setting = {
  key: string;
  label: string;
  hint?: string;
  type?: "text" | "number" | "time" | "email" | "check" | "password" | "mbit";
  fallback?: string;
  min?: number;
  max?: number;
};
// Sendet nur geänderte Werte, damit andere Einstellungen unberührt bleiben
function Settings({
  fields,
  extra,
  label = "Speichern",
  ask,
}: {
  fields: Setting[];
  extra?: ReactNode;
  label?: string;
  ask?: string;
}) {
  const { d, act, open } = useApp();
  const { busy, error, run } = useRun();
  const [draft, edit] = useState<Record<string, string>>({});
  if (!d.settings) return <p>Wird geladen …</p>;
  const shown = (f: Setting) => {
    const v = d.settings![f.key] || f.fallback || "";
    return f.type === "mbit" ? String(Math.round((+v * 8.192) / 1000)) : v;
  };
  const changed = fields.filter(
    (f) => draft[f.key] !== undefined && draft[f.key] !== shown(f),
  );
  const store = () =>
    act.settings(
      Object.fromEntries(
        changed.map((f) => [
          f.key,
          f.type === "mbit"
            ? String(Math.round((+draft[f.key] * 1000) / 8.192))
            : draft[f.key].trim(),
        ]),
      ),
    );
  return (
    <form
      className="settings"
      onSubmit={(e) => {
        e.preventDefault();
        if (ask)
          open({
            name: "confirm",
            title: label,
            text: ask,
            label,
            run: async () => {
              const text = await store();
              edit({});
              return text;
            },
          });
        else void run(store, () => edit({}));
      }}
    >
      <div className="grid">
        {fields.map((f) => {
          const value = draft[f.key] ?? shown(f);
          const set = (v: string) => edit({ ...draft, [f.key]: v });
          return f.type === "check" ? (
            <Check
              key={f.key}
              checked={value === "1"}
              onChange={(e) => set(e.target.checked ? "1" : "0")}
            >
              {f.label}
            </Check>
          ) : (
            <Field key={f.key} label={f.label} hint={f.hint}>
              <input
                type={f.type === "mbit" ? "number" : (f.type ?? "text")}
                min={f.min ?? 0}
                max={f.max}
                value={value}
                autoComplete={f.type === "password" ? "new-password" : "off"}
                onChange={(e) => set(e.target.value)}
              />
            </Field>
          );
        })}
      </div>
      {error && <Note tone="bad">{error}</Note>}
      <div className="actions left">
        <button className="primary" disabled={!changed.length || busy}>
          {label}
        </button>
        {extra}
      </div>
    </form>
  );
}
function Work({
  label,
  run: action,
  disabled,
}: {
  label: string;
  run: () => Promise<string | void>;
  disabled?: boolean;
}) {
  const { notify } = useApp();
  const { busy, run } = useRun();
  return (
    <button
      type="button"
      disabled={busy || disabled}
      onClick={() =>
        void run(async () => {
          try {
            return await action();
          } catch (e) {
            notify((e as Error).message);
          }
        })
      }
    >
      {busy ? "Bitte warten …" : label}
    </button>
  );
}
const Block = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="block">
    <h3>{title}</h3>
    {children}
  </section>
);
function General({ system }: { system: () => void }) {
  const { d, can } = useApp();
  return (
    <div className="scroll blocks">
      <Block title="Server">
        <Facts
          rows={[
            ["Name", d.summary.server_name ?? "Backup-Server"],
            ["Version", d.user.version],
            ["Betriebsart", server ? "Server" : "Vorschau mit Beispieldaten"],
          ]}
        />
      </Block>
      {can("admin") && (
        <Block title="Betrieb">
          <Settings
            fields={[
              {
                key: "public_url",
                label: "Adresse für Agenten",
                hint: "Darüber verbinden sich neue Systeme.",
              },
              {
                key: "max_parallel_backups",
                label: "Gleichzeitige Sicherungen",
                type: "number",
                min: 1,
                fallback: "10",
              },
              {
                key: "bandwidth_kbps",
                label: "Bandbreite je System (Mbit/s)",
                type: "mbit",
                hint: "0 = unbegrenzt",
                fallback: "0",
              },
              {
                key: "backup_retries",
                label: "Wiederholungen nach Fehlern",
                type: "number",
                max: 3,
                fallback: "1",
              },
              {
                key: "queue_expire_hours",
                label: "Wartende Vorgänge verwerfen nach (Stunden)",
                type: "number",
                fallback: "24",
              },
              {
                key: "keep_audit_days",
                label: "Protokolle aufbewahren (Tage)",
                type: "number",
                fallback: "730",
              },
              ...(can("super")
                ? [
                    {
                      key: "session_idle_minutes",
                      label: "Abmelden ohne Eingabe nach (Minuten)",
                      hint: "0 = erst nach zwölf Stunden",
                      type: "number" as const,
                      max: 720,
                      fallback: "30",
                    },
                  ]
                : []),
            ]}
          />
        </Block>
      )}
      {can("admin") && (
        <Block title="Ausnahmen und Fristen">
          <Settings
            fields={[
              {
                key: "job_stall_minutes",
                label: "Abbruch, wenn ein System nichts mehr meldet (Minuten)",
                hint: "0 = nie",
                type: "number",
                fallback: "30",
              },
              {
                key: "skip_offline_days",
                label: "Systeme überspringen, die offline sind seit (Tage)",
                hint: "Gilt für Aufträge mit Gruppen oder allen Systemen. 0 = nie",
                type: "number",
                fallback: "30",
              },
              {
                key: "keep_jobs_days",
                label: "Beendete Vorgänge aufbewahren (Tage)",
                hint: "0 = immer",
                type: "number",
                fallback: "180",
              },
              {
                key: "rollout_retry_minutes",
                label: "Agent-Verteilung wiederholen alle (Minuten)",
                type: "number",
                fallback: "15",
              },
              {
                key: "rollout_retry_hours",
                label: "Agent-Verteilung wiederholen bis zu (Stunden)",
                hint: "0 = nicht wiederholen",
                type: "number",
                fallback: "24",
              },
            ]}
          />
        </Block>
      )}
      <Block title="Darstellung">
        <div className="actions left">
          <button onClick={system}>
            Farbschema des Betriebssystems übernehmen
          </button>
        </div>
      </Block>
    </div>
  );
}
const Usage = () => (
  <div className="scroll blocks">
    <Block title="CPU, Arbeitsspeicher und Netzwerk der letzten Stunde">
      <Load />
    </Block>
  </div>
);
function Users() {
  const { d, act, open, can } = useApp();
  const boss = can("super");
  const last =
    (d.users ?? []).filter((u) => u.role === "super" && !u.source).length < 2;
  return (
    <>
      <List
        heads={["Name", "Rolle", "Anmeldung", "Angelegt", "Aktionen"]}
        find={(q) =>
          (d.users ?? []).filter((u) => u.name.toLowerCase().includes(q))
        }
        tools={
          <>
            {boss && (
              <button onClick={() => open({ name: "directory" })}>
                Active Directory
              </button>
            )}
            <button className="primary" onClick={() => open({ name: "user" })}>
              Benutzer anlegen
            </button>
          </>
        }
        row={(u) => (
          <tr key={u.id}>
            <td>
              <b>{u.name}</b>
            </td>
            <td>{roles[u.role] ?? u.role}</td>
            <td>{u.source === "ad" ? "Active Directory" : "Lokal"}</td>
            <td>{date(u.created)}</td>
            <td>
              <Menu
                label={"Aktionen " + u.name}
                items={[
                  {
                    name: "Entfernen",
                    icon: Trash2,
                    danger: true,
                    off:
                      u.name === d.user.name
                        ? "Du bist mit diesem Konto angemeldet"
                        : !boss && allowed(u.role, "admin")
                          ? "Nur für Superadministratoren"
                          : last &&
                            u.role === "super" &&
                            !u.source &&
                            "Letzter lokaler Superadministrator",
                    run: () =>
                      open({
                        name: "confirm",
                        title: "Benutzer entfernen",
                        text:
                          `${u.name} entfernen? Bestehende Sitzungen enden sofort.` +
                          (u.source === "ad"
                            ? " Solange das Konto in einer der Gruppen ist, kann es sich wieder anmelden."
                            : ""),
                        label: "Entfernen",
                        danger: true,
                        run: () => act.removeUser(u),
                      }),
                  },
                ]}
              />
            </td>
          </tr>
        )}
      />
    </>
  );
}
export function UserDialog() {
  const { act, can } = useApp();
  const list = ["viewer", "restore", "operator"].concat(
    can("super") ? ["admin", "super"] : [],
  );
  const rights: Record<string, string> = {
    viewer: "Sieht alles, ändert nichts.",
    restore: "Stellt Dateien, Systeme und VMs wieder her.",
    operator: "Startet Sicherungen und stellt Dateien wieder her.",
    admin: "Verwaltet Aufträge, Speicher und Systeme, gibt Löschungen frei.",
    super:
      "Verwaltet zusätzlich Administratoren, Active Directory und den Löschschutz.",
  };
  const [role, pick] = useState("operator");
  return (
    <Modal title="Benutzer anlegen">
      <Form
        label="Anlegen"
        submit={(f) =>
          act.addUser({ name: f.name, password: f.password, role })
        }
      >
        <Field label="Name">
          <input name="name" required maxLength={80} autoComplete="off" />
        </Field>
        <Field label="Passwort" hint="Mindestens 10 Zeichen">
          <input
            name="password"
            type="password"
            minLength={10}
            required
            autoComplete="new-password"
          />
        </Field>
        <Field label="Rolle" hint={rights[role]}>
          <select value={role} onChange={(e) => pick(e.target.value)}>
            {list.map((r) => (
              <option key={r} value={r}>
                {roles[r]}
              </option>
            ))}
          </select>
        </Field>
      </Form>
    </Modal>
  );
}
export function PasswordDialog() {
  const { act } = useApp();
  return (
    <Modal title="Passwort ändern">
      <Form
        label="Ändern"
        submit={async (f) => {
          if (f.password !== f.password2)
            throw Error("Die neuen Passwörter stimmen nicht überein.");
          return act.password(f.old_password, f.password);
        }}
      >
        <Field label="Aktuelles Passwort">
          <input
            name="old_password"
            type="password"
            required
            autoComplete="current-password"
          />
        </Field>
        <Field label="Neues Passwort" hint="Mindestens 10 Zeichen">
          <input
            name="password"
            type="password"
            minLength={10}
            required
            autoComplete="new-password"
          />
        </Field>
        <Field label="Neues Passwort wiederholen">
          <input
            name="password2"
            type="password"
            minLength={10}
            required
            autoComplete="new-password"
          />
        </Field>
      </Form>
    </Modal>
  );
}
const groups: [string, string][] = [
  ["super", "Superadministratoren"],
  ["admin", "Administratoren"],
  ["operator", "Backup-Operatoren"],
  ["restore", "Restore-Operatoren"],
  ["viewer", "Auditoren"],
];
export function DirectoryDialog() {
  const { d, act, notify } = useApp();
  const { busy, error, run } = useRun();
  return (
    <Modal title="Anmeldung mit Active Directory">
      <Settings
        fields={[
          {
            key: "ad_domain",
            label: "Domäne",
            hint: "Zum Beispiel firma.example",
          },
          {
            key: "ad_server",
            label: "Domänencontroller",
            hint: "Mehrere mit Komma trennen",
          },
          ...groups.map(([role, name]) => ({
            key: "ad_group_" + role,
            label: "Gruppe der " + name,
          })),
          {
            key: "ad_base",
            label: "Suchbereich (Basis-DN)",
            hint: "Leer = ganze Domäne",
          },
          {
            key: "ldap_fingerprints",
            label: "Vertraute Zertifikate (SHA-256)",
            hint: "Nur nötig, wenn dieser Server der Zertifizierungsstelle nicht vertraut",
          },
        ]}
      />
      {d.settings?.ad_domain && d.settings.ad_server && (
        <>
          <h4>Anmeldung testen</h4>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              notify("");
              const f = new FormData(e.currentTarget);
              void run(() =>
                act.testDirectory(
                  String(f.get("account")).trim(),
                  String(f.get("password")),
                ),
              );
            }}
          >
            <div className="grid">
              <Field label="Benutzername">
                <input name="account" required autoComplete="off" />
              </Field>
              <Field label="Passwort">
                <input
                  name="password"
                  type="password"
                  required
                  autoComplete="new-password"
                />
              </Field>
            </div>
            {error && <Note tone="bad">{error}</Note>}
            <div className="actions left">
              <button disabled={busy}>
                {busy ? "Bitte warten …" : "Testen"}
              </button>
            </div>
          </form>
        </>
      )}
    </Modal>
  );
}
export function ProtectionDialog() {
  const { d, act } = useApp();
  const on = d.user.delete_approval;
  const waiting = d.requests?.some(
    (r) => r.kind === "approval_off" && r.state === "open",
  );
  return (
    <Modal title="Löschschutz">
      <h4>Sperrfrist</h4>
      <Settings
        fields={[
          {
            key: "lock_days",
            label: "Neue Sicherungen sperren für (Tage)",
            hint: "0 = aus. So lange löscht sie niemand, auch keine Aufbewahrungsregel. Das braucht entsprechend mehr Speicherplatz. Vorhandene Sicherungen behalten ihre Frist.",
            type: "number",
            max: 3650,
            fallback: "0",
          },
        ]}
      />
      <h4>Freigabe durch eine zweite Person</h4>
      <p>
        {on
          ? "Eingeschaltet. Löschungen von Hand gibt ein anderer Administrator frei. Auch das Abschalten braucht dessen Zustimmung."
          : "Ausgeschaltet. Administratoren löschen Sicherungen sofort."}
      </p>
      <div className="actions left">
        <Work
          label={
            !on
              ? "Einschalten"
              : waiting
                ? "Abschalten ist beantragt"
                : "Abschalten beantragen"
          }
          disabled={waiting}
          run={() => act.approval(!on)}
        />
      </div>
    </Modal>
  );
}
const states: Record<Request["state"], [string, "ok" | "warn" | "off"]> = {
  open: ["Offen", "warn"],
  approved: ["Genehmigt", "ok"],
  rejected: ["Abgelehnt", "off"],
  withdrawn: ["Zurückgezogen", "off"],
  gone: ["Durch Aufbewahrungsregel erledigt", "off"],
};
function Requests() {
  const { d, act, open, can } = useApp();
  const admins = (d.users ?? []).filter((u) => allowed(u.role, "admin"));
  const decide = (r: Request, yes: boolean) => {
    const label = yes ? "Genehmigen" : r.own ? "Zurückziehen" : "Ablehnen";
    return (
      <button
        onClick={() =>
          open({
            name: "confirm",
            title: "Antrag " + label.toLowerCase(),
            text:
              r.title +
              (yes && r.kind !== "approval_off"
                ? "? Das lässt sich nicht rückgängig machen."
                : "?"),
            label:
              yes && r.kind !== "approval_off"
                ? "Genehmigen und löschen"
                : label,
            danger: yes,
            run: () => act.decide(r, yes),
          })
        }
      >
        {label}
      </button>
    );
  };
  return (
    <>
      {d.user.delete_approval && admins.length === 1 && (
        <Note tone="warn">
          Löschungen gibt ein zweiter Administrator frei. Es gibt aber nur ein
          Administratorkonto.
        </Note>
      )}
      <List
        heads={[
          "Antrag",
          "Beantragt von",
          "Beantragt am",
          "Status",
          "Aktionen",
        ]}
        find={(q) =>
          (d.requests ?? []).filter((r) =>
            (r.title + " " + r.user).toLowerCase().includes(q),
          )
        }
        empty="Keine Löschanträge."
        tools={
          can("super") && (
            <button onClick={() => open({ name: "protection" })}>
              Löschschutz
            </button>
          )
        }
        row={(r) => (
          <tr key={r.id}>
            <td>
              <b>{r.title}</b>
            </td>
            <td>{r.user}</td>
            <td>{date(r.time)}</td>
            <td>
              <Two
                a={
                  <State tone={states[r.state][1]}>{states[r.state][0]}</State>
                }
                b={
                  r.state === "open"
                    ? r.own && "Wartet auf zweite Person"
                    : !!r.by && r.state !== "withdrawn" && "Durch " + r.by
                }
              />
            </td>
            <td>
              {r.state === "open" && (
                <div className="inline">
                  {!r.own && decide(r, true)}
                  {decide(r, false)}
                </div>
              )}
            </td>
          </tr>
        )}
      />
    </>
  );
}
// Kategorie und Klartext zu den Aktionen im Protokoll des Servers
const events: Record<string, [string, string]> = {
  login: ["Anmeldung", "Angemeldet"],
  login_failed: ["Anmeldung", "Anmeldung fehlgeschlagen"],
  rescue_login: ["Anmeldung", "Am Rettungssystem angemeldet"],
  rescue_login_failed: [
    "Anmeldung",
    "Anmeldung am Rettungssystem fehlgeschlagen",
  ],
  password_change: ["Benutzer", "Passwort geändert"],
  user_create: ["Benutzer", "Benutzer angelegt"],
  user_delete: ["Benutzer", "Benutzer entfernt"],
  backup_now: ["Sicherung", "Sicherung gestartet"],
  backup_retry: ["Sicherung", "Sicherung wiederholt"],
  job_cancel: ["Sicherung", "Vorgang abgebrochen"],
  plan_save: ["Auftrag", "Auftrag gespeichert"],
  plan_run: ["Auftrag", "Auftrag gestartet"],
  plan_move: ["Auftrag", "Sicherungen verschoben"],
  plan_delete: ["Auftrag", "Auftrag gelöscht"],
  storage_create: ["Speicher", "Speicherziel angelegt"],
  storage_update: ["Speicher", "Speicherziel geändert"],
  storage_delete: ["Speicher", "Speicherziel entfernt"],
  snapshot_delete: ["Sicherung", "Sicherung gelöscht"],
  snapshot_delete_request: ["Sicherung", "Löschung beantragt"],
  snapshot_delete_approved: ["Sicherung", "Löschung genehmigt"],
  snapshot_delete_denied: ["Sicherung", "Löschung abgelehnt"],
  snapshot_delete_withdrawn: ["Sicherung", "Löschantrag zurückgezogen"],
  agent_delete_request: ["Sicherung", "Löschung beantragt"],
  agent_delete_approved: ["Sicherung", "Löschung genehmigt"],
  agent_delete_denied: ["Sicherung", "Löschung abgelehnt"],
  agent_delete_withdrawn: ["Sicherung", "Löschantrag zurückgezogen"],
  approval_off_delete_request: [
    "Verwaltung",
    "Abschalten der Freigabe beantragt",
  ],
  approval_off_delete_approved: ["Verwaltung", "Freigabe abgeschaltet"],
  approval_off_delete_denied: [
    "Verwaltung",
    "Abschalten der Freigabe abgelehnt",
  ],
  approval_off_delete_withdrawn: ["Verwaltung", "Antrag zurückgezogen"],
  snapshot_export: ["Sicherung", "Sicherung exportiert"],
  snapshot_verify: ["Sicherung", "Prüfung gestartet"],
  snapshot_damaged: ["Sicherung", "Beschädigte Sicherung gefunden"],
  verify: ["Sicherung", "Sicherung geprüft"],
  download: ["Wiederherstellung", "Datei heruntergeladen"],
  restore_files: ["Wiederherstellung", "Dateien wiederhergestellt"],
  restore_image: ["Wiederherstellung", "System wiederhergestellt"],
  restore_vm: ["Wiederherstellung", "VM wiederhergestellt"],
  restore_done: ["Wiederherstellung", "Wiederherstellung abgeschlossen"],
  restore_first_boot: [
    "Wiederherstellung",
    "Erster Start nach Wiederherstellung",
  ],
  test_vm: ["Wiederherstellung", "Starttest"],
  enroll: ["System", "Agent angebunden"],
  enroll_rejected: ["System", "Anbindung abgelehnt"],
  token_create: ["System", "Installationscode erstellt"],
  agent_update: ["System", "Agent aktualisiert"],
  agent_uninstall: ["System", "Agent deinstalliert"],
  agent_delete: ["System", "System entfernt"],
  agent_removed: ["System", "System entfernt"],
  agent_replaced: ["System", "System ersetzt"],
  agent_group: ["System", "Gruppe geändert"],
  agent_clone: ["System", "Geklontes System erkannt"],
  machine_type: ["System", "Geräteart geändert"],
  hardware_changed: ["System", "Hardware geändert"],
  vmware: ["System", "VMware-Anbindung geändert"],
  settings: ["Verwaltung", "Einstellungen geändert"],
  web_certificate: ["Verwaltung", "Zertifikat geändert"],
  server_backup: ["Verwaltung", "Server gesichert"],
  server_backup_download: ["Verwaltung", "Server-Sicherung heruntergeladen"],
  server_backup_passphrase: ["Verwaltung", "Passphrase geändert"],
  gc: ["Verwaltung", "Speicher bereinigt"],
  scrub: ["Verwaltung", "Speicher geprüft"],
  rescue_build: ["Verwaltung", "Rettungssystem gebaut"],
  version: ["Verwaltung", "Serverversion geändert"],
};
const severe = /failed|rejected|damaged|clone/;
type Log = {
  id: string;
  time: number;
  bad: boolean;
  category: string;
  event: string;
  detail: string;
  user: string;
  job?: number;
};
function Logs() {
  const { d, open } = useApp();
  const [category, pick] = useState("");
  const [bad, only] = useState(false);
  const all: Log[] = [
    ...(d.audit ?? []).map((a: Audit, i) => ({
      id: "a" + i,
      time: a.time,
      bad: severe.test(a.action),
      category: events[a.action]?.[0] ?? "Sonstiges",
      event: events[a.action]?.[1] ?? a.action,
      detail: a.detail,
      user: a.user,
    })),
    ...(d.history ?? [])
      .filter((j) => j.status === "failed")
      .map((j) => ({
        id: "j" + j.id,
        time: j.finished || j.started || j.created || 0,
        bad: true,
        category: j.type.startsWith("restore")
          ? "Wiederherstellung"
          : j.type === "backup"
            ? "Sicherung"
            : "System",
        event: title(j) + " fehlgeschlagen",
        detail: machine(j) + (j.message ? ": " + j.message : ""),
        user: j.created_by || "Server",
        job: j.id,
      })),
  ].sort((a, b) => b.time - a.time);
  const list = all.filter(
    (x) => (!category || x.category === category) && (!bad || x.bad),
  );
  return (
    <List
      heads={[
        "Zeit",
        "Stufe",
        "Kategorie",
        "Ereignis",
        "Einzelheiten",
        "Benutzer",
      ]}
      find={(q) =>
        list.filter((x) =>
          [x.event, x.detail, x.user, x.category]
            .join(" ")
            .toLowerCase()
            .includes(q),
        )
      }
      empty="Keine Einträge."
      tools={
        <>
          <select
            aria-label="Kategorie"
            value={category}
            onChange={(e) => pick(e.target.value)}
          >
            <option value="">Alle Kategorien</option>
            {[...new Set(all.map((x) => x.category))].sort().map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
          <Check checked={bad} onChange={(e) => only(e.target.checked)}>
            Nur Fehler
          </Check>
          <button
            disabled={!list.length}
            onClick={() =>
              csv("protokoll.csv", [
                [
                  "Zeit",
                  "Stufe",
                  "Kategorie",
                  "Ereignis",
                  "Einzelheiten",
                  "Benutzer",
                ],
                ...list.map((x) => [
                  new Date(x.time * 1000).toISOString(),
                  x.bad ? "Fehler" : "Info",
                  x.category,
                  x.event,
                  x.detail,
                  x.user,
                ]),
              ])
            }
          >
            CSV exportieren
          </button>
        </>
      }
      row={(x) => (
        <tr key={x.id}>
          <td>{date(x.time)}</td>
          <td>
            <State tone={x.bad ? "bad" : "ok"}>
              {x.bad ? "Fehler" : "Info"}
            </State>
          </td>
          <td>{x.category}</td>
          <td>
            {x.job ? (
              <button onClick={() => open({ name: "job", id: x.job! })}>
                {x.event}
              </button>
            ) : (
              x.event
            )}
          </td>
          <td>{x.detail || "–"}</td>
          <td>{x.user || "–"}</td>
        </tr>
      )}
    />
  );
}
function Mail() {
  const { d, act } = useApp();
  return (
    <div className="scroll blocks">
      <Block title="E-Mail">
        <Settings
          fields={[
            { key: "smtp_host", label: "Mailserver" },
            {
              key: "smtp_port",
              label: "Port",
              type: "number",
              min: 1,
              max: 65535,
              fallback: "587",
            },
            { key: "smtp_user", label: "Benutzer" },
            {
              key: "smtp_pass",
              label: "Passwort",
              type: "password",
              hint: d.settings?.smtp_pass_set
                ? "Gespeichert. Leer lassen, um es zu behalten."
                : undefined,
            },
            { key: "smtp_from", label: "Absender", type: "email" },
            {
              key: "notify_to",
              label: "Empfänger",
              hint: "Mehrere Adressen mit Komma trennen",
            },
            {
              key: "notify_stale_days",
              label: "Melden, wenn ein System ohne Sicherung ist seit (Tage)",
              type: "number",
              fallback: "3",
            },
            {
              key: "notify_failure",
              label: "Fehlgeschlagene Sicherungen melden",
              type: "check",
              fallback: "1",
            },
          ]}
          extra={
            <Work
              label="Testmail senden"
              run={act.testMail}
              disabled={!d.settings?.smtp_host || !d.settings?.notify_to}
            />
          }
        />
      </Block>
      <Monitoring />
      <Block title="Webhooks">
        {server ? (
          <Missing>Meldungen an Teams, Slack und andere Dienste.</Missing>
        ) : (
          <Settings
            fields={[{ key: "webhook", label: "Adresse des Webhooks" }]}
            extra={
              <Work
                label="Testmeldung senden"
                run={async () => "Demo · Keine Meldung versendet"}
              />
            }
          />
        )}
      </Block>
    </div>
  );
}
function Monitoring() {
  const { d, act, open, notify } = useApp();
  const token = d.settings?.monitor_token;
  const renew = () =>
    act.settings({
      monitor_token: Array.from(
        crypto.getRandomValues(new Uint8Array(16)),
        (b) => b.toString(16).padStart(2, "0"),
      ).join(""),
    });
  const ask = (label: string, text: string, run: () => Promise<string>) =>
    open({ name: "confirm", title: label, text, label, run });
  return (
    <Block title="Überwachung von außen">
      <p>
        Checkmk, Nagios und andere Dienste fragen den Stand mit einem eigenen
        Token ab. Es erlaubt nur diese Abfrage.
      </p>
      {token && (
        <Facts
          rows={[
            ["Adresse", location.origin + "/api/monitor"],
            [
              "Kopfzeile",
              <code className="wrap">
                Authorization: Bearer monitor:{token}
              </code>,
            ],
          ]}
        />
      )}
      <div className="actions left">
        {!token ? (
          <Work label="Einschalten" run={renew} disabled={!d.settings} />
        ) : (
          <>
            <button
              onClick={() =>
                navigator.clipboard
                  .writeText("Authorization: Bearer monitor:" + token)
                  .then(
                    () => notify("Kopfzeile kopiert"),
                    () => notify("Kopieren nicht möglich. Bitte markieren."),
                  )
              }
            >
              Kopfzeile kopieren
            </button>
            <button
              onClick={() =>
                ask(
                  "Neues Token",
                  "Das bisherige Token gilt danach nicht mehr. Die Überwachung braucht das neue.",
                  renew,
                )
              }
            >
              Neues Token
            </button>
            <button
              onClick={() =>
                ask(
                  "Abschalten",
                  "Die Überwachung erhält danach keine Antwort mehr.",
                  () => act.settings({ monitor_token: "" }),
                )
              }
            >
              Abschalten
            </button>
          </>
        )}
      </div>
    </Block>
  );
}
function Network() {
  if (server)
    return (
      <Missing>
        Hostname, IP-Adresse, DNS und Zeitserver werden bis dahin im
        Betriebssystem des Backup-Servers eingestellt.
      </Missing>
    );
  return (
    <div className="scroll blocks">
      <Block title="Netzwerk des Backup-Servers">
        <Settings
          label="Netzwerk ändern"
          ask="Netzwerkeinstellungen übernehmen? Die Oberfläche ist danach möglicherweise unter einer anderen Adresse erreichbar."
          fields={[
            { key: "hostname", label: "Hostname" },
            { key: "address", label: "IP-Adresse mit Präfix" },
            { key: "gateway", label: "Gateway" },
            { key: "dns", label: "DNS-Server" },
            { key: "ntp", label: "Zeitserver" },
          ]}
        />
      </Block>
    </div>
  );
}
function Certificates() {
  const { d, act, open } = useApp();
  const { busy, error, run, fail } = useRun();
  const [host, name] = useState(d.certificate?.host ?? ""),
    [password, secret] = useState(""),
    [pfx, load] = useState(""),
    [preview, show] = useState<Certificate>();
  const c = d.certificate;
  const days = c?.expires ? Math.floor((c.expires - now()) / 86400) : 0;
  const facts = (x: Certificate) => (
    <Facts
      rows={[
        ["Name", x.host],
        ["Gültig für", x.names?.join(", ")],
        ["Aussteller", x.issuer],
        ["Gültig bis", x.expires && date(x.expires)],
      ]}
    />
  );
  const send = (check: boolean) =>
    act.certificate({ host: host.trim(), password, pfx, preview: check });
  return (
    <div className="scroll blocks">
      <Block title="Zertifikat der Weboberfläche">
        {c?.host ? (
          <>
            {facts(c)}
            {days < 30 && (
              <Note tone={days < 0 ? "bad" : "warn"}>
                {days < 0
                  ? "Das Zertifikat ist abgelaufen."
                  : `Das Zertifikat läuft in ${number(days)} Tagen ab.`}
              </Note>
            )}
            <div className="actions left">
              <button
                className="danger"
                onClick={() =>
                  open({
                    name: "confirm",
                    title: "Zertifikat entfernen",
                    text: `Zertifikat für ${c.host} entfernen? Danach gilt wieder das selbst signierte Zertifikat des Servers.`,
                    label: "Entfernen",
                    danger: true,
                    run: () => act.dropCertificate(),
                  })
                }
              >
                Zertifikat entfernen
              </button>
            </div>
          </>
        ) : (
          <p>
            Es gilt das selbst signierte Zertifikat des Servers. Browser zeigen
            dafür eine Warnung.
          </p>
        )}
      </Block>
      <Block title={c?.host ? "Zertifikat ersetzen" : "Zertifikat einrichten"}>
        <form
          className="settings"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              if (!preview) return show(await send(true));
              await send(false);
              show(undefined);
              load("");
              secret("");
              return "Zertifikat übernommen";
            });
          }}
        >
          <div className="grid">
            <Field label="DNS-Name der Oberfläche">
              <input
                required
                value={host}
                placeholder="backup.example.com"
                onChange={(e) => {
                  name(e.target.value);
                  show(undefined);
                }}
              />
            </Field>
            <Field label="Zertifikat mit Schlüssel (PFX)">
              <input
                type="file"
                accept=".pfx,.p12"
                required={!pfx}
                onChange={(e) => {
                  show(undefined);
                  load("");
                  const file = e.target.files?.[0];
                  if (!file) return;
                  const reader = new FileReader();
                  reader.onload = () =>
                    load(String(reader.result).split(",")[1] ?? "");
                  reader.onerror = () =>
                    fail("Datei konnte nicht gelesen werden.");
                  reader.readAsDataURL(file);
                }}
              />
            </Field>
            <Field label="Passwort der Datei">
              <input
                type="password"
                autoComplete="new-password"
                value={password}
                onChange={(e) => secret(e.target.value)}
              />
            </Field>
          </div>
          {preview && facts(preview)}
          {error && <Note tone="bad">{error}</Note>}
          <div className="actions left">
            <button className="primary" disabled={busy || !pfx}>
              {preview ? "Zertifikat übernehmen" : "Zertifikat prüfen"}
            </button>
          </div>
        </form>
      </Block>
      {!!d.settings?.fingerprint && (
        <Block title="Verbindung der Agenten">
          <p>
            Agenten vertrauen fest diesem Fingerabdruck, unabhängig vom
            Zertifikat der Weboberfläche.
          </p>
          <code className="wrap">{d.settings.fingerprint}</code>
        </Block>
      )}
    </div>
  );
}
function Maintenance() {
  const { d, act, open } = useApp();
  const { busy, error, run } = useRun();
  const outdated = d.agents.filter((a) => a.update_available);
  const [phrase, write] = useState(""),
    [time, at] = useState(d.backup?.time || "02:15"),
    [file, pick] = useState("");
  const b = d.backup,
    r = d.rescue;
  return (
    <div className="scroll blocks">
      <Block title="Updates">
        <Facts
          rows={[
            [
              "Agenten",
              outdated.length ? outdated.length + " veraltet" : "Alle aktuell",
            ],
          ]}
        />
        <Settings
          fields={[
            {
              key: "auto_update_agents",
              label: "Agenten automatisch aktualisieren",
              type: "check",
              fallback: "0",
            },
            {
              key: "auto_rescue_build",
              label: "Windows-Rettungssystem nach Server-Update neu bauen",
              type: "check",
              fallback: "1",
            },
          ]}
          extra={
            <button
              type="button"
              disabled={!outdated.length}
              onClick={() =>
                open({
                  name: "confirm",
                  title: "Agenten aktualisieren",
                  text: `${outdated.length} Agenten aktualisieren? Sie starten dabei neu.`,
                  label: "Aktualisieren",
                  run: () => act.update(outdated),
                })
              }
            >
              Veraltete jetzt aktualisieren
            </button>
          }
        />
        {server ? (
          <Missing>
            Hochladen eines Server-Updates als .deb-Paket. Bis dahin auf dem
            Server mit „apt install ./paket.deb“ aktualisieren.
          </Missing>
        ) : (
          <div className="grid">
            <Field label="Server-Update (.deb)">
              <input
                type="file"
                accept=".deb"
                onChange={(e) => pick(e.target.files?.[0]?.name ?? "")}
              />
            </Field>
            <div className="actions left">
              <button
                disabled={!file}
                onClick={() =>
                  open({
                    name: "confirm",
                    title: "Server aktualisieren",
                    text: `${file} installieren? Laufende Sicherungen werden unterbrochen.`,
                    label: "Installieren",
                    run: async () => "Demo · Keine Installation",
                  })
                }
              >
                Installieren
              </button>
            </div>
          </div>
        )}
      </Block>
      <Block title="Wartung">
        <Settings
          fields={[
            {
              key: "gc_time",
              label: "Speicher bereinigen um",
              type: "time",
              fallback: "03:30",
            },
            {
              key: "verify_time",
              label: "Sicherungen prüfen um",
              type: "time",
              fallback: "04:30",
            },
            {
              key: "verify_days",
              label: "Jede Sicherung prüfen alle (Tage)",
              type: "number",
              fallback: "7",
            },
            {
              key: "scrub_time",
              label: "Gesamten Speicher täglich prüfen um",
              type: "time",
              hint: "Leer = aus. Liest alle Daten und dauert entsprechend.",
            },
          ]}
          extra={
            <>
              <Work
                label="Jetzt bereinigen"
                run={() => act.maintenance("gc")}
              />
              <Work
                label="Gesamten Speicher prüfen"
                run={() => act.maintenance("scrub")}
              />
            </>
          }
        />
      </Block>
      <Block title="Sicherung des Backup-Servers">
        {b?.last ? (
          <State tone={b.last.ok ? "ok" : "bad"}>
            {date(b.last.time)} · {b.last.message}
            {b.last.size ? " · " + size(b.last.size) : ""}
          </State>
        ) : (
          <p>
            Sichert Einstellungen, Schlüssel und Verzeichnis. Ohne sie lassen
            sich Backups auf einem neuen Server nicht öffnen.
          </p>
        )}
        <form
          className="settings"
          onSubmit={(e) => {
            e.preventDefault();
            void run(
              () => act.serverBackup(phrase, time),
              () => write(""),
            );
          }}
        >
          <div className="grid">
            <Field
              label="Passphrase"
              hint={
                b?.passphrase_set
                  ? "Gespeichert. Nur zum Ändern ausfüllen."
                  : "Mindestens 12 Zeichen. Getrennt vom Server aufbewahren."
              }
            >
              <input
                type="password"
                minLength={12}
                required={!b?.passphrase_set}
                autoComplete="new-password"
                value={phrase}
                onChange={(e) => write(e.target.value)}
              />
            </Field>
            <Field label="Täglich um">
              <input
                type="time"
                required
                value={time}
                onChange={(e) => at(e.target.value)}
              />
            </Field>
          </div>
          {error && <Note tone="bad">{error}</Note>}
          <div className="actions left">
            <button className="primary" disabled={busy}>
              Speichern
            </button>
            <Work
              label="Jetzt sichern"
              run={act.runServerBackup}
              disabled={!b?.passphrase_set}
            />
            {server && b?.last?.ok && (
              <a className="button" href="/api/server-backup/download" download>
                <Download /> Herunterladen
              </a>
            )}
          </div>
        </form>
      </Block>
      <Block title="Rettungsmedien">
        <Facts
          rows={[
            ["Windows", medium(r?.winpe_iso, "bastion-rescue-winpe.iso")],
            ["Linux", medium(r?.linux_iso, "bastion-rescue-linux.iso")],
          ]}
        />
        <div className="actions left">
          <Work
            label="Rettungsmedien neu erstellen"
            run={act.buildRescue}
            disabled={!r?.can_build}
          />
        </div>
      </Block>
    </div>
  );
}
const medium = (ready: boolean | undefined, file: string) =>
  !ready ? (
    "Noch nicht erstellt"
  ) : server ? (
    <a href={"/api/rescue/file/" + file} download>
      {file}
    </a>
  ) : (
    file
  );
