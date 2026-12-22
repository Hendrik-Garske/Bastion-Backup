// Package agent is the service running on every protected machine.
package agent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"sync"
	"time"

	"bastion/internal/client"
	"bastion/internal/hwinfo"
	"bastion/internal/hyperv"
	"bastion/internal/layout"
	"bastion/internal/platform"
	"bastion/internal/proto"
	"bastion/internal/secdir"
)

// Config is stored next to the agent with restrictive permissions.
type Config struct {
	Server      string `json:"server"`
	Fingerprint string `json:"fingerprint"`
	AgentID     string `json:"agent_id"`
	Secret      string `json:"secret"`
	SigningKey  string `json:"signing_key"`
	// Remotes are VMware hosts this agent backs up as a proxy.
	Remotes []Remote `json:"remotes,omitempty"`
	// VMHost replaces the local Hyper-V host (tests, and the VMware host
	// of a remote).
	VMHost hyperv.Host `json:"-"`
	// VMTarget replaces the local Hyper-V or Proxmox host as restore
	// target (tests).
	VMTarget hyperv.Target `json:"-"`
}

func LoadConfig() (*Config, error) {
	b, err := os.ReadFile(ConfigPath())
	if err != nil {
		return nil, err
	}
	var c Config
	return &c, json.Unmarshal(b, &c)
}

func SaveConfig(c *Config) error {
	p := ConfigPath()
	if err := secdir.Ensure(filepath.Dir(p)); err != nil {
		return err
	}
	b, _ := json.MarshalIndent(c, "", "  ")
	return os.WriteFile(p, b, 0o600)
}

func (c *Config) Client() *client.Client {
	return client.New(c.Server, c.Fingerprint, "agent:"+c.AgentID+":"+c.Secret)
}

type Agent struct {
	cfg    *Config
	c      *client.Client
	log    *log.Logger
	layout *layout.Machine
	layAt  time.Time
	vmAt   time.Time
	job    int64
	// snapID names the backup when it goes into a file (see offline.go)
	snapID string
	// machineID identifies the hardware (read once); restored is the note
	// of the rescue system, sent with the first poll after an image restore
	machineID  string
	hwRead     bool
	restored   *proto.RestoredMarker
	restoredAt time.Time
	// remote is set when this Agent polls for a VMware host on behalf of
	// its proxy; remotes are the loops a proxy runs for its hosts
	remote  *Remote
	proxy   *Agent
	remotes *remoteSet
	about   string
	aboutAt time.Time
}

// vmInventoryEvery is how often a Hyper-V host reports its VMs.
const vmInventoryEvery = 5 * time.Minute

func New(cfg *Config, logger *log.Logger) *Agent {
	return &Agent{cfg: cfg, c: cfg.Client(), log: logger}
}

func (a *Agent) info() proto.AgentInfo {
	if a.remote != nil {
		inf := a.remoteInfo()
		a.vmInventory(&inf)
		return inf
	}
	host, _ := os.Hostname()
	ips, macs := platform.NetInfo()
	if !a.hwRead {
		a.hwRead = true
		hw, _ := machineNow()
		a.machineID = hwinfo.MachineID(*hw)
	}
	inf := proto.AgentInfo{
		Hostname: host, OS: runtime.GOOS, OSVersion: platform.OSVersion(), Arch: runtime.GOARCH,
		Version: proto.Version, IPs: ips, MACs: macs, RunningJob: a.job,
		MachineID: a.machineID, Restored: a.restored, Lists: true,
	}
	if time.Since(a.layAt) > 6*time.Hour {
		inf.Hardware, _ = machineNow()
		if m, err := platform.CaptureLayout(); err == nil {
			a.layout = m
			inf.Layout = m
		} else {
			a.log.Printf("Layout: %v", err)
		}
		a.layAt = time.Now()
	}
	a.vmInventory(&inf)
	return inf
}

// vmInventory adds the VMs of the host (and what it offers as restore
// target) every few minutes.
func (a *Agent) vmInventory(inf *proto.AgentInfo) {
	if time.Since(a.vmAt) > vmInventoryEvery {
		a.vmAt = time.Now()
		if host := a.vmHost(); host != nil {
			ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
			if vms, err := host.List(ctx); err == nil {
				if vms == nil {
					vms = []hyperv.VM{}
				}
				inf.VMs = &vms
			} else {
				a.log.Printf("VMs des Hosts: %v", err)
			}
			cancel()
		}
		if t := a.vmTarget(); t != nil && a.remote == nil { // a VMware host is no restore target
			ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
			if ti, err := t.Info(ctx); err == nil {
				inf.VMTarget = &ti
			} else {
				a.log.Printf("VM-Ziel: %v", err)
			}
			cancel()
		}
	}
}

