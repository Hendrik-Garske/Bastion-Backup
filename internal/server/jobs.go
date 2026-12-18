package server

import (
	"encoding/json"
	"fmt"
	"net"
	"os"
	"strings"

	"bastion/internal/proto"
)

type plan struct {
	ID            int64    `json:"id"`
	Name          string   `json:"name"`
	Kind          string   `json:"kind"`
	Schedule      string   `json:"schedule"`
	Paths         []string `json:"paths"`
	Excludes      []string `json:"excludes"`
	SkipVolumes   []string `json:"skip_volumes"` // image: volumes left out (C:, /home)
	KeepLast      int      `json:"keep_last"`
	KeepDaily     int      `json:"keep_daily"`
	KeepWeekly    int      `json:"keep_weekly"`
	KeepMonthly   int      `json:"keep_monthly"`
	BandwidthKBps int      `json:"bandwidth_kbps"`
	UseSnapshot   bool     `json:"use_snapshot"`
	Enabled       bool     `json:"enabled"`
	StorageID     int64    `json:"storage_id"` // 0 = standard storage
	Targets       []string `json:"targets"`    // all, agent:<id>, group:<name>, vm:<host>:<id or *>
}

const planCols = `id,name,kind,schedule,paths,excludes,keep_last,keep_daily,keep_weekly,keep_monthly,bandwidth_kbps,use_snapshot,enabled,storage_id,skip_volumes`

func scanPlan(sc interface{ Scan(...any) error }) (*plan, error) {
	var p plan
	var paths, excl, skip string
	err := sc.Scan(&p.ID, &p.Name, &p.Kind, &p.Schedule, &paths, &excl, &p.KeepLast, &p.KeepDaily, &p.KeepWeekly,
		&p.KeepMonthly, &p.BandwidthKBps, &p.UseSnapshot, &p.Enabled, &p.StorageID, &skip)
	if err != nil {
		return nil, err
	}
	json.Unmarshal([]byte(paths), &p.Paths)
	json.Unmarshal([]byte(excl), &p.Excludes)
	json.Unmarshal([]byte(skip), &p.SkipVolumes)
	return &p, nil
}

func (s *Server) getPlan(id int64) (*plan, error) {
	p, err := scanPlan(s.db.QueryRow(`SELECT `+planCols+` FROM plans WHERE id=?`, id))
	if err != nil {
		return nil, err
	}
	rows, err := s.db.Query(`SELECT target FROM plan_targets WHERE plan_id=?`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var t string
		rows.Scan(&t)
		p.Targets = append(p.Targets, t)
	}
	return p, nil
}

// Host membership excludes plans that only back up individual guests.
func (s *Server) planAgents(p *plan) []string {
	var agents []string
	for _, run := range s.planRuns(p, false) {
		if !run.guests {
			agents = append(agents, run.agent)
		}
	}
	return agents
}

// enqueue creates a job. Backups are not queued twice for the same plan.
func (s *Server) enqueue(agentID string, planID int64, typ string, params any, by string) (int64, error) {
	s.enqueueMu.Lock()
	defer s.enqueueMu.Unlock()
	return s.enqueueLocked(agentID, planID, typ, params, by, retryInfo{})
}

