# Die `.env` erklärt

Die `.env` ist eine kleine Textdatei, die neben der `compose.yaml` liegt. Darin steht, was Relais schon beim Start wissen muss, vor allem unter welcher Adresse du es erreichst. Alles andere stellst du im Browser unter **Einstellungen** ein.

- [Brauche ich die überhaupt?](#brauche-ich-die-überhaupt)
- [So änderst du sie](#so-änderst-du-sie)
- [Fertige Beispiele](#fertige-beispiele)
- [Alle Variablen](#alle-variablen)
- [Was gilt, die `.env` oder die Einstellungen?](#was-gilt-die-env-oder-die-einstellungen)
- [Typische Fehler](#typische-fehler)
- [Passwörter in der `.env`](#passwörter-in-der-env)
- [Ohne Docker](#ohne-docker)

## Brauche ich die überhaupt?

- **Du hast das Installationsskript benutzt:** Dann gibt es sie schon, fertig ausgefüllt unter `/opt/relais/.env`. Du musst nichts tun.
- **Du öffnest Relais nur über einen SSH-Tunnel:** Dann läuft es auch ohne diese Datei.
- **Du willst eine eigene Domain, einen anderen Port oder eine andere Zeitzone:** Dann brauchst du ein paar Zeilen. Such dir unten das passende [Beispiel](#fertige-beispiele) aus.

## So änderst du sie

Mit dem Installationsskript ist es ein Befehl. Er öffnet die Datei, prüft sie nach dem Speichern und startet Relais mit den neuen Werten:

```sh
sudo relais env
```

Von Hand sind es drei Schritte:

```sh
cp .env.example .env
nano .env
docker compose up -d
```

`docker compose restart` reicht nicht. Der Befehl startet Relais neu, liest die `.env` aber nicht noch einmal ein.

Die Vorlage [`.env.example`](../.env.example) erklärt jede Zeile direkt an Ort und Stelle. Zeilen mit `#` am Anfang sind Erklärungen oder ausgeschaltete Einstellungen.

## Fertige Beispiele

Kopier das passende Beispiel in deine `.env` und tausch die Domain aus. Was du nicht angibst, bleibt auf dem Standard.

### Eigene Domain, Relais holt das Zertifikat

Für einen Server, auf dem noch kein Webserver läuft. Die Ports 80 und 443 müssen frei und die Domain auf den Server gerichtet sein.

```ini
DOMAIN=relais.example.com
COMPOSE_PROFILES=caddy
PUBLIC_URL=https://relais.example.com
TRUST_PROXY=true
```

Neben der `compose.yaml` muss dafür auch [`docker/Caddyfile`](../docker/Caddyfile) liegen.

### Neben Mailcow auf demselben Server

Mailcow belegt die Ports 80 und 443 schon. Sein Nginx liefert Relais mit aus.

```ini
PUBLIC_URL=https://relais.example.com
TRUST_PROXY=true
COMPOSE_FILE=compose.yaml:docker/mailcow.yml
MAILCOW_NETWORK=mailcowdockerized_mailcow-network
MAILCOW_URL=https://mail.example.com
```

In Mailcow gehört noch eine kleine Datei dazu. Die Schritte stehen unter [Domain und HTTPS](https.md#neben-mailcow), das Installationsskript erledigt sie auf Wunsch selbst.

### Hinter deinem eigenen Webserver

Du hast schon Nginx, Caddy, Apache oder Traefik und leitest die Domain dort auf `127.0.0.1:8095` weiter.

```ini
PUBLIC_URL=https://relais.example.com
TRUST_PROXY=true
```

### Im Heimnetz, ohne HTTPS

```ini
RELAIS_BIND=0.0.0.0
```

Relais ist dann für jedes Gerät erreichbar, das deinen Server erreicht. Dein Passwort geht dabei unverschlüsselt durchs Netz. Für einen Server im Internet ist das nichts.

## Alle Variablen

Alle sind freiwillig.

### Adresse und Port

| Variable      | Was sie bewirkt                                                                                                                                        | Standard    |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------- |
| `RELAIS_PORT` | Der Port auf deinem Server. Ändere ihn, wenn 8095 schon belegt ist.                                                                                    | `8095`      |
| `RELAIS_BIND` | Wer den Port erreicht. `127.0.0.1` heißt nur der Server selbst, `0.0.0.0` heißt alle.                                                                  | `127.0.0.1` |
| `PUBLIC_URL`  | Die Adresse, die du im Browser eingibst, mit `https://`. Relais braucht sie für Links in Alarmen und für die Rückmeldungen von Amazon SES.             | leer        |
| `TRUST_PROXY` | `true`, wenn ein Webserver vor Relais steht. Nur dann sieht Relais die echte Adresse deiner Besucher und merkt, dass die Verbindung verschlüsselt ist. | `false`     |

Bei `TRUST_PROXY` lohnt sich ein genauer Blick. Steht es hinter einem Webserver auf `false`, hält Relais alle Besucher für ein und denselben. Rät dann jemand fünfmal ein falsches Passwort, musst auch du warten. Steht es ohne Webserver davor auf `true`, kann jeder eine beliebige Adresse vortäuschen und die Sperre umgehen.

### HTTPS

| Variable           | Was sie bewirkt                                                                                                  | Standard                            |
| ------------------ | ---------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| `DOMAIN`           | Die Domain für das mitgelieferte Caddy, ohne `https://`                                                          | leer                                |
| `COMPOSE_PROFILES` | `caddy` startet Caddy mit                                                                                        | leer                                |
| `COMPOSE_FILE`     | Welche Dateien Docker liest, mit Doppelpunkt getrennt. Für Mailcow kommt `docker/mailcow.yml` dazu.              | `compose.yaml`                      |
| `MAILCOW_NETWORK`  | Das Docker-Netz von Mailcow. Es weicht nur ab, wenn du in der `mailcow.conf` den `COMPOSE_PROJECT_NAME` änderst. | `mailcowdockerized_mailcow-network` |

### Zugangsdaten für den Start

Du kannst sie auch weglassen und später im Browser eintragen.

| Variable                                     | Was sie bewirkt                                                                                                                                                                          | Standard       |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| `MAILCOW_URL`                                | Die Adresse deiner Mailcow-Oberfläche, zum Beispiel `https://mail.example.com`                                                                                                           | leer           |
| `MAILCOW_API_KEY`                            | Der [API-Key aus Mailcow](verbinden.md#mailcow). Zum Mitlesen reicht ein schreibgeschützter. Zum Bearbeiten von Postfächern, Aliassen und Versandwegen brauchst du Lese-Schreib-Zugriff. | leer           |
| `RSPAMD_PASSWORD`                            | Das [Passwort der Rspamd-Oberfläche](verbinden.md#rspamd)                                                                                                                                | leer           |
| `RSPAMD_URL`                                 | Nur nötig, wenn Rspamd nicht zu Mailcow gehört                                                                                                                                           | über Mailcow   |
| `SES_REGION`                                 | Die Region deines SES-Kontos                                                                                                                                                             | `eu-central-1` |
| `SES_ACCESS_KEY_ID`, `SES_SECRET_ACCESS_KEY` | Der [Zugangsschlüssel für Amazon SES](verbinden.md#amazon-ses). Relais übernimmt ihn nur, wenn beide Teile da sind.                                                                      | leer           |

### Betrieb

| Variable     | Was sie bewirkt                                                                                                                                | Standard                     |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| `TZ`         | Deine Zeitzone. Danach richten sich Tageswerte und der Tagesbericht.                                                                           | `Europe/Berlin`              |
| `LOG_LEVEL`  | Wie viel im Protokoll steht: `debug`, `info`, `warn` oder `error`                                                                              | `info`                       |
| `RELAIS_TAG` | Welches Image läuft: `latest`, eine Reihe wie `1.2` oder eine genaue Version wie `1.2.0`                                                       | `latest`                     |
| `APP_SECRET` | Eigener Schlüssel für gespeicherte Passwörter und Token. Änderst du ihn später, musst du alle Zugangsdaten in den Einstellungen neu eintragen. | wird erzeugt und gespeichert |

## Was gilt, die `.env` oder die Einstellungen?

| Was                                                    | Woher Relais es nimmt                                                                                                                                                              |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Port, HTTPS, `TRUST_PROXY`, Zeitzone, Protokoll, Image | Immer aus der `.env`                                                                                                                                                               |
| `PUBLIC_URL` und die Zugangsdaten                      | Beim Start aus der `.env`, solange in den Einstellungen noch nichts steht. Danach zählt nur, was du im Browser einträgst. Eine spätere Änderung in der `.env` bleibt ohne Wirkung. |
| Alles andere, zum Beispiel Alarme und Aufbewahrung     | Nur aus den Einstellungen im Browser                                                                                                                                               |

## Typische Fehler

| Was passiert                                    | Woran es liegt                                                                                                                                               |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Nach dem Speichern ändert sich nichts           | Übernimm die Datei mit `sudo relais env` oder `docker compose up -d`. Ein `restart` reicht nicht.                                                            |
| Ein Passwort kommt verstümmelt an               | `$`, `#` und Leerzeichen haben eine Bedeutung. Setz den Wert in einfache Anführungszeichen: `RSPAMD_PASSWORD='pa$$wort #1'`                                  |
| Ein neuer API-Key aus der `.env` kommt nicht an | In den Einstellungen steht schon einer. Ändere ihn dort.                                                                                                     |
| Docker meldet `invalid hostPort`                | Bei `RELAIS_PORT` steht etwas anderes als eine Zahl, oft ein Leerzeichen neben dem `=`.                                                                      |
| Die Datei wird nicht gefunden                   | Sie heißt genau `.env`, mit Punkt am Anfang und ohne Endung. Der Editor von Windows hängt gern `.txt` an. Sie liegt im selben Ordner wie die `compose.yaml`. |
| Du findest die Datei nicht im Ordner            | Namen mit Punkt am Anfang sind versteckt. `ls -a` zeigt sie.                                                                                                 |

## Passwörter in der `.env`

Trägst du dort Zugangsdaten ein, stehen sie lesbar in der Datei. Das Installationsskript lässt deshalb nur root hinein. Hast du sie selbst angelegt, hol das nach:

```sh
chmod 600 .env
```

Nach dem ersten Start liegen die Zugangsdaten verschlüsselt in der Datenbank. Du kannst die Zeilen in der `.env` dann wieder leeren. Lad die Datei nie auf GitHub hoch, in diesem Projekt schließt die `.gitignore` sie aus.

## Ohne Docker

Startest du Relais direkt mit Node.js, liest `npm start` dieselbe Datei. Statt `RELAIS_PORT`, `RELAIS_BIND` und der Variablen für HTTPS gelten dann diese:

| Variable   | Was sie bewirkt                                                                    | Standard  |
| ---------- | ---------------------------------------------------------------------------------- | --------- |
| `PORT`     | Der Port der Oberfläche                                                            | `8095`    |
| `HOST`     | Die Adresse, auf der Relais lauscht. Hinter einem Webserver nimmst du `127.0.0.1`. | `0.0.0.0` |
| `DATA_DIR` | Der Ordner für Datenbank und Schlüssel                                             | `./data`  |
| `DEMO`     | `true` zeigt erfundene Daten statt deines Mailservers, wie `npm run demo`          | `false`   |
