package server

import (
	"encoding/json"
	"fmt"
	"net/http"
	"sort"
	"strings"

	"bastion/internal/hyperv"
	"bastion/internal/proto"
	"bastion/internal/repo"
)

// Virtual machines reported by Hyper-V, Proxmox and VMware hosts. The agent on a host reports its VMs
// every few minutes; the backups of a VM are the volumes with its ID in the
// VM backups of that host. A VM that was removed from the host stays in the
// list as long as it has backups.

// vmRow is one VM as shown in the web interface.
type vmRow struct {
	broken      bool
	Source      string  `json:"source,omitempty"`
	History     []vmDay `json:"history,omitempty"`
	AgentID     string  `json:"agent_id"`
	ID          string  `json:"id"`
	Name        string  `json:"name"`
	State       string  `json:"state"`
	Generation  int     `json:"generation,omitempty"`
	CPUs        int     `json:"cpus,omitempty"`
	Memory      int64   `json:"memory,omitempty"`
	Disks       int     `json:"disks"`
	DiskBytes   int64   `json:"disk_bytes"`
	Seen        int64   `json:"seen"`           // last reported by the host
	Gone        int64   `json:"gone,omitempty"` // no longer on the host since
	LastBackup  int64   `json:"last_backup"`
	Consistency string  `json:"consistency,omitempty"` // of the last backup
	Backups     int     `json:"backups"`
}

// vmBackup is a backup of one VM: a volume of a VM snapshot.
type vmBackup struct {
	Verified    int64  `json:"verified"`
	Damaged     bool   `json:"unusable"`
	StorageID   int64  `json:"storage_id"`
	Volume      string `json:"volume"`
	SnapshotID  string `json:"snapshot_id"`
	Time        int64  `json:"time"`
	PlanID      int64  `json:"plan_id"`
	PlanName    string `json:"plan_name"`
	Consistency string `json:"consistency"`
	Size        int64  `json:"size"`
	Keep        bool   `json:"keep"`
}

// saveVMs stores the VM list a host reported.
func (s *Server) saveVMs(agentID string, vms []hyperv.VM) {
	t := now()
	tx, err := s.db.Begin()
	if err != nil {
		return
	}
	defer tx.Rollback()
	ids := make([]any, 0, len(vms)+2)
	ids = append(ids, t, agentID)
	for _, vm := range vms {
		if vm.ID == "" {
			continue
		}
		if _, err := tx.Exec(`INSERT INTO vms(agent_id,id,name,state,data,seen,gone) VALUES(?,?,?,?,?,?,0)
			ON CONFLICT(agent_id,id) DO UPDATE SET name=excluded.name,state=excluded.state,data=excluded.data,seen=excluded.seen,gone=0`,
			agentID, vm.ID, vm.Name, vm.State, jsonStr(vm), t); err != nil {
			return
		}
		ids = append(ids, vm.ID)
	}
	q := `UPDATE vms SET gone=? WHERE agent_id=? AND gone=0`
	if len(ids) > 2 {
		q += ` AND id NOT IN (?` + strings.Repeat(",?", len(ids)-3) + `)`
	}
	if _, err := tx.Exec(q, ids...); err != nil {
		return
	}
	tx.Commit()
}

// vmBackups returns the backups of the VMs of one host (all hosts if
// agentID is empty), keyed by agent ID and VM ID, newest first.
func (s *Server) vmBackups(agentID string) map[[2]string][]vmBackup {
	out := map[[2]string][]vmBackup{}
	rows, err := s.db.Query(`SELECT s.id,s.agent_id,COALESCE(s.plan_id,0),COALESCE(p.name,''),s.time,s.keep,s.data,s.damaged=1 OR (s.verified>0 AND s.verify_ok=0),s.verified,s.storage_id
		FROM snapshots s LEFT JOIN plans p ON p.id=s.plan_id
		WHERE s.kind=? AND s.deleted=0 AND (?='' OR s.agent_id=?) ORDER BY s.time DESC, s.rowid DESC`, proto.KindVM, agentID, agentID)
	if err != nil {
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var b vmBackup
		var agent, data string
		if rows.Scan(&b.SnapshotID, &agent, &b.PlanID, &b.PlanName, &b.Time, &b.Keep, &data, &b.Damaged, &b.Verified, &b.StorageID) != nil {
			continue
		}
		var snap struct {
			Volumes []repo.Volume `json:"volumes"`
		}
		if json.Unmarshal([]byte(data), &snap) != nil {
			continue
		}
		for _, v := range snap.Volumes {
			if v.FS != "hyperv" || v.Root == "" {
				continue
			}
			x := b
			x.Consistency = strings.TrimPrefix(v.Snapshot, "hyperv-")
			x.Size = v.Size
			x.Volume = v.Key
			k := [2]string{agent, v.Root}
			out[k] = append(out[k], x)
		}
	}
	return out
}

