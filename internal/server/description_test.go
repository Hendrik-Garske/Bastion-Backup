package server

import (
	"bytes"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"bastion/internal/proto"
	"bastion/internal/repo"
)

// blockDescriptions puts a file where the folder snapshots/ belongs, so
// nothing can be written there, not even by root.
func blockDescriptions(t *testing.T, dir string) {
	t.Helper()
	p := filepath.Join(dir, "snapshots")
	os.RemoveAll(p)
	if err := os.WriteFile(p, nil, 0o600); err != nil {
		t.Fatal(err)
	}
}

// runBackup lets machine a1 deliver a small backup for a running job.
func runBackup(t *testing.T, s *Server, id string) (job int64) {
	t.Helper()
	st, err := s.storeByID(s.defaultStorage())
	if err != nil {
		t.Fatal(err)
	}
	var tree bytes.Buffer
	tw := repo.NewTreeWriter(&tree)
	tw.Write(&repo.Node{Path: "", Type: repo.TypeDir})
	tw.Flush()
	tid, _ := st.Put(tree.Bytes())
	res, err := s.db.Exec(`INSERT INTO jobs(agent_id,plan_id,type,params,status,created,started) VALUES('a1',7,'backup',?,'running',?,?)`,
		jsonStr(proto.BackupParams{PlanID: 7, Kind: "files"}), now(), now())
	if err != nil {
		t.Fatal(err)
	}
	job, _ = res.LastInsertId()
	if code := postSnapshot(s, "a1", repo.Snapshot{ID: id, Volumes: []repo.Volume{{Key: "C:", Tree: []repo.ID{tid}}}}); code != http.StatusNoContent {
		t.Fatalf("Backup nicht angenommen: %d", code)
	}
	return job
}

func jobLog(s *Server, job int64) (l string) {
	s.db.QueryRow(`SELECT log FROM jobs WHERE id=?`, job).Scan(&l)
	return
}

// An accepted backup is described completely in the storage and in the
// data directory, without leftovers of the writing.
func TestDescriptionWritten(t *testing.T) {
	s := testServer(t)
	job := runBackup(t, s, "s1")
	var data string
	s.db.QueryRow(`SELECT data FROM snapshots WHERE id='s1'`).Scan(&data)
	st, _ := s.storeByID(s.defaultStorage())
	for _, dir := range []string{st.Dir(), s.opt.DataDir} {
		b, err := os.ReadFile(filepath.Join(dir, "snapshots", "s1.json"))
		if err != nil || data == "" || string(b) != data {
			t.Errorf("Beschreibung in %s: %q %v", dir, b, err)
		}
		if list, _ := os.ReadDir(filepath.Join(dir, "snapshots")); len(list) != 1 {
			t.Errorf("Reste in %s: %v", dir, list)
		}
	}
	if l := jobLog(s, job); l != "" {
		t.Errorf("Protokoll: %s", l)
	}
}

// A description that can not be written leaves the backup valid, but is
// reported in the server log and in the log of the job.
func TestDescriptionFailureReported(t *testing.T) {
	s := testServer(t)
	var out bytes.Buffer
	s.log = log.New(&out, "", 0)
	st, _ := s.storeByID(s.defaultStorage())
	blockDescriptions(t, st.Dir())
	blockDescriptions(t, s.opt.DataDir)
	check := func(id string, job int64) {
		t.Helper()
		if !alive(s, id) {
			t.Errorf("Backup %s nicht mehr gültig", id)
		}
		s.bgRunning.Wait()
		for name, l := range map[string]string{"Auftrag": jobLog(s, job), "Server": out.String()} {
			for _, text := range []string{"Beschreibung von Backup " + id + " nicht in den Speicherort", "Beschreibung von Backup " + id + " nicht in den Datenordner"} {
				if !strings.Contains(l, text) {
					t.Errorf("%s: %q fehlt in %q", name, text, l)
				}
			}
		}
	}
	check("s1", runBackup(t, s, "s1"))

	// the same for a backup imported from an export file
	a := testServer(t)
	a.db.Exec(`INSERT INTO agents(id,hostname,os,enrolled) VALUES('a1','PC-01','linux',1)`)
	addSnapshot(t, a, "s2", 0, a.defaultStorage(), []byte("kurz"))
	dir := t.TempDir()
	want(t, signedIn(t, a, "anna", "admin", 9)("POST", "snapshots/s2/export", jsonStr(map[string]string{"passphrase": filePass, "folder": dir})), 200, "")
	a.bgRunning.Wait()
	files, _ := filepath.Glob(filepath.Join(dir, "*"))
	if len(files) != 1 {
		t.Fatalf("Export: %v", files)
	}
	file, _ := os.ReadFile(files[0])
	signedIn(t, s, "anna", "admin", 9)
	want(t, upload(s, "anna", "", filePass, file), 200, "")
	j := s.queryJobs(`WHERE j.type='import_file'`, nil, 1)
	if len(j) != 1 || j[0].Status != "success" {
		t.Fatalf("Import: %+v", j)
	}
	check("s2", j[0].ID)
}

