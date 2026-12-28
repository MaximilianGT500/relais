# Verbinden

Alle Verbindungen richtest du im Browser ein. Bei jeder prüft Relais den Zugang, bevor es ihn speichert, und nennt dir den Grund, wenn etwas fehlt.

- [Mailserver](#mailserver): [Mailcow](#mailcow) oder [Stalwart](#stalwart)
- [Rspamd](#rspamd)
- [Versanddienste](#versanddienste): [Amazon SES](#amazon-ses) und zehn andere
- [DNS-Anbieter](#dns-anbieter)
- [DMARC-Postfach](#dmarc-postfach)
- [Testnachrichten](#testnachrichten)
- [Alarme aufs Handy](#alarme-aufs-handy)

Nötig ist nur der Mailserver. Alles andere nimmst du dazu, wann du willst.

## Mailserver

Unter **Einstellungen › Mailserver** wählst du, was bei dir läuft. Wechselst du später, bleiben alle bisherigen Nachrichten erhalten.

### Mailcow

1. Öffne in Mailcow **System › Konfiguration › Zugang › Administratoren** und klapp den Bereich zur API auf.
2. Leg einen API-Key an:

   | Art des Keys         | Was Relais damit kann                                                                                                                                                                 |
   | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | Schreibgeschützt     | Alles anzeigen: Nachrichten, Bounces, Warteschlange, Quarantäne, Postfächer, Dienste                                                                                                  |
   | Lese-Schreib-Zugriff | Dazu Postfächer, Aliasse und [Versandwege](dns-und-versand.md#versandwege) bearbeiten, DKIM und MTA-STS einrichten, die Warteschlange steuern, Quarantäne freigeben, Sperren aufheben |

3. Trag bei den erlaubten IP-Adressen den Server ein, auf dem Relais läuft. Stimmt die Adresse nicht, nennt dir der Verbindungstest die richtige.
4. Trag in Relais die Adresse deiner Oberfläche und den Key ein.

Beim ersten Abruf liest Relais das Protokoll ein, das Mailcow noch vorhält. Standard sind 9.999 Zeilen je Dienst, einstellbar mit `LOG_LINES` in der `mailcow.conf`.

Lehnt Mailcow den Key ab, wartet Relais 15 Minuten bis zum nächsten Versuch. So sperrt dich Fail2ban nicht aus. **Verbindung testen** versucht es sofort.

### Stalwart

Du brauchst Stalwart ab Version 0.16.

1. Melde dich in Stalwart als Administrator an, öffne **Account › Credentials › API Keys** und leg einen Schlüssel an. Statt des Schlüssels gehen auch Benutzer und Passwort eines Administrators.
2. Trag in Relais die Adresse von Stalwart und den Schlüssel ein. Das Feld für den Benutzer bleibt bei einem Schlüssel leer.
3. Prüf, ob Stalwart Relais erreicht. Es schickt seine Ereignisse an die öffentliche Adresse von Relais. Laufen beide im selben Docker-Netz, trägst du unter **Adresse von Relais für Stalwart** `http://relais:8095` ein.

Den Webhook für die Ereignisse legt Relais in Stalwart selbst an und hält ihn aktuell. Jedes Ereignis ist mit einem eigenen Schlüssel signiert. Nachrichten von vor der Verbindung kennt Relais nicht, denn Stalwart gibt sie nicht heraus.

Liegen beide in Docker, aber in verschiedenen Netzen, hängst du Relais mit einer `compose.override.yaml` ins Netz von Stalwart:

```yaml
services:
  relais:
    networks: [default, stalwart]

networks:
  stalwart:
    external: true
    name: stalwart_default
```

Was bei Stalwart anders ist als bei Mailcow, steht unter [DNS, Postfächer und Versandwege](dns-und-versand.md#unterschiede-zwischen-mailcow-und-stalwart).

## Rspamd

Bei Mailcow kommt der Prüfverlauf schon über die API. Mit dem Passwort der Rspamd-Oberfläche kommen Regeln mit Beschreibung, Lernstand und Fehlermeldungen dazu. Du setzt es in Mailcow unter **System › Konfiguration › Zugang › Rspamd UI**.

Stalwart hat einen eigenen Spamfilter. Hast du trotzdem Rspamd davor, trägst du unter **Einstellungen › Rspamd** seine Adresse und das Passwort ein.

## Versanddienste

Verschickt ein Teil deiner E-Mails über einen Dienst wie Brevo, sagt dein Mailserver nur „übergeben“. Was danach passiert, weiß allein der Dienst. Relais holt diese Ergebnisse und führt beide Seiten zu einer Nachricht zusammen. Dazu siehst du Kontingent, Ruf, bestätigte Domains und die Sperrliste.

Unter **Versanddienste › Dienst verbinden** wählst du den Dienst und trägst den Schlüssel ein. Mehrere Konten beim selben Dienst sind möglich.

| Dienst                    | Was du eingibst                                      | Wie Ergebnisse ankommen     | Sperrliste            | Domains          |
| ------------------------- | ---------------------------------------------------- | --------------------------- | --------------------- | ---------------- |
| [Amazon SES](#amazon-ses) | Region, Zugangsschlüssel                             | Über Amazon SNS oder SQS    | Ansehen und ändern    | Ansehen, anlegen |
| Brevo                     | API-Schlüssel, nicht den SMTP-Schlüssel              | Abfrage, Webhook freiwillig | Ansehen und entfernen | Ansehen, anlegen |
| MailerSend                | API-Token mit vollem Zugriff                         | Abfrage                     | Ansehen und ändern    | Ansehen          |
| Mailgun                   | Standort, API-Schlüssel                              | Abfrage, Webhook freiwillig | Ansehen und ändern    | Ansehen, anlegen |
| Mailjet                   | API-Schlüssel und geheimer Schlüssel                 | Webhook                     | Nicht abrufbar        | Ansehen          |
| Postmark                  | Server-Token, für Domains zusätzlich das Konto-Token | Abfrage, Webhook freiwillig | Ansehen und ändern    | Ansehen          |
| Resend                    | API-Schlüssel mit „Full access“                      | Abfrage, Webhook freiwillig | Ansehen und ändern    | Ansehen, anlegen |
| Scaleway TEM              | Projekt-ID, geheimer Schlüssel                       | Abfrage                     | Ansehen und ändern    | Ansehen, anlegen |
| SendGrid                  | Standort, API-Schlüssel mit vollem Zugriff           | Webhook                     | Ansehen und entfernen | Ansehen          |
| SMTP2GO                   | Standort, API-Schlüssel                              | Abfrage                     | Ansehen und ändern    | Ansehen, anlegen |
| SparkPost                 | Standort, API-Schlüssel                              | Abfrage                     | Ansehen und ändern    | Ansehen, anlegen |

**Abfrage** heißt, Relais fragt jede Minute selbst nach. Das geht auch, wenn Relais aus dem Internet nicht erreichbar ist. **Webhook** heißt, der Dienst meldet sich sofort bei Relais. Dafür braucht Relais eine öffentliche Adresse mit HTTPS. Den Webhook richtest du auf der Seite des Dienstes mit einem Klick ein. Relais nimmt Meldungen nur unter einer geheimen Adresse an und prüft die Signatur, wenn der Dienst eine mitschickt.

Fehlt dein Dienst, siehst du weiterhin alles bis zur Übergabe. Wie du einen ergänzt, steht in der [CONTRIBUTING.md](../CONTRIBUTING.md#einen-versanddienst-ergänzen).

### Amazon SES

Leg in AWS IAM einen eigenen Benutzer für Relais an und gib ihm nur diese Rechte:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": [
        "ses:GetAccount",
        "ses:GetSendStatistics",
        "ses:ListEmailIdentities",
        "ses:GetEmailIdentity",
        "ses:ListConfigurationSets",
        "ses:GetConfigurationSetEventDestinations",
        "ses:ListSuppressedDestinations",
        "ses:PutSuppressedDestination",
        "ses:DeleteSuppressedDestination",
        "cloudwatch:GetMetricData"
      ],
      "Resource": "*"
    }
  ]
}
```

Damit siehst du Kontingent, Ruf, Domains und Sperrliste. Willst du mehr, ergänzt du:

| Wofür                                                                       | Zusätzliche Rechte                                                  |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Domains aus Relais heraus in SES anlegen                                    | `ses:CreateEmailIdentity`, `ses:PutEmailIdentityMailFromAttributes` |
| Denselben Schlüssel als [Versandweg](dns-und-versand.md#versandwege) nehmen | `ses:SendRawEmail`                                                  |
| Rückmeldungen über eine SQS-Warteschlange                                   | `sqs:ReceiveMessage`, `sqs:DeleteMessage` für diese Warteschlange   |

Ob eine Nachricht nach der Übergabe an SES wirklich ankam, erfährt Relais nur über Ereignisse. Dafür gibt es zwei Wege:

- **Amazon SNS direkt an Relais**, wenn Relais aus dem Internet über HTTPS erreichbar ist. Die Adresse zeigt dir Relais auf der Seite des Dienstes, das Abo bestätigt es selbst. Jede Nachricht prüft es anhand der Signatur von Amazon.
- **Eine SQS-Warteschlange**, wenn Relais hinter einer Firewall steht.

### Über den Mailserver oder direkt

Ein Versanddienst ist für Relais eine eigene Datenquelle. Sobald er verbunden ist, siehst du alles, was er verschickt:

- **Mailcow über Scaleway TEM:** Dein Mailserver übergibt die Nachricht an den Dienst. Relais führt beide Meldungen zu einer zusammen, vom Absender bis zur Antwort des Zielservers.
- **Scaleway TEM, direkt:** Deine Anwendung schickt die Nachricht über die API oder SMTP selbst zum Dienst. Dein Mailserver weiß davon nichts, Relais kennt sie nur vom Dienst.

Beides steht getrennt im Diagramm auf der Übersicht, und unter **Nachrichten** wählst du es beim Versandweg aus.

Senden deine Anwendungen bei Scaleway über ein anderes Projekt als dein Mailserver, stellst du bei der Verbindung **Nachrichten holen aus** auf alle Projekte. Der API-Schlüssel braucht dann in jedem davon das Recht `TransactionalEmailFullAccess`.

## DNS-Anbieter

Verbinde den Anbieter, bei dem deine Zonen liegen, unter **Einstellungen › DNS-Anbieter** oder direkt auf der Seite **Domains**. Welche Rechte der Token braucht, steht dort Schritt für Schritt.

| Anbieter        | Was du eingibst                                      | Hinweis                                                                                                    |
| --------------- | ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Amazon Route 53 | Zugangsschlüssel und geheimer Schlüssel              | Kann derselbe Benutzer wie für SES sein                                                                    |
| Cloudflare      | API-Token                                            | Nicht der globale Schlüssel                                                                                |
| deSEC           | Token                                                |                                                                                                            |
| DigitalOcean    | API-Token                                            |                                                                                                            |
| Gandi           | Persönlicher Zugangstoken                            |                                                                                                            |
| Hetzner         | API-Token                                            | DNS in der Hetzner Console. Token aus der früheren DNS Console gehen nicht mehr                            |
| INWX            | Benutzer und Passwort                                | Am besten ein Unterbenutzer nur für Nameserver                                                             |
| IONOS           | API-Schlüssel                                        | Domains und Webhosting, nicht IONOS Cloud                                                                  |
| netcup          | API-Schlüssel                                        | CloudDNS. Für andere Domains gibt es die ältere CCP-Schnittstelle.                                         |
| OVHcloud        | Anwendungsschlüssel, Geheimnis, Verbraucherschlüssel |                                                                                                            |
| Porkbun         | API-Schlüssel und geheimer Schlüssel                 | „API Access“ muss bei jeder Domain an sein                                                                 |
| PowerDNS        | Adresse und Schlüssel der API                        | Dein eigener Nameserver                                                                                    |
| Technitium      | Adresse der Weboberfläche und API-Token              | Dein eigener Nameserver. Der Benutzer des Tokens braucht je Zone die Rechte „View“, „Modify“ und „Delete“. |
| United Domains  | API-Schlüssel                                        |                                                                                                            |

Liegt eine Domain woanders, prüft Relais sie trotzdem und zeigt dir die Einträge zum Kopieren.

## DMARC-Postfach

Relais kann ein Postfach abrufen, in dem DMARC- und TLS-Berichte, Beschwerden und Fehlermails landen, und wertet sie unter **Berichte** aus. Du richtest es unter **Einstellungen › DMARC-Postfach** ein. Leg dafür am besten ein eigenes Postfach wie `dmarc@example.com` an.

Stalwart wertet Berichte schon selbst aus. Die übernimmt Relais ohne eigenes Postfach.

## Testnachrichten

In festen Abständen schickt Relais eine Nachricht an ein fremdes Postfach und misst, ob und wie schnell sie ankommt. Du richtest das unter **Einstellungen › Testnachrichten** ein. Du brauchst ein Postfach auf deinem Server zum Senden und eines bei einem anderen Anbieter zum Empfangen.

Du kannst beliebig viele anlegen, zum Beispiel eine je [Versandweg](dns-und-versand.md#versandwege). Jede hat ihren eigenen Absender, ihr Ziel, ihren Abstand, ihren Verlauf und ihren Alarm. **Duplizieren** übernimmt alle Angaben samt Passwörtern, du änderst dann nur den Absender.

- **Nach einem Fehlschlag** testet Relais alle 5 Minuten weiter, höchstens fünfmal, danach gilt wieder dein Abstand.
- **Im Spam-Ordner** sucht Relais auch. Landet die Nachricht dort, meldet es das als eigenen Alarm.
- **Kommt sie erst später an**, trägt Relais die Laufzeit nach und löscht die Nachricht.
- **Ist das Ziel nicht erreichbar**, etwa wegen eines geänderten Passworts, steht das so im Alarm. Als Ausfall deines Versands zählt es nicht.

Der Verlauf steht unter **Dienste**. Mit einer Testnachricht stellt Relais bei einem Ausfall auf Wunsch auch auf einen [Ausweichweg](dns-und-versand.md#ausweichweg) um.

## Alarme aufs Handy

Unter **Alarme** legst du fest, was Relais meldet und wohin: Discord, Telegram, ntfy, Slack, E-Mail oder dein eigener Webhook. Eine Testnachricht zeigt dir, ob der Kanal funktioniert.

Mit einer **Ruhezeit** unter **Einstellungen › Benachrichtigungen** kommen in der Nacht nur kritische Alarme durch. Den Rest schickt Relais danach in einer einzigen Nachricht. Es gilt die Uhrzeit des Servers.

Schick Alarme nicht nur per E-Mail über denselben Server. Steht der still, kommt auch der Alarm nicht an.
