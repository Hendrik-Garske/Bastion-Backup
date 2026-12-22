package server

import (
	"net/http"
	"sync"
	"time"

	"bastion/internal/proto"
)

// The plan editor shows the folders of a machine. The question goes to
// the agent with the answer to its next poll or progress report, so it
// also works during a backup. Nothing of it is stored.

type listQueue struct {
	mu    sync.Mutex
	open  map[string]*openList // by token
	lists map[string]bool      // agents that answer such questions
}

type openList struct {
	agent string
	req   proto.ListRequest
	sent  bool
	reply chan proto.ListReply
}

// able notes with every poll whether the agent is new enough.
func (q *listQueue) able(agent string, ok bool) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.lists == nil {
		q.lists = map[string]bool{}
	}
	q.lists[agent] = ok
}

// next returns a question for this agent, each only once.
func (q *listQueue) next(agent string) *proto.ListRequest {
	q.mu.Lock()
	defer q.mu.Unlock()
	if !q.lists[agent] {
		return nil
	}
	for _, o := range q.open {
		if o.agent == agent && !o.sent {
			o.sent = true
			return &o.req
		}
	}
	return nil
}

func (s *Server) handleAgentBrowse(w http.ResponseWriter, r *http.Request, u *user) {
	id := r.PathValue("id")
	var name, proxy string
	var seen int64
	if s.db.QueryRow(`SELECT hostname,COALESCE(proxy,''),last_seen FROM agents WHERE id=? AND removed=0 AND COALESCE(imported,0)=0`, id).Scan(&name, &proxy, &seen) != nil || proxy != "" {
		httpErr(w, 404, "System nicht gefunden")
		return
	}
	if now()-seen >= 120 {
		httpErr(w, 409, "%s ist offline", name)
		return
	}
	o := &openList{agent: id, req: proto.ListRequest{Token: randToken(16), Path: r.URL.Query().Get("path")}, reply: make(chan proto.ListReply, 1)}
	q := &s.lists
	q.mu.Lock()
	if able, known := q.lists[id]; known && !able {
		q.mu.Unlock()
		httpErr(w, 409, "Der Agent auf %s ist zu alt dafür. Bitte zuerst aktualisieren.", name)
		return
	}
	// not known yet: the server or the agent has just started, its first
	// poll is about to come
	if q.open == nil {
		q.open = map[string]*openList{}
	}
	q.open[o.req.Token] = o
	q.mu.Unlock()
	defer func() {
		q.mu.Lock()
		delete(q.open, o.req.Token)
		q.mu.Unlock()
	}()
	s.notifyAgent(id)
	select {
	case a := <-o.reply:
		if a.Error != "" {
			httpErr(w, 400, "%s", a.Error)
			return
		}
		writeJSON(w, a)
	case <-time.After(20 * time.Second):
		httpErr(w, 504, "%s antwortet nicht. Bitte später noch einmal versuchen.", name)
	case <-r.Context().Done():
	}
}

func (s *Server) handleListReply(w http.ResponseWriter, r *http.Request, p *principal) {
	s.lists.mu.Lock()
	o := s.lists.open[r.PathValue("token")]
	s.lists.mu.Unlock()
	if o == nil || o.agent != p.AgentID {
		httpErr(w, 404, "Anfrage abgelaufen")
		return
	}
	var a proto.ListReply
	r.Body = http.MaxBytesReader(w, r.Body, 8<<20)
	if err := readJSON(r, &a); err != nil {
		httpErr(w, 400, "ungültige Anfrage")
		return
	}
	select {
	case o.reply <- a:
	default: // already answered
	}
	writeJSON(w, map[string]string{"ok": "1"})
}
