# Betrieb

- [Der Befehl `relais`](#der-befehl-relais)
- [Aktualisieren](#aktualisieren)
- [Sichern und wiederherstellen](#sichern-und-wiederherstellen)
- [Auf einen anderen Server umziehen](#auf-einen-anderen-server-umziehen)
- [Passwort vergessen](#passwort-vergessen)
- [Was Relais speichert und wie lange](#was-relais-speichert-und-wie-lange)
- [Prometheus und API](#prometheus-und-api)
- [Protokoll](#protokoll)
- [Entfernen](#entfernen)

## Der Befehl `relais`

Das [Installationsskript](installation.md#mit-dem-installationsskript) richtet ihn ein. Alle Befehle brauchen `sudo`.

| Befehl                   | Was er tut                                                     |
| ------------------------ | -------------------------------------------------------------- |
| `relais status`          | Zustand, Version und Adresse zeigen, auch ob ein Update da ist |
| `relais logs`            | Protokoll mitlesen, beenden mit Strg+C                         |
| `relais start`           | Relais starten                                                 |
| `relais stop`            | Relais anhalten                                                |
| `relais restart`         | Relais neu starten                                             |
| `relais env`             | Die [`.env`](env.md) öffnen, prüfen und übernehmen             |
| `relais update`          | Daten sichern und auf die neueste Version aktualisieren        |
| `relais backup [ordner]` | Daten sichern, Relais läuft dabei weiter                       |
| `relais restore <datei>` | Eine Sicherung einspielen                                      |
| `relais code`            | Den Einrichtungscode für den ersten Zugang zeigen              |
| `relais users`           | Alle Zugänge zeigen                                            |
| `relais password <name>` | Ein vergessenes Passwort zurücksetzen                          |
| `relais uninstall`       | Relais entfernen, die Daten bleiben                            |

## Aktualisieren

```sh
sudo relais update
```

Der Befehl sichert zuerst deine Daten nach `/opt/relais/backups` und behält die letzten drei Sicherungen. Danach lädt er das neue Image und startet Relais neu. Deine `.env` bleibt, wie sie ist.

Mit Docker Compose allein sind es zwei Befehle:

```sh
docker compose pull
docker compose up -d
```

Baust du das Image aus dem Quellcode, holst du die neuen Dateien und startest `docker compose up -d --build`.

Die Datenbank passt sich beim Start an. Zurück auf eine ältere Version geht es danach nicht mehr, dafür spielst du eine Sicherung ein. Was sich geändert hat, steht im [Changelog](../CHANGELOG.md).

## Sichern und wiederherstellen

```sh
sudo relais backup
sudo relais restore /opt/relais/backups/relais-2026-12-23-120000.tar.gz
```

Die Sicherung enthält die Datenbank, den Schlüssel für die gespeicherten Zugangsdaten und deine `.env`. Wer sie hat, kommt an deine Zugangsdaten. Bewahr sie so sicher auf wie den Server selbst.

Ohne den Befehl `relais` geht es genauso:

```sh
docker compose exec -T relais relais backup > relais.tar.gz
```

```sh
docker compose stop relais
docker compose run --rm --no-deps -T relais relais restore < relais.tar.gz
docker compose start relais
```

Deine `.env` kopierst du dann selbst dazu. Hast du dort ein `APP_SECRET` eingetragen, brauchst du es beim Wiederherstellen.

Jede Nacht sichern, zum Beispiel mit `sudo crontab -e`:

```
15 4 * * * /usr/local/bin/relais backup /srv/backups/relais
```

Alte Sicherungen löscht Relais dabei nicht von selbst.

## Auf einen anderen Server umziehen

1. Sichere die Daten auf dem alten Server mit `sudo relais backup` und kopier die Datei auf den neuen.
2. Richte Relais dort mit dem [Installationsskript](installation.md#mit-dem-installationsskript) ein. Einen Zugang legst du nicht an.
3. Spiel die Sicherung mit `sudo relais restore <datei>` ein und melde dich mit deinem bisherigen Zugang an.
4. Trag in Mailcow beim API-Key die Adresse des neuen Servers ein.

## Passwort vergessen

```sh
sudo relais password emi
```

Relais setzt ein neues Passwort und zeigt es an. Dabei beendet es alle Sitzungen dieses Zugangs und schaltet seinen Zwei-Faktor-Schutz aus. Ohne den Befehl `relais`:

```sh
docker compose exec relais relais password emi
```

## Was Relais speichert und wie lange

Alles liegt in einer SQLite-Datenbank auf deinem Server. Relais schickt keine Nutzungsdaten an uns oder andere.

| Was                                             | Wie lange |
| ----------------------------------------------- | --------- |
| Nachrichten mit Absender, Empfänger und Verlauf | 30 Tage   |
| Am Eingang abgewiesene Nachrichten              | 14 Tage   |
| Rohe Protokollzeilen                            | 7 Tage    |
| Statistiken ohne Bezug zu einzelnen Nachrichten | 400 Tage  |

Den Inhalt von Nachrichten speichert Relais nie. Die Zeiten änderst du unter **Einstellungen › Daten und Speicher**. Betreffzeilen und rohe Protokolle kannst du dort ganz abschalten.

Gespeicherte Passwörter und Token verschlüsselt Relais mit AES-256-GCM. Der Schlüssel liegt neben der Datenbank in `secret.key` oder in deinem `APP_SECRET`. Das schützt eine kopierte Datenbank, aber nicht vor jemandem, der den ganzen Server übernimmt.

## Prometheus und API

Unter `/metrics` liegen Messwerte für Prometheus. Leg unter **Einstellungen › Zugänge** ein Token an und trag es ein:

```yaml
scrape_configs:
  - job_name: relais
    scheme: https
    authorization:
      credentials: rl_dein-token
    static_configs:
      - targets: [relais.example.com]
```

Dasselbe Token liest auch die Schnittstelle unter `/api`, ändern kann es nichts:

```sh
curl -H 'Authorization: Bearer rl_dein-token' https://relais.example.com/api/overview
```

## Protokoll

```sh
sudo relais logs
docker compose logs -f relais
```

Zur Fehlersuche setzt du `LOG_LEVEL=debug` in der [`.env`](env.md). Docker hält höchstens 30 MB vor.

## Entfernen

```sh
sudo relais uninstall
```

Das entfernt Container und Befehl. Hat Mailcow Relais mit ausgeliefert, nimmt es auch die Datei aus dessen Nginx heraus. Deine Daten und Einstellungen bleiben, bis du sie selbst löschst. Die Befehle dafür zeigt es am Ende an.

## Gut zu wissen

- Mailcow versucht es fünf Tage lang, bevor es eine Nachricht aufgibt. Relais zeigt sie dann als „Aufgegeben“ und zählt sie als Bounce.
- Spamhaus und andere Blocklisten antworten nicht, wenn du über einen öffentlichen DNS-Server wie 8.8.8.8 fragst. Relais zeigt das an, statt „sauber“ zu melden. Trag unter **Einstellungen › DNS und Blocklisten** deinen eigenen DNS-Server ein oder hol dir einen kostenlosen Spamhaus-DQS-Schlüssel.
