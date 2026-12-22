# Bastion Backup – Wiki

Handbuch für Betrieb, Administration und Notfall. In der Weboberfläche steht unter **Handbuch** immer die Fassung zur installierten Version.

**Inhalt**

[Im Notfall](#im-notfall)

1. [Überblick](#1-überblick)
2. [Architektur](#2-architektur)
3. [Installation des Servers](#3-installation-des-servers)
4. [Agents verteilen](#4-agents-verteilen)
5. [Speicherziele](#5-speicherziele)
6. [Sicherungsaufträge](#6-sicherungsaufträge)
7. [Wie ein Backup abläuft](#7-wie-ein-backup-abläuft)
8. [Wiederherstellung](#8-wiederherstellung)
9. [Rettungssystem (WinPE / Linux / PXE)](#9-rettungssystem-winpe--linux--pxe)
10. [Restore-Prüfung](#10-restore-prüfung)
11. [Server-Sicherung und Notfall-Wiederherstellung des Servers](#11-server-sicherung-und-notfall-wiederherstellung-des-servers)
12. [Weboberfläche](#12-weboberfläche)
13. [Einstellungen (Referenz)](#13-einstellungen-referenz)
14. [Kommandozeile (Referenz)](#14-kommandozeile-referenz)
15. [Netzwerk und Firewall](#15-netzwerk-und-firewall)
16. [Sicherheit](#16-sicherheit)
17. [Wartung und Updates](#17-wartung-und-updates)
18. [Fehlerbehebung](#18-fehlerbehebung)
19. [Grenzen](#19-grenzen)
20. [Überwachung von außen](#20-überwachung-von-außen)

---

## Im Notfall

| Was ist passiert? | Was tun? |
|---|---|
| Eine Datei oder ein Ordner fehlt | [Dateien und Ordner](#dateien-und-ordner) zurückholen |
| Ein Rechner ist defekt oder startet nicht mehr | [Rettungssystem](#bedienung) starten und das [ganze System](#ganzes-system) wiederherstellen |
| Eine VM ist verloren | Als [neue virtuelle Maschine](#virtuelle-maschine) wiederherstellen |
| Der Rechner erreicht den Bastion-Server nicht | Mit einer [Exportdatei](#exportdatei-sicherung-ohne-verbindung-zum-server) wiederherstellen |
| Der Bastion-Server selbst ist verloren | [Server neu aufbauen](#notfall-server-neu-aufbauen). Dafür braucht es die Server-Sicherung und ihr Passwort |

Läuft der Server nicht mehr, ist auch das Handbuch in der Weboberfläche weg. Deshalb rechtzeitig drucken oder als PDF ablegen (**Handbuch → Drucken**), zusammen mit der Serveradresse und einem Hinweis, wo die Passwörter liegen.

---

## 1. Überblick

Bastion ist eine selbst gehostete, zentral verwaltete Backup-Lösung für Windows- und Linux-Rechner.

| Funktion | Kurz |
|---|---|
| Zentrale Verwaltung | Weboberfläche für Systeme, Sicherungsaufträge, Speicherziele, Wiederherstellung und Verteilung |
| Agent | ein Programm (~10 MB), Windows-Dienst bzw. systemd-Dienst, erscheint unter „Installierte Apps“ |
| Backups im laufenden Betrieb | Windows: VSS **mit Writern** (anwendungskonsistent), Linux: LVM/btrfs |
| Image-Backups | bootfähig, Wiederherstellung auch auf **kleinere** oder größere Festplatten |
| Image-Restore per Klick | Rechner startet selbst in WinPE/Linux im RAM, spielt das Image ein, startet neu |
| Datei-Restore | an den Originalort, anderswohin, oder Download im Browser |
| Agent-Verteilung | PowerShell, AD-Suche, IP-Scan, Push per SMB/WinRM/SSH, Vorab-Prüfung, automatische Wiederholung |
| Speicher | Deduplizierung, zstd, AES-256-GCM, mehrere Speicherziele (lokal, SMB) |
| Restore-Prüfung | liest Backups vollständig und prüft Startfähigkeit, auch automatisch |
| Server-Sicherung | Datenbank + Schlüssel verschlüsselt in jedes Speicherziel, Wiederherstellung per Befehl |

---

## 2. Architektur

```
 Rechner (Agent) ──HTTPS, Zertifikat gepinnt──► Bastion-Server ──► Speicherziel(e)
   Windows: VSS + BackupRead                     Weboberfläche, API      Chunks (dedupliziert,
   Linux:   LVM/btrfs-Snapshot                   Zeitplanung, Rollout    komprimiert, verschlüsselt)
                                                 SQLite-Datenbank        snapshots/*.json
                                                 PXE (optional)          server-backup/*.bsb
```

- **Verbindungsrichtung:** Die Agents bauen die Verbindung selbst auf (Long-Polling auf `/api/agent/poll`). Am Client muss **kein Port** geöffnet werden.
- **Datenformat:**
  - Dateien werden mit FastCDC in inhaltsabhängige Blöcke (Chunks) zerlegt.
  - Ein Chunk wird über seinen SHA-256 identifiziert, mit zstd komprimiert und mit AES-256-GCM verschlüsselt.
  - Gleiche Blöcke speichert ein Speicherziel nur einmal, auch über alle Rechner hinweg.
- **Verzeichnisbaum:** Jedes Volume wird als JSONL-Baum mit allen Metadaten gespeichert, selbst wieder in Chunks.
- **Snapshot-Beschreibung:** Ein Backup ist eine JSON-Beschreibung (Rechner, Zeit, Partitionslayout, Volumes, Baum-Chunks). Sie liegt in der Datenbank **und** als Datei im Speicherziel (`snapshots/<id>.json`). Lässt sich die Datei nicht schreiben, bleibt das Backup gültig; der Fehler steht im Protokoll des Auftrags und im Server-Log.

### Warum dateibasierte Images?
Ein Sektor-Image passt nicht auf eine kleinere Festplatte. Bastion sichert deshalb jedes Volume aus dem Snapshot mit allen Metadaten, dazu das Partitionslayout:
- Windows: ACLs, alternative Datenströme, Reparse-Points, Hardlinks, 8.3-Namen, Attribute, Zeitstempel
- Linux: Besitzer, Rechte, xattrs, ACLs, Gerätedateien, Hardlinks

Beim Restore wird die Zielplatte neu partitioniert (auf die neue Größe skaliert), die Dateien werden eingespielt und das System wird bootfähig gemacht:
- Windows: `bcdboot`, Laufwerksbuchstaben in `MountedDevices`
- Linux: `grub-install`, initramfs, gleiche UUIDs

### Datenverzeichnis des Servers

| Pfad | Inhalt |
|---|---|
| `bastion.db` | SQLite-Datenbank (Systeme, Aufträge, Vorgänge, Sicherungen, Benutzer, Einstellungen) |
| `keys\repo.key` | **Schlüssel aller Backups** |
| `keys\signing.key` | Signaturschlüssel für Agent-Updates |
| `keys\vault.key` | Schlüssel für gespeicherte Zugangsdaten |
| `tls\cert.pem`, `tls\key.pem` | Server-Zertifikat (Agents pinnen den Fingerabdruck) |
| `repo\` | Standard-Speicherziel |
| `agents\<os>-<arch>\` | Agent-Programme für Verteilung und Updates |
| `rescue\` | `winpe.wim`, `winpe-bcd`, `winpe-boot.sdi`, ISO, Linux-Kernel/initrd |
| `pxe\` | iPXE und wimboot |
| `snapshots\`, `cache\` | Kopien der Backup-Beschreibungen, Index für den Backup-Browser |
| `server.log` | Server-Protokoll |
| `initial-admin-password.txt` | Startpasswort des Benutzers `admin` |

---

## 3. Installation des Servers

### Einrichten
```powershell
# Windows (als Administrator)
.\bastion-server.exe -install-service -data C:\BastionData -listen :8443
```
```bash
# Linux
sudo ./bastion-server -install-service -data /var/lib/bastion-server -listen :8443
```

**Debian/Ubuntu:** Paket `bastion-server_<Version>_<amd64|arm64>.deb` aus dem Release:
```bash
sudo apt install ./bastion-server_<Version>_amd64.deb
```

| Pfad | Inhalt |
|---|---|
| `/opt/bastion-server/` | Server-Programm, Rettungsskripte, Dokumentation, Agent-Programme (Quelle) |
| `/usr/bin/bastion-server` | Verweis auf das Programm |
| `/etc/default/bastion-server` | `BASTION_DATA` (Datenverzeichnis) und `BASTION_OPTS` (`-listen :8443`, `-pxe`, `-http …`); bleibt bei Updates erhalten |
| `/usr/lib/systemd/system/bastion-server.service` | Dienst `bastion-server`, startet automatisch |
| `/var/lib/bastion-server/` | Datenverzeichnis (Standard), Rechte 700, root |

- Bei der Installation werden die Agents nach `<data>/agents` kopiert, der Dienst gestartet und die Zugangsdaten für die erste Anmeldung angezeigt.
- Nach einer Änderung in `/etc/default/bastion-server`: `sudo systemctl restart bastion-server`. Beim Wechsel des Datenverzeichnisses den alten Inhalt mitnehmen.
- War der Server vorher mit `-install-service` eingerichtet, hat `/etc/systemd/system/bastion-server.service` Vorrang; die Installation weist darauf hin, wie man auf die Paket-Unit umstellt.
- Für das Linux-Rettungssystem zusätzlich `debootstrap cpio zstd` (ISO: `grub-pc-bin grub-efi-amd64-bin xorriso mtools`) installieren.
- `sudo apt remove bastion-server` beendet den Dienst; das Datenverzeichnis bleibt auch bei `purge` erhalten.

Danach:
1. Weboberfläche öffnen: `https://<server>:8443`. Benutzer `admin`, Passwort aus `initial-admin-password.txt`, danach ändern.
2. **Verwaltung → Allgemein → Adresse für Agenten** eintragen (z. B. `https://backup01.firma.local:8443`).
3. **Verwaltung → Updates und Wartung → Sicherung des Backup-Servers:** Passphrase festlegen (siehe [Kapitel 11](#11-server-sicherung-und-notfall-wiederherstellung-des-servers)). **Nicht überspringen.**
4. Unter **Speicher** Speicherziele anlegen, mindestens eines auf einem anderen Gerät (NAS).
5. Rettungssysteme bauen ([Kapitel 9](#9-rettungssystem-winpe--linux--pxe)).
6. [Agents verteilen](#4-agents-verteilen) und [Aufträge anlegen](#6-sicherungsaufträge).

**Domänenzertifikat für die Weboberfläche**

1. Einen eigenen DNS-Namen wie `backup.firma.local` auf die Server-IP zeigen lassen. Für Agents und Rettungsmedien die bisherige Adresse beibehalten.
2. Ein Zertifikat für Serverauthentifizierung mit diesem DNS-Namen im SAN ausstellen lassen. Als PFX oder P12 mit privatem Schlüssel und Zwischenzertifikaten exportieren. Die Clients müssen der ausstellenden CA vertrauen.
3. Über eine geprüfte HTTPS-Verbindung am Bastion-Server als Administrator anmelden. Unter **Verwaltung → Zertifikate** den Namen ohne Port eingeben, Datei auswählen (maximal 1 MiB) und Passwort eingeben. **Zertifikat prüfen** zeigt die Vorschau. Nach **Zertifikat übernehmen** gilt es für neue Verbindungen zu diesem Namen, etwa `https://backup.firma.local:8443`.
4. Das Webzertifikat lässt sich dort ersetzen und entfernen. Bastion speichert den privaten Schlüssel verschlüsselt in der Datenbank. Das Importpasswort wird verworfen. Bei TLS-Terminierung an einem Reverse Proxy verwaltet der Proxy das sichtbare Zertifikat.

Das Standardzertifikat in `tls/cert.pem` und `tls/key.pem` bleibt für die IP und andere Namen aktiv. Bereits verteilte Agents prüfen dessen Fingerabdruck.

**Reverse-Proxy:** zusätzlich `-http 127.0.0.1:8080` starten und den Proxy darauf zeigen lassen.

---

## 4. Agents verteilen

Einzelne Systeme unter **Systeme → System hinzufügen** anbinden, mehrere auf einmal unter **Verwaltung → Agent-Verteilung**. Beides dürfen nur Administratoren.

### Ein System hinzufügen

1. **Systeme → System hinzufügen** öffnen und Windows, Linux, Windows GPO, Proxmox, Hyper-V oder VMware ESXi wählen. Für VMware siehe [VMware ESXi](docs/VMWARE.md).
2. Gültigkeit und Zahl der Installationen festlegen, **Befehl erzeugen** und **Befehl kopieren**. Blockiert der Browser die Zwischenablage, den Befehl markieren und mit Strg+C kopieren.
3. Den Befehl auf dem Zielsystem ausführen: unter Windows in PowerShell **als Administrator**, unter Linux im Terminal. Bei einem Cluster auf jedem Host.
4. Das System erscheint kurz darauf unter **Systeme**.

Das Zielsystem muss die Adresse im Befehl erreichen. Unter Windows verwendet der Befehl `curl.exe` mit `--pinnedpubkey`, prüft zusätzlich die SHA-256-Prüfsumme und installiert den Agent als Dienst.

Der Befehl enthält einen vertraulichen Installationscode und lässt sich nach dem Schließen nicht erneut anzeigen. Ungenutzte Codes stehen unter **Verwaltung → Agent-Verteilung → Installationscodes** und lassen sich dort widerrufen.

### Zentral installieren
1. **Zugangsdaten hinzufügen:** Windows (Domänen-Admin oder lokaler Admin) bzw. Linux (SSH mit Passwort oder Schlüssel).
2. **Systeme auswählen:** Namen oder IP-Adressen eintragen oder suchen lassen, **im Netzwerk** (IP-Bereich bis /20) oder **im Active Directory** (Domänencontroller, optional OU als Suchbereich).
   - Die AD-Suche meldet sich mit einem Domänenkonto an. Das Passwort geht nur über eine verschlüsselte Verbindung (StartTLS) an einen Domänencontroller, dessen Zertifikat geprüft ist: entweder kennt Windows bzw. das Betriebssystem des Servers die ausstellende CA, oder der SHA-256-Fingerabdruck des Zertifikats steht unter **Verwaltung → Benutzer → Active Directory → Vertraute Zertifikate**. Das kann nur ein Superadministrator eintragen.
   - Ist das Zertifikat unbekannt, bricht die Suche ab, **ohne das Passwort zu senden**, und nennt den Fingerabdruck des vorgelegten Zertifikats. Diesen am Domänencontroller gegenprüfen (`certutil -store My` bzw. Zertifikat-Snap-In) und eintragen.
   - `ldap_insecure = 1` schaltet die Prüfung ab (verschlüsselt, aber ohne Echtheitsprüfung wie bis 0.3.2). Nicht empfohlen.
3. Zugangsdaten wählen, bei Bedarf unter **Methode, Auftrag und Gruppe** mehr festlegen. Für Hyper-V-Hosts die Rolle **Hyper-V-Host** wählen.
4. **Prüfen und installieren** zeigt je System, ob es bereit ist:
   - Namensauflösung, offene Ports (SMB 445, WinRM 5986/5985, SSH 22)
   - SMB: Anmeldung, ADMIN$-Zugriff, Dienststeuerung
   - WinRM: Anmeldung, Adminrechte, **Verbindung vom Rechner zum Server**
   - SSH: Anmeldung, Agent-Programm für die Architektur, sudo, Verbindung zum Server
5. **Auf … Systemen installieren** startet nur auf den bereiten Systemen. **Ohne Prüfung installieren** überspringt die Prüfung.

| Methode | Voraussetzung |
|---|---|
| SMB + Dienststeuerung | Server läuft unter Windows; Datei- und Druckerfreigabe auf dem Client |
| WinRM | HTTPS (5986) mit einem Zertifikat, dem der Server vertraut. Über HTTP (`winrm quickconfig`, 5985) nur, wenn die Methode WinRM ausdrücklich gewählt ist: der Rechner lässt sich dann nicht prüfen und könnte die Anmeldung weiterreichen, deshalb kein Domänen-Admin-Konto verwenden |
| SSH | root oder sudo; bei Schlüsseln `NOPASSWD` |

**Remote-UAC:** Lokale Administratorkonten (außer dem eingebauten „Administrator“) haben über das Netz keine Adminrechte. Abhilfe: Domänenkonto verwenden oder auf dem Client einmalig:
```
reg add HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System /v LocalAccountTokenFilterPolicy /t REG_DWORD /d 1 /f
```

### Status im Verlauf

| Status | Bedeutung |
|---|---|
| geplant / läuft | in Arbeit |
| **wartet** | Rechner war nicht erreichbar (aus, nicht im Netz). Neuer Versuch alle 15 Min. für 24 Std. (einstellbar). „Erneut versuchen“ startet sofort. |
| fertig | Agent installiert und am Server angemeldet |
| fehlgeschlagen | Fehler, der einen Eingriff braucht (Passwort, Rechte, Firewall zum Server). Die Meldung nennt die Ursache. |

Schlägt die Anmeldung des Agents fehl, diagnostiziert der Installer selbst: DNS, TCP-Verbindung zum Server, TLS/Proxy, Zertifikats-Fingerabdruck.

### Manuell, GPO, Intune
**System hinzufügen → Windows GPO** erzeugt einen Befehl mit längerer Gültigkeit für ein Startskript. Er passt auch für Intune oder eine Installation von Hand:
```
bastion-agent.exe install --server https://backup01:8443 --token XXXX-XXXX-XXXX --fingerprint <sha256>
```

### Deinstallation
- In der Weboberfläche **Systeme → Menü des Systems → System entfernen → Agent deinstallieren**
- Am Rechner: **Einstellungen → Apps → Installierte Apps → Bastion Backup Agent → Deinstallieren** oder `bastion-agent uninstall`

Der Agent meldet sich dabei beim Server ab. Das System nimmt an keinen Aufträgen mehr teil, seine Sicherungen bleiben erhalten. Wird der Agent erneut verteilt, ist es mit seinem Verlauf wieder aktiv.

### Neu installierte und geklonte Systeme

Erkennt Bastion ein neu installiertes oder geklontes System, steht über der Liste unter **Systeme** ein Hinweis. Bei einer Neuinstallation übernimmt **Verlauf übernehmen** Sicherungen, Aufträge und Gruppe des bisherigen Eintrags.

---

## 5. Speicherziele

Unter **Speicher → Speicherziel hinzufügen**:

- **Lokal:** Laufwerk oder Ordner des Servers. Unter Linux gehören dazu auch eingehängte NFS- und CIFS-Freigaben.
- **SMB/CIFS:** Netzwerkfreigabe (NAS) mit Benutzer und Passwort, wenn der Server unter Windows läuft

Jeder Auftrag wählt sein Speicherziel. Gleiche Daten werden **je Speicherziel** nur einmal gespeichert.

**Empfehlung:** Mindestens ein Speicherziel auf einem **anderen Gerät** als dem Server betreiben.

Inhalt eines Speicherziels:
```
<Speicherziel>\
  packs\xx\*.pack       Packdateien: viele Chunks (verschlüsselt) je Datei, etwa 64 MB
  packs\xx\*.idx        Verzeichnis der Chunks eines Packs
  chunks\xx\xx\…        Chunks im Format bis 0.3.2 (eine Datei pro Chunk), siehe unten
  quarantine\           beschädigte Chunks aus der Integritätsprüfung
  snapshots\*.json      Beschreibungen der Backups
  server-backup\*.bsb   Server-Sicherungen (siehe Kapitel 11)
```

**Packdateien (ab 0.4.0).** Bis 0.3.2 lag jeder Chunk in einer eigenen Datei. Das bedeutete pro Chunk ein Anlegen, ein Schreiben auf die Platte und ein Umbenennen sowie Hunderttausende kleiner Dateien, was besonders auf Netzwerkfreigaben bremst. Jetzt werden Chunks an Packdateien angehängt:

- Welche Chunks vorhanden sind, beantwortet der Server aus dem Arbeitsspeicher (rund 100 Byte je Chunk) statt mit einer Dateiabfrage.
- Auf die Platte gezwungen wird, bevor ein Backup angenommen wird, und zusätzlich alle 30 Sekunden. Ein angenommenes Backup verweist nie auf Daten, die ein Stromausfall noch nehmen könnte.
- Ein Pack beschreibt sich selbst. Fehlt sein Verzeichnis (`.idx`) oder wurde der Server beim Schreiben unterbrochen, liest er das Pack beim Start Satz für Satz, prüft jeden Chunk und schneidet einen unvollständigen Rest ab.

**Umstieg von 0.3.2.** Es ist nichts zu tun: Vorhandene Einzeldateien werden weiter gelesen und zur Deduplizierung genutzt. Die tägliche Bereinigung übernimmt sie in Packs und löscht die Einzeldateien, jeweils erst nachdem die Kopie sicher auf der Platte liegt. Der zusätzliche Platzbedarf dabei liegt bei einem Pack. **Ein Zurück auf 0.3.2 ist danach nicht mehr möglich**, weil ältere Versionen Packs nicht lesen.

**Bereinigung mit Packs.** Ein Pack ohne benötigten Chunk wird gelöscht. Ein Pack, das zu mehr als 30 % aus nicht mehr benötigten Chunks besteht, wird umgepackt. Einzelne nicht mehr benötigte Chunks in einem sonst gebrauchten Pack bleiben bis dahin liegen; der freigegebene Platz kann deshalb etwas später erscheinen als früher.

**Verschieben:** Beim Wechsel des Speicherziels in einem Auftrag bietet Bastion an, vorhandene Sicherungen mitzunehmen. Außerdem geht es über **Speicher → Menü des Speicherziels → Sicherungen verschieben**, dort auch für Sicherungen ohne Auftrag. Daten werden kopiert, im Ziel geprüft und erst dann umgestellt. Den alten Platz gibt die nächste Bereinigung frei.

**Speicherziel fehlt:** Ist eine Freigabe oder Platte nicht eingehängt, schreibt Bastion nichts in den leeren Ordner. Sicherungen dorthin schlagen mit einer Meldung fehl und laufen weiter, sobald die Daten wieder da sind. Sind sie verloren, die Sicherungen dieses Speicherziels löschen. Danach legt Bastion es neu an.

---

## 6. Sicherungsaufträge

Unter **Sicherungen → Auftrag erstellen** führt ein Assistent durch die Schritte:

1. **Systeme:** Name vergeben, ganze Systeme oder einzelne Ordner wählen und Systeme oder einzelne VMs auswählen. Bei einem Host nimmt **Alle VMs, auch künftige** jede neue VM von selbst auf. Den Host selbst nur auswählen, wenn auch sein eigenes System gesichert werden soll. Das enthält seine Volumes mit Laufwerksbuchstaben, nicht den gemeinsamen Cluster-Speicher (CSV).
2. **Speicherziel:** Wohin gesichert wird.
3. **Zeitplan:** manuell, einmalig, stündlich bis monatlich, nach einem anderen Auftrag oder als Cron-Ausdruck (`0 22 * * *` = täglich 22:00). Es gilt die Zeit des Servers.
4. **Aufbewahrung:** eine feste Anzahl oder das GFS-Prinzip mit täglichen, wöchentlichen und monatlichen Ständen. Ohne Anzahl bleiben alle Sicherungen erhalten.
5. **Erweitert:** Bandbreite je System, Momentaufnahme sowie Laufwerke, Ordner und Dateien, die ausgelassen werden.
6. **Übersicht:** prüfen und anlegen.

- **Ganze Systeme und VMs** ist der Normalfall. Einzelne Dateien lassen sich auch daraus jederzeit zurückholen.
- **Einzelne Ordner** sichert nur die angegebenen Pfade, zum Beispiel `D:\Daten` oder `/srv/daten`. Ein defektes System lässt sich daraus nicht wiederherstellen. Fehlt ein Pfad auf einem System, sichert Bastion dort die übrigen und nennt ihn in der Meldung der Sicherung.
- **Durchsuchen** zeigt die Laufwerke, Ordner und Dateien des gewählten Systems. Der Agent liest sie in diesem Moment, auch während einer Sicherung. Das System muss dafür online sein. Für VMs, die über ihren Host gesichert werden, gibt es keinen Explorer.
- **Auslassen** kann man Laufwerke, Ordner und Dateien. Ein ausgelassener Ordner ist nach der Wiederherstellung leer vorhanden. Wer statt eines Pfads ein Muster eintippt, meint den gesicherten Ordner oder das Volume: `*.iso` lässt nur ISO-Dateien direkt darin aus.
- Auslagerungsdatei, Ruhezustand, temporäre Dateien und Update-Cache werden automatisch ausgelassen, beim Backup-Server selbst auch die lokalen Speicherziele.
- Bastion sichert die VMs eines Hosts in einem Vorgang. Ein zusätzlich gewählter Host bekommt einen eigenen Vorgang mit getrennter Aufbewahrung.
- Ist ein Rechner zur geplanten Zeit aus, versucht der Server **Wake-on-LAN**. Sonst läuft die Sicherung, sobald er online ist.
- **Gleichzeitige Sicherungen** (Verwaltung → Allgemein) begrenzt die Last auf dem Server.
- Sofort sichern: **Jetzt starten** im Menü eines Auftrags oder **Sicherung starten** im Menü eines Systems.
- Unter **Wiederherstellung** nimmt **Dauerhaft aufbewahren** eine Sicherung von der Aufbewahrung aus.

### Fehlgeschlagene Sicherungen

Unter **Aktivitäten → Verlauf** startet **Wiederholen** eine fehlgeschlagene Sicherung erneut, mit den aktuellen Einstellungen des Auftrags. Der neue Vorgang hat eine eigene Nummer.

Nach einem Verbindungsabbruch, einem Neustart des Agents oder einer Zeitüberschreitung wiederholt Bastion die Sicherung selbst: nach fünf, dann zehn, dann fünfzehn Minuten. Wie oft, steht unter **Verwaltung → Allgemein → Wiederholungen nach Fehlern**. Wiederherstellungen und abgebrochene Sicherungen wiederholt Bastion nicht von selbst.

---

## 7. Wie ein Backup abläuft

1. Der Server teilt dem Agent den Auftrag beim nächsten Poll mit (inkl. vorherigem Backup als Basis).
2. **Snapshot**
   - **Windows:** VSS-Requester mit Writern, Backup-Typ *COPY*.
     - SQL Server, Exchange, Hyper-V, Active Directory usw. schreiben ihre Daten vor dem Snapshot konsistent weg → **anwendungskonsistent**.
     - *COPY* kürzt keine Transaktionsprotokolle; andere Backup-Programme (z. B. SQL-Log-Sicherungen) bleiben unbeeinflusst.
     - Das Auftragsprotokoll zeigt „VSS-Snapshot mit Writern (anwendungskonsistent)“.
     - Sind die Writer nicht nutzbar, fällt Bastion auf einen Snapshot ohne Writer zurück und schreibt eine **Warnung** (Datenbanken dann nur absturzkonsistent).
   - **Linux:** LVM- oder btrfs-Snapshot; ohne beides läuft das Backup ohne Snapshot mit Warnung.
3. **Lesen:** Unveränderte Dateien (Größe und Zeitstempel gleich) werden aus dem vorherigen Backup übernommen, ohne sie zu lesen. Nur geänderte Dateien werden gelesen und in Chunks zerlegt.
4. **Übertragen:** Der Agent fragt, welche Chunks dem Speicherziel fehlen, und lädt nur diese hoch.
5. **Abschluss:** Snapshot-Beschreibung an den Server, Index für den Backup-Browser wird erzeugt, Snapshot wird freigegeben.

---

## 8. Wiederherstellung

Unter **Wiederherstellung** im Menü einer Sicherung **Wiederherstellen** wählen, dann die Art. Die Rechte dafür stehen unter [Rollen](#rollen).

### Dateien und Ordner
**Einzelne Dateien und Ordner** wählen, Dateien suchen oder im Verzeichnis anklicken.
- Ziel: ursprünglicher Ort oder ein anderer Ordner, auch auf einem anderen System.
- Für vorhandene Dateien festlegen: beide behalten, vorhandene behalten oder überschreiben.
- Verknüpfungen, die im Ziel schon liegen, werden nicht durchschrieben. Die betroffenen Dateien stehen als Fehler im Protokoll.
- In einem anderen Ordner entfallen unter Linux SUID-/SGID-Rechte, Gerätedateien und Sicherheitsattribute (`security.*`), und der Zielordner behält seine eigenen Rechte.
- Geöffnete Dateien ersetzt Bastion beim nächsten Neustart.
- Einzelne Dateien und Ordner (als ZIP) lassen sich direkt herunterladen.
- Die Suche geht über das ganze Volume: `rechnung`, `*.pdf`.

### Ganzes System
**Ganzes System** wählen, dann den Weg:

- **Rettungsmedium:** für neue Hardware oder wenn der Rechner nicht mehr startet. Nach dem Start zeigt Bastion einen Code, der am [Rettungssystem](#bedienung) eingegeben wird.
- **Laufendes System zurücksetzen:** Der Rechner startet selbst in das Rettungssystem und wird überschrieben. Neustart und Hinweis für angemeldete Benutzer sind einstellbar.

**Ablauf im laufenden Betrieb:**
1. Der Agent lädt WinPE, bindet Netzwerk- und Speichertreiber des Rechners ein und richtet einen **einmaligen** Start ein (Windows: BCD-Ramdisk + `bootsequence`, Linux: `grub-reboot`).
2. Der Agent speichert dabei die **aktuellen Netzwerkeinstellungen** (IP, Präfix, Gateway, DNS je Netzwerkkarte) im Auftrag.
3. Nach der Vorwarnzeit startet der Rechner neu in die Rettungsumgebung (läuft im RAM).
4. **Netzwerk in der Rettungsumgebung:**
   - Karten mit vorher fester IP bekommen diese sofort.
   - Sonst DHCP (bis 25 s), danach Rückfall auf die zuletzt bekannte Adresse.
   - Ist der Server trotzdem nicht erreichbar: Menü mit „Netzwerk einstellen“, „Erneut verbinden“, „Neustart in das bisherige System“. Die Festplatte ist bis dahin unverändert.
5. Partitionieren, Image einspielen, bootfähig machen, Neustart. Fortschritt live in der Weboberfläche.

**Andere Plattengröße:** Nötig sind die belegten Daten + 10 % Reserve (mindestens 1 GB) + Boot-Partitionen. Bei größeren Platten wächst die Systempartition mit. BIOS/MBR ↔ UEFI/GPT wird automatisch angepasst.

**Tipp:** Ist der Zielrechner ein Klon eines noch laufenden Systems, vor dem ersten Start das Netzwerk trennen (gleicher Name/IP).

### Virtuelle Maschine
**Als neue virtuelle Maschine** wählen, dann Zielhost, Namen, Speicher und Netzwerk:

- **Test:** ohne Netzwerk
- **Neue Maschine:** Das Original bleibt in Betrieb.
- **Original ersetzen:** Das Original muss seit zehn Minuten aus sein.

Ziel ist ein Hyper-V- oder Proxmox-Host mit Agent. Auch ein gesichertes physisches System lässt sich so als VM starten. Welche Quelle zu welchem Ziel passt: [VMs und Systemabbilder](docs/WIEDERHERSTELLUNG.md).

### Exportdatei: Sicherung ohne Verbindung zum Server

Eine Exportdatei (`*.bastion`) enthält eine Sicherung vollständig und verschlüsselt. Sie hilft überall, wo Rechner und Bastion-Server nicht miteinander sprechen können, und eignet sich zum Weglegen, zum Beispiel auf Band.

| Aufgabe | So geht es |
|---|---|
| Sicherung in eine Datei schreiben | **Wiederherstellung** → Menü der Sicherung → „Exportieren“. Ziel ist der Browser-Download oder ein Ordner des Servers, etwa eine USB-Platte (nur Administratoren). Bei der Sicherung eines Hosts lässt sich eine einzelne VM wählen |
| System daraus wiederherstellen | Datei ins Hauptverzeichnis einer Platte oder in einen Ordner darin legen, Rechner vom [Rettungssystem](#bedienung) starten, „Von Datenträger wiederherstellen“. Netzwerk und Server sind nicht nötig |
| Rechner ohne Verbindung sichern | Agent-Programm auf eine USB-Platte kopieren und auf dem Rechner als Administrator bzw. root `bastion-agent backup-file --to E:\` ausführen. Eine Installation ist nicht nötig. Mit `--path` werden nur einzelne Ordner gesichert |
| Datei auf einen Server übernehmen | **Wiederherstellung** → „Datei importieren“, vom eigenen Computer oder von einem Pfad auf dem Server. Danach verhält sie sich wie jede andere Sicherung |
| Datei prüfen | `bastion-agent check-file DATEI` liest alles und vergleicht die Prüfsummen |

- **Das Passwort steht nirgends auf dem Server.** Ohne es ist die Datei wertlos. Mindestens 12 Zeichen.
- Die Datei enthält immer alles, was zur Sicherung gehört, auch bei einer Folgesicherung.
- FAT32 erlaubt nur Dateien bis 4 GB. USB-Platten mit NTFS oder exFAT formatieren.
- Eine unvollständig kopierte oder veränderte Datei wird abgelehnt. Während des Schreibens heißt sie `….teil`.
- Beim Import ordnet Bastion die Sicherung dem bekannten System zu. Kennt es das System nicht, legt es einen Eintrag ohne Agent an. Eine Sicherung, die schon vorhanden ist, wird nicht doppelt importiert.
- Rettungsmedien aus 0.6.0 und älter kennen den Menüpunkt noch nicht. Bitte neu bauen.
- USB-Platten gehören nie zur Sicherung des Systems, interne Platten schon.
- Dateisicherungen lassen sich nur über einen Server zurückholen, das Rettungssystem stellt ganze Systeme und VMs wieder her.

---

## 9. Rettungssystem (WinPE / Linux / PXE)

### Erstellen auf einem anderen PC (Server ohne Internet)

Der Bau braucht Internet (Windows ADK bzw. Debian-Paketquellen), der Bastion-Server nicht:

1. **Verwaltung → Rettungssysteme** → „Build-Paket herunterladen“ (Windows oder Linux). Das Paket enthält das Bauskript, den aktuellen Agent und Adresse und Zertifikat-Fingerabdruck dieses Servers.
2. Auf einen PC mit Internet bringen. Er muss den Bastion-Server nicht erreichen. Entpacken und nach `LIESMICH.txt` bauen:
   - Windows (ADK + WinPE-Add-on): `bauen.cmd` als Administrator. Treiber (z. B. VirtIO, RAID/NVMe) vorher in den Ordner `treiber` legen.
   - Debian/Ubuntu: `sudo bash bauen.sh`
3. Das Ergebnis `bastion-rescue-winpe-upload.zip` bzw. `bastion-rescue-linux-upload.tar.gz` unter **Rettungssysteme** → „Rettungssystem hochladen“ auswählen.

Bastion prüft beim Hochladen, dass die Datei mit dem Build-Paket dieses Servers gebaut wurde (Zertifikat-Fingerabdruck) und dass die Dateien das richtige Format haben. Erst dann ersetzt es die vorhandenen Dateien. Die Seite zeigt, mit welcher Agent-Version das Rettungssystem gebaut wurde, und warnt, wenn ein neuerer Agent bereitsteht.

### Erstellen von Hand

| | Befehl | Ergebnis |
|---|---|---|
| Windows | `rescue\winpe\build.ps1 -Server … -Fingerprint … -Agent dist\windows-amd64\bastion-agent.exe -Out <data>\rescue` | `winpe.wim`, `winpe-bcd`, `winpe-boot.sdi`, `bastion-rescue-winpe.iso` |
| Linux | `sudo rescue/linux/build.sh --server … --fingerprint … --agent dist/linux-amd64/bastion-agent --out <data>/rescue` | Kernel, initrd, ISO |
| PXE | `rescue\pxe\fetch-ipxe.ps1 -Out <data>\pxe`, dann unter **Rettungssysteme** einschalten | iPXE-Menü per proxyDHCP |

- WinPE braucht Windows ADK + WinPE-Add-on. Die Befehle mit eingesetzter Adresse und Fingerabdruck zeigt die Seite **Rettungssysteme**.
- **Nach jedem Agent-Update das WinPE neu bauen**, damit Rettungsprogramm und Agent zusammenpassen.
- **Bauen auf dem Server:** Ist auf dem (Windows-)Server das ADK mit WinPE-Add-on installiert, baut die Seite **Rettungssysteme** das WinPE per Knopf („Auf dem Server erstellen“) als Vorgang mit Protokoll. Nach einem Server-Update geschieht das automatisch, wenn bereits ein WinPE vorhanden ist (Einstellung `auto_rescue_build`). Zusätzliche Treiber (z. B. VirtIO für virtuelle Maschinen) aus `<data>\rescue\drivers` werden eingebunden. Die vorhandenen Dateien werden erst nach einem vollständigen Bau ersetzt.
- Warnungen „Optionale WinPE-Pakete nicht hinzugefügt“ sind unkritisch.

### Bedienung
Vollbild-Oberfläche, Pfeiltasten, Enter, Esc. Tastatur Deutsch (umschaltbar auf US).

| Menüpunkt | Zweck |
|---|---|
| Von Datenträger wiederherstellen | [Exportdatei](#exportdatei-sicherung-ohne-verbindung-zum-server) von einer Platte dieses Rechners, ohne Netzwerk. Der Datenträger mit der Datei wird nicht als Ziel angeboten |
| Backup auswählen | als Bastion-Administrator anmelden, Rechner und Image wählen |
| Wiederherstellungs-Code | 8-stelligen Code aus der Weboberfläche ([Ganzes System](#ganzes-system) → Rettungsmedium) eingeben |
| Netzwerk einstellen | DHCP oder statisch (IP/Präfix, Gateway, DNS) |
| Server-Adresse ändern | falls der Server umgezogen ist |
| Tastatur umschalten | DE ↔ US |
| Beenden | Eingabeaufforderung zur Diagnose (`wpeutil reboot` zum Neustart) |

Vor dem Start: Zusammenfassung mit neuem Partitionsplan und rote Sicherheitsabfrage („JA“).

---

## 10. Restore-Prüfung

Beantwortet die Frage „Lässt sich dieses Backup im Ernstfall wirklich zurückspielen?“, ohne etwas zu schreiben.

Ablauf (auf dem Server, als eigener Vorgang):
1. Alle Verzeichnisbäume werden gelesen.
2. **Jeder** Datenblock wird gelesen, entschlüsselt und gegen seine Prüfsumme geprüft.
3. Bei Image-Backups zusätzlich:
   - Datenträger-Layout vorhanden (nötig für leere Festplatten)
   - Windows: `Windows\System32\config\SYSTEM`, `ntoskrnl.exe`, `winload.efi`/`winload.exe`
   - Linux: `/etc/fstab`, Kernel `/boot/vmlinuz*`

Ergebnis:
- **Geprüft**, **Nicht geprüft** oder **Beschädigt** unter **Wiederherstellung → Sicherungsstände**, Einzelheiten nach einem Klick auf die Sicherung
- bei Fehlern E-Mail-Benachrichtigung (wie bei fehlgeschlagenen Backups)

Starten:
- von Hand: **Wiederherstellung** → Menü der Sicherung → **Integrität prüfen**
- automatisch: täglich um `verify_time` (Standard 04:30) wird das **neueste Backup jedes Rechners** geprüft, wenn dessen letzte Prüfung älter als `verify_days` (Standard 7) ist. `verify_days = 0` schaltet das ab. Beides steht unter **Verwaltung → Updates und Wartung**.

Dauer: etwa 1,5 Minuten für ein 13-GB-Image (abhängig von Speicherziel und CPU). Es läuft immer nur eine Prüfung gleichzeitig.

**Gesamten Speicher prüfen** (Verwaltung → Updates und Wartung) liest dagegen alle Chunks aller Speicherziele, unabhängig von einzelnen Sicherungen. Täglich läuft das mit der [Einstellung](#13-einstellungen-referenz) `scrub_time`.

---

## 11. Server-Sicherung und Notfall-Wiederherstellung des Servers

### Warum
Die Backups sind mit `keys\repo.key` verschlüsselt. Geht der Server verloren (Hardwaredefekt, Ransomware) und mit ihm Schlüssel und Datenbank, sind **alle Backups wertlos** – auch die auf dem NAS.

### Was gesichert wird
Eine Datei `bastion-server-JJJJMMTT-hhmmss.bsb` mit:
- Datenbank (konsistente Kopie im laufenden Betrieb)
- `repo.key`, `signing.key`, `vault.key`
- TLS-Zertifikat und -Schlüssel (damit die Agents dem neuen Server vertrauen)

Die Datei ist mit einem **eigenen Passwort** verschlüsselt (scrypt + AES-256-GCM).

### Einrichten
**Verwaltung → Updates und Wartung → Sicherung des Backup-Servers**:
1. Passphrase festlegen (mind. 12 Zeichen). **Getrennt vom Server aufbewahren** (Passwort-Safe, Tresor). Ohne sie ist die Sicherung nutzlos.
2. Uhrzeit wählen (Standard 02:15).
3. „Jetzt sichern“ für eine erste Sicherung.

Danach wird täglich in **jedes** Speicherziel unter `server-backup\` geschrieben; die letzten 14 bleiben erhalten. Bastion warnt, wenn alle Kopien nur auf dem Server selbst liegen. „Herunterladen“ liefert eine aktuelle Sicherung zum Ablegen an einem weiteren Ort.

### Notfall: Server neu aufbauen
1. Neuen Server installieren, möglichst mit **derselben IP-Adresse bzw. demselben DNS-Namen**.
2. Speicherziele erreichbar machen (NAS-Freigabe, Laufwerke unter denselben Pfaden/Laufwerksbuchstaben).
3. `bastion-server.exe` kopieren und als Administrator ausführen:
   ```powershell
   bastion-server.exe restore -from "\\NAS\Backups\Bastion" -data C:\BastionData
   ```
   - `-from`: Ordner eines Speicherziels (die neueste Sicherung wird gewählt) oder eine `.bsb`-Datei
   - Passwort wird abgefragt (oder Umgebungsvariable `BASTION_RESTORE_PASSPHRASE`)
   - `-force`: vorhandene Daten überschreiben (alte Dateien werden in `*.before-restore-*` umbenannt)
   - Bei SMB-Freigaben vorher ggf. `net use \\NAS\Backups /user:…` ausführen
4. Dienst einrichten:
   ```powershell
   bastion-server.exe -install-service -data C:\BastionData
   ```
5. Beim ersten Start übernimmt der Server automatisch alle Backups, die **nach** der Server-Sicherung entstanden sind (aus `snapshots\*.json` der Speicherziele, nur wenn alle Datenblöcke vorhanden sind).
6. Agent-Programme bereitstellen und WinPE neu bauen. Das Debian-Paket bringt die Agent-Programme mit, unter Windows übernimmt sie `bastion-server.exe update` ([Kapitel 17](#17-wartung-und-updates)).

Die Agents verbinden sich von selbst wieder, sobald der Server unter der alten Adresse erreichbar ist (gleicher Zertifikats-Fingerabdruck).

### Testen
Den Ablauf regelmäßig auf einer Test-VM durchspielen: `restore` in ein leeres Datenverzeichnis, Server starten (ggf. mit anderem `-listen`-Port), Backups im Browser öffnen.

---

## 12. Weboberfläche

| Seite | Inhalt |
|---|---|
| Übersicht | Was zu erledigen ist, Cluster und Nodes mit Zustand, Speicherbelegung, Sicherungen der letzten 30 Tage |
| Systeme | Nach Cluster gruppiert, VMs ausklappbar, Schnellfilter (offline, Sicherung überfällig, Update verfügbar), System hinzufügen, Einzelheiten |
| Sicherungen | Aufträge anlegen, ändern und starten, Zeitplan |
| Wiederherstellung | Sicherungsstände, durchgeführte Wiederherstellungen, Tests, Acronis-Import |
| Aktivitäten | Laufende Vorgänge, Verlauf mit Protokoll, abbrechen und wiederholen |
| Speicher | Speicherziele, Belegung |
| Verwaltung | Allgemein, Auslastung, Benutzer, Freigaben, Protokolle, Benachrichtigungen, Netzwerk, Zertifikate, Updates und Wartung, Agent-Verteilung, Rettungssysteme |
| Handbuch | Dieses Handbuch mit Suche, zum Drucken oder Speichern als PDF |

- Die Seiten aktualisieren sich von selbst.
- Ein Klick auf einen Namen zeigt die Einzelheiten, das Dreipunktmenü die möglichen Aktionen.
- Das Suchfeld oben findet Seiten, Systeme und Aufträge.
- Unter **Zu erledigen** steht nur, was gerade nicht in Ordnung ist. Eine Meldung verschwindet mit ihrer Ursache.
- Ein System gilt als **Sicherung überfällig**, wenn die letzte Sicherung älter ist als unter **Verwaltung → Benachrichtigungen** eingestellt. Eine aktuelle Sicherung ist noch kein Beweis, dass sie sich zurückspielen lässt. Dafür gibt es die [Restore-Prüfung](#10-restore-prüfung) und die [Tests](#wiederherstellungstest-je-system).

### Rollen

| Rolle | Darf |
|---|---|
| Auditor | alles ansehen, nichts ändern |
| Backup-Operator | sichern, prüfen, Dateien wiederherstellen |
| Restore-Operator | Dateien, Systeme und VMs wiederherstellen, Sicherungen prüfen und exportieren |
| Administrator | alles außer den Punkten der nächsten Zeile |
| Superadministrator | zusätzlich Administratoren anlegen und entfernen, Active Directory, Löschschutz, Abmeldezeit |

- Das erste Konto ist Superadministrator. Beim Update auf diese Version werden vorhandene Administratoren einmalig zu Superadministratoren. **Achtung:** Ältere Versionen kennen diese Rolle nicht. Vor einem Schritt zurück eine Server-Sicherung von vor dem Update bereithalten.
- Ein lokaler Superadministrator bleibt immer bestehen, damit die Anmeldung auch ohne Domäne klappt.
- Ohne Eingabe endet die Sitzung nach 30 Minuten (`session_idle_minutes`). Die automatische Aktualisierung der Seite zählt nicht als Eingabe.

### Anmeldung mit Active Directory

**Verwaltung › Benutzer › Active Directory:** Domäne, Domänencontroller und je Rolle eine Gruppe eintragen, speichern und mit einem Konto testen.

- Anmelden geht mit `name`, `name@domäne` oder `DOMÄNE\name`. Ein lokales Konto gleichen Namens hat Vorrang.
- Verschachtelte Gruppen zählen mit, die primäre Gruppe eines Kontos (meist „Domänen-Benutzer“) nicht. Wer in mehreren Gruppen ist, erhält die höchste Rolle.
- Die Verbindung ist immer verschlüsselt: LDAPS (636), sonst StartTLS (389). Der Domänencontroller braucht dafür ein Zertifikat. Vertraut ihm der Server nicht, nennt die Testmeldung den Fingerabdruck. Diesen am Domänencontroller vergleichen und dann unter „Vertraute Zertifikate“ eintragen.
- Bastion speichert kein Domänenpasswort. Die Rolle wird bei jeder Anmeldung neu bestimmt. Eine Änderung im AD wirkt also erst bei der nächsten Anmeldung. Soll jemand sofort draußen sein, das Konto unter **Benutzer** entfernen.

### Löschschutz

**Verwaltung › Freigaben › Löschschutz**

- **Freigabe durch eine zweite Person** (eingeschaltet): Wer eine Sicherung von Hand löscht, stellt einen Antrag. Ein anderer Administrator genehmigt ihn unter **Freigaben**. Den eigenen Antrag kann man nur zurückziehen. Auch das Abschalten braucht diese Freigabe. Dafür sind zwei Administratorkonten nötig. Ein lokales Konto, das jünger ist als der Antrag, darf nicht genehmigen.
- **Sperrfrist** (aus): Neue Sicherungen lassen sich so viele Tage nicht löschen, auch nicht mit Freigabe oder durch die Aufbewahrungsregel. Der Speicherbedarf steigt entsprechend. Eine spätere Änderung gilt nur für neue Sicherungen.
- Aufbewahrungsregeln löschen ohne Freigabe.
- Der Schutz gilt in Bastion. Wer Zugriff auf den Server selbst oder das Speicherziel hat, kann Dateien weiterhin löschen.

### Wiederherstellungstest je System

Unter **Wiederherstellung → Tests** wählen Administratoren System und Testart. Jede Testart hat einen eigenen Verlauf und Zeitplan. Die Datenprüfung liest die neueste Sicherung der gewählten Art vollständig und prüft die Prüfsummen auf dem Bastion-Server. Sie schreibt keine Dateien zurück und bestätigt keinen Systemstart. Bei Host-Sicherungen steht der Starttest am jeweiligen Gast zur Verfügung.

Für **Systemabbild starten** benötigt der Testhost zusätzlich ein Rettungsnetz mit DHCP und Zugriff auf Bastion sowie das passende Rettungsmedium. Nur während der Wiederherstellung hat das Rettungssystem Netzwerkzugriff. Vor dem Start des wiederhergestellten Systems entfernt der Agent das Rettungsmedium und alle Netzwerkkarten. Die Testkopie bekommt zwei CPUs und 2 GiB RAM für Linux oder 4 GiB für Windows.

### Isolierter VM-Starttest

Unter **Wiederherstellung → Tests** („VM starten“) können Administratoren die neueste Sicherung eines Gasts einmalig, täglich oder an einem Wochentag prüfen. Die Uhrzeit gilt in der angezeigten Serverzeitzone. Der Test folgt der VM-ID auch nach Umbenennungen.

1. Einen Online-Testhost mit aktualisiertem Agent auswählen. Für Proxmox zusätzlich den Plattenspeicher festlegen. Hyper-V verwendet den lokalen Standardpfad ohne Clusterrolle.
2. **Jetzt testen** oder **Zeitplan anlegen** wählen. Prüfen, ob genug Platz für den virtuellen Umfang der Testplatten und den Startspeicher der VM verfügbar ist. Der Agent verlangt jeweils 1 GiB Reserve.
3. Der Agent stellt die gesicherten Platten in einer neuen VM mit zufälligem Namen unter `btest-` ohne Netzwerkkarten wieder her. Nach dem Start wartet er höchstens fünf Minuten auf eine Antwort des QEMU-Gastagenten oder den Hyper-V-Heartbeat. Ein fehlender Gastdienst kann auch bei einem laufenden Betriebssystem zu einem negativen Ergebnis führen. Anwendungen und Netzwerkdienste werden dabei nicht geprüft.
4. Der Agent entfernt die Testkopie nach dem Versuch auch bei Abbruch oder Fehler. Nach einem Ausfall des Hosts oder des Agents den im Protokoll genannten Namen und die Testplatten kontrollieren. Status und Protokoll stehen unter **Aktivitäten**.

---

## 13. Einstellungen (Referenz)

Einstellungen ohne Eintrag in der letzten Spalte fehlen in der Oberfläche. Ein Administrator setzt sie über die Schnittstelle (`PUT /api/settings`).

| Schlüssel | Standard | Bedeutung | Unter **Verwaltung** |
|---|---|---|---|
| `public_url` | automatisch | Adresse, unter der Agents den Server erreichen | Allgemein |
| `max_parallel_backups` | 10 | gleichzeitige Backups | Allgemein |
| `bandwidth_kbps` | 0 | Bandbreite je System in KB/s, 0 = unbegrenzt | Allgemein |
| `backup_retries` | 1 | Automatische Backup-Wiederholungen, 0 bis 3 (0 = aus) | Allgemein |
| `job_stall_minutes` | 30 | laufender Auftrag gilt als fehlgeschlagen, wenn sich der Rechner so lange nicht meldet; 0 = nie | Allgemein |
| `keep_jobs_days` | 180 | abgeschlossene Aufträge samt Protokoll löschen; 0 = nie | Allgemein |
| `keep_audit_days` | 730 | Audit-Protokoll löschen; 0 = nie | Allgemein |
| `monitor_token` | leer | Token für `GET /api/monitor` (mindestens 16 Zeichen); leer = Endpunkt aus | Benachrichtigungen |
| `skip_offline_days` | 30 | Zeitplan überspringt Rechner, die so lange offline sind (nur bei Ziel „alle“ oder Gruppe); 0 = nie | Allgemein |
| `queue_expire_hours` | 24 | nicht abgeholtes geplantes Backup gilt danach als fehlgeschlagen; 0 = nie | Allgemein |
| `session_idle_minutes` | 30 | Abmeldung ohne Eingabe; 0 = erst nach zwölf Stunden | Allgemein |
| `delete_approval` | 1 | Löschen von Hand braucht eine [zweite Person](#löschschutz) | Freigaben |
| `lock_days` | 0 | Sperrfrist neuer Sicherungen in Tagen; 0 = aus | Freigaben |
| `ad_*` | leer | [Anmeldung mit Active Directory](#anmeldung-mit-active-directory) | Benutzer |
| `ldap_fingerprints` | leer | vertraute Zertifikate von Domänencontrollern (SHA-256, durch Leerzeichen getrennt) | Benutzer |
| `ldap_insecure` | 0 | 1 = AD-Suche ohne Zertifikatsprüfung; gilt nicht für die Anmeldung |  |
| `auto_update_agents` | 0 | 1 = nach einem Server-Update erhalten alle Agents die neue Version | Updates und Wartung |
| `auto_rescue_build` | 1 | nach einem Server-Update ein vorhandenes WinPE-Rettungssystem neu bauen; 0 = aus | Updates und Wartung |
| `gc_time` | 03:30 | tägliche Bereinigung (nicht mehr benötigte Chunks löschen) | Updates und Wartung |
| `scrub_time` | aus | tägliche Integritätsprüfung aller Chunks | Updates und Wartung |
| `verify_time` | 04:30 | Uhrzeit der automatischen Restore-Prüfung | Updates und Wartung |
| `verify_days` | 7 | Prüfabstand je Rechner, 0 = aus | Updates und Wartung |
| `rollout_retry_minutes` | 15 | Abstand der Wiederholungen bei der Verteilung | Allgemein |
| `rollout_retry_hours` | 24 | Zeitraum der Wiederholungen, 0 = keine | Allgemein |
| `notify_*`, `smtp_*` | – | E-Mail-Benachrichtigung | Benachrichtigungen |
| `notify_stale_days` | 3 | Warnung bei Rechnern ohne Backup | Benachrichtigungen |
| `pxe_*` | aus | PXE-Dienste | Rettungssysteme |
| Server-Sicherung | 02:15 | [Passphrase und Uhrzeit](#einrichten-1) | Updates und Wartung |

---

## 14. Kommandozeile (Referenz)

### bastion-server
```
bastion-server [-data DIR] [-listen :8443] [-http 127.0.0.1:8080] [-pxe]
bastion-server -install-service -data DIR [-listen :8443]
bastion-server restore -from <Datei|Ordner> [-data DIR] [-force]
bastion-server update -from <Release-Ordner> [-data DIR] [-exe PROGRAMM] [-no-restart] [-force]
bastion-server -version
```

### bastion-agent
```
bastion-agent install --server URL --token TOKEN [--fingerprint SHA256] [--force]
bastion-agent enroll  --server URL --token TOKEN [--fingerprint SHA256]   nur anmelden, kein Dienst
bastion-agent uninstall
bastion-agent run          im Vordergrund (Diagnose)
bastion-agent status
bastion-agent backup-file [--to ORDNER] [--path PFAD]...   ohne Server in eine Exportdatei sichern
bastion-agent check-file DATEI                             Exportdatei prüfen
bastion-agent rescue [--auto]
bastion-agent version
```

`backup-file` und `check-file` fragen das Passwort ab. Skripte übergeben es in der Umgebungsvariable `BASTION_FILE_PASSPHRASE`.

Agent-Dateien:

| | Windows | Linux |
|---|---|---|
| Programm | `C:\Program Files\Bastion\bastion-agent.exe` | `/opt/bastion/bastion-agent` |
| Konfiguration/Protokoll | `C:\ProgramData\Bastion\` (`agent.log`) | `/var/lib/bastion/` |
| Dienst | `BastionAgent` | `bastion-agent` (systemd) |

---

## 15. Netzwerk und Firewall

| Richtung | Port | Zweck |
|---|---|---|
| Clients → Server | TCP 8443 | Agents, Weboberfläche, Rettungssystem |
| Server → Clients | TCP 445 | Verteilung per SMB (nur bei Push) |
| Server → Clients | TCP 5986 (5985) | Verteilung per WinRM (nur bei Push) |
| Server → Clients | TCP 22 | Verteilung per SSH (nur bei Push) |
| Server → Clients | UDP 9 (Broadcast) | Wake-on-LAN |
| Clients → Server | UDP 67, 69, 4011, TCP 8080 | PXE (optional) |
| Server → DC | TCP 389/636 | AD-Suche und Anmeldung (optional) |
| Server → NAS | TCP 445 | SMB-Speicherziele |

---

## 16. Sicherheit

- **Agents:** melden sich einmalig mit einem Token an, erhalten ein eigenes Geheimnis, prüfen das Server-Zertifikat per Fingerabdruck. Konfiguration nur für SYSTEM/Administratoren lesbar.
- **Updates:** mit Ed25519 signiert; der Agent prüft Signatur und Prüfsumme.
- **Rettungsumgebung:** einmaliges Token, 48 Stunden gültig, nur für ein Backup.
- **Repository:** AES-256-GCM je Chunk (Chunk-ID als Zusatzdaten), Manipulationen fallen beim Lesen auf.
- **Server-Sicherung:** scrypt-abgeleiteter Schlüssel + AES-256-GCM; Passwort verschlüsselt in der Datenbank (für die tägliche Sicherung).
- **Exportdatei:** scrypt-abgeleiteter Schlüssel + AES-256-GCM, eigener Zufallsschlüssel je Datei. Nur der Dateiname verrät Rechner und Zeitpunkt.
- **Weboberfläche:** Argon2id-Passwörter, Brute-Force-Schutz, CSRF-Schutz, Audit-Protokoll, [Rollen](#rollen) und [Löschschutz](#löschschutz).
- **Zugangsdaten für die Verteilung:** verschlüsselt mit `vault.key`.
- Empfehlung: Server nicht in der Domäne betreiben bzw. mit eigenem Admin-Konto, NAS-Freigabe nur für das Bastion-Konto beschreibbar.

---

## 17. Wartung und Updates

**Server aktualisieren**

Unter Windows das Release-Archiv entpacken und als Administrator ausführen:
```powershell
.\bastion-server.exe update -from <Ordner>
```
`update` erledigt alles in einem Schritt:

1. Agent-Pakete aller Plattformen nach `<data>\agents` (der Server bietet sie danach zum Update an)
2. Rettungsskripte und Dokumentation neben das Server-Programm
3. Server-Programm ersetzen; das alte bleibt als `bastion-server.exe.old` daneben liegen (Rückweg)
4. Dienst neu starten und warten, bis er läuft

Programm und Datenverzeichnis liest der Befehl aus dem eingerichteten Dienst. Datenbank-Änderungen werden beim Start automatisch nachgezogen. Nach dem Start in einer neuen Version

- baut der Server ein vorhandenes WinPE-Rettungssystem neu (Einstellung `auto_rescue_build`, Standard an),
- aktualisiert er die Agents, wenn `auto_update_agents` auf 1 steht (Standard aus).

**Server aus dem Debian-Paket:** einfach das neue Paket installieren (`sudo apt install ./bastion-server_x.y.z_amd64.deb`). Es stellt die neuen Agents bereit und startet den Dienst neu; `/etc/default/bastion-server` bleibt erhalten. `bastion-server update` lehnt eine Paket-Installation ab, weil dpkg sonst nichts von den geänderten Dateien weiß (`-force` überschreibt trotzdem).

**Agents von Hand aktualisieren:** **Verwaltung → Updates und Wartung → Veraltete jetzt aktualisieren** oder je System im Menü unter **Systeme**.

**Regelmäßig:**
- **Übersicht** ansehen: offene Punkte und Belegung der Speicherziele
- Status der Server-Sicherung unter **Verwaltung → Updates und Wartung** ansehen
- Beschädigte Sicherungen suchen: **Wiederherstellung → Sicherungsstände**, Filter **Beschädigt**
- Notfall-Wiederherstellung des Servers einmal im Jahr testen

---

## 18. Fehlerbehebung

| Symptom | Ursache / Lösung |
|---|---|
| Verteilung: „kein Zugriff auf ADMIN$“ | Remote-UAC, siehe [Kapitel 4](#4-agents-verteilen) |
| Verteilung: „erreicht 172.16.50.10:8443 nicht“ | Firewall auf dem Server (eingehend TCP 8443; Ubuntu: `sudo ufw allow 8443/tcp`) oder im Netz |
| Verteilung: „kann den Namen … nicht auflösen“ | Server-Adresse fehlt oder ist ein Name ohne DNS-Eintrag: unter **Verwaltung → Allgemein** die „Adresse für Agenten“ mit IP-Adresse oder DNS-Namen eintragen |
| Backup bleibt auf „geplant“ | Der Auftrag nennt den Grund: Rechner offline, Grenze „Gleichzeitige Sicherungen“ erreicht, Bereinigung oder Verschieben läuft. Steht nichts da, holt der Agent nicht ab: `agent.log` lesen |
| Backup startet eine bzw. zwei Stunden zu spät | Server steht auf UTC; Zeitpläne laufen in Serverzeit. Linux: `sudo timedatectl set-timezone Europe/Berlin`, dann Dienst neu starten |
| Einstellungen lassen sich nicht speichern | Die Meldung nennt das Feld. Leer = Standardwert; Uhrzeiten als HH:MM, Server-Adresse vollständig mit `https://` und Port |
| Verteilung bleibt auf „wartet“ | Rechner aus/nicht erreichbar; läuft automatisch weiter, „Erneut versuchen“ für sofort |
| Backup-Warnung „VSS-Writer nicht nutzbar“ | `vssadmin list writers` prüfen (Writer in Fehlerzustand → Dienst neu starten); Schattenkopie-Speicher prüfen (`vssadmin list shadowstorage`) |
| „es läuft bereits ein anderer Snapshot“ | anderes Backup-Programm gleichzeitig; Zeitplan verschieben |
| WinPE: keine IP-Adresse | Rettungssystem übernimmt die alte IP; sonst Menü „Netzwerk einstellen“. Keine Netzwerkkarte → Treiber fehlt (VM: e1000 statt virtio) |
| Image-Restore startet nicht in WinPE | Secure Boot / BitLocker-Abfrage am Rechner prüfen; Auftrag zeigt nach dem Neustart „Wiederherstellungsumgebung wurde nicht ausgeführt“ |
| Restore-Prüfung fehlgeschlagen: Datenblöcke fehlen | Speicherziel beschädigt oder Dateien gelöscht. **Gesamten Speicher prüfen** laufen lassen, neue Sicherung erstellen |
| Agent dauerhaft offline | Dienst `BastionAgent` läuft? `C:\ProgramData\Bastion\agent.log` lesen |
| Server startet nicht | `<data>\server.log` lesen |

Protokolle:
- Server: `<data>\server.log`
- Agent: `C:\ProgramData\Bastion\agent.log`
- Rettungssystem: Protokoll des Auftrags in der Weboberfläche
- Verteilung per SMB: `C:\Windows\Temp\bastion-install.log` auf dem Client (wird nach Auswertung gelöscht)

---

## 19. Grenzen

- **Abweichende Hardware:** Treiber werden nicht in das wiederhergestellte Windows injiziert (kein „Universal Restore“).
- **VSS:** ein Snapshot je Volume; Datenbanken mit Daten und Logs auf verschiedenen Volumes sind je Volume konsistent, nicht volumeübergreifend.
- **WinRE-Partition** wird nicht mitgesichert (`reagentc` nach dem Restore).
- **EFS-Dateien** werden übersprungen; BitLocker-Volumes werden unverschlüsselt wiederhergestellt.
- **Linux:** keine erweiterten MBR-Partitionen, kein mdadm-RAID.
- **Speicherziele:** lokal und SMB; kein S3 / unveränderlicher Speicher.
- **Restore-Prüfung** prüft Daten und Startdateien, startet das System aber nicht. Das macht der [Starttest](#isolierter-vm-starttest).
- Der Server hält das Verzeichnis aller Chunks im Arbeitsspeicher (rund 100 Byte je Chunk, also etwa 1 GB je 10 TB Repository bei 1 MB mittlerer Chunk-Größe). Sehr große Umgebungen (> 200 Rechner) brauchen außerdem eine externe Datenbank.

---

## 20. Überwachung von außen

`GET /api/monitor` liefert den Stand als JSON, für Checkmk, Nagios oder eigene Skripte. Einschalten unter **Verwaltung → Benachrichtigungen → Überwachung von außen**. Das Token erlaubt nur diese Abfrage.

```
curl -fsSk --pinnedpubkey 'sha256//…' -H "Authorization: Bearer monitor:<Token>" https://<server>:8443/api/monitor
```

| Feld | Bedeutung |
|---|---|
| `ok`, `problems` | Gesamtstand und Liste der Probleme im Klartext |
| `agents[]` | je Rechner: `online`, `last_backup`, `backup_age` (Sekunden, -1 = keins), `last_status`, `stale` |
| `storages[]` | je Speicherziel: `online`, `free`, `total`, `free_percent`, `used` |
| `failed_24h`, `running`, `damaged_backups` | fehlgeschlagene Backups der letzten 24 Stunden, laufende Aufträge, beschädigte Backups |
| `last_cleanup`, `last_server_backup` | Zeitpunkt der letzten Bereinigung und Server-Sicherung |

Als Problem gelten: Rechner ohne Backup oder mit zu altem Backup (`notify_stale_days`), letztes Backup fehlgeschlagen, Speicherziel nicht erreichbar oder unter 10 % frei, beschädigte Backups, Server-Sicherung nicht eingerichtet, fehlgeschlagen oder älter als drei Tage.
