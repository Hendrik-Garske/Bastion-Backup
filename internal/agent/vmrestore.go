package agent

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"path"
	"strings"
	"time"

	"bastion/internal/hyperv"
	"bastion/internal/layout"
	"bastion/internal/proto"
	"bastion/internal/proxmox"
	"bastion/internal/repo"
	"bastion/internal/transfer"
)

func (a *Agent) vmTarget() hyperv.Target {
	if a.cfg.VMTarget != nil {
		return a.cfg.VMTarget
	}
	if a.remote != nil {
		return nil
	} // Never write to the proxy itself.
	if t := hyperv.NewTarget(); t != nil {
		return t
	}
	if h := proxmox.New(); h != nil {
		return h
	}
	return nil
}

// restoreVM creates a VM from the VM volume of a backup: the settings come
// from vm.json, the blocks of each disk are written straight into a new
// virtual disk of the target. An ESXi proxy stages and verifies VMDKs locally.
func (a *Agent) restoreVM(ctx context.Context, rep *reporter, p proto.RestoreVMParams) (result proto.JobResult) {
	target := a.vmTarget()
	if target == nil {
		return proto.JobResult{Message: "Auf diesem Host ist kein VM-Ziel verfügbar"}
	}
	// the restore record is attached once the job (and its cleanup) succeeded
	var report *proto.RestoreReport
	defer func() {
		if result.Success && report != nil {
			result.Report = report
		}
	}()
	snap, err := a.c.Snapshot(ctx, p.SnapshotID)
	if err != nil {
		return proto.JobResult{Message: err.Error()}
	}
	if a.remote != nil && (snap.Kind != proto.KindVM || p.TestOnly) {
		return proto.JobResult{Message: "ESXi-Import erfordert eine VM-Sicherung"}
	}
	if p.TestOnly && p.GuestID == proto.ImageTest {
		if snap.Kind != "image" || p.RecoverySwitch == "" {
			return proto.JobResult{Message: "Systemabbild oder Rettungsnetz fehlt"}
		}
		var nonce [10]byte
		rand.Read(nonce[:])
		p.Name = fmt.Sprintf("btest-%x", nonce)
		p.CPUs, p.MemoryMiB = 2, 2048
		if snap.OS == "windows" {
			p.MemoryMiB = 4096
		}
	} else if p.TestOnly && snap.Kind != proto.KindVM {
		return proto.JobResult{Message: "Starttest erfordert ein VM-Backup"}
	}
	if snap.Kind == "image" {
		desc, guest, err := a.restoreImageVM(ctx, rep, target, snap, p.RestoreOptions)
		if err != nil {
			return proto.JobResult{Message: err.Error()}
		}
		kind := "hyperv"
		if info, err := target.Info(ctx); err == nil {
			kind = info.Kind
		}
		report = imageVMReport(guest, kind, p.Name, snap.Hostname)
		return proto.JobResult{Success: true, Message: desc}
	}
	var vol *repo.Volume
	for i := range snap.Volumes {
		if snap.Volumes[i].Key == p.Volume && (!p.TestOnly || (p.GuestID != "" && snap.Volumes[i].Root == p.GuestID)) {
			vol = &snap.Volumes[i]
		}
	}
	if vol == nil || vol.FS != "hyperv" {
		return proto.JobResult{Message: "VM " + p.Volume + " nicht im Backup"}
	}
	get := func(ctx context.Context, id repo.ID) ([]byte, error) { return a.c.GetChunk(ctx, id) }

	// 1. settings
	mw := &memWriter{files: map[string][]byte{}}
	if _, err := transfer.RestoreVolume(ctx, get, *vol, mw, []string{"vm.json"}, nil); err != nil {
		return proto.JobResult{Message: "vm.json lesen: " + err.Error()}
	}
	var meta VMMeta
	if err := json.Unmarshal(mw.files["vm.json"], &meta); err != nil {
		return proto.JobResult{Message: "vm.json im Backup nicht lesbar: " + err.Error()}
	}
	if p.Name == "" {
		p.Name = meta.VM.Name + "-restore"
	}
	byFile := map[string]hyperv.Disk{}
	for _, d := range meta.VM.Disks {
		if f, ok := meta.Files[d.Path]; ok {
			byFile["disks/"+f] = d
		}
	}

	if p.TestOnly {
		if len(byFile) != len(meta.VM.Disks) || len(byFile) == 0 {
			return proto.JobResult{Message: "Plattenliste des VM-Backups unvollständig"}
		}
		var nonce [10]byte
		rand.Read(nonce[:])
		p.RestoreOptions = hyperv.RestoreOptions{TestOnly: true, Name: fmt.Sprintf("btest-%x", nonce), Storage: p.Storage}
		meta.VM.NICs = nil
		meta.VM.DynamicMemory = false
		meta.VM.Agent = "enabled=1"
		rep.Log("Isolierter Starttest für %s aus %s, ohne Netzwerkkarten", p.Volume, snap.ID)
	}
	// 2. VM and disks
	rep.Log("Lege VM %s an (aus %s von %s, %s)", p.Name, meta.VM.Name, meta.Host, meta.Time.Local().Format("02.01.2006 15:04"))
	build, err := target.Create(ctx, meta.VM, p.RestoreOptions, rep.Log)
	if err != nil {
		return proto.JobResult{Message: err.Error()}
	}
	ok := false
	defer func() {
		if p.TestOnly {
			cleanup, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
			defer cancel()
			if probe, supported := build.(hyperv.BootProbe); supported {
				if err := probe.RemoveTest(cleanup); err != nil {
					result.Success = false
					result.Message += fmt.Sprintf(" · Bereinigung fehlgeschlagen, Test-VM %s prüfen: %v", p.Name, err)
					rep.Log("%s", result.Message)
				} else {
					rep.Log("Test-VM %s und ihre Testplatten entfernt", p.Name)
					result.Message += " · Testkopie entfernt"
				}
			} else {
				build.Abort(cleanup)
			}
			return
		}
		if !ok {
			rep.Log("Räume die halb angelegte VM wieder ab")
			actx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
			build.Abort(actx)
			cancel()
		}
	}()
	dw := &diskWriter{ctx: ctx, build: build, disks: byFile, progress: func(read int64) {
		rep.Set(func(pr *proto.Progress) {
			pr.Bytes, pr.Total = read, vol.Bytes
			if vol.Bytes > 0 {
				pr.Percent = min(99, float64(read)*100/float64(vol.Bytes))
			}
		})
	}}
	st, err := transfer.RestoreVolume(ctx, get, *vol, dw, []string{"disks"}, func(s transfer.RestoreStats) {
		rep.Set(func(pr *proto.Progress) {
			pr.Files, pr.Bytes, pr.Total = s.Files, s.Bytes, vol.Bytes
			if vol.Bytes > 0 {
				pr.Percent = min(99, float64(s.Bytes)*100/float64(vol.Bytes))
			}
		})
	})
	if err == nil && len(st.Errors) > 0 {
		err = errors.New(strings.Join(st.Errors, "; "))
	}
	if err != nil {
		return proto.JobResult{Message: err.Error()}
	}
	if dw.count == 0 {
		return proto.JobResult{Message: "Im Backup dieser VM ist keine Platte"}
	}

	if p.TestOnly && dw.count != len(byFile) {
		return proto.JobResult{Message: "Nicht alle gesicherten Platten wiederhergestellt"}
	}
	// 3. finish
	desc, err := build.Finish(ctx)
	if err != nil {
		return proto.JobResult{Message: err.Error()}
	}
	kind := "hyperv"
	if a.remote != nil {
		kind = "vmware"
	} else if info, err := target.Info(ctx); err == nil {
		kind = info.Kind
	}
	created := meta.VM
	created.Name = p.Name
	var destination *proto.RestoreHost
	if a.remote != nil {
		destination = &proto.RestoreHost{Name: a.remote.Name, Kind: "VMware ESXi", Environment: a.about}
		created.Machine, created.CPU = "", ""
		created.Disks = hyperv.SortDisks(created.Disks)
		for i := range created.Disks {
			created.Disks[i].Slot = ""
			created.Disks[i].Path = fmt.Sprintf("Platte %d", i+1)
		}
	} else {
		destination = hostRecord(kind)
	}
	report = &proto.RestoreReport{Software: "Bastion-Agent " + proto.Version, Target: desc, Items: []string{"VM " + meta.VM.Name},
		Bytes: dw.written, Hardware: vmHW(created, kind), Host: destination,
		Source: vmSource(meta.VM, meta.Host, snap)}
	if p.TestOnly {
		probe, available := build.(hyperv.BootProbe)
		if !available {
			return proto.JobResult{Message: "Kein Starttest auf diesem Ziel möglich"}
		}
		rep.Log("%s · %d Platten wiederhergestellt", desc, dw.count)
		return confirmBoot(ctx, rep, probe, p.Volume)
	}
	ok = true
	msg := fmt.Sprintf("%s: %d Platte(n), %s gelesen, %s geschrieben", desc, dw.count, layout.Human(st.Bytes), layout.Human(dw.written))
	if p.Network == "" && len(meta.VM.NICs) > 0 {
		msg += "; Netzwerkkarten ohne Verbindung"
	}
	return proto.JobResult{Success: true, Message: msg}
}