// Run polls the server for jobs until ctx is cancelled.
func (a *Agent) Run(ctx context.Context) error {
	a.log.Printf("Bastion-Agent %s verbindet mit %s", proto.Version, a.cfg.Server)
	if a.remote == nil {
		a.afterImageRestore(ctx)
		a.restored, a.restoredAt = readRestoredMarker(), time.Now()
		refreshProgramEntry()
		a.startRemotes(ctx)
	}
	backoff := 5 * time.Second
	for ctx.Err() == nil {
		var job proto.Job
		pctx, cancel := context.WithTimeout(ctx, 90*time.Second)
		ok, err := a.c.JSON(pctx, "POST", "/api/agent/poll", a.info(), &job)
		cancel()
		if err != nil {
			var he *client.HTTPError
			if errors.As(err, &he) && he.Status == 401 {
				a.log.Printf("Server lehnt diesen Agent ab (entfernt?): %v", err)
				backoff = 5 * time.Minute
			} else {
				a.log.Printf("Server nicht erreichbar: %v", err)
			}
			select {
			case <-time.After(backoff):
			case <-ctx.Done():
			}
			if backoff < time.Minute {
				backoff *= 2
			}
			continue
		}
		backoff = 5 * time.Second
		if a.restored != nil && time.Since(a.restoredAt) > restoredMarkerFor {
			// sent long enough: the server records it once, also when the
			// restore job is only marked successful after this system started
			a.restored = nil
			os.Remove(restoredMarkerPath())
		}
		if ok && job.Type == proto.JobIdentity && a.remote == nil {
			a.adoptIdentity(job)
			continue
		}
		if ok && job.List != nil {
			go a.answerList(ctx, *job.List)
			continue
		}
		if ok && job.ID != 0 {
			a.runJob(ctx, job)
		}
	}
	return nil
}

// reporter sends progress every few seconds and receives cancel requests.
type reporter struct {
	a        *Agent
	job      int64
	mu       sync.Mutex
	p        proto.Progress
	logs     []string
	newLog   []string
	cancel   func()
	canceled bool // cancel request already logged
}

func (r *reporter) Set(f func(p *proto.Progress)) {
	r.mu.Lock()
	f(&r.p)
	r.mu.Unlock()
}

func (r *reporter) Log(format string, args ...any) {
	msg := time.Now().Format("15:04:05 ") + fmt.Sprintf(format, args...)
	r.a.log.Print(msg)
	r.mu.Lock()
	if len(r.logs) < 1000 {
		r.logs = append(r.logs, msg)
		r.newLog = append(r.newLog, msg)
	}
	r.mu.Unlock()
}

func (r *reporter) send(ctx context.Context) {
	r.mu.Lock()
	p := r.p
	p.Log = r.newLog
	r.newLog = nil
	r.mu.Unlock()
	var reply proto.ProgressReply
	if _, err := r.a.c.JSON(ctx, "POST", fmt.Sprintf("/api/agent/jobs/%d/progress", r.job), p, &reply); err != nil {
		return
	}
	if reply.List != nil {
		go r.a.answerList(ctx, *reply.List)
	}
	if reply.Cancel {
		r.mu.Lock()
		first := !r.canceled
		r.canceled = true
		r.mu.Unlock()
		if first {
			r.Log("Abbruch durch Administrator")
		}
		r.cancel()
	}
}

func (r *reporter) loop(ctx context.Context) {
	t := time.NewTicker(3 * time.Second)
	defer t.Stop()
	for {
		select {
		case <-t.C:
			r.send(ctx)
		case <-ctx.Done():
			return
		}
	}
}

