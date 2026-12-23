# Changelog

Alle wichtigen Änderungen an Relais stehen in dieser Datei. Die Versionsnummern folgen [Semantic Versioning](https://semver.org/lang/de/).

## 1.2.0 (2026-12-23)

Relais lässt sich jetzt mit einem Befehl installieren und kommt als fertiges Image aus der GitHub Container Registry. Dazu gibt es Anleitungen für alles, was du beim Einrichten und im Alltag brauchst.

### Neu

- **Installationsskript**: Es prüft den Server, richtet Docker ein, falls es fehlt, startet Relais und zeigt dir den Einrichtungscode. Mit einer Domain kümmert es sich auch um HTTPS, über Caddy oder über das Nginx von Mailcow
- **Befehl `relais`** auf dem Server: Zustand ansehen, `.env` ändern, aktualisieren, sichern, wiederherstellen und ein vergessenes Passwort zurücksetzen
- **Fertiges Docker-Image** unter `ghcr.io/maximiliangt500/relais` für `amd64` und `arm64`
- **Kommandozeile im Container** mit `users`, `password`, `backup` und `restore`
- **Demo im Browser**: Alle Seiten mit erfundenen Daten ausprobieren, ohne etwas zu installieren
- **Vorlage für die `.env`**, die jede Zeile erklärt, dazu [eine Seite mit fertigen Beispielen](docs/env.md)
- **Anleitungen** zu Installation, HTTPS, Verbindungen, DNS, Versandwegen und Betrieb

### Verbessert

- Port und Adresse im Container-Betrieb stellst du über `RELAIS_PORT` und `RELAIS_BIND` ein
- Ist nur der MX-Eintrag falsch, schlägt Relais keine überflüssige Änderung am SPF-Eintrag mehr vor
- Meldungen verdecken in offenen Formularen nicht mehr den Speichern-Knopf
- Der Änderungsverlauf zeigt lange Einträge vollständig
- Das Image ist kleiner, und der Container ist nach dem Start schneller bereit

### Behoben

- Ein API-Key, den du erst nach dem ersten Start in die `.env` schreibst, kommt jetzt an, solange in den Einstellungen noch keiner steht

### Update

Spiel die neuen Dateien ein und starte `docker compose up -d --build`. Deine Daten bleiben erhalten. Der Container heißt jetzt `relais` statt `relais-relais-1`.

## 1.1.0 (2026-12-23)

Relais zeigt jetzt nicht nur, was mit deinen E-Mails passiert. Du kannst DNS-Einträge, Postfächer und Versandwege auch direkt ändern.

### Neu

- **DNS-Prüfung mit Soll und Ist**: Relais fragt die zuständigen Nameserver direkt und zeigt bei jedem falschen Eintrag, was dort steht und was dort stehen sollte
- **DNS-Einträge ändern** bei Amazon Route 53, Cloudflare, deSEC, DigitalOcean, Gandi, Hetzner, INWX, IONOS, netcup, OVHcloud, Porkbun, PowerDNS und United Domains, mit Vorschau, Verlauf und Zurücknehmen
- **Postfächer und Aliasse** anlegen, bearbeiten und löschen
- **Versandwege** je Domain oder Postfach, mit Vorlagen für Amazon SES und acht weitere Dienste
- **DKIM-Schlüssel ersetzen** und MTA-STS einrichten, samt DNS-Eintrag
- **Domains in Amazon SES anlegen** und bestätigen, ohne die AWS-Konsole zu öffnen
- **Alarm bei geänderten DNS-Einträgen**, die niemand in Relais geändert hat

### Update

Zum Bearbeiten von Postfächern, Aliassen und Versandwegen brauchst du einen API-Key mit Lese-Schreib-Zugriff.

## 1.0.0 (2026-12-23)

Die erste Version.

### Neu

- **Zustellung im Blick**: Jede Nachricht mit Empfänger, Verlauf und Antwort des Zielservers, in Echtzeit
- **Bounces mit Grund**: 24 Ursachen in verständlichen Worten, dazu was du tun kannst
- **Warteschlange** ansehen, erneut zustellen, anhalten und löschen
- **Rspamd** mit Bewertung, Regeln und Lernstand, dazu die Quarantäne
- **Amazon SES** mit Kontingent, Ruf, Sperrliste und Rückmeldungen über SNS oder SQS
- **Blocklisten, Zertifikate, Ports und Container** in regelmäßiger Prüfung
- **DMARC- und TLS-Berichte** aus einem Postfach auswerten
- **Alarme** nach 22 Regeln über Discord, Telegram, ntfy, Slack, E-Mail oder einen eigenen Webhook
- **Zugänge** mit Rollen und Zwei-Faktor-Schutz, Messwerte für Prometheus
