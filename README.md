<p align="center"><img src="docs/images/bastion.svg" width="72" height="72" alt=""></p>
<h1 align="center">Bastion Backup</h1>
<p align="center"><strong>Windows und Linux zentral sichern und wiederherstellen</strong></p>
<p align="center">
  <a href="https://github.com/Dust2n/Bastion-Backup/releases/latest"><img alt="Stabile Version" src="https://img.shields.io/github/v/release/Dust2n/Bastion-Backup?label=Stabil"></a>
  <a href="https://github.com/Dust2n/Bastion-Backup/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/Dust2n/Bastion-Backup/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="https://github.com/Dust2n/Bastion-Backup/releases"><img alt="Downloads" src="https://img.shields.io/github/downloads/Dust2n/Bastion-Backup/total?label=Downloads"></a>
</p>
<p align="center">
  <a href="#downloads">Downloads</a> · <a href="#schnellstart">Schnellstart</a> · <a href="wiki.md">Handbuch</a> · <a href="README.en.md">English</a>
</p>

Bastion läuft auf deinem eigenen Server. In einer Weboberfläche planst du Backups, siehst fehlende Sicherungen und holst einzelne Dateien oder ganze Systeme zurück. Die Agents sichern laufende Rechner über VSS unter Windows und über LVM oder btrfs unter Linux.

**Laborfunktion** · [Datenbankkopien aus nativen Sicherungspaketen](docs/DATENBANKKOPIEN.md) über einen separaten Exportagenten. Für PostgreSQL 17, MySQL 8.4 und MariaDB 11. Standardmäßig deaktiviert.

**Einblick** · Anonymisierte Aufnahmen aus einer Testumgebung.

[![Dashboard mit erreichbaren Agents, fehlenden Sicherungen und Backup-Verlauf](docs/images/dashboard.png)](docs/images/dashboard.png)

| [Maschinen und VMs](docs/images/machines.png) | [Aufträge und Ergebnisse](docs/images/jobs.png) | [Starttest und Zeitplan](docs/images/restore.png) |
|---|---|---|
| [![Maschinen](docs/images/machines.png)](docs/images/machines.png) | [![Aufträge](docs/images/jobs.png)](docs/images/jobs.png) | [![Wiederherstellungstest](docs/images/restore.png)](docs/images/restore.png) |

## Downloads

