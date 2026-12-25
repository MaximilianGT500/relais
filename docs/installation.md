# Installation

Relais läuft als ein einzelner Container auf deinem Server. Du richtest es in etwa fünf Minuten ein, am einfachsten mit dem Skript.

- [Was du brauchst](#was-du-brauchst)
- [Mit dem Installationsskript](#mit-dem-installationsskript)
- [Mit Docker Compose](#mit-docker-compose)
- [Aus dem Quellcode](#aus-dem-quellcode)
- [Ohne Docker](#ohne-docker)
- [Unter Windows und macOS](#unter-windows-und-macos)
- [Nur ansehen](#nur-ansehen)
- [Der erste Start](#der-erste-start)
- [Wenn etwas nicht klappt](#wenn-etwas-nicht-klappt)

## Was du brauchst

| Was             | Wie viel                                                                                                                                           |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Server          | Linux mit `amd64` oder `arm64`. Das kann derselbe Server sein, auf dem dein Mailserver läuft.                                                      |
| Arbeitsspeicher | Etwa 150 MB                                                                                                                                        |
| Speicherplatz   | Etwa 400 MB für das Image, dazu die Datenbank                                                                                                      |
| Docker          | Compose ab Version 2.24. Fehlt Docker, richtet das Skript es ein.                                                                                  |
| Mailserver      | [Mailcow](verbinden.md#mailcow) oder [Stalwart](verbinden.md#stalwart) ab Version 0.16. Den Zugang trägst du nach der Installation im Browser ein. |
| Domain          | Freiwillig. Ohne Domain erreichst du Relais über einen [SSH-Tunnel](https.md#ssh-tunnel).                                                          |

## Mit dem Installationsskript

```sh
curl -fsSL https://raw.githubusercontent.com/MaximilianGT500/relais/main/install.sh | sudo bash
```

Das Skript geht so vor:

1. Es fragt nach der Sprache. Relais spricht Deutsch, Englisch, Französisch, Spanisch, Italienisch und Niederländisch, das Skript selbst Deutsch und Englisch.
2. Es prüft Architektur, Arbeitsspeicher, Speicherplatz und Docker. Fehlt Docker, fragt es, ob es das offizielle Skript von get.docker.com ausführen soll.
3. Es fragt nach einer Domain. Sind die Ports 80 und 443 frei, startet es Caddy mit und holt das Zertifikat. Belegt Mailcow die Ports, bietet es an, Relais über dessen Nginx auszuliefern. Mehr dazu unter [Domain und HTTPS](https.md).
4. Es legt die Dateien in `/opt/relais` ab, lädt das Image, startet Relais und wartet, bis es antwortet.
5. Es zeigt dir die Adresse und den Einrichtungscode.

Was es tut, steht in `/var/log/relais-install.log`. Willst du das Skript vorher lesen, lade es herunter und starte es dann:

```sh
curl -fsSLO https://raw.githubusercontent.com/MaximilianGT500/relais/main/install.sh
less install.sh
sudo bash install.sh
```

### Optionen

Ohne Rückfragen geht es mit Optionen:

```sh
curl -fsSL https://raw.githubusercontent.com/MaximilianGT500/relais/main/install.sh | sudo bash -s -- --domain relais.example.com --yes
```

| Option           | Bedeutung                                                                                                |
| ---------------- | -------------------------------------------------------------------------------------------------------- |
| `--lang KÜRZEL`  | Sprache von Relais: `de`, `en`, `fr`, `es`, `it` oder `nl`                                               |
| `--domain NAME`  | Domain für HTTPS                                                                                         |
| `--proxy ART`    | Wer HTTPS übernimmt: `caddy`, `mailcow` oder `own` für deinen eigenen Webserver. Sonst wählt das Skript. |
| `--database ART` | `sqlite` (Standard) oder `postgres`, dann läuft [PostgreSQL](betrieb.md#sqlite-oder-postgresql) mit      |
| `--port ZAHL`    | Port auf dem Server, Standard `8095`                                                                     |
| `--bind ADRESSE` | Adresse, an der der Port lauscht, Standard `127.0.0.1`                                                   |
| `--dir ORDNER`   | Installationsordner, Standard `/opt/relais`                                                              |
| `--update`       | Eine bestehende Installation aktualisieren                                                               |
| `--check`        | Nur prüfen, ob der Server passt, ohne etwas zu verändern                                                 |
| `--yes`          | Keine Rückfragen. An Mailcow ändert das Skript dann nur etwas, wenn du auch `--proxy mailcow` angibst.   |

Ein zweiter Aufruf aktualisiert Relais. Mit Optionen ändert er dabei die Einstellungen, zum Beispiel wenn du später eine Domain dazunimmst:

```sh
sudo bash /opt/relais/install.sh --domain relais.example.com
```

### Der Befehl `relais`

Das Skript richtet außerdem den Befehl `relais` ein. Damit siehst du den Zustand, änderst die `.env`, spielst Updates ein und sicherst deine Daten. Alle Befehle stehen unter [Betrieb](betrieb.md#der-befehl-relais).

## Mit Docker Compose

Das Image liegt in der GitHub Container Registry unter `ghcr.io/maximiliangt500/relais`.

```sh
mkdir relais && cd relais
curl -fsSLO https://raw.githubusercontent.com/MaximilianGT500/relais/main/compose.yaml
curl -fsSL -o .env https://raw.githubusercontent.com/MaximilianGT500/relais/main/.env.example
docker compose up -d
docker compose logs relais
```

Im Protokoll steht der Einrichtungscode. Relais lauscht zuerst nur auf `127.0.0.1:8095`. Wie du es unter einer Domain erreichbar machst, steht unter [Domain und HTTPS](https.md), alle Einstellungen unter [Die .env erklärt](env.md).

| Tag      | Was du bekommst                             |
| -------- | ------------------------------------------- |
| `latest` | Den neuesten Stand                          |
| `2.1`    | Version 2.1 mit allen Fehlerbehebungen dazu |
| `2.1.0`  | Genau diese Version                         |
| `sha-…`  | Das Image zu einem bestimmten Commit        |

Das Image läuft auf `amd64` und `arm64`. Relais arbeitet ohne Root-Rechte, und das Dateisystem des Containers ist schreibgeschützt. Schreiben kann Relais nur in den Ordner `data` neben der `compose.yaml`, dort liegen Datenbank und Schlüssel. Er gehört dem Benutzer 1000, andere Benutzer des Servers können ihn nicht lesen. Die Rechte setzt der Container beim Start selbst. Nimmst du Caddy dazu, legt es seine Zertifikate in den Ordner `caddy`. PostgreSQL bekommt den Ordner `postgres`. Docker-Volumes gibt es nicht.

Mit PostgreSQL statt SQLite startest du es so, wie es unter [Betrieb](betrieb.md#sqlite-oder-postgresql) steht.

Eigene Anpassungen schreibst du in eine `compose.override.yaml` daneben. Docker nimmt sie von selbst dazu, und ein Update lässt sie in Ruhe. Steht in deiner `.env` ein `COMPOSE_FILE`, hängst du die Datei dort an: `COMPOSE_FILE=compose.yaml:docker/mailcow.yml:compose.override.yaml`.

## Aus dem Quellcode

Hast du das Repository geklont oder als ZIP geladen, baut das Skript das Image an Ort und Stelle:

```sh
git clone https://github.com/MaximilianGT500/relais.git
cd relais
sudo bash install.sh
```

Von Hand geht dasselbe so:

```sh
cp .env.example .env
docker compose up -d --build
```

## Ohne Docker

Du brauchst Node.js 24 oder neuer.

```sh
git clone https://github.com/MaximilianGT500/relais.git
cd relais
npm ci
npm run build
cp .env.example .env
npm start
```

Datenbank und Schlüssel liegen dann im Ordner `data`. Die Variablen `RELAIS_PORT` und `RELAIS_BIND` gelten nur für Docker, hier nimmst du [`PORT` und `HOST`](env.md#ohne-docker).

Damit Relais nach einem Neustart des Servers wieder läuft, legst du einen Dienst an, zum Beispiel `/etc/systemd/system/relais.service`. Der Ordner muss dem Benutzer gehören, der dort steht:

```ini
[Unit]
Description=Relais
After=network-online.target
Wants=network-online.target

[Service]
User=relais
WorkingDirectory=/opt/relais
ExecStart=/usr/bin/node --env-file-if-exists=.env server/index.ts
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

```sh
sudo systemctl enable --now relais
```

## Unter Windows und macOS

Mit Docker Desktop läuft Relais auch auf deinem Rechner. Das Installationsskript ist nur für Linux, nimm stattdessen [Docker Compose](#mit-docker-compose) oder den Quellcode. In der PowerShell heißt der Befehl zum Herunterladen `curl.exe` statt `curl`.

Relais sammelt nur, solange dein Rechner läuft. Für den Alltag gehört es auf einen Server.

## Nur ansehen

Die Demo läuft mit erfundenen Daten, ohne Mailserver und ohne Verbindung nach außen:

```sh
docker run --rm -p 8095:8095 ghcr.io/maximiliangt500/relais node server/index.ts --demo
```

Danach öffnest du `http://localhost:8095`. Mit Strg+C ist alles wieder weg.

## Der erste Start

1. Öffne die Adresse, die dir das Skript zeigt.
2. Gib den Einrichtungscode ein. Du findest ihn jederzeit mit `sudo relais code` oder in `docker compose logs relais`.
3. Leg deinen Zugang an. Unter **Einstellungen › Mein Konto** schaltest du danach den Zwei-Faktor-Schutz ein.
4. Wähl unter **Einstellungen › Mailserver** Mailcow oder Stalwart, trag Adresse und Zugang ein und klick auf **Verbindung testen**.

Bei Mailcow liest Relais dann zuerst das Protokoll ein, das Mailcow noch vorhält, und nach ein paar Sekunden stehen die ersten Nachrichten in der Übersicht. Bei Stalwart erscheint jede Nachricht ab diesem Moment. Wie du Versanddienste wie Brevo oder Amazon SES und deinen DNS-Anbieter dazunimmst, steht unter [Verbinden](verbinden.md).

Die Sprache der Oberfläche wählt jeder Zugang selbst, unter **Einstellungen › Mein Konto**.

## Wenn etwas nicht klappt

| Was passiert                                              | Was hilft                                                                                                                                        |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Der Browser zeigt „Verbindung abgelehnt“                  | Relais ist nur auf dem Server selbst offen. Öffne einen [SSH-Tunnel](https.md#ssh-tunnel) oder richte eine [Domain](https.md) ein.               |
| Der Einrichtungscode stimmt nicht                         | Bei jedem Start gibt es einen neuen. Es gilt der letzte aus `sudo relais code`.                                                                  |
| Der Verbindungstest meldet, dass die IP nicht erlaubt ist | Trag in Mailcow beim API-Key genau die Adresse ein, die der Test nennt.                                                                          |
| Port 8095 ist belegt                                      | Setz `RELAIS_PORT` in der [`.env`](env.md) auf einen anderen Port.                                                                               |
| Änderungen in der `.env` wirken nicht                     | `restart` liest die Datei nicht neu. Nimm `sudo relais env` oder `docker compose up -d`.                                                         |
| Relais startet nicht                                      | Den Grund zeigt `sudo relais logs` oder `docker compose logs relais`.                                                                            |
| Du kommst nicht weiter                                    | Eröffne ein [Issue](https://github.com/MaximilianGT500/relais/issues) mit den passenden Zeilen aus dem Protokoll, ohne Passwörter und Schlüssel. |
