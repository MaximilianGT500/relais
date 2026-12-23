export type FailureKind = 'hard' | 'soft' | 'block'

export type FailureCategory =
  | 'mailbox_unknown'
  | 'mailbox_disabled'
  | 'mailbox_full'
  | 'domain_unknown'
  | 'domain_no_mail'
  | 'blocklisted'
  | 'reputation'
  | 'authentication'
  | 'reverse_dns'
  | 'spam_content'
  | 'policy'
  | 'rate_limited'
  | 'greylisted'
  | 'too_large'
  | 'too_many_recipients'
  | 'tls'
  | 'relay_denied'
  | 'login_failed'
  | 'connection'
  | 'dns'
  | 'server_busy'
  | 'protocol'
  | 'loop'
  | 'suppressed'
  | 'unknown'

export interface FailureInfo {
  title: string
  cause: string
  advice: string[]
  side: 'recipient' | 'sender' | 'transit'
}

export const FAILURES: Record<FailureCategory, FailureInfo> = {
  mailbox_unknown: {
    title: 'Postfach existiert nicht',
    cause: 'Der Zielserver kennt die Adresse nicht. Meist ein Tippfehler oder ein gelöschtes Postfach.',
    advice: [
      'Adresse prüfen und korrigieren',
      'Adresse aus Verteilern entfernen',
      'Nicht erneut senden, wiederholte Versuche schaden dem Ruf',
    ],
    side: 'recipient',
  },
  mailbox_disabled: {
    title: 'Postfach deaktiviert',
    cause: 'Das Postfach gibt es, es nimmt aber keine Nachrichten mehr an.',
    advice: ['Empfänger auf anderem Weg nach einer neuen Adresse fragen', 'Adresse aus Verteilern entfernen'],
    side: 'recipient',
  },
  mailbox_full: {
    title: 'Postfach voll',
    cause: 'Der Empfänger hat keinen Speicherplatz mehr.',
    advice: ['Später erneut versuchen', 'Empfänger informieren', 'Bei mehreren Fehlschlägen über Wochen die Adresse entfernen'],
    side: 'recipient',
  },
  domain_unknown: {
    title: 'Domain nicht gefunden',
    cause: 'Für die Empfänger-Domain gibt es keinen gültigen DNS-Eintrag.',
    advice: ['Schreibweise der Domain prüfen', 'MX-Eintrag der Domain abfragen'],
    side: 'recipient',
  },
  domain_no_mail: {
    title: 'Domain nimmt keine E-Mails an',
    cause: 'Die Domain ist erreichbar, hat aber keinen Mailserver oder lehnt E-Mails ausdrücklich ab.',
    advice: ['Schreibweise der Domain prüfen', 'Adresse aus Verteilern entfernen'],
    side: 'recipient',
  },
  blocklisted: {
    title: 'IP oder Domain auf Blockliste',
    cause: 'Der Zielserver lehnt ab, weil deine Server-IP oder Domain auf einer Blockliste steht.',
    advice: [
      'Betroffene Liste unter „Blocklisten“ prüfen',
      'Ursache beheben, erst danach Austragung beantragen',
      'Wichtige Nachrichten bis dahin über Amazon SES senden',
    ],
    side: 'sender',
  },
  reputation: {
    title: 'Schlechter Ruf der Server-IP',
    cause: 'Der Anbieter stuft deine Server-IP als unzuverlässig ein und blockt sie auf einer eigenen Liste.',
    advice: ['Absender mit ungewöhnlich hohem Volumen suchen', 'Entsperrformular des Anbieters nutzen', 'Volumen langsam wieder steigern'],
    side: 'sender',
  },
  authentication: {
    title: 'SPF, DKIM oder DMARC nicht erfüllt',
    cause: 'Der Anbieter verlangt eine gültige Absender-Authentifizierung und hat sie nicht gefunden.',
    advice: ['Domain unter „Domains“ prüfen', 'DKIM-Schlüssel im DNS mit Mailcow vergleichen', 'Bei Weiterleitungen SRS aktivieren'],
    side: 'sender',
  },
  reverse_dns: {
    title: 'Reverse DNS fehlt oder passt nicht',
    cause: 'Der PTR-Eintrag deiner Server-IP fehlt oder zeigt nicht auf den Hostnamen des Mailservers.',
    advice: ['PTR-Eintrag beim Hoster setzen', 'Hostname muss vorwärts und rückwärts übereinstimmen'],
    side: 'sender',
  },
  spam_content: {
    title: 'Inhalt als Spam eingestuft',
    cause: 'Der Spamfilter des Empfängers hat den Inhalt abgelehnt.',
    advice: ['Links und Anhänge prüfen', 'Rspamd-Bewertung der Nachricht ansehen', 'Klartext-Teil und Abmeldelink ergänzen'],
    side: 'sender',
  },
  policy: {
    title: 'Durch Richtlinie abgelehnt',
    cause: 'Eine Regel des Zielservers verbietet diese Nachricht.',
    advice: ['Antwort des Servers lesen, sie nennt oft die Regel', 'Postmaster des Empfängers kontaktieren'],
    side: 'sender',
  },
  rate_limited: {
    title: 'Zu viele Nachrichten in kurzer Zeit',
    cause: 'Der Anbieter bremst dich, weil zu schnell zu viel ankommt.',
    advice: [
      'Versand über einen längeren Zeitraum strecken',
      'Rate-Limit pro Postfach in Mailcow setzen',
      'Newsletter über Amazon SES senden',
    ],
    side: 'sender',
  },
  greylisted: {
    title: 'Greylisting',
    cause: 'Der Zielserver nimmt unbekannte Absender erst beim zweiten Versuch an.',
    advice: ['Nichts tun, der nächste Versuch kommt automatisch'],
    side: 'recipient',
  },
  too_large: {
    title: 'Nachricht zu groß',
    cause: 'Die Nachricht überschreitet die Größengrenze des Zielservers.',
    advice: ['Anhänge verkleinern oder als Link senden'],
    side: 'sender',
  },
  too_many_recipients: {
    title: 'Zu viele Empfänger',
    cause: 'Der Zielserver erlaubt nicht so viele Empfänger in einer Nachricht.',
    advice: ['Empfänger auf mehrere Nachrichten verteilen'],
    side: 'sender',
  },
  tls: {
    title: 'Verschlüsselung fehlgeschlagen',
    cause: 'Es kam keine sichere Verbindung zustande, die von einer der beiden Seiten verlangt wird.',
    advice: [
      'Zertifikat unter „Dienste“ prüfen',
      'TLS-Richtlinie für die Domain in Mailcow prüfen',
      'DANE- und MTA-STS-Einträge vergleichen',
    ],
    side: 'transit',
  },
  relay_denied: {
    title: 'Weiterleitung verweigert',
    cause: 'Der angesprochene Server ist für diese Domain nicht zuständig.',
    advice: ['MX-Einträge der Empfänger-Domain prüfen', 'Transportregeln in Mailcow prüfen'],
    side: 'transit',
  },
  login_failed: {
    title: 'Anmeldung am Relay fehlgeschlagen',
    cause: 'Der vorgeschaltete Versandserver hat die Zugangsdaten abgelehnt.',
    advice: ['Zugangsdaten des Relays in Mailcow prüfen', 'Bei Amazon SES neue SMTP-Zugangsdaten erzeugen'],
    side: 'sender',
  },
  connection: {
    title: 'Zielserver nicht erreichbar',
    cause: 'Die Verbindung wurde abgelehnt, brach ab oder lief in eine Zeitüberschreitung.',
    advice: ['Prüfen, ob Port 25 ausgehend offen ist', 'Bei nur einer Domain: abwarten, das Problem liegt dort'],
    side: 'transit',
  },
  dns: {
    title: 'DNS-Abfrage fehlgeschlagen',
    cause: 'Der Name des Zielservers ließ sich gerade nicht auflösen.',
    advice: ['Unbound-Container in Mailcow prüfen', 'Bei nur einer Domain: abwarten'],
    side: 'transit',
  },
  server_busy: {
    title: 'Zielserver überlastet',
    cause: 'Der Zielserver nimmt vorübergehend keine Nachrichten an.',
    advice: ['Nichts tun, der nächste Versuch kommt automatisch'],
    side: 'recipient',
  },
  protocol: {
    title: 'Protokollfehler',
    cause: 'Der Zielserver hat einen Befehl oder das Format der Nachricht nicht akzeptiert.',
    advice: ['Antwort des Servers lesen', 'Kopfzeilen der Nachricht auf Fehler prüfen'],
    side: 'transit',
  },
  loop: {
    title: 'Mail-Schleife',
    cause: 'Die Nachricht läuft zwischen Servern im Kreis.',
    advice: ['Weiterleitungen und Aliasse prüfen', 'MX-Einträge und Transportregeln vergleichen'],
    side: 'transit',
  },
  suppressed: {
    title: 'Auf der Sperrliste von Amazon SES',
    cause: 'SES hat gar nicht erst gesendet, weil die Adresse früher einen Bounce oder eine Beschwerde ausgelöst hat.',
    advice: ['Unter „Amazon SES“ in der Sperrliste nachsehen', 'Nur entfernen, wenn die Adresse sicher wieder funktioniert'],
    side: 'sender',
  },
  unknown: {
    title: 'Nicht eindeutig',
    cause: 'Die Antwort des Servers passt zu keinem bekannten Muster.',
    advice: ['Antwort des Servers lesen'],
    side: 'transit',
  },
}

export const FAILURE_KINDS: Record<FailureKind, { title: string; hint: string }> = {
  hard: { title: 'Dauerhaft', hint: 'Die Adresse ist nicht erreichbar, weitere Versuche bringen nichts.' },
  soft: { title: 'Vorübergehend', hint: 'Das Problem kann sich von selbst lösen.' },
  block: { title: 'Geblockt', hint: 'Der Zielserver lehnt dich als Absender ab. Hier musst du handeln.' },
}
