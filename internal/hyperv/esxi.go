package hyperv

import (
	"errors"
	"regexp"
	"strings"
)

var esxiName = regexp.MustCompile(`^[[:alnum:]][[:alnum:]_. -]{0,78}[[:alnum:]_-]$|^[[:alnum:]]$`)

// ValidateESXiCopy is shared by the queue and proxy. An old dialog or queued
// restore must not follow the agent ID to a newly configured host.
func ValidateESXiCopy(opt RestoreOptions, id string) error {
	if id == "" || opt.TargetID != id {
		return errors.New("ESXi-Ziel geändert oder gesperrt. Bitte neu auswählen")
	}
	if !esxiName.MatchString(opt.Name) || strings.Contains(opt.Name, "..") {
		return errors.New("ESXi-Name ungültig. 1–80 Zeichen, mit Buchstabe oder Ziffer beginnen, nur A–Z, a–z, 0–9, Punkt, Leerzeichen, _ und -")
	}
	if opt.Storage == "" || opt.Network != "" || opt.Path != "" || opt.KeepMAC || opt.Start || opt.VMID != 0 || opt.Cluster != "" || opt.CSV != "" || opt.TestOnly || opt.RecoverySwitch != "" || opt.CPUs != 0 || opt.MemoryMiB != 0 || (opt.OSType != "" && opt.OSType != "linux" && opt.OSType != "windows") {
		return errors.New("ESXi benötigt einen Datastore und erlaubt nur ausgeschaltete Kopien ohne Netzwerkkarten")
	}
	return nil
}
