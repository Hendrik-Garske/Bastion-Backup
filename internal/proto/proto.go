// Package proto holds the types exchanged between agent and server.
package proto

import (
	"encoding/json"
	"time"

	"bastion/internal/hwinfo"
	"bastion/internal/hyperv"
	"bastion/internal/layout"
	"bastion/internal/platform"
	"bastion/internal/repo"
)

// Version of server and agent. Set at build time with
// -ldflags "-X bastion/internal/proto.Version=1.2.3".
var Version = "0.1.0"

type EnrollRequest struct {
	Token    string   `json:"token"`
	Hostname string   `json:"hostname"`
	OS       string   `json:"os"`
	Arch     string   `json:"arch"`
	Version  string   `json:"version"`
	IPs      []string `json:"ips"`
	MACs     []string `json:"macs"`
}

type EnrollResponse struct {
	AgentID    string `json:"agent_id"`
	Secret     string `json:"secret"`
	SigningKey string `json:"signing_key"` // base64 ed25519 public key for updates
}

// AgentInfo is sent with every poll.
type AgentInfo struct {
	Hostname  string          `json:"hostname"`
	OS        string          `json:"os"`
	OSVersion string          `json:"os_version"`
	Arch      string          `json:"arch"`
	Version   string          `json:"version"`
	IPs       []string        `json:"ips"`
	MACs      []string        `json:"macs"`
	Layout    *layout.Machine `json:"layout,omitempty"`
	// MachineID identifies the hardware (SMBIOS UUID and serial number),
	// sent with every poll: a different machine with the same agent
	// identity is a clone (restored image, copied VM) or new hardware.
	MachineID string `json:"machine_id,omitempty"`
	// Restored is set once on the first start of a system written by an
	// image restore (note left by the rescue system).
	Restored *RestoredMarker `json:"restored,omitempty"`
	// Hardware is sent together with Layout (every few hours) and on start.
	Hardware   *Hardware `json:"hardware,omitempty"`
	RunningJob int64     `json:"running_job,omitempty"`
	// Lists: this agent answers ListRequest.
	Lists bool `json:"lists,omitempty"`
	// VMs are the virtual machines of a Hyper-V host. Sent every few
	// minutes, not with every poll: nil means "unchanged", an empty list
	// means the host has no VMs (any more).
	VMs *[]hyperv.VM `json:"vms,omitempty"`
	// VMTarget: this host can create VMs from a backup (Hyper-V or Proxmox
	// VE). Sent together with VMs; nil means unchanged.
	VMTarget *hyperv.TargetInfo `json:"vm_target,omitempty"`
}

// Job types.
const (
	JobBackup       = "backup"
	JobRestoreFiles = "restore_files"
	JobRestoreImage = "restore_image"
	JobRestoreVM    = "restore_vm"
	// JobIdentity is no stored job: the poll answer that gives a cloned
	// machine its own identity (IdentityParams).
	JobIdentity  = "identity"
	JobBootTest  = "test_vm"
	JobUpdate    = "update"
	JobUninstall = "uninstall"
	JobImport    = "import_image"
)

// ImportParams: a Windows agent reads disk images converted from another
// backup product (Acronis .tibx → VHDX) and stores them as an image backup
// of TargetAgent with the time of the original backup.
type ImportParams struct {
	Files       []string `json:"files,omitempty"`
	TargetAgent string   `json:"target_agent"`
	Time        int64    `json:"time"`   // 0: the time the archive names
	Source      string   `json:"source"` // e.g. "Acronis"
	// Archive is an Acronis archive (.tibx/.tib), read through the Acronis
	// agent on the reading machine. The passwords are removed from the
	// stored job when it ends.
	Archive         string `json:"archive,omitempty"`
	ShareUser       string `json:"share_user,omitempty"`
	SharePassword   string `json:"share_password,omitempty"`
	ArchivePassword string `json:"archive_password,omitempty"`
	BackupID        string `json:"backup_id,omitempty"` // "" = the newest backup
	SourceID        int64  `json:"source_id,omitempty"` // Acronis source the credentials come from
	// ThenVM is read by the server only: once the import succeeded, the
	// backup is restored as a new VM on this Hyper-V or Proxmox host.
	ThenVM *ImportVM `json:"then_vm,omitempty"`
}

// ImportVM is the VM restore that follows an import.
type ImportVM struct {
	AgentID string `json:"agent_id"`
	hyperv.RestoreOptions
}

