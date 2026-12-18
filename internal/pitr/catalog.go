package pitr

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

// Agent catalog metadata contains no paths, credentials, SQL or row data.
// The manifest digest pins the entire selection across the queue.
type Entry struct {
	ID        string    `json:"id"`
	Engine    string    `json:"engine"`
	Instance  string    `json:"instance"`
	Databases []string  `json:"databases"`
	BaseAt    time.Time `json:"base_at"`
	Points    []Point   `json:"points"`
	LogCount  int       `json:"log_count"`
}

type Catalog struct {
	Entries  []Entry `json:"entries"`
	Rejected int     `json:"rejected"`
}

type Request struct {
	AgentID  string    `json:"agent_id"`
	Bundle   string    `json:"bundle"`
	Database string    `json:"database"`
	At       time.Time `json:"at"`
	Copy     string    `json:"copy"`
}

func (m Manifest) Entry() Entry {
	data, _ := json.Marshal(m)
	hash := sha256.Sum256(data)
	return Entry{ID: hex.EncodeToString(hash[:]), Engine: m.Engine, Instance: m.Instance, Databases: m.Databases, BaseAt: m.BaseAt, Points: m.Points, LogCount: len(m.Logs)}
}

func (e Entry) Valid() bool {
	h, err := hex.DecodeString(e.ID)
	if err != nil || len(h) != 32 || !instanceName.MatchString(e.Instance) || !validTime(e.BaseAt) || len(e.Databases) == 0 || len(e.Databases) > 32 || len(e.Points) == 0 || len(e.Points) > 512 || e.LogCount < 1 {
		return false
	}
	if image, _, _ := runtimeFor(e.Engine); image == "" {
		return false
	}
	for _, name := range e.Databases {
		if !databaseName.MatchString(name) {
			return false
		}
	}
	last := e.BaseAt
	for _, p := range e.Points {
		if !p.Time.After(last) || !validTime(p.Time) {
			return false
		}
		if e.Engine == "postgresql" {
			if !walName.MatchString(p.Log) || p.Position != 0 {
				return false
			}
		} else if !binlogName.MatchString(p.Log) || p.Position < 4 {
			return false
		}
		last = p.Time
	}
	return true
}

func (e Entry) Check(r Request) error {
	if !e.Valid() || r.Bundle != e.ID || !slices.Contains(e.Databases, r.Database) {
		return errors.New("Sicherung nicht mehr verfügbar")
	}
	if !databaseName.MatchString(r.Copy) || !filepath.IsLocal(r.Copy) || strings.EqualFold(r.Copy, r.Database) {
		return errors.New("einen neuen Namen aus Buchstaben, Ziffern und Unterstrichen wählen")
	}
	if validTime(r.At) && !r.At.Before(e.BaseAt) {
		for _, p := range e.Points {
			if p.Time.Equal(r.At) || e.Engine == "postgresql" && p.Time.After(r.At) {
				return nil
			}
		}
	}
	return errors.New("Zeitpunkt ist durch die Protokolle nicht belegt")
}

func rootDirs(root string) (string, string, error) {
	if !filepath.IsAbs(root) {
		return "", "", errors.New("kein absoluter Datenbank-Arbeitsbereich konfiguriert")
	}
	in, out := filepath.Join(root, "incoming"), filepath.Join(root, "exports")
	for _, dir := range []string{root, in, out} {
		if st, err := os.Lstat(dir); err != nil || !st.IsDir() || st.Mode()&os.ModeSymlink != 0 {
			return "", "", errors.New("geschützten Arbeitsbereich mit incoming und exports einrichten")
		}
	}
	return in, out, nil
}

// The locally configured root is the only source of file paths. No path
// or free-form argument supplied by the server is passed to the container.
func scan(root string) (Catalog, map[string]string, error) {
	c := Catalog{Entries: []Entry{}}
	locations := map[string]string{}
	in, _, err := rootDirs(root)
	if err != nil {
		return c, nil, err
	}
	dirs, err := os.ReadDir(in)
	if err != nil {
		return c, nil, err
	}
	for _, d := range dirs {
		if !d.IsDir() || d.Type()&os.ModeSymlink != 0 {
			continue
		}
		if len(c.Entries) >= 16 {
			c.Rejected++
			continue
		}
		path := filepath.Join(in, d.Name())
		src, err := os.OpenRoot(path)
		if err != nil {
			c.Rejected++
			continue
		}
		m, err := Load(src)
		if err == nil {
			// Listing checks presence and length cheaply. Hashes are checked
			// while staging the selected files immediately before recovery.
			for _, file := range append([]File{m.Base}, m.Logs...) {
				st, e := src.Lstat(file.Name)
				if e != nil || !st.Mode().IsRegular() || st.Size() != file.Bytes {
					err = errors.New("unvollständige Sicherung")
					break
				}
			}
		}
		src.Close()
		if err != nil {
			c.Rejected++
			continue
		}
		e := m.Entry()
		if !e.Valid() || locations[e.ID] != "" {
			c.Rejected++
			continue
		}
		locations[e.ID] = path
		c.Entries = append(c.Entries, e)
	}
	return c, locations, nil
}

func Discover(root string) (Catalog, error) {
	c, _, err := scan(root)
	return c, err
}

func Recover(ctx context.Context, root string, r Request) (Result, error) {
	_, out, err := rootDirs(root)
	if err != nil {
		return Result{}, err
	}
	c, dirs, err := scan(root)
	if err != nil {
		return Result{}, err
	}
	for _, e := range c.Entries {
		if e.ID != r.Bundle {
			continue
		}
		if err := e.Check(r); err != nil {
			return Result{}, err
		}
		path := dirs[e.ID]
		plan, err := Inspect(path, r.Database, r.At)
		if err != nil {
			return Result{}, err
		}
		if plan.Manifest.Entry().ID != e.ID {
			return Result{}, errors.New("Sicherung geändert")
		}
		ext := ".sql"
		if e.Engine == "postgresql" {
			ext = ".dump"
		}
		dest := r.Copy + ext
		if !filepath.IsLocal(dest) {
			return Result{}, errors.New("ungültiger Exportname")
		}
		return Export(ctx, path, plan, filepath.Join(out, dest))
	}
	return Result{}, fmt.Errorf("Sicherung von %s fehlt oder wurde verändert", r.Database)
}
