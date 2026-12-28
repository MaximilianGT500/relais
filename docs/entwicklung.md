# Entwicklung

- [Loslegen](#loslegen)
- [Befehle](#befehle)
- [Aufbau](#aufbau)
- [Tests](#tests)
- [Texte und Sprachen](#texte-und-sprachen)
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
| `npm run texts`         | [Übersetzungen](#texte-und-sprachen) prüfen                  |
| `npm run format`        | Code formatieren                                             |

## Aufbau

```
server/    Node-Server: Abfragen, Auswertung, Alarme, Schnittstelle
  db/        SQLite und PostgreSQL hinter einer gemeinsamen Schnittstelle
  dns/       DNS-Anbieter
  mail/      Mailcow und Stalwart
  roundtrips/ Testnachrichten und Ausweichwege
  services/  Versanddienste wie Amazon SES, Brevo und Scaleway TEM
shared/    Typen und Texte für Server und Oberfläche
  languages/ Übersetzungen
web/       Oberfläche mit React und Tailwind CSS
demo/      Demo, die ganz im Browser läuft
docker/    Caddy, Mailcow-Anbindung und der Befehl „relais“
docs/      Anleitungen
test/      Tests, darunter ein echter Postfix-Mitschnitt
```

Der Server läuft direkt aus den TypeScript-Dateien, Node.js entfernt die Typen beim Laden. Einen Build braucht nur die Oberfläche. Daten liegen in SQLite über das eingebaute `node:sqlite` oder in PostgreSQL, es gibt keine nativen Abhängigkeiten.

## Tests

`npm test` läuft ohne Netz und ohne Docker. Die Anbindungen an Mailcow, Stalwart, die Versanddienste und die DNS-Anbieter prüfen die Tests gegen nachgebaute Schnittstellen. Einer startet die Demo und ruft jede Seite in jedem Zeitraum auf. Ein eigener Test achtet darauf, dass Anleitungen, `.env.example` und Code zusammenpassen, dass Verweise stimmen und die Version überall dieselbe ist.

Normalerweise laufen die Tests mit SQLite. Mit PostgreSQL startest du sie so, für jeden Test entsteht dann eine eigene Datenbank:

```sh
docker run --rm -d --name relais-test -e POSTGRES_PASSWORD=test -p 5432:5432 postgres:19-alpine
TEST_DATABASE_URL=postgres://postgres:test@127.0.0.1:5432/postgres npm test
```

Ändere SQL deshalb nur so, dass beide Datenbanken es verstehen. Unterschiede gleicht `server/db/sql.ts` aus.

Änderst du `install.sh` oder etwas in `docker/`, prüf es mit `shellcheck install.sh docker/relais docker/relais-host docker/entrypoint.sh`.

## Texte und Sprachen

Der deutsche Text im Code ist zugleich der Schlüssel für die Übersetzung. Auf dem Server und in `shared` steht davor ein `m`, in der Oberfläche ein `t`:

```ts
throw new Problem(m`Mailcow antwortet mit HTTP ${status}`)
```

Zahlen, Zeiten und Größen setzt Relais in der Schreibweise der jeweiligen Sprache ein. Zählst du etwas, nimm ``plural(anzahl, t`Nachricht`, t`Nachrichten`)``. Hat ein Wort zwei Bedeutungen, hängst du einen Hinweis an, der nie zu sehen ist: ``t`Tag|einer` ``.

Die Übersetzungen liegen in `shared/languages`, eine Datei je Sprache. `npm run texts` zeigt, was fehlt, was niemand mehr braucht und wo Platzhalter nicht passen. Mit `-- --write` sortiert der Befehl die Dateien und räumt Überflüssiges weg. Fehlt eine Übersetzung, erscheint der deutsche Text. Ein Test lässt das nicht auf `main`.

Eine neue Sprache brauchst du an drei Stellen:

1. In `shared/speech.ts` unter `LANGUAGES`, mit Namen und Gebietsschema.
2. Als Datei in `shared/languages`, zum Beispiel `pt.json`, und in `web/src/lib/catalogs.ts`.
3. In den Listen von `install.sh` und der Beschreibung von `RELAIS_LANGUAGE`.

## Demo für den Browser

```sh
npm run demo:build
```

Der Befehl startet den Server mit Demo-Daten, zeichnet seine Antworten auf und baut daraus eine Seite ohne Server. DNS, Postfächer und Versandwege laufen darin mit dem echten Code von Relais gegen erfundene Zonen, Änderungen bleiben also im Browser.

Das Ergebnis liegt in `demo/dist`. Es besteht nur aus Dateien und läuft auf jedem Webserver. Die Sprache richtet sich nach dem Browser, mit `?lang=en` an der Adresse gibst du sie vor.

Im Repository der Website gehört der Inhalt von `demo/dist` nach `public/relais/demo`. Kopier ihn nach einer neuen Version dorthin, dazu die Anleitungen aus `docs` nach `projekte/relais/doku` und die `CHANGELOG.md` nach `projekte/relais`.

## Neue Version veröffentlichen

1. Setz die Version mit `npm version 2.2.0 --no-git-tag-version`.
2. Schreib den Eintrag oben in den [Changelog](../CHANGELOG.md), mit der Überschrift `## 2.2.0 (JJJJ-MM-TT)`.
3. Bring beides auf `main`.

Den Rest erledigt GitHub. Der Workflow **Docker-Image** baut das Image für `amd64` und `arm64`, startet es zur Probe und legt es als `latest`, `2.2.0`, `2.2` und `2` in die Registry. Danach entsteht das Release mit dem Text aus dem Changelog. Ohne neue Versionsnummer bekommt nur `latest` den neuen Stand.

## Das Repository einrichten

Diese Schritte sind nur einmal nötig. Den ersten brauchst du nur, wenn dein Repository anders heißt.

1. Ersetz `MaximilianGT500/relais` und `ghcr.io/maximiliangt500/relais` im ganzen Projekt durch deinen Namen. Docker erlaubt im Namen des Images nur Kleinbuchstaben.
2. Lad das Projekt auf GitHub hoch. Der erste Lauf von **Docker-Image** legt das Paket an.
3. Öffne auf der Seite des Pakets die Einstellungen und prüf, ob es öffentlich ist. Sonst kann es niemand ohne Anmeldung laden.
4. Schalte unter **Settings › Security** die Meldung von Sicherheitslücken ein.
5. Lad unter **Settings › General** bei **Social preview** das Bild `docs/bilder/social-preview.png` hoch. Es erscheint, wenn jemand den Link teilt.
6. Trag auf der Startseite des Repositorys unter **About** Beschreibung, Website und Themen ein, zum Beispiel `mailcow`, `stalwart`, `rspamd`, `amazon-ses`, `email-monitoring`, `dns` und `self-hosted`.
