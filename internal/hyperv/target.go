package hyperv

import (
	"context"
	"fmt"
	"io"
	"sort"
	"strings"
)

// A Target is a hypervisor host on which a VM from a backup is created
// again: a Hyper-V host (package hyperv) or a Proxmox VE host (package
// proxmox) or an explicitly enabled ESXi proxy (package vmware).
//  1. Create checks the options and prepares the VM.
//  2. Disk creates each virtual disk empty and returns a writer for its raw
//     content, into which the blocks from the backup are written.
//  3. Finish attaches the disks, sets up firmware and network cards and
//     starts the VM if asked to. Abort removes everything created so far.
type Target interface {
	Info(ctx context.Context) (TargetInfo, error)
	Create(ctx context.Context, vm VM, opt RestoreOptions, logf func(string, ...any)) (Build, error)
}

// CSV identifies a shared volume independently of its mount point.
type CSV struct {
	ID   string `json:"id"`
	Path string `json:"path"`
	Free int64  `json:"free"`
}

// TargetInfo describes a target for the restore dialog.
type TargetInfo struct {
	TargetID      string    `json:"target_id,omitempty"` // ESXi: changes on each proxy configuration
	StagingFree   int64     `json:"staging_free,omitempty"`
	ImageBootTest bool      `json:"image_boot_test,omitempty"`
	BootTest      bool      `json:"boot_test,omitempty"`
	Cluster       string    `json:"cluster,omitempty"`
	CSVs          []CSV     `json:"csvs,omitempty"`
	ImageVM       bool      `json:"image_vm,omitempty"`
	ClusterError  string    `json:"cluster_error,omitempty"`
	Kind          string    `json:"kind"`               // hyperv | proxmox | vmware
	Switches      []string  `json:"switches,omitempty"` // hyperv: virtual switches
	Path          string    `json:"path,omitempty"`     // hyperv: default folder for new VMs
	Storages      []Storage `json:"storages,omitempty"` // proxmox: storages for VM disks
	Bridges       []string  `json:"bridges,omitempty"`  // proxmox: network bridges
}

type Storage struct {
	Name string `json:"name"`
	Type string `json:"type"`
	Free int64  `json:"free"`
}

// RestoreOptions are chosen in the restore dialog.
type RestoreOptions struct {
	TargetID       string `json:"target_id,omitempty"`
	TestOnly       bool   `json:"-"`
	Cluster        string `json:"cluster,omitempty"`
	CSV            string `json:"csv,omitempty"`
	RecoverySwitch string `json:"recovery_switch,omitempty"`
	CPUs           int    `json:"cpus,omitempty"`
	MemoryMiB      int    `json:"memory_mib,omitempty"`
	Name           string `json:"name"` // name of the new VM
	// Network: Hyper-V switch or Proxmox bridge for all network cards;
	// empty = cards without connection, so that the copy does not clash
	// with the original (same computer name and address).
	Network string `json:"network,omitempty"`
	Path    string `json:"path,omitempty"`    // hyperv: folder; empty = default of the host
	Storage string `json:"storage,omitempty"` // proxmox
	VMID    int    `json:"vmid,omitempty"`    // proxmox: 0 = next free ID
	// OSType decides the virtual hardware on Proxmox: Windows has no
	// VirtIO drivers after leaving Hyper-V, so disks go to SATA and
	// network cards are e1000. "" = guess from the Secure Boot template.
	OSType  string `json:"os_type,omitempty"` // windows | linux
	KeepMAC bool   `json:"keep_mac,omitempty"`
	Start   bool   `json:"start,omitempty"`
}

// Build is a VM being created.
type Build interface {
	// Disk creates the virtual disk for d with size bytes (the size of the
	// backed up disk) and opens its raw content.
	Disk(ctx context.Context, d Disk, size int64) (DiskWriter, error)
	// Finish creates the VM with the disks created before and returns a
	// short description of it.
	Finish(ctx context.Context) (string, error)
	// Abort removes what was created. It is safe after Finish failed.
	Abort(ctx context.Context)
}

// DiskWriter writes the raw content of a new virtual disk.
type DiskWriter interface {
	io.WriterAt
	io.Closer
	// ZeroFilled reports that unwritten ranges read as zeros, so blocks of
	// zeros need not be written (new dynamic VHDX, thin volume, sparse file).
	ZeroFilled() bool
}

// DiskBaseName returns a file name without extension for the new virtual
// disk of the original disk path: a Hyper-V path (C:\VMs\db.vhdx → db) or
// a Proxmox volume (local-lvm:vm-100-disk-1 → vm-100-disk-1,
// local:100/vm-100-disk-0.qcow2 → vm-100-disk-0).
func DiskBaseName(path string) string {
	base := path
	if i := strings.LastIndexAny(base, `\/:`); i >= 0 {
		base = base[i+1:]
	}
	if i := strings.LastIndex(base, "."); i > 0 {
		base = base[:i]
	}
	base = strings.Map(func(r rune) rune {
		if r < 32 || strings.ContainsRune(`<>:"/\|?*`, r) {
			return '_'
		}
		return r
	}, base)
	base = strings.Trim(base, " .")
	if base == "" {
		base = "disk"
	}
	return base
}

