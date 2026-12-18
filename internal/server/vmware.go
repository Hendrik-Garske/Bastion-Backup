package server

import (
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"bastion/internal/proto"
)

// VMware hosts (ESXi, or a vCenter) are backed up without software on the
// host: an agent elsewhere in the network ("proxy") reads them through the
// vSphere API. Each host is an entry in agents of its own (os "vmware",
// proxy = the agent that reads it), so it shows up as a machine with its
// VMs, plans and backups like a Hyper-V host. The proxy polls for it under
// that identity. The password is stored encrypted and, like the identity's
// secret, only handed to the proxy with the attach job, never stored with
// the job.

// vmwareRemote is stored as JSON in agents.remote.
type vmwareRemote struct {
	RestoreID  string `json:"restore_id,omitempty"`
	Host       string `json:"host"`
	User       string `json:"user"`
	Thumbprint string `json:"thumbprint,omitempty"`
	About      string `json:"about,omitempty"`
	AttachJob  int64  `json:"attach_job,omitempty"`
}

type vmwareHostRow struct {
	RestoreEnabled bool   `json:"restore_enabled,omitempty"`
	ID             string `json:"id"`
	Name           string `json:"name"`
	Host           string `json:"host"`
	User           string `json:"user"`
	About          string `json:"about,omitempty"`
	Thumbprint     string `json:"thumbprint,omitempty"`
	Online         bool   `json:"online"`
	Proxy          string `json:"proxy"`
	ProxyHost      string `json:"proxy_host"`
	ProxyOnline    bool   `json:"proxy_online"`
	AttachJob      int64  `json:"attach_job,omitempty"`
	AttachStatus   string `json:"attach_status,omitempty"`
	AttachMessage  string `json:"attach_message,omitempty"`
	VMs            int    `json:"vms"`
	Snapshots      int    `json:"snapshots"`
}

func (s *Server) handleVMwareHosts(w http.ResponseWriter, r *http.Request, u *user) {
	rows, err := s.db.Query(`SELECT a.id,a.hostname,a.remote,a.last_seen,a.proxy,COALESCE(p.hostname,''),COALESCE(p.last_seen,0),
 (SELECT COUNT(*) FROM vms WHERE agent_id=a.id),(SELECT COUNT(*) FROM snapshots WHERE agent_id=a.id AND deleted=0)
 FROM agents a LEFT JOIN agents p ON p.id=a.proxy WHERE a.proxy<>'' AND a.removed=0 ORDER BY lower(a.hostname)`)
	if err != nil {
		httpErr(w, 500, "%v", err)
		return
	}
	out := []vmwareHostRow{}
	for rows.Next() {
		var h vmwareHostRow
		var remote string
		var seen, proxySeen int64
		rows.Scan(&h.ID, &h.Name, &remote, &seen, &h.Proxy, &h.ProxyHost, &proxySeen, &h.VMs, &h.Snapshots)
		var rm vmwareRemote
		json.Unmarshal([]byte(remote), &rm)
		h.Host, h.User, h.About, h.Thumbprint, h.AttachJob = rm.Host, rm.User, rm.About, rm.Thumbprint, rm.AttachJob
		h.RestoreEnabled = rm.RestoreID != ""
		h.Online = now()-seen < 120
		h.ProxyOnline = now()-proxySeen < 120
		out = append(out, h)
	}
	rows.Close()
	for i := range out {
		if out[i].AttachJob != 0 {
			s.db.QueryRow(`SELECT status,message FROM jobs WHERE id=?`, out[i].AttachJob).Scan(&out[i].AttachStatus, &out[i].AttachMessage)
		}
	}
	writeJSON(w, out)
}

type vmwareHostReq struct {
	RestoreEnabled    bool   `json:"restore_enabled,omitempty"`
	ConfirmThumbprint string `json:"confirm_thumbprint,omitempty"`
	Name              string `json:"name"`
	Host              string `json:"host"`
	User              string `json:"user"`
	Password          string `json:"password"`
	Proxy             string `json:"proxy"`
	// ResetThumbprint accepts the certificate the host shows now (after it
	// was renewed).
	ResetThumbprint bool `json:"reset_thumbprint"`
}

