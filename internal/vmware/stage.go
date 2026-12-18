package vmware

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"

	"bastion/internal/hyperv"
)

type build struct {
	target   *Target
	vm       hyperv.VM
	opt      hyperv.RestoreOptions
	logf     func(string, ...any)
	exe, dir string
	disks    []stagedDisk // always boot order, regardless of archive order
	total    int64
	active   *rawDisk
}

type stagedDisk struct {
	source hyperv.Disk
	name   string
	size   int64 // bytes after a successful conversion and comparison
}

type rawDisk struct {
	ctx    context.Context
	build  *build
	staged *stagedDisk
	file   *os.File
	pos    int64
}

func (b *build) Disk(ctx context.Context, d hyperv.Disk, size int64) (hyperv.DiskWriter, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if b.dir == "" || b.active != nil {
		return nil, errors.New("ungültige Reihenfolge beim ESXi-Import")
	}
	for i := range b.disks {
		v := &b.disks[i]
		if v.source.Path != d.Path {
			continue
		}
		if v.size != 0 || v.source.Size != size {
			return nil, errors.New("Platte doppelt oder Größe im Backup abweichend")
		}
		// Neither guest names nor backup paths are used for local file names.
		f, err := os.OpenFile(filepath.Join(b.dir, "current.raw"), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if err != nil {
			return nil, err
		}
		if err = f.Truncate(size); err != nil {
			f.Close()
			return nil, err
		}
		b.active = &rawDisk{ctx: ctx, build: b, staged: v, file: f}
		return b.active, nil
	}
	return nil, errors.New("Platte fehlt in vm.json")
}

// Require a continuous stream including zero ranges, so short input is
// distinguishable from a sparse tail before conversion.
func (r *rawDisk) ZeroFilled() bool { return false }

var zeros = make([]byte, 1<<20)

func (r *rawDisk) WriteAt(p []byte, off int64) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	if r.file == nil || off != r.pos || int64(len(p)) > r.staged.source.Size-off {
		return 0, errors.New("ungültiger Plattenbereich")
	}
	if len(p) <= len(zeros) && bytes.Equal(p, zeros[:len(p)]) {
		r.pos += int64(len(p))
		return len(p), nil
	}
	n, err := r.file.WriteAt(p, off)
	r.pos += int64(n)
	return n, err
}

func (r *rawDisk) Close() error {
	if r.file == nil {
		return os.ErrClosed
	}
	b := r.build
	raw := r.file.Name()
	err := r.file.Close()
	r.file, b.active = nil, nil
	if err != nil {
		return err
	}
	if r.pos != r.staged.source.Size {
		return io.ErrUnexpectedEOF
	}
	out := filepath.Join(b.dir, r.staged.name)
	b.logf("Konvertiere und prüfe %s auf dem Proxy (%d MiB)", r.staged.name, r.pos>>20)
	for _, args := range [][]string{
		{"convert", "-f", "raw", "-O", "vmdk", "-o", "subformat=streamOptimized", raw, out},
		{"compare", "-f", "raw", "-F", "vmdk", raw, out},
	} {
		cmd := exec.CommandContext(r.ctx, b.exe, args...)
		cmd.Dir = b.dir
		if err := cmd.Run(); err != nil {
			if r.ctx.Err() != nil {
				return r.ctx.Err()
			}
			return fmt.Errorf("qemu-img %s für %s fehlgeschlagen: %w", args[0], r.staged.name, err)
		}
	}
	if err := os.Remove(raw); err != nil {
		return err
	}
	st, err := os.Stat(out)
	if err != nil {
		return err
	}
	if st.Size() <= 0 {
		return errors.New("leere VMDK")
	}
	r.staged.size = st.Size()
	return nil
}

func (b *build) Finish(ctx context.Context) (string, error) {
	if b.dir == "" || b.active != nil {
		return "", errors.New("ESXi-Import nicht bereit")
	}
	for _, d := range b.disks {
		if d.size == 0 {
			return "", errors.New("nicht alle Platten sind geprüft")
		}
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	s, err := b.target.connect(ctx)
	if err != nil {
		return "", err
	}
	defer s.logout()
	_, dst, err := b.target.inspect(ctx, s, &b.opt, b.total)
	if err != nil {
		return "", err
	}
	if err = b.importVM(ctx, s, dst); err != nil {
		return "", err
	}
	b.Abort(ctx) // only the local staging area remains
	return fmt.Sprintf("VM %s auf ESXi %s, Datastore %s · ausgeschaltet, ohne Netzwerkkarten", b.opt.Name, b.target.Host.Conn.Host, b.opt.Storage), nil
}

func (b *build) Abort(context.Context) {
	if b.active != nil {
		b.active.file.Close()
		b.active.file = nil
		b.active = nil
	}
	if b.dir != "" {
		if err := os.RemoveAll(b.dir); err != nil {
			b.logf("Arbeitsverzeichnis auf dem Proxy manuell entfernen: %v", err)
			return
		}
		b.dir = ""
	}
}
