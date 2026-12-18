# VM-Konsole

## Status und Verlauf lesen

Die Übersicht zählt aktuell gemeldete VMs. „Aktuell“ bezieht sich auf den letzten erhaltenen Stand und die Altersgrenze in den Einstellungen. In „Alle VMs“ und „Hosts und VMs“ öffnet ein Klick auf den Namen die Vorschau. Die Kästchen wählen VMs für eine einmalige Sicherung aus. Entfernte VMs mit erhaltenen Sicherungen sind unter „Maschinen“ über den Filter „Entfernte VMs“ erreichbar.

Unter „Verlauf“ entspricht jede Spalte einem UTC-Kalendertag. Die letzten 14 Tage schließen den laufenden Tag ein. Ein Klick zeigt den letzten Nachweis dieses Tages und den zugehörigen Auftrag oder Sicherungspunkt. „Stand heute“ bewertet den aktuellen Schutz unabhängig vom gewählten Tag.

| Anzeige | Bedeutung |
| --- | --- |
| Gesichert | Ein Sicherungspunkt ist vorhanden. Die Datenprüfung steht separat beim Sicherungspunkt. |
| Später gesichert | Ein Einzelauftrag schlug fehl, danach gab es am selben UTC-Tag eine Sicherung. Der Fehler bleibt verlinkt. |
| Fehlgeschlagen | Der letzte eindeutig zugeordnete Einzelauftrag scheiterte nach dem letzten erhaltenen Stand dieses Tages. |
| Prüffehler | Der Stand ist beschädigt oder die Prüfung ist fehlgeschlagen. |
| Kein Nachweis | Es gibt keinen erhaltenen Stand und keinen eindeutig zugeordneten Fehler. Das kann etwa an Zeitplan oder Aufbewahrung liegen. |

Für neue Einzelaufträge merkt sich der Server beim Start die VM-ID auf dem betreffenden Host. Frühere Aufträge ohne diese Zuordnung und Aufträge mit mehreren VMs lassen sich in „Aufträge“ prüfen. Eine Datenprüfung allein belegt keinen erfolgreichen Start des Gasts.

## Sichern und wiederherstellen

1. Unter „Plattformen“ einen Agent auf dem Hyper-V- oder Proxmox-Host einrichten oder [ESXi über einen Proxy anbinden](VMWARE.md). Die Navigation führt die angebundenen Plattformen auf.
2. Unter „Backup-Pläne“ einen Plan anlegen. Für eine VM deren Eintrag wählen. Die Auswahl des Hosts allein sichert seine Gäste nicht automatisch. Die Startzeit bezieht sich auf die Uhr des Servers.
3. Im Plan die zugeordneten Maschinen aufklappen. „Bearbeiten“ öffnet Zeitplan, Aufbewahrung und Speicherort. Eine einmalige Sicherung aus der Mehrfachauswahl verwendet den Standardspeicher ohne Planaufbewahrung.
4. Eine VM öffnen und unter „Sicherungen“ den gewünschten Stand auswählen. „Als neue VM“ bietet erreichbare Hyper-V- und Proxmox-Ziele sowie ausdrücklich [freigegebene ESXi-Hosts](VMWARE.md#isolierte-kopie-auf-esxi-experimentell). Speicherplatzangaben sind Schätzungen auf Basis der gemeldeten Größe. Die endgültige Auswahl vor dem Anlegen prüfen.
5. Die Kopie zunächst ohne Netzwerk und automatischen Start anlegen. Vor dem Verbinden Gastname, IP, MAC-Adresse und Agent-Identität überprüfen. Für eine Funktionsprüfung siehe [Wiederherstellung](WIEDERHERSTELLUNG.md).

## Prüfen

Die Oberfläche ist im Server eingebettet. Für die JavaScript-Tests genügt Node.js ab 22.7. Für den Betrieb ist kein Node.js erforderlich.

```sh
go test ./internal/server -run 'TestVMHistory|TestMixedImagePlan|TestVMBackupEndToEnd|TestVMwareProxyEndToEnd|TestESXi'
node --test internal/server/fleet.test.mjs internal/server/vm-model.test.mjs
```

Der automatisierte Test verwendet virtuelle Hosts im Speicher. Vor einem produktiven Umzug auf dem vorgesehenen Zielhost den isolierten Start und die Nutzdaten der Kopie prüfen.