func (s *Server) validateVMwareHost(req *vmwareHostReq, id string) error {
	req.Name, req.Host, req.User = strings.TrimSpace(req.Name), strings.TrimSpace(req.Host), strings.TrimSpace(req.User)
	if req.Host == "" || strings.ContainsAny(req.Host, " \t\\") {
		return errors.New("Adresse des Hosts fehlt oder ist ungültig")
	}
	if id == "" && req.RestoreEnabled {
		return errors.New("Host zuerst anbinden und SHA-256-Fingerabdruck prüfen")
	}
	if req.Name == "" {
		req.Name = req.Host
	}
	if req.User == "" {
		return errors.New("Benutzer fehlt")
	}
	var os, proxy string
	var removed int64
	var imported bool
	if s.db.QueryRow(`SELECT os,removed,COALESCE(imported,0)<>0,COALESCE(proxy,'') FROM agents WHERE id=?`, req.Proxy).Scan(&os, &removed, &imported, &proxy) != nil || removed != 0 || imported {
		return errors.New("Agent zum Lesen (Proxy) nicht gefunden")
	}
	if proxy != "" || (os != "windows" && os != "linux") {
		return errors.New("als Proxy eignet sich nur ein Agent auf Windows oder Linux")
	}
	var n int
	s.db.QueryRow(`SELECT COUNT(*) FROM agents WHERE removed=0 AND proxy<>'' AND id<>? AND (lower(hostname)=lower(?) OR lower(json_extract(remote,'$.host'))=lower(?))`, id, req.Name, req.Host).Scan(&n)
	if n > 0 {
		return errors.New("diesen VMware-Host gibt es schon")
	}
	return nil
}

func (s *Server) handleVMwareCreate(w http.ResponseWriter, r *http.Request, u *user) {
	var req vmwareHostReq
	if err := readJSON(r, &req); err != nil {
		httpErr(w, 400, "ungültige Anfrage")
		return
	}
	if err := s.validateVMwareHost(&req, ""); err != nil {
		httpErr(w, 400, "%v", err)
		return
	}
	if req.Password == "" {
		httpErr(w, 400, "Passwort fehlt")
		return
	}
	id := hex.EncodeToString(random(8))
	remote := jsonStr(vmwareRemote{Host: req.Host, User: req.User})
	// no secret yet: it is created when the attach job is handed out
	if _, err := s.db.Exec(`INSERT INTO agents(id,hostname,os,arch,secret_hash,enrolled,proxy,remote,remote_secret) VALUES(?,?,?,?,?,?,?,?,?)`,
		id, req.Name, "vmware", "", "", now(), req.Proxy, remote, s.seal(req.Password)); err != nil {
		httpErr(w, 500, "%v", err)
		return
	}
	job, err := s.attachVMware(id, req.Proxy, u.Name)
	if err != nil {
		httpErr(w, 500, "%v", err)
		return
	}
	s.audit(u.Name, "vmware", fmt.Sprintf("VMware-Host %s (%s) hinzugefügt, Proxy %s", req.Name, req.Host, req.Proxy))
	s.publish("enrolled", nil)
	writeJSON(w, map[string]any{"id": id, "job_id": job})
}

func (s *Server) handleVMwareUpdate(w http.ResponseWriter, r *http.Request, u *user) {
	id := r.PathValue("id")
	var req vmwareHostReq
	if err := readJSON(r, &req); err != nil {
		httpErr(w, 400, "ungültige Anfrage")
		return
	}
	var remote, oldProxy string
	if s.db.QueryRow(`SELECT remote,proxy FROM agents WHERE id=? AND proxy<>'' AND removed=0`, id).Scan(&remote, &oldProxy) != nil {
		httpErr(w, 404, "VMware-Host nicht gefunden")
		return
	}
	if err := s.validateVMwareHost(&req, id); err != nil {
		httpErr(w, 400, "%v", err)
		return
	}
	var rm vmwareRemote
	json.Unmarshal([]byte(remote), &rm)
	if !strings.EqualFold(rm.Host, req.Host) || req.ResetThumbprint {
		rm.Thumbprint = ""
	}
	rm.RestoreID = ""
	if req.RestoreEnabled {
		pin, err := hex.DecodeString(rm.Thumbprint)
		if err != nil || len(pin) != 32 || req.ConfirmThumbprint != rm.Thumbprint || strings.HasPrefix(strings.ToLower(req.Host), "http://") || strings.Contains(req.Host, "@") {
			httpErr(w, 400, "ESXi-Ziel benötigt HTTPS und die Bestätigung des aktuellen SHA-256-Fingerabdrucks")
			return
		}
		rm.RestoreID = hex.EncodeToString(random(16))
	}
	rm.Host, rm.User = req.Host, req.User
	var password any
	if req.Password != "" {
		password = s.seal(req.Password)
	}
	updated, err := s.db.Exec(`UPDATE agents SET hostname=?,proxy=?,remote=?,vm_target='',remote_secret=COALESCE(?,remote_secret) WHERE id=? AND remote=? AND removed=0`, req.Name, req.Proxy, jsonStr(rm), password, id, remote)
	if err != nil {
		httpErr(w, 500, "%v", err)
		return
	}
	if n, _ := updated.RowsAffected(); n != 1 {
		httpErr(w, 409, "Verbindung wurde geändert. Bitte neu laden.")
		return
	}
	if oldProxy != req.Proxy {
		s.enqueue(oldProxy, 0, proto.JobVMwareDetach, proto.VMwareAttachParams{AgentID: id}, u.Name)
	}
	job, err := s.attachVMware(id, req.Proxy, u.Name)
	if err != nil {
		httpErr(w, 500, "%v", err)
		return
	}
	s.audit(u.Name, "vmware", fmt.Sprintf("VMware-Host %s (%s) geändert, Proxy %s, ESXi-Import freigegeben: %t", req.Name, req.Host, req.Proxy, req.RestoreEnabled))
	writeJSON(w, map[string]any{"ok": true, "job_id": job})
}

