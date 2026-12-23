# DNS, Postfächer und Versandwege

## DNS-Einträge prüfen

Relais fragt alle 30 Minuten die zuständigen Nameserver direkt und nicht den Zwischenspeicher eines Resolvers. Erreicht es sie nicht, nimmt es deinen Resolver. Dann vergleicht es die Antworten mit dem, was dein Server braucht.

| Geprüft wird                  | Womit Relais vergleicht                                                |
| ----------------------------- | ---------------------------------------------------------------------- |
| MX                            | Dem Hostnamen deines Mailservers                                       |
| SPF                           | Deinen Versand-IPs und den eingerichteten [Versandwegen](#versandwege) |
| DKIM                          | Dem Schlüssel aus Mailcow und den Schlüsseln von Amazon SES            |
| DMARC                         | Ob eine wirksame Regel und eine Adresse für Berichte eingetragen sind  |
| MTA-STS und Autokonfiguration | Dem Hostnamen deines Mailservers                                       |
| DANE                          | Dem Zertifikat deines Mailservers                                      |
| TLS-Berichte und BIMI         | Ob ein Eintrag da ist                                                  |
| MAIL FROM                     | Den Vorgaben von Amazon SES                                            |
| Adresse, CAA und Reverse DNS  | Deinen Versand-IPs und der Zertifizierungsstelle                       |

Fehlt etwas oder ändert jemand einen Eintrag, bekommst du einen Alarm.

## DNS-Einträge ändern

Ist dein [Anbieter verbunden](verbinden.md#dns-anbieter), korrigierst du falsche Einträge direkt in Relais. Unter **Zone** bearbeitest du auch jeden anderen Eintrag.

- Vor jeder Änderung siehst du den alten und den neuen Stand.
- Hat sich die Zone in der Zwischenzeit geändert, schreibt Relais nichts und zeigt dir den neuen Vergleich.
- Bricht der Anbieter mittendrin ab, stellt Relais den alten Stand wieder her.
- Jede Änderung steht unter **Verlauf** und lässt sich dort zurücknehmen.

Bei Cloudflare muss der Proxy für den Namen des Mailservers und für Autoconfig aus sein. Relais legt solche Einträge von selbst ohne Proxy an und warnt dich, wenn er eingeschaltet ist.

### Einen DKIM-Schlüssel ersetzen

Mailcow signiert nach dem Ersetzen sofort mit dem neuen Schlüssel. Trag den DNS-Eintrag deshalb gleich im Anschluss ein, Relais führt dich dorthin. Der neue Schlüssel bekommt einen eigenen Selektor. Den alten Eintrag löschst du nach ein paar Tagen, damit Nachrichten prüfbar bleiben, die noch unterwegs sind.

## Postfächer und Aliasse

Mit einem API-Key mit [Lese-Schreib-Zugriff](verbinden.md#mailcow) legst du Postfächer und Aliasse an, bearbeitest und löschst sie: Name, Speicher, Passwort, erlaubte Protokolle, Versandweg.

## Versandwege

Ein Versandweg bestimmt, welcher Server die Nachrichten einer Domain oder eines Postfachs verschickt. In Mailcow heißt das „Senderabhängige Transport Maps“.

- **Vorlagen** gibt es für Amazon SES, Mailgun, Mailjet, Brevo, SendGrid, Postmark, SMTP2GO, MailerSend und Resend. Jeder andere Server mit STARTTLS geht auch.
- **Zuordnen** kannst du eine ganze Domain oder einzelne Postfächer. Das Postfach geht vor.
- **Amazon SES** braucht keine eigenen SMTP-Daten. Relais leitet sie aus dem gespeicherten AWS-Schlüssel ab. Kennt SES die Domain noch nicht, warnt Relais vor dem Umstellen und legt sie auf Wunsch an.
- **Testen** schickt eine Probe über den Weg und nennt dir den Grund, wenn der Server ablehnt.

Mailcow verbindet sich mit einem Versandweg immer über STARTTLS. Port 465 geht deshalb nicht, nimm 587.

## Wer darf was

Ändern können nur Zugänge mit der Rolle Admin. Wer was geändert hat, steht unter **Einstellungen › Änderungsverlauf**.
