package server

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"bastion/internal/pitr"
	"bastion/internal/proto"
)

func TestDatabaseCopyAuthorization(t *testing.T) {
	s := testServer(t)
	if _, err := s.db.Exec("INSERT INTO agents(id,hostname,last_seen) VALUES ('recovery','copy01',?)", now()); err != nil {
		t.Fatal(err)
	}
	at := time.Unix(now()-100, 0).UTC()
	entry := pitr.Entry{ID: strings.Repeat("a", 64), Engine: "mysql", Instance: "billing", Databases: []string{"orders"}, BaseAt: at.Add(-time.Hour), LogCount: 2,
		Points: []pitr.Point{{Time: at, Log: "binlog.000002", Position: 456}}}
	c := &pitr.Catalog{Entries: []pitr.Entry{entry}}
	s.updateDatabaseCatalog("recovery", c)
	req := pitr.Request{AgentID: "recovery", Bundle: entry.ID, Database: "orders", At: at, Copy: "new_orders"}
	const endpoint = "/api/database-copies"
	for _, role := range []string{"operator", "viewer", "admin"} {
		name := "test_" + role
		token := randToken(32)
		if _, err := s.db.Exec("INSERT INTO users(name,pw,role,created) VALUES(?,?,?,?)", name, "unused", role, now()); err != nil {
			t.Fatal(err)
		}
		if _, err := s.db.Exec("INSERT INTO sessions(hash,user_id,expires) SELECT ?,id,? FROM users WHERE name=?", sha(token), now()+3600, name); err != nil {
			t.Fatal(err)
		}
		auth := map[string]string{"Authorization": "Bearer session:" + token, "X-Bastion": "1"}
		list := do(s, "GET", endpoint, "", auth)
		if role != "admin" {
			if list.Code != 403 || do(s, "POST", endpoint, jsonStr(req), auth).Code != 403 {
				t.Fatalf("%s can see or export data, status %d", role, list.Code)
			}
			continue
		}
		if list.Code != 200 || !strings.Contains(list.Body.String(), "orders") {
			t.Fatalf("catalog: %d %s", list.Code, list.Body)
		}
		for i, change := range []func(*pitr.Request){
			func(r *pitr.Request) { r.AgentID = "other" },
			func(r *pitr.Request) { r.At = at.Add(time.Second) },
			func(r *pitr.Request) { r.Copy = "../unsafe" },
			func(r *pitr.Request) { r.Bundle = "old" },
			func(r *pitr.Request) { r.Database = "other" },
		} {
			bad := req
			change(&bad)
			res := do(s, "POST", endpoint, jsonStr(bad), auth)
			if res.Code != 400 && res.Code != 409 {
				t.Fatalf("invalid request %d status %d", i, res.Code)
			}
		}
		if _, err := s.db.Exec("UPDATE agents SET last_seen=0 WHERE id='recovery'"); err != nil {
			t.Fatal(err)
		}
		if res := do(s, "POST", endpoint, jsonStr(req), auth); res.Code != 409 {
			t.Fatalf("offline: %d", res.Code)
		}
		s.db.Exec("UPDATE agents SET last_seen=? WHERE id='recovery'", now())
		res := do(s, "POST", endpoint, jsonStr(req), auth)
		if res.Code != 200 {
			t.Fatal(res.Code, res.Body)
		}
		job, err := s.dispatch(req.AgentID)
		if err != nil || job == nil || job.Type != proto.JobDatabase {
			t.Fatal(job, err)
		}
		var sent pitr.Request
		if json.Unmarshal(job.Params, &sent) != nil || sent != req {
			t.Fatal("different selection")
		}
		s.updateDatabaseCatalog("recovery", nil)
		if res := do(s, "POST", endpoint, jsonStr(req), auth); res.Code != 409 {
			t.Fatal("revoked agent")
		}
	}
	var count int
	if err := s.db.QueryRow("SELECT count(*) FROM jobs WHERE type=?", proto.JobDatabase).Scan(&count); err != nil || count != 1 {
		t.Fatalf("jobs=%d, error %v", count, err)
	}
}
