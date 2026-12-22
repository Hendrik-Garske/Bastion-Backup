import { startsOn } from "./schedule";
import {
  date,
  now,
  type Agent,
  type Data,
  type Detail,
  type Entry,
  type Job,
  type Plan,
  type PlanRow,
  type Sample,
  type Snapshot,
  type Target,
} from "./model";

const plots = {
  cpu: [
    20, 26, 22, 25, 20, 19, 23, 25, 37, 29, 25, 33, 27, 42, 30, 27, 23, 26, 24,
  ],
  ram: [
    9, 10, 9, 10, 11, 10, 10, 12, 11, 12, 13, 12, 13, 15, 13, 12, 13, 12, 12,
  ],
  tx: [
    65, 85, 78, 86, 75, 63, 59, 80, 87, 68, 76, 83, 98, 110, 94, 105, 98, 85,
    84,
  ],
  rx: [
    24, 36, 32, 28, 34, 32, 39, 43, 38, 46, 37, 24, 28, 39, 43, 39, 44, 33, 32,
  ],
};
export function nextRun(p: Plan) {
  if (!p.enabled || !p.schedule) return 0;
  const start = new Date();
  for (let i = 0; i < 60; i++) {
    const day = new Date(start);
    day.setDate(start.getDate() + i);
    for (const time of (startsOn(p.schedule, day) ?? []).sort()) {
      const [h, m] = time.split(":").map(Number);
      day.setHours(h, m, 0, 0);
      if (day > start) return Math.floor(day.getTime() / 1000);
    }
  }
  return 0;
}
export function planRow(plan: Plan): PlanRow {
  const targets = plan.targets ?? [];
  const guests = targets.filter((t) => t.startsWith("vm:")).length;
  return { plan, agents: targets.length, guests, next: nextRun(plan) };
}
// Beispiele für Warnungen: eine alte Sicherung und eine VM ganz ohne
const LATE = 43,
  UNSAVED = 62;
