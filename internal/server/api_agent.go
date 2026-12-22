package server

import (
	"crypto/ed25519"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"bastion/internal/proto"
	"bastion/internal/repo"
)

func (s *Server) agentRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/agent/enroll", s.handleEnroll)
	mux.HandleFunc("POST /api/agent/poll", s.agentOnly(s.handlePoll))
	mux.HandleFunc("POST /api/agent/list/{token}", s.agentOnly(s.handleListReply))
	mux.HandleFunc("POST /api/agent/goodbye", s.agentOnly(s.handleGoodbye))
	mux.HandleFunc("POST /api/agent/jobs/{id}/guest", s.agentOnly(s.handleVMGuest))
	mux.HandleFunc("GET /api/agent/jobs/{id}/guest", s.agentOnly(s.handleVMGuest))
	mux.HandleFunc("POST /api/agent/jobs/{id}/progress", s.agentOrRestore(s.handleProgress))
	mux.HandleFunc("POST /api/agent/jobs/{id}/result", s.agentOrRestore(s.handleResult))
	mux.HandleFunc("POST /api/agent/jobs/{id}/stale", s.agentOnly(s.handleStale))
	mux.HandleFunc("POST /api/agent/jobs/{id}/space", s.agentOnly(s.handleSpace))
	mux.HandleFunc("POST /api/agent/chunks/missing", s.agentOnly(s.handleMissing))
	mux.HandleFunc("PUT /api/agent/chunks/{id}", s.agentOnly(s.handlePutChunk))
	mux.HandleFunc("GET /api/agent/chunks/{id}", s.agentOrRestore(s.handleGetChunk))
	mux.HandleFunc("POST /api/agent/snapshots", s.agentOnly(s.handlePostSnapshot))
	mux.HandleFunc("GET /api/agent/snapshots/{id}", s.agentOrRestore(s.handleGetSnapshot))
	mux.HandleFunc("GET /api/agent/download/{path...}", s.agentOrRestore(s.handleDownload))
	mux.HandleFunc("GET /dl/agents/{path...}", s.handlePublicAgentDownload)
	mux.HandleFunc("GET /api/rescue/info", s.agentOrRestore(s.handleRescueInfo))
	mux.HandleFunc("POST /api/agent/jobs/{id}/identity", s.agentOrRestore(s.handleGuestIdentity))
	mux.HandleFunc("POST /api/rescue/code", s.handleRescueCode)
	mux.HandleFunc("GET /api/rescue/time", func(w http.ResponseWriter, r *http.Request) {
		t := time.Now()
		writeJSON(w, proto.ServerTime{Now: t.Unix(), Zones: proto.ZoneOffsets(t)})
	})
}

