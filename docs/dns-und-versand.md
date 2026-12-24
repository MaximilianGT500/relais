# DNS, Postfächer und Versandwege

- [DNS-Einträge prüfen](#dns-einträge-prüfen)
- [DNS-Einträge ändern](#dns-einträge-ändern)
- [Postfächer und Aliasse](#postfächer-und-aliasse)
- [Versandwege](#versandwege)
- [Empfänger nachschlagen](#empfänger-nachschlagen)
- [Unterschiede zwischen Mailcow und Stalwart](#unterschiede-zwischen-mailcow-und-stalwart)
- [Wer darf was](#wer-darf-was)

## DNS-Einträge prüfen

Relais fragt alle 30 Minuten die zuständigen Nameserver direkt und nicht den Zwischenspeicher eines Resolvers. Erreicht es sie nicht, nimmt es deinen Resolver. Dann vergleicht es die Antworten mit dem, was dein Server braucht. Kommt eine Domain, ein Schlüssel oder ein Versanddienst dazu, prüft es gleich.

| Geprüft wird                  | Womit Relais vergleicht                                                                                 |
| ----------------------------- | ------------------------------------------------------------------------------------------------------- |
| MX                            | Dem Hostnamen deines Mailservers                                                                        |
| SPF                           | Deinen Versand-IPs, den eingerichteten [Versandwegen](#versandwege) und den verbundenen Versanddiensten |
| DKIM                          | Den Schlüsseln aus Mailcow oder Stalwart und denen deiner [Versanddienste](verbinden.md#versanddienste) |
| DMARC                         | Ob eine wirksame Regel und eine Adresse für Berichte eingetragen sind                                   |
| MTA-STS und Autokonfiguration | Dem Hostnamen deines Mailservers                                                                        |
| DANE                          | Dem Zertifikat deines Mailservers                                                                       |
| TLS-Berichte und BIMI         | Ob ein Eintrag da ist                                                                                   |
| Rückweg                       | Den Vorgaben des Versanddienstes, bei Amazon SES heißt er MAIL FROM                                     |
| Adresse, CAA und Reverse DNS  | Deinen Versand-IPs und der Zertifizierungsstelle                                                        |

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

Stalwart tauscht seine Schlüssel selbst in festen Abständen. Relais zeigt dir, welche Einträge dazugehören und ob sie im DNS stehen.

## Postfächer und Aliasse

Darf Relais auf deinem [Mailserver schreiben](verbinden.md#mailserver), legst du Postfächer und Aliasse an, bearbeitest und löschst sie: Name, Speicher, Passwort und Versandweg, bei Mailcow auch erlaubte Protokolle und Limits.

## Versandwege

Ein Versandweg bestimmt, welcher Server die Nachrichten einer Domain oder eines Postfachs verschickt. In Mailcow heißt das „Senderabhängige Transport Maps“, in Stalwart „MTA Routes“.

- **Vorlagen** gibt es für Amazon SES, Mailgun, Mailjet, Brevo, SendGrid, Postmark, SMTP2GO, MailerSend, Resend, Scaleway TEM und SparkPost. Jeder andere Server mit STARTTLS geht auch.
- **Zuordnen** kannst du eine ganze Domain oder einzelne Postfächer. Das Postfach geht vor.
- **Ohne eigene SMTP-Daten** kommst du bei verbundenen Diensten aus, deren Schlüssel auch zum Senden taugt: Amazon SES, Mailjet, Postmark, Resend, Scaleway TEM, SendGrid und SparkPost. Relais bietet den gespeicherten Zugang dann selbst an.
- **Vor dem Umstellen** warnt Relais, wenn der Dienst die Domain noch nicht kennt oder bestätigt hat, und legt sie auf Wunsch dort an, soweit der Dienst das zulässt.
- **Testen** schickt eine Probe über den Weg und nennt dir den Grund, wenn der Server ablehnt. Das geht nur mit Mailcow.

Mailcow verbindet sich mit einem Versandweg immer über STARTTLS. Port 465 geht deshalb nicht, nimm 587.

## Empfänger nachschlagen

Auf der Seite **Empfänger** suchst du nach einer Adresse und siehst, was bei ihr ankam, was scheiterte und auf welcher Sperrliste sie steht. Ohne Suche zeigt die Liste alle Adressen mit Fehlern, auch als CSV zum Bereinigen deines Verteilers. Steht jemand zu Unrecht auf einer Sperrliste, nimmst du ihn dort mit einem Klick herunter.

## Unterschiede zwischen Mailcow und Stalwart

Zustellung, Bounces, Empfänger, Warteschlange, DNS, Postfächer, Versandwege, Sperren und Alarme gibt es bei beiden. Das hier ist anders:

| Bereich            | Mailcow                                                 | Stalwart                                                 |
| ------------------ | ------------------------------------------------------- | -------------------------------------------------------- |
| Neue Ereignisse    | Relais liest das Protokoll alle paar Sekunden           | Stalwart meldet jedes Ereignis sofort über einen Webhook |
| Betreff            | Kommt über Rspamd dazu                                  | Fehlt, Stalwart gibt ihn nicht weiter                    |
| Spamfilter         | Rspamd mit Regeln, Lernstand und Quarantäne             | Ergebnis des eigenen Filters, ohne Quarantäne            |
| Warteschlange      | Erneut zustellen, anhalten, löschen                     | Erneut zustellen und löschen                             |
| DKIM               | Schlüssel in Relais ersetzen                            | Stalwart tauscht die Schlüssel selbst                    |
| MTA-STS            | Richtet Relais in Mailcow ein                           | Richtest du in Stalwart ein, Relais prüft es             |
| Container und Last | Prozessor, Speicher und Zustand der Container           | Fehlt, Ports und Zertifikate prüft Relais trotzdem       |
| Berichte           | Aus einem [DMARC-Postfach](verbinden.md#dmarc-postfach) | Direkt aus Stalwart                                      |

## Wer darf was

Ändern können nur Zugänge mit der Rolle Admin. Wer was geändert hat, steht unter **Einstellungen › Änderungsverlauf**.