// JobAcronisScan searches an Acronis backup location (with all its
// subfolders) for archives and lists their backups.
const JobAcronisScan = "acronis_scan"

// JobVMwareAttach hands a VMware ESXi host to an agent that backs it up as
// a proxy: the host gets its own identity at the server (AgentID, Secret),
// under which the proxy polls for its jobs. The server stores only the
// agent ID with the job; secret and password are added when it is handed
// out.
const JobVMwareAttach = "vmware_attach"

// JobVMwareDetach makes the proxy forget a VMware host.
const JobVMwareDetach = "vmware_detach"

type VMwareAttachParams struct {
	AgentID    string `json:"agent_id"`
	Secret     string `json:"secret,omitempty"`
	Name       string `json:"name,omitempty"`
	Host       string `json:"host,omitempty"`
	User       string `json:"user,omitempty"`
	Password   string `json:"password,omitempty"`
	Thumbprint string `json:"thumbprint,omitempty"`
}

// VMwareInfo is what the proxy found out when it connected to the host.
type VMwareInfo struct {
	About      string `json:"about"`
	Thumbprint string `json:"thumbprint"`
}

// AcronisScanParams: the server adds the credentials of the source when it
// hands the job out; they are never stored with the job.
type AcronisScanParams struct {
	SourceID        int64  `json:"source_id"`
	Path            string `json:"path"`
	ShareUser       string `json:"share_user,omitempty"`
	SharePassword   string `json:"share_password,omitempty"`
	ArchivePassword string `json:"archive_password,omitempty"`
}

// The catalog types live with the code that reads Acronis archives.
type (
	AcronisCatalog = platform.AcronisCatalog
	AcronisArchive = platform.AcronisArchiveInfo
	AcronisBackup  = platform.AcronisBackupInfo
	AcronisVolume  = platform.AcronisVolumeInfo
)

// ImageTest identifies an isolated boot of a machine image.
const ImageTest = "@image"

// KindVM backs up the virtual machines of a Hyper-V host. Each VM becomes
// one volume of the snapshot: vm.json with its settings and one raw file
// per virtual disk under disks/.
const KindVM = "vm"

type Job struct {
	ID     int64           `json:"id"`
	Type   string          `json:"type"`
	Params json.RawMessage `json:"params"`
	// List is set instead of a job: the server asks for a folder's content.
	List *ListRequest `json:"list,omitempty"`
}

// ListRequest asks an agent what a folder contains, for the file explorer
// of the plan editor. "" stands for the drives (Windows) or / (Linux).
type ListRequest struct {
	Token string `json:"token"`
	Path  string `json:"path"`
}

type ListEntry struct {
	Name string `json:"name"`
	Path string `json:"path"`
	Dir  bool   `json:"dir,omitempty"`
	Size int64  `json:"size,omitempty"`
}

type ListReply struct {
	Path    string      `json:"path"`
	Parent  string      `json:"parent"`
	Entries []ListEntry `json:"entries"`
	Total   int         `json:"total"` // more than len(Entries) in huge folders
	Error   string      `json:"error,omitempty"`
}

type BackupParams struct {
	PlanID   int64    `json:"plan_id"`
	Kind     string   `json:"kind"`            // image | files | vm
	Paths    []string `json:"paths,omitempty"` // kind=files: folders; kind=vm: VM names (empty = all)
	Excludes []string `json:"excludes,omitempty"`
	// SkipVolumes: kind=image: volumes (C:, /home) left out of the image.
	// Volumes the system needs to start are backed up anyway.
	SkipVolumes []string `json:"skip_volumes,omitempty"`
	// ExcludePaths are absolute paths on the machine that are left out
	// with everything below them. The server sets it for the agent on its
	// own machine, so it does not back up its repositories into themselves.
	ExcludePaths  []string `json:"exclude_paths,omitempty"`
	Parent        string   `json:"parent,omitempty"` // previous snapshot for incremental reading
	BandwidthKBps int      `json:"bandwidth_kbps,omitempty"`
	UseSnapshot   bool     `json:"use_snapshot"`
}

type RestoreFilesParams struct {
	SnapshotID string   `json:"snapshot_id"`
	Volume     string   `json:"volume"`
	Paths      []string `json:"paths"`               // relative paths inside the volume; empty = all
	Target     string   `json:"target,omitempty"`    // empty = original location
	Overwrite  string   `json:"overwrite,omitempty"` // always | never | rename
	// Format recreates the whole (data) volume before restoring it.
	Format bool `json:"format,omitempty"`
}