// listVMs returns the VMs of one host (all hosts if agentID is empty),
// sorted by name: those the host reports, and removed ones that still
// have backups.
func (s *Server) listVMs(agentID string) map[string][]vmRow {
	return s.inventoryVMs(agentID, s.vmBackups(agentID))
}

func (s *Server) inventoryVMs(agentID string, backups map[[2]string][]vmBackup) map[string][]vmRow {
	out := map[string][]vmRow{}
	seen := map[[2]string]bool{}
	rows, err := s.db.Query(`SELECT agent_id,id,name,state,data,seen,gone FROM vms WHERE ?='' OR agent_id=?`, agentID, agentID)
	if err == nil {
		for rows.Next() {
			var r vmRow
			var data string
			if rows.Scan(&r.AgentID, &r.ID, &r.Name, &r.State, &data, &r.Seen, &r.Gone) != nil {
				continue
			}
			var vm hyperv.VM
			json.Unmarshal([]byte(data), &vm)
			r.Source = vm.Source
			r.Generation, r.CPUs, r.Memory, r.Disks = vm.Generation, vm.CPUs, vm.MemoryStartup, len(vm.Disks)
			for _, d := range vm.Disks {
				r.DiskBytes += d.Size
			}
			k := [2]string{r.AgentID, r.ID}
			seen[k] = true
			if r.Gone != 0 && len(backups[k]) == 0 {
				continue
			}
			out[r.AgentID] = append(out[r.AgentID], r)
		}
		rows.Close()
	}
	// backed up before the host reported its VMs (older agent), or removed
	// from the database together with a merged agent
	for k, b := range backups {
		if !seen[k] {
			out[k[0]] = append(out[k[0]], vmRow{AgentID: k[0], ID: k[1], Name: b[0].Volume, State: "", Disks: 0, DiskBytes: b[0].Size, Gone: b[0].Time})
		}
	}
	for a, list := range out {
		for i := range list {
			if b := backups[[2]string{a, list[i].ID}]; len(b) > 0 {
				list[i].broken = b[0].Damaged
				list[i].LastBackup, list[i].Consistency, list[i].Backups = b[0].Time, b[0].Consistency, len(b)
				if list[i].DiskBytes == 0 {
					list[i].DiskBytes = b[0].Size // the host did not know the sizes
				}
			}
		}
		sort.Slice(list, func(i, j int) bool { return strings.ToLower(list[i].Name) < strings.ToLower(list[j].Name) })
	}
	return out
}

// handleVM returns one VM with its settings and backups.
func (s *Server) handleVM(w http.ResponseWriter, r *http.Request, u *user) {
	agentID, vmID := r.PathValue("id"), r.PathValue("vm")
	var host string
	var lastSeen, removed int64
	if err := s.db.QueryRow(`SELECT hostname,last_seen,removed FROM agents WHERE id=?`, agentID).Scan(&host, &lastSeen, &removed); err != nil {
		httpErr(w, 404, "Rechner nicht gefunden")
		return
	}
	var row *vmRow
	points := s.vmBackups(agentID)
	for _, v := range s.inventoryVMs(agentID, points)[agentID] {
		if v.ID == vmID {
			row = &v
			break
		}
	}
	if row == nil {
		httpErr(w, 404, "VM nicht gefunden")
		return
	}
	var vm *hyperv.VM
	var data string
	if s.db.QueryRow(`SELECT data FROM vms WHERE agent_id=? AND id=?`, agentID, vmID).Scan(&data) == nil {
		json.Unmarshal([]byte(data), &vm)
	}
	backups := points[[2]string{agentID, vmID}]
	if backups == nil {
		backups = []vmBackup{}
	}
	// the VM plans of the host
	plans := []map[string]any{}
	for _, p := range s.vmPlansOf(*row) {
		plans = append(plans, map[string]any{"id": p.ID, "name": p.Name, "paths": p.Paths})
	}
	writeJSON(w, map[string]any{
		"host":    map[string]any{"id": agentID, "hostname": host, "online": now()-lastSeen < 120 && removed == 0, "removed": removed},
		"vm":      row,
		"info":    vm,
		"backups": backups,
		"plans":   plans,
		"jobs":    s.queryJobs(`WHERE j.agent_id=? AND j.type='backup' AND j.params LIKE ?`, []any{agentID, `%"kind":"vm"%`}, 20),
	})
}