func (s *Server) handleEnroll(w http.ResponseWriter, r *http.Request) {
	var req proto.EnrollRequest
	if err := readJSON(r, &req); err != nil || req.Token == "" || req.Hostname == "" {
		httpErr(w, 400, "ungültige Anfrage")
		return
	}
	if !s.login.allow("enroll:" + clientIP(r)) {
		httpErr(w, 429, "zu viele Versuche")
		return
	}
	var grp string
	var planID, expires, uses int64
	th := sha(req.Token)
	err := s.db.QueryRow(`SELECT grp,plan_id,expires,uses FROM tokens WHERE hash=?`, th).Scan(&grp, &planID, &expires, &uses)
	if err != nil || (expires > 0 && expires < now()) || uses == 0 {
		s.audit("-", "enroll_rejected", req.Hostname+" "+clientIP(r))
		httpErr(w, 403, "Anmelde-Token ungültig oder abgelaufen")
		return
	}
	if uses > 0 {
		// atomic, so parallel enrollments can not exceed the limit
		res, err := s.db.Exec(`UPDATE tokens SET uses=uses-1 WHERE hash=? AND uses>0`, th)
		if err != nil {
			httpErr(w, 500, "%v", err)
			return
		}
		if n, _ := res.RowsAffected(); n == 0 {
			httpErr(w, 403, "Anmelde-Token ungültig oder abgelaufen")
			return
		}
	}

	// Every enrollment gets a new identity. Hostname and MAC address are
	// no proof of identity (anyone with an install token could claim
	// them), so a reinstalled machine does not take over the old one's
	// backups by itself: it is only marked as a probable successor, and
	// an administrator moves the history over (handleAgentMerge).
	replaces := s.previousAgent(req.Hostname, req.MACs)
	id := hex.EncodeToString(random(8))
	secret := randToken(32)
	_, err = s.db.Exec(`INSERT INTO agents(id,hostname,os,arch,version,ips,macs,secret_hash,grp,enrolled,last_seen,replaces) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
		id, req.Hostname, req.OS, req.Arch, req.Version, jsonStr(req.IPs), jsonStr(req.MACs), sha(secret), grp, now(), now(), replaces)
	if err != nil {
		httpErr(w, 500, "%v", err)
		return
	}
	if planID > 0 {
		s.db.Exec(`INSERT OR IGNORE INTO plan_targets(plan_id,target) VALUES(?,?)`, planID, "agent:"+id)
	}
	s.db.Exec(`UPDATE rollouts SET status='done',message='Agent angemeldet',agent_id=?,updated=? WHERE token_hash=?`, id, now(), th)
	detail := fmt.Sprintf("%s (%s) als %s", req.Hostname, clientIP(r), id)
	if replaces != "" {
		detail += " – vermutlich Neuinstallation von " + replaces + ", Übernahme durch Administrator nötig"
	}
	s.audit("-", "enroll", detail)
	s.publish("enrolled", nil)
	writeJSON(w, proto.EnrollResponse{AgentID: id, Secret: secret,
		SigningKey: base64.StdEncoding.EncodeToString(s.signKey.Public().(ed25519.PublicKey))})
}

// previousAgent finds an earlier agent with the same hostname and an
// identical MAC address.
func (s *Server) previousAgent(hostname string, macs []string) string {
	want := map[string]bool{}
	for _, m := range macs {
		if hw, err := net.ParseMAC(m); err == nil {
			want[hw.String()] = true
		}
	}
	rows, err := s.db.Query(`SELECT id,macs,imported FROM agents WHERE lower(hostname)=lower(?) ORDER BY enrolled DESC`, hostname)
	if err != nil {
		return ""
	}
	defer rows.Close()
	for rows.Next() {
		var aid, js string
		var imported int
		rows.Scan(&aid, &js, &imported)
		if imported != 0 {
			// imported backups of this machine: the administrator decides
			// whether the new agent takes them over
			return aid
		}
		var have []string
		json.Unmarshal([]byte(js), &have)
		for _, m := range have {
			if hw, err := net.ParseMAC(m); err == nil && want[hw.String()] {
				return aid
			}
		}
	}
	return ""
}

// handleGoodbye is called by an agent that is being uninstalled. The agent
// is kept with its backups, marked as removed and its secret revoked; it
// no longer takes part in plans and does not show up as "offline".
func (s *Server) handleGoodbye(w http.ResponseWriter, r *http.Request, p *principal) {
	var req struct {
		Reason string `json:"reason"`
	}
	readJSON(r, &req)
	var host string
	s.db.QueryRow(`SELECT hostname FROM agents WHERE id=?`, p.AgentID).Scan(&host)
	s.db.Exec(`UPDATE agents SET removed=?,secret_hash='' WHERE id=?`, now(), p.AgentID)
	s.db.Exec(`UPDATE jobs SET status='canceled',message='Agent deinstalliert',finished=? WHERE agent_id=? AND status IN ('queued','waiting')`, now(), p.AgentID)
	s.audit("-", "agent_removed", fmt.Sprintf("%s (%s): %s", host, p.AgentID, req.Reason))
	s.publish("agent", map[string]any{"id": p.AgentID, "online": false, "removed": true})
	writeJSON(w, map[string]string{"ok": "1"})
}

func (s *Server) handlePoll(w http.ResponseWriter, r *http.Request, p *principal) {
	var info proto.AgentInfo
	if err := readJSON(r, &info); err != nil {
		httpErr(w, 400, "ungültige Anfrage")
		return
	}
	// a clone of this machine must neither update its data nor get its jobs
	if s.checkMachine(w, p.AgentID, &info) {
		return
	}
	var prevSeen int64
	s.db.QueryRow(`SELECT last_seen FROM agents WHERE id=?`, p.AgentID).Scan(&prevSeen)
	if now()-prevSeen >= 120 {
		s.publish("agent", map[string]any{"id": p.AgentID, "online": true})
	}
	q := `UPDATE agents SET hostname=?,os=?,os_version=?,arch=?,version=?,ips=?,macs=?,last_seen=? WHERE id=?`
	args := []any{info.Hostname, info.OS, info.OSVersion, info.Arch, info.Version, jsonStr(info.IPs), jsonStr(info.MACs), now(), p.AgentID}
	if info.Layout != nil {
		q = `UPDATE agents SET hostname=?,os=?,os_version=?,arch=?,version=?,ips=?,macs=?,last_seen=?,layout=? WHERE id=?`
		args = []any{info.Hostname, info.OS, info.OSVersion, info.Arch, info.Version, jsonStr(info.IPs), jsonStr(info.MACs), now(), jsonStr(info.Layout), p.AgentID}
	}
	s.db.Exec(q, args...)
	if info.VMTarget != nil {
		s.db.Exec(`UPDATE agents SET vm_target=? WHERE id=?`, jsonStr(info.VMTarget), p.AgentID)
	}
	if info.Hardware != nil {
		s.db.Exec(`UPDATE agents SET hardware=? WHERE id=?`, jsonStr(info.Hardware), p.AgentID)
	}
	if info.VMs != nil {
		s.saveVMs(p.AgentID, *info.VMs)
	}
	s.closeForgottenJobs(p.AgentID, info.RunningJob)

	wake := s.wakeChan(p.AgentID)
	deadline := time.After(25 * time.Second)
	tick := time.NewTicker(5 * time.Second)
	defer tick.Stop()
	s.lists.able(p.AgentID, info.Lists)
	for {
		if l := s.lists.next(p.AgentID); l != nil {
			writeJSON(w, proto.Job{List: l})
			return
		}
		job, err := s.dispatch(p.AgentID)
		if err != nil {
			httpErr(w, 500, "%v", err)
			return
		}
		if job != nil {
			writeJSON(w, job)
			return
		}
		select {
		case <-wake:
		case <-tick.C:
		case <-deadline:
			s.db.Exec(`UPDATE agents SET last_seen=? WHERE id=?`, now(), p.AgentID)
			w.WriteHeader(http.StatusNoContent)
			return
		case <-r.Context().Done():
			return
		}
	}
}

// jobFor checks that the principal may report on the job.
func (s *Server) jobFor(r *http.Request, p *principal) (int64, string, string, error) {
	id, _ := strconv.ParseInt(r.PathValue("id"), 10, 64)
	var agentID, status, typ string
	if err := s.db.QueryRow(`SELECT agent_id,status,type FROM jobs WHERE id=?`, id).Scan(&agentID, &status, &typ); err != nil {
		return 0, "", "", errors.New("Auftrag unbekannt")
	}
	if p.restore() {
		if p.RestoreJob != id {
			return 0, "", "", errors.New("Token gilt nicht für diesen Auftrag")
		}
	} else if agentID != p.AgentID {
		return 0, "", "", errors.New("Auftrag gehört zu einem anderen Agent")
	}
	return id, status, typ, nil
}

func (s *Server) handleProgress(w http.ResponseWriter, r *http.Request, p *principal) {
	id, status, typ, err := s.jobFor(r, p)
	if err != nil {
		httpErr(w, 403, "%v", err)
		return
	}
	var pr proto.Progress
	if err := readJSON(r, &pr); err != nil {
		httpErr(w, 400, "ungültige Anfrage")
		return
	}
	if status == "failed" || status == "canceled" {
		// the server already closed this job (e.g. no report for too
		// long, see failStalledJobs): tell the agent to stop working on it
		writeJSON(w, proto.ProgressReply{Cancel: true})
		return
	}
	if p.restore() && (typ == proto.JobRestoreVM || typ == proto.JobBootTest) {
		s.appendLog(id, pr.Log)
		pr.Log = nil
		if _, err := s.db.Exec("UPDATE vm_guest SET progress=? WHERE job_id=?", jsonStr(pr), id); err != nil {
			httpErr(w, 500, "Fortschritt konnte nicht gespeichert werden")
			return
		}
		writeJSON(w, proto.ProgressReply{})
		return
	}
	if status == "waiting" {
		s.db.Exec(`UPDATE jobs SET status='running' WHERE id=?`, id)
	}
	s.db.Exec(`UPDATE jobs SET percent=?,message=?,files=?,bytes=?,total=?,updated=? WHERE id=?`, pr.Percent, pr.Message, pr.Files, pr.Bytes, pr.Total, now(), id)
	if !p.restore() {
		// agents do not poll while they work on a job
		s.db.Exec(`UPDATE agents SET last_seen=? WHERE id=?`, now(), p.AgentID)
	}
	s.appendLog(id, pr.Log)
	s.trackSpeed(id, pr.Bytes, pr.Total)
	s.publishJob(id)
	var cancel bool
	s.db.QueryRow(`SELECT cancel FROM jobs WHERE id=?`, id).Scan(&cancel)
	reply := proto.ProgressReply{Cancel: cancel}
	if !p.restore() {
		reply.List = s.lists.next(p.AgentID)
	}
	writeJSON(w, reply)
}

func (s *Server) handleResult(w http.ResponseWriter, r *http.Request, p *principal) {
	id, status, typ, err := s.jobFor(r, p)
	if err != nil {
		httpErr(w, 403, "%v", err)
		return
	}
	var res proto.JobResult
	if err := readJSON(r, &res); err != nil {
		httpErr(w, 400, "ungültige Anfrage")
		return
	}
	if status != "running" && status != "waiting" && status != "queued" {
		writeJSON(w, map[string]string{"ok": "ignored"})
		return
	}
	if p.restore() && (typ == proto.JobRestoreVM || typ == proto.JobBootTest) {
		if typ == proto.JobRestoreVM && res.Success {
			if err := s.checkGuestMode(id); err != nil {
				res.Success = false
				res.Message = err.Error()
			}
		}
		if _, err := s.db.Exec("UPDATE vm_guest SET result=? WHERE job_id=? AND result='null'", jsonStr(res), id); err != nil {
			httpErr(w, 500, "Ergebnis konnte nicht gespeichert werden")
			return
		}
		s.db.Exec("DELETE FROM restore_tokens WHERE job_id=?", id)
		writeJSON(w, map[string]string{"ok": "1"})
		return
	}
	st := "failed"
	switch {
	case res.Success && res.Waiting:
		st = "waiting"
	case res.Success:
		st = "success"
	}
	var cancel bool
	s.db.QueryRow(`SELECT cancel FROM jobs WHERE id=?`, id).Scan(&cancel)
	if cancel && !res.Success {
		st = "canceled"
	}
	fin := now()
	if st == "waiting" {
		fin = 0
	}
	pct := 100.0
	if st != "success" {
		pct = 0
	}
	var snapID string
	s.db.QueryRow(`SELECT snapshot_id FROM jobs WHERE id=?`, id).Scan(&snapID)
	if typ == proto.JobBackup || typ == proto.JobImport {
		snapID = ""
		s.db.QueryRow(`SELECT id FROM snapshots WHERE job_id=?`, id).Scan(&snapID)
		if st == "success" && snapID == "" {
			st, res.Message, pct = "failed", "Backup meldet Erfolg, aber es wurde kein Backup gespeichert", 0
		}
	}
	result, err := s.db.Exec(`UPDATE jobs SET status=?,message=?,snapshot_id=?,finished=?,percent=CASE WHEN ?>0 THEN ? ELSE percent END WHERE id=? AND status IN ('running','waiting','queued')`,
		st, res.Message, snapID, fin, pct, pct, id)
	if err != nil {
		httpErr(w, 500, "Auftrag konnte nicht abgeschlossen werden")
		return
	}
	if n, _ := result.RowsAffected(); n == 0 {
		writeJSON(w, map[string]string{"ok": "ignored"})
		return
	}
	s.appendLog(id, res.Log)
	if typ == proto.JobBackup && st == "failed" && snapID == "" && connectionFailure(res.Message) {
		s.retryAfterDisconnect(id)
	}
	if typ == proto.JobRestoreVM || typ == proto.JobBootTest {
		s.db.Exec("DELETE FROM vm_guest WHERE job_id=?", id)
		s.db.Exec("DELETE FROM restore_tokens WHERE job_id=?", id)
	}
	if st != "waiting" && typ == proto.JobRestoreImage {
		s.db.Exec(`DELETE FROM restore_tokens WHERE job_id=?`, id)
	}
	if typ == proto.JobImport || typ == proto.JobAcronisScan {
		s.scrubImportSecrets()
	}
	if typ == proto.JobVMwareAttach {
		s.vmwareAttached(id, &res)
	}
	if typ == proto.JobAcronisScan && res.Catalog != nil {
		s.storeAcronisCatalog(id, res.Catalog)
	}
	if st == "success" && isRestoreJob(typ) {
		s.recordRestore(id, typ, res)
	}
	forgetSpeed(id)
	s.publishJob(id)
	switch st {
	case "failed":
		s.bg("notifyFailure", func() { s.notifyFailure(id) })
	case "success":
		if typ == proto.JobImport && snapID != "" {
			s.restoreAfterImport(id, snapID)
		}
		if typ == proto.JobBackup {
			var agentID string
			var planID int64
			s.db.QueryRow(`SELECT agent_id,plan_id FROM jobs WHERE id=?`, id).Scan(&agentID, &planID)
			s.applyRetention(agentID, planID, snapID)
		}
	}
	writeJSON(w, map[string]string{"ok": "1"})
}

func (s *Server) handleStale(w http.ResponseWriter, r *http.Request, p *principal) {
	id, status, _, err := s.jobFor(r, p)
	if err != nil {
		httpErr(w, 403, "%v", err)
		return
	}
	var res proto.JobResult
	readJSON(r, &res)
	if status == "waiting" {
		s.db.Exec(`UPDATE jobs SET status='failed',message=?,finished=? WHERE id=?`, res.Message, now(), id)
		s.db.Exec(`DELETE FROM restore_tokens WHERE job_id=?`, id)
		s.publishJob(id)
		s.bg("notifyFailure", func() { s.notifyFailure(id) })
	}
	writeJSON(w, map[string]string{"ok": "1"})
}

func (s *Server) handleMissing(w http.ResponseWriter, r *http.Request, p *principal) {
	var req proto.MissingRequest
	if err := readJSON(r, &req); err != nil || len(req.IDs) > 1000 {
		httpErr(w, 400, "ungültige Anfrage")
		return
	}
	if !s.backupRunning(w, p) {
		return
	}
	st, _, err := s.storeFor(p)
	if err != nil {
		httpErr(w, 503, "Speicherort nicht verfügbar: %v", err)
		return
	}
	resp := proto.MissingResponse{Missing: []repo.ID{}}
	for _, id := range req.IDs {
		if !st.Has(id) {
			resp.Missing = append(resp.Missing, id)
		}
	}
	writeJSON(w, resp)
}

// backupRunning refuses the request unless the agent is backing up. Chunks
// are only looked up and taken then: a machine can neither fill the storage
// nor find out what others have stored outside of its jobs, and an agent
// whose job the server has closed stops uploading (4xx is not retried).
func (s *Server) backupRunning(w http.ResponseWriter, p *principal) bool {
	var ok bool
	s.db.QueryRow(`SELECT EXISTS (SELECT 1 FROM jobs WHERE agent_id=? AND type IN ('backup','import_image') AND status='running')`, p.AgentID).Scan(&ok)
	if !ok {
		httpErr(w, 409, "kein laufender Backup-Auftrag für diesen Rechner")
	}
	return ok
}

func (s *Server) handlePutChunk(w http.ResponseWriter, r *http.Request, p *principal) {
	id, err := repo.ParseID(r.PathValue("id"))
	if err != nil {
		httpErr(w, 400, "%v", err)
		return
	}
	if !s.backupRunning(w, p) {
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 16<<20))
	if err != nil {
		httpErr(w, 400, "%v", err)
		return
	}
	st, _, err := s.storeFor(p)
	if err != nil {
		httpErr(w, 503, "Speicherort nicht verfügbar: %v", err)
		return
	}
	if free, reserve, ok := storeSpace(st); ok && free-int64(len(body)) < reserve && !st.Has(id) {
		// 507 ends the backup on the agent (no retry): the reserve stays free
		httpErr(w, http.StatusInsufficientStorage, "%v", errStorageFull(free, reserve))
		return
	}
	if err := st.PutCompressed(id, body); err != nil {
		httpErr(w, 400, "%v", err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleGetChunk(w http.ResponseWriter, r *http.Request, p *principal) {
	id, err := repo.ParseID(r.PathValue("id"))
	if err != nil {
		httpErr(w, 400, "%v", err)
		return
	}
	st, _, err := s.storeFor(p)
	if err != nil {
		httpErr(w, 503, "Speicherort nicht verfügbar: %v", err)
		return
	}
	if !s.chunkAllowed(p, st, id) {
		httpErr(w, 403, "Block gehört zu keinem Backup, das dieser Rechner gerade lesen darf")
		return
	}
	z, err := st.GetCompressed(id)
	if errors.Is(err, repo.ErrNotFound) {
		httpErr(w, 404, "Chunk nicht vorhanden")
		return
	}
	if err != nil {
		httpErr(w, 500, "%v", err)
		return
	}
	w.Header().Set("Content-Type", "application/zstd")
	w.Write(z)
}

func (s *Server) handlePostSnapshot(w http.ResponseWriter, r *http.Request, p *principal) {
	var snap repo.Snapshot
	if err := readJSON(r, &snap); err != nil || snap.ID == "" || strings.ContainsAny(snap.ID, `/\.`) {
		httpErr(w, 400, "ungültiges Backup")
		return
	}
	snap.AgentID = p.AgentID
	// one at a time: checking a tree takes memory
	if _, busy := s.saving.LoadOrStore(p.AgentID, true); busy {
		httpErr(w, 409, "ein Backup dieses Rechners wird bereits gespeichert")
		return
	}
	defer s.saving.Delete(p.AgentID)
	// A snapshot is only accepted for the backup job the server handed
	// out, and plan, kind and time come from that job: a compromised
	// machine must not be able to push its real backups out of the
	// retention window with forged ones.
	var jobID, jobPlan, started int64
	var params, jobType string
	err := s.db.QueryRow(`SELECT id,type,plan_id,started,params FROM jobs WHERE agent_id=? AND type IN ('backup','import_image') AND status='running' ORDER BY id DESC LIMIT 1`,
		p.AgentID).Scan(&jobID, &jobType, &jobPlan, &started, &params)
	if err != nil || p.restore() {
		httpErr(w, 409, "kein laufender Backup-Auftrag für diesen Rechner")
		return
	}
	var dup int
	s.db.QueryRow(`SELECT COUNT(*) FROM snapshots WHERE job_id=?`, jobID).Scan(&dup)
	if dup > 0 {
		httpErr(w, 409, "für diesen Auftrag wurde bereits ein Backup gespeichert")
		return
	}
	var bp proto.BackupParams
	if jobType == proto.JobImport {
		s.importedSnapshot(&snap, params)
	} else {
		json.Unmarshal([]byte(params), &bp)
		snap.PlanID, snap.Kind, snap.Imported = jobPlan, bp.Kind, ""
		if snap.Kind == "" {
			snap.Kind = "image"
		}
		if started > 0 {
			snap.Time = time.Unix(started, 0).UTC()
		}
	}
	st, storageID, err := s.storeFor(p)
	if err != nil {
		httpErr(w, 503, "Speicherort nicht verfügbar: %v", err)
		return
	}
	var files, bytes, newBytes int64
	for _, v := range snap.Volumes {
		// a list that repeats one block over and over would unpack to a
		// tree of any size
		seen := make(map[repo.ID]bool, len(v.Tree))
		for _, id := range v.Tree {
			if seen[id] {
				httpErr(w, 400, "Verzeichnisbaum enthält einen Block mehrfach (%s)", id)
				return
			}
			seen[id] = true
			if !st.Has(id) {
				httpErr(w, 400, "Verzeichnisbaum unvollständig (%s)", id)
				return
			}
		}
		files += v.Files
		bytes += v.Bytes
		newBytes += v.NewBytes
	}
	// What the backup refers to must be on disk before it is accepted.
	if err := st.Flush(); err != nil {
		httpErr(w, 500, "Speicherort: %v", err)
		return
	}
	// Every referenced chunk must be in the storage. Chunks of unchanged
	// files are taken over from the previous backup without an upload, so
	// a chunk that vanished since then (or a faulty or compromised agent)
	// would otherwise produce a backup that can not be restored and that
	// the cleanup has to work around.
	missing, err := missingChunks(&snap, st)
	if err != nil {
		httpErr(w, 400, "Verzeichnisbaum nicht lesbar: %v", err)
		return
	}
	if missing > 0 {
		// the previous backup can not serve as a base any more: the next
		// run reads every file again and uploads what is missing
		if bp.Parent != "" {
			msg := fmt.Sprintf("%d Datenblöcke fehlen im Speicherort, Backup nur teilweise wiederherstellbar", missing)
			s.db.Exec(`UPDATE snapshots SET damaged=1,verified=?,verify_ok=0,verify_msg=? WHERE id=? AND agent_id=?`, now(), msg, bp.Parent, p.AgentID)
		}
		s.log.Printf("Backup %s von %s abgelehnt: %d Datenblöcke fehlen", snap.ID, p.AgentID, missing)
		httpErr(w, 400, "Backup unvollständig: %d Datenblöcke fehlen im Speicherort. Das nächste Backup liest alle Dateien neu.", missing)
		return
	}
	data := jsonStr(snap)
	// checked again in the same statement: one backup per job
	res, err := s.db.Exec(`INSERT INTO snapshots(id,agent_id,plan_id,time,kind,files,bytes,new_bytes,data,storage_id,job_id,locked_until)
		SELECT ?,?,?,?,?,?,?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM snapshots WHERE job_id=?)`,
		snap.ID, snap.AgentID, snap.PlanID, snap.Time.Unix(), snap.Kind, files, bytes, newBytes, data, storageID, jobID, s.lockUntil(now()), jobID)
	if err != nil {
		httpErr(w, 500, "%v", err)
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		httpErr(w, 409, "für diesen Auftrag wurde bereits ein Backup gespeichert")
		return
	}
	s.saveDescription(jobID, st, snap.ID, data)
	s.bg("buildIndex", func() { s.buildIndex(snap.ID) })
	if q := int64(s.settingInt("quarantine_at", 0)); q > 0 && q >= started {
		s.bg("checkComplete", func() { s.checkComplete(snap.ID, st, &snap) })
	}
	w.WriteHeader(http.StatusNoContent)
}

// writeDescription writes the description of a backup to snapshots/ below
// dir, a storage or the data directory.
func writeDescription(dir, id, data string) error {
	return repo.WriteDurable(filepath.Join(dir, "snapshots", id+".json"), []byte(data))
}

// saveDescription stores the description of an accepted backup as files
// too, so a storage can be read without the database: a rebuilt server
// finds the backups made after its last server backup only there. The
// backup itself is complete, so a failure does not undo it; it goes to the
// server log and the log of the job.
func (s *Server) saveDescription(job int64, st *repo.Store, id, data string) {
	warn := func(format string, args ...any) {
		msg := fmt.Sprintf(format, args...)
		s.log.Print(msg)
		s.appendLog(job, []string{time.Now().Format("15:04:05 ") + msg})
	}
	if err := writeDescription(st.Dir(), id, data); err != nil {
		warn("Achtung: Beschreibung von Backup %s nicht in den Speicherort geschrieben: %v. Muss der Server neu aufgebaut werden, fehlt dieses Backup, wenn es nicht in der Server-Sicherung steht.", id, err)
	}
	if err := writeDescription(s.opt.DataDir, id, data); err != nil {
		warn("Kopie der Beschreibung von Backup %s nicht in den Datenordner geschrieben: %v", id, err)
	}
}

// missingChunks counts the chunks a snapshot references that are not in
// the store. An error means a tree could not be read at all.
func missingChunks(snap *repo.Snapshot, st *repo.Store) (int, error) {
	missing := 0
	seen := map[repo.ID]struct{}{}
	err := snap.Refs(st.Get, func(id repo.ID) {
		if _, ok := seen[id]; ok {
			return
		}
		seen[id] = struct{}{}
		if !st.Has(id) {
			missing++
		}
	})
	return missing, err
}

func (s *Server) loadSnapshot(id string) (*repo.Snapshot, error) {
	var data string
	if err := s.db.QueryRow(`SELECT data FROM snapshots WHERE id=? AND deleted=0`, id).Scan(&data); err != nil {
		return nil, errors.New("Backup nicht gefunden")
	}
	var snap repo.Snapshot
	return &snap, json.Unmarshal([]byte(data), &snap)
}

func (s *Server) handleGetSnapshot(w http.ResponseWriter, r *http.Request, p *principal) {
	id := r.PathValue("id")
	snap, err := s.loadSnapshot(id)
	if err != nil {
		httpErr(w, 404, "%v", err)
		return
	}
	allowed := snap.AgentID == p.AgentID && !p.restore()
	if p.restore() {
		allowed = p.RestoreSnap == id
	} else if !allowed {
		// restoring another machine's backup onto this agent
		var n int
		s.db.QueryRow(`SELECT COUNT(*) FROM jobs WHERE agent_id=? AND status='running' AND type IN ('restore_files','restore_vm','test_vm') AND json_extract(params,'$.snapshot_id')=?`,
			p.AgentID, id).Scan(&n)
		allowed = n > 0
	}
	if !allowed {
		httpErr(w, 403, "kein Zugriff auf dieses Backup")
		return
	}
	writeJSON(w, snap)
}

func (s *Server) serveDataFile(w http.ResponseWriter, r *http.Request, rel string, allowed ...string) {
	rel = filepath.ToSlash(filepath.Clean("/" + rel))[1:]
	ok := false
	for _, a := range allowed {
		if strings.HasPrefix(rel, a+"/") {
			ok = true
		}
	}
	if !ok {
		httpErr(w, 403, "nicht erlaubt")
		return
	}
	http.ServeFile(w, r, s.path(filepath.FromSlash(rel)))
}

func (s *Server) handleDownload(w http.ResponseWriter, r *http.Request, p *principal) {
	if p.ImageGuest {
		httpErr(w, 403, "Kein Download mit VM-Ticket")
		return
	}
	s.serveDataFile(w, r, r.PathValue("path"), "agents", "rescue")
}

// Agent binaries are public: push installs download them before enrolling.
func (s *Server) handlePublicAgentDownload(w http.ResponseWriter, r *http.Request) {
	s.serveDataFile(w, r, "agents/"+r.PathValue("path"), "agents")
}

func (s *Server) handleRescueInfo(w http.ResponseWriter, r *http.Request, p *principal) {
	if !p.restore() {
		httpErr(w, 403, "nur mit Wiederherstellungs-Token")
		return
	}
	snap, err := s.loadSnapshot(p.RestoreSnap)
	if err != nil {
		httpErr(w, 404, "%v", err)
		return
	}
	s.db.Exec(`UPDATE jobs SET status='running',message='Wiederherstellungsumgebung verbunden' WHERE id=? AND status IN ('waiting','queued')`, p.RestoreJob)
	s.appendLog(p.RestoreJob, []string{time.Now().Format("15:04:05 ") + "Wiederherstellungsumgebung verbunden von " + clientIP(r)})
	writeJSON(w, proto.RestoreInfo{JobID: p.RestoreJob, Snapshot: snap, Volume: s.restoreVolume(p.RestoreJob)})
}

func (s *Server) handleRescueCode(w http.ResponseWriter, r *http.Request) {
	if !s.codes.allow(clientIP(r)) {
		httpErr(w, 429, "zu viele Versuche, bitte eine Minute warten")
		return
	}
	var req struct{ Code string }
	if err := readJSON(r, &req); err != nil || req.Code == "" {
		httpErr(w, 400, "ungültige Anfrage")
		return
	}
	var jobID, expires int64
	var snapID, agentID string
	err := s.db.QueryRow(`SELECT job_id,snapshot_id,agent_id,expires FROM restore_tokens t WHERE code_hash=? AND `+activeRestore,
		sha(strings.ToUpper(strings.TrimSpace(req.Code)))).Scan(&jobID, &snapID, &agentID, &expires)
	if err != nil || expires < now() {
		httpErr(w, 403, "Code ungültig oder abgelaufen")
		return
	}
	snap, err := s.loadSnapshot(snapID)
	if err != nil {
		httpErr(w, 404, "%v", err)
		return
	}
	// The code stays valid while the job waits or runs, because the rescue
	// system may have to be started again. Only the last start counts: its
	// token replaces those handed out for this code before.
	tok := randToken(32)
	s.db.Exec(`DELETE FROM restore_tokens WHERE job_id=? AND code_hash=''`, jobID)
	s.db.Exec(`INSERT INTO restore_tokens(hash,job_id,snapshot_id,agent_id,expires) VALUES(?,?,?,?,?)`, sha(tok), jobID, snapID, agentID, now()+48*3600)
	writeJSON(w, proto.RestoreInfo{JobID: jobID, Token: tok, Snapshot: snap, Volume: s.restoreVolume(jobID)})
}

// restoreVolume returns the VM of a VM backup that a restore job writes
// (empty for an image restore).
func (s *Server) restoreVolume(jobID int64) string {
	var params string
	s.db.QueryRow(`SELECT params FROM jobs WHERE id=?`, jobID).Scan(&params)
	var p proto.RestoreImageParams
	json.Unmarshal([]byte(params), &p)
	return p.Volume
}

// newRestoreToken creates the token (and optionally a code) for an image restore job.
func (s *Server) newRestoreToken(jobID int64, snapID, agentID string, withCode bool) (tok, code string) {
	tok = randToken(32)
	codeHash := ""
	if withCode {
		code = randCode(8)
		codeHash = sha(code)
	}
	s.db.Exec(`INSERT INTO restore_tokens(hash,code_hash,job_id,snapshot_id,agent_id,expires) VALUES(?,?,?,?,?,?)`,
		sha(tok), codeHash, jobID, snapID, agentID, now()+48*3600)
	return tok, code
}
