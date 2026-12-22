package server

import (
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"bastion/internal/layout"
	"bastion/internal/proto"
	"bastion/internal/repo"
)

func (s *Server) adminRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/login", s.handleLogin)
	mux.HandleFunc("GET /api/monitor", s.handleMonitor)
	mux.HandleFunc("POST /api/logout", s.handleLogout)
	mux.HandleFunc("POST /api/rescue/login", s.handleRescueLogin)
	mux.HandleFunc("GET /api/me", s.admin("viewer", func(w http.ResponseWriter, r *http.Request, u *user) {
		writeJSON(w, map[string]any{"name": u.Name, "role": u.Role, "version": proto.Version, "restore_queue_hours": restoreQueueHours,
			"source": u.Source, "delete_approval": s.approvalNeeded()})
	}))
	mux.HandleFunc("GET /api/dashboard", s.admin("viewer", s.handleDashboard))
	mux.HandleFunc("GET /api/server/metrics", s.admin("viewer", s.handleServerMetrics))
	mux.HandleFunc("GET /api/stats", s.admin("viewer", s.handleStats))
	mux.HandleFunc("GET /api/events", s.admin("viewer", s.handleEvents))
	mux.HandleFunc("GET /api/storages", s.admin("viewer", s.handleStorages))
	mux.HandleFunc("POST /api/storages", s.admin("admin", s.handleStorageCreate))
	mux.HandleFunc("PUT /api/storages/{id}", s.admin("admin", s.handleStorageUpdate))
	mux.HandleFunc("DELETE /api/storages/{id}", s.admin("admin", s.handleStorageDelete))
	mux.HandleFunc("GET /api/storages/browse", s.admin("admin", s.handleStorageBrowse))
	mux.HandleFunc("POST /api/plans/{id}/move", s.admin("admin", s.handlePlanMove))
	mux.HandleFunc("GET /api/snapshots/{id}/search", s.admin("files", s.handleSearch))

	mux.HandleFunc("GET /api/agents", s.admin("viewer", s.handleAgents))
	mux.HandleFunc("GET /api/agents/{id}", s.admin("viewer", s.handleAgent))
	mux.HandleFunc("GET /api/agents/{id}/browse", s.admin("admin", s.handleAgentBrowse))
	mux.HandleFunc("PATCH /api/agents/{id}", s.admin("operator", s.handleAgentPatch))
	mux.HandleFunc("DELETE /api/agents/{id}", s.admin("admin", s.handleAgentDelete))
	mux.HandleFunc("GET /api/vmware", s.admin("viewer", s.handleVMwareHosts))
	mux.HandleFunc("POST /api/vmware", s.admin("admin", s.handleVMwareCreate))
	mux.HandleFunc("POST /api/vmware/{id}/confirm", s.admin("admin", s.handleVMwareConfirm))
	mux.HandleFunc("PUT /api/vmware/{id}", s.admin("admin", s.handleVMwareUpdate))
	mux.HandleFunc("POST /api/agents/{id}/backup", s.admin("operator", s.handleAgentBackup))
	mux.HandleFunc("GET /api/agents/{id}/vms/{vm}", s.admin("viewer", s.handleVM))
	mux.HandleFunc("POST /api/agents/{id}/update", s.admin("admin", s.handleAgentUpdate))
	mux.HandleFunc("POST /api/agents/{id}/uninstall", s.admin("admin", s.handleAgentUninstall))
	mux.HandleFunc("POST /api/agents/{id}/merge", s.admin("admin", s.handleAgentMerge))

	mux.HandleFunc("GET /api/plan-machines", s.admin("viewer", s.handlePlanInventory))
	mux.HandleFunc("GET /api/plans", s.admin("viewer", s.handlePlans))
	mux.HandleFunc("POST /api/plans", s.admin("admin", s.handlePlanSave))
	mux.HandleFunc("PUT /api/plans/{id}", s.admin("admin", s.handlePlanSave))
	mux.HandleFunc("DELETE /api/plans/{id}", s.admin("admin", s.handlePlanDelete))
	mux.HandleFunc("POST /api/plans/{id}/run", s.admin("operator", s.handlePlanRun))

	mux.HandleFunc("GET /api/jobs", s.admin("viewer", s.handleJobs))
	mux.HandleFunc("GET /api/jobs/{id}", s.admin("viewer", s.handleJob))
	mux.HandleFunc("GET /api/restores", s.admin("viewer", s.handleRestores))
	mux.HandleFunc("GET /api/restores.csv", s.admin("viewer", s.handleRestoresCSV))
	mux.HandleFunc("POST /api/jobs/{id}/retry", s.admin("operator", s.handleJobRetry))
	mux.HandleFunc("POST /api/jobs/{id}/cancel", s.admin("files", s.handleJobCancel))

	mux.HandleFunc("GET /api/snapshots", s.admin("viewer", s.handleSnapshots))
	mux.HandleFunc("GET /api/snapshots/{id}", s.admin("viewer", s.handleSnapshot))
	mux.HandleFunc("DELETE /api/snapshots/{id}", s.admin("admin", s.handleSnapshotDelete))
	mux.HandleFunc("GET /api/deletion-requests", s.admin("admin", s.handleDeletionRequests))
	mux.HandleFunc("POST /api/deletion-requests", s.admin("admin", s.handleDeletionRequest))
	mux.HandleFunc("POST /api/deletion-requests/{id}/approve", s.admin("admin", s.handleDeletionDecision(true)))
	mux.HandleFunc("POST /api/deletion-requests/{id}/reject", s.admin("admin", s.handleDeletionDecision(false)))
	mux.HandleFunc("POST /api/snapshots/{id}/keep", s.admin("operator", s.handleSnapshotKeep))
	mux.HandleFunc("GET /api/snapshots/{id}/ls", s.admin("files", s.handleLs))
	mux.HandleFunc("GET /api/snapshots/{id}/download", s.admin("files", s.handleDownloadFile))
	mux.HandleFunc("POST /api/snapshots/{id}/restore", s.admin("files", s.handleRestoreFiles))
	mux.HandleFunc("POST /api/snapshots/{id}/restore-image", s.admin("restore", s.handleRestoreImage))
	mux.HandleFunc("POST /api/snapshots/{id}/restore-vm", s.admin("restore", s.handleRestoreVM))
	for _, method := range []string{"GET", "POST", "PUT", "DELETE"} {
		mux.HandleFunc(method+" /api/boot-tests", s.admin("admin", s.handleBootTest))
	}
	mux.HandleFunc("GET /api/boot-tests/list", s.admin("admin", s.handleBootTestList))
	mux.HandleFunc("GET /api/identity-notices", s.admin("admin", s.handleIdentityNotices))
	mux.HandleFunc("GET /api/vm-targets", s.admin("viewer", s.handleVMTargets))

	mux.HandleFunc("GET /api/tokens", s.admin("admin", s.handleTokens))
	mux.HandleFunc("POST /api/tokens", s.admin("admin", s.handleTokenCreate))
	mux.HandleFunc("POST /api/snapshots/{id}/export", s.admin("restore", s.handleExport))
	mux.HandleFunc("GET /api/exports/{token}", s.admin("restore", s.handleExportDownload))
	mux.HandleFunc("POST /api/import-file", s.admin("admin", s.handleImportFile))
	mux.HandleFunc("POST /api/import", s.admin("admin", s.handleImport))
	mux.HandleFunc("GET /api/acronis", s.admin("admin", s.handleAcronisSources))
	mux.HandleFunc("POST /api/acronis", s.admin("admin", s.handleAcronisCreate))
	mux.HandleFunc("PUT /api/acronis/{id}", s.admin("admin", s.handleAcronisUpdate))
	mux.HandleFunc("DELETE /api/acronis/{id}", s.admin("admin", s.handleAcronisDelete))
	mux.HandleFunc("POST /api/acronis/{id}/scan", s.admin("admin", s.handleAcronisScan))
	mux.HandleFunc("DELETE /api/tokens/{hash}", s.admin("admin", s.handleTokenDelete))
	mux.HandleFunc("GET /api/install-info", s.admin("viewer", s.handleInstallInfo))
	mux.HandleFunc("POST /api/agent-binaries/rescan", s.admin("admin", func(w http.ResponseWriter, r *http.Request, u *user) {
		s.scanAgentBinaries()
		writeJSON(w, listBinaries())
	}))

	mux.HandleFunc("GET /api/credentials", s.admin("admin", s.handleCredentials))
	mux.HandleFunc("POST /api/credentials", s.admin("admin", s.handleCredentialCreate))
	mux.HandleFunc("DELETE /api/credentials/{id}", s.admin("admin", s.handleCredentialDelete))
	mux.HandleFunc("POST /api/discover/ldap", s.admin("admin", s.handleDiscoverLDAP))
	mux.HandleFunc("POST /api/discover/scan", s.admin("admin", s.handleDiscoverScan))
	mux.HandleFunc("GET /api/rollouts", s.admin("viewer", s.handleRollouts))
	mux.HandleFunc("POST /api/rollouts", s.admin("admin", s.handleRolloutCreate))
	mux.HandleFunc("POST /api/rollouts/{id}/retry", s.admin("admin", s.handleRolloutRetry))
	mux.HandleFunc("POST /api/rollouts/check", s.admin("admin", s.handleRolloutCheck))
	mux.HandleFunc("POST /api/snapshots/{id}/verify", s.admin("files", s.handleSnapshotVerify))
	mux.HandleFunc("GET /api/server-backup", s.admin("admin", s.handleServerBackupStatus))
	mux.HandleFunc("PUT /api/server-backup", s.admin("admin", s.handleServerBackupSave))
	mux.HandleFunc("POST /api/server-backup/run", s.admin("admin", s.handleServerBackupRun))
	mux.HandleFunc("GET /api/server-backup/download", s.admin("admin", s.handleServerBackupDownload))
	mux.HandleFunc("DELETE /api/rollouts/{id}", s.admin("admin", func(w http.ResponseWriter, r *http.Request, u *user) {
		s.db.Exec(`DELETE FROM rollouts WHERE id=?`, r.PathValue("id"))
		writeJSON(w, map[string]string{"ok": "1"})
	}))

	mux.HandleFunc("GET /api/manual", s.admin("viewer", handleManual))
	mux.HandleFunc("GET /api/settings", s.admin("admin", s.handleSettings))
	for _, method := range []string{"GET", "POST", "DELETE"} {
		mux.HandleFunc(method+" /api/settings/web-certificate", s.admin("admin", s.handleWebCertificate))
	}
	mux.HandleFunc("PUT /api/settings", s.admin("admin", s.handleSettingsSave))
	mux.HandleFunc("POST /api/settings/test-mail", s.admin("admin", func(w http.ResponseWriter, r *http.Request, u *user) {
		if err := s.sendMail("[Bastion] Test", "Die E-Mail-Benachrichtigung funktioniert."); err != nil {
			httpErr(w, 400, "%v", err)
			return
		}
		writeJSON(w, map[string]string{"ok": "1"})
	}))
	mux.HandleFunc("POST /api/settings/test-directory", s.admin("super", s.handleDirectoryTest))
	mux.HandleFunc("GET /api/users", s.admin("admin", s.handleUsers))
	mux.HandleFunc("POST /api/users", s.admin("admin", s.handleUserCreate))
	mux.HandleFunc("DELETE /api/users/{id}", s.admin("admin", s.handleUserDelete))
	mux.HandleFunc("POST /api/password", s.admin("viewer", s.handlePassword))
	mux.HandleFunc("GET /api/audit", s.admin("admin", s.handleAudit))
	mux.HandleFunc("POST /api/maintenance/gc", s.admin("admin", func(w http.ResponseWriter, r *http.Request, u *user) {
		s.bg("runGC", func() { s.runGC(u.Name) })
		writeJSON(w, map[string]string{"ok": "Bereinigung gestartet"})
	}))
	mux.HandleFunc("POST /api/maintenance/scrub", s.admin("admin", func(w http.ResponseWriter, r *http.Request, u *user) {
		s.bg("runScrub", func() { s.runScrub(u.Name) })
		writeJSON(w, map[string]string{"ok": "Integritätsprüfung gestartet"})
	}))
	mux.HandleFunc("GET /api/rescue-status", s.admin("viewer", s.handleRescueStatus))
	mux.HandleFunc("POST /api/rescue/build", s.admin("admin", func(w http.ResponseWriter, r *http.Request, u *user) {
		id, err := s.startRescueBuild(u.Name)
		if err != nil {
			httpErr(w, 409, "%v", err)
			return
		}
		s.audit(u.Name, "rescue_build", "")
		writeJSON(w, map[string]any{"job_id": id})
	}))
	mux.HandleFunc("GET /api/rescue/kit/{kind}", s.admin("admin", s.handleRescueKit))
	mux.HandleFunc("POST /api/rescue/upload", s.admin("admin", s.handleRescueUpload))
	mux.HandleFunc("GET /api/rescue/file/{name}", s.admin("operator", func(w http.ResponseWriter, r *http.Request, u *user) {
		switch name := r.PathValue("name"); name {
		case "bastion-rescue-winpe.iso", "bastion-rescue-linux.iso":
			w.Header().Set("Content-Disposition", "attachment; filename="+name)
			http.ServeFile(w, r, s.path("rescue", name))
		default:
			httpErr(w, 404, "unbekannte Datei")
		}
	}))
}

