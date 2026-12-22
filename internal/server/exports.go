package server

import (
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"bastion/internal/bundle"
	"bastion/internal/layout"
	"bastion/internal/repo"
)

// A backup leaves the server as one encrypted file (see internal/bundle)
// and comes back the same way: as a download or upload in the browser, or
// from and to a folder this server reaches (a USB disk, the staging folder
// of a tape program).

const (
	jobExportFile = "export_file"
	jobImportFile = "import_file"
)

// exportOrder is a download the browser fetches next. The password stays in
// memory and never becomes part of an address.
type exportOrder struct {
	snap    *repo.Snapshot
	info    bundle.Info
	pass    string
	user    int64
	expires int64
}

// exportSnapshot returns what goes into the file: the whole backup, or one
// VM of a host's backup.
func (s *Server) exportSnapshot(id, volume string) (*repo.Snapshot, bundle.Info, error) {
	snap, err := s.loadSnapshot(id)
	if err != nil {
		return nil, bundle.Info{}, err
	}
	var host string
	s.db.QueryRow(`SELECT hostname FROM agents WHERE id=?`, snap.AgentID).Scan(&host)
	if host != "" {
		snap.Hostname = host // renamed since
	}
	if volume != "" {
		var only []repo.Volume
		for _, v := range snap.Volumes {
			if v.Key == volume {
				only = append(only, v)
			}
		}
		if snap.Kind != "vm" || len(only) == 0 {
			return nil, bundle.Info{}, fmt.Errorf("VM %s ist nicht in diesem Backup", volume)
		}
		snap.Volumes = only
	}
	info := bundle.InfoOf(snap)
	info.Volume = volume
	return snap, info, nil
}

func (s *Server) handleExport(w http.ResponseWriter, r *http.Request, u *user) {
	var req struct {
		Passphrase string `json:"passphrase"`
		Volume     string `json:"volume"`
		Folder     string `json:"folder"` // on this server; "" = download
	}
	if err := readJSON(r, &req); err != nil {
		httpErr(w, 400, "ungültige Anfrage")
		return
	}
	if len([]rune(req.Passphrase)) < bundle.MinPassphrase {
		httpErr(w, 400, "das Passwort braucht mindestens %d Zeichen", bundle.MinPassphrase)
		return
	}
	snap, info, err := s.exportSnapshot(r.PathValue("id"), req.Volume)
	if err != nil {
		httpErr(w, 404, "%v", err)
		return
	}
	detail := fmt.Sprintf("%s vom %s", info.Name(), snap.Time.Local().Format("02.01.2006 15:04"))
	if req.Folder == "" {
		t := now()
		s.exports.Range(func(k, v any) bool {
			if v.(*exportOrder).expires < t {
				s.exports.Delete(k)
			}
			return true
		})
		tok := randToken(24)
		s.exports.Store(tok, &exportOrder{snap: snap, info: info, pass: req.Passphrase, user: u.ID, expires: t + 300})
		s.audit(u.Name, "snapshot_export", detail)
		writeJSON(w, map[string]string{"url": "/api/exports/" + tok})
		return
	}
	if !allowed(u.Role, "admin") {
		httpErr(w, 403, "In einen Ordner des Servers exportieren nur Administratoren")
		return
	}
	if st, err := os.Stat(req.Folder); err != nil || !st.IsDir() || !filepath.IsAbs(req.Folder) {
		httpErr(w, 400, "Ordner %s ist auf dem Server nicht vorhanden", req.Folder)
		return
	}
	file := filepath.Join(req.Folder, info.FileName())
	if _, err := os.Stat(file); err == nil {
		httpErr(w, 409, "%s ist schon vorhanden", file)
		return
	}
	job, err := s.serverJob(jobExportFile, map[string]string{"snapshot_id": snap.ID, "volume": req.Volume, "path": file}, u.Name)
	if err != nil {
		httpErr(w, 500, "%v", err)
		return
	}
	s.audit(u.Name, "snapshot_export", detail+" nach "+file)
	s.bg("export", func() {
		msg, err := s.exportTo(job, file, snap, info, req.Passphrase)
		s.endServerJob(job, msg, err)
	})
	writeJSON(w, map[string]int64{"job_id": job})
}