func (s *Server) enqueueLocked(agentID string, planID int64, typ string, params any, by string, retry retryInfo) (int64, error) {
	if typ == proto.JobBackup {
		var n int
		bp, _ := params.(proto.BackupParams)
		err := s.db.QueryRow(`SELECT COUNT(*) FROM jobs WHERE agent_id=? AND plan_id=? AND type='backup' AND status IN ('queued','running')
   AND (plan_id=0 OR (COALESCE(NULLIF(json_extract(params,'$.kind'),''),(SELECT kind FROM plans WHERE id=jobs.plan_id),'')='vm')=?)`,
			agentID, planID, bp.Kind == proto.KindVM).Scan(&n)
		if err != nil {
			return 0, err
		}
		if n > 0 {
			return 0, fmt.Errorf("für diesen Plan ist bereits ein Backup geplant oder aktiv")
		}
	}
	// say why nothing happens yet; dispatch replaces it
	msg := ""
	var seen int64
	s.db.QueryRow(`SELECT last_seen FROM agents WHERE id=?`, agentID).Scan(&seen)
	if now()-seen >= 120 {
		msg = "wartet, bis der Rechner online ist"
	}
	if retry.due > 0 {
		msg = fmt.Sprintf("Automatische Wiederholung %d nach Verbindungsabbruch", retry.attempt)
	}
	res, err := s.db.Exec(`INSERT INTO jobs(agent_id,plan_id,type,params,status,created,created_by,message,retry_of,retry_attempt,not_before) VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
		agentID, planID, typ, jsonStr(params), "queued", now(), by, msg, retry.parent, retry.attempt, retry.due)
	if err != nil {
		return 0, err
	}
	id, _ := res.LastInsertId()
	s.notifyAgent(agentID)
	s.publishJob(id)
	if typ == proto.JobBackup {
		s.wakeOnLAN(agentID)
	}
	return id, nil
}

func (s *Server) wakeOnLAN(agentID string) {
	var last int64
	var macs string
	if s.db.QueryRow(`SELECT last_seen,macs FROM agents WHERE id=?`, agentID).Scan(&last, &macs) != nil || now()-last < 120 {
		return
	}
	var list []string
	json.Unmarshal([]byte(macs), &list)
	for _, m := range list {
		hw, err := net.ParseMAC(m)
		if err != nil || len(hw) != 6 {
			continue
		}
		pkt := make([]byte, 0, 102)
		pkt = append(pkt, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff)
		for i := 0; i < 16; i++ {
			pkt = append(pkt, hw...)
		}
		if c, err := net.Dial("udp4", "255.255.255.255:9"); err == nil {
			c.Write(pkt)
			c.Close()
		}
	}
}

// jobWaiting notes why a queued job is held back. dispatch runs every few
// seconds per agent; only a change is written and shown.
func (s *Server) jobWaiting(id int64, why string) {
	res, err := s.db.Exec(`UPDATE jobs SET message=? WHERE id=? AND status='queued' AND COALESCE(message,'')<>?`, why, id, why)
	if err != nil {
		return
	}
	if n, _ := res.RowsAffected(); n > 0 {
		s.publishJob(id)
	}
}

// dispatch hands the next queued job to an agent.
func (s *Server) dispatch(agentID string) (*proto.Job, error) {
	rows, err := s.db.Query(`SELECT id,type,plan_id,params,retry_of,retry_attempt FROM jobs WHERE agent_id=? AND status='queued' AND not_before<=? ORDER BY id`, agentID, now())
	if err != nil {
		return nil, err
	}
	type cand struct {
		parent  int64
		attempt int
		id      int64
		typ     string
		planID  int64
		params  string
	}
	var cands []cand
	for rows.Next() {
		var c cand
		rows.Scan(&c.id, &c.typ, &c.planID, &c.params, &c.parent, &c.attempt)
		cands = append(cands, c)
	}
	rows.Close()
	for _, c := range cands {
		params := c.params
		storage := int64(0)
		var vmID string
		if c.typ == proto.JobBackup {
			if c.parent != 0 {
				if err := s.retryStillValid(c.parent, c.planID, agentID, c.params, c.attempt); err != nil {
					s.db.Exec("UPDATE jobs SET status='canceled',message=?,finished=? WHERE id=? AND status='queued'", err.Error(), now(), c.id)
					s.publishJob(c.id)
					continue
				}
			}
			s.gcMu.Lock()
			gc := s.gcRunning
			s.gcMu.Unlock()
			s.storeMu.Lock()
			moving := s.moving[c.planID]
			s.storeMu.Unlock()
			var running int
			s.db.QueryRow(`SELECT COUNT(*) FROM jobs WHERE type='backup' AND status='running'`).Scan(&running)
			if limit := s.maxParallelBackups(); gc || moving || running >= limit {
				// held back: tell the administrator why
				why := "wartet, bis die Bereinigung fertig ist"
				switch {
				case moving:
					why = "wartet, bis die Backups dieses Plans verschoben sind"
				case !gc:
					why = fmt.Sprintf("wartet: bereits %d Backups gleichzeitig (Einstellung „Gleichzeitige Backups“: %d)", running, limit)
				}
				s.jobWaiting(c.id, why)
				continue
			}
			storage = s.planStorage(c.planID)
			st, err := s.storeByID(storage)
			if err != nil {
				s.db.Exec(`UPDATE jobs SET status='failed',message=?,finished=? WHERE id=?`, "Speicherort nicht verfügbar: "+err.Error(), now(), c.id)
				s.publishJob(c.id)
				continue
			}
			bp, err := s.backupParams(c.planID, c.params, agentID)
			if err != nil {
				s.db.Exec(`UPDATE jobs SET status='failed',message=?,finished=? WHERE id=?`, err.Error(), now(), c.id)
				s.publishJob(c.id)
				continue
			}
			// the size check itself runs on the agent right before it
			// reads, with the machine's current figures (handleSpace)
			if err := checkReserve(st); err != nil {
				s.db.Exec(`UPDATE jobs SET status='failed',message=?,finished=? WHERE id=?`, err.Error(), now(), c.id)
				s.publishJob(c.id)
				continue
			}
			params = jsonStr(bp)
			vmID = s.singleVMID(agentID, bp)
		}
		if c.typ == proto.JobImport {
			// uploads chunks like a backup: not while the cleanup runs
			s.gcMu.Lock()
			gc := s.gcRunning
			s.gcMu.Unlock()
			if gc {
				s.jobWaiting(c.id, "wartet, bis die Bereinigung fertig ist")
				continue
			}
			storage = s.defaultStorage()
		}
		sent := params
		// Record a unique single-VM selection at dispatch, before names or
		// plan membership can change. Agents receive the original payload.
		if vmID != "" {
			var fields map[string]json.RawMessage
			if json.Unmarshal([]byte(params), &fields) == nil {
				fields["selected_vm_id"] = json.RawMessage(jsonStr(vmID))
				params = jsonStr(fields)
			}
		}
		if c.typ == proto.JobImport || c.typ == proto.JobAcronisScan {
			sent = s.acronisSecrets(params) // only in the job handed out, never stored
		}
		if c.typ == proto.JobVMwareAttach {
			p, err := s.vmwareAttachSecrets(agentID, params) // likewise
			if err != nil {
				s.db.Exec(`UPDATE jobs SET status='failed',message=?,finished=? WHERE id=?`, err.Error(), now(), c.id)
				s.publishJob(c.id)
				continue
			}
			sent = p
		}
		if c.typ == proto.JobBootTest {
			var p bootParams
			json.Unmarshal([]byte(params), &p)
			var ok int
			kind, capability := "vm", "$.boot_test"
			if p.GuestID == proto.ImageTest {
				kind, capability = "image", "$.image_boot_test"
			}
			if s.db.QueryRow(`SELECT count(*) FROM snapshots WHERE id=? AND deleted=0 AND damaged=0 AND (verified=0 OR verify_ok=1) AND kind=? AND agent_id=?
 AND EXISTS(SELECT 1 FROM agents WHERE id=? AND removed=0 AND json_extract(NULLIF(vm_target,''),?)=1)`, p.SnapshotID, kind, p.Source, agentID, capability).Scan(&ok) != nil || ok != 1 {
				s.db.Exec("UPDATE jobs SET status='failed',finished=?,message='Testziel oder VM-Backup nicht mehr verfügbar' WHERE id=? AND status='queued'", now(), c.id)
				s.publishJob(c.id)
				continue
			}
		}
		if c.typ == proto.JobRestoreFiles || c.typ == proto.JobRestoreVM || c.typ == proto.JobBootTest {
			var rp struct {
				SnapshotID string `json:"snapshot_id"`
			}
			json.Unmarshal([]byte(c.params), &rp)
			storage = s.snapStorage(rp.SnapshotID)
		}
		// Check the selected ESXi configuration in the same statement that
		// hands out the job. A revoked or rotated target cannot run later.
		query := `UPDATE jobs SET status='running',started=?,updated=?,params=?,message='' WHERE id=? AND status='queued'`
		args := []any{now(), now(), params, c.id}
		var restore proto.RestoreVMParams
		if c.typ == proto.JobRestoreVM && json.Unmarshal([]byte(params), &restore) == nil && restore.TargetID != "" {
			query += ` AND EXISTS (SELECT 1 FROM agents WHERE id=? AND removed=0 AND proxy<>'' AND json_extract(remote,'$.restore_id')=? AND json_extract(NULLIF(vm_target,''),'$.target_id')=?)`
			args = append(args, agentID, restore.TargetID, restore.TargetID)
		}
		res, err := s.db.Exec(query, args...)
		if err != nil {
			return nil, err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			if restore.TargetID != "" {
				s.db.Exec("UPDATE jobs SET status='failed',finished=?,message='ESXi-Ziel geändert oder gesperrt' WHERE id=? AND status='queued'", now(), c.id)
				s.publishJob(c.id)
			}
			continue
		}
		if storage != 0 {
			s.setAgentStore(agentID, storage)
		}
		s.publishJob(c.id)
		return &proto.Job{ID: c.id, Type: c.typ, Params: json.RawMessage(sent)}, nil
	}
	return nil, nil
}

func (s *Server) backupParams(planID int64, stored, agentID string) (*proto.BackupParams, error) {
	var bp proto.BackupParams
	json.Unmarshal([]byte(stored), &bp)
	if planID != 0 {
		p, err := s.getPlan(planID)
		if err != nil {
			return nil, fmt.Errorf("Plan %d existiert nicht mehr", planID)
		}
		kind, paths := p.Kind, p.Paths
		if bp.Kind == proto.KindVM && p.Kind != proto.KindVM {
			paths, err = s.guestNames(p, agentID)
			if err != nil {
				return nil, err
			}
			kind = proto.KindVM
		} else if p.Kind == "image" {
			var grp string
			if s.db.QueryRow(`SELECT grp FROM agents WHERE id=?`, agentID).Scan(&grp) != nil || !p.selection().includes(agentID, grp) {
				return nil, fmt.Errorf("Host ist kein Image-Ziel dieses Plans")
			}
		}
		bp = proto.BackupParams{PlanID: p.ID, Kind: kind, Paths: paths, Excludes: p.Excludes,
			BandwidthKBps: p.BandwidthKBps, UseSnapshot: p.UseSnapshot}
		if kind == "image" {
			bp.SkipVolumes = p.SkipVolumes
		}
	}
	if bp.Kind == "" {
		bp.Kind = "image"
	}
	if bp.BandwidthKBps == 0 {
		bp.BandwidthKBps = s.settingInt("bandwidth_kbps", 0)
	}
	if s.ownAgent(agentID) {
		bp.ExcludePaths = s.ownDataPaths()
	}
	// the previous backup only helps if its chunks are in the same storage
	// and only if none of them is damaged (integrity check)
	s.db.QueryRow(`SELECT id FROM snapshots WHERE agent_id=? AND plan_id=? AND kind=? AND deleted=0 AND damaged=0 AND storage_id=? ORDER BY time DESC LIMIT 1`,
		agentID, bp.PlanID, bp.Kind, s.planStorage(planID)).Scan(&bp.Parent)
	return &bp, nil
}

// ownAgent reports whether the agent runs on the server's own machine.
func (s *Server) ownAgent(agentID string) bool {
	var host, ips string
	if s.db.QueryRow(`SELECT hostname,ips FROM agents WHERE id=?`, agentID).Scan(&host, &ips) != nil {
		return false
	}
	var list []string
	json.Unmarshal([]byte(ips), &list)
	local, _ := os.Hostname()
	var localIPs []string
	if addrs, err := net.InterfaceAddrs(); err == nil {
		for _, a := range addrs {
			localIPs = append(localIPs, a.String())
		}
	}
	return sameMachine(host, list, local, localIPs)
}

// sameMachine compares host name and addresses; both must match, because
// a host name alone is not unique. Addresses may carry a prefix length.
func sameMachine(host string, ips []string, localHost string, localIPs []string) bool {
	if host == "" || !strings.EqualFold(host, localHost) {
		return false
	}
	bare := func(s string) string {
		if i := strings.IndexByte(s, '/'); i >= 0 {
			s = s[:i]
		}
		if ip := net.ParseIP(s); ip != nil && !ip.IsLoopback() {
			return ip.String()
		}
		return ""
	}
	have := map[string]bool{}
	for _, a := range localIPs {
		if b := bare(a); b != "" {
			have[b] = true
		}
	}
	for _, a := range ips {
		if b := bare(a); b != "" && have[b] {
			return true
		}
	}
	return false
}

// ownDataPaths are the directories a backup of the server's own machine
// must leave out: the local repositories (a backup of a repository into
// itself grows with every run and can not be deduplicated, the chunks are
// encrypted) and the index cache, which is rebuilt when needed. Database,
// keys and certificate stay in the backup.
func (s *Server) ownDataPaths() []string {
	out := []string{s.path("cache")}
	rows, err := s.db.Query(`SELECT path FROM storages WHERE kind='local'`)
	if err != nil {
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var p string
		rows.Scan(&p)
		if p != "" {
			out = append(out, p)
		}
	}
	return out
}

func (s *Server) appendLog(jobID int64, lines []string) {
	if len(lines) == 0 {
		return
	}
	s.db.Exec(`UPDATE jobs SET log=substr(log || ?, -200000) WHERE id=?`, strings.Join(lines, "\n")+"\n", jobID)
}
