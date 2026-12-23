# Entwicklung

- [Loslegen](#loslegen)
- [Befehle](#befehle)
- [Aufbau](#aufbau)
- [Tests](#tests)
- [Demo für den Browser](#demo-für-den-browser)
- [Neue Version veröffentlichen](#neue-version-veröffentlichen)
- [Das Repository einrichten](#das-repository-einrichten)

## Loslegen

Du brauchst Node.js 24 oder neuer.

```sh
git clone https://github.com/MaximilianGT500/relais.git
cd relais
npm ci
npm run dev -- --demo
```

Danach läuft die Oberfläche unter `http://localhost:5173` mit erfundenen Daten und lädt bei jeder Änderung neu. Ohne `--demo` startest du gegen deinen eigenen Mailserver.

## Befehle

| Befehl                  | Wirkung                                                      |
| ----------------------- | ------------------------------------------------------------ |
| `npm run dev`           | Server und Oberfläche mit Neuladen, Oberfläche auf Port 5173 |
| `npm run dev -- --demo` | Dasselbe mit Demo-Daten                                      |
| `npm run build`         | Oberfläche nach `dist` bauen                                 |
| `npm start`             | Server starten, liefert die gebaute Oberfläche aus           |
| `npm run demo`          | Server mit Demo-Daten starten                                |
| `npm run demo:build`    | [Demo für den Browser](#demo-für-den-browser) bauen          |
| `npm run cli -- help`   | Kommandozeile für Zugänge und Sicherungen                    |
| `npm test`              | Tests                                                        |
| `npm run check`         | Typen prüfen                                                 |
| `npm run format`        | Code formatieren                                             |

## Aufbau

```
server/    Node-Server: Abfragen, Auswertung, Alarme, DNS, Schnittstelle
shared/    Typen und Texte für Server und Oberfläche
web/       Oberfläche mit React und Tailwind CSS
demo/      Demo, die ganz im Browser läuft
docker/    Caddy, Mailcow-Anbindung und der Befehl „relais“
docs/      Anleitungen
test/      Tests, darunter ein echter Postfix-Mitschnitt
```

Der Server läuft direkt aus den TypeScript-Dateien, Node.js entfernt die Typen beim Laden. Einen Build braucht nur die Oberfläche. Daten liegen in SQLite über das eingebaute `node:sqlite`, es gibt keine nativen Abhängigkeiten.

## Tests

`npm test` läuft ohne Netz und ohne Docker. Die Anbindungen an Mailcow, Amazon SES und die DNS-Anbieter prüfen die Tests gegen nachgebaute Schnittstellen. Ein eigener Test achtet darauf, dass Anleitungen, `.env.example` und Code zusammenpassen, dass Verweise stimmen und die Version überall dieselbe ist.

Änderst du `install.sh` oder etwas in `docker/`, prüf es mit `shellcheck install.sh docker/relais docker/relais-host`.

## Demo für den Browser

```sh
npm run demo:build
```

Der Befehl startet den Server mit Demo-Daten, zeichnet seine Antworten auf und baut daraus eine Seite ohne Server. DNS, Postfächer und Versandwege laufen darin mit dem echten Code von Relais gegen erfundene Zonen, Änderungen bleiben also im Browser.

Das Ergebnis liegt in `demo/dist`. Es besteht nur aus Dateien und läuft auf jedem Webserver. Für die Website kopierst du es dort nach `public/demo`.

## Neue Version veröffentlichen

1. Setz die Version mit `npm version 1.3.0 --no-git-tag-version`.
2. Schreib den Eintrag oben in den [Changelog](../CHANGELOG.md), mit der Überschrift `## 1.3.0 (JJJJ-MM-TT)`.
3. Bring beides auf `main`.

Den Rest erledigt GitHub. Der Workflow **Docker-Image** baut das Image für `amd64` und `arm64`, startet es zur Probe und legt es als `latest`, `1.3.0`, `1.3` und `1` in die Registry. Danach entsteht das Release mit dem Text aus dem Changelog. Ohne neue Versionsnummer bekommt nur `latest` den neuen Stand.

## Das Repository einrichten

Diese Schritte sind nur einmal nötig. Den ersten brauchst du nur, wenn dein Repository anders heißt.

1. Ersetz `MaximilianGT500/relais` und `ghcr.io/maximiliangt500/relais` im ganzen Projekt durch deinen Namen. Docker erlaubt im Namen des Images nur Kleinbuchstaben.
2. Lad das Projekt auf GitHub hoch. Der erste Lauf von **Docker-Image** legt das Paket an.
3. Öffne auf der Seite des Pakets die Einstellungen und prüf, ob es öffentlich ist. Sonst kann es niemand ohne Anmeldung laden.
4. Schalte unter **Settings › Security** die Meldung von Sicherheitslücken ein.
5. Lad unter **Settings › General** bei **Social preview** das Bild `docs/bilder/social-preview.png` hoch. Es erscheint, wenn jemand den Link teilt.
6. Trag auf der Startseite des Repositorys unter **About** Beschreibung, Website und Themen ein, zum Beispiel `mailcow`, `rspamd`, `amazon-ses`, `email-monitoring`, `dns` und `self-hosted`.
