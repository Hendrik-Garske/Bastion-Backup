# VMware ESXi: VMs sichern und nach Hyper-V umziehen

Auf einem ESXi-Host läuft kein Bastion-Agent. Ein vorhandener Agent im Netz (Windows
oder Linux) liest den Host über die vSphere-API und arbeitet als **Proxy**. Der Host
erscheint in Bastion als eigene Maschine mit seinen VMs, Plänen und Backups, wie ein
Hyper-V- oder Proxmox-Host.

## Einrichten

**Systeme → System hinzufügen → VMware ESXi**: Name, Adresse (ESXi oder vCenter), Benutzer, Passwort
und der lesende Agent.

- Das Passwort wird verschlüsselt gespeichert und nur dem Proxy mit dem Auftrag
  übergeben. In der Auftragstabelle steht nur die Kennung des Hosts.
- Beim ersten Verbinden liest der Proxy nur das Zertifikat des Hosts. Unter
  „Systeme“ steht dann dessen SHA-256-Fingerabdruck zur Bestätigung. Vorher bekommt
  der Proxy das Passwort nicht. Zum Vergleich auf dem Host:
  `openssl x509 -in /etc/vmware/ssl/rui.crt -noout -fingerprint -sha256`
- Wechselt das Zertifikat, bricht die Verbindung ab, bis es zurückgesetzt und neu
  bestätigt wird: im Menü des Hosts **Verbindung ändern**, dort „Zertifikat des
  Hosts wurde erneuert“. Auch Passwort, Adresse und lesender Agent stehen dort.
- Der Host hat eine eigene Kennung beim Server. Der Proxy fragt unter dieser
  Kennung nach Aufträgen. Fällt der Proxy aus, ist der Host offline.
- Der Host braucht eine Lizenz mit freigeschalteter API. Mit der kostenlosen
  ESXi-Lizenz ist die API nur lesbar, dann gehen keine Snapshots. Die 60-Tage-Testlizenz
  nach der Installation genügt für Tests.
- Am besten wird ein Rechner nah am Host als Proxy gewählt, z. B. der künftige
  Hyper-V-Host. Er braucht HTTPS (Port 443) zum Host.

## Sichern

Die VMs in einem [Sicherungsauftrag](../wiki.md#6-sicherungsaufträge) auswählen oder „Sicherung starten“ im Menü einer VM.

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

## Umziehen nach Hyper-V

1. Die VM regelmäßig sichern, solange sie auf ESXi läuft.
2. Zum Umstellungszeitpunkt die VM im Gast herunterfahren und noch einmal sichern.
   Ausgeschaltet geht das schnell, und es ist der letzte Stand.
3. Die Sicherung [als neue virtuelle Maschine](../wiki.md#virtuelle-maschine) wiederherstellen, auf dem Hyper-V-Host. UEFI-VMs werden Generation 2, BIOS-VMs
   Generation 1 (die Startplatte kommt an IDE 0:0). Mit „MAC-Adressen übernehmen“
   bekommt die VM über DHCP wieder dieselbe Adresse.
4. Nach dem Start die VMware Tools im Gast deinstallieren. Windows ab Server 2012 hat
   die Hyper-V-Treiber dabei.

Getestet mit ESXi 7.0.3 (Build 21686933) und Windows Server 2022 (7,7 GB belegt,
Labor-HDD): laufend über die Hilfs-VM in 6,5 Minuten statt 11,5 mit Kopie,
ausgeschaltet in 4 Minuten.
- Die VM war UEFI mit LSI-SAS und e1000e.
- Sie lief auf Hyper-V Generation 2 mit derselben IP an, mit dem Stand vom Herunterfahren.
