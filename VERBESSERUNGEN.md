# Verbesserungen: Sicherheit, Stabilität, Performance

Ergebnis einer Code-Durchsicht von Bastion Backup 0.3.0 (November 2026). Die Punkte stammen aus dem Lesen des Codes; reproduziert wurden nur die behobenen, und zwar mit den unten genannten Tests.

Funktions- und Dateiangaben beziehen sich auf den Stand nach Commit `1971b32`.

## Behoben (Commit `1971b32`)

| # | Problem | Lösung | Test |
|---|---|---|---|
| 1 | **Agent-Übernahme per Installations-Token.** Wer ein gültiges Token hatte, konnte sich mit Hostname und MAC eines vorhandenen Rechners anmelden und bekam dessen ID samt Zugriff auf dessen Backups. Der MAC-Vergleich war ein Teilstring-Vergleich, das Herunterzählen der Token-Nutzungen nicht atomar. | Jede Anmeldung bekommt eine neue ID. Ein Vorgänger mit gleichem Namen und exakt gleicher MAC wird nur in `agents.replaces` vermerkt; ein Administrator übernimmt den Verlauf per „Verlauf übernehmen“ (`handleAgentMerge`). Token-Nutzungen werden atomar gezählt. | `TestEnrollNoTakeover`, `TestEnrollTokenUses` |
| 2 | **Wiederherstellung schreibt außerhalb des Zielordners.** Pfade aus dem Verzeichnisbaum wurden ungeprüft an das Ziel gehängt (`../`, absolute Pfade, Einträge unterhalb eines zuvor wiederhergestellten Symlinks). Ausgeführt als root bzw. SYSTEM. | `internal/fsx/guard.go` prüft jeden Pfad und Hardlink-Ziel mit `filepath.IsLocal` und lehnt Einträge unterhalb wiederhergestellter Symlinks/Junctions ab. Gilt für Agent und Rettungsumgebung. ZIP-Downloads überspringen solche Namen. | `TestPathGuard` |
| 3 | **Ein kompromittierter Client konnte seine Backup-Historie löschen.** Zeitstempel und Plan-ID eines Snapshots kamen vom Agent, ein laufender Auftrag war nicht nötig; gefälschte Snapshots verdrängten über die Aufbewahrung die echten. | Snapshots werden nur für den laufenden Backup-Auftrag angenommen (eins pro Auftrag, `snapshots.job_id`). Plan, Art und Zeit kommen vom Server. | `TestSnapshotBoundToJob` |
| 4 | **Chunks ohne `fsync`.** Nach einem Stromausfall konnte eine leere oder halbe Datei unter dem endgültigen Namen liegen; `Has()` meldete sie als vorhanden, sie wurde nie neu hochgeladen. | `WriteDurable` in `internal/repo/store.go` schreibt mit `fsync` vor dem Umbenennen. Zu kurze Chunk-Dateien gelten als fehlend. | `TestTornChunkIsMissing` |
| 5 | **Defekte Chunks heilten nie.** Die Integritätsprüfung meldete sie nur; inkrementelle Backups übernahmen die Chunks unveränderter Dateien ungeprüft. | Defekte Chunks kommen nach `quarantine/`. Betroffene Backups werden als beschädigt markiert (`snapshots.damaged`) und nicht mehr als Basis für inkrementelle Backups verwendet, damit die Daten neu hochgeladen werden. Backups, die während der Prüfung laufen, werden beim Eintreffen nachgeprüft (`checkComplete`). Die Bereinigung bricht an bekannt beschädigten Backups nicht mehr ab. | `TestScrubQuarantine` |

Verhaltensänderung: Ein neu installierter Rechner startet ohne alten Verlauf, bis ein Administrator auf „Verlauf übernehmen“ klickt. Bis dahin ist sein erstes Backup vollständig.

## Behoben (nach 0.3.1)

