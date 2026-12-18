package vmware

import (
	"bytes"
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"bastion/internal/hyperv"

	"github.com/vmware/govmomi/simulator"
	"github.com/vmware/govmomi/vim25/types"
)

func TestESXiGuards(t *testing.T) {
	base := hyperv.RestoreOptions{Name: "restore-01", Storage: "datastore", TargetID: "a"}
	if err := hyperv.ValidateESXiCopy(base, "a"); err != nil {
		t.Fatal(err)
	}
	for i, change := range []func(*hyperv.RestoreOptions){
		func(o *hyperv.RestoreOptions) { o.TargetID = "stale" },
		func(o *hyperv.RestoreOptions) { o.Name = "../original" },
		func(o *hyperv.RestoreOptions) { o.Network = "vmbr0" },
		func(o *hyperv.RestoreOptions) { o.Start = true },
		func(o *hyperv.RestoreOptions) { o.KeepMAC = true },
		func(o *hyperv.RestoreOptions) { o.Path = "/" },
		func(o *hyperv.RestoreOptions) { o.TestOnly = true },
		func(o *hyperv.RestoreOptions) { o.RecoverySwitch = "internal" },
	} {
		opt := base
		change(&opt)
		if hyperv.ValidateESXiCopy(opt, "a") == nil {
			t.Errorf("accepted option %d", i)
		}
	}
	host, _ := url.Parse("https://esxi.lab/sdk")
	for _, raw := range []string{"http://esxi.lab/nfc", "https://esxi.lab:9443/nfc", "https://esxi.lab@example.org/nfc", "https://esxi.lab.example.org/nfc"} {
		u, _ := url.Parse(raw)
		if sameEndpoint(host, u) {
			t.Fatalf("accepted %s", raw)
		}
	}
	for _, c := range []Conn{{Host: "esxi.lab"}, {Host: "http://esxi.lab", Thumbprint: strings.Repeat("a", 64)}} {
		target := Target{Host: New(c), ID: "a"}
		if _, err := target.connect(t.Context()); err == nil || !strings.Contains(err.Error(), "SHA-256") {
			t.Fatal(err)
		}
	}
}

func TestESXiPartialDisk(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	disk := hyperv.Disk{Path: "../disk.raw", Size: 1 << 20}
	b := &build{dir: t.TempDir(), logf: t.Logf, disks: []stagedDisk{{source: disk, name: "disk-00.vmdk"}}}
	if _, err := b.Disk(ctx, disk, 1); err == nil {
		t.Fatal("size mismatch")
	}
	w, err := b.Disk(ctx, disk, disk.Size)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := w.WriteAt([]byte{1}, 512); err == nil {
		t.Fatal("missing range")
	}
	if _, err := w.WriteAt([]byte{1}, 0); err != nil {
		t.Fatal(err)
	}
	cancel()
	if _, err := w.WriteAt([]byte{2}, 1); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	if !errors.Is(w.Close(), io.ErrUnexpectedEOF) {
		t.Fatal("short disk")
	}
	if _, err := b.Finish(t.Context()); err == nil {
		t.Fatal("incomplete build")
	}
	dir := b.dir
	b.Abort(ctx)
	b.Abort(ctx)
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatal("staging not removed")
	}
}

