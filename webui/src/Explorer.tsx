import { useEffect, useState } from "react";
import { ArrowUp, File, Folder, RefreshCw } from "lucide-react";
import { useApp } from "./app";
import { number, size, type Agent } from "./model";
import { Note } from "./ui";

type Listing = {
  path: string;
  parent: string;
  entries: { name: string; path: string; dir?: boolean; size?: number }[];
  total: number;
};
const join = (dir: string) =>
  /[\\/]$/.test(dir) ? dir : dir + (dir.includes("\\") ? "\\" : "/");
// Zum Auslassen steht ein Ordner mit /* in der Liste: Sein Inhalt fehlt in der
// Sicherung, der leere Ordner bleibt
const inside = (dir: string) => join(dir) + "*";

// Pfade eines Auftrags: im Dateisystem des Agents auswählen oder eintippen
export default function Paths({
  value,
  change,
  systems,
  exclude,
  roots,
  placeholder,
}: {
  value: string[];
  change: (paths: string[]) => void;
  systems: Agent[];
  exclude?: boolean;
  roots?: string[];
  placeholder: string;
}) {
  const [open, show] = useState(!exclude),
    [text, write] = useState("");
  const add = () => {
    if (text.trim()) change([...new Set([...value, text.trim()])]);
    write("");
  };
  return (
    <div className="paths">
      {value.length > 0 && (
        <div className="chips">
          {value.map((p) => (
            <button
              type="button"
              key={p}
              title="Entfernen"
              onClick={() => change(value.filter((x) => x !== p))}
            >
              {exclude ? p.replace(/([^\\/])[\\/]\*$/, "$1") : p} ×
            </button>
          ))}
        </div>
      )}
      <div className="tools">
        {exclude && (
          <button
            type="button"
            aria-expanded={open}
            onClick={() => show(!open)}
          >
            <Folder /> {open ? "Explorer schließen" : "Durchsuchen"}
          </button>
        )}
        <input
          aria-label="Pfad eingeben"
          placeholder={placeholder}
          value={text}
          onChange={(e) => write(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            add();
          }}
        />
        <button type="button" disabled={!text.trim()} onClick={add}>
          Hinzufügen
        </button>
      </div>
      {open && (
        <Explorer
          systems={systems}
          roots={roots}
          chosen={value}
          entry={(e) => (exclude && e.dir ? inside(e.path) : e.path)}
          change={change}
        />
      )}
    </div>
  );
}
function Explorer({
  systems,
  roots,
  chosen,
  entry,
  change,
}: {
  systems: Agent[];
  roots?: string[];
  chosen: string[];
  entry: (e: Listing["entries"][number]) => string;
  change: (paths: string[]) => void;
}) {
  const { act } = useApp();
  const [id, pick] = useState(
      () => (systems.find((a) => a.online) ?? systems[0])?.id,
    ),
    [path, go] = useState(""),
    [list, load] = useState<Listing>(),
    [error, fail] = useState(""),
    [tries, again] = useState(0);
  const start: Listing | undefined = roots && {
    path: "",
    parent: "",
    entries: roots.map((p) => ({ name: p, path: p, dir: true })),
    total: roots.length,
  };
  useEffect(() => {
    fail("");
    load(undefined);
    if (!id || (start && !path)) return;
    let closed = false;
    act
      .look(id, path)
      .then((r) => !closed && load(r))
      .catch((e: Error) => !closed && fail(e.message));
    return () => {
      closed = true;
    };
  }, [id, path, tries]);
  if (!systems.length)
    return <Note>Zum Durchsuchen zuerst ein System auswählen.</Note>;
  const shown = path || !start ? list : start;
  // Oben ist die Liste der Laufwerke, / oder der gesicherten Ordner
  const up = roots?.includes(path) ? "" : (list?.parent ?? "");
  const top = !path || (!start && list?.path === "/");
  const covered = (p: string) =>
    chosen.some((x) => {
      const dir = x.replace(/\*$/, "");
      return p !== x && p.startsWith(dir === x ? join(x) : dir);
    });
  return (
    <>
      {systems.length > 1 && (
        <div className="tools">
          <select
            aria-label="System durchsuchen"
            value={id}
            onChange={(e) => {
              pick(e.target.value);
              go("");
            }}
          >
            {systems.map((a) => (
              <option key={a.id} value={a.id} disabled={!a.online}>
                {a.hostname}
                {a.online ? "" : " (offline)"}
              </option>
            ))}
          </select>
        </div>
      )}
      <div className="picker files">
        {!top && (
          <button type="button" onClick={() => go(error ? "" : up)}>
            <ArrowUp /> {path}
          </button>
        )}
        {error && (
          <>
            <Note tone="bad">{error}</Note>
            <button type="button" onClick={() => again(tries + 1)}>
              <RefreshCw /> Erneut versuchen
            </button>
          </>
        )}
        {!shown && !error && <p>Wird geladen …</p>}
        {shown?.entries.map((e) => {
          const value = entry(e);
          const above = covered(value);
          return (
            <div key={e.path}>
              <input
                type="checkbox"
                aria-label={e.name}
                checked={above || chosen.includes(value)}
                disabled={above}
                onChange={() =>
                  change(
                    chosen.includes(value)
                      ? chosen.filter((x) => x !== value)
                      : [...chosen, value],
                  )
                }
              />
              {e.dir ? (
                <button type="button" onClick={() => go(e.path)}>
                  <Folder /> {e.name}
                </button>
              ) : (
                <span>
                  <File /> {e.name}
                </span>
              )}
              <small>{e.dir ? "" : size(e.size ?? 0)}</small>
            </div>
          );
        })}
        {shown && !shown.entries.length && <p>Dieser Ordner ist leer.</p>}
        {shown && shown.total > shown.entries.length && (
          <p>
            {number(shown.entries.length)} von {number(shown.total)} Einträgen.
            Weitere bitte eintippen.
          </p>
        )}
      </div>
    </>
  );
}
