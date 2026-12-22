export type Vm = {
  id: string;
  name: string;
  state: string;
  gone?: number;
  last_backup?: number;
  cpus?: number;
  memory?: number;
  disks?: number;
  disk_bytes?: number;
};
export type Agent = {
  id: string;
  hostname: string;
  os: string;
  os_version?: string;
  arch?: string;
  ips: string[] | null;
  version: string;
  online: boolean;
  group?: string;
  machine_type?: string;
  platform?: string;
  hypervisor?: boolean;
  parentId?: string;
  vmId?: string;
  vmState?: string;
  vm?: Vm;
  cluster_id?: string;
  cluster_name?: string;
  proxy?: string;
  proxy_host?: string;
  last_seen?: number;
  last_backup?: number;
  update_available?: boolean;
  imported?: boolean;
  removed?: number;
  plans?: string[] | null;
};
export type Job = {
  id: number;
  agent_id?: string;
  hostname: string;
  snapshot_host?: string;
  type: string;
  title?: string;
  status: string;
  percent: number;
  created?: number;
  created_by?: string;
  started: number;
  finished: number;
  message?: string;
  plan_id?: number;
  plan_name?: string;
  snapshot_id?: string;
  speed?: number;
  bytes?: number;
  total?: number;
  eta?: number;
  retry_id?: number;
  cancel?: boolean;
  log?: string;
  limit?: number;
};
export type Volume = {
  volume_id?: string;
  id: number;
  name: string;
  online: boolean;
  is_default?: boolean;
  total: number;
  free: number;
  kind: string;
  path: string;
  snapshots: number;
  plans?: number;
  unplanned?: number;
  error?: string;
  warn?: number;
};
export type Snapshot = {
  id: string;
  agent_id: string;
  hostname: string;
  time: number;
  bytes: number;
  plan_id?: number;
  plan_name: string;
  kind: string;
  keep?: boolean;
  verified?: number;
  verify_ok?: boolean;
  verify_msg?: string;
  // Vorher löscht niemand diese Sicherung
  locked_until?: number;
  // Name der VM in einem Host-Backup
  volume?: string;
};
export type Plan = {
  id: number;
  name: string;
  kind: string;
  schedule: string;
  paths: string[] | null;
  excludes: string[] | null;
  skip_volumes: string[] | null;
  keep_last: number;
  keep_daily: number;
  keep_weekly: number;
  keep_monthly: number;
  bandwidth_kbps: number;
  use_snapshot: boolean;
  enabled: boolean;
  storage_id: number;
  targets: string[] | null;
  // Nur in der Demo, im Server noch nicht vorhanden
  extra?: PlanExtra;
};
export type PlanExtra = {
  once?: string;
  after?: number;
  always?: boolean;
  keep_yearly?: number;
  verify?: boolean;
  notify?: "always" | "failure" | "never";
  before?: string;
  behind?: string;
  from?: string;
  until?: string;
};
export type PlanRow = {
  plan: Plan;
  agents: number;
  guests: number;
  next: number | string;
};
export type Restore = {
  id: number;
  job_id: number;
  time: number;
  type: string;
  user: string;
  source: string;
  snapshot_time: number;
  target_host: string;
  message: string;
};
export type Day = { day: string; ok: number; failed: number };
export type Sample = {
  at: number;
  cpu_percent: number;
  ram_used_bytes: number;
  ram_total_bytes: number;
  tx_bytes_per_second: number;
  rx_bytes_per_second: number;
};
export type User = {
  id: number;
  name: string;
  role: string;
  created: number;
  source?: string; // leer = lokales Konto, "ad" = Active Directory
};
export type Audit = {
  time: number;
  user: string;
  action: string;
  detail: string;
};
export type Certificate = {
  host?: string;
  issuer?: string;
  names?: string[];
  expires?: number;
  fingerprint?: string;
};
export type ServerBackup = {
  passphrase_set: boolean;
  time: string;
  last: { time: number; ok: boolean; message: string; size: number } | null;
};
export type Rescue = {
  winpe: boolean;
  winpe_iso: boolean;
  linux: boolean;
  linux_iso: boolean;
  can_build: boolean;
};
export type Request = {
  id: number;
  kind: "snapshot" | "agent" | "approval_off";
  title: string;
  user: string;
  own: boolean;
  time: number;
  // gone: eine Aufbewahrungsregel war schneller
  state: "open" | "approved" | "rejected" | "withdrawn" | "gone";
  by?: string;
  snapshot_id?: string;
};
// Bereiche, die nur bestimmte Seiten brauchen und dort nachgeladen werden
export type Extra = {
  history?: Job[];
  snapshots?: Snapshot[];
  restores?: Restore[];
  days?: Day[];
  zone?: string;
  users?: User[];
  audit?: Audit[];
  settings?: Record<string, string>;
  certificate?: Certificate;
  backup?: ServerBackup;
  rescue?: Rescue;
  requests?: Request[];
};
export type Data = Extra & {
  agents: Agent[];
  jobs: Job[];
  stores: Volume[];
  plans: PlanRow[];
  summary: {
    snapshots: number;
    storage_used_bytes?: number;
    systems_total?: number;
    last_backup_finished?: number | null;
    server_name?: string;
    ok24?: number;
    failed24?: number;
    problems?: { id: string; hostname: string; last_backup: number }[] | null;
    stale_days?: number;
    warnings?: string[] | null;
    recent?: Job[] | null;
  };
  metrics: Sample[];
  last: number;
  user: {
    name: string;
    role: string;
    version: string;
    source?: string;
    delete_approval?: boolean;
  };
};
// Einzelheiten zu einem System, werden erst mit dem Detailfenster geladen
export type Detail = {
  cpu?: string;
  memory?: number;
  firmware?: string;
  disks: { name: string; size: number }[];
  macs: string[];
  enrolled?: number;
  snapshots: Snapshot[];
  jobs: Job[];
  plans: string[];
};
export type Target = {
  agent_id: string;
  hostname: string;
  online: boolean;
  target: {
    kind: string;
    cluster?: string;
    image_vm?: boolean;
    switches?: string[];
    bridges?: string[];
    storages?: { name: string; type: string; free: number }[];
    csvs?: { id: string; path: string; free: number }[];
  };
};
export type Entry = {
  name: string;
  path: string;
  type: string;
  size: number;
  mtime: number;
};
export const now = () => Math.floor(Date.now() / 1000);
export const number = (x: number, digits = 2) =>
  x.toLocaleString("de-DE", { maximumFractionDigits: digits });
