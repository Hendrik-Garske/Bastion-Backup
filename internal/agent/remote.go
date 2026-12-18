package agent

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net"
	"strings"
	"sync"
	"time"

	"bastion/internal/hyperv"
	"bastion/internal/proto"
	"bastion/internal/vmware"
)

// A Remote is a host without an agent of its own (a VMware ESXi host) that
// this agent backs up as a proxy. It has its own identity at the server:
// the proxy polls for its jobs under that identity, as if a separate
// agent ran on the host, so it shows up as a machine of its own with its
// VMs, plans and backups.
type Remote struct {
	RestoreID string      `json:"restore_id,omitempty"`
	AgentID   string      `json:"agent_id"`
	Secret    string      `json:"secret"`
	Name      string      `json:"name"`
	VMware    vmware.Conn `json:"vmware"`
}

// RemoteHost is what a proxy needs from a VMware host.
type RemoteHost interface {
	hyperv.Host
	About(ctx context.Context) (string, error)
	Seen() string // thumbprint of the certificate seen last
}

// NewRemoteHost connects to a VMware host; tests replace it.
var NewRemoteHost = func(c vmware.Conn) RemoteHost { return vmware.New(c) }

// remoteSet runs the polling loops of the remotes of a proxy.
type remoteSet struct {
	mu      sync.Mutex
	ctx     context.Context
	running map[string]context.CancelFunc
}

var cfgMu sync.Mutex

func (a *Agent) startRemotes(ctx context.Context) {
	a.remotes = &remoteSet{ctx: ctx, running: map[string]context.CancelFunc{}}
	cfgMu.Lock()
	list := append([]Remote(nil), a.cfg.Remotes...)
	cfgMu.Unlock()
	for _, r := range list {
		a.runRemote(r)
	}
}

// runRemote starts (or restarts) the polling loop of a remote.
func (a *Agent) runRemote(r Remote) {
	rs := a.remotes
	if rs == nil {
		return
	}
	rs.mu.Lock()
	defer rs.mu.Unlock()
	if stop := rs.running[r.AgentID]; stop != nil {
		stop()
	}
	ctx, cancel := context.WithCancel(rs.ctx)
	rs.running[r.AgentID] = cancel
	cfg := &Config{Server: a.cfg.Server, Fingerprint: a.cfg.Fingerprint, AgentID: r.AgentID, Secret: r.Secret,
		VMHost: NewRemoteHost(r.VMware)}
	if h, ok := cfg.VMHost.(*vmware.Host); ok && r.RestoreID != "" && r.VMware.Thumbprint != "" {
		cfg.VMTarget = &vmware.Target{Host: h, ID: r.RestoreID, StagingDir: StateDir()}
	}
	sub := New(cfg, log.New(a.log.Writer(), "["+r.Name+"] ", a.log.Flags()))
	sub.remote = &r
	sub.proxy = a
	go sub.Run(ctx)
}

func (a *Agent) stopRemote(id string) {
	if rs := a.remotes; rs != nil {
		rs.mu.Lock()
		if stop := rs.running[id]; stop != nil {
			stop()
			delete(rs.running, id)
		}
		rs.mu.Unlock()
	}
}

// saveRemote stores the remote in the configuration (replacing one with
// the same identity) or, with del, removes it.
func (a *Agent) saveRemote(r Remote, del bool) error {
	cfgMu.Lock()
	defer cfgMu.Unlock()
	var list []Remote
	for _, x := range a.cfg.Remotes {
		if x.AgentID != r.AgentID {
			list = append(list, x)
		}
	}
	if !del {
		list = append(list, r)
	}
	a.cfg.Remotes = list
	return SaveConfig(a.cfg)
}

