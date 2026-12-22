import { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Activity,
  Bell,
  BookOpen,
  ChevronDown,
  CalendarClock,
  HardDrive,
  History,
  LayoutGrid,
  Monitor,
  Moon,
  Search,
  Settings,
  Sun,
} from "lucide-react";
import "@fontsource-variable/inter/wght.css";
import "./style.css";
import { createActions } from "./actions";
import Activities, {
  activityTabs,
  JobDetails,
  LimitDialog,
} from "./Activities";
import AddSystem, { ConnectionDialog } from "./AddSystem";
import Admin, {
  adminTabs,
  DirectoryDialog,
  PasswordDialog,
  ProtectionDialog,
  UserDialog,
} from "./Admin";
import { alerts } from "./Alerts";
import { allowed, ApiError, login, server, useBastion } from "./api";
import {
  AppContext,
  useApp,
  useRun,
  type App as Context,
  type Dialog,
} from "./app";
import Backups, { backupTabs, PlanDetails } from "./Backups";
import Dashboard from "./Dashboard";
import { systemFilters } from "./inventory";
import JobWizard from "./JobWizard";
import { roles, type Data } from "./model";
import Manual from "./Manual";
import Recovery, { recoveryTabs, SnapshotDetails } from "./Recovery";
import RestoreWizard from "./Restore";
import Storage, { MoveDialog, StoreDetails, StoreDialog } from "./Storage";
import Systems, {
  AssignDialog,
  BackupDialog,
  EditDialog,
  RemoveDialog,
  SystemDetails,
} from "./Systems";
import { ExportDialog, ImportDialog } from "./Transfer";
import { Confirm, Facts, Modal, Note } from "./ui";