| Problem | Lösung | Test |
|---|---|---|
| **Hängende Aufträge.** Ein Auftrag blieb `running`, bis der Agent wieder pollte. Fiel der Rechner mitten im Backup weg, wartete die Bereinigung jede Nacht zwei Stunden und brach ab; der Auftrag zählte dauerhaft gegen `max_parallel_backups`. | `jobs.updated` hält die letzte Meldung fest. `failStalledJobs` schließt Aufträge ohne Meldung nach `job_stall_minutes` (Standard 30). Meldet sich der Agent doch noch, bekommt er „Abbruch“ zurück. | `TestStalledJobFails` |
| **Verpasste Zeitpläne entfielen.** Der Zeitplaner begann bei jedem Start mit der aktuellen Uhrzeit. War der Server zur geplanten Zeit aus, fielen Backup, Bereinigung, Restore-Prüfung und Server-Sicherung ersatzlos aus. | Der Zeitplaner speichert seinen Stand (`sched_last`) und holt nach dem Start alles einmal nach, was in der Pause fällig war (höchstens 7 Tage zurück). | `TestScheduleCatchUp`, `TestCrossed` |
| **Server sicherte sein eigenes Repository.** Ein Image-Backup des Backup-Servers erfasst alle Laufwerke, auch die mit einem Speicherort. Die Chunks sind verschlüsselt, lassen sich also nicht deduplizieren; das Backup wuchs mit jedem Lauf um das Repository. | Der Server erkennt den Agent auf dem eigenen Rechner (Hostname und IP-Adresse) und gibt ihm die Pfade der lokalen Speicherorte und des Index-Caches als `exclude_paths` mit. Datenbank, Schlüssel und Zertifikat bleiben im Backup. Braucht einen Agent ab dieser Version; ältere ignorieren das Feld. | `TestOwnRepositoryExcluded`, `TestSameMachine`, `TestExcludeBelow` |
| **Ein unvollständiges Backup blockierte die Bereinigung.** Beim Annehmen eines Backups wurden nur die Chunks des Verzeichnisbaums geprüft. Fehlte später ein Chunk, brach die Bereinigung für den ganzen Speicherort mit „nichts gelöscht“ ab, jede Nacht. Auslösbar durch einen fehlerhaften oder kompromittierten Agent. | `handlePostSnapshot` prüft alle referenzierten Chunks und lehnt unvollständige Backups ab; das Vorgänger-Backup gilt dann als beschädigt, das nächste Backup liest alles neu. Die Bereinigung markiert ein Backup mit fehlendem Baum als beschädigt und läuft weiter, Volume für Volume. Bei jedem anderen Fehler (Speicherort nicht erreichbar, Lesefehler, falscher Schlüssel) löscht sie weiterhin nichts. | `TestIncompleteSnapshotRefused`, `TestCleanupSurvivesIncompleteBackup` |
| **Online-Status während langer Aufträge.** | `handleProgress` setzt `last_seen`. | `TestStalledJobFails` |

