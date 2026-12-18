package vmware

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"bastion/internal/hyperv"

	"github.com/vmware/govmomi/ovf"
	"github.com/vmware/govmomi/vim25/soap"
	"github.com/vmware/govmomi/vim25/types"
)

// The OVF contains only numeric values and locally generated file names.
// EntityName travels separately in the SOAP request. No NIC, CD or external
// file reference is carried over from untrusted guest metadata.
func (b *build) descriptor() string {
	var xml strings.Builder
	xml.WriteString(`<?xml version="1.0" encoding="UTF-8"?>
<Envelope xmlns="http://schemas.dmtf.org/ovf/envelope/1"
 xmlns:ovf="http://schemas.dmtf.org/ovf/envelope/1"
 xmlns:rasd="http://schemas.dmtf.org/wbem/wscim/1/cim-schema/2/CIM_ResourceAllocationSettingData"
 xmlns:vssd="http://schemas.dmtf.org/wbem/wscim/1/cim-schema/2/CIM_VirtualSystemSettingData">
<References>`)
	for i, d := range b.disks {
		fmt.Fprintf(&xml, `<File ovf:href="%s" ovf:id="file%d" ovf:size="%d"/>`, d.name, i, d.size)
	}
	xml.WriteString(`</References><DiskSection><Info>Restored disks</Info>`)
	for i, d := range b.disks {
		fmt.Fprintf(&xml, `<Disk ovf:capacity="%d" ovf:capacityAllocationUnits="byte" ovf:diskId="disk%d" ovf:fileRef="file%d" ovf:format="http://www.vmware.com/interfaces/specifications/vmdk.html#streamOptimized"/>`, d.source.Size, i, i)
	}
	fmt.Fprintf(&xml, `</DiskSection>
<VirtualSystem ovf:id="recovery"><Info>Isolated recovery</Info>
<OperatingSystemSection ovf:id="1"><Info>Guest OS</Info></OperatingSystemSection>
<VirtualHardwareSection><Info>Hardware</Info>
<System><vssd:ElementName>Virtual hardware</vssd:ElementName><vssd:InstanceID>0</vssd:InstanceID><vssd:VirtualSystemIdentifier>recovery</vssd:VirtualSystemIdentifier><vssd:VirtualSystemType>vmx-13</vssd:VirtualSystemType></System>
<Item><rasd:ElementName>CPU</rasd:ElementName><rasd:InstanceID>1</rasd:InstanceID><rasd:ResourceType>3</rasd:ResourceType><rasd:VirtualQuantity>%d</rasd:VirtualQuantity></Item>
<Item><rasd:AllocationUnits>byte * 2^20</rasd:AllocationUnits><rasd:ElementName>Memory</rasd:ElementName><rasd:InstanceID>2</rasd:InstanceID><rasd:ResourceType>4</rasd:ResourceType><rasd:VirtualQuantity>%d</rasd:VirtualQuantity></Item>
<Item><rasd:Address>0</rasd:Address><rasd:ElementName>SCSI</rasd:ElementName><rasd:InstanceID>3</rasd:InstanceID><rasd:ResourceSubType>lsilogic</rasd:ResourceSubType><rasd:ResourceType>6</rasd:ResourceType></Item>`, b.vm.CPUs, b.vm.MemoryStartup>>20)
	for i := range b.disks {
		unit := i
		if unit >= 7 {
			unit++
		} // SCSI controller
		fmt.Fprintf(&xml, `<Item><rasd:AddressOnParent>%d</rasd:AddressOnParent><rasd:ElementName>Disk %d</rasd:ElementName><rasd:HostResource>ovf:/disk/disk%d</rasd:HostResource><rasd:InstanceID>%d</rasd:InstanceID><rasd:Parent>3</rasd:Parent><rasd:ResourceType>17</rasd:ResourceType></Item>`, unit, i, i, i+4)
	}
	xml.WriteString(`</VirtualHardwareSection></VirtualSystem></Envelope>`)
	return xml.String()
}

func sameEndpoint(host, upload *url.URL) bool {
	if upload == nil || upload.Scheme != "https" || upload.User != nil || !strings.EqualFold(host.Hostname(), upload.Hostname()) {
		return false
	}
	port := func(u *url.URL) string {
		if u.Port() == "" {
			return "443"
		}
		return u.Port()
	}
	return port(host) == port(upload)
}

