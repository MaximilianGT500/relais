# Changelog

Alle wichtigen Änderungen an Relais stehen in dieser Datei. Die Versionsnummern folgen [Semantic Versioning](https://semver.org/lang/de/).

## 2.3.0 (2026-12-28)

Fällt ein Versandweg aus, stellt Relais auf Wunsch von selbst auf einen anderen um. Dazu gibt es jetzt beliebig viele Testnachrichten. Die Idee kam von [Bennet Gallein](https://github.com/bennetgallein) in [#3](https://github.com/MaximilianGT500/relais/issues/3).

### Neu

- **Ausweichweg je Versandweg**: Kommen mehrere Testnachrichten in Folge nicht oder zu spät an, ziehen Domains und Postfächer auf den Ausweichweg um und später von selbst zurück. Umstellen geht auch von Hand mit einem Klick. Ausgeschaltet, bis du es einrichtest, für Mailcow und Stalwart. [So funktioniert es](docs/dns-und-versand.md#ausweichweg)
- **SPF für beide Wege**: Unter **Domains** prüft Relais jetzt auch, ob SPF den Ausweichweg erlaubt
- **Mehrere Testnachrichten**, jede mit eigenem Absender, Ziel, Abstand, Verlauf und Alarm. Unter **Dienste** siehst du alle untereinander
- **Spam-Ordner und Nachzügler**: Relais findet eine Testnachricht auch im Spam-Ordner und trägt nach, wenn sie erst später ankam
- **Alarm, wenn ein Versandweg nichts mehr annimmt**, auch ohne Testnachricht
- **Ruhezeit**: Nachts kommen nur kritische Alarme durch, der Rest danach in einer Nachricht. Zu finden unter **Einstellungen › Benachrichtigungen**
- **Prometheus**: Messwerte für Testnachrichten und Ausweichwege, dazu beides im Tagesbericht

### Verbessert

- Nach einem Fehlschlag testet Relais zunächst alle 5 Minuten weiter, statt den ganzen Abstand abzuwarten
- Ist nur das Ziel der Testnachricht nicht erreichbar, steht das so im Alarm

### Behoben

- **Testnachricht**: Ein leerer Absender nimmt jetzt wie beschrieben den Benutzer. Bisher ging dann gar keine Nachricht hinaus
- **Versanddienste**: Nur Server zum Senden zählen als Dienst. Eine Zustellung an ein Postfach bei Mailgun galt bisher als Versand über Mailgun. Danke an [Bennet Gallein](https://github.com/bennetgallein)

### Update

Mit `sudo relais update` ist nichts weiter zu tun. Deine bisherige Testnachricht bleibt mit Zugang und Verlauf erhalten. Ab wann sie als zu langsam gilt, stellst du jetzt bei ihr selbst ein statt bei der Alarmregel, dein Wert ist übernommen.

## 2.2.0 (2026-12-25)

Relais gibt es jetzt auch in Hell, und es zeigt Nachrichten, die deine Anwendungen direkt an einen Versanddienst übergeben, getrennt von denen deines Mailservers.

### Neu

- **Heller Modus**: Dunkel, hell oder so, wie dein Gerät eingestellt ist. Umschalten kannst du im Menü unten links, bei der Anmeldung und unter **Einstellungen › Mein Konto**
- **Versanddienste als zweite Datenquelle**: Die Übersicht, die Seite jedes Dienstes und jede Nachricht zeigen, ob sie über deinen Mailserver lief oder direkt beim Dienst ankam. Unter **Nachrichten** filterst du danach. [So funktioniert es](docs/verbinden.md#über-den-mailserver-oder-direkt)
- **Hinweis**, wenn dein Mailserver über einen Dienst sendet, mit dem Relais noch nicht verbunden ist
- **Scaleway TEM** liest auf Wunsch alle Projekte, die der Schlüssel sieht
- **Technitium** als DNS-Anbieter

### Verbessert

- Der erste Abruf bei Scaleway TEM holt bis zu 20.000 statt 3.000 Nachrichten
- Bremst ein DNS-Anbieter die Abfragen, wartet Relais länger und versucht es öfter

### Behoben

- **Hetzner**: Einträge der Hauptdomain ließen sich nicht ändern, Hetzner antwortete mit 404. Danke an [Bennet Gallein](https://github.com/bennetgallein)
- **Hetzner**: Sekundäre Zonen erscheinen nicht mehr, dort lassen sich keine Einträge ändern
- **Gandi**: Relais schickt den Namen der Hauptdomain jetzt so, wie Gandi ihn dokumentiert. Bisher drohte derselbe Fehler wie bei Hetzner
- **OVHcloud**: Lange TXT-Einträge wie DKIM-Schlüssel mit 2048 Bit kommen in der Form an, die OVHcloud annimmt
- **Installationsskript**: Bricht ein Update ab, gilt weiter die bisherige `compose.yaml`. Beim Umstieg von 2.0.1 oder älter hätte Relais sonst mit leeren Ordnern starten können

### Update

Mit `sudo relais update` ist nichts weiter zu tun. Sendest du über Scaleway TEM und hast es noch nicht verbunden, hol das unter **Versanddienste** nach.

## 2.1.0 (2026-12-25)

Deine Daten liegen jetzt in normalen Ordnern neben der `compose.yaml` statt in Docker-Volumes.

### Geändert

- **Ordner statt Volumes**: Datenbank und Schlüssel in `data`, PostgreSQL in `postgres`, die Zertifikate von Caddy in `caddy`. Mit dem Installationsskript findest du alles unter `/opt/relais`. Der Container setzt beim Start die Rechte: Lesen kann den Ordner `data` nur root und der Benutzer 1000

### Update

Mit dem Installationsskript genügt `sudo relais update`, deine Daten ziehen dabei um. Die alten Volumes bleiben liegen, bis du sie löschst.

Mit Docker Compose allein nimmst du sie über eine Sicherung mit:

```sh
docker compose exec -T relais relais backup >relais.tar.gz
docker compose down
curl -fsSLO https://raw.githubusercontent.com/MaximilianGT500/relais/main/compose.yaml
docker compose pull
docker compose run --rm --no-deps -T relais relais restore <relais.tar.gz
docker compose up -d
```

Läuft PostgreSQL im zweiten Container, startest du ihn vor dem Einspielen mit `docker compose up -d --wait postgres`.

## 2.0.1 (2026-12-24)

Zwei falsche Alarme weniger: Relais liest Reverse DNS jetzt richtig und erwartet nur noch Dienste, die dein Server auch anbietet.

### Verbessert

- **Ports**: Ein Dienst gilt erst als angeboten, wenn er einmal geantwortet hat. Vorher löst er keinen Alarm aus und steht auf der Seite **Dienste** unter „Nicht überwacht“. Port 25 prüft Relais immer. Schaltest du einen Dienst später ab, nimmst du ihn dort mit **Nicht mehr überwachen** heraus

### Behoben

- **Reverse DNS** meldete immer „Kein Reverse DNS“, auch wenn der Eintrag stimmte
- In den DMARC-Berichten fehlte bei jedem Server der Name. Bei schon eingelesenen Berichten trägt Relais ihn nach

### Update

Es ist nichts weiter zu tun. Falsche Alarme zu Reverse DNS und nicht angebotenen Diensten schließen sich nach dem Update von selbst.

## 2.0.0 (2026-12-24)

Relais versteht jetzt auch Stalwart, bindet elf Versanddienste an, speichert auf Wunsch in PostgreSQL und spricht sechs Sprachen.

### Neu

- **Stalwart** als Mailserver, ab Version 0.16: Relais bekommt jedes Ereignis sofort über einen Webhook, den es selbst einrichtet. Postfächer, Aliasse, Versandwege, Warteschlange und Sperren bearbeitest du wie bei Mailcow. [Die Unterschiede](docs/dns-und-versand.md#unterschiede-zwischen-mailcow-und-stalwart)
- **Elf Versanddienste**: Zu Amazon SES kommen Brevo, MailerSend, Mailgun, Mailjet, Postmark, Resend, Scaleway TEM, SendGrid, SMTP2GO und SparkPost. Du siehst Kontingent, Ruf, Domains und Sperrliste, und was nach der Übergabe mit jeder Nachricht passiert. Mehrere Konten beim selben Dienst sind möglich. [So verbindest du sie](docs/verbinden.md#versanddienste)
- **PostgreSQL** statt SQLite, neben Relais oder auf deinem eigenen Server. `sudo relais database postgres` zieht mit allen Daten um, zurück geht es genauso. [Wann sich das lohnt](docs/betrieb.md#sqlite-oder-postgresql)
- **Sechs Sprachen**: Deutsch, Englisch, Französisch, Spanisch, Italienisch und Niederländisch, in der Oberfläche, in Alarmen und im Tagesbericht. Jeder Zugang wählt seine eigene
- **Seite „Empfänger“**: Eine Adresse nachschlagen und sehen, was ankam, was scheiterte und auf welcher Sperrliste sie steht. Als CSV zum Bereinigen von Verteilern
- **Farbe in den Diagrammen**: Jeder Versandweg und jeder Dienst hat seine eigene, auch im Weg der Nachrichten auf der Übersicht
- **Alarm**, wenn ein Versanddienst eine Domain nicht mehr als bestätigt führt
- **Versandwege** mit Vorlagen für Scaleway TEM und SparkPost. Bei sieben Diensten reicht der schon gespeicherte Zugang
- **Installationsskript und Befehl `relais`** auf Deutsch und Englisch, mit den neuen Optionen `--lang` und `--database`
- **Anleitungen auf Englisch**, dazu eine englische Vorlage für die `.env`

### Verbessert

- Bei Nachrichten über einen Versanddienst erkennt Relais den Anbieter hinter eigenen Domains, sobald dein Server schon einmal dorthin zugestellt hat
- Zahlen, Zeiten und Größen stehen in der Schreibweise der gewählten Sprache, auch in CSV-Dateien
- Sicherungen lassen sich zwischen SQLite und PostgreSQL hin und her spielen
- Kommt eine Domain, ein Schlüssel oder ein Versanddienst dazu, prüft Relais das DNS gleich und nicht erst nach einer halben Stunde
- Tabellen und Seitenleiste passen sich kleinen und niedrigen Fenstern an, statt über den Rand zu laufen

### Behoben

- Messwerte wie Auslastung, Erreichbarkeit und Länge der Warteschlange gingen nach 14 Tagen fast vollständig verloren. Sie bleiben jetzt als Stundenmittel erhalten
- Der Alarm für geänderte DNS-Einträge schlug an, obwohl nur ein weiterer Schlüssel in die Prüfung gekommen war

### Geändert

- **Amazon SES** steht nicht mehr in den Einstellungen, sondern unter **Versanddienste**. Deinen Zugang übernimmt Relais, auch die Adresse für Amazon SNS bleibt dieselbe
- **Messwerte für Prometheus** heißen anders und haben englische Beschreibungen: `relais_ses_sent_24h` ist jetzt `relais_sending_used`, `relais_ses_quota_24h` ist `relais_sending_quota`, `relais_ses_bounce_ratio` ist `relais_sending_bounce_ratio` und `relais_ses_complaint_ratio` ist `relais_sending_complaint_ratio`. Bei `relais_source_up` beginnen die Quellen des Mailservers mit `server.` statt mit `mailcow.`
- **Schnittstelle**: Aus `/api/ses` ist `/api/sending` geworden, in Listen steht `via` statt `viaSes`
- **Sicherungen** haben ein neues Format. Alte lassen sich weiter einspielen, neue nicht in Version 1

### Update

```sh
sudo relais update
```

Mit Docker Compose lädst du die neue [`compose.yaml`](compose.yaml), dann `docker compose pull` und `docker compose up -d`. Die Datenbank passt sich beim ersten Start an, bei vielen Nachrichten dauert das eine Weile. Zurück auf Version 1 geht es danach nur mit einer Sicherung von vorher.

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