export const size = (n?: number, digits = 1) => {
  if (n == null || !Number.isFinite(n) || n < 0) return "–";
  const i = Math.min(4, Math.floor(Math.log10(Math.max(1, n)) / 3));
  const value = n / 1000 ** i;
  return (
    number(value, value < 100 ? digits : 0) +
    " " +
    ["B", "KB", "MB", "GB", "TB"][i]
  );
};
// Arbeitsspeicher wird wie üblich in Schritten von 1024 angegeben
export const gigabytes = (n: number) => n / 1024 ** 3;
export const date = (n?: number | null) => {
  if (!n) return "–";
  const d = new Date(n * 1000);
  return (
    (d.toDateString() === new Date().toDateString()
      ? "Heute"
      : d.toLocaleDateString("de-DE", {
          day: "2-digit",
          month: "2-digit",
          year: "numeric",
        })) +
    ", " +
    d.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" }) +
    " Uhr"
  );
};
// Zeitabstand in Worten, das genaue Datum steht daneben als Hinweis
export const ago = (n: number) => {
  const m = Math.floor((now() - n) / 60);
  if (m < 1) return "gerade eben";
  if (m < 60) return "vor " + m + " Min.";
  if (m < 48 * 60) return "vor " + Math.floor(m / 60) + " Std.";
  return "vor " + Math.floor(m / 1440) + " Tagen";
};
export const duration = (s?: number) => {
  if (s == null || !Number.isFinite(s) || s < 0) return "–";
  if (s < 60) return Math.round(s) + " s";
  const m = Math.round(s / 60);
  return m < 60
    ? m + " Min."
    : Math.floor(m / 60) + " Std. " + (m % 60) + " Min.";
};
export const used = (v: Volume) =>
  !v.online || !(v.total > 0 && v.free >= 0 && v.free <= v.total)
    ? null
    : v.total - v.free;
