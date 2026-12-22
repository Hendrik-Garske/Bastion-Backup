import { start } from "./app.mjs";
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";

let app, browser, origin;
before(async () => {
  app = await start("dist-server", 5197);
  ({ browser, origin } = app);
});
after(() => app?.stop());
const plan = {
  id: 3,
  name: "Dateien Büro",
  kind: "files",
  schedule: "*/20 6-18 * * 1-5",
  paths: ["/srv/daten"],
  excludes: ["*.tmp"],
  skip_volumes: null,
  keep_last: 5,
  keep_daily: 0,
  keep_weekly: 0,
  keep_monthly: 0,
  bandwidth_kbps: 777,
  use_snapshot: true,
  enabled: true,
  storage_id: 1,
  targets: ["group:Büro", "agent:2"],
};
const image = {
  ...plan,
  id: 4,
  name: "Nachts",
  kind: "image",
  schedule: "0 22 * * *",
  paths: null,
  excludes: null,
  targets: ["agent:1"],
};
const old = Math.floor(Date.now() / 1000) - 5000;
const snapshot = {
  id: "s1",
  agent_id: "2",
  hostname: "linux1",
  time: old,
  bytes: 5e9,
  kind: "image",
  plan_name: "Nachts",
};
const answers = {
  manual: {
    html:
      '<h2 id="im-notfall">Im Notfall</h2><p><a href="#Handbuch/löschschutz">Löschschutz im Text</a></p>' +
      "<p>Zeile</p>".repeat(60) +
      '<h2 id="2-schutz">2. Schutz</h2><h3 id="löschschutz">Löschschutz</h3><ul><li>Sperrfrist</li><li>Tage</li></ul>' +
      "<p>Zeile</p>".repeat(60),
  },
  dashboard: {
    snapshots: 77,
    systems_total: 5,
    server_name: "sicherung",
    last_backup_finished: old,
    failed24: 1,
    problems: null,
    warnings: null,
  },
  agents: [
    {
      id: "1",
      hostname: "host",
      os: "windows",
      os_version: "Windows Server 2025",
      online: true,
      ips: null,
      plans: null,
      version: "1.0.1",
      update_available: true,
      vms: [
        { id: "a", name: "Guest 1", state: "Running", cpus: 4, memory: 8e9 },
        { id: "b", name: "Old VM", gone: 15 },
      ],
      hypervisor: true,
      cluster_id: "CL-A",
    },
    {
      id: "2",
      hostname: "linux1",
      os: "linux",
      os_version: "Debian 13",
      online: true,
      ips: ["10.0.0.2"],
      version: "1.0.2",
    },
  ],
  storages: [1, 2].map((id) => ({
    id,
    volume_id: "shared",
    online: true,
    total: 5e12,
    free: 2e12,
    kind: "local",
    path: "/mnt/" + id,
    is_default: id === 1,
    snapshots: 3,
    name: "Ziel " + id,
  })),
  // `next` als Zeitstempel und als Text, je nach Stand des Servers
  plans: [
    { plan, agents: 4, guests: 0, next: old + 9000 },
    { plan: image, agents: 1, guests: 0, next: "morgen um zehn" },
  ],
  snapshots: [snapshot],
  "snapshots/s1": { volumes: [{ key: "/", label: "", bytes: 5e9 }] },
  "snapshots/s1/ls": {
    entries: [
      { name: "etc", path: "etc", type: "d", size: 0, mtime: old },
      { name: "a b.txt", path: "a b.txt", type: "f", size: 12, mtime: old },
    ],
    total: 2,
  },
  "agents/2/browse": { path: "/", parent: "", entries: [], total: 0 },
  "vm-targets": [
    {
      agent_id: "1",
      hostname: "host",
      online: true,
      target: { kind: "hyperv", image_vm: true, switches: ["LAN"] },
    },
  ],
  jobs: [
    {
      id: 7,
      type: "backup",
      status: "failed",
      hostname: "linux1",
      agent_id: "2",
      percent: 3,
      started: old,
      finished: old + 60,
      message: "Netz weg",
    },
  ],
  "jobs/7": { id: 7, type: "backup", hostname: "linux1", log: "Zeile eins" },
  "server/metrics": {
    samples: [1, 2, 3].map((i) => ({
      at: old + i * 60,
      cpu_percent: 10 * i,
      ram_used_bytes: 4e9,
      ram_total_bytes: 16e9,
      tx_bytes_per_second: 1e6,
      rx_bytes_per_second: 2e6,
    })),
  },
  stats: { days: [{ day: "2026-01-02", ok: 8, failed: 1 }], zone: "CET" },
  users: [{ id: 1, name: "Prüfer", role: "admin", created: old }],
  audit: [{ time: old, user: "Prüfer", action: "login", detail: "10.0.0.9" }],
  settings: { max_parallel_backups: "10", fingerprint: "AB:CD" },
  "settings/web-certificate": {},
  "server-backup": { passphrase_set: false, time: "02:00", last: null },
  "rescue-status": { linux_iso: true, can_build: true },
};
const event = {
  id: 42,
  hostname: "TEST-SSE",
  type: "backup",
  percent: 55,
  status: "running",
  started: 100,
};
const flow = (name, role, run, change = {}) =>
  test(name, async () => {
    const p = await browser.newPage({
      viewport: { width: 1600, height: 900 },
    });
    p.setDefaultTimeout(10000);
    let logged = false;
    const writes = [];
    const failures = [];
    p.on("pageerror", (e) => failures.push(e.message));
    await p.route("**/api/**", (route) => {
      const req = route.request();
      const url = new URL(req.url());
      const path = url.pathname.slice(5);
      const type = url.searchParams;
      if (req.method() !== "GET") {
        assert.equal(req.headers()["x-bastion"], "1");
        writes.push([
          req.method() + " " + path + url.search,
          path === "import-file"
            ? req.postData()
            : JSON.parse(req.postData() || "{}"),
        ]);
        if (path === "login") logged = true;
        if (path === "logout") logged = false;
        if (path === "users")
          return route.fulfill({
            status: 409,
            contentType: "text/plain",
            body: "benutzer existiert bereits",
          });
        return route.fulfill({
          json: {
            ok: "1",
            queued: 4,
            name: "jdoe@firma.example",
            role: "admin",
            code: "ABCD-1234",
            commands: { linux: "curl geheim-token", windows: "agent.exe" },
          },
        });
      }
      if (!logged)
        return route.fulfill({ status: 401, body: "nicht angemeldet" });
      if (path === "events")
        return route.fulfill({
          contentType: "text/event-stream",
          body: `data: ${JSON.stringify({ type: "job", data: change.event ?? event })}\n\n`,
        });
      if (path === "me")
        return route.fulfill({
          json: { name: "Prüfer", role, version: "9.9.9", ...change.me },
        });
      if (path === "jobs" && type.get("status") === "active")
        return route.fulfill({ json: [] });
      let answer = { ...answers, ...change }[path];
      if (typeof answer === "function") answer = answer(url);
      return answer === 404
        ? route.fulfill({ status: 404, body: "404 page not found" })
        : route.fulfill({ json: answer ?? [] });
    });
    // Bei offenem Fenster ist nur dessen Inhalt gemeint
    const click = async (name) =>
      ((await p.locator("dialog").count()) ? p.locator("dialog") : p)
        .getByRole("button", { name, exact: true })
        .first()
        .click();
    // Menüs gehören zur Seite: erst muss das vorige Fenster zu sein
    const menu = async (label, item) => {
      await p.locator("dialog.center").waitFor({ state: "detached" });
      await click("Aktionen " + label);
      await p.getByRole("menuitem", { name: item, exact: true }).click();
    };
    // Erst wenn das Fenster zu ist, gehört die Meldung zur letzten Aktion
    const said = async (text) => {
      await p.locator("dialog.center").waitFor({ state: "detached" });
      await p.locator('[role="status"]').filter({ hasText: text }).waitFor();
    };
    const page = (hash) => p.evaluate((h) => (location.hash = h), hash);
    // Der letzte schreibende Aufruf muss genau so aussehen
    const sent = (route, body) => {
      const [last, data] = writes.pop() ?? [];
      assert.equal(last, route);
      if (body) assert.deepEqual(data, body);
      return data;
    };
    try {
      await p.goto(origin);
      await p.locator("[name=name]").fill("user");
      await p.locator("[name=password]").fill("test");
      await click("Anmelden");
      await p.locator(".dashboard").waitFor();
      sent("POST login", { name: "user", password: "test" });
      await run({ p, click, menu, said, page, sent, writes });
      assert.deepEqual(writes, []);
      assert.deepEqual(failures, []);
    } finally {
      await p.close();
    }
  });

