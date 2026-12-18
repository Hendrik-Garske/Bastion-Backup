package pitr

import (
	"archive/tar"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Run the fixture and the verification on disconnected disposable systems.
// Only a tar archive of native backup files passes to the host.
func lab(ctx context.Context, engine, script string, input io.Reader) ([]byte, error) {
	image, user, _ := runtimeFor(engine)
	cmd := exec.CommandContext(ctx, "docker", "run", "--rm", "--pull=never", "--network=none", "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges", "--pids-limit=160", "--memory=3g", "--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=2g,mode=1777", "--user", user, "-i", "--entrypoint", "bash", image, "-c", script, "lab", engine)
	cmd.Stdin = input
	cmd.Stderr = os.Stderr
	return cmd.Output()
}

func fixture(t *testing.T, ctx context.Context, engine string) (string, Manifest) {
	t.Helper()
	dir := t.TempDir()
	script := "binlog"
	if engine == "postgresql" {
		script = "postgres"
	}
	source, err := os.ReadFile("testdata/" + script + ".sh")
	if err != nil {
		t.Fatal(err)
	}
	data, err := lab(ctx, engine, "set -eu\n(\n"+string(source)+"\n) >&2\ncd /tmp/bundle; tar -cf - *", nil)
	if err != nil {
		t.Fatal(err)
	}
	rd := tar.NewReader(bytes.NewReader(data))
	m := Manifest{Version: 1, Engine: engine, Instance: "lab", Databases: []string{"inventory"}}
	var point string
	for {
		h, err := rd.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		if h.Typeflag != tar.TypeReg || !filepath.IsLocal(h.Name) || filepath.Base(h.Name) != h.Name {
			t.Fatal("unexpected archive entry")
		}
		file, err := io.ReadAll(rd)
		if err != nil {
			t.Fatal(err)
		}
		if h.Name == "point" {
			point = string(file)
			continue
		}
		if err := os.WriteFile(filepath.Join(dir, h.Name), file, 0600); err != nil {
			t.Fatal(err)
		}
		f, err := Digest(bytes.NewReader(file), h.Name)
		if err != nil {
			t.Fatal(err)
		}
		if strings.HasPrefix(f.Name, "base.") {
			m.Base = f
		} else {
			m.Logs = append(m.Logs, f)
		}
	}
	var at, base, first string
	p := Point{}
	if engine == "postgresql" {
		if _, err := fmt.Sscan(point, &at, &base); err != nil {
			t.Fatal(err)
		}
		p.Log = m.Logs[len(m.Logs)-1].Name
	} else {
		if _, err := fmt.Sscan(point, &at, &base, &first, &m.Start, &p.Log, &p.Position); err != nil {
			t.Fatal(err)
		}
		if first != m.Logs[0].Name {
			t.Fatal(first)
		}
	}
	p.Time, err = time.Parse(time.RFC3339Nano, at)
	if err != nil {
		t.Fatal(err)
	}
	m.BaseAt, err = time.Parse(time.RFC3339Nano, base)
	if err != nil {
		t.Fatal(err)
	}
	m.Points = []Point{p}
	capture := Capture{Engine: m.Engine, Instance: m.Instance, Databases: m.Databases, BaseAt: m.BaseAt, Points: m.Points, Start: m.Start}
	for _, log := range m.Logs {
		capture.Logs = append(capture.Logs, log.Name)
	}
	buf, err := json.MarshalIndent(capture, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(dir, "capture.json"), buf, 0600); err != nil {
		t.Fatal(err)
	}
	sealed, err := Seal(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	if sealed.Entry().ID != m.Entry().ID {
		t.Fatal("sealed manifest mismatch")
	}
	if _, err := Seal(ctx, dir); !os.IsExist(err) {
		t.Fatal("overwrote a manifest")
	}
	return dir, sealed
}

func TestNativeReplay(t *testing.T) {
	if os.Getenv("BASTION_PITR_LAB") != "1" {
		t.Skip("requires local Docker images")
	}
	for _, engine := range []string{"postgresql", "mysql", "mariadb"} {
		t.Run(engine, func(t *testing.T) {
			t.Parallel()
			ctx, cancel := context.WithTimeout(t.Context(), 2*time.Minute)
			defer cancel()
			dir, m := fixture(t, ctx, engine)
			plan, err := Inspect(dir, "inventory", m.Points[0].Time)
			if err != nil {
				t.Fatal(err)
			}
			out := filepath.Join(t.TempDir(), "copy")
			result, err := Export(ctx, dir, plan, out)
			if err != nil {
				t.Fatal(err)
			}
			t.Logf("%s %d bytes %s", result.Position, result.Bytes, result.SHA256)
			if _, err := Export(ctx, dir, plan, out); !os.IsExist(err) {
				t.Fatal("overwrite not blocked")
			}
			f, err := os.Open(out)
			if err != nil {
				t.Fatal(err)
			}
			defer f.Close()
			var script, want string
			if engine == "postgresql" {
				script = `set -euo pipefail
export PGHOST=/tmp PGUSER=postgres LC_ALL=C
cd /tmp
initdb -D verify --auth=trust --encoding=UTF8 >/dev/null
pg_ctl -D verify -l verify.log -o "-c listen_addresses='' -k /tmp" -w start >/dev/null
createdb copy
pg_restore --exit-on-error --no-owner --no-acl -d copy
psql -X -Atq -d copy -c 'SELECT id FROM events ORDER BY id'`
				want = "11\n22"
			} else {
				script, _, _ = strings.Cut(binlogScript, "sql </bundle/base.sql")
				script += `sql -e 'CREATE DATABASE copy'
sql copy
sql -BN -e 'SELECT id FROM copy.events ORDER BY id'`
				want = "11\n22\n23"
			}
			rows, err := lab(ctx, engine, script, f)
			if err != nil || strings.TrimSpace(string(rows)) != want {
				t.Fatalf("restored rows %q, err=%v", rows, err)
			}
			t.Logf("Restored rows %q", strings.TrimSpace(string(rows)))
		})
	}
}