// Match guest identity even if the host itself is not a target of the plan.
func (s *Server) vmPlansOf(v vmRow) []*plan {
	var grp string
	if v.Gone != 0 || s.db.QueryRow(`SELECT grp FROM agents WHERE id=? AND removed=0`, v.AgentID).Scan(&grp) != nil {
		return nil
	}
	rows, err := s.db.Query(`SELECT id FROM plans WHERE kind IN ('vm','image') ORDER BY lower(name)`)
	if err != nil {
		return nil
	}
	var ids []int64
	for rows.Next() {
		var id int64
		if rows.Scan(&id) == nil {
			ids = append(ids, id)
		}
	}
	rows.Close()
	var out []*plan
	for _, id := range ids {
		p, err := s.getPlan(id)
		if err != nil {
			continue
		}
		x := p.selection()
		if !x.hasVM(p, v, grp) {
			continue
		}
		if p.Kind == "image" {
			p.Paths = []string{v.Name}
		}
		out = append(out, p)
	}
	return out
}

// ---------- restore as VM ----------

type vmTargetRow struct {
	AgentID  string            `json:"agent_id"`
	Hostname string            `json:"hostname"`
	Online   bool              `json:"online"`
	Target   hyperv.TargetInfo `json:"target"`
}

// vmTargets lists agents and authorized proxies that can create VMs.
func (s *Server) vmTargets() []vmTargetRow {
	rows, err := s.db.Query(`SELECT id,hostname,last_seen,vm_target,proxy,remote FROM agents WHERE removed=0 AND vm_target<>'' ORDER BY hostname`)
	if err != nil {
		return nil
	}
	defer rows.Close()
	out := []vmTargetRow{}
	for rows.Next() {
		var r vmTargetRow
		var seen int64
		var js, proxy, remote string
		if rows.Scan(&r.AgentID, &r.Hostname, &seen, &js, &proxy, &remote) != nil {
			continue
		}
		if json.Unmarshal([]byte(js), &r.Target) != nil || r.Target.Kind == "" {
			continue
		}
		if proxy != "" || r.Target.Kind == "vmware" {
			var rm vmwareRemote
			if proxy == "" || r.Target.Kind != "vmware" || json.Unmarshal([]byte(remote), &rm) != nil || rm.RestoreID == "" || rm.RestoreID != r.Target.TargetID {
				continue
			}
		}
		r.Online = now()-seen < 120
		out = append(out, r)
	}
	return out
}

func (s *Server) handleVMTargets(w http.ResponseWriter, r *http.Request, u *user) {
	writeJSON(w, s.vmTargets())
}

// vmRestoreReq is a restore as a new VM: of a VM from a VM backup (Volume)
// or of a whole system image (Volume empty).
type vmRestoreReq struct {
	RestoreMode string `json:"restore_mode"`
	AgentID     string `json:"agent_id"`
	Volume      string `json:"volume"`
	hyperv.RestoreOptions
}

// handleRestoreVM restores VM backups and system images as a new VM on a
// Hyper-V host, a Hyper-V cluster (CSV) or a Proxmox VE host.
func (s *Server) handleRestoreVM(w http.ResponseWriter, r *http.Request, u *user) {
	snap, err := s.loadSnapshot(r.PathValue("id"))
	if err != nil {
		httpErr(w, 404, "%v", err)
		return
	}
	var req vmRestoreReq
	if err := readJSON(r, &req); err != nil {
		httpErr(w, 400, "ungültige Anfrage")
		return
	}
	jid, err := s.startVMRestore(snap, req, u.Name)
	if err != nil {
		httpErr(w, 400, "%v", err)
		return
	}
	writeJSON(w, map[string]any{"job_id": jid})
}

// startVMRestore checks a restore as a new VM and queues it.
func (s *Server) startVMRestore(snap *repo.Snapshot, req vmRestoreReq, by string) (int64, error) {
	var vol *repo.Volume
	for i := range snap.Volumes {
		if snap.Volumes[i].Key == req.Volume && snap.Volumes[i].FS == "hyperv" {
			vol = &snap.Volumes[i]
		}
	}
	image := snap.Kind == "image"
	if image {
		if _, err := snap.ImageDisks(); err != nil {
			return 0, err
		}
		vol = &repo.Volume{}
	} else if snap.Kind != proto.KindVM || vol == nil {
		return 0, fmt.Errorf("Ein Systemabbild oder eine gesicherte VM ist erforderlich")
	}
	req.Name = strings.TrimSpace(req.Name)
	if req.Name == "" {
		req.Name = vol.Key + "-restore"
		if image {
			req.Name = snap.Hostname + "-restore"
		}
	}
	if err := s.validateRestoreMode(snap, req.RestoreMode, req.Network, req.KeepMAC); err != nil {
		return 0, err
	}
	t, err := s.checkVMRestore(&req, image)
	if err != nil {
		return 0, err
	}
	jid, err := s.enqueue(t.AgentID, 0, proto.JobRestoreVM, proto.RestoreVMParams{RestoreMode: req.RestoreMode, SnapshotID: snap.ID, Volume: vol.Key, RestoreOptions: req.RestoreOptions}, by)
	if err != nil {
		return 0, err
	}
	destination := t.Hostname
	if req.Cluster != "" {
		destination += " / " + req.Cluster + " / " + req.CSV
	}
	s.audit(by, "restore_vm", fmt.Sprintf("%s %s → %s auf %s (%s)", snap.ID, vol.Key, req.Name, destination, t.Target.Kind))
	return jid, nil
}

