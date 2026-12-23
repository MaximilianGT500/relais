# Verbinden

Alle Verbindungen richtest du im Browser unter **Einstellungen** ein. Bei jeder gibt es **Verbindung testen**, und der Test nennt dir den Grund, wenn etwas fehlt.

- [Mailcow](#mailcow)
- [Rspamd](#rspamd)
- [Amazon SES](#amazon-ses)
- [DNS-Anbieter](#dns-anbieter)
- [DMARC-Postfach](#dmarc-postfach)
- [Testnachricht](#testnachricht)
- [Alarme aufs Handy](#alarme-aufs-handy)

Nötig ist nur Mailcow. Alles andere nimmst du dazu, wann du willst.

## Mailcow

1. Öffne in Mailcow **System › Konfiguration › Zugang › Administratoren** und klapp den Bereich zur API auf.
2. Leg einen API-Key an:

   | Art des Keys         | Was Relais damit kann                                                                                                                                                                 |
   | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | Schreibgeschützt     | Alles anzeigen: Nachrichten, Bounces, Warteschlange, Quarantäne, Postfächer, Dienste                                                                                                  |
   | Lese-Schreib-Zugriff | Dazu Postfächer, Aliasse und [Versandwege](dns-und-versand.md#versandwege) bearbeiten, DKIM und MTA-STS einrichten, die Warteschlange steuern, Quarantäne freigeben, Sperren aufheben |

3. Trag bei den erlaubten IP-Adressen den Server ein, auf dem Relais läuft. Stimmt die Adresse nicht, nennt dir der Verbindungstest die richtige.
4. Trag in Relais unter **Einstellungen › Mailcow** die Adresse deiner Oberfläche und den Key ein.

Beim ersten Abruf liest Relais das Protokoll ein, das Mailcow noch vorhält. Standard sind 9.999 Zeilen je Dienst, einstellbar mit `LOG_LINES` in der `mailcow.conf`.

Lehnt Mailcow den Key ab, wartet Relais 15 Minuten bis zum nächsten Versuch. So sperrt dich Fail2ban nicht aus. **Verbindung testen** versucht es sofort.

## Rspamd

Der Prüfverlauf kommt schon über die Mailcow-API. Mit dem Passwort der Rspamd-Oberfläche kommen Regeln mit Beschreibung, Lernstand und Fehlermeldungen dazu. Du setzt es in Mailcow unter **System › Konfiguration › Zugang › Rspamd UI**.

## Amazon SES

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

### Was nach der Übergabe an SES passiert

Ob eine Nachricht nach der Übergabe an SES wirklich ankam, erfährt Relais nur über Rückmeldungen. Dafür gibt es zwei Wege:

- **SNS direkt an Relais**, wenn Relais aus dem Internet über HTTPS erreichbar ist. Die Adresse steht in den Einstellungen, das Abo bestätigt Relais selbst. Jede Nachricht prüft es anhand der Signatur von Amazon.
- **SQS-Warteschlange**, wenn Relais hinter einer Firewall steht.

Verschickt Mailcow über SES, führt Relais beide Seiten zu einer Nachricht zusammen.

## DNS-Anbieter

Verbinde den Anbieter, bei dem deine Zonen liegen, unter **Einstellungen › DNS-Anbieter** oder direkt auf der Seite **Domains**. Welche Rechte der Token braucht, steht dort Schritt für Schritt.

| Anbieter        | Was du eingibst                                      | Hinweis                                                            |
| --------------- | ---------------------------------------------------- | ------------------------------------------------------------------ |
| Amazon Route 53 | Zugangsschlüssel und geheimer Schlüssel              | Kann derselbe Benutzer wie für SES sein                            |
| Cloudflare      | API-Token                                            | Nicht der globale Schlüssel                                        |
| deSEC           | Token                                                |                                                                    |
| DigitalOcean    | API-Token                                            |                                                                    |
| Gandi           | Persönlicher Zugangstoken                            |                                                                    |
| Hetzner         | API-Token                                            | DNS in der Hetzner Console, nicht die alte DNS Console             |
| INWX            | Benutzer und Passwort                                | Am besten ein Unterbenutzer nur für Nameserver                     |
| IONOS           | API-Schlüssel                                        | Domains und Webhosting, nicht IONOS Cloud                          |
| netcup          | API-Schlüssel                                        | CloudDNS. Für andere Domains gibt es die ältere CCP-Schnittstelle. |
| OVHcloud        | Anwendungsschlüssel, Geheimnis, Verbraucherschlüssel |                                                                    |
| Porkbun         | API-Schlüssel und geheimer Schlüssel                 | „API Access“ muss bei jeder Domain an sein                         |
| PowerDNS        | Adresse und Schlüssel der API                        | Dein eigener Nameserver                                            |
| United Domains  | API-Schlüssel                                        |                                                                    |

Liegt eine Domain woanders, prüft Relais sie trotzdem und zeigt dir die Einträge zum Kopieren.

## DMARC-Postfach

Relais kann ein Postfach abrufen, in dem DMARC- und TLS-Berichte, Beschwerden und Fehlermails landen, und wertet sie unter **Berichte** aus. Du richtest es unter **Einstellungen › DMARC-Postfach** ein. Leg dafür am besten ein eigenes Postfach wie `dmarc@example.com` an.

## Testnachricht

In festen Abständen schickt Relais eine Nachricht an ein fremdes Postfach und misst, ob und wie schnell sie ankommt. Du richtest das unter **Einstellungen › Testnachricht** ein. Du brauchst ein Postfach auf deinem Server zum Senden und eines bei einem anderen Anbieter zum Empfangen.

## Alarme aufs Handy

Unter **Alarme** legst du fest, was Relais meldet und wohin: Discord, Telegram, ntfy, Slack, E-Mail oder dein eigener Webhook. Eine Testnachricht zeigt dir, ob der Kanal funktioniert.

Schick Alarme nicht nur per E-Mail über denselben Server. Steht der still, kommt auch der Alarm nicht an.