const pages = [
  "Übersicht",
  "Systeme",
  "Sicherungen",
  "Wiederherstellung",
  "Aktivitäten",
  "Speicher",
  "Verwaltung",
  "Handbuch",
];
const icons = [
  LayoutGrid,
  Monitor,
  CalendarClock,
  History,
  Activity,
  HardDrive,
  Settings,
  BookOpen,
];
const tabs: Record<string, string[]> = {
  Systeme: Object.keys(systemFilters),
  Sicherungen: backupTabs,
  Wiederherstellung: recoveryTabs,
  Aktivitäten: activityTabs,
  Verwaltung: adminTabs,
};
// Adressen aus früheren Fassungen, zum Beispiel aus Lesezeichen
const moved: Record<string, string> = {
  "Sicherungen/Laufend": "Aktivitäten/Laufend",
  "Sicherungen/Verlauf": "Aktivitäten/Verlauf",
  "Sicherungen/Wiederherstellung": "Wiederherstellung/Sicherungsstände",
  "Sicherungen/Berichte": "Wiederherstellung/Durchgeführt",
};
type Place = { page: string; tab: string; job?: number };
// #Seite/Reiter. Die Links in den Fehler-Mails des Servers lauten #/jobs/42.
function readPlace(): Place {
  let hash = "";
  try {
    hash = decodeURIComponent(location.hash.slice(1));
  } catch {
    // Unlesbare Adresse: Übersicht zeigen
  }
  const job = /^\/jobs\/(\d+)$/.exec(hash);
  if (job) return { page: "Aktivitäten", tab: "", job: Number(job[1]) };
  if (Object.hasOwn(moved, hash)) {
    hash = moved[hash];
    history.replaceState(null, "", "#" + hash);
  }
  const [name, tab] = hash.split("/");
  const page = pages.includes(name) ? name : pages[0];
  // Im Handbuch ist der Reiter die Sprungmarke
  if (page === "Handbuch") return { page, tab: tab ?? "" };
  return { page, tab: tabs[page]?.find((t) => t === tab) ?? "" };
}
const Brand = () => (
  <div className="brand">
    <img src="/favicon.svg" alt="Bastion Backup" />
  </div>
);
function App() {
  const [place, show] = useState(readPlace),
    [light, theme] = useState(() =>
      localStorage.theme === "system"
        ? matchMedia("(prefers-color-scheme: light)").matches
        : localStorage.theme !== "dark",
    );
  const [q, query] = useState(""),
    [dialog, open] = useState<Dialog | undefined>(() =>
      place.job ? { name: "job", id: place.job } : undefined,
    ),
    [notice, inform] = useState({ text: "", id: 0 });
  // Neue Nummer je Meldung: auch eine gleichlautende bleibt volle Zeit stehen
  const message = (text: string) => inform((old) => ({ text, id: old.id + 1 }));
  const {
    data: d,
    set,
    error,
    signedOut,
    retry,
    exit,
    refresh,
  } = useBastion(place.page);
  // Aktionen brauchen beim Aufruf den aktuellen Stand, nicht den beim Öffnen
  const current = useRef<Data | null>(d);
  current.current = d;
  const load = useRef(refresh);
  load.current = refresh;
  const act = useMemo(
    () =>
      createActions(
        () => current.current!,
        set,
        () => load.current(),
      ),
    [set],
  );
  const go = (page: string, tab = "") => {
    open(undefined);
    query("");
    location.hash = page + (tab ? "/" + tab : "");
    show({ page, tab });
  };
  useEffect(() => {
    const change = () => {
      const next = readPlace();
      show(next);
      open(next.job ? { name: "job", id: next.job } : undefined);
      query("");
    };
    window.addEventListener("hashchange", change);
    return () => window.removeEventListener("hashchange", change);
  }, []);
  useEffect(() => {
    document.documentElement.dataset.mode = light ? "light" : "dark";
  }, [light]);
  useEffect(() => {
    if (signedOut) open(undefined);
  }, [signedOut]);
  useEffect(() => {
    if (!notice.text) return;
    const id = setTimeout(() => message(""), 6000);
    return () => clearTimeout(id);
  }, [notice]);
  if (!d)
    return (
      <main className="login">
        <div className="panel">
          <Brand />
          {signedOut ? (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const fields = new FormData(e.currentTarget);
                try {
                  await login(
                    String(fields.get("name")),
                    String(fields.get("password")),
                  );
                  message("");
                  retry();
                } catch (e) {
                  message(
                    e instanceof ApiError
                      ? e.message
                      : "Anmeldung fehlgeschlagen. Verbindung prüfen.",
                  );
                }
              }}
            >
              <h2>Anmelden</h2>
              <input
                placeholder="Benutzername"
                aria-label="Benutzername"
                name="name"
                autoComplete="username"
                required
              />
              <input
                name="password"
                placeholder="Passwort"
                aria-label="Passwort"
                type="password"
                autoComplete="current-password"
                required
              />
              <button className="primary">Anmelden</button>
              <p>{notice.text}</p>
            </form>
          ) : error ? (
            <>
              <p>{error}</p>
              <button onClick={retry}>Erneut versuchen</button>
            </>
          ) : (
            <p>Verbindung wird hergestellt …</p>
          )}
        </div>
      </main>
    );
  const can: Context["can"] = (right) => allowed(d.user.role, right);
  const context: Context = {
    d,
    act,
    can,
    open,
    close: () => open(undefined),
    go,
    notify: message,
  };
  const { page, tab } = place;
  const match = (s: string) => s.toLowerCase().includes(q.trim().toLowerCase());
  const results = [
    ...pages.filter(match).map((p) => ({ name: p, run: () => go(p) })),
    ...Object.entries(tabs).flatMap(([p, list]) =>
      list
        .filter(match)
        .map((t) => ({ name: p + " · " + t, run: () => go(p, t) })),
    ),
    ...d.agents
      .filter((a) => match(a.hostname + " " + a.ips?.join(" ")))
      .slice(0, 7)
      .map((a) => ({
        name: a.hostname,
        run: () => {
          query("");
          open({ name: "system", agent: a });
        },
      })),
    ...d.plans
      .filter((r) => can("admin") && match(r.plan.name))
      .slice(0, 5)
      .map((r) => ({
        name: "Auftrag · " + r.plan.name,
        run: () => {
          query("");
          open({ name: "plan", row: r });
        },
      })),
  ].slice(0, 12);
  const count = alerts(d).filter((a) => a.tone !== "off").length;
  return (
    <AppContext.Provider value={context}>
      <div className="app">
        <aside>
          <Brand />
          <nav>
            {pages.map((p, i) => {
              const Icon = icons[i];
              return (
                <button
                  key={p}
                  aria-current={p === page ? "page" : undefined}
                  onClick={() => go(p)}
                >
                  <Icon />
                  {p}
                </button>
              );
            })}
          </nav>
        </aside>
        <main>
          <header>
            <div
              className="search"
              onBlur={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget)) query("");
              }}
            >
              <Search />
              <input
                placeholder="Suchen"
                aria-label="Suchen"
                value={q}
                onChange={(e) => query(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") query("");
                  if (e.key === "Enter") {
                    e.preventDefault();
                    results[0]?.run();
                  }
                }}
              />
              {q && (
                <div className="results">
                  {results.map((r, i) => (
                    <button key={r.name + i} onClick={r.run}>
                      {r.name}
                    </button>
                  ))}
                  {!results.length && "Keine Treffer"}
                </div>
              )}
            </div>
            {!server && <span className="mode">Demodaten</span>}
            {page !== pages[0] && count > 0 && (
              <button
                aria-label={
                  count === 1
                    ? "1 Meldung ansehen"
                    : count + " Meldungen ansehen"
                }
                onClick={() => go(pages[0])}
              >
                <Bell />
                <span className="count">{count}</span>
              </button>
            )}
            <button
              aria-label="Farbschema wechseln"
              onClick={() => {
                localStorage.theme = light ? "dark" : "light";
                theme(!light);
              }}
            >
              {light ? <Moon /> : <Sun />}
            </button>
            <button className="user" onClick={() => open({ name: "profile" })}>
              <b aria-hidden="true">{d.user.name.slice(0, 1).toUpperCase()}</b>
              {d.user.name}
              <ChevronDown />
            </button>
          </header>
          {error && (
            <div role="alert">
              {error} · Daten möglicherweise veraltet{" "}
              <button onClick={retry}>Erneut versuchen</button>
            </div>
          )}
          {page === "Systeme" ? (
            <Systems filter={tab} />
          ) : page === "Aktivitäten" ? (
            <Activities tab={tab || activityTabs[0]} />
          ) : page === "Sicherungen" ? (
            <Backups tab={tab || backupTabs[0]} />
          ) : page === "Wiederherstellung" ? (
            <Recovery tab={tab || recoveryTabs[0]} />
          ) : page === "Speicher" ? (
            <Storage />
          ) : page === "Verwaltung" ? (
            <Admin
              tab={tab || adminTabs[0]}
              system={() => {
                localStorage.theme = "system";
                theme(matchMedia("(prefers-color-scheme: light)").matches);
                message("Farbschema des Betriebssystems übernommen");
              }}
            />
          ) : page === "Handbuch" ? (
            <Manual at={tab} />
          ) : (
            <Dashboard />
          )}
        </main>
        {dialog && <Window key={serial(dialog)} dialog={dialog} exit={exit} />}
        {notice.text && <Toast key={"n" + notice.id} text={notice.text} />}
      </div>
    </AppContext.Provider>
  );
}
// Als Popover steht die Meldung auch über einem offenen Fenster
function Toast({ text }: { text: string }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => box.current?.showPopover(), []);
  return (
    <div ref={box} popover="manual" role="status">
      {text}
    </div>
  );
}
// Jeder neue Dialog beginnt mit frischem Zustand
let last: Dialog | undefined,
  counter = 0;
