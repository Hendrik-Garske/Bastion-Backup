# Datenbankkopien im Labor

Ein Administrator kann eine einzelne Datenbank aus einem zurückgeholten
Sicherungspaket als Datei exportieren. Der Bastion-Agent spielt die native
Sicherung samt Protokollen in einen kurzlebigen Container ohne Netzwerk ein.
Das Ergebnis liegt als neue Datei auf dem Exportagenten. Bastion verbindet
sich dazu mit keiner laufenden Datenbank.

Diese Funktion ist **experimentell und standardmäßig deaktiviert**.
Die native Basissicherung und das fortlaufende Protokollarchiv müssen bereits
existieren. Bastion übernimmt in diesem Entwurf die Dateisicherung des
vorbereiteten Pakets, die Auswahl, die isolierte Wiederherstellung und den
Export. Ein VM-Snapshot oder ein einzelner SQL-Dump reicht dafür nicht aus.

| System | Eingabe im Labor | Auswahl und Ergebnis |
| --- | --- | --- |
| [PostgreSQL 17](https://www.postgresql.org/docs/17/continuous-archiving.html) | Physische Basissicherung inklusive Backup-Manifest, 16-MiB-WAL-Segmente derselben Timeline | UTC-Zeit im angegebenen Intervall. Der Agent wartet auf die [Wiedergabepause](https://www.postgresql.org/docs/17/runtime-config-wal.html#RUNTIME-CONFIG-WAL-RECOVERY-TARGET) und schreibt einen Custom-Dump der gewählten Datenbank. |
| [MySQL 8.4](https://dev.mysql.com/doc/refman/8.4/en/point-in-time-recovery-positions.html) | Konsistenter SQL-Dump und vollständige Binlog-Dateien ab der Startposition | Aufgezeichnete Transaktionsgrenze, danach SQL-Export des gewählten Schemas. |
| [MariaDB 11](https://mariadb.com/docs/server/clients-and-utilities/logging-tools/mariadb-binlog/mariadb-binlog-options) | Konsistenter SQL-Dump und vollständige Binlog-Dateien ab der Startposition | Aufgezeichnete Transaktionsgrenze, danach SQL-Export des gewählten Schemas. |

Für MySQL und MariaDB gilt die Binlog-Position. Bastion verlangt eine
Ereignisgrenze nach einem XID-Commit und rundet einen Zeitpunkt zwischen
zwei erfassten Ständen nicht auf eine spätere Transaktion. Der Zeitstempel
in der Zuordnung stammt aus dem Sicherungsprozess. Er lässt sich aus
einer einzelnen Dateizeit nicht zuverlässig rekonstruieren.

Microsoft SQL Server ist in diesem Branch nicht freigeschaltet. Eine
Umsetzung benötigt eine zur Vollsicherung passende Kette von
Transaktionsprotokollen und einen eigenen [STOPAT-Test](https://learn.microsoft.com/en-us/sql/relational-databases/backup-restore/restore-a-sql-server-database-to-a-point-in-time-full-recovery-model).

## Voraussetzungen und Grenzen

- Dedizierter Testagent auf Windows oder Linux mit lokaler Docker Engine für
  Linux-Container. Docker-Zugriff ist privilegiert. Auf den Bastion-Server
  muss kein Docker-Socket durchgereicht werden.
- Ausschließlich eigene, vertrauenswürdige Sicherungen und geprüfte lokale
  Images. Datenbankarchive können ausführbare Inhalte enthalten. SHA-256
  prüft den Inhalt gegen das Manifest, authentisiert aber keinen Herausgeber.
- Arbeitsbereich, temporärer Ordner des Agenten und Ausgaben dürfen nur für
  autorisierte Konten zugänglich sein. Sie enthalten unverschlüsselte
  Daten. Die Ausgabe benötigt ein Dateisystem mit Hardlinks. Das Veröffentlichen
  einer gleichnamigen Datei schlägt fehl, auch bei gleichzeitigem Zugriff.
- Maximal 16 Pakete je Agent, 32 Datenbanken, 512 Protokolldateien und
  512 Zeitpunkte je Paket. Maximal 2 GiB Eingabedateien insgesamt, 2 GiB
  temporäres Dateisystem für die entpackte Instanz, 3 GiB Container-RAM und
  60 Minuten pro Export. Freien Platz für eine weitere Kopie der Eingabe
  und für die Ausgabe vorab auf dem Agenten prüfen.
- Der Testumfang schließt Standardinstallationen mit einfachen ASCII-Namen
  ein. Für PostgreSQL werden das Standarddatenverzeichnis, die Rolle
  `postgres` und ein Backup ohne externe Tablespaces vorausgesetzt.
  Zusätzliche Extensions, besondere Serverparameter oder Verschlüsselung
  benötigen einen dafür ausgelegten Wiederherstellungsprozess.
- Für MySQL und MariaDB ist die Ausgangslage eine dedizierte InnoDB-Instanz
  mit unverschlüsseltem Binlog v4, zeilenbasierter Protokollierung und
  synchron erfassten Positionen. Der Dump muss die benötigten Benutzerschemata
  einschließlich `CREATE DATABASE` und `USE` enthalten. Systemkonten, GTID-
  Migration, verteilte Transaktionen und instanzübergreifende Abhängigkeiten
  sind nicht Teil des beschriebenen Tests.

## Testumgebung einrichten

```sh
docker pull postgres:17-bookworm
docker pull mariadb:11
docker build -t bastion-pitr-mysql:local -f tools/pitr/mysql.Dockerfile tools/pitr
go build -o bastion-pitr ./cmd/bastion-pitr
```

Der MySQL-Build ergänzt das fehlende `mysqlbinlog` aus einem zur installierten
Serverversion passenden, signierten Client-Paket. Die Images werden zur
Wiederherstellung nur lokal aufgelöst. Die Tags im Labor vor einem Einsatz
auf Versionskompatibilität überprüfen.

1. Einen neuen geschützten Arbeitsbereich einrichten, etwa
   `/srv/bastion-recovery`. Darin die beiden Ordner `incoming` und `exports`
   anlegen. Auf einem Windows-Agent die Verzeichnisse über restriktive ACLs
   schützen.
2. Die Umgebungsvariable `BASTION_PITR_DIR` für den Agentdienst auf den
   absoluten Pfad des Arbeitsbereichs setzen und den Dienst neu starten.
3. Den Bereich außerhalb der Datenpfade produktiver Instanzen halten.
   Das Konto für die Wiederherstellung muss auf diese Instanzen nicht
   zugreifen können. Die Funktion lässt sich durch Entfernen der Variable
   und Neustart des Agenten wieder ausschalten.

## Ein Sicherungspaket erstellen

1. Einen neuen, leeren Paketordner für **eine** Kette anlegen. In diesem
   Ordner die abgeschlossene Basis und die vollständigen Protokolle ablegen.
   Nur Dateien aus derselben Instanz und derselben Kette verwenden.
2. Der native Sicherungsprozess legt im Paketordner eine `capture.json` ab.
   Das folgende Beispiel zeigt die Struktur für MySQL. Zeiten und Positionen
   sind Beispieldaten und müssen bei der Erfassung zusammengehören.

```json
{
  "engine": "mysql",
  "instance": "lager-test",
  "databases": ["inventory"],
  "base_at": "2026-12-10T09:00:00Z",
  "start_position": 851,
  "logs": ["binlog.000001", "binlog.000002"],
  "points": [
    {"time":"2026-12-10T09:05:00Z","log":"binlog.000002","position":436}
  ]
}
```

   Für `mysql` oder `mariadb` heißt die Basis `base.sql`. Ihre Startposition
   liegt in der ersten aufgeführten Datei. Reihenfolge und Commit-Grenzen
   müssen zur Basis passen. Im [isolierten Binlog-Test](../internal/pitr/testdata/binlog.sh)
   gibt es während der Zuordnung keine konkurrierenden Schreiber.

   Für `postgresql` heißt die Basis `base.tgz` und enthält die Dateien von
   `pg_basebackup` direkt an der Archivwurzel. `start_position` und `position`
   entfallen. `logs` enthält die 24-stelligen WAL-Dateinamen in lückenloser
   Folge. `points` gibt jeweils eine erreichbare UTC-Zeit und die letzte
   dafür benötigte vollständige WAL-Datei an. Das Archiv muss auch die
   nachfolgende Transaktion enthalten, an der der Server die Wiedergabe
   anhalten kann. Der [PostgreSQL-Test](../internal/pitr/testdata/postgres.sh)
   zeigt die Erfassung bei einer künstlichen Testinstanz.

3. `bastion-pitr seal /pfad/zum/paket` ausführen. Das Werkzeug schreibt
   einmalig `bastion-pitr.json` mit Dateigrößen und Prüfsummen. Das
   abgeschlossene Paket nicht mehr verändern.
4. Den Paketordner über einen Bastion-Dateisicherungsplan sichern. Später
   den **gesamten Ordner aus demselben Stand** an einen separaten Ort
   wiederherstellen und nach Prüfung als eigenen Unterordner in `incoming`
   bereitstellen. Erst vollständige Pakete dort ablegen.

## Export ausführen und prüfen

Unter **Wiederherstellungen → Datenbankkopien** die Datenbank, den Stand
und einen neuen Dateinamen wählen. Für PostgreSQL lässt sich alternativ eine
andere UTC-Zeit innerhalb des gemeldeten Intervalls eingeben. Über
**Weiter zur Prüfung** die Auswahl prüfen und **Export starten** wählen.
Nur Administratoren können Katalog und Export-API verwenden. Die gewöhnlichen
Auftrags- und Wiederherstellungsprotokolle enthalten Namen und Prüfdaten.

Der Agent validiert das Manifest erneut, kopiert und prüft die ausgewählten
Dateien und startet eine Instanz ohne Netzwerk mit schreibgeschützter
Eingabe. Ein fehlender Abschnitt oder ein abweichender Hash verhindert den
Export. Die gewählte Datenbank landet unter `exports`. Der Bericht hält die
WAL- bzw. Binlog-Position, den Dateinamen, die Größe und SHA-256 fest.
Nach einem Prozessabsturz temporäre Verzeichnisse, Container und unvollständige
Ausgaben auf dem dedizierten Testagenten prüfen.

**Abnahme im Labor** führt die Sicherung, Wiederherstellung und das erneute
Einlesen des Exports in einer weiteren leeren Instanz aus.

```sh
BASTION_PITR_LAB=1 go test -count=1 -v -run TestNativeReplay ./internal/pitr
go test -count=1 -run TestDatabaseCopyAuthorization ./internal/server
```

Die Basis enthält Datensatz 11. PostgreSQL muss zusätzlich 22 enthalten,
MySQL und MariaDB 22 und 23 über zwei Binlog-Dateien. Der erst danach
geschriebene Datensatz 33 muss in allen drei Exporten fehlen. Ohne die
Variable `BASTION_PITR_LAB` überspringt Go die Container-Tests.