| **Anmeldebremse.** Zählte auch erfolgreiche Anmeldungen und nur pro Adresse; zehn Anmeldungen in fünf Minuten sperrten alle hinter derselben Adresse aus. Die Tabelle wuchs mit jeder Adresse. | Es zählen nur Fehlversuche: 10 pro Adresse, 30 pro Benutzername in fünf Minuten. Abgelaufene Einträge werden entfernt. | `TestLoginLimit` |
| **Sessions nach Passwortwechsel.** | Der Wechsel beendet alle anderen Sessions des Benutzers. Das Startpasswort steht nicht mehr im Server-Log, nur noch in der Datei. | `TestPasswordChangeEndsSessions` |
| **Speicherverbrauch ohne Anmeldung, doppeltes Puffern.** Jede Anfrage wurde vor der Anmeldung bis 17 MB gepuffert, Chunk-Uploads danach ein zweites Mal gelesen. | Chunk-Uploads liest nur noch der Handler, nach der Anmeldung. Alle anderen Anfragen sind auf 4 MB begrenzt. | `TestRequestLimits` |
| **Uploads ohne Auftrag.** Ein Agent konnte jederzeit Chunks hochladen und den Speicherort füllen. | Chunks werden nur angenommen, solange für den Rechner ein Backup läuft. | `TestRequestLimits` |
| **Linux-Installationsbefehl ohne Prüfung.** | `curl --pinnedpubkey` mit dem Schlüssel des Server-Zertifikats. | `TestLinuxInstallPinsKey` |
| **Absturz durch Hintergrundaufgaben.** Eine Panic in Bereinigung, Prüflauf, Server-Sicherung oder Zeitplaner beendete den Server. | Hintergrundaufgaben laufen über `Server.bg` mit `recover`; der Zeitplaner fängt Fehler je Durchlauf ab. `getPlan`, `planAgents` und `runGC` prüfen ihre Abfragen. | `TestBackgroundPanic` |
| **Datenbankwachstum.** | Abgeschlossene Aufträge werden nach `keep_jobs_days` (180), Audit-Einträge nach `keep_audit_days` (730) gelöscht; der Auftrag eines vorhandenen Backups bleibt. | `TestPruneHistory` |
| **Kompression auf einem Kern, kleine Abfragepakete, einsträngiger Prüflauf.** | zstd nutzt alle Kerne; fehlende Chunks werden in Paketen bis 256 Stück bzw. 32 MB abgefragt; die Integritätsprüfung arbeitet mit bis zu acht Workern. | `TestBackupRestoreEndToEnd`, `TestScrubQuarantine` |
| **Keine Überwachung von außen.** | `GET /api/monitor` mit eigenem Token (`monitor_token`): Stand je Rechner, Speicherorte, beschädigte Backups, Server-Sicherung, Liste der Probleme. | `TestMonitor` |
| **Keine Tests für Agent und Übertragung.** | `TestBackupRestoreEndToEnd` startet Server und Agent über TLS: Backup, inkrementelles Backup, Wiederherstellung, Vergleich aller Dateien. | |
| **Abhängigkeiten.** | `go mod tidy`; `golang.org/x/crypto` 0.59, `x/net` 0.62, `x/sys` 0.50. **Braucht jetzt Go 1.26.** CI unter `.github/workflows/ci.yml` (vet, Tests, Race-Erkennung, govulncheck). | |

## Behoben (0.4.0)

| Problem | Lösung | Test |
|---|---|---|
| **Eine Datei pro Chunk.** Pro Chunk ein Anlegen, ein `fsync`, ein Umbenennen; Hunderttausende kleiner Dateien; jede Abfrage „schon vorhanden?“ ein `os.Stat`. | **Packdateien** (`internal/repo/store.go`, `compact.go`): Chunks werden an Packs von etwa 64 MB angehängt, das Verzeichnis liegt im Speicher, `fsync` beim Annehmen eines Backups und alle 30 Sekunden. Packs beschreiben sich selbst und werden nach einem Absturz Satz für Satz geprüft. Die Bereinigung löscht ungenutzte Packs, packt Packs mit über 30 % Leerraum um und übernimmt Einzeldateien des alten Formats. Kein Zurück auf 0.3.x. | `TestPacksRoundTrip`, `TestPacksConcurrent`, `TestPackRecoveryAfterCrash`, `TestMigrationFromSingleFiles`, `TestCompactPacks`, `TestDeleteFromPack`, `TestCopyBetweenFormats`; Umstieg mit den Programmen 0.3.2 und 0.4.0 von Hand geprüft |
| **AD-Suche ohne Zertifikatsprüfung.** StartTLS ohne Prüfung, und ein gescheitertes StartTLS wurde ignoriert: Das Passwort des Domänenkontos konnte im Klartext gesendet werden. | Bind nur über TLS mit geprüftem Zertifikat (Zertifikatsspeicher des Systems oder hinterlegter Fingerabdruck, `ldap_fingerprints`). Bei unbekanntem Zertifikat Abbruch ohne Senden des Passworts, mit Fingerabdruck in der Meldung. | `TestLDAPCertificateCheck` |
| **Kein Update-Weg für den Server.** | `bastion-server update -from <Ordner>`: Agent-Pakete, Rettungsskripte, Programm, Dienst-Neustart. Danach baut der Server ein vorhandenes WinPE neu und aktualisiert auf Wunsch die Agents. | `TestApplyUpdate`, `TestAfterVersionChange` |
| **Rettungssystem nur von Hand zu bauen**; `build.ps1` brach aufrufende Skripte ab, weil `oscdimg` seinen Fortschritt auf die Fehlerausgabe schreibt. | Bau als Server-Auftrag (`POST /api/rescue/build`, Knopf auf der Seite Rettungssysteme), Treiber aus `<data>\rescue\drivers`; `build.ps1` leitet die Fehlerausgabe um und wertet den Rückgabewert aus. | `TestRescueBuildJob` |
| **Backups ohne Plan ließen sich nicht verschieben.** | `POST /api/plans/0/move` mit Ziel; Knopf „Backups ohne Plan hierher“ auf der Seite Speicherorte. | `TestMoveUnplanned` |
| **Ziel „alle“ erfasste auch stillgelegte Rechner**; ein nie abgeholter Auftrag wartete für immer. | Der Zeitplan überspringt Rechner, die länger als `skip_offline_days` (30) offline sind, sofern sie nicht namentlich im Plan stehen. Nicht abgeholte Backups gelten nach `queue_expire_hours` (24) als fehlgeschlagen. | `TestOfflineMachines` |
| **JSON ohne Zeichensatz.** PowerShell 5 las Umlaute falsch. | `Content-Type: application/json; charset=utf-8`. | `TestJSONCharset` |

