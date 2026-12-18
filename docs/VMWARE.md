# VMware ESXi sichern und VMs wiederherstellen

Auf einem ESXi-Host läuft kein Bastion-Agent. Ein vorhandener Agent im Netz (Windows
oder Linux) liest den Host über die vSphere-API und arbeitet als **Proxy**. Der Host
erscheint in Bastion als eigene Maschine mit seinen VMs, Plänen und Backups, wie ein
Hyper-V- oder Proxmox-Host.

## Einrichten

Maschinen → **VMware-Host**: Name, Adresse (ESXi oder vCenter), Benutzer, Passwort
und der lesende Agent.

- Das Passwort wird verschlüsselt gespeichert und nur dem Proxy mit dem Auftrag
  übergeben. In der Auftragstabelle steht nur die Kennung des Hosts.
- Der Proxy merkt sich beim ersten Verbinden das Zertifikat des Hosts (SHA-256).
  Wechselt es, bricht die Verbindung ab, bis es unter „Verbindung bearbeiten“ neu
  bestätigt wird.
- Der Host hat eine eigene Kennung beim Server. Der Proxy fragt unter dieser
  Kennung nach Aufträgen. Fällt der Proxy aus, ist der Host offline.
- Der Host braucht eine Lizenz mit freigeschalteter API. Mit der kostenlosen
  ESXi-Lizenz ist die API nur lesbar, dann gehen keine Snapshots. Die 60-Tage-Testlizenz
  nach der Installation genügt für Tests.
- Am besten wird ein Rechner nah am Host als Proxy gewählt, z. B. der künftige
  Hyper-V-Host. Er braucht HTTPS (Port 443) zum Host.

## Sichern

Backup-Art „VMs“ im Plan, oder „Jetzt sichern“ am Host oder an einer einzelnen VM.

- **Laufende VM:** VMware-Snapshot ohne Arbeitsspeicher. Laufen die VMware Tools,
  werden die Dateisysteme im Gast stillgelegt (Windows: VSS), das Backup ist dann
  **anwendungskonsistent**, sonst absturzkonsistent.
  ESXi gibt die Platten einer laufenden VM nicht direkt heraus, und ein einzelner
  Host kann keinen Snapshot exportieren. Deshalb legt Bastion für die Dauer des
  Lesens eine ausgeschaltete **Hilfs-VM** `bastion-helper-…` an. Sie bekommt die
  eingefrorenen Platten des Snapshots, ohne Kopie, und wird über NFC exportiert,
  komprimiert und nur mit den belegten Bereichen. Danach wird die Hilfs-VM nur
  abgemeldet, nie gelöscht, damit die Platten des Originals bleiben. Zuletzt wird
  der Snapshot gelöscht. Die Hilfs-VM nicht starten, sie erscheint in Bastion nicht
  als eigene VM.
  Bricht die Verbindung ab, fordert Bastion die Platte neu an und überspringt, was
  schon gelesen ist.
  Ist keine Hilfs-VM möglich, kopiert der Host jede Platte thin nach
  `[Datastore] bastion-tmp/` (wie `vmkfstools -i`), löscht den Snapshot und Bastion
  liest die Kopie. Dafür muss auf dem Datastore Platz sein (belegte Daten plus 5 %
  Reserve).
- **Ausgeschaltete VM:** Snapshot und direktes Lesen der Platten, ohne Kopie. Das
  ist der schnelle Weg für den letzten Lauf vor einem Umzug.
- **Changed Block Tracking** wird beim ersten Backup eingeschaltet. Gelesen werden
  nur die belegten Bereiche einer Platte.
- Nicht unterstützt: VMs mit eigenen Snapshots (vorher löschen), unabhängige Platten
  und physische RDMs (werden ausgelassen und im Backup vermerkt), vSAN und vVols.
- Reste eines abgebrochenen Backups (Hilfs-VMs, `bastion-*`-Snapshots und Kopien
  in `bastion-tmp`) werden vor dem nächsten Backup der VM entfernt.

## Isolierte Kopie auf ESXi (experimentell)

Ein direkt angebundener ESXi-Host kann VM-Sicherungen von Hyper-V, Proxmox VE
und VMware als neue VM aufnehmen. Die Funktion ist standardmäßig gesperrt.
Der bisherige Test mit ESXi 7.0.3 am Ende dieser Seite betrifft die Sicherung
und den Umzug nach Hyper-V. Für die Gegenrichtung liegt ein Test mit dem
ESXi-Simulator von govmomi vor. Die Abnahme mit echten Gästen steht aus.

### Ziel freigeben

1. Server und Proxy aktualisieren. Auf dem Proxy muss `qemu-img` im Suchpfad
   des Dienstes liegen. Unter Debian ist das Werkzeug im Paket `qemu-utils`
   enthalten. Auf Windows den Dienst nach der Änderung des Suchpfads neu starten.
   Nur einen vertrauenswürdigen und für den Dienst geschützten Pfad verwenden.
2. Unter **Plattformen** den Host direkt per HTTPS anbinden. Für die Kopie
   braucht das VMware-Konto zusätzlich die Berechtigung zum Import einer
   VM in den Ressourcenpool und zum Anlegen von Dateien im Datastore.
   vCenter, vSAN und vVols sind als Importziele ausgeschlossen.
3. Am Host **Verbindung bearbeiten** öffnen und den angezeigten SHA-256-Wert
   mit dem Hostzertifikat vergleichen. Nur bei Übereinstimmung die Option
   **Isolierte VM-Kopien** aktivieren. Nach einem Zertifikats- oder Adresswechsel
   ist eine neue Prüfung nötig. Bei jeder Änderung der Verbindung werden
   offene Zielauswahlen und wartende Importe ungültig.
