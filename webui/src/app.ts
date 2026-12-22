import { createContext, useContext, useEffect, useState } from "react";
import type { Actions } from "./actions";
import type { Right } from "./api";
import type { Agent, Data, Job, PlanRow, Snapshot, Volume } from "./model";

export type Dialog =
  | { name: "add" }
  | { name: "system"; agent: Agent }
  | { name: "job"; id: number }
  | { name: "backup"; agents?: Agent[] }
  | { name: "restore"; agent?: Agent; snapshot?: Snapshot }
  | { name: "planinfo"; id: number }
  | { name: "snapshot"; snapshot: Snapshot }
  | { name: "export"; snapshot: Snapshot }
  | { name: "import" }
  | { name: "volume"; id: number }
  | { name: "plan"; row?: PlanRow; agents?: Agent[] }
  | { name: "assign"; agents: Agent[] }
  | { name: "edit"; agent: Agent }
  | { name: "connection"; agent: Agent }
  | { name: "remove"; agent: Agent }
  | { name: "store"; store?: Volume }
  | { name: "move"; store: Volume }
  | { name: "limit"; job: Job }
  | { name: "user" }
  | { name: "directory" }
  | { name: "protection" }
  | { name: "password" }
  | { name: "profile" }
  | {
      name: "confirm";
      title: string;
      text: string;
      label: string;
      danger?: boolean;
      run: () => Promise<string>;
    };
export type App = {
  d: Data;
  act: Actions;
  // Rechte nach Rolle, der Server prüft sie zusätzlich
  can: (right: Right) => boolean;
  open: (dialog: Dialog) => void;
  close: () => void;
  go: (page: string, tab?: string) => void;
  notify: (text: string) => void;
};
export const AppContext = createContext<App>(null!);
export const useApp = () => useContext(AppContext);

// Führt eine Aktion aus, zeigt den Fortschritt an und fängt Fehler ab
export function useRun() {
  const { notify } = useApp();
  const [busy, wait] = useState(false),
    [error, fail] = useState("");
  async function run(action: () => Promise<string | void>, done?: () => void) {
    if (busy) return;
    wait(true);
    fail("");
    try {
      const text = await action();
      done?.();
      if (text) notify(text);
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    } finally {
      wait(false);
    }
  }
  return { busy, error, run, fail };
}
// Für Menüeinträge ohne Fenster: Fehler erscheinen als Meldung
export function useQuick() {
  const { notify } = useApp();
  const { run, error } = useRun();
  useEffect(() => {
    if (error) notify(error);
  }, [error]);
  return run;
}