describe("Servermodus mit nachgebildeter API", { concurrency: 4 }, () => {
  flow(
    "Anzeige und Rechte eines Auditors",
    "viewer",
    async ({ p, click, page, sent }) => {
      await p.locator(".alerts", { hasText: "1 Sicherung fehl" }).waitFor();
      await p.getByText("8 erfolgreich").waitFor();
      // Belegung mit Einheit, bei zwei Zielen je eine Zeile
      assert.equal(await p.locator(".disk").count(), 2);
      await p.getByText("3 TB von 5 TB").first().waitFor();
      await page("Systeme");
      await p.getByLabel("VMs von host").click();
      assert.equal(await p.locator("tr.guest").count(), 1);
      // Ohne Rechte gibt es keine Aktionen
      for (const [hash, text] of [
        ["Systeme", "linux1"],
        ["Aktivitäten", "TEST-SSE"],
        ["Sicherungen", "Dateien Büro"],
        ["Wiederherstellung", "linux1"],
        ["Speicher", "Ziel 1"],
        ["Verwaltung", "9.9.9"],
      ]) {
        await page(hash);
        await p.locator("main").getByText(text).first().waitFor();
        assert.equal(await p.locator("main .primary").count(), 0, hash);
      }
      assert.equal(await p.getByRole("tab").count(), 2);
      await page("Verwaltung/Auslastung");
      await p.getByText("30 %", { exact: true }).waitFor();
      assert.equal(await p.locator(".chart").count(), 3);
      // Verwaltungsreiter bleiben auch über die Adresse gesperrt
      await page("Verwaltung/Benutzer");
      await p.getByText("9.9.9").waitFor();
      await p.getByText("Prüfer").click();
      await click("Abmelden");
      await p.locator("[name=password]").waitFor();
      sent("POST logout", {});
    },
  );
  flow(
    "Älterer Server ohne Messwerte",
    "viewer",
    async ({ p, page }) => {
      // Ohne Meldungen, aber nicht jedes System hat eine Sicherung
      await p.getByText("Keine offenen Meldungen").waitFor();
      // Letzte erfolgreiche Sicherung kommt dann aus den Vorgängen
      await p.getByText(/Letzte erfolgreiche Sicherung: .*Uhr/).waitFor();
      await page("Verwaltung/Auslastung");
      await p.getByText("Keine Messwerte verfügbar").first().waitFor();
      assert.equal(await p.getByText("Keine Messwerte verfügbar").count(), 3);
    },
    { "server/metrics": 404, dashboard: { snapshots: 77 } },
  );
  const recent = Math.floor(Date.now() / 1000) - 600;
  const calm = { ...answers.dashboard, failed24: 0 };
  flow(
    "Alles gesichert",
    "viewer",
    async ({ p }) => {
      await p.getByText("Alle Systeme gesichert").waitFor();
      assert.equal(await p.locator(".alerts").count(), 0);
    },
    {
      dashboard: calm,
      agents: [{ ...answers.agents[1], last_backup: recent }],
    },
  );
  // Ein Node fällt aus: die Übersicht zeigt es ohne Neuladen
  let asked = 0;
  const node = (id, more) => ({
    ...answers.agents[1],
    id,
    hostname: "node" + id,
    hypervisor: true,
    platform: "Proxmox",
    ...more,
  });
  flow(
    "Infrastruktur bleibt aktuell",
    "viewer",
    async ({ p }) => {
      const rows = p.locator(".nodes button");
      await rows.first().waitFor();
      assert.deepEqual(await rows.allInnerTexts(), [
        "PVE\n2 Nodes online",
        "node3\nOnline",
      ]);
      // Regulärer Abruf nach 10 Sekunden
      await rows
        .filter({ hasText: "1 von 2 Nodes online" })
        .waitFor({ timeout: 20000 });
      await rows.filter({ hasText: "node3" }).click();
      await p.locator("dialog").getByText("Proxmox").waitFor();
    },
    {
      // Kein Ereignis, das selbst einen vollen Abruf auslöst
      event,
      agents: () => {
        const down = ++asked > 1;
        const cluster = { cluster_id: "c1", cluster_name: "PVE" };
        return [
          node("1", cluster),
          node("2", { ...cluster, online: !down }),
          node("3"),
        ];
      },
    },
  );
  flow(
    "Neuer Server ohne Sicherung",
    "viewer",
    async ({ p }) => {
      await p.getByText("Noch keine Sicherung vorhanden").waitFor();
      assert.equal(await p.getByText("Alle Systeme gesichert").count(), 0);
    },
    { dashboard: { ...calm, snapshots: 0, last_backup_finished: null } },
  );
  flow(
    "Viele Meldungen",
    "viewer",
    async ({ p, click }) => {
      await p.locator(".alerts li").nth(4).waitFor();
      assert.equal(await p.locator(".alerts li").count(), 5);
      await click("Weitere anzeigen (3)");
      assert.equal(await p.locator(".alerts li").count(), 8);
    },
    {
      dashboard: {
        ...calm,
        problems: Array.from({ length: 8 }, (_, i) => ({
          id: "p" + i,
          hostname: "alt" + i,
          last_backup: 0,
        })),
      },
    },
  );
  flow(
    "Verlauf und Nachweis",
    "viewer",
    async ({ p, page }) => {
      // Erfolgreiche Wiederherstellungen stehen nur im Nachweis, andere im Verlauf
      await page("Aktivitäten/Verlauf");
      await p.getByRole("cell", { name: "kaputt", exact: true }).waitFor();
      assert.equal(await p.getByText("geklappt").count(), 0);
      // Der Titel vom Server geht vor dem Namen der Vorgangsart
      await p.getByText("3 Dateien nach kaputt zurückspielen").waitFor();
      await page("Wiederherstellung/Durchgeführt");
      await p.getByText("geklappt").first().waitFor();
    },
    {
      jobs: [
        ["failed", "kaputt"],
        ["success", "geklappt"],
      ].map(([status, hostname], i) => ({
        ...answers.jobs[0],
        id: 20 + i,
        type: "restore_files",
        title: `3 Dateien nach ${hostname} zurückspielen`,
        plan_name: "",
        status,
        hostname,
      })),
      restores: [
        {
          id: 1,
          job_id: 21,
          time: recent,
          type: "restore_files",
          user: "Prüfer",
          source: "geklappt",
          snapshot_time: recent,
          target_host: "geklappt",
          message: "ok",
        },
      ],
    },
  );
  flow("Systeme", "admin", async ({ p, click, menu, said, page, sent }) => {
    await page("Systeme");
    await menu("linux1", "Sicherung starten");
    await click("Sicherung starten");
    await said("1 Sicherung eingereiht");
    sent("POST agents/2/backup", { plan_id: 0 });
    await click("VMs von host");
    await menu("Guest 1", "Sicherung starten");
    await click("Sicherung starten");
    await said("1 Sicherung eingereiht");
    sent("POST agents/1/backup", { vms: ["Guest 1"] });
    await menu("host", "Agent aktualisieren");
    await click("Aktualisieren");
    await said("1 Agent-Update eingereiht");
    sent("POST agents/1/update");
    await menu("linux1", "System bearbeiten");
    await p.getByLabel("Gruppe").fill("Büro");
    await click("Speichern");
    await said("System gespeichert");
    sent("PATCH agents/2", { group: "Büro", machine_type: "" });
    // Zuweisen darf die übrigen Felder des Auftrags nicht verändern
    await menu("Guest 1", "Sicherungsauftrag zuweisen");
    await click("Zuweisen");
    await said("Guest 1 zugewiesen");
    sent("PUT plans/4", { ...image, targets: ["agent:1", "vm:1:a"] });
    await menu("linux1", "System entfernen");
    await click("Entfernen");
    await said("Deinstallation eingereiht");
    sent("POST agents/2/uninstall");
    await menu("linux1", "System entfernen");
    await p.getByText("Nur den Eintrag löschen").click();
    await p.getByLabel("Auch alle Sicherungen").check();
    await click("Entfernen");
    await said("linux1 entfernt");
    sent("DELETE agents/2?snapshots=1");
    await click("System hinzufügen");
    await p.locator(".choices").getByText("Linux").click();
    await click("Befehl erzeugen");
    await p.getByText("curl geheim-token").waitFor();
    sent("POST tokens", { label: "Linux", days: 1, uses: 1 });
    // Der Installationscode bleibt nur im Fenster
    assert.ok(
      !(await p
        .evaluate(
          () => JSON.stringify(localStorage) + JSON.stringify(sessionStorage),
        )
        .then((x) => x.includes("geheim"))),
    );
    await click("Fertig");
    assert.equal(await p.getByText("geheim-token").count(), 0);
    await click("System hinzufügen");
    await p.locator(".choices").getByText("VMware ESXi").click();
    for (const [k, v] of Object.entries({
      name: "VC",
      host: "vc.local",
      user: "root",
      password: " geheim ",
    }))
      await p.locator(`dialog [name=${k}]`).fill(v);
    await click("Verbinden");
    await said("VMware-Host wird verbunden");
    sent("POST vmware", {
      name: "VC",
      host: "vc.local",
      user: "root",
      password: " geheim ",
      proxy: "1",
    });
  });
  flow(
    "Aufträge und Speicher",
    "admin",
    async ({ p, click, menu, said, page, sent }) => {
      await page("Sicherungen");
      await click("Nachts");
      await p.locator("dialog").getByText("morgen um zehn").waitFor();
      await p.keyboard.press("Escape");
      await p.locator("dialog").waitFor({ state: "detached" });
      const next = p.locator("dialog").getByText("Weiter", { exact: true });
      // Umbenennen lässt Pfade, Ausschlüsse, Gruppen und Cron unverändert
      await menu("Dateien Büro", "Bearbeiten");
      await p.getByLabel("Name des Auftrags").fill("Dateien neu");
      for (let i = 0; i < 6; i++) await next.click();
      await click("Änderungen speichern");
      await said("Auftrag gespeichert");
      sent("PUT plans/3", { ...plan, name: "Dateien neu" });
      await menu("Nachts", "Bearbeiten");
      await next.click();
      await p.locator("dialog").getByText("Ziel 2").click();
      for (let i = 0; i < 4; i++) await next.click();
      await click("Änderungen speichern");
      await said("Auftrag gespeichert");
      sent("PUT plans/4?move=1", { ...image, storage_id: 2 });
      await click("Auftrag erstellen");
      await p.getByLabel("Name des Auftrags").fill("Neu");
      await p.getByLabel("linux1").check();
      for (let i = 0; i < 5; i++) await next.click();
      await click("Auftrag anlegen");
      await said("Auftrag gespeichert");
      const created = sent("POST plans");
      assert.deepEqual(created.targets, ["agent:2"]);
      assert.equal(created.schedule, "0 22 * * *");
      assert.equal(created.extra, undefined);
      await menu("Nachts", "Jetzt starten");
      await click("Jetzt starten");
      await said("4 Sicherungen eingereiht");
      sent("POST plans/4/run");
      await menu("Nachts", "Zeitplan anhalten");
      await said("Zeitplan angehalten");
      sent("PUT plans/4", { ...image, enabled: false });
      await menu("Nachts", "Löschen");
      await click("Löschen");
      await said("Auftrag gelöscht");
      sent("DELETE plans/4");
      await page("Speicher");
      await click("Speicherziel hinzufügen");
      await p.locator("dialog [name=name]").fill("Neu");
      await p.locator("dialog [name=path]").fill("/mnt/neu");
      await click("Hinzufügen");
      await said("Speicherziel angelegt");
      sent("POST storages", {
        name: "Neu",
        kind: "local",
        path: "/mnt/neu",
        username: "",
        password: "",
      });
      await menu("Ziel 2", "Als Standard festlegen");
      await said("Standard geändert");
      sent("PUT storages/2", { is_default: true });
    },
  );
  flow(
    "Auftrag für einzelne Ordner",
    "admin",
    async ({ p, click, said, page, sent }) => {
      await page("Sicherungen");
      await click("Auftrag erstellen");
      const next = p.locator("dialog").getByText("Weiter", { exact: true });
      await p.getByLabel("Name des Auftrags").fill("Ordner");
      await p.getByLabel("Guest 1").check();
      await p.getByLabel("linux1").check();
      await p.locator("dialog").getByText("Einzelne Ordner").click();
      // VMs lassen sich nur ganz sichern
      assert.equal(await p.getByLabel("Guest 1").count(), 0);
      await next.click();
      assert.ok(await next.isDisabled());
      const files = p.locator("dialog .files");
      await files.getByRole("button", { name: "srv" }).click();
      await files.getByLabel("daten").check();
      await files.getByRole("button", { name: "/srv" }).click();
      await files.getByLabel("etc").check();
      for (let i = 0; i < 4; i++) await next.click();
      await click("Durchsuchen");
      // Beginnt bei den gesicherten Ordnern
      assert.equal(await files.getByRole("button").count(), 2);
      await files.getByRole("button", { name: "/srv/daten" }).click();
      await files.getByLabel("temp").check();
      await files.getByLabel("abbild.iso").check();
      await files.getByRole("button", { name: "temp" }).click();
      // Alles darunter ist schon ausgelassen
      assert.ok(await files.getByLabel("alt.log").isDisabled());
      await p.getByLabel("Pfad eingeben").fill("*.tmp");
      await p.getByLabel("Pfad eingeben").press("Enter");
      await next.click();
      await p.locator("dialog").getByText("/srv/daten, /etc").waitFor();
      await click("Auftrag anlegen");
      await said("Auftrag gespeichert");
      const made = sent("POST plans");
      assert.equal(made.kind, "files");
      assert.deepEqual(made.paths, ["/srv/daten", "/etc"]);
      assert.deepEqual(made.excludes, [
        "/srv/daten/temp/*",
        "/srv/daten/abbild.iso",
        "*.tmp",
      ]);
      assert.deepEqual(made.targets, ["agent:2"]);
    },
    {
      "agents/2/browse": (url) => {
        const path = url.searchParams.get("path") || "/";
        const [folders, files] = {
          "/": [["etc", "srv"], []],
          "/srv": [["daten"], []],
          "/srv/daten": [["temp"], ["abbild.iso"]],
          "/srv/daten/temp": [[], ["alt.log"]],
        }[path];
        return {
          path,
          parent: path === "/" ? "" : path.replace(/\/[^/]*$/, "") || "/",
          entries: [...folders, ...files].map((name) => ({
            name,
            path: path.replace(/\/$/, "") + "/" + name,
            dir: folders.includes(name),
          })),
          total: folders.length + files.length,
        };
      },
    },
  );
  flow(
    "VMware-Verbindung ändern",
    "admin",
    async ({ p, click, menu, said, page, sent }) => {
      await page("Systeme");
      await menu("esx", "Verbindung ändern");
      await p.locator("dialog").getByText("Anmeldung abgelehnt").waitFor();
      assert.equal(
        await p.locator("dialog [name=host]").inputValue(),
        "192.0.2.9",
      );
      await p.locator("dialog [name=password]").fill(" neu ");
      await p.getByLabel("Zertifikat des Hosts wurde erneuert").check();
      await click("Speichern");
      await said("Verbindung wird geprüft");
      sent("PUT vmware/9", {
        name: "esx",
        host: "192.0.2.9",
        user: "root",
        password: " neu ",
        proxy: "2",
        reset_thumbprint: true,
      });
    },
    {
      agents: [
        ...answers.agents,
        {
          id: "9",
          hostname: "esx",
          os: "vmware",
          online: true,
          proxy: "2",
          proxy_host: "linux1",
          vms: [],
        },
      ],
      vmware: [
        {
          id: "9",
          name: "esx",
          host: "192.0.2.9",
          user: "root",
          proxy: "2",
          attach_status: "failed",
          attach_message: "Anmeldung abgelehnt",
        },
      ],
    },
  );
  flow(
    "Überwachung von außen",
    "admin",
    async ({ p, click, said, page, sent }) => {
      await page("Verwaltung/Benachrichtigungen");
      await p.getByText("Bearer monitor:0123456789abcdef").waitFor();
      await click("Neues Token");
      await click("Neues Token");
      await said("Einstellungen gespeichert");
      assert.match(sent("PUT settings").monitor_token, /^[0-9a-f]{32}$/);
      await click("Abschalten");
      await click("Abschalten");
      await said("Einstellungen gespeichert");
      sent("PUT settings", { monitor_token: "" });
    },
    { settings: { monitor_token: "0123456789abcdef" } },
  );
  const transfers = {
    snapshots: [{ ...snapshot, kind: "vm" }],
    "snapshots/s1": { volumes: [{ key: "VM-A", bytes: 5e9 }] },
  };
  flow(
    "Sicherung als Datei exportieren und importieren",
    "admin",
    async ({ p, click, page, said, sent }) => {
      const secret = "Müller geheim";
      const words = async (second) => {
        await p.locator("[name=password]").fill(secret);
        await p.locator("[name=password2]").fill(second);
      };
      await page("Wiederherstellung");
      await p.getByRole("button", { name: /^Aktionen linux1/ }).click();
      await p.getByRole("menuitem", { name: "Exportieren" }).click();
      await p.getByLabel("Umfang").selectOption("VM-A");
      await words("etwas anderes");
      await click("Exportieren");
      await p.getByText("stimmen nicht überein").waitFor();
      await p.getByLabel("Ziel").selectOption("folder");
      await p.locator("[name=folder]").fill("/mnt/usb");
      await words(secret);
      await click("Exportieren");
      await said("Export gestartet");
      sent("POST snapshots/s1/export", {
        passphrase: secret,
        volume: "VM-A",
        folder: "/mnt/usb",
      });
      await click("Datei importieren");
      await p.locator("[type=file]").setInputFiles({
        name: "pc.bastion",
        mimeType: "application/octet-stream",
        buffer: Buffer.from("Inhalt der Datei"),
      });
      await p.locator("[name=password]").fill(secret);
      const asked = p.waitForRequest(/import-file/);
      await click("Importieren");
      const head = (await asked).headers()["x-bastion-passphrase"];
      assert.equal(Buffer.from(head, "base64").toString(), secret);
      await said("Sicherung importiert");
      sent("POST import-file?target=");
      // Vorher prüft der Server Passwort und Anfang der Datei
      sent("POST import-file?check=1");
      await click("Datei importieren");
      await p.getByLabel("Quelle").selectOption("path");
      await p.locator("[name=path]").fill("/mnt/usb/pc.bastion");
      await p.locator("[name=password]").fill(secret);
      await click("Importieren");
      await said("Import gestartet");
      sent("POST import-file?path=%2Fmnt%2Fusb%2Fpc.bastion&target=");
    },
    transfers,
  );
  flow(
    "Vorgänge und Wiederherstellung",
    "admin",
    async ({ p, click, menu, said, page, sent }) => {
      await page("Aktivitäten");
      await p.getByRole("cell", { name: "TEST-SSE", exact: true }).waitFor();
      await click("Aktionen TEST-SSE 42");
      assert.ok(
        await p.getByRole("menuitem", { name: "Pausieren" }).isDisabled(),
      );
      await p.getByRole("menuitem", { name: "Abbrechen" }).click();
      await click("Vorgang abbrechen");
      await said("Abbruch angefordert");
      sent("POST jobs/42/cancel");
      await page("/jobs/7");
      await p.getByText("Zeile eins").waitFor();
      await click("Wiederholen");
      await said("Sicherung erneut eingereiht");
      sent("POST jobs/7/retry");
      await page("Wiederherstellung");
      const row = p
        .locator("tbody tr")
        .first()
        .getByRole("button", { name: /^Aktionen/ });
      const item = async (name) => {
        await row.click();
        await p.getByRole("menuitem", { name, exact: true }).click();
      };
      await item("Integrität prüfen");
      await said("Prüfung eingereiht");
      sent("POST snapshots/s1/verify");
      await item("Dauerhaft aufbewahren");
      await said("dauerhaft aufbewahrt");
      sent("POST snapshots/s1/keep", { keep: true });
      const next = p.locator("dialog").getByText("Weiter", { exact: true });
      await item("Wiederherstellen");
      await next.click();
      await p.getByLabel("a b.txt", { exact: true }).check();
      assert.equal(
        await p.getByLabel("a b.txt herunterladen").getAttribute("href"),
        "/api/snapshots/s1/download?vol=%2F&path=a+b.txt",
      );
      await next.click();
      await click("Wiederherstellung starten");
      await said("Wiederherstellung eingereiht");
      sent("POST snapshots/s1/restore", {
        agent_id: "2",
        volume: "/",
        paths: ["a b.txt"],
        target: "",
        overwrite: "rename",
      });
      await item("Wiederherstellen");
      await p.locator("dialog").getByText("Ganzes System").click();
      await next.click();
      await next.click();
      await click("Wiederherstellung starten");
      await p.locator("output", { hasText: "ABCD-1234" }).waitFor();
      sent("POST snapshots/s1/restore-image", {
        mode: "media",
        delay_sec: 60,
        message: "",
      });
      await click("Fertig");
      await item("Wiederherstellen");
      await p.locator("dialog").getByText("Als neue virtuelle").click();
      await next.click();
      await p.getByLabel("Name der VM").waitFor();
      await next.click();
      await click("Wiederherstellung starten");
      await said("Wiederherstellung eingereiht");
      sent("POST snapshots/s1/restore-vm", {
        agent_id: "1",
        restore_mode: "test",
        name: "linux1-restore",
        network: "",
        start: true,
        recovery_switch: "LAN",
        cpus: 4,
        memory_mib: 8192,
        volume: "",
      });
      await item("Löschen");
      await p.locator("dialog").getByText("endgültig löschen?").waitFor();
      await click("Endgültig löschen");
      await said("Sicherung gelöscht");
      sent("DELETE snapshots/s1");
    },
  );
  // Ohne Neuladen und nicht erst beim nächsten vollen Abruf nach einer Minute
  let calls = 0;
  flow(
    "Fertige Sicherung erscheint sofort",
    "operator",
    async ({ p, page }) => {
      await page("Wiederherstellung");
      await p.getByRole("cell", { name: "NEU-FERTIG", exact: true }).waitFor();
      await page("Aktivitäten/Verlauf");
      const row = p.locator("tbody tr", { hasText: "NEU-FERTIG" }).first();
      // Der Vorgang meldet keine Größe, sie kommt aus der Sicherung
      await row.getByRole("button").first().click();
      await p.locator("dialog").getByText("7 GB", { exact: true }).waitFor();
    },
    {
      event: {
        ...event,
        hostname: "NEU-FERTIG",
        status: "success",
        finished: 200,
        bytes: 0,
        snapshot_id: "neu",
      },
      snapshots: () =>
        ++calls > 1
          ? [
              { ...snapshot, id: "neu", hostname: "NEU-FERTIG", bytes: 7e9 },
              snapshot,
            ]
          : [snapshot],
    },
  );
  // Eine Host-Sicherung enthält mehrere VMs: ohne Auswahl geht es nicht weiter
  flow(
    "VM aus einer Host-Sicherung",
    "admin",
    async ({ p, click, said, page, sent }) => {
      await page("Wiederherstellung");
      await p
        .getByRole("button", { name: /^Aktionen/ })
        .first()
        .click();
      await p
        .getByRole("menuitem", { name: "Wiederherstellen", exact: true })
        .click();
      const dialog = p.locator("dialog"),
        next = dialog.getByText("Weiter", { exact: true });
      const guest = p.getByLabel("Virtuelle Maschine");
      await guest.locator("option", { hasText: "sql-01" }).waitFor({
        state: "attached",
      });
      assert.ok(await next.isDisabled());
      await guest.selectOption("sql-01");
      await next.click();
      assert.equal(
        await p.getByLabel("Name der VM").inputValue(),
        "sql-01-restore",
      );
      await next.click();
      await click("Wiederherstellung starten");
      await said("Wiederherstellung eingereiht");
      sent("POST snapshots/v1/restore-vm", {
        agent_id: "1",
        restore_mode: "test",
        name: "sql-01-restore",
        network: "",
        start: true,
        volume: "sql-01",
      });
    },
    {
      snapshots: [
        { ...snapshot, id: "v1", agent_id: "1", hostname: "host", kind: "vm" },
      ],
      "snapshots/v1": {
        volumes: [
          { key: "app-01", label: "", bytes: 5e9 },
          { key: "sql-01", label: "", bytes: 9e9 },
        ],
      },
    },
  );
  flow(
    "Freigaben, Löschschutz und Active Directory",
    "super",
    async ({ p, click, menu, said, page, sent, writes }) => {
      await p.getByText("2 Löschanträge warten auf Freigabe").waitFor();
      await page("Wiederherstellung");
      const item = async (name) => {
        await p
          .locator("tbody tr")
          .first()
          .getByRole("button", { name: /^Aktionen/ })
          .click();
        return p.getByRole("menuitem", { name });
      };
      await (await item("Löschung beantragen")).click();
      await click("Löschung beantragen");
      await said("Ein zweiter Administrator muss zustimmen");
      sent("POST deletion-requests", { snapshot_id: "s1" });

      await page("Verwaltung/Freigaben");
      const row = (text) => p.locator("tbody tr", { hasText: text });
      // Den eigenen Antrag kann man nur zurückziehen
      await row("Eigener").getByText("Wartet auf zweite Person").waitFor();
      assert.equal(
        await row("Eigener")
          .getByRole("button", { name: "Genehmigen" })
          .count(),
        0,
      );
      await row("Eigener")
        .getByRole("button", { name: "Zurückziehen" })
        .click();
      await click("Zurückziehen");
      await said("Antrag zurückgezogen");
      sent("POST deletion-requests/6/reject");
      await row("Fremder").getByRole("button", { name: "Genehmigen" }).click();
      await click("Genehmigen und löschen");
      await said("Sicherung gelöscht");
      sent("POST deletion-requests/5/approve");

      await click("Löschschutz");
      await p.getByLabel("Neue Sicherungen sperren für").fill("14");
      await click("Speichern");
      await p.getByText("Einstellungen gespeichert").waitFor();
      sent("PUT settings", { lock_days: "14" });
      await click("Abschalten beantragen");
      await p.getByText("Abschalten beantragt", { exact: true }).waitFor();
      sent("POST deletion-requests", { approval_off: true });
      await click("Schließen");

      await page("Verwaltung/Benutzer");
      await p.getByRole("cell", { name: "Active Directory" }).waitFor();
      await click("Aktionen Prüfer");
      assert.ok(
        await p.getByRole("menuitem", { name: "Entfernen" }).isDisabled(),
      );
      await p.keyboard.press("Escape");
      await click("Active Directory");
      await p.getByLabel("Gruppe der Administratoren").fill("Backup-Admins");
      await click("Speichern");
      await p.getByText("Einstellungen gespeichert").waitFor();
      sent("PUT settings", { ad_group_admin: "Backup-Admins" });
      await p.getByLabel("Benutzername").fill("jdoe");
      await p.locator("dialog [name=password]").fill("geheim");
      await click("Testen");
      await p.getByText("jdoe@firma.example darf sich anmelden").waitFor();
      sent("POST settings/test-directory", {
        name: "jdoe",
        password: "geheim",
      });
      assert.deepEqual(writes, []);
    },
    {
      me: { delete_approval: true },
      users: [
        { id: 1, name: "Prüfer", role: "super", created: old, source: "" },
        {
          id: 2,
          name: "jdoe@firma.example",
          role: "admin",
          created: old,
          source: "ad",
        },
      ],
      settings: { ad_domain: "firma.example", ad_server: "dc1.firma.example" },
      "deletion-requests": [
        ["Eigener", 6, true],
        ["Fremder", 5, false],
      ].map(([title, id, own]) => ({
        id,
        title,
        own,
        kind: "snapshot",
        user: own ? "Prüfer" : "jdoe@firma.example",
        time: old,
        state: "open",
      })),
    },
  );
  flow(
    "Gesperrte Sicherung und Restore-Operator",
    "restore",
    async ({ p, click, page }) => {
      await page("Wiederherstellung");
      const open = () =>
        p
          .getByRole("button", { name: /^Aktionen/ })
          .first()
          .click();
      await open();
      const names = await p.getByRole("menuitem").allInnerTexts();
      assert.deepEqual(
        names.map((n) => n.trim()),
        ["Wiederherstellen", "Integrität prüfen", "Exportieren"],
      );
      await p.getByRole("menuitem", { name: "Wiederherstellen" }).click();
      // Ganze Systeme darf diese Rolle ebenfalls zurückspielen
      const whole = p.locator("dialog button", { hasText: "Ganzes System" });
      await whole.waitFor();
      assert.ok(await whole.isEnabled());
      await click("Schließen");
      await p.locator("tbody button").first().click();
      await p.getByText("Löschen gesperrt bis").waitFor();
    },
    { snapshots: [{ ...snapshot, locked_until: 4e9 }] },
  );
  flow("Handbuch", "viewer", async ({ p, page }) => {
    await page("Handbuch");
    await p.getByRole("heading", { name: "Im Notfall" }).waitFor();
    const top = (name) =>
      p
        .getByRole("heading", { name })
        .evaluate(
          (h) =>
            h.getBoundingClientRect().top -
            h.closest("article").getBoundingClientRect().top,
        );
    // Verweis im Text, auch ein zweites Mal
    for (let i = 0; i < 2; i++) {
      await p.locator("article").evaluate((a) => (a.scrollTop = 0));
      await p.getByRole("link", { name: "Löschschutz im Text" }).click();
      await p.waitForFunction(
        () => document.querySelector("article").scrollTop > 200,
      );
      assert.ok(Math.abs(await top("Löschschutz")) < 40);
    }
    assert.equal(
      await p.locator(".contents [aria-current]").innerText(),
      "2. Schutz",
    );
    await p.getByLabel("Handbuch durchsuchen").fill("sperrfrist tage");
    const hits = p.locator(".contents a");
    assert.equal(await hits.count(), 1);
    assert.match(await hits.innerText(), /Löschschutz[^]*Sperrfrist/);
    await p.getByLabel("Handbuch durchsuchen").fill("gibtesnicht");
    await p.getByText("Keine Treffer.").waitFor();
    // Gedruckt wird nur der Text, und zwar ganz
    await p.emulateMedia({ media: "print" });
    assert.equal(await p.locator("aside").isVisible(), false);
    assert.equal(await p.locator(".contents").isVisible(), false);
    assert.ok(
      await p.locator("article").evaluate((a) => a.clientHeight > 1500),
    );
  });
  flow("Verwaltung", "admin", async ({ p, click, said, page, sent }) => {
    await page("Verwaltung");
    await p.getByLabel("Gleichzeitige Sicherungen").fill("4");
    await click("Speichern");
    await said("Einstellungen gespeichert");
    // Nur der geänderte Wert geht an den Server
    sent("PUT settings", { max_parallel_backups: "4" });
    await page("Verwaltung/Benutzer");
    await click("Benutzer anlegen");
    await p.locator("dialog [name=name]").fill("neu");
    await p.locator("dialog [name=password]").fill("nur-ein-Test-1");
    await click("Anlegen");
    // Fehlertext des Servers erscheint im Fenster
    await p.getByText("Benutzer existiert bereits").waitFor();
    sent("POST users", {
      name: "neu",
      password: "nur-ein-Test-1",
      role: "operator",
    });
    await click("Abbrechen");
    await page("Verwaltung/Netzwerk");
    await p.getByText("Im Server noch nicht verfügbar").waitFor();
    await page("Verwaltung/Zertifikate");
    await p.getByText("AB:CD").waitFor();
    await page("Verwaltung/Updates und Wartung");
    await p.getByLabel("Passphrase").fill("nur-ein-Test-1234");
    await p
      .locator("form", { hasText: "Passphrase" })
      .getByText("Speichern")
      .click();
    await said("Server-Sicherung gespeichert");
    sent("PUT server-backup", {
      passphrase: "nur-ein-Test-1234",
      time: "02:00",
    });
    await click("Jetzt bereinigen");
    await said("Bereinigung gestartet");
    sent("POST maintenance/gc");
    await click("Rettungsmedien neu erstellen");
    await said("Rettungssystem wird gebaut");
    sent("POST rescue/build");
    // Beispieldaten dürfen im Serverbetrieb nirgends auftauchen
    for (const hash of [
      "Übersicht",
      "Systeme",
      "Sicherungen",
      "Wiederherstellung",
      "Aktivitäten/Verlauf",
      "Speicher",
      "Verwaltung/Protokolle",
    ]) {
      await page(hash);
      await p.locator("main .panel").first().waitFor();
      const text = await p.locator("body").innerText();
      assert.ok(!/SRV-|NAS 0|bastion-01|firma\.local|Demo/.test(text), hash);
    }
  });
});
