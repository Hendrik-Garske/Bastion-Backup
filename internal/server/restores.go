package server

import (
	"encoding/csv"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	"bastion/internal/layout"
	"bastion/internal/pitr"
	"bastion/internal/proto"
	"bastion/internal/repo"
)

// Restore records document every successful restore: what was restored
// (backup, machine, volumes), with which software and onto which hardware.
// They are kept independently of the jobs and backups (keep_audit_days).

const restoreSchema = `
CREATE TABLE IF NOT EXISTS restores(
  id INTEGER PRIMARY KEY AUTOINCREMENT, job_id INTEGER UNIQUE, time INTEGER, type TEXT, user TEXT DEFAULT '',
  snapshot_id TEXT DEFAULT '', source TEXT DEFAULT '', source_os TEXT DEFAULT '', snapshot_time INTEGER DEFAULT 0,
  target_host TEXT DEFAULT '', message TEXT DEFAULT '', report TEXT DEFAULT '{}', source_info TEXT DEFAULT '{}');
CREATE INDEX IF NOT EXISTS restores_time ON restores(time);`

func isRestoreJob(typ string) bool {
	switch typ {
	case proto.JobRestoreFiles, proto.JobRestoreImage, proto.JobRestoreVM, proto.JobBootTest, proto.JobDatabase:
		return true
	}
	return false
}

type restoreRecord struct {
	ID           int64                `json:"id"`
	JobID        int64                `json:"job_id"`
	Time         int64                `json:"time"`
	Type         string               `json:"type"`
	User         string               `json:"user"`
	SnapshotID   string               `json:"snapshot_id"`
	Source       string               `json:"source"`
	SourceOS     string               `json:"source_os"`
	SnapshotTime int64                `json:"snapshot_time"`
	TargetHost   string               `json:"target_host"`
	Message      string               `json:"message"`
	Report       *proto.RestoreReport `json:"report,omitempty"`
	// SourceInfo is the backed-up machine with its hardware
	SourceInfo *proto.RestoreSource `json:"source_info,omitempty"`
}

// recordRestore keeps the record of a successful restore job. The details
// of the backup are copied, so the record outlives the backup.
func (s *Server) recordRestore(id int64, typ string, res proto.JobResult) {
	var user, snapID, params, agentID, target string
	s.db.QueryRow(`SELECT created_by,snapshot_id,params,agent_id FROM jobs WHERE id=?`, id).Scan(&user, &snapID, &params, &agentID)
	if snapID == "" {
		var p struct {
			SnapshotID string `json:"snapshot_id"`
		}
		json.Unmarshal([]byte(params), &p)
		snapID = p.SnapshotID
	}
	s.db.QueryRow(`SELECT hostname FROM agents WHERE id=?`, agentID).Scan(&target)
	report := res.Report
	if report == nil {
		report = &proto.RestoreReport{Software: "unbekannt (Agent oder Rettungsmedium ohne Bericht)"}
	}
	var source, sourceOS string
	var snapTime int64
	src := report.Source
	report.Source = nil // kept in its own column
	if typ == proto.JobDatabase {
		var r pitr.Request
		if json.Unmarshal([]byte(params), &r) == nil {
			source, snapTime = r.Database, r.At.Unix()
		}
	} else if snap, err := s.loadSnapshot(snapID); err == nil {
		source, snapTime = snap.Hostname, snap.Time.Unix()
		src = s.sourceOf(snap, src)
		sourceOS = snap.OS
		if src.Environment != "" {
			sourceOS = src.Environment
		} else if src.Host != nil && src.Host.Environment != "" {
			sourceOS = src.Host.Environment
		}
	}
	if src != nil && src.Kind != "" && src.Name != "" {
		source = src.Name + " (" + src.Kind + " auf " + source + ")"
	}
	if _, err := s.db.Exec(`INSERT OR REPLACE INTO restores(job_id,time,type,user,snapshot_id,source,source_os,snapshot_time,target_host,message,report,source_info)
		VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`, id, now(), typ, user, snapID, source, sourceOS, snapTime, target, res.Message, jsonStr(report), jsonStr(src)); err != nil {
		s.log.Printf("Wiederherstellungsprotokoll für Auftrag %d nicht gespeichert: %v", id, err)
		return
	}
	s.audit(user, "restore_done", fmt.Sprintf("Auftrag %d: %s von %s → %s", id, restoreKind(typ), source, restoreTarget(target, report)))
}