function inventory(t: number) {
  const agents: Agent[] = Array.from({ length: 182 }, (_, i) => ({
    id: String(i + 1),
    hostname:
      ["SRV-DB01", "SRV-DC01", "SRV-FS01"][i] ||
      "SRV-" + String(i + 1).padStart(3, "0"),
    os: [
      "Debian 13",
      "Windows Server 2025",
      "Ubuntu 24.04",
      "Windows Server 2022",
    ][i % 4],
    platform: ["Proxmox", "Hyper-V", "ESXi", "Bare Metal"][i % 4],
    ips: ["192.0.2." + (10 + i)],
    version: i % 23 === 5 ? "1.0.1" : "1.0.2",
    update_available: i % 23 === 5,
    online: i % 31 !== 7,
    last_backup:
      i === UNSAVED ? 0 : t - 480 - i * 320 - (i === LATE ? 5 * 86400 : 0),
    plans: ["Nachtsicherung"],
  }));
  // Hosts getrennt von Gästen führen, die nur eine Plattform nennen
  const clusters = [
    {
      platform: "Hyper-V",
      name: "HV-CL01",
      count: 4,
      os: "Windows Server 2025",
    },
    { platform: "VMware ESXi", name: "VC-CL01", count: 6, os: "VMware ESXi 8" },
    { platform: "Proxmox", name: "PVE-CL01", count: 3, os: "Proxmox VE 9" },
  ];
  let hostIndex = agents.length;
  for (const c of clusters)
    for (let i = 1; i <= c.count; i++)
      Object.assign(agents[--hostIndex], {
        hostname: c.name + "-0" + i,
        os: c.os,
        platform: c.platform,
        hypervisor: true,
        cluster_id: c.name,
        cluster_name: c.name,
        online: true,
      });
  for (const c of clusters) {
    const hosts = agents.filter((a) => a.cluster_id === c.name).reverse();
    agents
      .filter(
        (a) =>
          !a.hypervisor &&
          a.platform === (c.platform === "VMware ESXi" ? "ESXi" : c.platform),
      )
      .forEach((g, i) => {
        g.machine_type = "vm";
        g.parentId = hosts[i % hosts.length].id;
      });
  }
  return agents;
}
export function demo(): Data {
  const t = now();
  const agents = inventory(t);
  const displayAgents = [...agents].sort(
    (a, b) =>
      Number(!!b.hypervisor) - Number(!!a.hypervisor) ||
      (a.hypervisor ? a.hostname.localeCompare(b.hostname) : 0),
  );
  const stores = ["Lokal 01", "NAS 01", "NAS 02", "Archiv"].map((name, i) => ({
    name,
    id: i + 1,
    volume_id: String(i + 1),
    total: [10, 24, 24, 32][i] * 1e12,
    free: [4, 6, 12, 24][i] * 1e12,
    online: true,
    is_default: i === 1,
    kind: ["local", "smb", "nfs", "local"][i],
    path: ["/backup", "//nas01/backup", "nas02:/data", "/archiv"][i],
    snapshots: [300, 486, 300, 162][i],
    warn: 85,
  }));
  const target = (a: Agent) =>
    a.parentId ? "vm:" + a.parentId + ":" + a.id : "agent:" + a.id;
  const plan = (p: Partial<Plan> & { name: string; targets: string[] }) => ({
    id: 0,
    kind: "image",
    schedule: "",
    paths: [],
    excludes: [],
    skip_volumes: [],
    keep_last: 0,
    keep_daily: 7,
    keep_weekly: 4,
    keep_monthly: 12,
    bandwidth_kbps: 0,
    use_snapshot: true,
    enabled: true,
    storage_id: 2,
    ...p,
  });
  const plans = [
    plan({
      name: "Nachtsicherung",
      schedule: "0 22 * * *",
      targets: agents.map(target),
    }),
    plan({
      name: "Datenbanken stündlich",
      schedule: "15 * * * *",
      storage_id: 1,
      keep_last: 48,
      keep_daily: 0,
      keep_weekly: 0,
      keep_monthly: 0,
      targets: agents.slice(0, 1).map(target),
    }),
    plan({
      name: "Dateiserver werktags",
      schedule: "30 12 * * 1-5",
      storage_id: 3,
      targets: agents.slice(2, 4).map(target),
    }),
    plan({
      name: "Monatsarchiv",
      schedule: "0 3 1 * *",
      storage_id: 4,
      keep_daily: 0,
      keep_weekly: 0,
      extra: { keep_yearly: 7, verify: true, notify: "always" },
      targets: agents.slice(0, 40).map(target),
    }),
    plan({
      name: "Vor Wartung",
      storage_id: 1,
      keep_last: 3,
      keep_daily: 0,
      keep_weekly: 0,
      keep_monthly: 0,
      targets: agents.slice(0, 8).map(target),
    }),
  ].map((p, i) => planRow({ ...p, id: i + 1 }));
  const saved = (i: number) =>
    agents[i % 182 === UNSAVED ? UNSAVED - 1 : i % 182];
  const snapshots: Snapshot[] = Array.from({ length: 1248 }, (_, i) => ({
    id: String(1248 - i),
    agent_id: saved(i).id,
    hostname: saved(i).hostname,
    time: t - 480 - i * 320 - (i % 182 === LATE ? 5 * 86400 : 0),
    bytes: 120e9 + i * 1e8,
    kind: "image",
    plan_id: 1,
    plan_name: "Nachtsicherung",
    verified: i % 3 ? 0 : t - i * 320,
    verify_ok: i !== 6,
    verify_msg: i === 6 ? "Prüfsumme stimmt nicht überein" : "",
  }));
  const failures = [
    "Verbindung zum Agent unterbrochen",
    "Volumeschattenkopie konnte nicht erstellt werden",
    "Speicherziel nicht erreichbar",
  ];
  const history: Job[] = snapshots.slice(0, 400).map((s, i) => {
    const bad = i % 29 === 4;
    const took = 420 + ((i * 97) % 1500);
    return {
      id: 9000 - i,
      agent_id: s.agent_id,
      hostname: s.hostname,
      type: "backup",
      status: bad ? "failed" : i % 83 === 11 ? "canceled" : "success",
      percent: bad ? 41 : 100,
      created: s.time - took,
      created_by: "Zeitplan",
      started: s.time - took,
      finished: s.time,
      plan_id: 1,
      plan_name: "Nachtsicherung",
      snapshot_id: bad ? "" : s.id,
      message: bad ? failures[i % 3] : "",
      bytes: bad ? s.bytes * 0.41 : s.bytes,
      total: s.bytes,
    };
  });
  const day = (i: number) => {
    const d = new Date();
    d.setDate(d.getDate() - 29 + i);
    return d.toLocaleDateString("sv-SE");
  };
  const jobs: Job[] = [
    {
      id: 9101,
      agent_id: agents[0].id,
      type: "backup",
      status: "running",
      hostname: agents[0].hostname,
      created_by: "Zeitplan",
      started: t - 850,
      finished: 0,
      percent: 68,
      plan_id: 1,
      plan_name: "Nachtsicherung",
      message: "Daten werden übertragen",
      total: 100e9,
      bytes: 68e9,
      speed: 80e6,
      eta: 400,
    },
    {
      id: 9100,
      agent_id: agents[5].id,
      type: "backup",
      status: "running",
      hostname: agents[5].hostname,
      created_by: "Zeitplan",
      started: t - 1420,
      finished: 0,
      percent: 91,
      plan_id: 1,
      plan_name: "Nachtsicherung",
      message: "Integrität wird geprüft",
      total: 210e9,
      bytes: 191e9,
      speed: 134e6,
      eta: 141,
    },
    {
      id: 9099,
      agent_id: "",
      type: "verify",
      status: "running",
      hostname: "Server",
      snapshot_host: agents[2].hostname,
      created_by: "Admin",
      started: t - 2300,
      finished: 0,
      percent: 37,
      message: "Blöcke werden gelesen",
      total: 320e9,
      bytes: 118e9,
      speed: 210e6,
      eta: 960,
    },
    {
      id: 9098,
      agent_id: agents[9].id,
      type: "restore_files",
      status: "paused",
      hostname: agents[9].hostname,
      created_by: "Admin",
      started: t - 2600,
      finished: 0,
      percent: 22,
      message: "Pausiert",
      total: 18e9,
      bytes: 4e9,
    },
    {
      id: 9097,
      agent_id: agents[28].id,
      type: "update",
      status: "queued",
      hostname: agents[28].hostname,
      created_by: "Admin",
      created: t - 2700,
      started: 0,
      finished: 0,
      percent: 0,
      message: "Wartet auf den Agent",
    },
  ];
  return {
    agents: displayAgents,
    stores,
    plans,
    snapshots,
    history,
    user: {
      name: "Admin",
      role: "super",
      version: "Demo",
      delete_approval: true,
    },
    summary: {
      snapshots: 1248,
      systems_total: 182,
      server_name: "bastion-01",
      ok24: 176,
      failed24: 6,
      stale_days: 3,
      problems: [
        {
          id: agents[LATE].id,
          hostname: agents[LATE].hostname,
          last_backup: agents[LATE].last_backup!,
        },
      ],
    },
    metrics: plots.cpu.map((cpu, i): Sample => ({
      at: t - (18 - i) * 200,
      cpu_percent: cpu,
      ram_used_bytes: plots.ram[i] * 1024 ** 3,
      ram_total_bytes: 32 * 1024 ** 3,
      tx_bytes_per_second: (plots.tx[i] * 1e6) / 8,
      rx_bytes_per_second: (plots.rx[i] * 1e6) / 8,
    })),
    last: t - 480,
    days: Array.from({ length: 30 }, (_, i) => ({
      day: day(i),
      ok: 168 + ((i * 7) % 13),
      failed: [0, 2, 1, 0, 5, 1, 0, 3, 0, 1][i % 10],
    })),
    zone: "MEZ",
    restores: [
      ["restore_files", "SRV-FS01", "SRV-FS01", "14 Dateien wiederhergestellt"],
      ["restore_vm", "SRV-DC01", "HV-CL01-02", "VM SRV-DC01-test angelegt"],
      ["restore_image", "SRV-004", "SRV-004", "System wiederhergestellt"],
      ["restore_files", "SRV-DB01", "SRV-009", "Zielordner nicht beschreibbar"],
    ].map(([type, source, target_host, message], i) => ({
      id: 40 - i,
      job_id: 8000 - i,
      time: t - 86400 * (1 + i * 6),
      type,
      user: i % 2 ? "beispiel" : "Admin",
      source,
      snapshot_time: t - 86400 * (2 + i * 6),
      target_host,
      message,
    })),
    jobs,
    users: [
      ["Admin", "super", ""],
      ["beispiel", "admin", "ad"],
      ["backup-team", "operator", "ad"],
      ["wiederherstellung", "restore", ""],
      ["revision", "viewer", "ad"],
    ].map(([name, role, source], i) => ({
      id: i + 1,
      name,
      role,
      source,
      created: t - 86400 * (200 - i * 21),
    })),
    audit: [
      ["Admin", "login", "192.0.2.50"],
      ["beispiel", "plan_save", "3 Dateiserver werktags"],
      ["beispiel", "login", "192.0.2.51"],
      ["unbekannt", "login_failed", "192.0.2.77"],
      ["Admin", "storage_create", "Archiv /archiv"],
      ["Admin", "settings", ""],
      ["backup-team", "backup_now", "SRV-DB01 Plan 1"],
      ["Admin", "user_create", "revision (viewer)"],
      ["beispiel", "restore_files", "SRV-FS01 14 Pfade"],
    ].map(([user, action, detail], i) => ({
      time: t - 900 - i * 5400,
      user,
      action,
      detail,
    })),
    settings: {
      public_url: "https://bastion-01.example.com:8443",
      max_parallel_backups: "10",
      smtp_host: "mail.example.com",
      smtp_port: "587",
      smtp_from: "backup@example.com",
      notify_to: "it@example.com",
      notify_failure: "1",
      smtp_pass_set: "1",
      fingerprint: "",
      hostname: "bastion-01",
      address: "192.0.2.5/24",
      gateway: "192.0.2.1",
      dns: "192.0.2.2, 192.0.2.3",
      ntp: "192.0.2.2",
      webhook: "https://chat.example.com/hooks/backup",
    },
    certificate: {
      host: "backup.example.com",
      issuer: "CN=Firma Issuing CA",
      names: ["backup.example.com"],
      expires: t + 21 * 86400,
    },
    backup: {
      passphrase_set: true,
      time: "02:15",
      last: {
        time: t - 11 * 3600,
        ok: true,
        message: "Auf 2 Speicherziele kopiert",
        size: 38e6,
      },
    },
    rescue: {
      winpe: true,
      winpe_iso: true,
      linux: true,
      linux_iso: true,
      can_build: true,
    },
    requests: [
      {
        id: 1,
        kind: "snapshot",
        title: `Sicherung von ${snapshots[900].hostname} vom ${date(snapshots[900].time)} löschen`,
        snapshot_id: snapshots[900].id,
        user: "beispiel",
        own: false,
        time: t - 7200,
        state: "open",
      },
      {
        id: 2,
        kind: "snapshot",
        title: `Sicherung von ${snapshots[1100].hostname} vom ${date(t - 86400 * 60)} löschen`,
        user: "beispiel",
        own: false,
        time: t - 86400 * 3,
        state: "approved",
        by: "Admin",
      },
    ],
  };
}
export function demoDetail(d: Data, a: Agent): Detail {
  const n = Number(a.id) || a.hostname.length;
  const own = (x: { agent_id?: string; hostname: string }) =>
    x.agent_id === a.id || x.hostname === a.hostname;
  return {
    cpu: a.parentId
      ? [2, 4, 8][n % 3] + " vCPUs"
      : ["Intel Xeon Silver 4410Y", "AMD EPYC 9124", "Intel Xeon Gold 6426Y"][
          n % 3
        ],
    memory: [8, 16, 32, 64][n % 4] * 1024 ** 3,
    firmware: "uefi",
    disks: Array.from({ length: 1 + (n % 3) }, (_, i) => ({
      name: "Datenträger " + i,
      size: [240e9, 960e9, 1.92e12][(n + i) % 3],
    })),
    macs: ["52:54:00:" + [n, n * 3, n * 7].map(hex).join(":")],
    enrolled: now() - 86400 * (90 + n),
    snapshots: (d.snapshots ?? []).filter(own),
    jobs: [...d.jobs, ...(d.history ?? [])].filter(own).slice(0, 30),
    plans: a.plans ?? [],
  };
}
const hex = (n: number) => (n % 256).toString(16).padStart(2, "0");
export function demoTargets(d: Data): Target[] {
  return d.agents
    .filter((a) => a.hypervisor && a.platform !== "VMware ESXi")
    .map((a) => ({
      agent_id: a.id,
      hostname: a.hostname,
      online: a.online,
      target:
        a.platform === "Proxmox"
          ? {
              kind: "proxmox",
              image_vm: true,
              bridges: ["vmbr0", "vmbr1-restore"],
              storages: [
                { name: "ceph-vm", type: "rbd", free: 8.2e12 },
                { name: "local-lvm", type: "lvmthin", free: 1.1e12 },
              ],
            }
          : {
              kind: "hyperv",
              image_vm: true,
              switches: ["LAN", "Restore-Test"],
            },
    }));
}
const tree: Record<string, [string, number][]> = {
  "": [
    ["Daten", 0],
    ["Programme", 0],
    ["Benutzer", 0],
    ["pagefile.sys", 8e9],
  ],
  Daten: [
    ["Buchhaltung", 0],
    ["Projekte", 0],
    ["Preisliste.xlsx", 482e3],
    ["Vertrag Muster.docx", 96e3],
  ],
  "Daten/Projekte": [
    ["Umbau 2026", 0],
    ["Übersicht.pdf", 2.4e6],
  ],
  "Daten/Buchhaltung": [
    ["Rechnungen 2026.xlsx", 1.8e6],
    ["Rechnungen 2025.xlsx", 2.1e6],
  ],
};
export function demoFiles(path: string, q: string): Entry[] {
  const list = (dir: string) =>
    (tree[dir] ?? []).map(([name, size]) => ({
      name,
      path: (dir ? dir + "/" : "") + name,
      type: size ? "f" : "d",
      size,
      mtime: now() - 86400 * 9,
    }));
  return q
    ? Object.keys(tree)
        .flatMap(list)
        .filter((e) => e.name.toLowerCase().includes(q.toLowerCase()))
    : list(path);
}
// Ordner eines Systems, wie sie der Agent meldet
export function demoFolder(agent: Agent | undefined, path: string) {
  const windows = /windows/i.test(agent?.os ?? "");
  const sep = windows ? "\\" : "/";
  if (windows && !path)
    return {
      path: "",
      parent: "",
      entries: ["C:\\", "D:\\"].map((p) => ({
        name: p,
        path: p,
        dir: true,
        size: 0,
      })),
      total: 2,
    };
  const here = path || "/";
  const parts = here.split(sep).filter(Boolean);
  const names: [string, number][] =
    parts.length > (windows ? 1 : 0)
      ? parts.length > 3
        ? []
        : [
            ["Archiv", 0],
            ["Projekte", 0],
            ["Abbild.iso", 4.7e9],
            ["Notizen.txt", 8200],
          ]
      : (windows
          ? ["Daten", "Programme", "Users", "Windows"]
          : ["etc", "home", "opt", "srv", "var"]
        ).map((n) => [n, 0]);
  const base = here.endsWith(sep) ? here : here + sep;
  return {
    path: here,
    parent:
      parts.length > 1
        ? parts
            .slice(0, -1)
            .join(sep)
            .replace(/^(?!\w:)/, sep)
            .replace(/:$/, ":\\")
        : windows || !parts.length
          ? ""
          : "/",
    entries: names.map(([name, size]) => ({
      name,
      path: base + name,
      dir: !size,
      size,
    })),
    total: names.length,
  };
}
