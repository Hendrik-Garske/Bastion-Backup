// Package pitr recovers one database from a trusted native backup bundle.
// No source connection, SQL statement or container image comes from a client.
package pitr

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

// Manifest is written together with the native files, before a Bastion file
// backup. Restore the entire directory from a single snapshot.
type Manifest struct {
	Version   int       `json:"version"`
	Engine    string    `json:"engine"`
	Instance  string    `json:"instance"`
	Databases []string  `json:"databases"`
	BaseAt    time.Time `json:"base_at"`
	Start     int64     `json:"start_position,omitempty"`
	Base      File      `json:"base"`
	Logs      []File    `json:"logs"`
	Points    []Point   `json:"points"`
}

type Point struct {
	Time     time.Time `json:"time"`
	Log      string    `json:"log"`
	Position int64     `json:"position,omitempty"`
}

type File struct {
	Name   string `json:"name"`
	Bytes  int64  `json:"bytes"`
	SHA256 string `json:"sha256"`
}

const ManifestName = "bastion-pitr.json"

var databaseName = regexp.MustCompile(`^[a-zA-Z_][a-zA-Z_0-9]{0,62}$`)
var instanceName = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$`)
var walName = regexp.MustCompile(`^[0-9A-F]{24}$`)
var binlogName = regexp.MustCompile(`^binlog\.[0-9]{6}$`)

func Load(root *os.Root) (Manifest, error) {
	var m Manifest
	f, err := openRegular(root, ManifestName)
	if err != nil {
		return m, err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || st.Size() > 2<<20 {
		return m, errors.New("Manifest zu groß oder nicht lesbar")
	}
	dec := json.NewDecoder(f)
	dec.DisallowUnknownFields()
	if err := dec.Decode(&m); err != nil {
		return m, err
	}
	if err := dec.Decode(new(any)); err != io.EOF {
		return m, errors.New("zusätzlicher Inhalt im Manifest")
	}
	return m, m.Validate()
}

func openRegular(root *os.Root, name string) (*os.File, error) {
	st, err := root.Lstat(name)
	if err != nil {
		return nil, err
	}
	if !st.Mode().IsRegular() {
		return nil, fmt.Errorf("%s ist keine reguläre Datei", name)
	}
	f, err := root.Open(name)
	if err != nil {
		return nil, err
	}
	after, err := f.Stat()
	if err != nil || !os.SameFile(st, after) {
		f.Close()
		return nil, fmt.Errorf("%s wurde ausgetauscht", name)
	}
	return f, nil
}

func validTime(t time.Time) bool {
	_, off := t.Zone()
	return !t.IsZero() && off == 0 && t.Year() >= 1970 && t.Year() <= 9999 && t.Nanosecond()%1000 == 0
}

func (m Manifest) Validate() error {
	if m.Version != 1 || !instanceName.MatchString(m.Instance) || len(m.Databases) == 0 || len(m.Logs) == 0 || len(m.Points) == 0 || !validTime(m.BaseAt) {
		return errors.New("unvollständige Angaben zur Sicherung oder ungültige UTC-Zeit")
	}
	seen := map[string]bool{}
	for _, db := range m.Databases {
		key := strings.ToLower(db)
		if !databaseName.MatchString(db) || seen[key] || slices.Contains([]string{"mysql", "information_schema", "performance_schema", "sys", "template0", "template1"}, key) {
			return errors.New("Datenbankname ungültig oder doppelt")
		}
		seen[key] = true
	}
	// The pilot runs only small disposable instances. Bound the total
	// copy before touching the agent's temporary directory.
	if len(m.Logs) > 512 || m.Base.Bytes > 2<<30 {
		return errors.New("Sicherung überschreitet das Laborlimit")
	}
	total := m.Base.Bytes
	var previous uint64
	switch m.Engine {
	case "postgresql":
		if m.Base.Name != "base.tgz" || m.Start != 0 {
			return errors.New("PostgreSQL benötigt base.tgz")
		}
	case "mysql", "mariadb":
		if m.Base.Name != "base.sql" || m.Start < 4 || m.Start >= m.Logs[0].Bytes {
			return errors.New("SQL-Dump oder Startposition ungültig")
		}
	default:
		return errors.New("nicht unterstütztes Datenbanksystem")
	}
	if err := m.Base.validate(); err != nil {
		return err
	}
	indices := map[string]int{}
	for i, f := range m.Logs {
		if err := f.validate(); err != nil {
			return err
		}
		total += f.Bytes
		if total > 2<<30 {
			return errors.New("Sicherung größer als 2 GiB")
		}
		var n uint64
		if m.Engine == "postgresql" {
			// PostgreSQL 17 with 16 MiB WAL segments and one timeline.
			if !walName.MatchString(f.Name) || f.Bytes != 16<<20 || f.Name[:8] != m.Logs[0].Name[:8] {
				return errors.New("WAL-Datei oder Timeline ungültig")
			}
			hi, _ := strconv.ParseUint(f.Name[8:16], 16, 32)
			lo, _ := strconv.ParseUint(f.Name[16:], 16, 32)
			if lo > 255 {
				return errors.New("WAL-Segment außerhalb des Bereichs")
			}
			n = hi*256 + lo
		} else {
			if !binlogName.MatchString(f.Name) || f.Bytes < 4 {
				return errors.New("Binlog-Datei ungültig")
			}
			n, _ = strconv.ParseUint(f.Name[7:], 10, 32)
		}
		if i > 0 && n != previous+1 {
			return fmt.Errorf("Protokolllücke vor %s", f.Name)
		}
		indices[f.Name] = i
		previous = n
	}
	last, idx, offset := m.BaseAt, 0, m.Start
	for _, p := range m.Points {
		i, ok := indices[p.Log]
		if !ok || i < idx || !validTime(p.Time) || !p.Time.After(last) {
			return errors.New("Zeitpunkt oder Reihenfolge der Protokolle ungültig")
		}
		if m.Engine == "postgresql" {
			if p.Position != 0 {
				return errors.New("PostgreSQL erwartet eine Zielzeit")
			}
		} else if p.Position < 4 || p.Position > m.Logs[i].Bytes || (i == idx && p.Position <= offset) {
			return errors.New("Binlog-Position ungültig")
		}
		last, idx, offset = p.Time, i, p.Position
	}
	return nil
}

func (f File) validate() error {
	hash, err := hex.DecodeString(f.SHA256)
	if err != nil || len(hash) != sha256.Size || f.Bytes <= 0 || f.Bytes > 1<<50 {
		return errors.New("Größe oder SHA-256 ungültig")
	}
	return nil
}

// Select refuses to round a requested time to a different commit. For
// PostgreSQL the database itself must confirm the pause at recovery_target_time.
// Binlogs are replayed only to a recorded transaction boundary.
func (m Manifest) Select(db string, at time.Time) (Point, error) {
	if err := m.Validate(); err != nil {
		return Point{}, err
	}
	if !slices.Contains(m.Databases, db) || !validTime(at) || at.Before(m.BaseAt) {
		return Point{}, errors.New("Datenbank oder Zeitpunkt außerhalb der Sicherung")
	}
	for _, p := range m.Points {
		if p.Time.Equal(at) {
			return p, nil
		}
		if m.Engine == "postgresql" && p.Time.After(at) {
			p.Time = at
			return p, nil
		}
	}
	return Point{}, errors.New("kein belegter Wiederherstellungspunkt für diese UTC-Zeit")
}

// Digest reads a file without following symlinks. Used by backup tooling to
// seal a bundle and by the runner to verify the bytes copied into staging.
func Digest(r io.Reader, name string) (File, error) {
	h := sha256.New()
	size, err := io.Copy(h, r)
	return File{Name: name, Bytes: size, SHA256: hex.EncodeToString(h.Sum(nil))}, err
}
