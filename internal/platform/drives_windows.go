package platform

import "golang.org/x/sys/windows"

// Drives returns the drives of fixed and removable disks (C:\, D:\).
func Drives() []string {
	mask, err := windows.GetLogicalDrives()
	if err != nil {
		return nil
	}
	var out []string
	for i := range 26 {
		root := string(rune('A'+i)) + `:\`
		if mask&(1<<i) == 0 {
			continue
		}
		switch windows.GetDriveType(windows.StringToUTF16Ptr(root)) {
		case windows.DRIVE_FIXED, windows.DRIVE_REMOVABLE:
			out = append(out, root)
		}
	}
	return out
}