// BootDisksIDE returns the disks in boot order, placed for Hyper-V. A
// generation 1 VM boots only from IDE: when none of the disks is on IDE (a
// VM from Proxmox, whose disks are all listed on SCSI in boot order), the
// boot disk goes to IDE 0:0 and the others stay on SCSI.
func BootDisksIDE(vm VM) []Disk {
	disks := SortDisks(vm.Disks)
	if vm.Generation == 2 || len(disks) == 0 {
		return disks
	}
	for _, d := range disks {
		if strings.EqualFold(d.Controller, "IDE") {
			return disks
		}
	}
	disks[0].Controller, disks[0].ControllerNumber, disks[0].Location = "IDE", 0, 0
	for i := range disks[1:] {
		disks[i+1].Controller, disks[i+1].ControllerNumber, disks[i+1].Location = "SCSI", 0, i
	}
	return disks
}

// GuessOS returns "windows" or "linux" for a VM from Hyper-V.
func GuessOS(vm VM) string {
	if vm.OSType != "" { // backed up from Proxmox
		if strings.HasPrefix(vm.OSType, "win") || vm.OSType == "wxp" || vm.OSType == "w2k" {
			return "windows"
		}
		return "linux"
	}
	if vm.Generation == 2 && vm.SecureBoot && !strings.EqualFold(vm.SecureBootTemplate, "MicrosoftWindows") {
		return "linux"
	}
	if vm.Generation == 2 && strings.Contains(strings.ToLower(vm.SecureBootTemplate), "linux") {
		return "linux"
	}
	return "windows"
}

// SortDisks returns the disks in boot order: IDE before SCSI (generation
// 1 boots from IDE), then by controller and location. The first one is
// the boot disk.
func SortDisks(disks []Disk) []Disk {
	out := append([]Disk(nil), disks...)
	sort.SliceStable(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if ai, bi := strings.EqualFold(a.Controller, "IDE"), strings.EqualFold(b.Controller, "IDE"); ai != bi {
			return ai
		}
		if a.ControllerNumber != b.ControllerNumber {
			return a.ControllerNumber < b.ControllerNumber
		}
		return a.Location < b.Location
	})
	return out
}

// ---------- in memory, for tests ----------

// MemoryTarget records the VMs created on it.
type MemoryTarget struct {
	Kind string
	VMs  []*MemoryVM
	// Fail makes Finish fail (to test Abort).
	Fail error
}

type MemoryVM struct {
	VM       VM
	Opt      RestoreOptions
	Disks    map[string][]byte // by path of the original disk
	Finished bool
	Aborted  bool
}

func NewMemoryTarget(kind string) *MemoryTarget { return &MemoryTarget{Kind: kind} }

func (t *MemoryTarget) Info(ctx context.Context) (TargetInfo, error) {
	if t.Kind == "proxmox" {
		return TargetInfo{Kind: "proxmox", Storages: []Storage{{Name: "local-lvm", Type: "lvmthin", Free: 1 << 40}}, Bridges: []string{"vmbr0"}}, nil
	}
	return TargetInfo{Kind: "hyperv", Switches: []string{"extern"}, Path: `D:\Hyper-V`}, nil
}

func (t *MemoryTarget) Create(ctx context.Context, vm VM, opt RestoreOptions, logf func(string, ...any)) (Build, error) {
	for _, v := range t.VMs {
		if strings.EqualFold(v.Opt.Name, opt.Name) && !v.Aborted {
			return nil, fmt.Errorf("VM %s gibt es schon", opt.Name)
		}
	}
	m := &MemoryVM{VM: vm, Opt: opt, Disks: map[string][]byte{}}
	t.VMs = append(t.VMs, m)
	return &memBuild{t: t, m: m}, nil
}

type memBuild struct {
	t *MemoryTarget
	m *MemoryVM
}

func (b *memBuild) Disk(ctx context.Context, d Disk, size int64) (DiskWriter, error) {
	buf := make([]byte, size)
	b.m.Disks[d.Path] = buf
	return &memNewDisk{b: buf}, nil
}

func (b *memBuild) Finish(ctx context.Context) (string, error) {
	if b.t.Fail != nil {
		return "", b.t.Fail
	}
	b.m.Finished = true
	return "VM " + b.m.Opt.Name, nil
}

func (b *memBuild) Abort(ctx context.Context) { b.m.Aborted = true }

type memNewDisk struct{ b []byte }

func (d *memNewDisk) WriteAt(p []byte, off int64) (int, error) {
	if off < 0 || off+int64(len(p)) > int64(len(d.b)) {
		return 0, fmt.Errorf("Schreiben hinter das Ende der Platte (%d+%d > %d)", off, len(p), len(d.b))
	}
	return copy(d.b[off:], p), nil
}
func (d *memNewDisk) Close() error     { return nil }
func (d *memNewDisk) ZeroFilled() bool { return true }

// BootProbe is only implemented by targets that can confirm a guest OS
// heartbeat and remove the specific temporary VM after Finish.
type BootProbe interface {
	CheckBoot(context.Context) error
	RemoveTest(context.Context) error
}
