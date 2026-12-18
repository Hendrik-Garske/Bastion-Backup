package pitr

import (
	"context"
	"crypto/sha256"
	_ "embed"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

//go:embed postgres.sh
var postgresScript string

//go:embed binlog.sh
var binlogScript string

type Plan struct {
	Manifest Manifest `json:"manifest"`
	Database string   `json:"database"`
	Point    Point    `json:"point"`
	ID       string   `json:"id"`
}

func Inspect(dir, db string, at time.Time) (Plan, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return Plan{}, err
	}
	defer root.Close()
	m, err := Load(root)
	if err != nil {
		return Plan{}, err
	}
	point, err := m.Select(db, at)
	if err != nil {
		return Plan{}, err
	}
	p := Plan{Manifest: m, Database: db, Point: point}
	data, err := json.Marshal(p)
	if err != nil {
		return Plan{}, err
	}
	sum := sha256.Sum256(data)
	p.ID = hex.EncodeToString(sum[:])
	return p, nil
}

type Result struct {
	File
	Position string `json:"position"`
}

type cancelReader struct {
	ctx context.Context
	r   io.Reader
}

func (c cancelReader) Read(p []byte) (int, error) {
	if err := c.ctx.Err(); err != nil {
		return 0, err
	}
	return c.r.Read(p)
}

// Stage only required files. Their hashes are verified as they are copied
// so later changes to the archive cannot affect the isolated restore.
func (p Plan) stage(ctx context.Context, src *os.Root, dir string) ([]string, error) {
	var logs []string
	for _, f := range append([]File{p.Manifest.Base}, p.Manifest.Logs...) {
		if err := stageFile(ctx, src, dir, f); err != nil {
			return nil, err
		}
		if f.Name == p.Manifest.Base.Name {
			continue
		}
		logs = append(logs, "/bundle/"+f.Name)
		if p.Manifest.Engine != "postgresql" {
			var start, stop int64
			if len(logs) == 1 {
				start = p.Manifest.Start
			}
			if f.Name == p.Point.Log {
				stop = p.Point.Position
			}
			if err := binlogBoundary(filepath.Join(dir, f.Name), start, stop); err != nil {
				return nil, err
			}
		}
		if f.Name == p.Point.Log {
			return logs, nil
		}
	}
	return nil, errors.New("Zielprotokoll fehlt")
}

func stageFile(ctx context.Context, src *os.Root, dir string, f File) error {
	in, err := openRegular(src, f.Name)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(filepath.Join(dir, f.Name), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	got, err := Digest(io.TeeReader(cancelReader{ctx, io.LimitReader(in, f.Bytes+1)}, out), f.Name)
	if e := out.Close(); err == nil {
		err = e
	}
	if err != nil {
		return err
	}
	if got.Bytes != f.Bytes || !strings.EqualFold(got.SHA256, f.SHA256) {
		return fmt.Errorf("Prüfsumme oder Größe von %s weicht ab", f.Name)
	}
	// The enclosing temporary directory is private on the host. Docker
	// mounts the staging subdirectory read-only as a different, non-root UID.
	return os.Chmod(out.Name(), 0444)
}

// Binlog v4 has a 19-byte event header. Never round a stop position
// inside an event forward and never replay a partial transaction.
func binlogBoundary(path string, start, stop int64) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return err
	}
	var h [19]byte
	if _, err = f.ReadAt(h[:4], 0); err != nil || string(h[:4]) != "\xfebin" {
		return errors.New("kein unverschlüsseltes Binlog")
	}
	found := start == 0 || start == 4
	for off := int64(4); off < st.Size(); {
		if _, err = f.ReadAt(h[:], off); err != nil {
			return err
		}
		size := int64(binary.LittleEndian.Uint32(h[9:13]))
		if size < 19 || size > st.Size()-off {
			return errors.New("unvollständiges Binlog-Ereignis")
		}
		off += size
		if off == start {
			found = true
		}
		if stop != 0 && off >= stop {
			if !found || off != stop || h[4] != 16 || int64(binary.LittleEndian.Uint32(h[13:17])) != off {
				return errors.New("Binlog-Ziel ist keine XID-Transaktionsgrenze")
			}
			return nil
		}
	}
	if !found || stop != 0 {
		return errors.New("Binlog-Position fehlt")
	}
	return nil
}

func runtimeFor(engine string) (string, string, string) {
	switch engine {
	case "postgresql":
		return "postgres:17-bookworm", "postgres", postgresScript
	case "mysql":
		return "bastion-pitr-mysql:local", "mysql", binlogScript
	case "mariadb":
		return "mariadb:11", "mysql", binlogScript
	}
	return "", "", ""
}

var containerID = regexp.MustCompile(`^[0-9a-f]{64}$`)