// attachVMware checks the connection to a VMware host and starts backing
// it up under the identity the server created for it.
func (a *Agent) attachVMware(ctx context.Context, rep *reporter, p proto.VMwareAttachParams) proto.JobResult {
	if a.remote != nil {
		return proto.JobResult{Message: "ein VMware-Host kann keinen weiteren Host betreuen"}
	}
	if p.AgentID == "" || p.Secret == "" {
		return proto.JobResult{Message: "Auftrag unvollständig (Kennung fehlt)"}
	}
	if p.RestoreID != "" && p.Thumbprint == "" {
		return proto.JobResult{Message: "Vor der ESXi-Freigabe das Hostzertifikat bestätigen"}
	}
	r := Remote{RestoreID: p.RestoreID, AgentID: p.AgentID, Secret: p.Secret, Name: p.Name,
		VMware: vmware.Conn{Host: p.Host, User: p.User, Password: p.Password, Thumbprint: p.Thumbprint}}
	h := NewRemoteHost(r.VMware)
	rep.Log("Verbinde mit %s als %s", p.Host, p.User)
	cctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	about, err := h.About(cctx)
	cancel()
	if err != nil {
		return proto.JobResult{Message: err.Error(), VMware: &proto.VMwareInfo{Thumbprint: h.Seen()}}
	}
	if r.VMware.Thumbprint == "" {
		r.VMware.Thumbprint = h.Seen()
		rep.Log("Zertifikat des Hosts (SHA-256) %s gemerkt", r.VMware.Thumbprint)
	}
	rep.Log("Verbunden: %s", about)
	if err := a.saveRemote(r, false); err != nil {
		return proto.JobResult{Message: "Konfiguration nicht gespeichert: " + err.Error()}
	}
	a.runRemote(r)
	return proto.JobResult{Success: true, Message: fmt.Sprintf("%s wird von diesem Agent gesichert (%s)", p.Name, about),
		VMware: &proto.VMwareInfo{About: about, Thumbprint: r.VMware.Thumbprint}}
}

func (a *Agent) detachVMware(p proto.VMwareAttachParams) proto.JobResult {
	if a.remote != nil {
		return proto.JobResult{Message: "nicht auf einem VMware-Host möglich"}
	}
	a.stopRemote(p.AgentID)
	if err := a.saveRemote(Remote{AgentID: p.AgentID}, true); err != nil {
		return proto.JobResult{Message: "Konfiguration nicht gespeichert: " + err.Error()}
	}
	return proto.JobResult{Success: true, Message: "VMware-Host wird von diesem Agent nicht mehr gesichert"}
}

// remoteInfo is what a remote reports instead of the proxy's own machine.
func (a *Agent) remoteInfo() proto.AgentInfo {
	r := a.remote
	if a.aboutAt.IsZero() || time.Since(a.aboutAt) > time.Hour {
		ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
		if h, ok := a.cfg.VMHost.(RemoteHost); ok {
			if about, err := h.About(ctx); err == nil {
				a.about = about
			} else {
				a.log.Printf("VMware-Host: %v", err)
			}
		}
		cancel()
		a.aboutAt = time.Now()
	}
	host := strings.TrimPrefix(strings.TrimPrefix(r.VMware.Host, "https://"), "http://")
	host, _, _ = strings.Cut(host, "/")
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	}
	return proto.AgentInfo{Hostname: r.Name, OS: "vmware", OSVersion: a.about, Version: proto.Version, IPs: []string{host}, RunningJob: a.job}
}

// remoteJob restricts a remote to backups and explicitly authorized copies.
func (a *Agent) remoteJob(ctx context.Context, rep *reporter, job proto.Job) proto.JobResult {
	switch job.Type {
	case proto.JobBackup:
		var p proto.BackupParams
		json.Unmarshal(job.Params, &p)
		if p.Kind != proto.KindVM {
			return proto.JobResult{Message: "von einem VMware-Host lassen sich nur VMs sichern (Backup-Art „VMs“)"}
		}
		return a.backupVMs(ctx, rep, p)
	case proto.JobRestoreVM:
		var p proto.RestoreVMParams
		if json.Unmarshal(job.Params, &p) != nil || a.remote.RestoreID == "" || p.Volume == "" || p.GuestID != "" || (p.RestoreMode != "test" && p.RestoreMode != "new") {
			return proto.JobResult{Message: "Für diesen ESXi-Host ist keine isolierte VM-Kopie freigegeben"}
		}
		if err := hyperv.ValidateESXiCopy(p.RestoreOptions, a.remote.RestoreID); err != nil {
			return proto.JobResult{Message: err.Error()}
		}
		return a.restoreVM(ctx, rep, p)
	case proto.JobUninstall:
		a.proxy.stopRemote(a.remote.AgentID)
		if err := a.proxy.saveRemote(*a.remote, true); err != nil {
			return proto.JobResult{Message: err.Error()}
		}
		return proto.JobResult{Success: true, Message: "VMware-Host vom Proxy entfernt"}
	case proto.JobUpdate:
		return proto.JobResult{Success: true, Message: "wird mit dem Agent des Proxys aktualisiert"}
	}
	return proto.JobResult{Message: "auf einem VMware-Host nicht möglich: " + job.Type}
}
