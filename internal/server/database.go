package server

import (
	"fmt"
	"net/http"
	"sort"
	"time"

	"bastion/internal/pitr"
	"bastion/internal/proto"
)

type databaseHost struct {
	AgentID  string `json:"agent_id"`
	Hostname string `json:"hostname"`
	Online   bool   `json:"online"`
	pitr.Catalog
}

func (s *Server) updateDatabaseCatalog(id string, c *pitr.Catalog) {
	if c == nil || len(c.Entries) > 16 || c.Rejected < 0 {
		s.dbCatalogs.Delete(id)
		return
	}
	for _, entry := range c.Entries {
		if !entry.Valid() {
			s.dbCatalogs.Delete(id)
			return
		}
	}
	s.dbCatalogs.Store(id, *c)
}

func (s *Server) databaseHost(id string) (databaseHost, bool) {
	value, ok := s.dbCatalogs.Load(id)
	if !ok {
		return databaseHost{}, false
	}
	row := databaseHost{AgentID: id, Catalog: value.(pitr.Catalog)}
	var seen int64
	if err := s.db.QueryRow("SELECT hostname,last_seen FROM agents WHERE id=? AND proxy='' AND removed=0 AND imported=0", id).Scan(&row.Hostname, &seen); err != nil {
		return databaseHost{}, false
	}
	row.Online = now()-seen < 120
	return row, true
}

func (s *Server) handleDatabaseCatalog(w http.ResponseWriter, r *http.Request, u *user) {
	rows := []databaseHost{}
	s.dbCatalogs.Range(func(k, v any) bool {
		if row, ok := s.databaseHost(k.(string)); ok {
			rows = append(rows, row)
		}
		return true
	})
	sort.Slice(rows, func(i, j int) bool { return rows[i].Hostname < rows[j].Hostname })
	writeJSON(w, rows)
}

func (s *Server) handleDatabaseCopy(w http.ResponseWriter, r *http.Request, u *user) {
	var req pitr.Request
	if err := readJSON(r, &req); err != nil {
		httpErr(w, 400, "Ungültige Auswahl")
		return
	}
	host, ok := s.databaseHost(req.AgentID)
	if !ok || !host.Online {
		httpErr(w, 409, "Zielagent nicht verfügbar")
		return
	}
	for _, e := range host.Entries {
		if e.ID != req.Bundle {
			continue
		}
		if err := e.Check(req); err != nil {
			httpErr(w, 400, "%v", err)
			return
		}
		id, err := s.enqueue(req.AgentID, 0, proto.JobDatabase, req, u.Name)
		if err != nil {
			httpErr(w, 409, "%v", err)
			return
		}
		s.audit(u.Name, "database_export", fmt.Sprintf("%s/%s · %s · %s auf %s · Auftrag %d", e.Instance, req.Database, req.At.UTC().Format(time.RFC3339Nano), req.Copy, host.Hostname, id))
		writeJSON(w, map[string]int64{"job_id": id})
		return
	}
	httpErr(w, 409, "Sicherung nicht mehr verfügbar. Bitte neu auswählen.")
}