// The command accepts no arbitrary image, host credentials, volume name,
// entry point, env var or host output path from the archive.
func (p Plan) command(ctx context.Context, dir string, logs []string) (string, error) {
	image, user, script := runtimeFor(p.Manifest.Engine)
	if image == "" || strings.ContainsAny(dir, ",\r\n\"") {
		return "", errors.New("ungültiger Containerpfad oder unbekannte Datenbank")
	}
	args := []string{"create", "--pull=never", "--network=none", "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges", "--pids-limit=160", "--memory=3g",
		"--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=2g,mode=1777", "--user", user,
		"--mount", "type=bind,source=" + dir + ",target=/bundle,readonly", "--entrypoint", "bash", image, "-c", script, "recovery"}
	if p.Manifest.Engine == "postgresql" {
		args = append(args, p.Database, p.Point.Time.UTC().Format("2006-01-02 15:04:05.000000+00"))
	} else {
		args = append(args, p.Manifest.Engine, p.Database, fmt.Sprint(p.Manifest.Start), fmt.Sprint(p.Point.Position))
		args = append(args, logs...)
	}
	id, err := exec.CommandContext(ctx, "docker", args...).Output()
	if err != nil {
		return "", fmt.Errorf("isolierte Instanz mit %s nicht angelegt: %w", image, err)
	}
	value := strings.TrimSpace(string(id))
	if !containerID.MatchString(value) {
		return "", errors.New("Docker meldet keine gültige Container-ID")
	}
	return value, nil
}

func removeContainer(id string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	return exec.CommandContext(ctx, "docker", "rm", "-fv", id).Run()
}

var reportedPosition = regexp.MustCompile(`^(replayed_lsn=[A-F0-9]+/[A-F0-9]+ last_commit=[0-9:. +\-]+|replayed_position=/bundle/binlog\.[0-9]{6}:[0-9]+)$`)

type diagnostics struct{ position, pending string }

func (d *diagnostics) Write(b []byte) (int, error) {
	// Bound stderr and ignore all messages except the recovery position.
	// A marker may be split across multiple pipe reads.
	lines := strings.Split(d.pending+string(b), "\n")
	d.pending = lines[len(lines)-1]
	if len(d.pending) > 256 {
		d.pending = ""
	}
	for _, line := range lines[:len(lines)-1] {
		if len(line) <= 256 && reportedPosition.MatchString(line) {
			d.position = line
		}
	}
	return len(b), nil
}

// Export never starts a database on the original instance. It publishes
// a logical dump with a new name only after the replay and export succeed.
func Export(ctx context.Context, dir string, plan Plan, out string) (result Result, err error) {
	current, err := Inspect(dir, plan.Database, plan.Point.Time)
	if err != nil {
		return result, err
	}
	if plan.ID != current.ID {
		return result, errors.New("Sicherung oder Auswahl geändert, erneut prüfen")
	}
	if _, err = os.Lstat(out); err == nil {
		return result, os.ErrExist
	} else if !os.IsNotExist(err) {
		return result, err
	}
	src, err := os.OpenRoot(dir)
	if err != nil {
		return result, err
	}
	defer src.Close()
	scratch, err := os.MkdirTemp("", "bastion-pitr-")
	if err != nil {
		return result, err
	}
	defer func() {
		if e := os.RemoveAll(scratch); e != nil {
			err = errors.Join(err, e)
		}
	}()
	stage := filepath.Join(scratch, "bundle")
	if err = os.Mkdir(stage, 0755); err != nil {
		return result, err
	}
	if err = os.Chmod(stage, 0755); err != nil {
		return result, err
	}
	logs, err := current.stage(ctx, src, stage)
	if err != nil {
		return result, err
	}
	tmp, err := os.CreateTemp(filepath.Dir(out), ".bastion-export-")
	if err != nil {
		return result, err
	}
	defer func() { tmp.Close(); os.Remove(tmp.Name()) }()
	id, err := current.command(ctx, stage, logs)
	if err != nil {
		return result, err
	}
	defer func() {
		if e := removeContainer(id); e != nil {
			err = errors.Join(err, fmt.Errorf("Testcontainer %s prüfen: %w", id, e))
		}
	}()
	var diag diagnostics
	cmd := exec.CommandContext(ctx, "docker", "start", "--attach", id)
	h := sha256.New()
	cmd.Stdout = io.MultiWriter(tmp, h)
	cmd.Stderr = &diag
	if e := cmd.Run(); e != nil {
		if ctx.Err() != nil {
			return result, ctx.Err()
		}
		return result, fmt.Errorf("Wiederherstellung in %s fehlgeschlagen: %w", current.Manifest.Engine, e)
	}
	state, err := exec.CommandContext(ctx, "docker", "inspect", "--format", "{{.State.Status}} {{.State.ExitCode}}", id).Output()
	if err != nil || strings.TrimSpace(string(state)) != "exited 0" {
		return result, errors.New("Containerabschluss unbestätigt")
	}
	st, err := tmp.Stat()
	if err != nil {
		return result, err
	}
	if current.Manifest.Engine != "postgresql" && diag.position != fmt.Sprintf("replayed_position=/bundle/%s:%d", current.Point.Log, current.Point.Position) {
		return result, errors.New("falsche Binlog-Position")
	}
	if st.Size() == 0 || diag.position == "" {
		return result, errors.New("Export leer oder Protokollposition fehlt")
	}
	if err = tmp.Sync(); err != nil {
		return result, err
	}
	if err = tmp.Close(); err != nil {
		return result, err
	}
	if err = ctx.Err(); err != nil {
		return result, err
	}
	// A hard link in the same directory publishes without replacing a file
	// another process may have created in the meantime.
	if err = os.Link(tmp.Name(), out); err != nil {
		return result, err
	}
	return Result{File: File{Name: filepath.Base(out), Bytes: st.Size(), SHA256: hex.EncodeToString(h.Sum(nil))}, Position: diag.position}, nil
}