func (b *build) importVM(ctx context.Context, s *session_, dst destination) (err error) {
	pool, err := dst.finder.DefaultResourcePool(ctx)
	if err != nil {
		return err
	}
	host, err := dst.finder.DefaultHostSystem(ctx)
	if err != nil {
		return err
	}
	folders, err := dst.dc.Folders(ctx)
	if err != nil {
		return err
	}
	res, err := ovf.NewManager(s.c).CreateImportSpec(ctx, b.descriptor(), pool, dst.store, &types.OvfCreateImportSpecParams{EntityName: b.opt.Name, DiskProvisioning: "thin"})
	if err != nil {
		return err
	}
	if len(res.Error) > 0 {
		return fmt.Errorf("ESXi lehnt den Import ab: %s", res.Error[0].LocalizedMessage)
	}
	for _, w := range res.Warning {
		b.logf("ESXi: %s", w.LocalizedMessage)
	}
	spec, ok := res.ImportSpec.(*types.VirtualMachineImportSpec)
	if !ok || spec.ConfigSpec.Name != b.opt.Name || len(res.FileItem) != len(b.disks) {
		return errors.New("unerwartete ESXi-Importspezifikation")
	}
	cfg := &spec.ConfigSpec
	cfg.Firmware = "bios"
	if b.vm.Generation == 2 {
		cfg.Firmware = "efi"
	}
	guest := b.opt.OSType
	if guest == "" {
		guest = hyperv.GuessOS(b.vm)
	}
	cfg.GuestId = "otherLinux64Guest"
	if guest == "windows" {
		cfg.GuestId = "windows9Server64Guest"
	}
	cfg.Annotation = "Bastion Backup · isolierte Wiederherstellung"
	count := 0
	for _, change := range cfg.DeviceChange {
		switch change.GetVirtualDeviceConfigSpec().Device.(type) {
		case types.BaseVirtualEthernetCard:
			return errors.New("ESXi-Import würde eine Netzwerkkarte anlegen")
		case *types.VirtualDisk:
			count++
		}
	}
	if count != len(b.disks) || int(cfg.NumCPUs) != b.vm.CPUs || cfg.MemoryMB != b.vm.MemoryStartup>>20 {
		return errors.New("Hardware im ESXi-Import stimmt nicht mit Sicherung überein")
	}
	files := map[string]int64{}
	for _, d := range b.disks {
		files[d.name] = d.size
	}
	devices := map[string]bool{}
	for i, item := range res.FileItem {
		size, ok := files[item.Path]
		if !ok || devices[item.DeviceId] || item.Create || item.DeviceId == "" || item.Size != 0 && item.Size != size {
			return errors.New("unerwartete Dateiliste für ESXi-Import")
		}
		devices[item.DeviceId] = true
		res.FileItem[i].Size = size
	}
	lease, err := pool.ImportVApp(ctx, spec, folders.VmFolder, host)
	if err != nil {
		return err
	}
	defer func() {
		if err != nil {
			cleanup, cancel := context.WithTimeout(context.Background(), time.Minute)
			defer cancel()
			if e := lease.Abort(cleanup, nil); e != nil {
				err = fmt.Errorf("%w · Importabbruch unbestätigt, VM %s auf ESXi prüfen", err, b.opt.Name)
			}
		}
	}()
	wait, cancel := context.WithTimeout(ctx, 5*time.Minute)
	info, err := lease.Wait(wait, res.FileItem)
	cancel()
	if err != nil {
		return err
	}
	if len(info.Items) != len(b.disks) {
		return errors.New("unvollständige ESXi-Uploadliste")
	}
	seen := map[string]bool{}
	for _, item := range info.Items {
		if !sameEndpoint(s.c.URL(), item.URL) || files[item.Path] != item.Size || item.Size <= 0 || seen[item.URL.String()] {
			return errors.New("unerwartetes Uploadziel für ESXi-Import")
		}
		seen[item.URL.String()] = true
		delete(files, item.Path)
	}
	// The SOAP control channel has a ten-minute request timeout. Use the
	// same pinned transport for disk streams but leave their lifetime to
	// the job context. The lease updater continues using the control channel.
	transfer := &soap.Client{Client: http.Client{Transport: s.c.Transport, Jar: s.c.Jar, CheckRedirect: s.c.CheckRedirect}}
	updater := lease.StartUpdater(ctx, info)
	defer updater.Done()
	for i, item := range info.Items {
		b.logf("Übertrage Platte %d von %d nach %s", i+1, len(info.Items), b.opt.Storage)
		f, e := os.Open(filepath.Join(b.dir, item.Path))
		if e != nil {
			return e
		}
		e = transfer.Upload(ctx, f, item.URL, &soap.Upload{Method: http.MethodPost,
			Type: "application/x-vnd.vmware-streamVmdk", ContentLength: item.Size, Progress: item})
		f.Close()
		if e != nil {
			// A transport error may contain a URL with the temporary lease token.
			if ctx.Err() != nil {
				return ctx.Err()
			}
			return fmt.Errorf("ESXi-Upload von %s fehlgeschlagen", item.Path)
		}
	}
	return lease.Complete(ctx)
}
