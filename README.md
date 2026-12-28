<div align="center">
  <a href="https://lunoxia-studio.de/relais/"><img src="docs/bilder/banner.webp" alt="Ist die E-Mail angekommen? Nein, Microsoft lehnt sie ab." width="100%"></a>
  <h1>Relais</h1>
  <p>E-Mail-Monitoring für Mailcow und Stalwart</p>

[![Prüfung](https://img.shields.io/github/actions/workflow/status/MaximilianGT500/relais/ci.yml?branch=main&label=Pr%C3%BCfung&style=flat-square&labelColor=000000&color=404040)](https://github.com/MaximilianGT500/relais/actions/workflows/ci.yml)
[![Version](https://img.shields.io/github/v/release/MaximilianGT500/relais?label=Version&style=flat-square&labelColor=000000&color=404040)](CHANGELOG.md)
[![Docker-Image](https://img.shields.io/badge/Docker-ghcr.io-404040?style=flat-square&logo=docker&logoColor=white&labelColor=000000)](https://github.com/MaximilianGT500/relais/pkgs/container/relais)
[![Lizenz](https://img.shields.io/github/license/MaximilianGT500/relais?label=Lizenz&style=flat-square&labelColor=000000&color=404040)](LICENSE)

<a href="https://lunoxia-studio.de/relais/">Website</a> &emsp; <a href="https://lunoxia-studio.de/relais/demo/">Demo</a> &emsp; <a href="#installation">Installation</a> &emsp; <a href="docs/env.md">Die&nbsp;.env&nbsp;erklärt</a> &emsp; <a href="CHANGELOG.md">Changelog</a> &emsp; <a href="README.en.md">English</a>

</div>

Relais zeigt dir für jede Nachricht deines Mailservers, ob sie angekommen ist, wo sie hängt und warum sie abgelehnt wurde. Geht ein Teil deiner E-Mails über Amazon SES, Brevo oder einen anderen Versanddienst, siehst du auch, was dort damit passiert. Dazu prüft Relais DNS-Einträge, Blocklisten, Zertifikate und Dienste und meldet sich, wenn etwas nicht stimmt. Alles läuft in einem Container auf deinem eigenen Server.

<img src="docs/bilder/uebersicht.webp" alt="Übersicht: Microsoft lehnt Nachrichten ab, darunter der Weg aller Nachrichten vom Versand bis zum Ergebnis" width="100%">

## Was Relais kann

<table>
  <tr>
    <td width="50%"><img src="docs/bilder/nachricht.webp" alt="Eine abgelehnte Nachricht mit Grund und Ratschlägen"></td>
    <td width="50%"><img src="docs/bilder/versanddienste.webp" alt="Drei verbundene Versanddienste mit Kontingent, Verlauf und Bounces"></td>
  </tr>
  <tr>
    <td>Jeder Bounce mit Grund und dem, was du tun kannst</td>
    <td>Alle Versanddienste an einem Ort</td>
  </tr>
  <tr>
    <td><img src="docs/bilder/domains.webp" alt="DNS-Prüfung von drei Domains"></td>
    <td><img src="docs/bilder/alarme.webp" alt="Offene Alarme"></td>
  </tr>
  <tr>
    <td>DNS-Einträge prüfen und beim Anbieter korrigieren</td>
    <td>Alarme, bevor sich jemand beschwert</td>
  </tr>
</table>

- **Zustellung:** Jede Nachricht mit Empfänger, Verlauf und Antwort des Zielservers, in Echtzeit. Dazu die Warteschlange und die Zustellrate je Anbieter.
- **Bounces:** 24 Ursachen in verständlichen Worten, vom vollen Postfach bis zum schlechten Ruf der Server-IP.
- **Empfänger:** Eine Adresse nachschlagen und sehen, was ankam, was scheiterte und auf welcher Sperrliste sie steht.
- **Versanddienste:** Kontingent, Ruf, Domains, Sperrliste und jedes Ergebnis von Amazon SES, Brevo, MailerSend, Mailgun, Mailjet, Postmark, Resend, Scaleway TEM, SendGrid, SMTP2GO und SparkPost, auch für Nachrichten, die nie über deinen Mailserver liefen.
- **Versandwege:** Je Domain oder Postfach festlegen, ob der eigene Server, einer dieser Dienste oder ein anderer Server mit STARTTLS verschickt. Fällt ein Weg aus, stellt Relais auf Wunsch von selbst auf einen anderen um.
- **DNS:** Soll und Ist für MX, SPF, DKIM, DMARC, MTA-STS, DANE und mehr. Änderungen gehen direkt an Amazon Route 53, Cloudflare, deSEC, DigitalOcean, Gandi, Hetzner, INWX, IONOS, netcup, OVHcloud, Porkbun, PowerDNS, Technitium oder United Domains.
- **Postfächer und Aliasse:** Anlegen, bearbeiten und löschen, mit Passwort, Speicher und Versandweg.
- **Spam:** Bewertung und Regeln von Rspamd zu jeder Nachricht, bei Mailcow auch die Quarantäne zum Freigeben.
- **Server:** Ports, Zertifikate, zwölf Blocklisten, DMARC- und TLS-Berichte, auf Wunsch Testnachrichten in festen Abständen. Bei Mailcow auch Container und Speicherplatz.
- **Alarme:** 26 Regeln, gemeldet über Discord, Telegram, ntfy, Slack, E-Mail oder deinen eigenen Webhook, dazu Ruhezeit und Tagesbericht.
- **Zugänge:** Rollen zum Lesen und Verwalten, Zwei-Faktor-Schutz, Änderungsverlauf, Messwerte für Prometheus.

Die Oberfläche spricht Deutsch, Englisch, Französisch, Spanisch, Italienisch und Niederländisch, in Dunkel oder Hell. Gespeichert wird in SQLite oder PostgreSQL.

## Installation

Du brauchst einen Linux-Server mit etwa 150 MB freiem Arbeitsspeicher, gern denselben, auf dem dein Mailserver läuft. Ein Befehl erledigt den Rest:

```sh
curl -fsSL https://raw.githubusercontent.com/MaximilianGT500/relais/main/install.sh | sudo bash
```

Das Skript prüft deinen Server, richtet Docker ein, falls es fehlt, und startet Relais. Nennst du ihm eine Domain, kümmert es sich auch um HTTPS, mit Caddy oder über das Nginx von Mailcow. Am Ende zeigt es dir die Adresse und einen Einrichtungscode.

Danach fragt Relais nach deinem Mailserver. Bei Mailcow reicht zum Mitlesen ein schreibgeschützter API-Key, zum Bearbeiten von Postfächern, Aliassen und Versandwegen braucht er Lese-Schreib-Zugriff. Bei Stalwart nimmst du einen API-Schlüssel, ab Version 0.16. Versanddienste und dein DNS-Anbieter sind freiwillig.

### Mit Docker Compose

```sh
curl -fsSLO https://raw.githubusercontent.com/MaximilianGT500/relais/main/compose.yaml
docker compose up -d
docker compose logs relais
```

### Nur ansehen

Im Browser geht das ohne Installation, in der [Demo](https://lunoxia-studio.de/relais/demo/). Auf deinem Rechner mit erfundenen Daten und ohne Verbindung zu einem Mailserver:

```sh
docker run --rm -p 8095:8095 ghcr.io/maximiliangt500/relais node server/index.ts --demo
```

Alle Wege, auch ohne Docker, stehen in der [Anleitung zur Installation](docs/installation.md).

## Die .env

Nach dem Installationsskript ist sie fertig ausgefüllt, und du änderst sie mit `sudo relais env`. Von Hand reichen für eine eigene Domain vier Zeilen:

```ini
DOMAIN=relais.example.com
COMPOSE_PROFILES=caddy
PUBLIC_URL=https://relais.example.com
TRUST_PROXY=true
```

Was jede Variable bewirkt, erklärt [Die .env erklärt](docs/env.md) mit fertigen Beispielen, auch für Mailcow auf demselben Server, für Stalwart, PostgreSQL und deinen eigenen Webserver.

## Anleitungen

| Anleitung                                                  | Darin steht                                                                  |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------- |
| [Installation](docs/installation.md)                       | Skript, Docker Compose, Quellcode, ohne Docker, erster Start                 |
| [Die .env erklärt](docs/env.md)                            | Fertige Beispiele, jede Variable, typische Fehler                            |
| [Domain und HTTPS](docs/https.md)                          | Caddy, neben Mailcow oder Stalwart, eigener Webserver, SSH-Tunnel            |
| [Verbinden](docs/verbinden.md)                             | Mailcow, Stalwart, Rspamd, Versanddienste, DNS-Anbieter, Alarme              |
| [DNS, Postfächer und Versandwege](docs/dns-und-versand.md) | Was geprüft wird, wie Änderungen ablaufen, was bei Stalwart anders ist       |
| [Betrieb](docs/betrieb.md)                                 | Aktualisieren, PostgreSQL, sichern, umziehen, Passwort vergessen, Prometheus |
| [Entwicklung](docs/entwicklung.md)                         | Mitprogrammieren, Tests, neue Sprachen, neue Version                         |

Auf Englisch gibt es sie unter [docs/en](docs/en/installation.md).

## Sicherheit und Daten

Relais speichert Absender, Empfänger, Betreff und Verlauf, aber nie den Inhalt einer Nachricht. Alles bleibt in einer Datenbank auf deinem Server, gespeicherte Zugangsdaten sind verschlüsselt. Mehr dazu, auch wie du eine Lücke vertraulich meldest, steht in der [SECURITY.md](SECURITY.md).

## Mitmachen

Fehler und Ideen sind in den [Issues](https://github.com/MaximilianGT500/relais/issues) willkommen, Pull Requests und bessere Übersetzungen auch. Wie es geht, steht in der [CONTRIBUTING.md](CONTRIBUTING.md).

## Lizenz

[MIT](LICENSE). Relais ist ein eigenständiges Projekt und gehört nicht zu Mailcow, Stalwart, Rspamd, Amazon oder den anderen genannten Anbietern.