func pathID(r *http.Request) int64 {
	id, _ := strconv.ParseInt(r.PathValue("id"), 10, 64)
	return id
}

// ---------- dashboard ----------

func (s *Server) handleDashboard(w http.ResponseWriter, r *http.Request, u *user) {
	d := map[string]any{}
	var agents, online, ok24, failed24, running, queued int
	var snaps int
	var logical int64
	s.db.QueryRow(`SELECT COUNT(*), COALESCE(SUM(last_seen>?),0) FROM agents WHERE removed=0 AND imported=0`, now()-120).Scan(&agents, &online)
	s.db.QueryRow(`SELECT COALESCE(SUM(status='success'),0), COALESCE(SUM(status='failed'),0) FROM jobs WHERE type='backup' AND status IN ('success','failed') AND finished>?`, now()-86400).Scan(&ok24, &failed24)
	s.db.QueryRow(`SELECT COALESCE(SUM(status IN ('running','waiting')),0), COALESCE(SUM(status='queued'),0) FROM jobs WHERE status IN ('queued','running','waiting')`).Scan(&running, &queued)
	s.db.QueryRow(`SELECT COUNT(*), COALESCE(SUM(bytes),0) FROM snapshots WHERE deleted=0`).Scan(&snaps, &logical)
	// machines as the list shows them: agents plus the VMs of the hosts
	var guests int
	var finished *int64 // NULL without a successful backup
	s.db.QueryRow(`SELECT COUNT(*) FROM vms WHERE gone=0 AND agent_id IN (SELECT id FROM agents WHERE removed=0 AND imported=0)`).Scan(&guests)
	s.db.QueryRow(`SELECT MAX(finished) FROM jobs WHERE type='backup' AND status='success'`).Scan(&finished)
	d["systems_total"], d["last_backup_finished"] = agents+guests, finished
	d["server_name"], _ = os.Hostname()
	var stats repoStats
	json.Unmarshal([]byte(s.setting("repo_stats", "{}")), &stats)
	d["agents"], d["online"], d["ok24"], d["failed24"], d["running"], d["queued"] = agents, online, ok24, failed24, running, queued
	d["snapshots"], d["logical_bytes"], d["repo"] = snaps, logical, stats
	var scrub map[string]any
	json.Unmarshal([]byte(s.setting("scrub_result", "null")), &scrub)
	d["scrub"] = scrub

	// machines without a recent backup; with notify_stale_days = 0 (off)
	// only those that never had one
	stale := s.settingInt("notify_stale_days", 3)
	cutoff := int64(1)
	if stale > 0 {
		cutoff = now() - int64(stale)*86400
	}
	rows, err := s.db.Query(`SELECT a.id,a.hostname,a.last_seen,COALESCE(MAX(sn.time),0) FROM agents a
		LEFT JOIN snapshots sn ON sn.agent_id=a.id AND sn.deleted=0 WHERE a.removed=0 AND a.imported=0 GROUP BY a.id HAVING COALESCE(MAX(sn.time),0) < ? ORDER BY a.hostname`, cutoff)
	if err != nil {
		httpErr(w, 500, "Rechner ohne aktuelles Backup konnten nicht geladen werden: %v", err)
		return
	}
	var problems []map[string]any
	for rows.Next() {
		var id, host string
		var seen, last int64
		rows.Scan(&id, &host, &seen, &last)
		problems = append(problems, map[string]any{"id": id, "hostname": host, "last_seen": seen, "last_backup": last})
	}
	rows.Close()
	d["problems"] = problems
	d["stale_days"] = stale
	d["warnings"] = s.setupWarnings()
	d["recent"] = s.queryJobs(`WHERE 1=1`, nil, 12)
	writeJSON(w, d)
}

// ---------- agents ----------

type agentRow struct {
	MachineType string   `json:"machine_type,omitempty"`
	Hypervisor  bool     `json:"hypervisor,omitempty"`
	ID          string   `json:"id"`
	Hostname    string   `json:"hostname"`
	OS          string   `json:"os"`
	OSVersion   string   `json:"os_version"`
	Arch        string   `json:"arch"`
	Version     string   `json:"version"`
	IPs         []string `json:"ips"`
	Group       string   `json:"group"`
	LastSeen    int64    `json:"last_seen"`
	Online      bool     `json:"online"`
	LastBackup  int64    `json:"last_backup"`
	LastStatus  string   `json:"last_status"`
	Running     string   `json:"running"`
	Plans       []string `json:"plans"`
	Snapshots   int      `json:"snapshots"`
	Update      bool     `json:"update_available"`
	Removed     int64    `json:"removed,omitempty"`
	Imported    bool     `json:"imported,omitempty"` // placeholder for imported backups
	Proxy       string   `json:"proxy,omitempty"`    // VMware host: agent that reads it
	ProxyHost   string   `json:"proxy_host,omitempty"`
	VMs         []vmRow  `json:"vms,omitempty"` // Hyper-V host
	// Volumes the agent reported in its disk layout, for the volume
	// selection of image backups.
	Volumes []layout.VolumeInfo `json:"volumes,omitempty"`
}

// layoutVolumes lists the volumes of a stored layout.
func layoutVolumes(stored string) []layout.VolumeInfo {
	var m layout.Machine
	if stored == "" || json.Unmarshal([]byte(stored), &m) != nil {
		return nil
	}
	return m.Volumes()
}

func (s *Server) handleAgents(w http.ResponseWriter, r *http.Request, u *user) {
	rows, err := s.db.Query(`SELECT a.id,a.hostname,a.os,a.os_version,a.arch,COALESCE(a.version,''),a.ips,a.grp,a.last_seen,
		COALESCE((SELECT MAX(time) FROM snapshots WHERE agent_id=a.id AND deleted=0),0),
		COALESCE((SELECT COUNT(*) FROM snapshots WHERE agent_id=a.id AND deleted=0),0),
		COALESCE((SELECT status FROM jobs WHERE agent_id=a.id AND type='backup' AND status NOT IN ('queued','running') ORDER BY id DESC LIMIT 1),''),
		COALESCE((SELECT type FROM jobs WHERE agent_id=a.id AND status IN ('running','waiting') LIMIT 1),''),a.removed,a.machine_type,COALESCE(a.vm_target,'')<>'',COALESCE(a.layout,''),COALESCE(a.imported,0)<>0,
		a.proxy,COALESCE((SELECT hostname FROM agents p WHERE p.id=a.proxy),'')
		FROM agents a ORDER BY a.removed>0, lower(a.hostname)`)
	if err != nil {
		httpErr(w, 500, "%v", err)
		return
	}
	defer rows.Close()
	planNames := s.planNamesByAgent()
	vms := s.listVMs("")
	out := []agentRow{}
	for rows.Next() {
		var a agentRow
		var ips, lay string
		if err := rows.Scan(&a.ID, &a.Hostname, &a.OS, &a.OSVersion, &a.Arch, &a.Version, &ips, &a.Group, &a.LastSeen, &a.LastBackup, &a.Snapshots, &a.LastStatus, &a.Running, &a.Removed, &a.MachineType, &a.Hypervisor, &lay, &a.Imported, &a.Proxy, &a.ProxyHost); err != nil {
			s.log.Printf("Rechner %s lesen: %v", a.ID, err)
		}
		json.Unmarshal([]byte(ips), &a.IPs)
		a.Volumes = layoutVolumes(lay)
		a.Online = now()-a.LastSeen < 120 && a.Removed == 0
		a.Plans = planNames[a.ID]
		a.VMs = vms[a.ID]
		if b, ok := agentBinaryFor(a.OS, a.Arch); ok && b.Version != "" && b.Version != a.Version && !a.Imported {
			a.Update = true
		}
		out = append(out, a)
	}
	// Reuse the VM inventory: collecting it again would read all VM snapshots twice.
	if r.URL.Query().Get("health") == "1" {
		health, err := s.backupHealthWithVMs(vms)
		if err != nil {
			httpErr(w, 500, "%v", err)
			return
		}
		writeJSON(w, map[string]any{
			"agents": out, "health": health, "at": now(),
			"stale_days": s.settingInt("notify_stale_days", 3),
		})
		return
	}
	writeJSON(w, out)
}