// sourceOf completes the description of the backed-up machine: a VM
// backup is described by the agent (VM and host); otherwise the hardware
// comes from the backup or, for older backups, from what the machine
// reports now.
func (s *Server) sourceOf(snap *repo.Snapshot, src *proto.RestoreSource) *proto.RestoreSource {
	current := func() (*proto.Hardware, string) {
		var hwJSON, ver string
		s.db.QueryRow(`SELECT COALESCE(hardware,''),COALESCE(os_version,'') FROM agents WHERE id=?`, snap.AgentID).Scan(&hwJSON, &ver)
		var hw proto.Hardware
		if json.Unmarshal([]byte(hwJSON), &hw) != nil || (hw.Manufacturer == "" && hw.Model == "" && hw.CPU == "") {
			return nil, ver
		}
		return &hw, ver
	}
	if src != nil {
		// a VM: the host comes from the backup, or what the host reports now
		if src.Host != nil && src.Host.Hardware == nil {
			if snap.Machine != nil {
				src.Host.Hardware, src.Host.Environment = snap.Machine, snap.OSVersion
			} else if hw, ver := current(); hw != nil {
				src.Host.Hardware, src.Host.Environment, src.Current = hw, ver, true
			}
		}
		return src
	}
	src = &proto.RestoreSource{Name: snap.Hostname, Hardware: snap.Machine, Environment: snap.OSVersion}
	if src.Hardware == nil {
		hw, ver := current()
		src.Hardware, src.Current = hw, hw != nil
		if src.Environment == "" {
			src.Environment = ver
		}
	}
	return src
}

func restoreKind(typ string) string {
	return map[string]string{proto.JobRestoreFiles: "Dateien", proto.JobRestoreImage: "Systemabbild",
		proto.JobRestoreVM: "VM", proto.JobDatabase: "Datenbankexport", proto.JobBootTest: "Starttest"}[typ]
}

func restoreTarget(host string, r *proto.RestoreReport) string {
	parts := []string{}
	if host != "" {
		parts = append(parts, host)
	}
	if r != nil && r.Target != "" && r.Target != host {
		parts = append(parts, r.Target)
	}
	if r != nil && r.Hardware != nil {
		if hw := hardwareLine(r.Hardware); hw != "" {
			parts = append(parts, hw)
		}
	}
	return strings.Join(parts, " · ")
}

// hardwareLine is the short form: manufacturer, model, serial number.
func hardwareLine(h *proto.Hardware) string {
	if h == nil {
		return ""
	}
	s := strings.TrimSpace(h.Manufacturer + " " + h.Model)
	if h.Manufacturer != "" && strings.HasPrefix(h.Model, h.Manufacturer) {
		s = h.Model
	}
	if h.Serial != "" {
		s += " (S/N " + h.Serial + ")"
	}
	return strings.TrimSpace(s)
}

func (s *Server) restoreRecords(where string, args []any, limit int) []restoreRecord {
	rows, err := s.db.Query(`SELECT id,job_id,time,type,user,snapshot_id,source,source_os,snapshot_time,target_host,message,report,COALESCE(source_info,'{}')
		FROM restores `+where+` ORDER BY time DESC, id DESC LIMIT ?`, append(args, limit)...)
	if err != nil {
		return nil
	}
	defer rows.Close()
	out := []restoreRecord{}
	for rows.Next() {
		var r restoreRecord
		var report, source string
		if rows.Scan(&r.ID, &r.JobID, &r.Time, &r.Type, &r.User, &r.SnapshotID, &r.Source, &r.SourceOS, &r.SnapshotTime, &r.TargetHost, &r.Message, &report, &source) != nil {
			continue
		}
		var src proto.RestoreSource
		if json.Unmarshal([]byte(source), &src) == nil && src.Name != "" {
			r.SourceInfo = &src
		}
		var rep proto.RestoreReport
		if json.Unmarshal([]byte(report), &rep) == nil {
			r.Report = &rep
		}
		out = append(out, r)
	}
	return out
}

func (s *Server) handleRestores(w http.ResponseWriter, r *http.Request, u *user) {
	where, args := "", []any{}
	if q := strings.TrimSpace(r.URL.Query().Get("q")); q != "" {
		where = "WHERE source LIKE ? OR target_host LIKE ? OR report LIKE ? OR source_info LIKE ?"
		like := "%" + q + "%"
		args = append(args, like, like, like, like)
	}
	writeJSON(w, s.restoreRecords(where, args, 1000))
}