// RestoreVMParams selects a VM by volume, or the whole system image when Volume is empty.
type RestoreVMParams struct {
	RestoreMode string `json:"restore_mode,omitempty"`
	GuestID     string `json:"vm,omitempty"`
	SnapshotID  string `json:"snapshot_id"`
	Volume      string `json:"volume"`
	hyperv.RestoreOptions
}

// SpaceRequest: right before a backup reads data, the agent reports how
// much it is going to read, measured on the machine at that moment.
type SpaceRequest struct {
	Need int64 `json:"need"` // used bytes of the volumes to read
	Full bool  `json:"full"` // no previous backup: everything is new
}

// SpaceReply: Error ends the backup before it starts, Warning goes into
// the job log.
type SpaceReply struct {
	Error   string `json:"error,omitempty"`
	Warning string `json:"warning,omitempty"`
}

// ProgressReply tells the agent to cancel the running job.
type ProgressReply struct {
	Cancel bool         `json:"cancel"`
	List   *ListRequest `json:"list,omitempty"`
}

type RestoreImageParams struct {
	SnapshotID string `json:"snapshot_id"`
	Token      string `json:"token"`          // one-time restore token for the rescue environment
	Code       string `json:"code,omitempty"` // short code typed in on USB/PXE rescue media
	DiskNumber int    `json:"disk_number"`    // -1 = original system disk
	DelaySec   int    `json:"delay_sec"`      // warning before reboot
	Message    string `json:"message,omitempty"`
	// Volume: for a VM backup the VM whose disks the rescue system writes
	// onto the target disks, block for block.
	Volume string `json:"volume,omitempty"`
}

type UpdateParams struct {
	Version   string `json:"version"`
	Path      string `json:"path"` // download path on the server
	SHA256    string `json:"sha256"`
	Signature string `json:"signature"` // base64 ed25519 over the sha256 hex string
}

// Progress is reported while a job runs.
type Progress struct {
	Percent float64  `json:"percent"`
	Files   int64    `json:"files"`
	Bytes   int64    `json:"bytes"`
	Total   int64    `json:"total"`
	Message string   `json:"message,omitempty"`
	Log     []string `json:"log,omitempty"`
}

type JobResult struct {
	Success    bool     `json:"success"`
	Message    string   `json:"message"`
	SnapshotID string   `json:"snapshot_id,omitempty"`
	Log        []string `json:"log,omitempty"`
	// Waiting means the job continues after a reboot (image restore).
	Waiting bool `json:"waiting,omitempty"`
	// Report documents a successful restore: what was written, with which
	// software, onto which hardware.
	Report *RestoreReport `json:"report,omitempty"`
	// Catalog is the result of an Acronis scan.
	Catalog *AcronisCatalog `json:"catalog,omitempty"`
	// VMware: result of JobVMwareAttach
	VMware *VMwareInfo `json:"vmware,omitempty"`
}

// RestoredMarker is left by the rescue system in the restored system.
type RestoredMarker struct {
	JobID      int64  `json:"job_id"`
	SnapshotID string `json:"snapshot_id,omitempty"`
	Time       int64  `json:"time,omitempty"`
}

// IdentityParams: credentials of the new agent a clone becomes.
type IdentityParams struct {
	AgentID string `json:"agent_id"`
	Secret  string `json:"secret"`
	CloneOf string `json:"clone_of"`
	Reason  string `json:"reason"`
}

// FirstBoot is what the restored system reported when it started.
type FirstBoot struct {
	Time        int64     `json:"time"`
	AgentID     string    `json:"agent_id"`
	Hostname    string    `json:"hostname"`
	Software    string    `json:"software,omitempty"`
	Environment string    `json:"environment,omitempty"`
	Hardware    *Hardware `json:"hardware,omitempty"`
	// Guessed: no note of the rescue system (older media); the machine
	// was assigned because it appeared as a clone after the restore.
	Guessed bool `json:"guessed,omitempty"`
}

// Hardware describes a machine (see package hwinfo).
type (
	Hardware     = hwinfo.Hardware
	HardwareDisk = hwinfo.HardwareDisk
)