// attachVMware queues the job that hands the host to its proxy.
func (s *Server) attachVMware(id, proxy, by string) (int64, error) {
	s.db.Exec(`UPDATE jobs SET status='canceled',message='durch neueren Auftrag ersetzt',finished=? WHERE type=? AND status='queued' AND json_extract(params,'$.agent_id')=?`,
		now(), proto.JobVMwareAttach, id)
	job, err := s.enqueue(proxy, 0, proto.JobVMwareAttach, proto.VMwareAttachParams{AgentID: id}, by)
	if err != nil {
		return 0, err
	}
	s.db.Exec(`UPDATE agents SET remote=json_set(remote,'$.attach_job',?) WHERE id=?`, job, id)
	return job, nil
}

// vmwareAttachSecrets fills in what the proxy needs for a host: a new
// secret for its identity, the address and the account. Only the job
// handed out gets them; the stored job keeps the agent ID alone.
func (s *Server) vmwareAttachSecrets(proxy, params string) (string, error) {
	var p proto.VMwareAttachParams
	json.Unmarshal([]byte(params), &p)
	var name, remote string
	var sealed []byte
	if s.db.QueryRow(`SELECT hostname,remote,remote_secret FROM agents WHERE id=? AND proxy=? AND removed=0`, p.AgentID, proxy).Scan(&name, &remote, &sealed) != nil {
		return "", errors.New("VMware-Host gibt es nicht mehr oder er gehört zu einem anderen Proxy")
	}
	pw, err := s.unseal(sealed)
	if err != nil {
		return "", errors.New("gespeichertes Passwort nicht lesbar: bitte neu eingeben")
	}
	var rm vmwareRemote
	json.Unmarshal([]byte(remote), &rm)
	secret := randToken(32)
	s.db.Exec(`UPDATE agents SET secret_hash=? WHERE id=?`, sha(secret), p.AgentID)
	p.RestoreID = rm.RestoreID
	p.Secret, p.Name, p.Host, p.User, p.Password, p.Thumbprint = secret, name, rm.Host, rm.User, pw, rm.Thumbprint
	return jsonStr(p), nil
}

// vmwareAttached stores what the proxy found out about the host.
func (s *Server) vmwareAttached(jobID int64, res *proto.JobResult) {
	var params string
	if s.db.QueryRow(`SELECT params FROM jobs WHERE id=?`, jobID).Scan(&params) != nil || res.VMware == nil {
		return
	}
	var p proto.VMwareAttachParams
	json.Unmarshal([]byte(params), &p)
	if res.Success {
		s.db.Exec(`UPDATE agents SET remote=json_set(remote,'$.about',?,'$.thumbprint',CASE WHEN COALESCE(json_extract(remote,'$.thumbprint'),'')='' THEN ? ELSE json_extract(remote,'$.thumbprint') END) WHERE id=? AND json_extract(remote,'$.attach_job')=?`,
			res.VMware.About, res.VMware.Thumbprint, p.AgentID, jobID)
	}
	s.publish("enrolled", nil)
}

// detachVMware tells the proxy to forget a host that is being removed.
func (s *Server) detachVMware(id, by string) {
	var proxy string
	if s.db.QueryRow(`SELECT COALESCE(proxy,'') FROM agents WHERE id=?`, id).Scan(&proxy) == nil && proxy != "" {
		s.enqueue(proxy, 0, proto.JobVMwareDetach, proto.VMwareAttachParams{AgentID: id}, by)
	}
}
