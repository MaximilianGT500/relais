# Betrieb

- [Der Befehl `relais`](#der-befehl-relais)
- [Aktualisieren](#aktualisieren)
- [SQLite oder PostgreSQL](#sqlite-oder-postgresql)
- [Sichern und wiederherstellen](#sichern-und-wiederherstellen)
- [Auf einen anderen Server umziehen](#auf-einen-anderen-server-umziehen)
- [Passwort vergessen](#passwort-vergessen)
- [Sprache und Darstellung](#sprache-und-darstellung)
- [Was Relais speichert und wie lange](#was-relais-speichert-und-wie-lange)
- [Prometheus und API](#prometheus-und-api)
- [Protokoll](#protokoll)
- [Entfernen](#entfernen)

## Der Befehl `relais`

Das [Installationsskript](installation.md#mit-dem-installationsskript) richtet ihn ein. Alle Befehle brauchen `sudo`.

| Befehl                   | Was er tut                                                       |
| ------------------------ | ---------------------------------------------------------------- |
| `relais status`          | Zustand, Version und Adresse zeigen, auch ob ein Update da ist   |
| `relais logs`            | Protokoll mitlesen, beenden mit Strg+C                           |
| `relais start`           | Relais starten                                                   |
| `relais stop`            | Relais anhalten                                                  |
| `relais restart`         | Relais neu starten                                               |
| `relais env`             | Die [`.env`](env.md) öffnen, prüfen und übernehmen               |
| `relais update`          | Daten sichern und auf die neueste Version aktualisieren          |
| `relais backup [ordner]` | Daten sichern, Relais läuft dabei weiter                         |
| `relais restore <datei>` | Eine Sicherung einspielen                                        |
| `relais database`        | Datenbank zeigen, mit `postgres` oder `sqlite` dahinter umziehen |
| `relais code`            | Den Einrichtungscode für den ersten Zugang zeigen                |
| `relais users`           | Alle Zugänge zeigen                                              |
| `relais password <name>` | Ein vergessenes Passwort zurücksetzen                            |
| `relais uninstall`       | Relais entfernen, die Daten bleiben                              |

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

## SQLite oder PostgreSQL

Relais speichert von sich aus in einer Datei, mit SQLite. Das reicht fast immer und ist am schnellsten: In unserem Test verarbeitete Relais damit auf zwei Kernen rund 10.000 Protokollzeilen in der Sekunde, mit PostgreSQL rund 2.000. Beides liegt weit über dem, was ein Mailserver schreibt.

PostgreSQL passt, wenn du ohnehin eines betreibst, es dort mit sicherst oder die Daten auch mit anderen Programmen auswerten willst. Getestet ist Relais mit PostgreSQL 16 und 19.

### PostgreSQL neben Relais

```sh
sudo relais database postgres
```

Der Befehl sichert die Daten, startet PostgreSQL 19 als zweiten Container, spielt alles dort ein und startet Relais neu. Klappt etwas nicht, läuft Relais mit dem alten Stand weiter. Zurück geht es genauso mit `sudo relais database sqlite`.

Bei einer neuen Installation nimmst du gleich `--database postgres`. Von Hand trägst du das in die [`.env`](env.md#mit-postgresql) ein.

### Dein eigener PostgreSQL-Server

1. Leg eine leere Datenbank und einen Benutzer an, dem sie gehört:

   ```sql
   CREATE USER relais WITH PASSWORD 'ein-langes-passwort';
   CREATE DATABASE relais OWNER relais;
   ```

2. Sichere die Daten mit `sudo relais backup`, wenn du sie mitnehmen willst.
3. Trag die Adresse mit `sudo relais env` ein: `DATABASE_URL=postgres://relais:ein-langes-passwort@db.example.com:5432/relais?sslmode=require`
4. Spiel die Sicherung mit `sudo relais restore <datei>` ein.

An einer Datenbank darf immer nur ein Relais hängen, ein zweites bricht nach 30 Sekunden mit einer Meldung ab. Dafür hält Relais eine Verbindung dauerhaft offen. Hinter PgBouncer brauchst du deshalb `pool_mode = session`.

## Sichern und wiederherstellen

```sh
sudo relais backup
sudo relais restore /opt/relais/backups/relais-2026-12-24-120000.tar.gz
```

Die Sicherung enthält alle Daten, egal aus welcher Datenbank, den Schlüssel für die gespeicherten Zugangsdaten und deine `.env`. Wer sie hat, kommt an deine Zugangsdaten. Bewahr sie so sicher auf wie den Server selbst.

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

Eine Sicherung aus SQLite lässt sich in PostgreSQL einspielen und umgekehrt. Sicherungen aus Version 1 gehen auch.

Jede Nacht sichern, zum Beispiel mit `sudo crontab -e`:

```
15 4 * * * /usr/local/bin/relais backup /srv/backups/relais
```

Alte Sicherungen löscht Relais dabei nicht von selbst.

## Auf einen anderen Server umziehen

1. Sichere die Daten auf dem alten Server mit `sudo relais backup` und kopier die Datei auf den neuen.
2. Richte Relais dort mit dem [Installationsskript](installation.md#mit-dem-installationsskript) ein. Einen Zugang legst du nicht an.
3. Spiel die Sicherung mit `sudo relais restore <datei>` ein und melde dich mit deinem bisherigen Zugang an.
4. Trag in Mailcow beim API-Key die Adresse des neuen Servers ein. Bei Stalwart prüfst du unter **Einstellungen › Mailserver**, ob die Adresse von Relais noch stimmt.

## Passwort vergessen

```sh
sudo relais password emi
```

Relais setzt ein neues Passwort und zeigt es an. Dabei beendet es alle Sitzungen dieses Zugangs und schaltet seinen Zwei-Faktor-Schutz aus. Ohne den Befehl `relais`:

```sh
docker compose exec relais relais password emi
```

## Sprache und Darstellung

Jeder Zugang wählt seine Sprache unter **Einstellungen › Mein Konto**. Die Sprache von Alarmen, Tagesbericht und E-Mails stellst du unter **Einstellungen › Benachrichtigungen** ein. Protokoll und Kommandozeile folgen `RELAIS_LANGUAGE` aus der [`.env`](env.md).

Den ganzen Tag über zählt Relais nach deiner Zeitzone. Auch die steht in der `.env`, als `TZ`.

Dunkel, hell oder wie dein Gerät: Das schaltest du im Menü unten links um. Es gilt für den Browser, in dem du es einstellst.

## Was Relais speichert und wie lange

Alles liegt in einer Datenbank auf deinem Server. Relais schickt keine Nutzungsdaten an uns oder andere.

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

| Messwert                                                        | Was er zeigt                                                           |
| --------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `relais_deliveries_24h`                                         | Zustellungen der letzten 24 Stunden je Richtung, Ergebnis und Anbieter |
| `relais_scans_24h`                                              | Prüfungen von Rspamd je Entscheidung                                   |
| `relais_queue_messages`, `relais_queue_oldest_seconds`          | Länge der Warteschlange und Alter der ältesten Nachricht               |
| `relais_service_up`, `relais_certificate_expiry_seconds`        | Ob ein Dienst antwortet und wie lange sein Zertifikat noch gilt        |
| `relais_sending_used`, `relais_sending_quota`                   | Verbrauch und Kontingent je Versanddienst                              |
| `relais_sending_bounce_ratio`, `relais_sending_complaint_ratio` | Bounce- und Beschwerderate, soweit der Dienst sie nennt                |
| `relais_roundtrip_up`, `relais_roundtrip_seconds`               | Ob die letzte Testnachricht pünktlich ankam und wie lange sie brauchte |
| `relais_roundtrip_spam`                                         | Ob die letzte Testnachricht im Spam-Ordner landete                     |
| `relais_route_fallback`                                         | Ob ein Versandweg gerade auf seinen Ausweichweg umgestellt ist         |
| `relais_incidents_open`                                         | Offene Alarme je Stufe                                                 |
| `relais_source_up`                                              | Ob eine Datenquelle liefert                                            |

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