**[Stabile Version 0.5.1](https://github.com/Dust2n/Bastion-Backup/releases/tag/v0.5.1)** · [SHA-256](https://github.com/Dust2n/Bastion-Backup/releases/download/v0.5.1/SHA256SUMS.txt)

<p>
  <a href="https://github.com/Dust2n/Bastion-Backup/releases/download/v0.5.1/bastion-server_0.5.1_amd64.deb"><img alt="Debian / Ubuntu AMD64 .deb" src="https://img.shields.io/badge/Debian%20%2F%20Ubuntu-AMD64%20.deb-4259c9?style=for-the-badge"></a>
  <a href="https://github.com/Dust2n/Bastion-Backup/releases/download/v0.5.1/bastion-server_0.5.1_arm64.deb"><img alt="Debian / Ubuntu ARM64 .deb" src="https://img.shields.io/badge/Debian%20%2F%20Ubuntu-ARM64%20.deb-4259c9?style=for-the-badge"></a>
  <a href="https://github.com/Dust2n/Bastion-Backup/releases/download/v0.5.1/bastion-0.5.1-windows-amd64.zip"><img alt="Windows x64 ZIP" src="https://img.shields.io/badge/Windows-x64%20ZIP-087768?style=for-the-badge"></a>
</p>

ZIP · [Linux AMD64](https://github.com/Dust2n/Bastion-Backup/releases/download/v0.5.1/bastion-0.5.1-linux-amd64.zip) · [Linux ARM64](https://github.com/Dust2n/Bastion-Backup/releases/download/v0.5.1/bastion-0.5.1-linux-arm64.zip) · [Windows x64](https://github.com/Dust2n/Bastion-Backup/releases/download/v0.5.1/bastion-0.5.1-windows-amd64.zip)

## Was Bastion sichert

| Plattform | Bastion 0.5.1 |
|---|---|
| Windows und Linux | Dateien und Systemabbilder, geplante Datenprüfung und Starttests für Abbilder |
| Hyper-V und Proxmox VE | Agent im Gast oder VM-Backups über den Host, Wiederherstellung als neue VM |
| VMware ESXi 7 | VM-Backups ohne Agent auf dem Host (über einen Proxy-Agent), Umzug nach Hyper-V oder Proxmox VE: [Anleitung](docs/VMWARE.md) |
| Hyper-V-Cluster mit S2D | Wiederherstellung als hochverfügbare VM auf CSV |
| Weboberfläche | HTTPS mit Zertifikatsdateien oder Import eines Domänenzertifikats als PFX oder P12 |

Die **Datenprüfung** liest und entschlüsselt alle Blöcke einer Sicherung und vergleicht ihre Prüfsummen. Der **Starttest** stellt eine temporäre VM her, startet das wiederhergestellte System ohne Netzwerkkarten und wartet auf eine Antwort des Gastbetriebssystems. Für Systemabbilder braucht das Rettungsmedium vorher ein Netz mit DHCP und Zugriff auf Bastion.

[Alle Kombinationen aus Quelle und Ziel](https://github.com/Dust2n/Bastion-Backup/blob/main/docs/WIEDERHERSTELLUNG.md)

## Schnellstart

**Debian oder Ubuntu** · Lade das stabile DEB-Paket für deine Architektur und die zugehörige Datei `SHA256SUMS.txt` in dasselbe Verzeichnis. Führe dort die folgenden Befehle aus.

```bash
pkg="bastion-server_0.5.1_$(dpkg --print-architecture).deb"
awk -v file="$pkg" '$2 == file' SHA256SUMS.txt | sha256sum -c - &&
  sudo apt install "./$pkg"
```

**Windows x64** · Entpacke die ZIP-Datei, zum Beispiel nach `C:\Program Files\Bastion`. Öffne dort PowerShell als Administrator und richte den Dienst ein. Für 0.5.1 gibt es keinen Windows-Installer.

```powershell
.\bastion-server.exe -install-service -data C:\ProgramData\BastionServer -listen :8443
```

### Das erste Backup

1. Öffne `https://<server>:8443` und melde dich als `admin` an. Das Startpasswort findest du in `initial-admin-password.txt` im Datenverzeichnis, unter Debian standardmäßig in `/var/lib/bastion-server/`. Ändere das Passwort nach der Anmeldung.
2. Trage unter **Einstellungen** die Server-Adresse für die Agents ein. Richte die [Server-Sicherung](wiki.md#11-server-sicherung-und-notfall-wiederherstellung-des-servers) ein und bewahre deren Passwort getrennt vom Server auf.
3. Lege einen [Speicherort](wiki.md#5-speicherorte) auf einem zweiten Gerät an. Installiere über **Agent-Verteilung** den ersten Agent und weise ihm einen [Backup-Plan](wiki.md#6-backup-pläne) zu.
4. Starte die Sicherung. Stelle danach eine Datei in einem separaten Ordner wieder her und vergleiche sie mit dem Original.

## Wie Bastion arbeitet

```mermaid
flowchart LR
  A["Windows · VSS"] -->|HTTPS| B["Bastion-Server"]
  C["Linux · LVM / btrfs"] -->|HTTPS| B
  D["Weboberfläche"] -->|HTTPS| B
  B --> E["Verschlüsselte Backups"]
  B --> F["SQLite · Pläne und Verlauf"]
```

Die Agents bauen die Verbindung zum Server auf. Pro Speicherort legt Bastion identische Datenblöcke nur einmal ab, komprimiert sie mit zstd und verschlüsselt sie mit AES-256-GCM. Für die Wiederherstellung kannst du eine einzelne Datei herunterladen oder ein ganzes System über WinPE oder Linux zurückspielen.

## Offene Praxistests

Im Labor bestanden:

- [x] Starttest eines Linux-Systemabbilds auf Proxmox VE.
- [x] Automatischer Starttest eines Windows-Systemabbilds auf Hyper-V, mit Rückmeldung des Gastbetriebssystems über den Heartbeat und Entfernen der Testkopie.
- [x] Bare-Metal-Wiederherstellung eines Windows-Server-2025-Abbilds mit dem WinPE-Rettungsmedium auf eine kleinere Platte (UEFI, Secure Boot, SATA statt VirtIO, andere Netzwerkkarte). Ab 0.5.1 kommen dabei auch Registry-Änderungen kurz vor dem Backup mit.

Noch offen:

- [ ] Starttest eines Windows-Systemabbilds auf Proxmox VE.

## Dokumentation

[Handbuch](wiki.md) · [Wiederherstellung](wiki.md#8-wiederherstellung) · [Rettungsmedien](wiki.md#9-rettungssystem-winpe--linux--pxe) · [Grenzen](wiki.md#19-grenzen) · [Fehlerbehebung](wiki.md#18-fehlerbehebung)

<details>
<summary><strong>Technische Referenz zu Installation, Agent-Verteilung, Wiederherstellung und Entwicklung</strong></summary>

### Warum ein dateibasiertes Image?
Ein Sektor-Image lässt sich nicht auf eine kleinere Festplatte schreiben. Bastion sichert stattdessen jedes Volume aus dem Snapshot **mit allen Metadaten**:
- Windows: Sicherheitsbeschreibungen/ACLs, alternative Datenströme, Reparse-Points, Hardlinks, 8.3-Namen, Attribute, Zeitstempel
- Linux: Besitzer, Rechte, xattrs, ACLs, Gerätedateien, Hardlinks

Dazu kommt das Partitionslayout. Bei der Wiederherstellung partitioniert Bastion die Zielplatte neu und skaliert dabei auf die neue Größe. Anschließend spielt es die Dateien ein und macht das System bootfähig:
- Windows: `bcdboot` und Laufwerksbuchstaben in `MountedDevices`
- Linux: `grub-install`, initramfs, gleiche Dateisystem-UUIDs

## Installation aus dem Quellcode und Betrieb

### 1. Aus dem Quellcode bauen
Benötigt Go ≥ 1.26.12 (Go ab 1.21 lädt diese Version bei Bedarf selbst nach).

```powershell
.\build.ps1 -Version 0.5.1
```

Ergebnis in `dist\<os>-<arch>\`: `bastion-server(.exe)`, `bastion-agent(.exe)` und `VERSION`.

### 2. Server einrichten (Windows oder Linux)

```powershell
# Windows (als Administrator)
.\bastion-server.exe -install-service -data C:\BastionData -listen :8443
# Agent-Programme für Verteilung und Updates bereitstellen:
.\build.ps1 -Version 0.5.1 -Publish C:\BastionData
```

```bash
# Linux
sudo ./bastion-server -install-service -data /var/lib/bastion-server -listen :8443
```

**Debian/Ubuntu (Paket aus dem Release, amd64 oder arm64):**

```bash
sudo apt install ./bastion-server_0.5.1_amd64.deb
```

Das Paket installiert den Server nach `/opt/bastion-server`, legt `/var/lib/bastion-server` an (nur root), stellt die Agent-Programme bereit, startet den systemd-Dienst `bastion-server` und zeigt die Zugangsdaten für die erste Anmeldung an. Port, Datenverzeichnis und weitere Optionen stehen in `/etc/default/bastion-server` (danach `sudo systemctl restart bastion-server`). Update: das neue Paket genauso installieren. `apt remove`/`purge` lässt das Datenverzeichnis stehen.

- Beim ersten Start legt der Server den Benutzer `admin` an. Das Passwort steht in `<data>\initial-admin-password.txt`.
- Weboberfläche: `https://<server>:8443`. Das selbstsignierte Zertifikat wird angezeigt; Agents prüfen es über den Fingerabdruck.
- Unter **Einstellungen** die Server-Adresse eintragen, unter der die Rechner den Server erreichen (z. B. `https://backup01.firma.local:8443`).
- **Wichtig:** Den Ordner `<data>\keys` sicher aufbewahren. Ohne `repo.key` sind die Backups nicht lesbar. Alternativ den Schlüssel per Umgebungsvariable `BASTION_REPO_KEY` (Base64) übergeben und nicht auf dem Server ablegen.
- Firewall: TCP 8443 eingehend. Für PXE zusätzlich UDP 67, 69, 4011 und TCP 8080.
- Eigenes Zertifikat: `<data>\tls\cert.pem` und `key.pem` ersetzen und den Server neu starten. Neue Agents erhalten den neuen Fingerabdruck über den Installationsbefehl; bereits verteilte Agents pinnen den alten Fingerabdruck, deshalb das Zertifikat am besten vor der Verteilung tauschen.
- Hinter einem Reverse-Proxy (z. B. für ein öffentliches Zertifikat der Weboberfläche): zusätzlich `-http 127.0.0.1:8080` starten und den Proxy darauf zeigen lassen.

### 3. Agents verteilen
Öffne als Bastion-Administrator **Maschinen → Maschine hinzufügen** oder **Agent-Verteilung**.

**Eine Windows-Maschine per PowerShell hinzufügen**

1. Unter **PowerShell** bei Bedarf Gruppe und Backup-Plan wählen.
2. **Befehl erstellen** und dann **Befehl kopieren** anklicken.
3. Auf der neuen Maschine (Windows x64) PowerShell **als Administrator** öffnen, den Befehl einfügen und mit Enter ausführen.
4. Unter **Maschinen** prüfen, ob der Agent online ist.

Der Befehl lädt den Agent herunter, prüft den Serverschlüssel und die SHA-256-Prüfsumme und startet die Installation. Er enthält einen vertraulichen Code für eine einzige Registrierung innerhalb von 24 Stunden. Kopiere ihn vor dem Verlassen der Seite. Das Ziel braucht eine Verbindung zur eingestellten HTTPS-Adresse und `curl.exe` mit Unterstützung für `--pinnedpubkey`.

**Zentral installieren** unterstützt mehrere Maschinen. Gib Namen oder IP-Adressen ein oder suche in Active Directory bzw. im Netzwerk. Hinterlege die Zugangsdaten, wähle **Vorab prüfen** und installiere den Agent auf den bereiten Maschinen.

Unter **Weitere Methoden** erstellst du Installationscodes und Befehle für Linux, GPO, Intune und die manuelle Installation. Dort lassen sich Gültigkeit und Anzahl der Verwendungen einstellen.

**Updates** kannst du mit `build.ps1 -Publish` bereitstellen und unter **Maschinen → Agents aktualisieren** verteilen. Die Updates sind mit dem Server-Schlüssel signiert.

Für SMB-Push mit **lokalen** Administratorkonten muss auf den Clients `LocalAccountTokenFilterPolicy=1` gesetzt sein (Remote-UAC). Domänenkonten benötigen das nicht.

### 4. Backup-Pläne
**Backup-Pläne → Neuer Plan:**
- **Image** für PCs, Server und einzelne Hyper-V-VMs oder **Dateien und Ordner** für Maschinen mit Agent
- Zeitplan: Voreinstellung oder Cron-Ausdruck
- Aufbewahrung: letzte, tägliche, wöchentliche und monatliche Backups
- Bandbreite, Ausschlüsse
- Maschinen nach Name, IP-Adresse, Host, Typ oder Gruppe filtern und einzeln oder über **Alle Treffer wählen** hinzufügen
- Für künftige Maschinen eine automatische Auswahl für Gruppen, alle Agents oder die VMs eines Hosts hinzufügen

Weitere Einstellungen:
- Bei Image-Backups lässt Bastion `pagefile.sys`, `hiberfil.sys`, `swapfile.sys`, `System Volume Information`, Temp-Ordner und den Windows-Update-Cache automatisch aus.
- Ist ein Rechner zum Backup-Zeitpunkt aus, versucht der Server **Wake-on-LAN**. Andernfalls läuft das Backup, sobald der Rechner online ist.
- Wie viele Backups gleichzeitig laufen, regelt die Einstellung „Gleichzeitige Backups“ (Standard 10).

### 5. Speicherorte
Unter **Speicherorte** werden Ziele angelegt:
- lokales Laufwerk bzw. Ordner, mit Ordnerauswahl und Anzeige des freien Platzes
- Netzwerkfreigabe (SMB/NAS) mit Benutzer und Passwort

Jeder Backup-Plan wählt seinen Speicherort, z. B. Server-Images auf D:, Arbeitsplätze auf das NAS. Wird der Speicherort eines Plans geändert, bietet Bastion an, die **vorhandenen Backups zu verschieben**:
1. Die Daten werden kopiert und im Ziel geprüft.
2. Erst dann stellt Bastion je Backup um.
3. Den alten Platz gibt die nächste Bereinigung frei.

Alle Speicherorte sind verschlüsselt. Dedupliziert wird je Speicherort. Jeder Speicherort enthält auch die Beschreibungen seiner Backups (`snapshots/*.json`) und ist damit eigenständig.

## Weboberfläche
- Live-Aktualisierung ohne Neuladen (Server-Sent Events): Fortschritt mit Tempo und Restzeit, Rechner online/offline, Verteilung
- Übersicht mit Diagramm der letzten 14 Tage und Belegung je Speicherort
- Hell/dunkel umschaltbar
- Der Backup-Browser nutzt einen Index, der nach jedem Backup erzeugt wird:
  - Ordner öffnen sich in Millisekunden, auch bei Hunderttausenden Dateien.
  - Große Ordner werden seitenweise geladen.
  - Die Suche (`rechnung`, `*.pdf`) läuft über das ganze Backup.

## Wiederherstellung

### Dateien und Ordner
Ein Backup öffnen, Dateien auswählen und „Auswahl wiederherstellen“ klicken. Ziel ist der ursprüngliche Ort oder ein anderer Ordner, auch auf einem anderen Rechner.
- Dateien, die gerade geöffnet sind, ersetzt Bastion beim nächsten Neustart.
- Einzelne Dateien und ganze Ordner (als ZIP) lassen sich direkt im Browser herunterladen.

### Ganzes Daten-Volume
„Ganzes Volume wiederherstellen“ mit der Option „vorher formatieren“: Das Volume wird im laufenden Betrieb ausgehängt, neu formatiert und zurückgespielt.

### Ganzes System (Image)
Rechner öffnen → Backup → **„Image zurückspielen“**.

**Im laufenden Betrieb:**
1. Der Agent lädt die WinPE-Umgebung herunter und bindet die Netzwerk- und Speichertreiber des Rechners ein.
2. Er legt die Umgebung lokal ab und richtet einen **einmaligen** Start daraus ein: unter Windows per BCD-Ramdisk und `bootsequence`, unter Linux per `grub-reboot`.
3. Nach der Vorwarnzeit startet der Rechner neu.
4. Die Rettungsumgebung läuft vollständig im RAM. Sie partitioniert die Festplatte passend, spielt das Image ein, macht das System bootfähig und startet neu.
5. Fortschritt und Protokoll sind live in der Weboberfläche sichtbar.

Bricht etwas ab, **bevor** die Festplatte verändert wurde (z. B. Server nicht erreichbar), startet der Rechner wieder ins alte System, und der Auftrag wird als fehlgeschlagen markiert.

**Mit USB-Stick, ISO oder PXE** (Rechner startet nicht mehr oder hat eine neue Festplatte):
1. Den Modus „USB / ISO / PXE“ wählen. Die Weboberfläche zeigt einen 8-stelligen Code.
2. Den Rechner vom Rettungsmedium starten und den Code eingeben.

**Kleinere Festplatte:**
- Die Seite eines Backups zeigt, wie groß die Zielplatte mindestens sein muss: belegte Daten + 10 % (mind. 1 GB) Reserve + Boot-Partitionen.
- Ist die Platte größer als das Original, wächst die Systempartition entsprechend mit.
- Firmware-Wechsel werden automatisch berücksichtigt: Ein altes BIOS/MBR-System wird auf UEFI-Hardware als GPT mit EFI-Partition angelegt und umgekehrt.

### Rettungssystem (ISO/USB/PXE)
Farbige Vollbild-Oberfläche, Bedienung mit Pfeiltasten, Enter und Esc:
- **Backup auswählen:** als Bastion-Administrator anmelden, dann Rechner und Image-Backup wählen; alternativ den Code aus der Weboberfläche eingeben.
- **Netzwerk:** DHCP oder statische Adresse mit Gateway und DNS. Ohne DHCP öffnet sich das Netzwerkmenü automatisch.
- **Statusleiste:** IP-Adresse, Erreichbarkeit des Servers, Tastaturlayout, Uhrzeit.
- **Tastatur:** Deutsch ist voreingestellt, Umschalten auf US im Menü.
- **Vor dem Start:** Zusammenfassung mit dem neuen Partitionsplan und roter Sicherheitsabfrage.
- **Während der Wiederherstellung:** Fortschrittsbalken mit Tempo und Restzeit, dazu ein Protokoll.
- Ist die Eingabe umgeleitet (Skripte, serielle Konsole), arbeitet das Programm zeilenweise.

## Rettungssysteme erstellen

| | Befehl | Ergebnis |
|---|---|---|
| Windows | `rescue\winpe\build.ps1 -Server … -Fingerprint … -Agent dist\windows-amd64\bastion-agent.exe -Out <data>\rescue` | `winpe.wim`, `bastion-rescue-winpe.iso` |
| Linux | `sudo rescue/linux/build.sh --server … --fingerprint … --agent dist/linux-amd64/bastion-agent --out <data>/rescue` | `linux-vmlinuz`, `linux-initrd.img`, `bastion-rescue-linux.iso` |
| PXE | `rescue\pxe\fetch-ipxe.ps1 -Out <data>\pxe`, dann PXE in den Einstellungen aktivieren | iPXE-Menü über proxyDHCP |

Voraussetzungen:
- **WinPE:** [Windows ADK + WinPE-Add-on](https://learn.microsoft.com/windows-hardware/get-started/adk-install)
- **Linux:** ein Debian- oder Ubuntu-System mit `debootstrap`, `cpio` und `zstd`

Die genauen Befehle mit Ihrer Server-Adresse und Ihrem Fingerabdruck zeigt die Seite „Rettungssysteme“ in der Weboberfläche.

**Server ohne Internet:** Auf der Seite „Rettungssysteme“ ein Build-Paket herunterladen. Damit baut ein beliebiger PC mit Internet das Rettungssystem, auch ohne Verbindung zum Server. Das Ergebnis lädt man dort wieder hoch. [Ablauf](wiki.md#9-rettungssystem-winpe--linux--pxe)

## Sicherheit
- **Agents:**
  - melden sich einmalig mit einem Token an und erhalten ein eigenes Geheimnis
  - prüfen das Server-Zertifikat per SHA-256-Fingerabdruck
  - schützen ihre Konfiguration so, dass nur SYSTEM und Administratoren sie lesen können
- **Rettungsumgebungen:** erhalten nur ein einmaliges, 48 Stunden gültiges Token für genau ein Backup.
- **Repository:** verschlüsselt (AES-256-GCM, Chunk-ID als Zusatzdaten). Eine Manipulation fällt beim Lesen und bei der Integritätsprüfung auf.
- **Weboberfläche:**
  - Rollen „Nur lesen“, „Operator“ und „Administrator“
  - Argon2id-Passwörter, Schutz vor Anmelde-Brute-Force
  - CSRF-Schutz und Audit-Protokoll
- **Gespeicherte Zugangsdaten:** für die Verteilung verschlüsselt abgelegt (`keys\vault.key`)

## Grenzen (aktueller Stand)
- Wiederherstellung auf **abweichende Hardware** mit fremden Speicher-Controllern: Treiber werden nicht in das wiederhergestellte Windows injiziert.
- Die **Windows-Recovery-Partition (WinRE)** wird nicht mitgesichert. Nach einer Image-Wiederherstellung kann WinRE bei Bedarf mit `reagentc` neu eingerichtet werden.
- **EFS-verschlüsselte Dateien** werden übersprungen und im Protokoll gemeldet. BitLocker-Volumes werden entschlüsselt gesichert und unverschlüsselt wiederhergestellt.
- **Linux:**
  - MBR-Datenträger mit mehr als 4 Partitionen (erweiterte Partitionen) werden bei der Image-Wiederherstellung nicht unterstützt.
  - Software-RAID (mdadm) wird nicht nachgebaut.
  - Ohne LVM- oder btrfs-Snapshot läuft die Sicherung ohne Snapshot; Bastion gibt dazu eine Warnung aus.
- Der Server hält das Verzeichnis aller Chunks im Arbeitsspeicher (rund 100 Byte je Chunk). Bei sehr vielen Rechnern (> 200) sollte eine externe Datenbank ergänzt werden.
- Ab 0.4.0 liegen Chunks in Packdateien. Ältere Repositorys werden weiter gelesen und bei der Bereinigung umgestellt; ein Zurück auf 0.3.x ist danach nicht möglich.

## Entwicklung

```powershell
go test ./...
go vet ./...
```

| Verzeichnis | Inhalt |
|---|---|
| `internal/chunker` | FastCDC (inhaltsabhängige Blöcke) |
| `internal/repo` | Chunk-Speicher, Snapshot- und Verzeichnisbaum-Format |
| `internal/layout` | Partitionslayout und Skalierung auf andere Plattengrößen |
| `internal/fsx` | Dateisystem lesen/schreiben mit allen Metadaten |
| `internal/platform` | VSS, LVM, btrfs, Layout-Erfassung |
| `internal/transfer` | Upload mit Deduplizierung, paralleler Download |
| `internal/agent` | Agent-Dienst, Backup, Wiederherstellung, Image-Staging |
| `internal/rescue` | Programm in der Rettungsumgebung |
| `internal/server` | API, Weboberfläche, Zeitplanung, Rollout, PXE |

</details>
