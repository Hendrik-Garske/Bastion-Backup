package pitr

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"time"
)

// Capture is written by the database's native backup process. Timestamps
// and binlog positions must come from the same quiescent transaction cut.
type Capture struct {
	Engine    string    `json:"engine"`
	Instance  string    `json:"instance"`
	Databases []string  `json:"databases"`
	BaseAt    time.Time `json:"base_at"`
	Start     int64     `json:"start_position,omitempty"`
	Logs      []string  `json:"logs"`
	Points    []Point   `json:"points"`
}

// Seal computes checksums before a file backup. It never replaces a manifest
// and does not infer a point from file modification times.
func Seal(ctx context.Context, dir string) (Manifest, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return Manifest{}, err
	}
	defer root.Close()
	f, err := openRegular(root, "capture.json")
	if err != nil {
		return Manifest{}, err
	}
	defer f.Close()
	if st, err := f.Stat(); err != nil || st.Size() > 2<<20 {
		return Manifest{}, errors.New("capture.json zu groß oder nicht lesbar")
	}
	var c Capture
	dec := json.NewDecoder(f)
	dec.DisallowUnknownFields()
	if err := dec.Decode(&c); err != nil {
		return Manifest{}, err
	}
	if err := dec.Decode(new(any)); err != io.EOF {
		return Manifest{}, errors.New("zusätzlicher Inhalt in capture.json")
	}
	if _, err := root.Lstat(ManifestName); err == nil {
		return Manifest{}, os.ErrExist
	} else if !os.IsNotExist(err) {
		return Manifest{}, err
	}
	m := Manifest{Version: 1, Engine: c.Engine, Instance: c.Instance, Databases: c.Databases, BaseAt: c.BaseAt, Start: c.Start, Points: c.Points}
	var base string
	switch c.Engine {
	case "postgresql":
		base = "base.tgz"
	case "mysql", "mariadb":
		base = "base.sql"
	default:
		return Manifest{}, errors.New("unbekanntes Datenbanksystem")
	}
	digest := func(name string) (File, error) {
		src, err := openRegular(root, name)
		if err != nil {
			return File{}, err
		}
		defer src.Close()
		return Digest(cancelReader{ctx, src}, name)
	}
	if m.Base, err = digest(base); err != nil {
		return Manifest{}, err
	}
	for _, name := range c.Logs {
		if !walName.MatchString(name) && !binlogName.MatchString(name) {
			return Manifest{}, errors.New("Protokollname ungültig")
		}
		file, err := digest(name)
		if err != nil {
			return Manifest{}, err
		}
		m.Logs = append(m.Logs, file)
	}
	if err := m.Validate(); err != nil {
		return Manifest{}, err
	}
	if !m.Entry().Valid() {
		return Manifest{}, errors.New("maximal 32 Datenbanken und 512 Wiederherstellungspunkte pro Paket")
	}
	data, err := json.MarshalIndent(m, "", "  ")
	if err != nil || len(data) > 2<<20 {
		return Manifest{}, errors.New("Manifest zu groß oder ungültig")
	}
	var nonce [12]byte
	rand.Read(nonce[:])
	tmp := fmt.Sprintf(".bastion-%x.tmp", nonce)
	out, err := root.OpenFile(tmp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return Manifest{}, err
	}
	defer root.Remove(tmp)
	if _, err = out.Write(data); err == nil {
		err = out.Sync()
	}
	if e := out.Close(); err == nil {
		err = e
	}
	if err != nil {
		return Manifest{}, err
	}
	if err := ctx.Err(); err != nil {
		return Manifest{}, err
	}
	return m, root.Link(tmp, ManifestName)
}