func (s *Server) planNamesByAgent() map[string][]string {
	res := map[string][]string{}
	rows, err := s.db.Query(`SELECT id FROM plans`)
	if err != nil {
		return res
	}
	var ids []int64
	for rows.Next() {
		var id int64
		rows.Scan(&id)
		ids = append(ids, id)
	}
	rows.Close()
	for _, id := range ids {
		p, err := s.getPlan(id)
		if err != nil {
			continue
		}
		for _, a := range s.planAgents(p) {
			res[a] = append(res[a], p.Name)
		}
	}
	return res
}

func (s *Server) handleAgent(w http.ResponseWriter, r *http.Request, u *user) {
	id := r.PathValue("id")
	var a agentRow
	var ips, macs, lay, replaces string
	var enrolled int64
	err := s.db.QueryRow(`SELECT id,hostname,os,os_version,arch,COALESCE(version,''),ips,macs,grp,last_seen,layout,enrolled,removed,replaces,machine_type,COALESCE(vm_target,'')<>'',COALESCE(imported,0)<>0,
		proxy,COALESCE((SELECT hostname FROM agents p WHERE p.id=agents.proxy),'') FROM agents WHERE id=?`, id).
		Scan(&a.ID, &a.Hostname, &a.OS, &a.OSVersion, &a.Arch, &a.Version, &ips, &macs, &a.Group, &a.LastSeen, &lay, &enrolled, &a.Removed, &replaces, &a.MachineType, &a.Hypervisor, &a.Imported, &a.Proxy, &a.ProxyHost)
	if err != nil {
		httpErr(w, 404, "Agent nicht gefunden")
		return
	}
	json.Unmarshal([]byte(ips), &a.IPs)
	a.Online = now()-a.LastSeen < 120 && a.Removed == 0
	var m *layout.Machine
	json.Unmarshal([]byte(lay), &m)
	var macList []string
	json.Unmarshal([]byte(macs), &macList)
	var prev map[string]any
	if replaces != "" {
		var host string
		var seen, snaps int64
		if s.db.QueryRow(`SELECT hostname,last_seen,(SELECT COUNT(*) FROM snapshots WHERE agent_id=agents.id AND deleted=0) FROM agents WHERE id=?`, replaces).
			Scan(&host, &seen, &snaps) == nil {
			prev = map[string]any{"id": replaces, "hostname": host, "last_seen": seen, "snapshots": snaps}
		}
	}
	writeJSON(w, map[string]any{
		"agent": a, "macs": macList, "layout": m, "enrolled": enrolled, "replaces": prev, "clones": s.cloneInfo(id),
		"snapshots":   s.querySnapshots(`WHERE agent_id=? AND deleted=0`, []any{id}, 500),
		"test_scopes": s.machineTestScopes(id),
		"jobs":        s.queryJobs(`WHERE j.agent_id=?`, []any{id}, 30),
		"plans":       s.planNamesByAgent()[id],
		"vms":         s.listVMs(id)[id],
	})
}

func (s *Server) handleAgentPatch(w http.ResponseWriter, r *http.Request, u *user) {
	var req struct {
		Group       *string `json:"group"`
		MachineType *string `json:"machine_type"`
	}
	if err := readJSON(r, &req); err != nil {
		httpErr(w, 400, "ungültige Anfrage")
		return
	}
	if req.MachineType != nil {
		switch *req.MachineType {
		case "", "server", "pc", "vm":
		default:
			httpErr(w, 400, "Unbekannter Maschinentyp")
			return
		}
	}
	if req.Group != nil {
		*req.Group = strings.TrimSpace(*req.Group)
	}
	id := r.PathValue("id")
	res, err := s.db.Exec(`UPDATE agents SET grp=COALESCE(?,grp),machine_type=COALESCE(?,machine_type) WHERE id=?`, req.Group, req.MachineType, id)
	if err != nil {
		httpErr(w, 500, "%v", err)
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		httpErr(w, 404, "Maschine nicht gefunden")
		return
	}
	if req.Group != nil {
		s.audit(u.Name, "agent_group", id+" → "+*req.Group)
	}
	if req.MachineType != nil {
		s.audit(u.Name, "machine_type", id+" → "+*req.MachineType)
	}
	writeJSON(w, map[string]string{"ok": "1"})
}

func (s *Server) handleAgentDelete(w http.ResponseWriter, r *http.Request, u *user) {
	id := r.PathValue("id")
	resp := map[string]any{"ok": "1"}
	if r.URL.Query().Get("snapshots") == "1" {
		var host string
		var n int
		s.db.QueryRow(`SELECT hostname FROM agents WHERE id=?`, id).Scan(&host)
		s.db.QueryRow(`SELECT COUNT(*) FROM snapshots WHERE agent_id=? AND deleted=0`, id).Scan(&n)
		if n > 0 && s.approvalNeeded() {
			if err := s.requestDeletion(reqAgent, id, fmt.Sprintf("Alle %d Sicherungen von %s löschen", n, host), u); err != nil {
				httpErr(w, 409, "%v", err)
				return
			}
			resp["requested"] = true
		} else if _, locked, err := s.dropSnapshots(s.db, "agent_id", id); err != nil {
			httpErr(w, 500, "%v", err)
			return
		} else if locked > 0 {
			resp["locked"] = locked
		}
	}
	s.detachVMware(id, u.Name)
	s.db.Exec(`DELETE FROM restore_tokens WHERE agent_id=? OR job_id IN (SELECT id FROM jobs WHERE agent_id=?)`, id, id)
	s.db.Exec(`DELETE FROM agents WHERE id=?`, id)
	s.db.Exec(`DELETE FROM vms WHERE agent_id=?`, id)
	s.db.Exec(`DELETE FROM plan_targets WHERE target=? OR instr(target,?)=1`, "agent:"+id, "vm:"+id+":")
	s.db.Exec(`UPDATE jobs SET status='canceled',finished=? WHERE agent_id=? AND status IN ('queued','running','waiting')`, now(), id)
	s.audit(u.Name, "agent_delete", id)
	writeJSON(w, resp)
}

// handleAgentMerge moves the history of the agent a reinstalled machine
// replaces (backups, jobs, plan memberships, group) to the new agent and
// removes the old entry. Only an administrator can confirm this.
func (s *Server) handleAgentMerge(w http.ResponseWriter, r *http.Request, u *user) {
	id := r.PathValue("id")
	var old, grp, machineType string
	if err := s.db.QueryRow(`SELECT replaces FROM agents WHERE id=?`, id).Scan(&old); err != nil || old == "" {
		httpErr(w, 404, "kein Vorgänger zum Übernehmen")
		return
	}
	var running int
	s.db.QueryRow(`SELECT COUNT(*) FROM jobs WHERE agent_id IN (?,?) AND status IN ('running','waiting')`, id, old).Scan(&running)
	if running > 0 {
		httpErr(w, 409, "Erst nach Ende der laufenden Aufträge möglich")
		return
	}
	s.db.QueryRow(`SELECT grp,machine_type FROM agents WHERE id=?`, old).Scan(&grp, &machineType)
	tx, err := s.db.Begin()
	if err != nil {
		httpErr(w, 500, "%v", err)
		return
	}
	defer tx.Rollback()
	steps := []struct {
		q    string
		args []any
	}{
		{`UPDATE snapshots SET agent_id=? WHERE agent_id=?`, []any{id, old}},
		{`UPDATE jobs SET agent_id=? WHERE agent_id=?`, []any{id, old}},
		{`UPDATE restore_tokens SET agent_id=? WHERE agent_id=?`, []any{id, old}},
		// VMs the new agent has reported already win
		{`UPDATE OR IGNORE vms SET agent_id=? WHERE agent_id=?`, []any{id, old}},
		{`DELETE FROM vms WHERE agent_id=?`, []any{old}},
		{`INSERT OR IGNORE INTO plan_targets(plan_id,target) SELECT plan_id,? FROM plan_targets WHERE target=?`, []any{"agent:" + id, "agent:" + old}},
		{`DELETE FROM plan_targets WHERE target=?`, []any{"agent:" + old}},
		{`INSERT OR IGNORE INTO plan_targets(plan_id,target) SELECT plan_id,? || substr(target,length(?)+1) FROM plan_targets WHERE instr(target,?)=1`, []any{"vm:" + id + ":", "vm:" + old + ":", "vm:" + old + ":"}},
		{`DELETE FROM plan_targets WHERE instr(target,?)=1`, []any{"vm:" + old + ":"}},
		{`UPDATE agents SET grp=CASE WHEN grp='' THEN ? ELSE grp END, machine_type=CASE WHEN machine_type='' THEN ? ELSE machine_type END, replaces='' WHERE id=?`, []any{grp, machineType, id}},
		{`UPDATE agents SET replaces=? WHERE replaces=?`, []any{id, old}},
		{`DELETE FROM agents WHERE id=?`, []any{old}},
	}
	for _, st := range steps {
		if _, err := tx.Exec(st.q, st.args...); err != nil {
			httpErr(w, 500, "%v", err)
			return
		}
	}
	if err := tx.Commit(); err != nil {
		httpErr(w, 500, "%v", err)
		return
	}
	s.audit(u.Name, "agent_merge", old+" → "+id)
	writeJSON(w, map[string]string{"ok": "1"})
}