export const share = (v: Volume) => {
  const u = used(v);
  return u === null ? null : Math.round((100 * u) / v.total);
};
// Ohne eigene Schwelle warnt die Oberfläche ab 85 % Belegung
export const warnAt = (v: Volume) => v.warn ?? 85;
export const isActive = (j: Job) =>
  ["running", "waiting", "queued", "paused"].includes(j.status);
const titles: Record<string, string> = {
  backup: "Backup",
  restore_files: "Dateien wiederherstellen",
  restore_image: "System wiederherstellen",
  restore_vm: "VM wiederherstellen",
  verify: "Integritätsprüfung",
  storage_move: "Backups verschieben",
  export_file: "Sicherung exportieren",
  import_file: "Exportdatei importieren",
  update: "Agent-Update",
  uninstall: "Agent entfernen",
  test_vm: "Starttest",
  rescue_build: "Rettungssystem bauen",
  import_image: "Import",
  acronis_scan: "Import durchsuchen",
  vmware_attach: "VMware verbinden",
  vmware_detach: "VMware trennen",
};
export const title = (j: { type: string; title?: string }) =>
  j.title || titles[j.type] || j.type;
export const machine = (j: Job) => j.snapshot_host || j.hostname;
export const roles: Record<string, string> = {
  super: "Superadministrator",
  admin: "Administrator",
  operator: "Backup-Operator",
  restore: "Restore-Operator",
  viewer: "Auditor",
};
export const kinds: Record<string, string> = {
  image: "Vollbackup",
  files: "Dateien",
  vm: "VM",
  local: "Lokal",
  smb: "SMB/CIFS",
  nfs: "NFS",
};
// Ziel eines Auftrags: ein Agent oder ein Gast über seinen Host
export const targetOf = (a: Agent) =>
  a.parentId ? "vm:" + a.parentId + ":" + (a.vmId ?? a.id) : "agent:" + a.id;
export type VmwareHost = {
  id: string;
  name: string;
  host: string;
  user: string;
  proxy: string;
  attach_status?: string;
  attach_message?: string;
};
// Aufträge, die dieses System sichern
export function plansOf(d: Data, a: Agent): Plan[] {
  const host = a.parentId
    ? d.agents.find((h) => h.id === a.parentId)
    : undefined;
  const self = host ?? a;
  return d.plans
    .map((p) => p.plan)
    .filter((p) => {
      const t = p.targets ?? [];
      const direct =
        t.includes("all") ||
        t.includes("agent:" + self.id) ||
        (!!self.group && t.includes("group:" + self.group));
      if (!a.parentId) return direct;
      return p.kind === "vm"
        ? direct && (!p.paths?.length || p.paths.includes(a.hostname))
        : t.includes(targetOf(a)) || t.includes("vm:" + a.parentId + ":*");
    });
}
export const storeOf = (d: Data, id?: number) =>
  d.stores.find((s) => (id ? s.id === id : s.is_default)) ??
  (id ? undefined : d.stores[0]);
export const planOf = (d: Data, id?: number) =>
  id ? d.plans.find((p) => p.plan.id === id)?.plan : undefined;
export function csv(name: string, rows: (string | number)[][]) {
  // Formeln entschärfen, damit Tabellenprogramme sie nicht ausführen
  const cell = (v: string | number) => {
    const s = String(v);
    return '"' + (/^[=+\-@\t]/.test(s) ? "'" + s : s).replace(/"/g, '""') + '"';
  };
  save(
    name,
    "\ufeff" + rows.map((r) => r.map(cell).join(";")).join("\r\n"),
    "text/csv;charset=utf-8",
  );
}
export function save(name: string, text: string, type = "application/json") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
