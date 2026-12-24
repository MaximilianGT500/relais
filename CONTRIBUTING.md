# Mitwirken an Relais

Danke, dass du Relais besser machen willst. Fehler, Ideen und Pull Requests sind willkommen. Für alle, die mitmachen, gilt der [Verhaltenskodex](CODE_OF_CONDUCT.md).

## Fehler melden

Schau zuerst in die [Issues](https://github.com/MaximilianGT500/relais/issues), ob es den Fehler schon gibt. Wenn nicht, eröffne ein neues mit der Vorlage „Fehler melden“. Am meisten helfen die Version, die Art der Installation und die passenden Zeilen aus dem Protokoll. Nimm vorher Passwörter, Schlüssel und fremde E-Mail-Adressen heraus.

Sicherheitslücken meldest du bitte nicht öffentlich, sondern vertraulich wie in der [SECURITY.md](SECURITY.md) beschrieben.

## Ideen vorschlagen

Für neue Funktionen gibt es die Vorlage „Idee vorschlagen“. Beschreib dort vor allem, was du erreichen möchtest.

### Einen Bounce-Grund ergänzen

Zeigt Relais bei einer Ablehnung „Nicht eindeutig“, fehlt das Muster. Schick die Antwort des Servers als Issue oder ergänze sie selbst in `server/parsers/failure.ts` mit einem Test in `test/failure.test.ts`.

### Einen DNS-Anbieter ergänzen

Jeder Anbieter ist eine Datei in `server/dns/providers`. Titel, Felder und Schritte stehen in `shared/dns.ts`, eine nachgebaute Schnittstelle für die Tests in `test/fakes/dns.ts`.

### Einen Versanddienst ergänzen

Jeder Dienst ist eine Datei in `server/services`, die Schnittstelle dafür steht in `server/services/driver.ts`. Titel, Felder und Schritte gehören nach `shared/services.ts`, die Vorlage für den Versandweg nach `shared/routes.ts` und eine nachgebaute Schnittstelle für die Tests nach `test/fakes/sending.ts`.

### Eine Übersetzung verbessern

Alle Texte liegen in `shared/languages`, eine Datei je Sprache. Links steht der deutsche Text, rechts die Übersetzung. Platzhalter wie `{0}` müssen erhalten bleiben. Wie eine neue Sprache dazukommt, steht unter [Entwicklung](docs/entwicklung.md#texte-und-sprachen).

## Code beitragen

Wie du startest, steht unter [Entwicklung](docs/entwicklung.md). Vor einem Pull Request sollten diese Befehle ohne Fehler durchlaufen:

```sh
npm run format
npm run check
npm test
npm run build
```

## Regeln für den Code

- Keine Kommentare im Code. Namen von Funktionen und Variablen erklären, was passiert.
- Formatiert wird mit Prettier, die Einstellungen stehen in `.prettierrc`.
- Abhängigkeiten immer in der neuesten stabilen Version.
- Beispielnamen in Code, Tests und Beispieldaten sind Emi, Emily, Mia und Lea, Beispieladressen nutzen `example.com` oder `.example`.
- Texte sprechen mit „du“, ohne Ausrufezeichen und ohne Übertreibungen. Jeder neue Text braucht seine Übersetzungen, `npm run texts` zeigt, welche fehlen.
- SQL muss SQLite und PostgreSQL verstehen.
- Kommt eine Umgebungsvariable dazu, gehört sie in beide Vorlagen, `.env.example` und `.env.en.example`, und in beide Anleitungen, [`docs/env.md`](docs/env.md) und [`docs/en/env.md`](docs/en/env.md).

## Lizenz

Mit deinem Beitrag bestätigst du, dass du ihn selbst erstellt hast und er unter der [MIT-Lizenz](LICENSE) des Projekts stehen darf.