4. Unter **Plattformen → Ziele für neue VMs** den Datastore prüfen. Fehlt der
   Host, im Agentprotokoll nach „VM-Ziel“ suchen. Auf dem Proxy muss neben
   Platz für alle virtuellen Platten zusätzlich Platz für die größte Rohplatte
   sowie 5 % und 64 MiB Reserve frei sein. Bastion prüft die volle logische
   Größe auch bei Thin Provisioning. Ein zweiter paralleler Import kann
   die verfügbare Kapazität verändern.

### Kopie prüfen

Unter **Alle VMs → Sicherungen** einen Stand wählen. Mit **Als neue VM** den
Host, einen freien VM-Namen, einen VMFS- oder NFS-Datastore und das Gastsystem
auswählen. Die neue VM bleibt ausgeschaltet und hat keine Netzwerkkarten.
„Test“ legt ebenfalls eine bleibende Kopie an. Er führt keinen Starttest aus.
Das Ersetzen einer VM, der Import von Systemabbildern und das Übernehmen
der MAC-Adressen sind für ESXi gesperrt.

Bastion überträgt CPU-Anzahl, statischen Startspeicher, BIOS oder UEFI und
1 bis 15 virtuelle Platten an einen LSI-Logic-SCSI-Controller. Das Gastbetriebssystem
braucht einen passenden Treiber. TPM-Schlüssel, Secure-Boot-Einstellungen,
Snapshot-Bäume, gerätespezifische Treiber und Netzwerkkonfiguration im
Hypervisor werden nicht übertragen. Für verschlüsselte Gäste muss der
Wiederherstellungsschlüssel vorliegen. Vor dem Verbinden einer Kopie die
Gastidentität, IP, den Namen und die Bastion-Anmeldung im Gast prüfen.

### Übertragung und Abbruch

Die Rohdaten liegen während der Konvertierung im Zustandsverzeichnis des
Proxys unter `esxi-restore-*`. Diesen Bereich vor fremdem Zugriff schützen
und für vertrauliche Sicherungen auf einem verschlüsselten Volume betreiben.
Bastion erzeugt [streamOptimized-VMDKs](https://www.qemu.org/docs/master/system/images.html)
und kontrolliert jede Platte mit [qemu-img compare](https://www.qemu.org/docs/master/tools/qemu-img.html).
Der Import verwendet [ImportVApp](https://developer.broadcom.com/xapis/vsphere-web-services-api/latest/vim.ResourcePool.html)
und eine [HTTP-NFC-Lease](https://developer.broadcom.com/xapis/vsphere-web-services-api/latest/vim.HttpNfcLease.html)
über HTTPS zum selben Host. Der Agent lehnt abweichende Uploadziele ab.

Beim Abbruch fordert der Agent das Verwerfen des Imports an und räumt das
lokale Arbeitsverzeichnis auf. Nach Ausfall des Proxys oder Verlust der
Verbindung beim Abschluss die VM, die Lease und das Verzeichnis manuell
prüfen. Bastion löscht keine VM anhand ihres Namens. Ein erfolgreicher
Import bestätigt die Übertragung. Die Startfähigkeit ist separat zu prüfen.

### Laborabnahme

Mit `qemu-img` im Suchpfad prüft
`go test -count=1 -v -run ESXi ./internal/vmware ./internal/server`
im Simulator unter anderem die Reihenfolge und den Inhalt zweier Platten,
einen fehlgeschlagenen Upload und die gesperrte Zielauswahl nach einem
Widerruf. Ohne das Werkzeug überspringt Go die Importtests.

- [ ] Je einen entbehrlichen BIOS- und UEFI-Gast mit bekannten Prüfdaten sichern.
- [ ] Von jeder Quellplattform eine isolierte VM in einen Test-Datastore importieren.
- [ ] Vor dem ersten Start Plattenreihenfolge, Controller, Firmware und fehlende
      Netzwerkkarten im ESXi-Inventar kontrollieren.
- [ ] Ohne Netzwerk starten. Gast, Dienste und Prüfsummen mit dem gewählten
      Sicherungsstand vergleichen. Das Original muss unverändert sein.
- [ ] Namenskonflikt, fehlende Rechte, vollen Datastore und Abbruch während
      des Uploads prüfen. Verbleibende Dateien und VMs im Labor kontrollieren.

## Umziehen nach Hyper-V

1. Die VM regelmäßig sichern, solange sie auf ESXi läuft.
2. Zum Umstellungszeitpunkt die VM im Gast herunterfahren und noch einmal sichern.
   Ausgeschaltet geht das schnell, und es ist der letzte Stand.
3. Backup → „Als neue VM“ auf dem Hyper-V-Host. UEFI-VMs werden Generation 2, BIOS-VMs
   Generation 1 (die Startplatte kommt an IDE 0:0). Mit „MAC-Adressen übernehmen“
   bekommt die VM über DHCP wieder dieselbe Adresse.
4. Nach dem Start die VMware Tools im Gast deinstallieren. Windows ab Server 2012 hat
   die Hyper-V-Treiber dabei.

Getestet mit ESXi 7.0.3 (Build 21686933) und Windows Server 2022 (7,7 GB belegt,
Labor-HDD): laufend über die Hilfs-VM in 6,5 Minuten statt 11,5 mit Kopie,
ausgeschaltet in 4 Minuten.
- Die VM war UEFI mit LSI-SAS und e1000e.
- Sie lief auf Hyper-V Generation 2 mit derselben IP an, mit dem Stand vom Herunterfahren.