// A backup is switched to its new storage only with its description there.
func TestMoveNeedsDescription(t *testing.T) {
	s := testServer(t)
	dir := filepath.Join(t.TempDir(), "ziel")
	if err := probeWritable(dir); err != nil {
		t.Fatal(err)
	}
	res, _ := s.db.Exec(`INSERT INTO storages(name,kind,path,is_default,created) VALUES('Ziel','local',?,0,?)`, dir, now())
	target, _ := res.LastInsertId()
	addSnapshot(t, s, "s1", 7, s.defaultStorage(), []byte("inhalt"))
	move := func() (status, msg string) {
		t.Helper()
		job, err := s.startMove(7, target, "test")
		if err != nil {
			t.Fatal(err)
		}
		s.bgRunning.Wait()
		s.db.QueryRow(`SELECT status,message FROM jobs WHERE id=?`, job).Scan(&status, &msg)
		return
	}
	blockDescriptions(t, dir)
	if status, msg := move(); status != "failed" || !strings.Contains(msg, "s1 nicht umgestellt") {
		t.Errorf("Verschieben ohne Beschreibung: %s %q", status, msg)
	}
	if s.snapStorage("s1") != s.defaultStorage() {
		t.Error("Backup trotz fehlender Beschreibung umgestellt")
	}
	os.Remove(filepath.Join(dir, "snapshots"))
	if status, msg := move(); status != "success" || s.snapStorage("s1") != target {
		t.Errorf("zweiter Versuch: %s %q", status, msg)
	}
}

// A rebuilt server names the descriptions it can not use and takes over
// the others.
func TestImportReportsBrokenDescription(t *testing.T) {
	s := testServer(t)
	var out bytes.Buffer
	s.log = log.New(&out, "", 0)
	runBackup(t, s, "s1")
	s.bgRunning.Wait()
	st, _ := s.storeByID(s.defaultStorage())
	b, _ := os.ReadFile(filepath.Join(st.Dir(), "snapshots", "s1.json"))
	os.WriteFile(filepath.Join(st.Dir(), "snapshots", "halb.json"), b[:len(b)/2], 0o600)
	s.db.Exec(`DELETE FROM snapshots`)
	s.setSetting("restore_import_after", "1")
	s.importNewerSnapshots()
	if !alive(s, "s1") {
		t.Error("vollständiges Backup nicht übernommen")
	}
	if !strings.Contains(out.String(), "halb.json beschädigt") {
		t.Errorf("halbe Beschreibung nicht gemeldet: %s", out.String())
	}
}

// A failing query is answered with an error instead of a panic.
func TestQueryErrors(t *testing.T) {
	s := testServer(t)
	update := httptest.NewRequest("POST", "/", nil)
	update.SetPathValue("id", "all")
	get := httptest.NewRequest("GET", "/", nil)
	s.db.Close()
	for name, c := range map[string]struct {
		h func(http.ResponseWriter, *http.Request, *user)
		r *http.Request
	}{
		"dashboard":    {s.handleDashboard, get},
		"agent update": {s.handleAgentUpdate, update},
		"users":        {s.handleUsers, get},
		"audit":        {s.handleAudit, get},
		"credentials":  {s.handleCredentials, get},
		"rollouts":     {s.handleRollouts, get},
	} {
		t.Run(name, func(t *testing.T) {
			w := httptest.NewRecorder()
			c.h(w, c.r, &user{Name: "admin", Role: "super"})
			want(t, w, 500, "konnten nicht geladen werden")
		})
	}
}