// memWriter keeps small files (vm.json) in memory.
type memWriter struct{ files map[string][]byte }

func (w *memWriter) Write(n *repo.Node, content io.Reader) error {
	if n.Type != repo.TypeFile || content == nil {
		return nil
	}
	b, err := io.ReadAll(io.LimitReader(content, 16<<20))
	w.files[n.Path] = b
	return err
}
func (w *memWriter) Finish() error { return nil }

// diskWriter writes each disk file of the backup into a new virtual disk.
type diskWriter struct {
	ctx     context.Context
	build   hyperv.Build
	disks   map[string]hyperv.Disk
	count   int
	written int64
	// read: bytes of the disks read so far; progress is told about it
	// during a disk too, as a disk is one large file
	read     int64
	progress func(read int64)
}

// countReader reports the bytes read through it at most once a second.
type countReader struct {
	r    io.Reader
	n    int64
	last time.Time
	f    func(int64)
}

func (c *countReader) Read(p []byte) (int, error) {
	n, err := c.r.Read(p)
	c.n += int64(n)
	if c.f != nil && time.Since(c.last) > time.Second {
		c.last = time.Now()
		c.f(c.n)
	}
	return n, err
}

func (w *diskWriter) Write(n *repo.Node, content io.Reader) error {
	if n.Type != repo.TypeFile {
		return nil
	}
	d, ok := w.disks[n.Path]
	if !ok {
		if content != nil {
			io.Copy(io.Discard, content)
		}
		return nil
	}
	if d.Size == 0 || d.Size < n.Size {
		d.Size = n.Size
	}
	disk, err := w.build.Disk(w.ctx, d, n.Size)
	if err != nil {
		return err
	}
	var written int64
	if content != nil {
		cr := &countReader{r: content, last: time.Now()}
		if w.progress != nil {
			base := w.read
			cr.f = func(n int64) { w.progress(base + n) }
		}
		written, err = copyBlocks(disk, cr, disk.ZeroFilled())
		w.read += cr.n
	}
	if e := disk.Close(); err == nil {
		err = e
	}
	if err != nil {
		return fmt.Errorf("%s: %w", path.Base(n.Path), err)
	}
	w.count++
	w.written += written
	return nil
}
func (w *diskWriter) Finish() error { return nil }