// checkVMRestore checks the target host and the options of a restore as a
// new VM and drops the options the host does not use. image: a system image
// (needs a temporary recovery network), else a VM of a VM backup.
func (s *Server) checkVMRestore(req *vmRestoreReq, image bool) (*vmTargetRow, error) {
	var t *vmTargetRow
	for _, x := range s.vmTargets() {
		if x.AgentID == req.AgentID {
			t = &x
		}
	}
	if t == nil {
		return nil, fmt.Errorf("Zielhost nicht verfügbar oder nicht für die Wiederherstellung freigegeben")
	}
	if req.TargetID != "" && t.Target.Kind != "vmware" {
		return nil, fmt.Errorf("Zielplattform geändert. Bitte neu auswählen")
	}
	req.Network = strings.TrimSpace(req.Network)
	contains := func(list []string, v string) bool {
		for _, x := range list {
			if x == v {
				return true
			}
		}
		return false
	}
	if req.Cluster != "" || req.CSV != "" {
		if t.Target.Kind != "hyperv" || !t.Online || req.Cluster == "" || req.Cluster != t.Target.Cluster || req.Path != "" {
			return nil, fmt.Errorf("Aktiven Hyper-V-Clusterknoten und CSV wählen")
		}
		var csvs []string
		for _, csv := range t.Target.CSVs {
			csvs = append(csvs, csv.ID)
		}
		if req.CSV == "" || !contains(csvs, req.CSV) {
			return nil, fmt.Errorf("CSV nicht verfügbar")
		}
	}
	if image {
		// the rescue system boots in the new VM on a temporary network:
		// a Hyper-V switch or a Proxmox bridge with DHCP and access to the server
		nets := t.Target.Switches
		if t.Target.Kind == "proxmox" {
			nets = t.Target.Bridges
		}
		if !t.Online || !t.Target.ImageVM || req.RecoverySwitch == "" || req.Volume != "" || req.KeepMAC || !contains(nets, req.RecoverySwitch) ||
			req.CPUs < 1 || req.CPUs > 64 || req.MemoryMiB < 2048 || req.MemoryMiB > 1048576 {
			return nil, fmt.Errorf("Image-VM benötigt ein Wiederherstellungsnetz des Zielhosts, 1–64 CPUs und 2048–1048576 MiB RAM")
		}
	} else if req.RecoverySwitch != "" {
		return nil, fmt.Errorf("Wiederherstellungsnetz nur für Images")
	}
	switch t.Target.Kind {
	case "hyperv":
		if req.Network != "" && !contains(t.Target.Switches, req.Network) {
			return nil, fmt.Errorf("Virtueller Switch %s ist auf %s nicht bekannt", req.Network, t.Hostname)
		}
		req.Storage, req.VMID, req.OSType = "", 0, ""
	case "proxmox":
		ok := false
		for _, st := range t.Target.Storages {
			ok = ok || st.Name == req.Storage
		}
		if !ok {
			return nil, fmt.Errorf("Bitte einen Speicher von %s für die Platten wählen", t.Hostname)
		}
		if req.Network != "" && !contains(t.Target.Bridges, req.Network) {
			return nil, fmt.Errorf("Netzwerk-Bridge %s ist auf %s nicht bekannt", req.Network, t.Hostname)
		}
		if req.VMID != 0 && (req.VMID < 100 || req.VMID > 999999999) {
			return nil, fmt.Errorf("VM-ID muss zwischen 100 und 999999999 liegen")
		}
		if req.OSType != "windows" && req.OSType != "linux" {
			req.OSType = ""
		}
		req.Path = ""
	case "vmware":
		if image || !t.Online || req.Volume == "" || (req.RestoreMode != "test" && req.RestoreMode != "new") {
			return nil, fmt.Errorf("ESXi unterstützt nur VM-Kopien auf einem erreichbaren Zielhost")
		}
		if err := hyperv.ValidateESXiCopy(req.RestoreOptions, t.Target.TargetID); err != nil {
			return nil, err
		}
		for _, st := range t.Target.Storages {
			if req.Storage == st.Name && st.Free > 0 {
				return t, nil
			}
		}
		return nil, fmt.Errorf("ESXi-Datastore nicht verfügbar oder voll")
	default:
		return nil, fmt.Errorf("Unbekannte Zielplattform")
	}
	return t, nil
}
