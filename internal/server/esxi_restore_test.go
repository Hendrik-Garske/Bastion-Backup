package server

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"io"
	"log"
	"net/http/httptest"
	"os/exec"
	"strings"
	"testing"
	"time"

	"bastion/internal/agent"
	"bastion/internal/client"
	"bastion/internal/hyperv"
	"bastion/internal/proto"
	"bastion/internal/testutil"
	"bastion/internal/vmware"

	"github.com/vmware/govmomi/simulator"
)

func TestESXiAuthorization(t *testing.T) {
	s := testServer(t)
	pin := strings.Repeat("a", 64)
	_, err := s.db.Exec(`INSERT INTO agents(id,hostname,os,secret_hash,enrolled,last_seen,proxy,remote,remote_secret) VALUES('proxy','proxy','linux','',1,?,'','',NULL),('esx','esx','vmware',?,1,?,'proxy',?,?)`, now(), sha("agent-secret"), now(), jsonStr(vmwareRemote{Host: "esx", User: "test", Thumbprint: pin}), s.seal("secret"))
	if err != nil {
		t.Fatal(err)
	}
	admin := &user{Name: "admin", Role: "admin"}
	edit := func(enabled bool, confirm string) int {
		body := jsonStr(vmwareHostReq{Name: "esx", Host: "esx", Proxy: "proxy", User: "test", RestoreEnabled: enabled, ConfirmThumbprint: confirm})
		w := httptest.NewRecorder()
		r := httptest.NewRequest("PUT", "/api/vmware/esx", strings.NewReader(body))
		r.SetPathValue("id", "esx")
		s.handleVMwareUpdate(w, r, admin)
		return w.Code
	}
	ti := hyperv.TargetInfo{Kind: "vmware", TargetID: "self-selected", Storages: []hyperv.Storage{{Name: "ds", Free: 1 << 40}}, BootTest: true, ImageVM: true}
	poll := func(secret string) {
		t.Helper()
		info := jsonStr(proto.AgentInfo{Hostname: "esx", OS: "vmware", Version: proto.Version, VMTarget: &ti})
		// Skip the 25-second long-poll wait after the first dispatch.
		ctx, cancel := context.WithCancel(t.Context())
		cancel()
		request := httptest.NewRequestWithContext(ctx, "POST", "/api/agent/poll", strings.NewReader(info))
		request.Header.Set("Authorization", "Bearer agent:esx:"+secret)
		res := httptest.NewRecorder()
		s.Handler().ServeHTTP(res, request)
		if res.Code != 200 && res.Code != 204 {
			t.Fatalf("poll: %d %s", res.Code, res.Body)
		}
	}
	poll("agent-secret")
	if len(s.vmTargets()) != 0 || edit(true, "wrong") != 400 || edit(true, pin) != 200 {
		t.Fatal("expected explicit approval of current pin")
	}
	job, err := s.dispatch("proxy")
	if err != nil || job == nil {
		t.Fatal(err)
	}
	var attach proto.VMwareAttachParams
	if json.Unmarshal(job.Params, &attach) != nil || attach.RestoreID == "" || attach.Thumbprint != pin {
		t.Fatal("missing proxy grant")
	}
	ti.TargetID = attach.RestoreID
	poll(attach.Secret)
	targets := s.vmTargets()
	if len(targets) != 1 || targets[0].Target.BootTest || targets[0].Target.ImageVM {
		t.Fatal("unexpected target capabilities")
	}
	req := vmRestoreReq{AgentID: "esx", Volume: "app", RestoreMode: "new", RestoreOptions: hyperv.RestoreOptions{Name: "app-restore", TargetID: ti.TargetID, Storage: "ds"}}
	if _, err := s.checkVMRestore(&req, false); err != nil {
		t.Fatal(err)
	}
	for i, change := range []func(*vmRestoreReq){
		func(r *vmRestoreReq) { r.RestoreMode = "replace" },
		func(r *vmRestoreReq) { r.Start = true },
		func(r *vmRestoreReq) { r.TargetID = "old" },
		func(r *vmRestoreReq) { r.Volume = "" },
		func(r *vmRestoreReq) { r.Storage = "other" },
		func(r *vmRestoreReq) { r.KeepMAC = true },
	} {
		bad := req
		change(&bad)
		if _, err := s.checkVMRestore(&bad, false); err == nil {
			t.Fatalf("accepted request %d", i)
		}
	}
	if _, err := s.checkVMRestore(&req, true); err == nil {
		t.Fatal("accepted image")
	}
	id, err := s.enqueue("esx", 0, proto.JobRestoreVM, proto.RestoreVMParams{RestoreMode: "new", Volume: req.Volume, RestoreOptions: req.RestoreOptions}, "admin")
	if err != nil {
		t.Fatal(err)
	}
	if edit(false, "") != 200 {
		t.Fatal("revocation failed")
	}
	poll(attach.Secret)
	var state string
	if err := s.db.QueryRow("SELECT status FROM jobs WHERE id=?", id).Scan(&state); err != nil || state != "failed" || len(s.vmTargets()) != 0 {
		t.Fatalf("revoked grant: %s %v", state, err)
	}
}

