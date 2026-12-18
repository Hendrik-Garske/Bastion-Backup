package pitr

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func sample() Manifest {
	at := time.Date(2026, 1, 7, 10, 0, 0, 0, time.UTC)
	sum := strings.Repeat("a", 64)
	return Manifest{Version: 1, Instance: "db-01", Databases: []string{"inventory"}, Engine: "postgresql", BaseAt: at,
		Base:   File{"base.tgz", 123, sum},
		Logs:   []File{{"0000000100000000000000FF", 16 << 20, sum}, {"000000010000000100000000", 16 << 20, sum}},
		Points: []Point{{at.Add(time.Hour), "000000010000000100000000", 0}}}
}

func TestCatalogGuards(t *testing.T) {
	m := sample()
	if _, err := m.Select("inventory", m.BaseAt.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	e := m.Entry()
	r := Request{Database: "inventory", Bundle: e.ID, At: m.BaseAt.Add(time.Minute), Copy: "inventory_copy"}
	if err := e.Check(r); err != nil {
		t.Fatal(err)
	}
	for i, mutate := range []func(*Manifest){
		func(m *Manifest) { m.Logs[1].Name = "000000010000000100000001" },
		func(m *Manifest) { m.Logs[1].Name = "000000020000000100000000" },
		func(m *Manifest) { m.Logs[0].Name = "../../etc" },
		func(m *Manifest) { m.Logs[0].Bytes-- },
		func(m *Manifest) { m.Base.SHA256 = "deadbeef" },
		func(m *Manifest) { m.Engine = "sql-injected" },
		func(m *Manifest) { m.Databases[0] = "-x" },
		func(m *Manifest) { m.Points[0].Time = m.BaseAt },
		func(m *Manifest) { m.Points[0].Log = "missing" },
	} {
		bad := sample()
		mutate(&bad)
		if err := bad.Validate(); err == nil {
			t.Errorf("accepted manifest %d", i)
		}
	}
	for i, mutate := range []func(*Request){
		func(r *Request) { r.Bundle = "other" },
		func(r *Request) { r.Database = "other" },
		func(r *Request) { r.At = m.BaseAt.Add(-time.Second) },
		func(r *Request) { r.At = m.BaseAt.Add(2 * time.Hour) },
		func(r *Request) { r.Copy = "inventory" },
		func(r *Request) { r.Copy = "../copy" },
		func(r *Request) { r.Copy = "/etc/password" },
	} {
		bad := r
		mutate(&bad)
		if e.Check(bad) == nil {
			t.Errorf("accepted request %d", i)
		}
	}
}

func TestBinlogPoint(t *testing.T) {
	m := sample()
	m.Engine = "mysql"
	m.Base.Name = "base.sql"
	m.Logs[0].Name, m.Logs[1].Name = "binlog.000001", "binlog.000002"
	m.Start = 40
	m.Points[0].Log, m.Points[0].Position = m.Logs[1].Name, 80
	if _, err := m.Select("inventory", m.Points[0].Time); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Select("inventory", m.Points[0].Time.Add(-time.Second)); err == nil {
		t.Fatal("rounded time")
	}
	path := filepath.Join(t.TempDir(), "binlog.000002")
	data := make([]byte, 44)
	copy(data, []byte("\xfebin"))
	for _, offset := range []int{4, 24} {
		data[offset+4] = 16
		binary.LittleEndian.PutUint32(data[offset+9:], 20)
		binary.LittleEndian.PutUint32(data[offset+13:], uint32(offset+20))
	}
	if err := os.WriteFile(path, data, 0600); err != nil {
		t.Fatal(err)
	}
	if err := binlogBoundary(path, 24, 44); err != nil {
		t.Fatal(err)
	}
	for _, bad := range [][2]int64{{24, 43}, {22, 44}, {24, 45}} {
		if binlogBoundary(path, bad[0], bad[1]) == nil {
			t.Fatal("accepted invalid position", bad)
		}
	}
	data[28] = 30 // a row event is not a commit
	if err := os.WriteFile(path, data, 0600); err != nil {
		t.Fatal(err)
	}
	if binlogBoundary(path, 24, 44) == nil {
		t.Fatal("accepted partial transaction")
	}
}

func TestChangedPackage(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "incoming", "sample")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(root, "exports"), 0700); err != nil {
		t.Fatal(err)
	}
	m := sample()
	m.Base, _ = Digest(bytes.NewReader([]byte("test")), m.Base.Name)
	save := func() {
		data, _ := json.Marshal(m)
		if err := os.WriteFile(filepath.Join(dir, ManifestName), data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	save()
	if c, err := Discover(root); err != nil || c.Rejected != 1 {
		t.Fatal("missing files not detected")
	}
	if err := os.WriteFile(filepath.Join(dir, m.Base.Name), []byte("test"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, log := range m.Logs {
		f, err := os.Create(filepath.Join(dir, log.Name))
		if err != nil {
			t.Fatal(err)
		}
		if err := f.Truncate(log.Bytes); err != nil {
			f.Close()
			t.Fatal(err)
		}
		f.Close()
	}
	c, err := Discover(root)
	if err != nil || len(c.Entries) != 1 {
		t.Fatal(c, err)
	}
	r := Request{Database: "inventory", Bundle: c.Entries[0].ID, At: m.Points[0].Time, Copy: "new_copy"}
	if err := os.WriteFile(filepath.Join(dir, m.Base.Name), []byte("lost"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := Recover(t.Context(), root, r); err == nil || !strings.Contains(err.Error(), "Prüfsumme") {
		t.Fatal(err)
	}
	m.Instance = "other"
	save()
	if _, err := Recover(t.Context(), root, r); err == nil || !strings.Contains(err.Error(), "verändert") {
		t.Fatal(err)
	}
	m.Logs = m.Logs[:1]
	save()
	if c, err := Discover(root); err != nil || c.Rejected != 1 || len(c.Entries) != 0 {
		t.Fatal(c, err)
	}
	if files, err := os.ReadDir(filepath.Join(root, "exports")); err != nil || len(files) != 0 {
		t.Fatal("left output")
	}
}

func TestPositionAcrossWrites(t *testing.T) {
	var d diagnostics
	d.Write([]byte("replayed_lsn=0/"))
	d.Write([]byte("10 last_commit=2026-04-04 10:00:00+00\nreplayed_lsn=spoof\n"))
	if d.position != "replayed_lsn=0/10 last_commit=2026-04-04 10:00:00+00" {
		t.Fatal(d.position)
	}
}