function serial(dialog: Dialog) {
  if (dialog !== last) counter++;
  last = dialog;
  return counter;
}
function Window({
  dialog: x,
  exit,
}: {
  dialog: Dialog;
  exit: () => Promise<void>;
}) {
  switch (x.name) {
    case "add":
      return <AddSystem />;
    case "system":
      return <SystemDetails agent={x.agent} />;
    case "job":
      return <JobDetails id={x.id} />;
    case "backup":
      return <BackupDialog agents={x.agents} />;
    case "restore":
      return <RestoreWizard agent={x.agent} snapshot={x.snapshot} />;
    case "planinfo":
      return <PlanDetails id={x.id} />;
    case "snapshot":
      return <SnapshotDetails snapshot={x.snapshot} />;
    case "export":
      return <ExportDialog snapshot={x.snapshot} />;
    case "import":
      return <ImportDialog />;
    case "volume":
      return <StoreDetails id={x.id} />;
    case "plan":
      return <JobWizard row={x.row} agents={x.agents} />;
    case "assign":
      return <AssignDialog agents={x.agents} />;
    case "edit":
      return <EditDialog agent={x.agent} />;
    case "connection":
      return <ConnectionDialog agent={x.agent} />;
    case "remove":
      return <RemoveDialog agent={x.agent} />;
    case "store":
      return <StoreDialog store={x.store} />;
    case "move":
      return <MoveDialog store={x.store} />;
    case "limit":
      return <LimitDialog job={x.job} />;
    case "user":
      return <UserDialog />;
    case "directory":
      return <DirectoryDialog />;
    case "protection":
      return <ProtectionDialog />;
    case "password":
      return <PasswordDialog />;
    case "profile":
      return <Profile exit={exit} />;
    case "confirm":
      return (
        <Confirm
          title={x.title}
          text={x.text}
          label={x.label}
          danger={x.danger}
          run={x.run}
        />
      );
  }
}
function Profile({ exit }: { exit: () => Promise<void> }) {
  const { d, open } = useApp();
  const { busy, error, run } = useRun();
  return (
    <Modal side title="Benutzerprofil">
      <Facts
        rows={[
          ["Name", d.user.name],
          ["Rolle", roles[d.user.role] ?? d.user.role],
        ]}
      />
      {error && <Note tone="bad">{error}</Note>}
      <div className="actions left">
        {!d.user.source && (
          <button onClick={() => open({ name: "password" })}>
            Passwort ändern
          </button>
        )}
        {server && (
          <button disabled={busy} onClick={() => void run(exit)}>
            Abmelden
          </button>
        )}
      </div>
    </Modal>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