func TestESXiImport(t *testing.T) {
	exe, err := exec.LookPath("qemu-img")
	if err != nil {
		t.Skip("requires qemu-img on proxy")
	}
	ctx := t.Context()
	m := simulator.ESX()
	if err := m.Create(); err != nil {
		t.Fatal(err)
	}
	defer m.Remove()
	// The simulator creates local directories with type OTHER.
	ds := m.Service.Context.Map.All("Datastore")[0].(*simulator.Datastore)
	ds.Summary.Type = "VMFS"
	ds.Summary.FreeSpace = 10 << 30
	m.Service.TLS = &tls.Config{}
	srv := m.Service.NewServer()
	defer srv.Close()
	var reject atomic.Bool
	uploads := make(chan []byte, 8)
	m.Service.ServeMux.HandleFunc("POST /nfc/", func(w http.ResponseWriter, r *http.Request) {
		data, e := io.ReadAll(r.Body)
		if e != nil {
			t.Error(e)
		}
		if reject.Load() {
			http.Error(w, "test", http.StatusInsufficientStorage)
			return
		}
		uploads <- data
		r.Body = io.NopCloser(bytes.NewReader(data))
		simulator.ServeNFC(w, r)
	})
	pw, _ := srv.URL.User.Password()
	h := New(Conn{Host: srv.URL.Host, User: srv.URL.User.Username(), Password: pw})
	if _, err := h.About(ctx); err != nil {
		t.Fatal(err)
	}
	h.Conn.Thumbprint = h.Seen()
	target := &Target{Host: h, ID: "enabled", StagingDir: t.TempDir()}
	info, err := target.Info(ctx)
	if err != nil {
		t.Fatal(err)
	}
	opt := hyperv.RestoreOptions{Name: "restore-01", Storage: info.Storages[0].Name, TargetID: info.TargetID}
	vm := hyperv.VM{Name: "source", Generation: 2, CPUs: 2, MemoryStartup: 2 << 30, NICs: []hyperv.NIC{{}}, Disks: []hyperv.Disk{
		{Path: "../../data", Size: 2 << 20, Location: 1}, {Path: "boot", Size: 1 << 20, Location: 0},
	}}
	b, err := target.Create(ctx, vm, opt, t.Logf)
	if err != nil {
		t.Fatal(err)
	}
	defer b.Abort(ctx)
	want := map[int64][]byte{}
	for i, d := range vm.Disks {
		raw := make([]byte, d.Size)
		raw[0] = byte(i + 1)
		raw[len(raw)-1] = byte(i + 3)
		want[d.Size] = raw
		w, err := b.Disk(ctx, d, d.Size)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = w.WriteAt(raw, 0); err != nil {
			t.Fatal(err)
		}
		if err = w.Close(); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := b.Finish(ctx); err != nil {
		t.Fatal(err)
	}
	if files, err := os.ReadDir(target.StagingDir); err != nil || len(files) != 0 {
		t.Fatal(files, err)
	}
	if len(uploads) != 2 {
		t.Fatalf("%d uploads", len(uploads))
	}
	for i, d := range hyperv.SortDisks(vm.Disks) {
		path := filepath.Join(t.TempDir(), fmt.Sprintf("%d.vmdk", i))
		if err := os.WriteFile(path, <-uploads, 0600); err != nil {
			t.Fatal(err)
		}
		if err := exec.CommandContext(ctx, exe, "convert", "-f", "vmdk", "-O", "raw", path, path+".raw").Run(); err != nil {
			t.Fatal(err)
		}
		got, err := os.ReadFile(path + ".raw")
		if err != nil || !bytes.Equal(got, want[d.Size]) {
			t.Fatalf("disk %d mismatch", i)
		}
	}
	s, err := h.login(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer s.logout()
	vms, err := s.vms(ctx)
	if err != nil {
		t.Fatal(err)
	}
	found := 0
	for _, v := range vms {
		if v.Name != opt.Name {
			continue
		}
		found++
		if v.Runtime.PowerState != types.VirtualMachinePowerStatePoweredOff || v.Config.Firmware != "efi" || v.Config.Hardware.NumCPU != 2 || v.Config.Hardware.MemoryMB != 2048 {
			t.Fatalf("hardware: %s %s %d %d", v.Runtime.PowerState, v.Config.Firmware, v.Config.Hardware.NumCPU, v.Config.Hardware.MemoryMB)
		}
		for _, d := range v.Config.Hardware.Device {
			if _, ok := d.(types.BaseVirtualEthernetCard); ok {
				t.Fatal("unexpected network card")
			}
		}
	}
	if found != 1 {
		t.Fatalf("expected one VM, got %d", found)
	}
	if _, err := target.Create(ctx, vm, opt, t.Logf); err == nil {
		t.Fatal("duplicate allowed")
	}
	opt.Name = "failed-import"
	opt.Storage = "missing"
	if _, err := target.Create(ctx, vm, opt, t.Logf); err == nil {
		t.Fatal("missing datastore accepted")
	}
	opt.Storage = info.Storages[0].Name
	reject.Store(true)
	vm.Disks = vm.Disks[:1]
	b, err = target.Create(ctx, vm, opt, t.Logf)
	if err != nil {
		t.Fatal(err)
	}
	defer b.Abort(ctx)
	d := vm.Disks[0]
	w, err := b.Disk(ctx, d, d.Size)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = w.WriteAt(want[d.Size], 0); err != nil {
		t.Fatal(err)
	}
	if err = w.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err = b.Finish(ctx); err == nil || !strings.Contains(err.Error(), "Upload") || strings.Contains(err.Error(), "/nfc/") {
		t.Fatalf("expected redacted transfer failure, got %v", err)
	}
	b.Abort(ctx)
	if files, err := os.ReadDir(target.StagingDir); err != nil || len(files) != 0 {
		t.Fatal(files, err)
	}
}