## Behoben (nach 0.7.0)

| Problem | Lösung | Test |
|---|---|---|
| **Beschreibungen der Backups konnten fehlen.** `snapshots/*.json` wurde ohne `fsync` und ohne Fehlerprüfung geschrieben. Ein neu aufgebauter Server übernimmt Backups, die nach der letzten Server-Sicherung entstanden sind, nur daraus; das fehlende Backup fiel niemandem auf. | Alle Stellen schreiben mit `WriteDurable`, ebenso die Server-Sicherung. Schlägt es beim Annehmen oder Importieren fehl, bleibt das Backup gültig und der Fehler steht im Server-Log und im Protokoll des Auftrags. Das Verschieben stellt erst nach dem Schreiben um, sonst schlägt der Auftrag fehl. Unlesbare Beschreibungen meldet der neue Server im Log. | `TestDescriptionWritten`, `TestDescriptionFailureReported`, `TestMoveNeedsDescription`, `TestImportReportsBrokenDescription` |
| **Ungeprüfte Abfragen in Handlern.** Lieferte die Datenbank einen Fehler, war `rows` nil und der Aufruf endete in einer Panic. | Die letzten sechs Stellen antworten mit Fehler 500. | `TestQueryErrors` |

## Offen: Sicherheit

- **Anmeldebremse hinter Reverse-Proxy.** Mit `-http` sehen alle Anfragen wie von der Proxy-Adresse aus. Vorschlag: `X-Forwarded-For` von einer konfigurierten Proxy-Adresse auswerten.
- **Chunk-IDs sind reines SHA-256.** Jeder Agent darf jeden Chunk seines Speicherorts per ID laden. Wer den Hash einer Datei kennt, kann ihr Vorhandensein prüfen und sie herunterladen. Ein schlüsselabhängiger Hash (HMAC) wäre sauberer, ist aber ein Formatwechsel mit Migration.

## Offen: Stabilität

- **Ignorierte Fehler.** Viele `s.db.Exec`-Aufrufe prüfen den Fehler nicht. Bei gesperrter Datenbank gehen Zustandsänderungen still verloren.

## Offen: Performance

- **Einsträngige Restore-Prüfung.** `runVerify` liest mit einem Worker.

## Offen: größere Bauabschnitte

- **Replikation** in einen zweiten Speicherort als geplanter Auftrag.
- **Zwei-Faktor-Anmeldung**, **Schutz von `repo.key`** (Passwort, DPAPI/TPM).
- **Server-Sicherung als Stream**, Vorgänger-Baum im Agent im Gleichschritt lesen statt komplett laden.
- **Code-Signatur** für Agent und Server.