func TestESXiRestoreEndToEnd(t *testing.T) {
	if testing.Short() {
		t.Skip("integration")
	}
	if _, err := exec.LookPath("qemu-img"); err != nil {
		t.Skip("requires qemu-img")
	}
	testutil.AgentHome(t)
	s := testServer(t)
	ts := httptest.NewTLSServer(s.Handler())
	defer ts.Close()
	m := simulator.ESX()
	if err := m.Create(); err != nil {
		t.Fatal(err)
	}
	defer m.Remove()
	ds := m.Service.Context.Map.All("Datastore")[0].(*simulator.Datastore)
	ds.Summary.Type = "VMFS"
	ds.Summary.FreeSpace = 10 << 30
	m.Service.TLS = &tls.Config{}
	esx := m.Service.NewServer()
	defer esx.Close()
	pw, _ := esx.URL.User.Password()
	src := hyperv.NewMemoryHost()
	names := []string{"hv-guest", "pve-guest", "esx-guest"}
	for i, name := range names {
		disk := bytes.Repeat([]byte{byte(i + 1)}, 1<<20)
		src.Add(hyperv.VM{ID: name, Name: name, Source: []string{"", "proxmox", "vmware"}[i], Generation: 2, CPUs: 2, MemoryStartup: 2 << 30, Disks: []hyperv.Disk{{Path: "boot", Controller: "SCSI", Size: int64(len(disk))}}}, map[string][]byte{"boot": disk})
	}
	resp, code := enroll(t, s, s.createToken("t", "", 0, 0, 1), "proxy", nil)
	if code != 200 {
		t.Fatal(code)
	}
	local := hyperv.NewMemoryTarget("proxmox")
	cfg := &agent.Config{Server: ts.URL, Fingerprint: client.Fingerprint(ts.Certificate().Raw), AgentID: resp.AgentID, Secret: resp.Secret, SigningKey: resp.SigningKey, VMHost: src, VMTarget: local}
	if err := agent.SaveConfig(cfg); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() { agent.New(cfg, log.New(io.Discard, "", 0)).Run(ctx); close(done) }()
	defer func() {
		cancel()
		select {
		case <-done:
		case <-time.After(10 * time.Second):
			t.Error("proxy did not stop")
		}
	}()
	wait := func(what string, f func() bool) {
		t.Helper()
		for end := time.Now().Add(60 * time.Second); time.Now().Before(end); time.Sleep(100 * time.Millisecond) {
			if f() {
				return
			}
		}
		t.Fatal("timeout: " + what)
	}
	waitJob := func(id int64) string {
		t.Helper()
		var state, msg, snap string
		wait("job", func() bool {
			s.db.QueryRow("SELECT status,message,snapshot_id FROM jobs WHERE id=?", id).Scan(&state, &msg, &snap)
			return state == "failed" || state == "success"
		})
		if state != "success" {
			t.Fatal(msg)
		}
		return snap
	}
	id, err := s.enqueue(resp.AgentID, 0, proto.JobBackup, proto.BackupParams{Kind: proto.KindVM}, "admin")
	if err != nil {
		t.Fatal(err)
	}
	snap := waitJob(id)
	admin := &user{Name: "admin", Role: "admin"}
	req := vmwareHostReq{Host: esx.URL.Host, Name: "test-esx", User: esx.URL.User.Username(), Password: pw, Proxy: resp.AgentID}
	create := httptest.NewRecorder()
	s.handleVMwareCreate(create, httptest.NewRequest("POST", "/api/vmware", strings.NewReader(jsonStr(req))), admin)
	var host struct {
		ID    string `json:"id"`
		JobID int64  `json:"job_id"`
	}
	if create.Code != 200 || json.Unmarshal(create.Body.Bytes(), &host) != nil {
		t.Fatal(create.Body)
	}
	waitJob(host.JobID)
	wait("pin", func() bool {
		return s.db.QueryRow(`SELECT json_extract(remote,'$.thumbprint') FROM agents WHERE id=?`, host.ID).Scan(&req.ConfirmThumbprint) == nil && len(req.ConfirmThumbprint) == 64
	})
	req.Password = ""
	req.RestoreEnabled = true
	update := httptest.NewRecorder()
	r := httptest.NewRequest("PUT", "/api/vmware/"+host.ID, strings.NewReader(jsonStr(req)))
	r.SetPathValue("id", host.ID)
	s.handleVMwareUpdate(update, r, admin)
	if update.Code != 200 || json.Unmarshal(update.Body.Bytes(), &host) != nil {
		t.Fatal(update.Body)
	}
	waitJob(host.JobID)
	var dst vmTargetRow
	wait("ESXi target", func() bool {
		for _, row := range s.vmTargets() {
			if row.AgentID == host.ID && row.Target.Kind == "vmware" {
				dst = row
				return true
			}
		}
		return false
	})
	addUser(s, "vmadmin", "ein-langes-passwort")
	token, _ := rescueLogin(t, s, "vmadmin", "ein-langes-passwort")
	headers := map[string]string{"Authorization": "Bearer session:" + token, "X-Bastion": "1"}
	for _, name := range names {
		body := jsonStr(vmRestoreReq{AgentID: host.ID, Volume: name, RestoreMode: "new", RestoreOptions: hyperv.RestoreOptions{Name: name + "-copy", TargetID: dst.Target.TargetID, Storage: dst.Target.Storages[0].Name}})
		rec := do(s, "POST", "/api/snapshots/"+snap+"/restore-vm", body, headers)
		var result struct {
			Job int64 `json:"job_id"`
		}
		if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &result) != nil {
			t.Fatal(rec.Body)
		}
		waitJob(result.Job)
	}
	h := vmware.New(vmware.Conn{Host: req.Host, User: req.User, Password: pw, Thumbprint: req.ConfirmThumbprint})
	vms, err := h.List(ctx)
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range names {
		found := 0
		for _, v := range vms {
			if v.Name == name+"-copy" && len(v.Disks) == 1 && len(v.NICs) == 0 && v.State == "Off" {
				found++
			}
		}
		if found != 1 {
			t.Errorf("%s: expected exactly one isolated copy, got %d", name, found)
		}
	}
	if len(local.VMs) != 0 {
		t.Fatal("unexpected restore on proxy")
	}
}
