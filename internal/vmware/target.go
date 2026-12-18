package vmware

import (
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"bastion/internal/hyperv"

	"github.com/vmware/govmomi/find"
	"github.com/vmware/govmomi/object"
	"github.com/vmware/govmomi/vim25/mo"
	"github.com/vmware/govmomi/vim25/soap"
)

// Target is separate from Host. A backup-only proxy cannot be used for writes.
type Target struct {
	Host       *Host
	ID         string
	StagingDir string
}

type destination struct {
	store  *object.Datastore
	dc     *object.Datacenter
	finder *find.Finder
}

// inspect runs again just before import. Never use a user-supplied path or
// wildcard for inventory lookup.
func (t *Target) inspect(ctx context.Context, s *session_, opt *hyperv.RestoreOptions, need int64) (hyperv.TargetInfo, destination, error) {
	var dst destination
	info := hyperv.TargetInfo{Kind: "vmware", TargetID: t.ID}
	if s.c.ServiceContent.About.ApiType != "HostAgent" {
		return info, dst, errors.New("VM-Import erfordert einen direkt angebundenen ESXi-Host")
	}
	f := find.NewFinder(s.c, true)
	dc, err := f.DefaultDatacenter(ctx)
	if err != nil {
		return info, dst, err
	}
	f.SetDatacenter(dc)
	stores, err := f.DatastoreList(ctx, "*")
	if err != nil {
		return info, dst, err
	}
	for _, ds := range stores {
		var m mo.Datastore
		if err := ds.Properties(ctx, ds.Reference(), []string{"summary"}, &m); err != nil {
			return info, dst, err
		}
		st := m.Summary
		if !st.Accessible || (st.MaintenanceMode != "" && st.MaintenanceMode != "normal") {
			continue
		}
		switch strings.ToUpper(st.Type) {
		case "VMFS", "NFS", "NFS41":
		default:
			continue
		}
		info.Storages = append(info.Storages, hyperv.Storage{Name: st.Name, Type: st.Type, Free: st.FreeSpace})
		if opt != nil && opt.Storage == st.Name {
			if dst.store != nil || need > st.FreeSpace {
				return info, dst, errors.New("Datastore nicht eindeutig oder zu wenig freier Speicher")
			}
			dst = destination{ds, dc, f}
		}
	}
	if len(info.Storages) == 0 || opt != nil && dst.store == nil {
		return info, dst, errors.New("kein passender VMFS- oder NFS-Datastore verfügbar")
	}
	if opt != nil {
		vms, err := s.vms(ctx)
		if err != nil {
			return info, dst, err
		}
		for _, vm := range vms {
			if strings.EqualFold(vm.Name, opt.Name) {
				return info, dst, fmt.Errorf("VM %s existiert bereits", opt.Name)
			}
		}
	}
	return info, dst, nil
}

func (t *Target) connect(ctx context.Context) (*session_, error) {
	u, err := soap.ParseURL(t.Host.Conn.Host)
	pin, e := hex.DecodeString(NormThumbprint(t.Host.Conn.Thumbprint))
	if err != nil || u == nil || u.Scheme != "https" || strings.Contains(t.Host.Conn.Host, "@") || u.Host == "" || e != nil || len(pin) != 32 || t.ID == "" {
		return nil, errors.New("ESXi benötigt HTTPS und einen bestätigten SHA-256-Fingerabdruck")
	}
	s, err := t.Host.login(ctx)
	if err != nil {
		return nil, err
	}
	// Never follow redirects with disk contents.
	s.c.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return s, nil
}

func (t *Target) preflight() (string, int64, error) {
	exe, err := exec.LookPath("qemu-img")
	if err != nil || !filepath.IsAbs(exe) {
		return "", 0, errors.New("qemu-img fehlt im Dienstpfad des ESXi-Proxys")
	}
	if !filepath.IsAbs(t.StagingDir) {
		return "", 0, errors.New("absolutes Arbeitsverzeichnis des Proxys erforderlich")
	}
	// On Linux the configuration lives in /etc, so a newly installed
	// proxy may not yet have a state directory under /var/lib.
	if err := os.MkdirAll(t.StagingDir, 0700); err != nil {
		return "", 0, err
	}
	free, err := freeBytes(t.StagingDir)
	return exe, free, err
}

func (t *Target) Info(ctx context.Context) (hyperv.TargetInfo, error) {
	_, free, err := t.preflight()
	if err != nil {
		return hyperv.TargetInfo{}, err
	}
	s, err := t.connect(ctx)
	if err != nil {
		return hyperv.TargetInfo{}, err
	}
	defer s.logout()
	info, _, err := t.inspect(ctx, s, nil, 0)
	info.StagingFree = free
	return info, err
}

func (t *Target) Create(ctx context.Context, vm hyperv.VM, opt hyperv.RestoreOptions, logf func(string, ...any)) (hyperv.Build, error) {
	if err := hyperv.ValidateESXiCopy(opt, t.ID); err != nil {
		return nil, err
	}
	if vm.CPUs < 1 || vm.CPUs > 128 || vm.MemoryStartup < 4<<20 || vm.MemoryStartup > 6<<40 || vm.MemoryStartup%(4<<20) != 0 || vm.Generation < 1 || vm.Generation > 2 {
		return nil, errors.New("VM benötigt 1–128 CPUs, RAM in 4-MiB-Schritten und BIOS oder UEFI")
	}
	if len(vm.Disks) == 0 || len(vm.Disks) > 15 {
		return nil, errors.New("ESXi-Import unterstützt 1–15 virtuelle Platten")
	}
	var total, largest int64
	disks := hyperv.SortDisks(vm.Disks)
	b := &build{target: t, vm: vm, opt: opt, logf: logf}
	if b.logf == nil {
		b.logf = func(string, ...any) {}
	}
	if vm.TPM || vm.SecureBoot {
		b.logf("TPM und Secure-Boot-Einstellungen werden nicht übertragen. Wiederherstellungsschlüssel vor dem Start bereithalten.")
	}
	seen := map[string]bool{}
	for i, d := range disks {
		if d.Path == "" || seen[d.Path] || d.Size <= 0 || d.Size > 62<<40 || d.Size%1024 != 0 {
			return nil, errors.New("Plattenliste oder Plattengröße im Backup ungültig")
		}
		seen[d.Path] = true
		total += d.Size
		largest = max(largest, d.Size)
		b.disks = append(b.disks, stagedDisk{source: d, name: fmt.Sprintf("disk-%02d.vmdk", i)})
	}
	exe, free, err := t.preflight()
	if err != nil {
		return nil, err
	}
	// The raw files are converted and discarded one at a time.
	need := total + largest + total/20 + (64 << 20)
	if free < need {
		return nil, fmt.Errorf("Proxy benötigt mindestens %d MiB freien Arbeitsbereich", (need+(1<<20)-1)>>20)
	}
	b.exe = exe
	b.total = total
	s, err := t.connect(ctx)
	if err != nil {
		return nil, err
	}
	defer s.logout()
	if _, _, err = t.inspect(ctx, s, &opt, total); err != nil {
		return nil, err
	}
	b.dir, err = os.MkdirTemp(t.StagingDir, "esxi-restore-")
	if err != nil {
		return nil, err
	}
	return b, nil
}