func (s *Server) handleExportDownload(w http.ResponseWriter, r *http.Request, u *user) {
	v, ok := s.exports.LoadAndDelete(r.PathValue("token"))
	if !ok || v.(*exportOrder).expires < now() || v.(*exportOrder).user != u.ID {
		httpErr(w, 404, "Der Export ist abgelaufen. Bitte neu starten.")
		return
	}
	o := v.(*exportOrder)
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename*=UTF-8''%s`, urlEscape(o.info.FileName())))
	if _, err := s.writeExport(w, o.snap, o.info, o.pass, func(int64) error { return r.Context().Err() }); err != nil {
		s.log.Printf("Export von %s abgebrochen: %v", o.snap.ID, err)
		// the browser must not take what it has for a complete file
		panic(http.ErrAbortHandler)
	}
}

// writeExport streams a backup in the order its data is needed. step is
// called with the bytes read so far and can stop the export.
func (s *Server) writeExport(w io.Writer, snap *repo.Snapshot, info bundle.Info, pass string, step func(int64) error) (int64, error) {
	st, err := s.snapStore(snap.ID)
	if err != nil {
		return 0, err
	}
	bw, err := bundle.NewWriter(w, pass, info)
	if err != nil {
		return 0, err
	}
	var failed error
	err = snap.Refs(st.Get, func(id repo.ID) {
		if failed != nil || bw.Has(id) {
			return
		}
		if failed = step(bw.Size()); failed != nil {
			return
		}
		var z []byte
		if z, failed = st.GetCompressed(id); failed == nil {
			failed = bw.Put(id, z)
		}
	})
	if failed != nil {
		return 0, failed
	}
	if err != nil {
		return 0, err
	}
	return bw.Size(), bw.Finish(snap)
}

func (s *Server) exportTo(job int64, file string, snap *repo.Snapshot, info bundle.Info, pass string) (string, error) {
	// the final name appears only when the file is complete
	part := file + ".teil"
	f, err := os.OpenFile(part, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return "", err
	}
	n, err := s.writeExport(f, snap, info, pass, s.jobStep(job, info.Bytes))
	if err == nil {
		err = f.Sync()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = os.Rename(part, file)
	}
	if err != nil {
		os.Remove(part)
		return "", err
	}
	return fmt.Sprintf("%s geschrieben (%s)", file, layout.Human(n)), nil
}

// ---------- jobs of the server itself ----------

var errCanceled = errors.New("Abgebrochen")

func (s *Server) serverJob(typ string, params any, by string) (int64, error) {
	res, err := s.db.Exec(`INSERT INTO jobs(agent_id,plan_id,type,params,status,created,started,created_by,message) VALUES('',0,?,?,'running',?,?,?,'')`,
		typ, jsonStr(params), now(), now(), by)
	if err != nil {
		return 0, err
	}
	id, err := res.LastInsertId()
	s.publishJob(id)
	return id, err
}

// jobStep reports progress every two seconds and notices a cancel.
func (s *Server) jobStep(job, total int64) func(int64) error {
	last := time.Now()
	return func(done int64) error {
		if time.Since(last) < 2*time.Second {
			return nil
		}
		last = time.Now()
		if s.moveCanceled(job) {
			return errCanceled
		}
		pct := 0.0
		if total > 0 {
			pct = min(99, float64(done)*100/float64(total))
		}
		s.db.Exec(`UPDATE jobs SET bytes=?,percent=?,message=?,updated=? WHERE id=?`, done, pct, layout.Human(done)+" übertragen", now(), job)
		s.trackSpeed(job, done, 0)
		s.publishJob(job)
		return nil
	}
}

func (s *Server) endServerJob(job int64, msg string, err error) {
	status := "success"
	if err != nil {
		status, msg = "failed", err.Error()
		if errors.Is(err, errCanceled) {
			status = "canceled"
		}
	}
	s.appendLog(job, []string{time.Now().Format("15:04:05 ") + msg})
	s.db.Exec(`UPDATE jobs SET status=?,message=?,finished=?,percent=CASE WHEN ?='success' THEN 100 ELSE percent END WHERE id=?`, status, msg, now(), status, job)
	forgetSpeed(job)
	s.publishJob(job)
	if status == "failed" {
		s.bg("notifyFailure", func() { s.notifyFailure(job) })
	}
}

// ---------- import ----------

// handleImportFile takes an export file: as the request's body, or from a
// path on this server. The password comes in a header (Base64), so the body
// can be the file as it is. With check only its beginning is needed: a wrong
// password is noticed before gigabytes are on their way.
func (s *Server) handleImportFile(w http.ResponseWriter, r *http.Request, u *user) {
	pass, err := base64.StdEncoding.DecodeString(r.Header.Get("X-Bastion-Passphrase"))
	if err != nil || len(pass) == 0 {
		httpErr(w, 400, "Passwort fehlt")
		return
	}
	target := r.URL.Query().Get("target")
	if target != "" && s.db.QueryRow(`SELECT id FROM agents WHERE id=? AND removed=0`, target).Scan(&target) != nil {
		httpErr(w, 400, "Zielsystem nicht gefunden")
		return
	}
	var src io.Reader = r.Body
	size, name := r.ContentLength, "Upload"
	var file *os.File
	if p := r.URL.Query().Get("path"); p != "" {
		if file, err = os.Open(p); err != nil {
			httpErr(w, 400, "Datei nicht lesbar: %v", err)
			return
		}
		if st, err := file.Stat(); err == nil {
			size = st.Size()
		}
		src, name = file, p
	}
	closeFile := func() {
		if file != nil {
			file.Close()
		}
	}
	sc, err := bundle.NewScanner(src, string(pass))
	if err == nil {
		err = s.importable(sc.Info)
	}
	if err != nil {
		closeFile()
		httpErr(w, 400, "%v", err)
		return
	}

	if r.URL.Query().Has("check") { // only the beginning was sent
		closeFile()
		writeJSON(w, sc.Info)
		return
	}

	// The cleanup deletes what no backup refers to, so the two exclude each
	// other: runGC waits for this job type.
	s.gcMu.Lock()
	if s.gcRunning {
		s.gcMu.Unlock()
		closeFile()
		httpErr(w, 409, "Die Bereinigung läuft gerade. Bitte später noch einmal versuchen.")
		return
	}
	job, err := s.serverJob(jobImportFile, map[string]string{"path": name, "name": sc.Info.Name()}, u.Name)
	s.gcMu.Unlock()
	if err != nil {
		closeFile()
		httpErr(w, 500, "%v", err)
		return
	}
	s.audit(u.Name, "import", fmt.Sprintf("Exportdatei: %s vom %s", sc.Info.Name(), sc.Info.Time.Local().Format("02.01.2006 15:04")))
	run := func() error {
		defer closeFile()
		msg, err := s.importBundle(job, sc, size, target)
		s.endServerJob(job, msg, err)
		return err
	}
	if file != nil {
		s.bg("import", func() { run() })
	} else if err := run(); err != nil {
		httpErr(w, 400, "%v", err)
		return
	}
	writeJSON(w, map[string]int64{"job_id": job})
}

func (s *Server) importable(in bundle.Info) error {
	if in.SnapshotID == "" || strings.ContainsAny(in.SnapshotID, `/\.`) {
		return errors.New("Exportdatei beschädigt")
	}
	var n int
	s.db.QueryRow(`SELECT COUNT(*) FROM snapshots WHERE id=? AND deleted=0`, in.SnapshotID).Scan(&n)
	if n > 0 {
		return errors.New("Diese Sicherung ist auf dem Server schon vorhanden")
	}
	return nil
}

func (s *Server) importBundle(job int64, sc *bundle.Scanner, size int64, target string) (string, error) {
	storage := s.defaultStorage()
	st, err := s.storeByID(storage)
	if err != nil {
		return "", err
	}
	var done, fresh int64
	step := s.jobStep(job, size)
	snap, err := sc.Chunks(func(id repo.ID, z []byte) error {
		done += int64(len(z))
		if err := step(done); err != nil || st.Has(id) {
			return err
		}
		if free, reserve, ok := storeSpace(st); ok && free-int64(len(z)) < reserve {
			return errStorageFull(free, reserve)
		}
		fresh += int64(len(z))
		return st.PutCompressed(id, z)
	})
	if err != nil {
		return "", err
	}
	if snap.ID != sc.Info.SnapshotID {
		return "", errors.New("Exportdatei beschädigt")
	}
	if err := st.Flush(); err != nil {
		return "", err
	}
	if n, err := missingChunks(snap, st); err != nil {
		return "", fmt.Errorf("Verzeichnisbaum nicht lesbar: %w", err)
	} else if n > 0 {
		return "", fmt.Errorf("Sicherung unvollständig: %d Datenblöcke fehlen", n)
	}
	owner, err := s.importOwner(snap, target)
	if err != nil {
		return "", err
	}
	snap.AgentID, snap.PlanID, snap.Parent = owner, 0, ""
	if snap.Time.Unix() > now() {
		snap.Time = time.Now().UTC()
	}
	var files, bytes int64
	for _, v := range snap.Volumes {
		files += v.Files
		bytes += v.Bytes
	}
	data := jsonStr(snap)
	// a row the cleanup has not removed yet gives way
	s.db.Exec(`DELETE FROM snapshots WHERE id=? AND deleted=1`, snap.ID)
	if _, err := s.db.Exec(`INSERT INTO snapshots(id,agent_id,plan_id,time,kind,files,bytes,new_bytes,data,storage_id,job_id,locked_until) VALUES(?,?,0,?,?,?,?,?,?,?,?,?)`,
		snap.ID, owner, snap.Time.Unix(), snap.Kind, files, bytes, fresh, data, storage, job, s.lockUntil(now())); err != nil {
		return "", err
	}
	s.saveDescription(job, st, snap.ID, data)
	s.db.Exec(`UPDATE jobs SET agent_id=?,snapshot_id=? WHERE id=?`, owner, snap.ID, job)
	s.bg("buildIndex", func() { s.buildIndex(snap.ID) })
	return fmt.Sprintf("Sicherung von %s vom %s importiert (%s)", sc.Info.Name(), snap.Time.Local().Format("02.01.2006 15:04"), layout.Human(bytes)), nil
}

// importOwner finds the machine an imported backup belongs to: the chosen
// one, the one it came from, or an entry without an agent that is made for it.
func (s *Server) importOwner(snap *repo.Snapshot, target string) (string, error) {
	if target != "" {
		return target, nil
	}
	var id string
	if snap.AgentID != "" && s.db.QueryRow(`SELECT id FROM agents WHERE id=? AND removed=0`, snap.AgentID).Scan(&id) == nil {
		return id, nil
	}
	if s.db.QueryRow(`SELECT id FROM agents WHERE imported=1 AND removed=0 AND os=? AND lower(hostname)=lower(?) ORDER BY enrolled LIMIT 1`,
		snap.OS, snap.Hostname).Scan(&id) == nil {
		return id, nil
	}
	id = hex.EncodeToString(random(8))
	// the secret is never handed out: nobody can log in as the entry
	_, err := s.db.Exec(`INSERT INTO agents(id,hostname,os,os_version,layout,arch,secret_hash,enrolled,imported) VALUES(?,?,?,?,?,'amd64',?,?,1)`,
		id, snap.Hostname, snap.OS, snap.OSVersion, jsonStr(snap.Layout), sha(randToken(32)), now())
	s.publish("enrolled", nil)
	return id, err
}