var zeroBlock = make([]byte, vmBlockSize)

// copyBlocks writes r to w in blocks of vmBlockSize. With skipZero, blocks
// of zeros are left out: on a new dynamic or thin disk they read as zeros
// anyway, and an unused area costs no space. It returns the bytes written.
func copyBlocks(w io.WriterAt, r io.Reader, skipZero bool) (int64, error) {
	buf := make([]byte, vmBlockSize)
	var off, written int64
	for {
		n, err := io.ReadFull(r, buf)
		if n > 0 {
			if !skipZero || !bytes.Equal(buf[:n], zeroBlock[:n]) {
				if _, err := w.WriteAt(buf[:n], off); err != nil {
					return written, err
				}
				written += int64(n)
			}
			off += int64(n)
		}
		if err == io.EOF || err == io.ErrUnexpectedEOF {
			return written, nil
		}
		if err != nil {
			return written, err
		}
	}
}

func confirmBoot(ctx context.Context, rep *reporter, probe hyperv.BootProbe, name string) proto.JobResult {
	rep.Set(func(pr *proto.Progress) {
		pr.Percent = 99
		pr.Message = "Isolierter Start · warte bis zu 5 Minuten auf Gast-Rückmeldung"
	})
	check, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	started := time.Now()
	if err := probe.CheckBoot(check); err != nil {
		return proto.JobResult{Message: fmt.Sprintf("%s · Start nicht bestätigt: %v", name, err)}
	}
	msg := fmt.Sprintf("%s · Gastbetriebssystem hat nach %s geantwortet", name, time.Since(started).Round(time.Second))
	rep.Log("%s", msg)
	return proto.JobResult{Success: true, Message: msg}
}