// RestoreReport is sent with the result of a successful restore and kept
// by the server as restore record.
type RestoreReport struct {
	Software    string    `json:"software"`              // Bastion component and version
	Environment string    `json:"environment,omitempty"` // operating system it ran in
	Target      string    `json:"target,omitempty"`      // folder, VM name, disk
	Items       []string  `json:"items,omitempty"`       // volumes, VMs or paths
	Files       int64     `json:"files,omitempty"`
	Bytes       int64     `json:"bytes,omitempty"`
	Hardware    *Hardware `json:"hardware,omitempty"`
	// Host is the hypervisor host a VM was restored onto.
	Host *RestoreHost `json:"host,omitempty"`
	// Source is the backed-up machine. Agents set it for VM backups (the VM
	// and its host); otherwise the server takes it from the backup.
	Source *RestoreSource `json:"source,omitempty"`
	// FirstBoot is added by the server when the restored system starts.
	FirstBoot *FirstBoot `json:"first_boot,omitempty"`
}

// RestoreSource describes the machine a backup was taken from.
type RestoreSource struct {
	Name        string    `json:"name"`
	Kind        string    `json:"kind,omitempty"` // "", Hyper-V-VM, Proxmox-VM
	Environment string    `json:"environment,omitempty"`
	Hardware    *Hardware `json:"hardware,omitempty"`
	// Host is the hypervisor host of a backed-up VM.
	Host *RestoreHost `json:"host,omitempty"`
	// Current: the hardware was read after the backup (older backups do
	// not contain it), it may have changed since.
	Current bool `json:"current,omitempty"`
}

type RestoreHost struct {
	Name        string    `json:"name"`
	Kind        string    `json:"kind"` // Hyper-V | Proxmox VE
	Software    string    `json:"software,omitempty"`
	Environment string    `json:"environment,omitempty"`
	Hardware    *Hardware `json:"hardware,omitempty"`
}

type MissingRequest struct {
	IDs []repo.ID `json:"ids"`
}

type MissingResponse struct {
	Missing []repo.ID `json:"missing"`
}

// GuestState relays the rescue result to the Hyper-V host.
type GuestState struct {
	Progress Progress   `json:"progress"`
	Result   *JobResult `json:"result,omitempty"`
}

// RestoreTicket is written to disk before booting the rescue environment,
// or fetched with a code from USB/PXE media.
type RestoreTicket struct {
	ImageVM bool `json:"image_vm,omitempty"`
	// Hypervisor of a new VM (ImageVM): "hyperv" or "proxmox". The rescue
	// system prepares the drivers of the restored system for it.
	Hypervisor  string `json:"hypervisor,omitempty"`
	Server      string `json:"server"`
	Fingerprint string `json:"fingerprint"`
	Token       string `json:"token"`
	JobID       int64  `json:"job_id"`
	SnapshotID  string `json:"snapshot_id"`
	DiskNumber  int    `json:"disk_number"`
	DiskSerial  string `json:"disk_serial,omitempty"`
	DiskSize    int64  `json:"disk_size,omitempty"`
	// Network is the IPv4 setup of the machine when the restore was
	// staged; the rescue system uses it when there is no DHCP.
	Network []NetConfig `json:"network,omitempty"`
}

// NetConfig is the IPv4 setup of one network adapter.
type NetConfig struct {
	MAC     string   `json:"mac"`
	DHCP    bool     `json:"dhcp"`
	IPs     []string `json:"ips"` // 192.168.1.20/24
	Gateway string   `json:"gateway,omitempty"`
	DNS     []string `json:"dns,omitempty"`
}

// RestoreInfo is returned to the rescue environment.
type RestoreInfo struct {
	JobID    int64          `json:"job_id"`
	Token    string         `json:"token"`
	Snapshot *repo.Snapshot `json:"snapshot"`
	Volume   string         `json:"volume,omitempty"` // VM backup: the VM to restore
}

// ServerTime lets the rescue system show times as the server does.
type ServerTime struct {
	Now   int64        `json:"now"`
	Zones []ZoneOffset `json:"zones"` // newest first
}

// ZoneOffset is the offset to UTC in seconds that applies from a time on.
type ZoneOffset struct {
	From   int64 `json:"from"`
	Offset int   `json:"offset"`
}

// ZoneOffsets returns the offsets of the ten years or so before t.
func ZoneOffsets(t time.Time) []ZoneOffset {
	var out []ZoneOffset
	for len(out) < 20 {
		start, _ := t.ZoneBounds()
		_, off := t.Zone()
		if start.IsZero() {
			return append(out, ZoneOffset{Offset: off})
		}
		out = append(out, ZoneOffset{From: start.Unix(), Offset: off})
		t = start.Add(-time.Second)
	}
	return out
}