func (s *Server) handleAgentBackup(w http.ResponseWriter, r *http.Request, u *user) {
	var req struct {
		PlanID int64 `json:"plan_id"`
		// VMs backs up only these VMs of a Hyper-V host, once and without
		// a plan: the retention of the plans does not see the backup
		VMs       []string `json:"vms"`
		GuestPlan bool     `json:"guest_plan"`
		// SkipVolumes leaves volumes out of a one-time image backup.
		SkipVolumes []string `json:"skip_volumes"`
	}
	if err := readJSON(r, &req); err != nil && r.ContentLength != 0 {
		httpErr(w, 400, "Ungültige Backup-Anfrage")
		return
	}
	if req.GuestPlan && req.PlanID <= 0 {
		httpErr(w, 400, "Backup-Plan fehlt")
		return
	}

	id := r.PathValue("id")
	params := proto.BackupParams{PlanID: req.PlanID, Kind: "image", UseSnapshot: true}
	if req.PlanID == 0 {
		for _, v := range req.SkipVolumes {
			if v = strings.TrimSpace(v); v != "" {
				params.SkipVolumes = append(params.SkipVolumes, v)
			}
		}
	}
	var agentOS string
	s.db.QueryRow(`SELECT os FROM agents WHERE id=?`, id).Scan(&agentOS)
	if len(req.VMs) > 0 {
		req.PlanID = 0
		params = proto.BackupParams{Kind: proto.KindVM, Paths: req.VMs}
	} else if req.PlanID > 0 {
		p, err := s.getPlan(req.PlanID)
		if err != nil {
			httpErr(w, 404, "Plan nicht gefunden")
			return
		}
		params.Kind = p.Kind
		if req.GuestPlan {
			params.Kind = proto.KindVM
		}
		var group string
		x := p.selection()
		if s.db.QueryRow(`SELECT grp FROM agents WHERE id=? AND removed=0`, id).Scan(&group) != nil ||
			(params.Kind == proto.KindVM && p.Kind != proto.KindVM && len(x.guests[id]) == 0) ||
			((params.Kind != proto.KindVM || p.Kind == proto.KindVM) && !x.includes(id, group)) {
			httpErr(w, 400, "Maschine gehört nicht zu diesem Plan")
			return
		}
	}
	if agentOS == "vmware" && params.Kind != proto.KindVM {
		httpErr(w, 400, "Von einem VMware-Host lassen sich nur VMs sichern (Plan mit Backup-Art „VMs“)")
		return
	}
	jid, err := s.enqueue(id, req.PlanID, proto.JobBackup, params, u.Name)
	if err != nil {
		httpErr(w, 409, "%v", err)
		return
	}
	what := fmt.Sprintf("Plan %d", req.PlanID)
	if len(req.VMs) > 0 {
		what = "VMs " + strings.Join(req.VMs, ", ")
	}
	s.audit(u.Name, "backup_now", id+" "+what)
	writeJSON(w, map[string]any{"job_id": jid})
}

func (s *Server) updateJob(agentID, by string) (int64, error) {
	var osName, arch, ver string
	if err := s.db.QueryRow(`SELECT os,arch,COALESCE(version,'') FROM agents WHERE id=?`, agentID).Scan(&osName, &arch, &ver); err != nil {
		return 0, fmt.Errorf("Agent nicht gefunden")
	}
	b, ok := agentBinaryFor(osName, arch)
	if !ok || b.Version == "" {
		return 0, fmt.Errorf("keine Agent-Version für %s-%s auf dem Server (data/agents/%s-%s/)", osName, arch, osName, arch)
	}
	if b.Version == ver {
		return 0, fmt.Errorf("Agent ist bereits auf Version %s", ver)
	}
	return s.enqueue(agentID, 0, proto.JobUpdate, proto.UpdateParams{
		Version: b.Version, Path: "/api/agent/download/" + b.Path, SHA256: b.SHA256, Signature: b.Signature}, by)
}

func (s *Server) handleAgentUpdate(w http.ResponseWriter, r *http.Request, u *user) {
	// agent files copied into data/agents since the last scan would
	// otherwise go out with the old checksum ("Prüfsumme des Updates falsch")
	s.scanAgentBinaries()
	ids := []string{r.PathValue("id")}
	if ids[0] == "all" {
		ids = nil
		grp := r.URL.Query().Get("group")
		rows, err := s.db.Query(`SELECT id FROM agents WHERE removed=0 AND imported=0 AND proxy='' AND (?='' OR grp=?)`, grp, grp)
		if err != nil {
			httpErr(w, 500, "Rechner konnten nicht geladen werden: %v", err)
			return
		}
		for rows.Next() {
			var id string
			rows.Scan(&id)
			ids = append(ids, id)
		}
		rows.Close()
	}
	var queued int
	var errs []string
	for _, id := range ids {
		if _, err := s.updateJob(id, u.Name); err != nil {
			errs = append(errs, err.Error())
		} else {
			queued++
		}
	}
	s.audit(u.Name, "agent_update", fmt.Sprintf("%d Agents", queued))
	if queued == 0 && len(errs) > 0 {
		httpErr(w, 409, "%s", errs[0])
		return
	}
	writeJSON(w, map[string]any{"queued": queued})
}

func (s *Server) handleAgentUninstall(w http.ResponseWriter, r *http.Request, u *user) {
	id := r.PathValue("id")
	var proxy string
	if s.db.QueryRow(`SELECT COALESCE(proxy,'') FROM agents WHERE id=?`, id).Scan(&proxy) == nil && proxy != "" {
		// a VMware host has nothing installed: the proxy forgets it
		s.detachVMware(id, u.Name)
		s.db.Exec(`UPDATE agents SET removed=?,secret_hash='' WHERE id=?`, now(), id)
		s.db.Exec(`UPDATE jobs SET status='canceled',message='VMware-Host entfernt',finished=? WHERE agent_id=? AND status IN ('queued','waiting')`, now(), id)
		s.audit(u.Name, "vmware", "VMware-Host "+id+" entfernt")
		s.publish("agent", map[string]any{"id": id, "online": false, "removed": true})
		writeJSON(w, map[string]any{"job_id": 0})
		return
	}
	jid, err := s.enqueue(id, 0, proto.JobUninstall, struct{}{}, u.Name)
	if err != nil {
		httpErr(w, 500, "%v", err)
		return
	}
	s.audit(u.Name, "agent_uninstall", id)
	writeJSON(w, map[string]any{"job_id": jid})
}

// ---------- plans ----------

func (s *Server) handlePlans(w http.ResponseWriter, r *http.Request, u *user) {
	inventory, err := s.planInventory()
	if err != nil {
		httpErr(w, 500, "%v", err)
		return
	}
	rows, err := s.db.Query(`SELECT id FROM plans ORDER BY name`)
	if err != nil {
		httpErr(w, 500, "%v", err)
		return
	}
	var ids []int64
	for rows.Next() {
		var id int64
		rows.Scan(&id)
		ids = append(ids, id)
	}
	rows.Close()
	out := []map[string]any{}
	for _, id := range ids {
		p, err := s.getPlan(id)
		if err != nil {
			continue
		}
		var next int64 // unix seconds; 0 without a run ahead
		if sch, err := cronParser.Parse(p.Schedule); err == nil && p.Enabled {
			next = sch.Next(time.Now()).Unix()
		}
		agents, guests := p.counts(inventory)
		out = append(out, map[string]any{"plan": p, "agents": agents + guests, "guests": guests, "next": next})
	}
	writeJSON(w, out)
}

