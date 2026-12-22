package fsx

import "testing"

func TestExcludeBelow(t *testing.T) {
	cases := []struct {
		root, abs string
		fold      bool
		want      string
		ok        bool
	}{
		{`D:\`, `D:\Bastion`, true, "Bastion/*", true},
		{`D:\`, `d:\Bastion\`, true, "Bastion/*", true},
		{`C:\`, `C:\BastionData\repo`, true, "BastionData/repo/*", true},
		{`C:\`, `D:\Bastion`, true, "", false},
		{`D:\`, `D:\`, true, "*", true},
		{`D:\Daten`, `D:\Datenbank`, true, "", false}, // prefix of a name, not a parent
		{`D:\Daten`, `D:\Daten\repo`, true, "repo/*", true},
		{"/", "/srv/bastion/repo", false, "srv/bastion/repo/*", true},
		{"/srv", "/srv/bastion", false, "bastion/*", true},
		{"/srv", "/Srv/bastion", false, "", false},
		{"/home", "/srv/bastion", false, "", false},
	}
	for _, c := range cases {
		got, ok := ExcludeBelow(c.root, c.abs, c.fold)
		if got != c.want || ok != c.ok {
			t.Errorf("ExcludeBelow(%q, %q) = %q, %v; erwartet %q, %v", c.root, c.abs, got, ok, c.want, c.ok)
		}
		if ok && got != "*" {
			// the pattern must leave out what lies below, not the directory itself
			dir := got[:len(got)-2]
			if !Excluded(dir+"/chunks/ab/cd", []string{got}, c.fold) || Excluded(dir, []string{got}, c.fold) {
				t.Errorf("Muster %q schließt nicht wie erwartet aus", got)
			}
		}
	}
}

func TestPatternBelow(t *testing.T) {
	for _, c := range []struct {
		root, pattern string
		fold          bool
		want          string
		ok            bool
	}{
		{`C:\`, `C:\Temp\*`, true, "Temp/*", true},
		{`D:\Daten`, `d:\daten\Abbild.iso`, true, "Abbild.iso", true},
		{`C:\`, `D:\Temp\*`, true, "", false},
		{"/", "/srv/cache/*", false, "srv/cache/*", true},
		{"/home", "/home/*", false, "*", true}, // a volume of its own
		{"/srv/daten", "temp/*", false, "", false},
		{"/", "temp/*", false, "", false},
	} {
		if got, ok := PatternBelow(c.root, c.pattern, c.fold); got != c.want || ok != c.ok {
			t.Errorf("PatternBelow(%q, %q) = %q, %v; erwartet %q, %v", c.root, c.pattern, got, ok, c.want, c.ok)
		}
	}
	if !Excluded("a[1].txt", []string{"a[1].txt"}, false) {
		t.Error("Name mit Klammern nicht erkannt")
	}
}

func TestAlwaysReadWindows(t *testing.T) {
	for rel, want := range map[string]bool{
		"Windows/System32/config/SOFTWARE":                          true,
		"Windows/System32/config/SOFTWARE.LOG2":                     true,
		"Windows/System32/config/TxR/{x}.TxR.0.regtrans-ms":         true,
		"Users/Max/NTUSER.DAT":                                      true,
		"Users/Max/ntuser.dat.LOG1":                                 true,
		"Users/Max/AppData/Local/Microsoft/Windows/UsrClass.dat":    true,
		"Windows/AppCompat/Programs/Amcache.hve":                    true,
		"Windows/ServiceProfiles/LocalService/NTUSER.DAT{a}.TM.blf": true,
		"Windows/System32/drivers/etc/hosts":                        false,
		"Users/Max/Documents/report.log":                            false,
		"Program Files/Bastion/bastion-agent.exe":                   false,
	} {
		if got := AlwaysReadWindows(rel); got != want {
			t.Errorf("AlwaysReadWindows(%q) = %v, erwartet %v", rel, got, want)
		}
	}
}