func (a *Agent) runJob(ctx context.Context, job proto.Job) {
	a.log.Printf("Auftrag %d (%s) gestartet", job.ID, job.Type)
	a.job = job.ID
	defer func() { a.job = 0 }()
	jctx, cancel := context.WithCancel(ctx)
	defer cancel()
	rep := &reporter{a: a, job: job.ID, cancel: cancel}
	lctx, stopLoop := context.WithCancel(ctx)
	go rep.loop(lctx)

	var res proto.JobResult
	func() {
		defer func() {
			if r := recover(); r != nil {
				res = proto.JobResult{Message: fmt.Sprintf("interner Fehler: %v", r)}
			}
		}()
		if a.remote != nil {
			res = a.remoteJob(jctx, rep, job)
			return
		}
		switch job.Type {
		case proto.JobBackup:
			var p proto.BackupParams
			json.Unmarshal(job.Params, &p)
			res = a.backup(jctx, rep, p)
		case proto.JobVMwareAttach, proto.JobVMwareDetach:
			var p proto.VMwareAttachParams
			json.Unmarshal(job.Params, &p)
			if job.Type == proto.JobVMwareAttach {
				res = a.attachVMware(jctx, rep, p)
			} else {
				res = a.detachVMware(p)
			}
		case proto.JobRestoreFiles:
			var p proto.RestoreFilesParams
			json.Unmarshal(job.Params, &p)
			res = a.restoreFiles(jctx, rep, p)
		case proto.JobBootTest:
			var p proto.RestoreVMParams
			if err := json.Unmarshal(job.Params, &p); err != nil {
				res.Message = "Testparameter ungültig"
				break
			}
			recovery := p.RecoverySwitch
			p.RestoreOptions = hyperv.RestoreOptions{TestOnly: true, Storage: p.Storage}
			if p.GuestID == proto.ImageTest {
				p.RecoverySwitch = recovery
			}
			res = a.restoreVM(jctx, rep, p)
		case proto.JobRestoreVM:
			var p proto.RestoreVMParams
			json.Unmarshal(job.Params, &p)
			res = a.restoreVM(jctx, rep, p)
		case proto.JobRestoreImage:
			var p proto.RestoreImageParams
			json.Unmarshal(job.Params, &p)
			res = a.stageImageRestore(jctx, rep, job.ID, p)
		case proto.JobUpdate:
			var p proto.UpdateParams
			json.Unmarshal(job.Params, &p)
			res = a.update(jctx, rep, p)
		case proto.JobImport:
			var p proto.ImportParams
			json.Unmarshal(job.Params, &p)
			res = a.importImage(jctx, rep, p)
		case proto.JobAcronisScan:
			var p proto.AcronisScanParams
			json.Unmarshal(job.Params, &p)
			res = a.scanAcronis(jctx, rep, p)
		case proto.JobUninstall:
			res = proto.JobResult{Success: true, Message: "Agent wird deinstalliert"}
		default:
			res = proto.JobResult{Message: "unbekannter Auftragstyp " + job.Type}
		}
	}()
	stopLoop()
	rep.send(ctx)
	rep.mu.Lock()
	res.Log = rep.newLog
	rep.mu.Unlock()
	if jctx.Err() != nil && ctx.Err() == nil && !res.Success {
		if res.Message == "" || res.Message == context.Canceled.Error() {
			res.Message = "abgebrochen"
		} else {
			res.Message = "abgebrochen: " + res.Message
		}
	}
	if err := a.c.Result(ctx, job.ID, res); err != nil {
		a.log.Printf("Ergebnis von Auftrag %d nicht übermittelt: %v", job.ID, err)
	}
	a.log.Printf("Auftrag %d beendet: %v %s", job.ID, res.Success, res.Message)

	if a.remote != nil {
		return
	}
	switch {
	case job.Type == proto.JobUninstall:
		// the helper stops the service cleanly, so it is not restarted
		Goodbye("über die Weboberfläche deinstalliert")
		Uninstall(true)
	case job.Type == proto.JobUpdate && res.Success:
		// the service manager restarts the new binary
		os.Exit(3)
	case job.Type == proto.JobRestoreImage && res.Success && res.Waiting:
		var p proto.RestoreImageParams
		json.Unmarshal(job.Params, &p)
		msg := p.Message
		if msg == "" {
			msg = "Bastion: Der Computer wird für eine Systemwiederherstellung neu gestartet. Bitte Arbeit speichern."
		}
		if err := platform.ScheduleReboot(p.DelaySec, msg); err != nil {
			a.log.Printf("Neustart fehlgeschlagen: %v", err)
		}
	}
}
