# Sicherheit

Relais liest mit, wer wem schreibt, und kann Zugangsdaten zu deinem Mailserver, deinen Versanddiensten und deinem DNS-Anbieter speichern. Findest du eine Lücke, hilft eine vertrauliche Meldung allen, die Relais betreiben.

## Eine Lücke melden

Melde Sicherheitslücken bitte nicht öffentlich als Issue, sondern vertraulich:

- über **Security › Report a vulnerability** in diesem Repository oder
- über das [Kontaktformular](https://m-s.gg).

Hilfreich sind:

- die Version von Relais, sie steht in `sudo relais status`
- welcher Zugang für den Angriff nötig ist: keiner, einer zum Lesen oder ein Admin
- die Schritte zum Nachstellen und was jemand damit erreicht

Schick keine echten Passwörter, Schlüssel oder E-Mails anderer Personen mit und teste nur auf deiner eigenen Installation.

## Unterstützte Versionen

Sicherheitsupdates gibt es für die neueste Version. Wie du aktualisierst, steht unter [Betrieb](docs/betrieb.md#aktualisieren).

## So ist Relais gesichert

- Gespeicherte Passwörter und Token sind mit AES-256-GCM verschlüsselt. Die Oberfläche zeigt sie nach dem Speichern nicht mehr an.
- Passwörter für die Anmeldung liegen als scrypt-Hash in der Datenbank. Nach fünf falschen Versuchen verlängert sich die Wartezeit mit jedem weiteren.
- Es gibt zwei Rollen. Zugänge zum Lesen und API-Token ändern nichts.
- Meldungen von Stalwart und den Versanddiensten nimmt Relais nur unter einer geheimen Adresse an. Signaturen prüft es überall, wo der Dienst welche mitschickt.
- Jede Änderung steht mit Name und Adresse im Änderungsverlauf.
- Der Container läuft ohne Root-Rechte, mit schreibgeschütztem Dateisystem und ohne zusätzliche Rechte.
- Mit Docker lauscht Relais ohne weitere Einstellung nur auf `127.0.0.1`.

## Sicher betreiben

- Mach Relais im Internet nur über [HTTPS](docs/https.md) erreichbar.
- Schalte unter **Einstellungen › Mein Konto** den Zwei-Faktor-Schutz ein.
- Gib dem API-Key, den Schlüsseln der Versanddienste und dem DNS-Token nur die [Rechte, die Relais braucht](docs/verbinden.md). Willst du bei Mailcow nur mitlesen, reicht ein schreibgeschützter API-Key.
- Nutzt du deinen eigenen PostgreSQL-Server, verbinde dich verschlüsselt, mit `sslmode=require` in der `DATABASE_URL`.
- Bewahr [Sicherungen](docs/betrieb.md#sichern-und-wiederherstellen) gut auf. Darin steckt der Schlüssel zu deinen Zugangsdaten.

## Bewusste Grenzen

- Der Schlüssel für die gespeicherten Zugangsdaten liegt auf demselben Server wie die Datenbank. Das schützt eine kopierte Datenbank, aber nicht vor jemandem, der den ganzen Server übernimmt.
- Wer einen Zugang zum Lesen hat, sieht Absender, Empfänger und Betreff aller Nachrichten. Betreffzeilen kannst du unter **Einstellungen › Daten und Speicher** abschalten.

## In English

Please report vulnerabilities privately through **Security › Report a vulnerability** in this repository, not as a public issue. Include the version, the kind of account the attack needs and the steps to reproduce it.