func (s *Server) handlePlanSave(w http.ResponseWriter, r *http.Request, u *user) {
	var p plan
	if err := readJSON(r, &p); err != nil {
		httpErr(w, 400, "ungültige Anfrage: %v", err)
		return
	}
	p.Name = strings.TrimSpace(p.Name)
	if p.Name == "" {
		httpErr(w, 400, "Name fehlt")
		return
	}
	if p.Kind != "image" && p.Kind != "files" && p.Kind != proto.KindVM {
		httpErr(w, 400, "Art muss image, files oder vm sein")
		return
	}
	for _, target := range p.Targets {
		if strings.HasPrefix(target, "vm:") {
			host, id, ok := strings.Cut(target[3:], ":")
			if p.Kind != "image" || !ok || host == "" || id == "" {
				httpErr(w, 400, "VMs über den Host benötigen einen Image-Plan")
				return
			}
		}
	}
	if p.KeepLast < 0 || p.KeepDaily < 0 || p.KeepWeekly < 0 || p.KeepMonthly < 0 || p.BandwidthKBps < 0 {
		httpErr(w, 400, "Aufbewahrung und Bandbreite dürfen nicht negativ sein (0 = alle behalten bzw. unbegrenzt)")
		return
	}
	if p.Schedule != "" {
		if _, err := cronParser.Parse(p.Schedule); err != nil {
			httpErr(w, 400, "Zeitplan ungültig: %v", err)
			return
		}
	}
	clean := func(in []string) []string {
		out := []string{}
		for _, x := range in {
			if x = strings.TrimSpace(x); x != "" {
				out = append(out, x)
			}
		}
		return out
	}
	p.Paths, p.Excludes, p.SkipVolumes = clean(p.Paths), clean(p.Excludes), clean(p.SkipVolumes)
	if p.Kind == "files" && len(p.Paths) == 0 {
		httpErr(w, 400, "Für Datei-Backups mindestens einen Pfad angeben")
		return
	}
	if p.Kind == "image" {
		p.Paths = nil
	} else {
		p.SkipVolumes = []string{}
	}
	if p.StorageID != 0 {
		if _, err := s.storeByID(p.StorageID); err != nil {
			httpErr(w, 400, "Speicherort: %v", err)
			return
		}
	}
	id := pathID(r)
	oldStorage := int64(0)
	if id != 0 {
		oldStorage = s.planStorage(id)
	}
	tx, err := s.db.Begin()
	if err != nil {
		httpErr(w, 500, "%v", err)
		return
	}
	defer tx.Rollback()
	if id == 0 {
		res, err := tx.Exec(`INSERT INTO plans(name,kind,schedule,paths,excludes,keep_last,keep_daily,keep_weekly,keep_monthly,bandwidth_kbps,use_snapshot,enabled,storage_id,skip_volumes,created)
			VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, p.Name, p.Kind, p.Schedule, jsonStr(p.Paths), jsonStr(p.Excludes), p.KeepLast, p.KeepDaily,
			p.KeepWeekly, p.KeepMonthly, p.BandwidthKBps, p.UseSnapshot, p.Enabled, p.StorageID, jsonStr(p.SkipVolumes), now())
		if err != nil {
			httpErr(w, 500, "%v", err)
			return
		}
		id, _ = res.LastInsertId()
	} else {
		res, err := tx.Exec(`UPDATE plans SET name=?,kind=?,schedule=?,paths=?,excludes=?,keep_last=?,keep_daily=?,keep_weekly=?,keep_monthly=?,bandwidth_kbps=?,use_snapshot=?,enabled=?,storage_id=?,skip_volumes=? WHERE id=?`,
			p.Name, p.Kind, p.Schedule, jsonStr(p.Paths), jsonStr(p.Excludes), p.KeepLast, p.KeepDaily, p.KeepWeekly, p.KeepMonthly,
			p.BandwidthKBps, p.UseSnapshot, p.Enabled, p.StorageID, jsonStr(p.SkipVolumes), id)
		if err != nil {
			httpErr(w, 500, "%v", err)
			return
		}
		if n, _ := res.RowsAffected(); n == 0 {
			httpErr(w, 404, "Plan nicht gefunden")
			return
		}
	}
	if _, err = tx.Exec(`DELETE FROM plan_targets WHERE plan_id=?`, id); err != nil {
		httpErr(w, 500, "%v", err)
		return
	}
	stmt, err := tx.Prepare(`INSERT OR IGNORE INTO plan_targets(plan_id,target) VALUES(?,?)`)
	if err != nil {
		httpErr(w, 500, "%v", err)
		return
	}
	defer stmt.Close()
	for _, target := range p.Targets {
		if _, err = stmt.Exec(id, target); err != nil {
			httpErr(w, 500, "%v", err)
			return
		}
	}
	if err = tx.Commit(); err != nil {
		httpErr(w, 500, "%v", err)
		return
	}
	s.audit(u.Name, "plan_save", fmt.Sprintf("%d %s", id, p.Name))
	resp := map[string]any{"id": id}
	if newStorage := s.planStorage(id); oldStorage != 0 && newStorage != oldStorage && r.URL.Query().Get("move") == "1" {
		job, err := s.startMove(id, newStorage, u.Name)
		if err != nil {
			resp["move_error"] = err.Error()
		} else {
			resp["move_job"] = job
		}
	}
	writeJSON(w, resp)
}

func (s *Server) handlePlanMove(w http.ResponseWriter, r *http.Request, u *user) {
	id := pathID(r)
	to := int64(0)
	if id == 0 {
		// backups without a plan: the target comes with the request
		var req struct {
			To int64 `json:"to"`
		}
		if err := readJSON(r, &req); err != nil || req.To == 0 {
			httpErr(w, 400, "Ziel-Speicherort angeben")
			return
		}
		to = req.To
	} else {
		if _, err := s.getPlan(id); err != nil {
			httpErr(w, 404, "Plan nicht gefunden")
			return
		}
		to = s.planStorage(id)
	}
	job, err := s.startMove(id, to, u.Name)
	if err != nil {
		httpErr(w, 409, "%v", err)
		return
	}
	s.audit(u.Name, "plan_move", fmt.Sprint(id))
	writeJSON(w, map[string]any{"job_id": job})
}

// handleStats feeds the dashboard charts.
func (s *Server) handleStats(w http.ResponseWriter, r *http.Request, u *user) {
	type day struct {
		Day     string `json:"day"`
		OK      int    `json:"ok"`
		Failed  int    `json:"failed"`
		NewByte int64  `json:"new_bytes"`
	}
	n := 14
	if r.URL.Query().Get("days") == "30" {
		n = 30
	}
	days := make([]day, n)
	idx := map[string]int{}
	current := time.Now()
	start := current.AddDate(0, 0, 1-n)
	for i := range days {
		d := start.AddDate(0, 0, i).Format("2006-01-02")
		days[i].Day = d
		idx[d] = i
	}
	from := time.Date(start.Year(), start.Month(), start.Day(), 0, 0, 0, 0, time.Local).Unix()
	rows, err := s.db.Query(`SELECT finished,status FROM jobs WHERE type='backup' AND finished>=? AND status IN ('success','failed')`, from)
	if err == nil {
		for rows.Next() {
			var t int64
			var st string
			rows.Scan(&t, &st)
			if i, ok := idx[time.Unix(t, 0).Format("2006-01-02")]; ok {
				if st == "success" {
					days[i].OK++
				} else {
					days[i].Failed++
				}
			}
		}
		rows.Close()
	}
	if rows, err := s.db.Query(`SELECT time,new_bytes FROM snapshots WHERE time>=?`, from); err == nil {
		for rows.Next() {
			var t, b int64
			rows.Scan(&t, &b)
			if i, ok := idx[time.Unix(t, 0).Format("2006-01-02")]; ok {
				days[i].NewByte += b
			}
		}
		rows.Close()
	}
	out := map[string]any{"days": days}
	if n == 30 {
		health, err := s.backupHealth()
		if err != nil {
			httpErr(w, 500, "Backup-Status nicht verfügbar")
			return
		}
		history, err := s.volumeHistory()
		if err != nil {
			httpErr(w, 500, "Speicherverlauf nicht verfügbar")
			return
		}
		calendar, err := s.backupCalendar(current)
		if err != nil {
			httpErr(w, 500, "Kalender nicht verfügbar")
			return
		}
		out["health"], out["history"], out["calendar"], out["at"], out["zone"] = health, history, calendar, current.Unix(), current.Format("MST")
	}
	writeJSON(w, out)
}

func (s *Server) handlePlanDelete(w http.ResponseWriter, r *http.Request, u *user) {
	id := pathID(r)
	s.db.Exec(`DELETE FROM plans WHERE id=?`, id)
	s.db.Exec(`DELETE FROM plan_targets WHERE plan_id=?`, id)
	s.db.Exec(`UPDATE jobs SET status='canceled',finished=? WHERE plan_id=? AND status='queued'`, now(), id)
	s.audit(u.Name, "plan_delete", fmt.Sprint(id))
	writeJSON(w, map[string]string{"ok": "1"})
}

func (s *Server) handlePlanRun(w http.ResponseWriter, r *http.Request, u *user) {
	p, err := s.getPlan(pathID(r))
	if err != nil {
		httpErr(w, 404, "Plan nicht gefunden")
		return
	}
	n := s.queuePlan(p, u.Name, false)
	s.audit(u.Name, "plan_run", p.Name)
	writeJSON(w, map[string]any{"queued": n})
}

// ---------- jobs ----------

type jobRow struct {
	RetryOf    int64          `json:"retry_of,omitempty"`
	RetryID    int64          `json:"retry_id,omitempty"`
	NotBefore  int64          `json:"not_before,omitempty"`
	Updated    int64          `json:"updated,omitempty"`
	Rates      []rateSample   `json:"rates,omitempty"`
	Restore    *restoreRecord `json:"restore,omitempty"`
	Cancel     bool           `json:"cancel,omitempty"`
	ID         int64          `json:"id"`
	AgentID    string         `json:"agent_id"`
	Hostname   string         `json:"hostname"`
	OS         string         `json:"os,omitempty"`
	OSVersion  string         `json:"os_version,omitempty"`
	Hypervisor bool           `json:"hypervisor,omitempty"`
	PlanID     int64          `json:"plan_id"`
	PlanName   string         `json:"plan_name"`
	Type       string         `json:"type"`
	Title      string         `json:"title,omitempty"` // what exactly the job does
	Status     string         `json:"status"`
	Percent    float64        `json:"percent"`
	Message    string         `json:"message"`
	Files      int64          `json:"files"`
	Bytes      int64          `json:"bytes"`
	Total      int64          `json:"total"`
	SnapshotID string         `json:"snapshot_id"`
	SnapHost   string         `json:"snapshot_host,omitempty"` // machine whose backup a server job (restore check) works on
	Created    int64          `json:"created"`
	Started    int64          `json:"started"`
	Finished   int64          `json:"finished"`
	CreatedBy  string         `json:"created_by"`
	Speed      float64        `json:"speed,omitempty"` // bytes per second
	ETA        int64          `json:"eta,omitempty"`   // seconds left
	Log        string         `json:"log,omitempty"`
	Params     any            `json:"params,omitempty"`
}

func (s *Server) queryJobs(where string, args []any, limit int) []jobRow {
	rows, err := s.db.Query(`SELECT j.id,j.agent_id,COALESCE(a.hostname,CASE WHEN j.agent_id='' THEN 'Server' ELSE '?' END),COALESCE(a.os,''),COALESCE(a.os_version,''),COALESCE(a.vm_target,'')<>'',j.plan_id,COALESCE(p.name,''),j.type,j.status,j.percent,j.message,
		j.files,j.bytes,j.total,j.snapshot_id,j.created,j.started,j.finished,j.created_by,j.retry_of,j.not_before,j.updated,j.cancel,COALESCE((SELECT id FROM jobs child WHERE child.retry_of=j.id AND child.retry_of>0),0),
		CASE WHEN j.agent_id='' AND j.snapshot_id<>'' THEN COALESCE((SELECT sa.hostname FROM snapshots sn JOIN agents sa ON sa.id=sn.agent_id WHERE sn.id=j.snapshot_id),'') ELSE '' END,
		CASE WHEN j.type='backup' THEN '' ELSE j.params END
		FROM jobs j LEFT JOIN agents a ON a.id=j.agent_id LEFT JOIN plans p ON p.id=j.plan_id `+where+
		fmt.Sprintf(` ORDER BY j.id DESC LIMIT %d`, limit), args...)
	out := []jobRow{}
	if err != nil {
		return out
	}
	defer rows.Close()
	var params []string
	for rows.Next() {
		var j jobRow
		var param string
		if err := rows.Scan(&j.ID, &j.AgentID, &j.Hostname, &j.OS, &j.OSVersion, &j.Hypervisor, &j.PlanID, &j.PlanName, &j.Type, &j.Status, &j.Percent, &j.Message,
			&j.Files, &j.Bytes, &j.Total, &j.SnapshotID, &j.Created, &j.Started, &j.Finished, &j.CreatedBy, &j.RetryOf, &j.NotBefore, &j.Updated, &j.Cancel, &j.RetryID, &j.SnapHost, &param); err != nil {
			s.log.Printf("Auftrag lesen: %v", err)
			continue
		}
		if j.Status == "running" {
			j.Speed, j.ETA = jobSpeed(j.ID, j.Bytes, j.Total)
		}
		out, params = append(out, j), append(params, param)
	}
	rows.Close()
	for i := range out {
		out[i].Title = s.jobTitle(out[i].Type, out[i].AgentID, params[i])
	}
	return out
}

func (s *Server) handleJobs(w http.ResponseWriter, r *http.Request, u *user) {
	q := r.URL.Query()
	where, args := "WHERE 1=1", []any{}
	if a := q.Get("agent"); a != "" {
		where += " AND j.agent_id=?"
		args = append(args, a)
	}
	if typ := q.Get("type"); typ != "" {
		where += " AND j.type=?"
		args = append(args, typ)
	}
	for _, bound := range []struct{ name, op string }{{"from", ">="}, {"until", "<"}} {
		if v := q.Get(bound.name); v != "" {
			stamp, err := strconv.ParseInt(v, 10, 64)
			if err != nil {
				httpErr(w, 400, "Ungültiger Zeitraum")
				return
			}
			where += " AND j.created" + bound.op + "?"
			args = append(args, stamp)
		}
	}
	if st := q.Get("status"); st == "active" {
		where += " AND j.status IN ('queued','running','waiting')"
	} else if st != "" {
		where += " AND j.status=?"
		args = append(args, st)
	}
	limit, _ := strconv.Atoi(q.Get("limit"))
	if limit <= 0 || limit > 1000 {
		limit = 200
	}
	writeJSON(w, s.queryJobs(where, args, limit))
}

func (s *Server) handleJob(w http.ResponseWriter, r *http.Request, u *user) {
	jobs := s.queryJobs("WHERE j.id=?", []any{pathID(r)}, 1)
	if len(jobs) == 0 {
		httpErr(w, 404, "Auftrag nicht gefunden")
		return
	}
	j := jobs[0]
	var params string
	s.db.QueryRow(`SELECT log,params FROM jobs WHERE id=?`, j.ID).Scan(&j.Log, &params)
	var pm map[string]any
	json.Unmarshal([]byte(params), &pm)
	delete(pm, "token") // never show restore tokens
	for _, k := range importSecrets {
		delete(pm, k)
	}
	j.Params = pm
	if j.Status == "running" {
		j.Rates = jobRates(j.ID)
	}
	if recs := s.restoreRecords("WHERE job_id=?", []any{j.ID}, 1); len(recs) == 1 {
		j.Restore = &recs[0]
	}
	writeJSON(w, j)
}

func (s *Server) handleJobCancel(w http.ResponseWriter, r *http.Request, u *user) {
	id := pathID(r)
	if !allowed(u.Role, "operator") {
		var typ string
		s.db.QueryRow(`SELECT type FROM jobs WHERE id=?`, id).Scan(&typ)
		if !strings.HasPrefix(typ, "restore_") {
			httpErr(w, 403, "%s können nur Wiederherstellungen abbrechen", roleNames[u.Role])
			return
		}
	}
	s.db.Exec(`UPDATE jobs SET status='canceled',finished=?,message='vom Administrator abgebrochen' WHERE id=? AND status IN ('queued','waiting')`, now(), id)
	s.db.Exec(`UPDATE jobs SET cancel=1 WHERE id=? AND status='running'`, id)
	s.db.Exec(`DELETE FROM restore_tokens WHERE job_id=? AND (SELECT status FROM jobs WHERE id=?)='canceled'`, id, id)
	// a running restore only keeps the token to learn that it is over
	s.db.Exec(`UPDATE restore_tokens SET code_hash='' WHERE job_id=?`, id)
	s.publishJob(id)
	s.audit(u.Name, "job_cancel", fmt.Sprint(id))
	writeJSON(w, map[string]string{"ok": "1"})
}

// ---------- snapshots ----------

type snapRow struct {
	ID       string `json:"id"`
	AgentID  string `json:"agent_id"`
	Hostname string `json:"hostname"`
	PlanID   int64  `json:"plan_id"`
	PlanName string `json:"plan_name"`
	Time     int64  `json:"time"`
	Kind     string `json:"kind"`
	Files    int64  `json:"files"`
	Bytes    int64  `json:"bytes"`
	NewBytes int64  `json:"new_bytes"`
	Keep     bool   `json:"keep"`
	Verified int64  `json:"verified,omitempty"`
	VerifyOK bool   `json:"verify_ok"`
	VerifyMs string `json:"verify_msg,omitempty"`
	Locked   int64  `json:"locked_until,omitempty"` // can not be deleted before
	Imported string `json:"imported,omitempty"`     // taken over from another product
}

func (s *Server) querySnapshots(where string, args []any, limit int) []snapRow {
	rows, err := s.db.Query(`SELECT s.id,s.agent_id,COALESCE(a.hostname,'?'),s.plan_id,COALESCE(p.name,''),s.time,s.kind,s.files,s.bytes,s.new_bytes,s.keep,s.verified,s.verify_ok,s.verify_msg,COALESCE(json_extract(s.data,'$.imported'),''),s.locked_until
		FROM snapshots s LEFT JOIN agents a ON a.id=s.agent_id LEFT JOIN plans p ON p.id=s.plan_id `+
		strings.Replace(strings.Replace(where, "agent_id", "s.agent_id", 1), "deleted", "s.deleted", 1)+` ORDER BY s.time DESC LIMIT `+strconv.Itoa(limit), args...)
	out := []snapRow{}
	if err != nil {
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var x snapRow
		rows.Scan(&x.ID, &x.AgentID, &x.Hostname, &x.PlanID, &x.PlanName, &x.Time, &x.Kind, &x.Files, &x.Bytes, &x.NewBytes, &x.Keep, &x.Verified, &x.VerifyOK, &x.VerifyMs, &x.Imported, &x.Locked)
		out = append(out, x)
	}
	return out
}

func (s *Server) handleSnapshots(w http.ResponseWriter, r *http.Request, u *user) {
	if a := r.URL.Query().Get("agent"); a != "" {
		writeJSON(w, s.querySnapshots(`WHERE agent_id=? AND deleted=0`, []any{a}, 500))
		return
	}
	writeJSON(w, s.querySnapshots(`WHERE deleted=0`, nil, 20000))
}

func (s *Server) handleSnapshot(w http.ResponseWriter, r *http.Request, u *user) {
	snap, err := s.loadSnapshot(r.PathValue("id"))
	if err != nil {
		httpErr(w, 404, "%v", err)
		return
	}
	vols := make([]repo.Volume, len(snap.Volumes))
	sizes := map[string]int64{}
	for i, v := range snap.Volumes {
		sizes[v.Key] = v.Bytes
		v.Tree = nil // not needed by the UI
		vols[i] = v
	}
	var imageDisks []layout.Disk
	var imageError string
	if snap.Kind == "image" {
		if imageDisks, err = snap.ImageDisks(); err != nil {
			imageError = err.Error()
		}
	}
	snap.Volumes = nil
	var disk *layout.Disk
	var required int64
	if snap.Layout != nil {
		for _, d := range snap.Layout.Disks {
			if d.System {
				dd := d
				disk = &dd
				required = layout.Required(layout.WithBackupSizes(d, sizes))
			}
		}
	}
	var verified int64
	var verifyOK bool
	var verifyMsg string
	s.db.QueryRow(`SELECT verified,verify_ok,verify_msg FROM snapshots WHERE id=?`, snap.ID).Scan(&verified, &verifyOK, &verifyMsg)
	writeJSON(w, map[string]any{"snapshot": snap, "volumes": vols, "system_disk": disk, "required_disk": required,
		"image_disks": imageDisks, "image_error": imageError,
		"verified": verified, "verify_ok": verifyOK, "verify_msg": verifyMsg})
}

func (s *Server) handleSnapshotKeep(w http.ResponseWriter, r *http.Request, u *user) {
	var req struct{ Keep bool }
	readJSON(r, &req)
	s.db.Exec(`UPDATE snapshots SET keep=? WHERE id=?`, req.Keep, r.PathValue("id"))
	writeJSON(w, map[string]string{"ok": "1"})
}

func (s *Server) handleRestoreFiles(w http.ResponseWriter, r *http.Request, u *user) {
	snap, err := s.loadSnapshot(r.PathValue("id"))
	if err != nil {
		httpErr(w, 404, "%v", err)
		return
	}
	var req struct {
		AgentID   string   `json:"agent_id"`
		Volume    string   `json:"volume"`
		Paths     []string `json:"paths"`
		Target    string   `json:"target"`
		Overwrite string   `json:"overwrite"`
		Format    bool     `json:"format"`
	}
	if err := readJSON(r, &req); err != nil {
		httpErr(w, 400, "ungültige Anfrage")
		return
	}
	if req.AgentID == "" {
		req.AgentID = snap.AgentID
	}
	if req.AgentID != snap.AgentID && req.Target == "" {
		httpErr(w, 400, "Bei Wiederherstellung auf einen anderen Rechner muss ein Zielordner angegeben werden")
		return
	}
	if len(req.Paths) == 0 && req.Target == "" && !req.Format {
		var lay *layout.Machine = snap.Layout
		if lay != nil && snap.Kind == "image" {
			for _, d := range lay.Disks {
				for _, p := range d.Partitions {
					if p.Volume == req.Volume && p.Role == layout.RoleSystem {
						httpErr(w, 400, "Das System-Volume bitte über die Image-Wiederherstellung zurücksetzen")
						return
					}
				}
			}
		}
	}
	jid, err := s.enqueue(req.AgentID, 0, proto.JobRestoreFiles, proto.RestoreFilesParams{
		SnapshotID: snap.ID, Volume: req.Volume, Paths: req.Paths, Target: req.Target, Overwrite: req.Overwrite, Format: req.Format}, u.Name)
	if err != nil {
		httpErr(w, 500, "%v", err)
		return
	}
	s.audit(u.Name, "restore_files", fmt.Sprintf("%s %s %d Pfade → %s %s", snap.ID, req.Volume, len(req.Paths), req.AgentID, req.Target))
	writeJSON(w, map[string]any{"job_id": jid})
}

// handleRestoreImage starts a full image restore: "live" stages the rescue
// system on the running machine and reboots it; "media" waits for a USB/PXE
// rescue system that logs in with the shown code.
func (s *Server) handleRestoreImage(w http.ResponseWriter, r *http.Request, u *user) {
	snap, err := s.loadSnapshot(r.PathValue("id"))
	if err != nil {
		httpErr(w, 404, "%v", err)
		return
	}
	var req struct {
		AgentID  string `json:"agent_id"`
		Mode     string `json:"mode"`
		DelaySec int    `json:"delay_sec"`
		Message  string `json:"message"`
		Volume   string `json:"volume"` // VM backup: which VM
	}
	if err := readJSON(r, &req); err != nil {
		httpErr(w, 400, "ungültige Anfrage")
		return
	}
	if snap.Kind == proto.KindVM {
		// the raw disks of a VM, written by the rescue system onto any
		// machine booted from the media; "live" would reboot the host
		if req.Mode != "media" {
			httpErr(w, 400, "Eine VM aus einem Hyper-V-Backup lässt sich nur über das Rettungsmedium oder als neue VM wiederherstellen")
			return
		}
		found := false
		for _, v := range snap.Volumes {
			found = found || (v.Key == req.Volume && v.FS == "hyperv")
		}
		if !found {
			httpErr(w, 400, "VM %q nicht im Backup", req.Volume)
			return
		}
	} else if snap.Kind != "image" || snap.Layout == nil {
		httpErr(w, 400, "Nur Image-Backups können als ganzes System wiederhergestellt werden")
		return
	} else {
		req.Volume = ""
	}
	if req.AgentID == "" {
		req.AgentID = snap.AgentID
	}
	params := proto.RestoreImageParams{SnapshotID: snap.ID, DiskNumber: -1, DelaySec: req.DelaySec, Message: req.Message, Volume: req.Volume}
	status := "queued"
	if req.Mode == "media" {
		status = "waiting"
	} else {
		var osName string
		s.db.QueryRow(`SELECT os FROM agents WHERE id=?`, req.AgentID).Scan(&osName)
		if osName != snap.OS {
			httpErr(w, 400, "Der Ziel-Agent läuft unter %s, das Backup stammt von %s", osName, snap.OS)
			return
		}
	}
	msg := "" // dispatch replaces it once the machine fetches the job
	if status == "queued" {
		var seen int64
		s.db.QueryRow(`SELECT last_seen FROM agents WHERE id=?`, req.AgentID).Scan(&seen)
		if now()-seen >= 120 {
			msg = waitingMessage(proto.JobRestoreImage)
		}
	}
	res, err := s.db.Exec(`INSERT INTO jobs(agent_id,plan_id,type,params,status,created,created_by,message) VALUES(?,?,?,?,?,?,?,?)`,
		req.AgentID, 0, proto.JobRestoreImage, "{}", status, now(), u.Name, msg)
	if err != nil {
		httpErr(w, 500, "%v", err)
		return
	}
	jid, _ := res.LastInsertId()
	tok, code := s.newRestoreToken(jid, snap.ID, req.AgentID, true)
	params.Token = tok
	stored := params
	if req.Mode == "media" {
		stored.Token = ""
		s.db.Exec(`UPDATE jobs SET message=? WHERE id=?`, "Wartet auf Rettungsmedium", jid) // without the code: every role reads the message
	}
	s.db.Exec(`UPDATE jobs SET params=? WHERE id=?`, jsonStr(stored), jid)
	s.notifyAgent(req.AgentID)
	s.audit(u.Name, "restore_image", strings.TrimSpace(fmt.Sprintf("%s → %s (%s) %s", snap.ID, req.AgentID, req.Mode, req.Volume)))
	writeJSON(w, map[string]any{"job_id": jid, "code": code})
}

// ---------- tokens & install ----------

func (s *Server) handleTokens(w http.ResponseWriter, r *http.Request, u *user) {
	rows, err := s.db.Query(`SELECT hash,label,grp,plan_id,created,expires,uses FROM tokens WHERE label NOT LIKE 'rollout:%' ORDER BY created DESC`)
	if err != nil {
		httpErr(w, 500, "Installationscodes konnten nicht geladen werden")
		return
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var hash, label, grp string
		var plan, created, expires, uses int64
		rows.Scan(&hash, &label, &grp, &plan, &created, &expires, &uses)
		out = append(out, map[string]any{"hash": hash, "label": label, "group": grp, "plan_id": plan, "created": created, "expires": expires, "uses": uses})
	}
	writeJSON(w, out)
}

func (s *Server) createToken(label, grp string, planID int64, days int, uses int) string {
	tok := randCode(6) + "-" + randCode(6) + "-" + randCode(6)
	created := now()
	var exp int64
	if days > 0 {
		exp = created + int64(days)*86400
	}
	if _, err := s.db.Exec(`INSERT INTO tokens(hash,label,grp,plan_id,created,expires,uses) VALUES(?,?,?,?,?,?,?)`, sha(tok), label, grp, planID, created, exp, uses); err != nil {
		return ""
	}
	return tok
}

func (s *Server) handleTokenCreate(w http.ResponseWriter, r *http.Request, u *user) {
	var req struct {
		Label  string `json:"label"`
		Group  string `json:"group"`
		PlanID int64  `json:"plan_id"`
		Days   int    `json:"days"`
		Uses   int    `json:"uses"`
	}
	if err := readJSON(r, &req); err != nil {
		httpErr(w, 400, "ungültige Anfrage")
		return
	}
	if req.Uses == 0 {
		req.Uses = -1
	}
	tok := s.createToken(req.Label, req.Group, req.PlanID, req.Days, req.Uses)
	if tok == "" {
		httpErr(w, 500, "Installationscode konnte nicht gespeichert werden")
		return
	}
	s.audit(u.Name, "token_create", req.Label)
	writeJSON(w, map[string]any{"token": tok, "hash": sha(tok), "commands": s.installCommands(tok)})
}

func (s *Server) handleTokenDelete(w http.ResponseWriter, r *http.Request, u *user) {
	s.db.Exec(`DELETE FROM tokens WHERE hash=?`, r.PathValue("hash"))
	writeJSON(w, map[string]string{"ok": "1"})
}

func (s *Server) installCommands(tok string) map[string]string {
	url, fp := s.PublicURL(), s.fp
	commands := map[string]string{
		"windows": fmt.Sprintf(`bastion-agent.exe install --server %s --token %s --fingerprint %s`, url, tok, fp),
		// -k only skips the CA check (self-signed certificate); the pinned
		// public key is still enforced, so the binary that is about to
		// run as root really comes from this server
		"linux": fmt.Sprintf(`d=$(mktemp -d) && curl -fsSk --pinnedpubkey 'sha256//%[4]s' %[1]s/dl/agents/linux-amd64/bastion-agent -o "$d/bastion-agent" && chmod +x "$d/bastion-agent" && sudo "$d/bastion-agent" install --server %[1]s --token %[2]s --fingerprint %[3]s; rm -rf "$d"`,
			url, tok, fp, s.keyPin()),
		"gpo": fmt.Sprintf(`\\SERVER\Freigabe\bastion-agent.exe install --server %s --token %s --fingerprint %s`, url, tok, fp),
	}
	if bin, ok := agentBinaryFor("windows", "amd64"); ok && strings.HasSuffix(bin.Path, ".exe") && bin.SHA256 != "" && s.keyPin() != "" && strings.HasPrefix(url, "https://") {
		commands["windows_download"] = s.powerShellInstall(tok, bin.SHA256)
	}
	return commands
}

// Paste directly into an elevated Windows PowerShell or PowerShell 7 prompt.
// The script block scopes variables and stops on failures. curl checks the
// server key even for a self-signed certificate. Verify the EXE before use.
func (s *Server) powerShellInstall(tok, checksum string) string {
	quote := func(v string) string { return "'" + strings.ReplaceAll(v, "'", "''") + "'" }
	url := s.PublicURL()
	return strings.Join([]string{
		`& { $ErrorActionPreference = 'Stop';`,
		`if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'PowerShell als Administrator öffnen.' };`,
		`$exe = Join-Path $env:TEMP ([guid]::NewGuid().ToString() + '.exe');`,
		`try {`,
		`curl.exe --disable --fail --silent --show-error --insecure --pinnedpubkey ` + quote("sha256//"+s.keyPin()) + ` --output $exe ` + quote(url+"/dl/agents/windows-amd64/bastion-agent.exe") + ";",
		`if ($LASTEXITCODE -ne 0) { throw 'Agent konnte nicht heruntergeladen werden.' };`,
		`if ((Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash -ne ` + quote(checksum) + `) { throw 'Prüfsumme des Agents stimmt nicht.' };`,
		`& $exe install --server ` + quote(url) + ` --token ` + quote(tok) + ` --fingerprint ` + quote(s.fp) + ";",
		`if ($LASTEXITCODE -ne 0) { throw 'Agent konnte nicht installiert werden.' }`,
		`} finally { Remove-Item -LiteralPath $exe -Force -ErrorAction SilentlyContinue } }`,
	}, " ")
}

// keyPin is the public key pin of the server certificate in the form
// curl --pinnedpubkey expects (base64 of the SHA-256 of the SPKI).
func (s *Server) keyPin() string {
	if len(s.tlsCert.Certificate) == 0 {
		return ""
	}
	c, err := x509.ParseCertificate(s.tlsCert.Certificate[0])
	if err != nil {
		return ""
	}
	h := sha256.Sum256(c.RawSubjectPublicKeyInfo)
	return base64.StdEncoding.EncodeToString(h[:])
}

func (s *Server) handleInstallInfo(w http.ResponseWriter, r *http.Request, u *user) {
	writeJSON(w, map[string]any{"server": s.PublicURL(), "fingerprint": s.fp, "binaries": listBinaries(), "version": proto.Version})
}

// ---------- settings & users ----------

var settingKeys = []string{"public_url", "max_parallel_backups", "bandwidth_kbps", "gc_time", "scrub_time",
	"smtp_host", "smtp_port", "smtp_user", "smtp_from", "notify_to", "notify_failure", "notify_stale_days",
	"pxe_enabled", "pxe_ip", "pxe_dhcp", "rollout_retry_minutes", "rollout_retry_hours", "verify_time", "verify_days",
	"backup_retries", "job_stall_minutes", "keep_jobs_days", "keep_audit_days", "monitor_token",
	"skip_offline_days", "queue_expire_hours", "ldap_fingerprints", "ldap_insecure",
	"auto_update_agents", "auto_rescue_build",
	"delete_approval", "lock_days", "session_idle_minutes", "ad_server", "ad_domain", "ad_base",
	"ad_group_super", "ad_group_admin", "ad_group_operator", "ad_group_restore", "ad_group_viewer"}

// superSetting: who gets in and what protects the backups.
func superSetting(key string) bool {
	switch key {
	case "delete_approval", "lock_days", "session_idle_minutes", "ldap_fingerprints":
		return true
	}
	return strings.HasPrefix(key, "ad_")
}

func (s *Server) handleSettings(w http.ResponseWriter, r *http.Request, u *user) {
	out := map[string]string{}
	for _, k := range settingKeys {
		out[k] = s.setting(k, "")
	}
	out["smtp_pass_set"] = ""
	if s.setting("smtp_pass", "") != "" {
		out["smtp_pass_set"] = "1"
	}
	out["effective_public_url"] = s.PublicURL()
	out["fingerprint"] = s.fp
	out["data_dir"] = s.opt.DataDir
	writeJSON(w, out)
}

func (s *Server) handleSettingsSave(w http.ResponseWriter, r *http.Request, u *user) {
	var req map[string]string
	if err := readJSON(r, &req); err != nil {
		httpErr(w, 400, "ungültige Anfrage")
		return
	}
	s.webCertMu.Lock()
	defer s.webCertMu.Unlock()
	if address, ok := req["public_url"]; ok {
		address = strings.TrimSpace(address)
		if address == "" {
			address = s.defaultPublicURL()
		}
		if c := s.webCert.Load(); c != nil && sameHost(c.host, address) {
			httpErr(w, 400, "Der DNS-Name der Weboberfläche ist für das Domänenzertifikat reserviert")
			return
		}
	}
	// check everything first: a refused form changes nothing
	var bad, protected []string
	for _, k := range settingKeys {
		if v, ok := req[k]; ok {
			if superSetting(k) && strings.TrimSpace(v) != s.setting(k, "") {
				if !allowed(u.Role, "super") {
					httpErr(w, 403, "keine Berechtigung (Rolle %s nötig)", roleNames["super"])
					return
				}
				if k == "delete_approval" && strings.TrimSpace(v) == "0" && s.approvalNeeded() {
					httpErr(w, 409, "Die Freigabe abzuschalten braucht selbst die Zustimmung eines zweiten Administrators. Bitte beantragen.")
					return
				}
				protected = append(protected, k)
			}
			if err := validSetting(k, strings.TrimSpace(v)); err != nil {
				bad = append(bad, err.Error())
			}
		}
	}
	if len(bad) > 0 {
		httpErr(w, 400, "%s", strings.Join(bad, "; "))
		return
	}
	for _, k := range settingKeys {
		if v, ok := req[k]; ok {
			s.setSetting(k, strings.TrimSpace(v))
		}
	}
	if pw, ok := req["smtp_pass"]; ok && pw != "" {
		s.setSetting("smtp_pass", base64.StdEncoding.EncodeToString(s.seal(pw)))
	}
	s.audit(u.Name, "settings", strings.Join(protected, ", "))
	writeJSON(w, map[string]string{"ok": "1"})
}

func (s *Server) handleUsers(w http.ResponseWriter, r *http.Request, u *user) {
	rows, err := s.db.Query(`SELECT id,name,role,created,source FROM users ORDER BY name`)
	if err != nil {
		httpErr(w, 500, "Benutzer konnten nicht geladen werden: %v", err)
		return
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var id, created int64
		var name, role, source string
		rows.Scan(&id, &name, &role, &created, &source)
		out = append(out, map[string]any{"id": id, "name": name, "role": role, "created": created, "source": source})
	}
	writeJSON(w, out)
}

func (s *Server) handleUserCreate(w http.ResponseWriter, r *http.Request, u *user) {
	var req struct{ Name, Password, Role string }
	if err := readJSON(r, &req); err != nil || req.Name == "" || len(req.Password) < 10 || roleNames[req.Role] == "" {
		httpErr(w, 400, "Name, Rolle und ein Passwort mit mindestens 10 Zeichen angeben")
		return
	}
	if strings.ContainsAny(req.Name, `\@`) {
		httpErr(w, 400, "Namen mit @ oder \\ sind Konten aus Active Directory vorbehalten")
		return
	}
	if allowed(req.Role, "admin") && !allowed(u.Role, "super") {
		httpErr(w, 403, "Administratoren legt nur ein %s an", roleNames["super"])
		return
	}
	if _, err := s.db.Exec(`INSERT INTO users(name,pw,role,created) VALUES(?,?,?,?)`, req.Name, hashPassword(req.Password), req.Role, now()); err != nil {
		httpErr(w, 409, "Benutzer existiert bereits")
		return
	}
	s.audit(u.Name, "user_create", req.Name+" ("+req.Role+")")
	writeJSON(w, map[string]string{"ok": "1"})
}

func (s *Server) handleUserDelete(w http.ResponseWriter, r *http.Request, u *user) {
	if pathID(r) == u.ID {
		httpErr(w, 400, "Sie können sich nicht selbst löschen")
		return
	}
	var name, role string
	if err := s.db.QueryRow(`SELECT name,role FROM users WHERE id=?`, pathID(r)).Scan(&name, &role); err != nil {
		httpErr(w, 404, "Benutzer nicht gefunden")
		return
	}
	if allowed(role, "admin") && !allowed(u.Role, "super") {
		httpErr(w, 403, "Administratoren entfernt nur ein %s", roleNames["super"])
		return
	}
	// a local account must remain for the day no domain controller answers
	res, err := s.db.Exec(`DELETE FROM users WHERE id=? AND (role<>'super' OR source<>'' OR
		(SELECT COUNT(*) FROM users WHERE role='super' AND source='')>1)`, pathID(r))
	if err != nil {
		httpErr(w, 500, "%v", err)
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		httpErr(w, 409, "Das letzte lokale Konto mit der Rolle %s muss bleiben", roleNames["super"])
		return
	}
	s.db.Exec(`DELETE FROM sessions WHERE user_id=?`, pathID(r))
	s.audit(u.Name, "user_delete", name)
	writeJSON(w, map[string]string{"ok": "1"})
}

func (s *Server) handlePassword(w http.ResponseWriter, r *http.Request, u *user) {
	var req struct{ Old, New string }
	if err := readJSON(r, &req); err != nil || len(req.New) < 10 {
		httpErr(w, 400, "Das neue Passwort braucht mindestens 10 Zeichen")
		return
	}
	if u.Source != "" {
		httpErr(w, 400, "Das Passwort dieses Kontos wird in Active Directory geändert")
		return
	}
	var pw string
	s.db.QueryRow(`SELECT pw FROM users WHERE id=?`, u.ID).Scan(&pw)
	if !checkPassword(pw, req.Old) {
		httpErr(w, 403, "Altes Passwort falsch")
		return
	}
	s.db.Exec(`UPDATE users SET pw=? WHERE id=?`, hashPassword(req.New), u.ID)
	// whoever knew the old password is logged out; this session stays
	s.db.Exec(`DELETE FROM sessions WHERE user_id=? AND hash<>?`, u.ID, sessionHash(r))
	os.Remove(s.path("initial-admin-password.txt"))
	s.audit(u.Name, "password_change", "")
	writeJSON(w, map[string]string{"ok": "1"})
}

func (s *Server) handleAudit(w http.ResponseWriter, r *http.Request, u *user) {
	rows, err := s.db.Query(`SELECT time,user,action,detail FROM audit ORDER BY id DESC LIMIT 300`)
	if err != nil {
		httpErr(w, 500, "Protokolleinträge konnten nicht geladen werden: %v", err)
		return
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var t int64
		var usr, action, detail string
		rows.Scan(&t, &usr, &action, &detail)
		out = append(out, map[string]any{"time": t, "user": usr, "action": action, "detail": detail})
	}
	writeJSON(w, out)
}

func (s *Server) handleRescueStatus(w http.ResponseWriter, r *http.Request, u *user) {
	exists := func(p ...string) bool {
		_, err := os.Stat(s.path(p...))
		return err == nil
	}
	agentVersion := func(platform string) string {
		b, _ := os.ReadFile(s.path("agents", platform, "VERSION"))
		return string(bytesTrim(b))
	}
	writeJSON(w, map[string]any{
		"winpe":       exists("rescue", "winpe.wim"),
		"winpe_iso":   exists("rescue", "bastion-rescue-winpe.iso"),
		"linux":       exists("rescue", "linux-vmlinuz") && exists("rescue", "linux-initrd.img"),
		"ipxe_efi":    exists("pxe", "ipxe.efi"),
		"ipxe_bios":   exists("pxe", "undionly.kpxe"),
		"wimboot":     exists("pxe", "wimboot"),
		"pxe_enabled": s.setting("pxe_enabled", "") == "1" || s.opt.PXE,
		"data_dir":    s.opt.DataDir,
		"can_build":   s.canBuildRescue(),
		"built":       json.RawMessage(s.setting("rescue_built", "null")),
		"linux_iso":   exists("rescue", "bastion-rescue-linux.iso"),
		"linux_built": json.RawMessage(s.setting("rescue_linux_built", "null")),
		"agent_win":   agentVersion("windows-amd64"),
		"agent_linux": agentVersion("linux-amd64"),
		"drivers":     dirExists(s.path("rescue", "drivers")),
		"server":      s.PublicURL(),
		"fingerprint": s.fp,
	})
}
