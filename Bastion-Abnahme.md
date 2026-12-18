# Bastion Backup · Abnahme der VM-Konsole

[Implementierungs-PR #22](https://github.com/Dust2n/Bastion-Backup/pull/22) · [Code zum Testen](https://github.com/Hendrik-Garske/Bastion-Backup/tree/30a2b367e6a7490c8dfd89b8125ff86c8c3ac559) · [Rundgang mit Beispieldaten](https://raw.githubusercontent.com/Hendrik-Garske/Bastion-Backup/ee50b6fcf73869777abefc0504bd67f684cb9ace/Bastion-Konsole.mp4)

## Vorbereitung

- [ ] Eigenes Testnetz, separaten Bastion-Server und leeren Testspeicher verwenden. Keine produktiven Agenten, Datenbanken oder Zugangsdaten übernehmen.
- [ ] Je Plattform eine entbehrliche, startfähige Test-VM mit eindeutiger Kennung bereitstellen. In jedem Gast eine Prüfdatei anlegen und ihren SHA-256-Wert festhalten.
- [ ] Agent auf den Testhosts für Hyper-V und Proxmox VE einrichten. ESXi als Quelle über den Proxy hinzufügen. Nur eingerichtete Plattformen sollten in der Navigation auftauchen.
- [ ] Windows-Tests mit den erforderlichen Rechten auf dem Testsystem wiederholen. Die lokalen Fehler betrafen `TestAdoptIdentityAndRestoreNote` und `TestVMwareProxyEndToEnd`.

## Sicherung und Wiederherstellung

1. Einen Plan für die Test-VM erstellen. Wochentag, Uhrzeit, Speicherort und Aufbewahrung festhalten. Nach erneutem Öffnen die Daten kontrollieren. Die VM-Zeile im Plan aufklappen und die VM-ID überprüfen.
2. Einen Lauf abwarten. Die Sicherung im Verlauf öffnen und ihren Stand verifizieren. Die Prüfdatei im Quellgast ändern, erneut sichern und beide Stände unterscheiden.
3. Den ersten Stand auswählen und „Als neue VM“ verwenden. Einen frischen Namen vergeben. Netzwerk getrennt lassen, automatische Starts und MAC-Übernahme ausschalten. Ziel, Zeit und Datenträger vor dem Absenden prüfen.
4. Nach erfolgreichem Auftrag im Hypervisor kontrollieren, ob die neue VM ausgeschaltet und ohne Netz angelegt wurde. Die Kopie isoliert starten. Im Gast den alten Dateiinhalt und SHA-256-Wert prüfen. Das Original muss unverändert bleiben.
5. Die Testkopie nach der Prüfung anhand ihrer neuen VM-ID identifizieren, herunterfahren und nur die eigenen Testressourcen bereinigen. Bei unklarer Zuordnung abbrechen.

| Quelle | Ziel | Auftrag / Stand | Start | Datei identisch | Original unverändert |
| --- | --- | --- | --- | --- | --- |
| Hyper-V | Hyper-V | | | | |
| Hyper-V | Proxmox VE | | | | |
| Proxmox VE | Hyper-V | | | | |
| Proxmox VE | Proxmox VE | | | | |
| ESXi | Hyper-V | | | | |
| ESXi | Proxmox VE | | | | |

## Fehlerfälle

- [ ] Die Lesefunktion mit einem Viewer-Konto prüfen. Sicherung, Wiederherstellung und Planänderungen dürfen dort keine Schreibaktion auslösen.
- [ ] Auf dem isolierten Testserver einen unerreichbaren Testhost und zu kleinen Zielspeicher prüfen. Die Zielauswahl soll beides sichtbar machen.
- [ ] Einen fehlgeschlagenen Einzelauftrag für eine Test-VM öffnen und die Zuordnung zum Tag und zum Auftrag kontrollieren. Nach einer späteren erfolgreichen Sicherung muss der frühere Fehler desselben UTC-Tags erreichbar bleiben.
- [ ] Vor Übergabe den getesteten Commit, Agent-Versionen, Hypervisor-Versionen und Abweichungen dokumentieren. Protokolle vor dem Teilen von Zugangsdaten und personenbezogenen Angaben bereinigen.

Die Freigabe bezieht sich auf den geprüften VM-Umfang. Eine Wiederherstellung direkt auf ESXi und Point-in-Time-Recovery einzelner Datenbanken sind separate Erweiterungen.
