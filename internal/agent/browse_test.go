package agent

import (
	"os"
	"path/filepath"
	"testing"
)

func TestListFolder(t *testing.T) {
	dir := t.TempDir()
	os.Mkdir(filepath.Join(dir, "z-ordner"), 0o755)
	os.WriteFile(filepath.Join(dir, "a.txt"), []byte("hallo"), 0o644)
	r := listFolder(dir)
	if r.Error != "" || r.Total != 2 || r.Parent != filepath.Dir(dir) {
		t.Fatalf("%+v", r)
	}
	if e := r.Entries[0]; !e.Dir || e.Path != filepath.Join(dir, "z-ordner") {
		t.Errorf("Ordner zuerst: %+v", e)
	}
	if e := r.Entries[1]; e.Dir || e.Size != 5 {
		t.Errorf("Datei: %+v", e)
	}
	if r := listFolder(""); len(r.Entries) == 0 {
		t.Errorf("Wurzel leer: %+v", r)
	}
	for _, p := range []string{filepath.Join(dir, "fehlt"), "relativ"} {
		if r := listFolder(p); r.Error == "" {
			t.Errorf("%s: kein Fehler", p)
		}
	}
}