// handleRestoresCSV exports the records for documentation (Excel: ";" and UTF-8 BOM).
func (s *Server) handleRestoresCSV(w http.ResponseWriter, r *http.Request, u *user) {
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="bastion-wiederherstellungen-%s.csv"`, time.Now().Format("2006-01-02")))
	w.Write([]byte{0xEF, 0xBB, 0xBF}) // UTF-8 BOM for Excel
	c := csv.NewWriter(w)
	c.Comma = ';'
	hwCols := func(p string) []string {
		return []string{p + "Hersteller", p + "Modell", p + "Seriennummer", p + "UUID", p + "BIOS", p + "Firmware", p + "Virtualisierung", p + "CPU", p + "Threads", p + "RAM", p + "Datenträger"}
	}
	head := []string{"Zeit", "Auftrag", "Art", "Benutzer", "Quelle", "Quell-System", "Stand des Backups", "Backup"}
	head = append(head, hwCols("Quelle ")...)
	head = append(head, "Quelle Host", "Quelle Host-Hardware", "Quelle Hardware aktuell statt zum Backup", "Inhalt", "Dateien", "Datenmenge", "Ziel", "Software", "Umgebung")
	head = append(head, hwCols("Ziel ")...)
	head = append(head, "Ziel Host", "Ziel Host-Hardware", "Ziel Host-System", "Erster Start", "Erster Start Rechner", "Erster Start System", "Erster Start Hardware", "Erster Start zugeordnet", "Meldung")
	c.Write(head)
	ts := func(t int64) string {
		if t == 0 {
			return ""
		}
		return time.Unix(t, 0).Local().Format("02.01.2006 15:04:05")
	}
	for _, rec := range s.restoreRecords("", nil, 100000) {
		rp := rec.Report
		if rp == nil {
			rp = &proto.RestoreReport{}
		}
		src := rec.SourceInfo
		if src == nil {
			src = &proto.RestoreSource{}
		}
		var srcHost, srcHostHW, current string
		if src.Host != nil {
			srcHost, srcHostHW = src.Host.Name+" ("+src.Host.Kind+")", hardwareLine(src.Host.Hardware)
		}
		if src.Current {
			current = "ja"
		}
		var host, hostHW, hostOS string
		if rp.Host != nil {
			host, hostHW, hostOS = rp.Host.Name+" ("+rp.Host.Kind+")", hardwareLine(rp.Host.Hardware), rp.Host.Environment
		}
		target := strings.TrimSpace(rec.TargetHost + " " + rp.Target)
		row := []string{ts(rec.Time), fmt.Sprint(rec.JobID), restoreKind(rec.Type), rec.User, rec.Source, rec.SourceOS, ts(rec.SnapshotTime), rec.SnapshotID}
		row = append(row, hwFields(src.Hardware)...)
		row = append(row, srcHost, srcHostHW, current, strings.Join(rp.Items, ", "), fmt.Sprint(rp.Files), human(rp.Bytes), target, rp.Software, rp.Environment)
		row = append(row, hwFields(rp.Hardware)...)
		var fbTime, fbHost, fbOS, fbHW, fbGuess string
		if fb := rp.FirstBoot; fb != nil {
			fbTime, fbHost, fbOS, fbHW = ts(fb.Time), fb.Hostname+" ("+fb.AgentID+")", fb.Environment, hardwareLine(fb.Hardware)
			if fb.Guessed {
				fbGuess = "ja"
			}
		}
		row = append(row, host, hostHW, hostOS, fbTime, fbHost, fbOS, fbHW, fbGuess, rec.Message)
		c.Write(row)
	}
	c.Flush()
}

// hwFields are the hardware columns of the CSV export.
func hwFields(hw *proto.Hardware) []string {
	if hw == nil {
		hw = &proto.Hardware{}
	}
	var disks []string
	for _, d := range hw.Disks {
		disks = append(disks, strings.Join(strings.Fields(fmt.Sprintf("%s %s %s %s", d.Name, d.Model, d.Serial, human(d.Size))), " "))
	}
	threads := ""
	if hw.Threads > 0 {
		threads = fmt.Sprint(hw.Threads)
	}
	return []string{hw.Manufacturer, hw.Model, hw.Serial, hw.UUID, hw.BIOS, strings.ToUpper(hw.Firmware), hw.Virtual, hw.CPU, threads, human(hw.Memory), strings.Join(disks, " | ")}
}

func human(n int64) string {
	if n <= 0 {
		return ""
	}
	return layout.Human(n)
}
