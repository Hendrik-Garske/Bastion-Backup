import { request, server, upload } from "./api";
import {
  demoDetail,
  demoFiles,
  demoFolder,
  demoTargets,
  nextRun,
  planRow,
} from "./demo";
import {
  date,
  now,
  roles,
  storeOf,
  targetOf,
  title,
  type Agent,
  type Certificate,
  type Data,
  type Detail,
  type Entry,
  type Job,
  type Plan,
  type Request,
  type Snapshot,
  type Target,
  type User,
  type Vm,
  type VmwareHost,
  type Volume,
} from "./model";

type Update = (next: (old: Data | null) => Data | null) => void;
export type Volumes = { key: string; label?: string; bytes: number }[];
export type VmOptions = {
  agent_id: string;
  restore_mode: "test" | "new" | "replace";
  name: string;
  network: string;
  storage?: string;
  cluster?: string;
  csv?: string;
  recovery_switch?: string;
  cpus?: number;
  memory_mib?: number;
  start: boolean;
};
const count = (n: number, one: string, many: string) =>
  n + " " + (n === 1 ? one : many);

// Alle Aktionen der Oberfläche. Im Serverbetrieb laufen sie über die API,
// in der Demo ändern sie nur die lokalen Beispieldaten.
export function createActions(
  get: () => Data,
  set: Update,
  refresh: () => Promise<void>,
) {
  const change = (fn: (d: Data) => Partial<Data>) =>
    set((d) => (d ? { ...d, ...fn(d) } : d));
  const patch = (id: number, values: Partial<Job>) =>
    change((d) => ({
      jobs: d.jobs.map((j) => (j.id === id ? { ...j, ...values } : j)),
    }));
  const queue = (job: Partial<Job> & { type: string; hostname: string }) =>
    change((d) => ({
      jobs: [
        {
          id: Math.max(9100, ...d.jobs.map((j) => j.id)) + 1,
          status: "running",
          percent: 0,
          started: now(),
          finished: 0,
          created_by: d.user.name,
          message: "Wird vorbereitet",
          ...job,
        },
        ...d.jobs,
      ],
    }));
  const note = (action: string, detail: string) =>
    change((d) => ({
      audit: [
        { time: now(), user: d.user.name, action, detail },
        ...(d.audit ?? []),
      ],
    }));
  // Mehrere Aufträge: Teilfehler melden, nur vollständiges Scheitern bricht ab
  async function each<T>(
    list: T[],
    run: (item: T) => Promise<unknown>,
    done: (n: number) => string,
  ) {
    const errors: string[] = [];
    for (const item of list)
      try {
        await run(item);
      } catch (e) {
        errors.push(e instanceof Error ? e.message : String(e));
      }
    await refresh();
    if (errors.length === list.length) throw Error(errors[0]);
    return (
      done(list.length - errors.length) +
      (errors.length
        ? " · " + errors.length + " fehlgeschlagen: " + errors[0]
        : "")
    );
  }
  const send = async (
    text: string,
    ...args: Parameters<typeof request>
  ): Promise<string> => {
    await request(...args);
    await refresh();
    return text;
  };
  const seconds = 120000;
  // Nur in der Demo: Antrag in die Liste stellen
  const ask = (r: Pick<Request, "kind" | "title" | "snapshot_id">) => {
    change((d) => ({
      requests: [
        {
          ...r,
          id: Math.max(0, ...(d.requests ?? []).map((x) => x.id)) + 1,
          user: d.user.name,
          own: true,
          time: now(),
          state: "open",
        },
        ...(d.requests ?? []),
      ],
    }));
    note(r.kind + "_delete_request", r.title);
  };

  return {
    // ---- Vorgänge ----
    async cancel(j: Job) {
      if (server)
        return send(
          j.status === "running"
            ? "Abbruch angefordert"
            : "Vorgang abgebrochen",
          `jobs/${j.id}/cancel`,
          "POST",
        );
      change((d) => ({
        jobs: d.jobs.filter((x) => x.id !== j.id),
        history: [
          { ...j, status: "canceled", finished: now() },
          ...(d.history ?? []),
        ],
      }));
      return "Vorgang abgebrochen";
    },
    async retry(j: Job) {
      if (server)
        return send(
          "Sicherung erneut eingereiht",
          `jobs/${j.id}/retry`,
          "POST",
        );
      queue({ ...j, id: undefined, status: "running", percent: 0, bytes: 0 });
      return "Sicherung erneut gestartet";
    },
    async pause(j: Job) {
      patch(j.id, { status: j.status === "paused" ? "running" : "paused" });
      return j.status === "paused" ? "Vorgang fortgesetzt" : "Vorgang pausiert";
    },
    async limit(j: Job, mbit: number) {
      patch(j.id, { limit: mbit });
      return mbit
        ? "Bandbreite auf " + mbit + " Mbit/s begrenzt"
        : "Bandbreite unbegrenzt";
    },
    async log(j: Job): Promise<Job> {
      if (server) return request<Job>("jobs/" + j.id);
      return { ...j, log: "Demodaten · Kein Protokoll vorhanden" };
    },

    // ---- Systeme ----
    async backup(list: Agent[], plan: number) {
      const done = (n: number) =>
        count(n, "Sicherung", "Sicherungen") + " eingereiht";
      if (server) {
        const hosts = new Map<string, Agent[]>();
        for (const a of list.filter((a) => a.parentId))
          hosts.set(a.parentId!, [...(hosts.get(a.parentId!) ?? []), a]);
        return each(
          [
            ...list
              .filter((a) => !a.parentId)
              .map((a) => ({ id: a.id, body: { plan_id: plan } as object })),
            ...[...hosts].map(([id, guests]) => ({
              id,
              body: plan
                ? { plan_id: plan, guest_plan: true }
                : { vms: guests.map((g) => g.hostname) },
            })),
          ],
          ({ id, body }) =>
            request(
              "agents/" + encodeURIComponent(id) + "/backup",
              "POST",
              body,
            ),
          done,
        );
      }
      const d = get();
      const p = d.plans.find((p) => p.plan.id === plan)?.plan;
      for (const a of list)
        queue({
          type: "backup",
          hostname: a.hostname,
          agent_id: a.id,
          plan_id: plan,
          plan_name: p?.name ?? "Einmalige Sicherung",
        });
      return done(list.length);
    },
    async update(list: Agent[]) {
      const done = (n: number) =>
        count(n, "Agent-Update", "Agent-Updates") + " eingereiht";
      if (server)
        return each(
          list,
          (a) => request("agents/" + a.id + "/update", "POST"),
          done,
        );
      for (const a of list)
        queue({ type: "update", hostname: a.hostname, agent_id: a.id });
      return done(list.length);
    },
    async edit(a: Agent, group: string, machine_type: string) {
      if (server)
        return send("System gespeichert", "agents/" + a.id, "PATCH", {
          group,
          machine_type,
        });
      change((d) => ({
        agents: d.agents.map((x) =>
          x.id === a.id ? { ...x, group, machine_type } : x,
        ),
      }));
      return "System gespeichert";
    },
    async remove(a: Agent, uninstall: boolean, snapshots: boolean) {
      if (server)
        return uninstall
          ? send(
              "Deinstallation eingereiht",
              `agents/${a.id}/uninstall`,
              "POST",
            )
          : request<{ requested?: boolean; locked?: number }>(
              "agents/" + a.id + (snapshots ? "?snapshots=1" : ""),
              "DELETE",
            ).then(async (r) => {
              await refresh();
              return (
                a.hostname +
                " entfernt" +
                (r.requested ? " · Löschen der Sicherungen beantragt" : "") +
                (r.locked ? ` · ${r.locked} gesperrte Sicherungen bleiben` : "")
              );
            });
      change((d) => {
        const agents = d.agents.filter(
          (x) => x.id !== a.id && x.parentId !== a.id,
        );
        return {
          agents,
          summary: { ...d.summary, systems_total: agents.length },
          snapshots: snapshots
            ? d.snapshots?.filter((s) => s.agent_id !== a.id)
            : d.snapshots,
        };
      });
      return a.hostname + " entfernt";
    },
    async detail(a: Agent): Promise<Detail> {
      if (!server) return demoDetail(get(), a);
      type Layout = {
        firmware?: string;
        disks?: { number: number; model?: string; size: number }[];
      };
      if (a.parentId) {
        const r = await request<{
          vm: Vm;
          info?: { disks?: { path: string; size: number }[] };
          backups: {
            snapshot_id: string;
            time: number;
            size: number;
            plan_name: string;
          }[];
          plans: { name: string }[];
          jobs: Job[];
        }>("agents/" + a.parentId + "/vms/" + encodeURIComponent(a.vmId ?? ""));
        return {
          cpu: r.vm.cpus ? r.vm.cpus + " vCPUs" : undefined,
          memory: r.vm.memory,
          disks: (r.info?.disks ?? []).map((x) => ({
            name: x.path.split(/[\\/]/).pop() ?? x.path,
            size: x.size,
          })),
          macs: [],
          snapshots: (r.backups ?? []).map((b) => ({
            id: b.snapshot_id,
            agent_id: a.parentId!,
            hostname: a.hostname,
            volume: a.hostname,
            time: b.time,
            bytes: b.size,
            plan_name: b.plan_name,
            kind: "vm",
          })),
          jobs: r.jobs ?? [],
          plans: (r.plans ?? []).map((p) => p.name),
        };
      }
      const r = await request<{
        layout: Layout | null;
        macs: string[] | null;
        enrolled: number;
        snapshots: Snapshot[];
        jobs: Job[];
        plans: string[] | null;
      }>("agents/" + a.id);
      return {
        firmware: r.layout?.firmware,
        disks: (r.layout?.disks ?? []).map((x) => ({
          name: x.model || "Datenträger " + x.number,
          size: x.size,
        })),
        macs: r.macs ?? [],
        enrolled: r.enrolled,
        snapshots: r.snapshots ?? [],
        jobs: r.jobs ?? [],
        plans: r.plans ?? [],
      };
    },
    async token(label: string, days: number, uses: number) {
      return request<{ token: string; commands: Record<string, string> }>(
        "tokens",
        "POST",
        { label, days, uses },
      );
    },
    async vmware(v: {
      name: string;
      host: string;
      user: string;
      password: string;
      proxy: string;
    }) {
      return send("VMware-Host wird verbunden", "vmware", "POST", v);
    },
    async vmwareHost(id: string) {
      const list = await request<VmwareHost[]>("vmware");
      const row = list.find((x) => x.id === id);
      if (!row) throw new Error("VMware-Host nicht gefunden");
      return row;
    },
    async connection(id: string, v: object) {
      return send("Verbindung wird geprüft", "vmware/" + id, "PUT", v);
    },

    // ---- Aufträge ----
    async savePlan(p: Plan, move = false) {
      const { extra, ...plan } = p;
      if (server)
        return send(
          "Auftrag gespeichert",
          p.id ? "plans/" + p.id + (move ? "?move=1" : "") : "plans",
          p.id ? "PUT" : "POST",
          plan,
        );
      change((d) => {
        const row = planRow({
          ...p,
          id: p.id || Math.max(0, ...d.plans.map((x) => x.plan.id)) + 1,
        });
        const names = (a: Agent) => {
          const list = (a.plans ?? []).filter((n) => n !== p.name);
          return p.targets?.includes(targetOf(a)) ? [...list, p.name] : list;
        };
        return {
          plans: p.id
            ? d.plans.map((x) => (x.plan.id === p.id ? row : x))
            : [...d.plans, row],
          agents: d.agents.map((a) => ({ ...a, plans: names(a) })),
        };
      });
      note("plan_save", p.name);
      return "Auftrag gespeichert";
    },
    async runPlan(p: Plan) {
      if (server) {
        const r = await request<{ queued: number }>(
          `plans/${p.id}/run`,
          "POST",
        );
        await refresh();
        return count(r.queued, "Sicherung", "Sicherungen") + " eingereiht";
      }
      const d = get();
      const list = d.agents
        .filter((a) => p.targets?.includes(targetOf(a)) && a.online)
        .slice(0, 10);
      for (const a of list)
        queue({
          type: "backup",
          hostname: a.hostname,
          agent_id: a.id,
          plan_id: p.id,
          plan_name: p.name,
        });
      return p.name + " gestartet";
    },
    async deletePlan(p: Plan) {
      if (server) return send("Auftrag gelöscht", "plans/" + p.id, "DELETE");
      change((d) => ({ plans: d.plans.filter((x) => x.plan.id !== p.id) }));
      note("plan_delete", p.name);
      return "Auftrag gelöscht";
    },

    // ---- Speicher ----
    async saveStore(v: {
      id?: number;
      name: string;
      kind: string;
      path: string;
      username: string;
      password: string;
      warn: number;
    }) {
      const { id, warn, ...body } = v;
      if (server)
        return id
          ? send("Speicherziel gespeichert", "storages/" + id, "PUT", {
              name: v.name,
            })
          : send("Speicherziel angelegt", "storages", "POST", body, seconds);
      change((d) => ({
        stores: id
          ? d.stores.map((s) =>
              s.id === id ? { ...s, name: v.name, path: v.path, warn } : s,
            )
          : [
              ...d.stores,
              {
                id: Math.max(...d.stores.map((s) => s.id)) + 1,
                volume_id: crypto.randomUUID(),
                name: v.name,
                kind: v.kind,
                path: v.path,
                online: true,
                total: 16e12,
                free: 16e12,
                snapshots: 0,
                warn,
              },
            ],
      }));
      return id ? "Speicherziel gespeichert" : "Speicherziel angelegt";
    },
    async standard(s: Volume) {
      if (server)
        return send("Standard geändert", "storages/" + s.id, "PUT", {
          is_default: true,
        });
      change((d) => ({
        stores: d.stores.map((x) => ({ ...x, is_default: x.id === s.id })),
      }));
      return "Standard geändert";
    },
    async test(s: Volume) {
      if (!server)
        return s.name + ": Verbindung erfolgreich, Schreibtest bestanden";
      // Der Server prüft die Erreichbarkeit bei jeder Abfrage der Liste
      const list = await request<Volume[]>("storages");
      const found = list.find((x) => x.id === s.id);
      await refresh();
      if (!found?.online)
        throw Error(found?.error || s.name + " ist nicht erreichbar");
      return s.name + " ist erreichbar";
    },
    async removeStore(s: Volume) {
      if (server)
        return send(s.name + " entfernt", "storages/" + s.id, "DELETE");
      change((d) => ({ stores: d.stores.filter((x) => x.id !== s.id) }));
      return s.name + " entfernt";
    },
    async move(plan: Plan | null, to: number) {
      if (plan) {
        const next = { ...plan, storage_id: to };
        await this.savePlan(next, true);
      } else if (server) await request("plans/0/move", "POST", { to });
      if (server) await refresh();
      else
        queue({
          type: "storage_move",
          hostname: "Server",
          agent_id: "",
          plan_name: plan?.name,
          message: "Ziel: " + (storeOf(get(), to)?.name ?? ""),
        });
      return "Verschieben gestartet";
    },
    async browse(path: string) {
      return request<{
        path: string;
        parent?: string;
        entries: { name: string; path: string }[];
      }>("storages/browse?path=" + encodeURIComponent(path));
    },

    // Ordner auf einem System, gelesen von seinem Agent
    async look(id: string, path: string) {
      if (!server)
        return demoFolder(
          get().agents.find((a) => a.id === id),
          path,
        );
      return request<ReturnType<typeof demoFolder>>(
        "agents/" + id + "/browse?path=" + encodeURIComponent(path),
      );
    },

    // ---- Sicherungsstände ----
    async snapshots(a: Agent): Promise<Snapshot[]> {
      if (server && !a.parentId)
        return request<Snapshot[]>(
          "snapshots?agent=" + encodeURIComponent(a.id),
        );
      return (await this.detail(a)).snapshots;
    },
    async verify(s: Snapshot) {
      if (server)
        return send("Prüfung eingereiht", `snapshots/${s.id}/verify`, "POST");
      queue({ type: "verify", hostname: "Server", snapshot_host: s.hostname });
      return "Prüfung gestartet";
    },
    async exportFile(
      s: Snapshot,
      options: { passphrase: string; volume: string; folder: string },
    ) {
      if (!server) {
        queue({
          type: "export_file",
          hostname: "Server",
          snapshot_host: s.hostname,
        });
        return "Export gestartet";
      }
      const { url } = await request<{ url?: string }>(
        `snapshots/${s.id}/export`,
        "POST",
        options,
      );
      if (!url) {
        await refresh();
        return "Export gestartet";
      }
      const link = document.createElement("a");
      link.href = url;
      link.download = "";
      link.click();
      return "Download gestartet";
    },
    async importFile(
      from: File | string,
      password: string,
      target: string,
      progress: (percent: number) => void,
    ) {
      if (!server) {
        queue({ type: "import_file", hostname: "Server" });
        return "Import gestartet";
      }
      const path = typeof from === "string";
      if (!path)
        await upload("import-file?check=1", from.slice(0, 1 << 21), password);
      await upload(
        "import-file?" +
          new URLSearchParams(path ? { path: from, target } : { target }),
        path ? undefined : from,
        password,
        progress,
      );
      await refresh();
      return path ? "Import gestartet" : "Sicherung importiert";
    },
    async keep(s: Snapshot, keep: boolean) {
      const text = keep
        ? "Sicherung wird dauerhaft aufbewahrt"
        : "Aufbewahrungsregel gilt wieder";
      if (server) return send(text, `snapshots/${s.id}/keep`, "POST", { keep });
      change((d) => ({
        snapshots: d.snapshots?.map((x) =>
          x.id === s.id ? { ...x, keep } : x,
        ),
      }));
      return text;
    },
    async drop(s: Snapshot) {
      const asked =
        "Löschung beantragt. Ein zweiter Administrator muss zustimmen.";
      const approval = get().user.delete_approval;
      if (server)
        return approval
          ? send(asked, "deletion-requests", "POST", { snapshot_id: s.id })
          : send("Sicherung gelöscht", "snapshots/" + s.id, "DELETE");
      if (!approval) {
        change((d) => ({
          snapshots: d.snapshots?.filter((x) => x.id !== s.id),
        }));
        note("snapshot_delete", s.hostname);
        return "Sicherung gelöscht";
      }
      ask({
        kind: "snapshot",
        snapshot_id: s.id,
        title: `Sicherung von ${s.hostname} vom ${date(s.time)} löschen`,
      });
      return asked;
    },
    // Die Freigabe selbst abzuschalten braucht ebenfalls eine zweite Person
    async approval(on: boolean) {
      if (on) {
        if (server)
          return send("Freigabe eingeschaltet", "settings", "PUT", {
            delete_approval: "1",
          });
        change((d) => ({ user: { ...d.user, delete_approval: true } }));
        return "Freigabe eingeschaltet";
      }
      if (server)
        return send("Abschalten beantragt", "deletion-requests", "POST", {
          approval_off: true,
        });
      ask({
        kind: "approval_off",
        title: "Freigabe durch eine zweite Person abschalten",
      });
      return "Abschalten beantragt";
    },
    async decide(r: Request, yes: boolean) {
      const text = yes
        ? r.kind === "approval_off"
          ? "Freigabe abgeschaltet"
          : "Sicherung gelöscht"
        : r.own
          ? "Antrag zurückgezogen"
          : "Antrag abgelehnt";
      if (server)
        return send(
          text,
          `deletion-requests/${r.id}/${yes ? "approve" : "reject"}`,
          "POST",
        );
      const gone = yes && !!r.snapshot_id;
      change((d) => ({
        requests: d.requests?.map((x) =>
          x.id === r.id
            ? {
                ...x,
                state: yes ? "approved" : r.own ? "withdrawn" : "rejected",
                by: d.user.name,
              }
            : x,
        ),
        snapshots: gone
          ? d.snapshots?.filter((s) => s.id !== r.snapshot_id)
          : d.snapshots,
        summary: {
          ...d.summary,
          snapshots: d.summary.snapshots - (gone ? 1 : 0),
        },
      }));
      note(
        r.kind +
          (yes
            ? "_delete_approved"
            : r.own
              ? "_delete_withdrawn"
              : "_delete_denied"),
        r.title,
      );
      return text;
    },

    // ---- Wiederherstellung ----
    async volumes(s: Snapshot): Promise<Volumes> {
      if (!server)
        return [
          { key: "C:", label: "System", bytes: s.bytes * 0.4 },
          { key: "D:", label: "Daten", bytes: s.bytes * 0.6 },
        ];
      const r = await request<{ volumes: Volumes | null }>("snapshots/" + s.id);
      return r.volumes ?? [];
    },
    async files(s: Snapshot, vol: string, path: string, q: string) {
      if (!server) {
        const entries = demoFiles(path, q);
        return { entries, total: entries.length };
      }
      const query = new URLSearchParams(
        q ? { vol, q } : { vol, path, limit: "2000" },
      );
      return request<{ entries: Entry[]; total: number }>(
        "snapshots/" + s.id + (q ? "/search?" : "/ls?") + query,
        "GET",
        undefined,
        seconds,
      );
    },
    async restoreFiles(
      s: Snapshot,
      v: {
        agent: Agent;
        volume: string;
        paths: string[];
        target: string;
        overwrite: string;
      },
    ) {
      if (server)
        return send(
          "Wiederherstellung eingereiht",
          `snapshots/${s.id}/restore`,
          "POST",
          {
            agent_id: v.agent.id,
            volume: v.volume,
            paths: v.paths,
            target: v.target,
            overwrite: v.overwrite,
          },
        );
      queue({
        type: "restore_files",
        hostname: v.agent.hostname,
        agent_id: v.agent.id,
        message: count(v.paths.length, "Eintrag", "Einträge"),
      });
      return "Wiederherstellung gestartet";
    },
    // Liefert beim Rettungsmedium den Code, der dort einzugeben ist
    async restoreImage(
      s: Snapshot,
      v: {
        agent_id?: string;
        mode: string;
        delay_sec: number;
        message: string;
        volume?: string;
      },
    ): Promise<string> {
      if (server) {
        const r = await request<{ code: string }>(
          `snapshots/${s.id}/restore-image`,
          "POST",
          v,
        );
        await refresh();
        return v.mode === "media" ? r.code : "";
      }
      queue({
        type: "restore_image",
        hostname: s.hostname,
        agent_id: s.agent_id,
        status: v.mode === "media" ? "waiting" : "running",
        message:
          v.mode === "media" ? "Wartet auf Rettungsmedium" : "Neustart folgt",
      });
      return v.mode === "media" ? "DEMO-CODE" : "";
    },
    async targets(): Promise<Target[]> {
      return server ? request<Target[]>("vm-targets") : demoTargets(get());
    },
    async restoreVm(s: Snapshot, v: VmOptions, host: string) {
      if (server)
        return send(
          "Wiederherstellung eingereiht",
          `snapshots/${s.id}/restore-vm`,
          "POST",
          { ...v, volume: s.volume ?? "" },
        );
      queue({
        type: "restore_vm",
        hostname: host,
        agent_id: v.agent_id,
        message: "VM " + v.name + " wird angelegt",
      });
      return "Wiederherstellung gestartet";
    },
    // Nur in der Demo: der Server kann VMs noch nicht aus dem Speicher starten
    async instant(s: Snapshot, name: string, host: string) {
      queue({
        type: "restore_vm",
        hostname: host,
        snapshot_host: s.hostname,
        message: "VM " + name + " läuft aus der Sicherung",
      });
      return name + " gestartet";
    },

    // ---- Verwaltung ----
    async addUser(v: { name: string; password: string; role: string }) {
      if (server) return send("Benutzer angelegt", "users", "POST", v);
      change((d) => ({
        users: [
          ...(d.users ?? []),
          {
            id: Date.now(),
            name: v.name,
            role: v.role,
            created: now(),
            source: "",
          },
        ],
      }));
      note("user_create", v.name + " (" + v.role + ")");
      return "Benutzer angelegt";
    },
    async removeUser(u: User) {
      if (server) return send("Benutzer entfernt", "users/" + u.id, "DELETE");
      change((d) => ({ users: d.users?.filter((x) => x.id !== u.id) }));
      note("user_delete", u.name);
      return "Benutzer entfernt";
    },
    async password(old: string, next: string) {
      if (server)
        return send("Passwort geändert", "password", "POST", {
          old,
          new: next,
        });
      return "Demo · Passwort nicht gespeichert";
    },
    async settings(values: Record<string, string>) {
      if (server)
        return send("Einstellungen gespeichert", "settings", "PUT", values);
      const { smtp_pass, ...rest } = values;
      change((d) => ({ settings: { ...d.settings, ...rest } }));
      note("settings", Object.keys(rest).join(", "));
      return "Einstellungen gespeichert";
    },
    async testDirectory(name: string, password: string) {
      if (!server) return "Demo · Keine Anmeldung geprüft";
      const r = await request<{ name: string; role: string }>(
        "settings/test-directory",
        "POST",
        { name, password },
      );
      return `${r.name} darf sich anmelden, Rolle ${roles[r.role] ?? r.role}`;
    },
    async testMail() {
      if (server)
        return send(
          "Testmail versendet",
          "settings/test-mail",
          "POST",
          {},
          seconds,
        );
      return "Demo · Keine E-Mail versendet";
    },
    async certificate(v: {
      host: string;
      password: string;
      pfx: string;
      preview: boolean;
    }) {
      if (!server) return { host: v.host, names: [v.host] } as Certificate;
      const r = await request<Certificate>(
        "settings/web-certificate",
        "POST",
        v,
      );
      if (!v.preview) await refresh();
      return r;
    },
    async dropCertificate() {
      if (server)
        return send(
          "Zertifikat entfernt",
          "settings/web-certificate",
          "DELETE",
        );
      change(() => ({ certificate: {} }));
      return "Zertifikat entfernt";
    },
    async serverBackup(passphrase: string, time: string) {
      if (server)
        return send("Server-Sicherung gespeichert", "server-backup", "PUT", {
          passphrase,
          time,
        });
      change((d) => ({ backup: { ...d.backup!, passphrase_set: true, time } }));
      return "Server-Sicherung gespeichert";
    },
    async runServerBackup() {
      if (server) {
        const r = await request<{ ok: boolean; message: string }>(
          "server-backup/run",
          "POST",
          {},
          seconds,
        );
        await refresh();
        if (!r.ok) throw Error(r.message);
        return r.message || "Server-Sicherung erstellt";
      }
      change((d) => ({
        backup: {
          ...d.backup!,
          last: { time: now(), ok: true, message: "Demo", size: 38e6 },
        },
      }));
      return "Server-Sicherung simuliert";
    },
    async maintenance(kind: "gc" | "scrub") {
      const text =
        kind === "gc" ? "Bereinigung gestartet" : "Prüfung gestartet";
      if (server) return send(text, "maintenance/" + kind, "POST", {}, seconds);
      return "Demo · " + text;
    },
    async buildRescue() {
      if (server)
        return send("Rettungssystem wird gebaut", "rescue/build", "POST");
      queue({ type: "rescue_build", hostname: "Server" });
      return "Rettungssystem wird gebaut";
    },
    // Nur in der Demo: neue Systeme ohne Agent
    async addDemo(entries: Agent[]) {
      change((d) => {
        const agents = [...entries, ...d.agents];
        return {
          agents,
          summary: { ...d.summary, systems_total: agents.length },
        };
      });
      return entries.length === 1
        ? "System hinzugefügt"
        : entries.length + " Systeme hinzugefügt";
    },
  };
}
export type Actions = ReturnType<typeof createActions>;
export { nextRun, title };
