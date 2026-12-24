import { m, type Text } from './speech.ts'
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
  title: Text
  cause: Text
  advice: Text[]
  side: 'recipient' | 'sender' | 'transit'
}

export const FAILURES: Record<FailureCategory, FailureInfo> = {
  mailbox_unknown: {
    title: m`Postfach existiert nicht`,
    cause: m`Der Zielserver kennt die Adresse nicht. Meist ein Tippfehler oder ein gelöschtes Postfach.`,
    advice: [
      m`Adresse prüfen und korrigieren`,
      m`Adresse aus Verteilern entfernen`,
      m`Nicht erneut senden, wiederholte Versuche schaden dem Ruf`,
    ],
    side: 'recipient',
  },
  mailbox_disabled: {
    title: m`Postfach deaktiviert`,
    cause: m`Das Postfach gibt es, es nimmt aber keine Nachrichten mehr an.`,
    advice: [m`Empfänger auf anderem Weg nach einer neuen Adresse fragen`, m`Adresse aus Verteilern entfernen`],
    side: 'recipient',
  },
  mailbox_full: {
    title: m`Postfach voll`,
    cause: m`Der Empfänger hat keinen Speicherplatz mehr.`,
    advice: [m`Später erneut versuchen`, m`Empfänger informieren`, m`Bei mehreren Fehlschlägen über Wochen die Adresse entfernen`],
    side: 'recipient',
  },
  domain_unknown: {
    title: m`Domain nicht gefunden`,
    cause: m`Für die Empfänger-Domain gibt es keinen gültigen DNS-Eintrag.`,
    advice: [m`Schreibweise der Domain prüfen`, m`MX-Eintrag der Domain abfragen`],
    side: 'recipient',
  },
  domain_no_mail: {
    title: m`Domain nimmt keine E-Mails an`,
    cause: m`Die Domain ist erreichbar, hat aber keinen Mailserver oder lehnt E-Mails ausdrücklich ab.`,
    advice: [m`Schreibweise der Domain prüfen`, m`Adresse aus Verteilern entfernen`],
    side: 'recipient',
  },
  blocklisted: {
    title: m`IP oder Domain auf Blockliste`,
    cause: m`Der Zielserver lehnt ab, weil deine Server-IP oder Domain auf einer Blockliste steht.`,
    advice: [
      m`Betroffene Liste unter „Blocklisten“ prüfen`,
      m`Ursache beheben, erst danach Austragung beantragen`,
      m`Wichtige Nachrichten bis dahin über einen Versanddienst senden`,
    ],
    side: 'sender',
  },
  reputation: {
    title: m`Schlechter Ruf der Server-IP`,
    cause: m`Der Anbieter stuft deine Server-IP als unzuverlässig ein und blockt sie auf einer eigenen Liste.`,
    advice: [
      m`Absender mit ungewöhnlich hohem Volumen suchen`,
      m`Entsperrformular des Anbieters nutzen`,
      m`Volumen langsam wieder steigern`,
    ],
    side: 'sender',
  },
  authentication: {
    title: m`SPF, DKIM oder DMARC nicht erfüllt`,
    cause: m`Der Anbieter verlangt eine gültige Absender-Authentifizierung und hat sie nicht gefunden.`,
    advice: [
      m`Domain unter „Domains“ prüfen`,
      m`DKIM-Schlüssel im DNS mit dem des Mailservers vergleichen`,
      m`Bei Weiterleitungen SRS aktivieren`,
    ],
    side: 'sender',
  },
  reverse_dns: {
    title: m`Reverse DNS fehlt oder passt nicht`,
    cause: m`Der PTR-Eintrag deiner Server-IP fehlt oder zeigt nicht auf den Hostnamen des Mailservers.`,
    advice: [m`PTR-Eintrag beim Hoster setzen`, m`Hostname muss vorwärts und rückwärts übereinstimmen`],
    side: 'sender',
  },
  spam_content: {
    title: m`Inhalt als Spam eingestuft`,
    cause: m`Der Spamfilter des Empfängers hat den Inhalt abgelehnt.`,
    advice: [m`Links und Anhänge prüfen`, m`Rspamd-Bewertung der Nachricht ansehen`, m`Klartext-Teil und Abmeldelink ergänzen`],
    side: 'sender',
  },
  policy: {
    title: m`Durch Richtlinie abgelehnt`,
    cause: m`Eine Regel des Zielservers verbietet diese Nachricht.`,
    advice: [m`Antwort des Servers lesen, sie nennt oft die Regel`, m`Postmaster des Empfängers kontaktieren`],
    side: 'sender',
  },
  rate_limited: {
    title: m`Zu viele Nachrichten in kurzer Zeit`,
    cause: m`Der Anbieter bremst dich, weil zu schnell zu viel ankommt.`,
    advice: [
      m`Versand über einen längeren Zeitraum strecken`,
      m`Sendelimit pro Postfach setzen`,
      m`Newsletter über einen Versanddienst senden`,
    ],
    side: 'sender',
  },
  greylisted: {
    title: m`Greylisting`,
    cause: m`Der Zielserver nimmt unbekannte Absender erst beim zweiten Versuch an.`,
    advice: [m`Nichts tun, der nächste Versuch kommt automatisch`],
    side: 'recipient',
  },
  too_large: {
    title: m`Nachricht zu groß`,
    cause: m`Die Nachricht überschreitet die Größengrenze des Zielservers.`,
    advice: [m`Anhänge verkleinern oder als Link senden`],
    side: 'sender',
  },
  too_many_recipients: {
    title: m`Zu viele Empfänger`,
    cause: m`Der Zielserver erlaubt nicht so viele Empfänger in einer Nachricht.`,
    advice: [m`Empfänger auf mehrere Nachrichten verteilen`],
    side: 'sender',
  },
  tls: {
    title: m`Verschlüsselung fehlgeschlagen`,
    cause: m`Es kam keine sichere Verbindung zustande, die von einer der beiden Seiten verlangt wird.`,
    advice: [
      m`Zertifikat unter „Dienste“ prüfen`,
      m`TLS-Richtlinie für die Domain im Mailserver prüfen`,
      m`DANE- und MTA-STS-Einträge vergleichen`,
    ],
    side: 'transit',
  },
  relay_denied: {
    title: m`Weiterleitung verweigert`,
    cause: m`Der angesprochene Server ist für diese Domain nicht zuständig.`,
    advice: [m`MX-Einträge der Empfänger-Domain prüfen`, m`Transportregeln im Mailserver prüfen`],
    side: 'transit',
  },
  login_failed: {
    title: m`Anmeldung am Relay fehlgeschlagen`,
    cause: m`Der vorgeschaltete Versandserver hat die Zugangsdaten abgelehnt.`,
    advice: [m`Zugangsdaten unter „Versandwege“ prüfen`, m`Beim Versanddienst neue SMTP-Zugangsdaten erzeugen`],
    side: 'sender',
  },
  connection: {
    title: m`Zielserver nicht erreichbar`,
    cause: m`Die Verbindung wurde abgelehnt, brach ab oder lief in eine Zeitüberschreitung.`,
    advice: [m`Prüfen, ob Port 25 ausgehend offen ist`, m`Bei nur einer Domain: abwarten, das Problem liegt dort`],
    side: 'transit',
  },
  dns: {
    title: m`DNS-Abfrage fehlgeschlagen`,
    cause: m`Der Name des Zielservers ließ sich gerade nicht auflösen.`,
    advice: [m`DNS-Server des Mailservers prüfen`, m`Bei nur einer Domain: abwarten`],
    side: 'transit',
  },
  server_busy: {
    title: m`Zielserver überlastet`,
    cause: m`Der Zielserver nimmt vorübergehend keine Nachrichten an.`,
    advice: [m`Nichts tun, der nächste Versuch kommt automatisch`],
    side: 'recipient',
  },
  protocol: {
    title: m`Protokollfehler`,
    cause: m`Der Zielserver hat einen Befehl oder das Format der Nachricht nicht akzeptiert.`,
    advice: [m`Antwort des Servers lesen`, m`Kopfzeilen der Nachricht auf Fehler prüfen`],
    side: 'transit',
  },
  loop: {
    title: m`Mail-Schleife`,
    cause: m`Die Nachricht läuft zwischen Servern im Kreis.`,
    advice: [m`Weiterleitungen und Aliasse prüfen`, m`MX-Einträge und Transportregeln vergleichen`],
    side: 'transit',
  },
  suppressed: {
    title: m`Auf der Sperrliste des Versanddienstes`,
    cause: m`Der Dienst hat gar nicht erst gesendet, weil die Adresse früher einen Bounce oder eine Beschwerde ausgelöst hat.`,
    advice: [m`Unter „Versanddienste“ in der Sperrliste nachsehen`, m`Nur entfernen, wenn die Adresse sicher wieder funktioniert`],
    side: 'sender',
  },
  unknown: {
    title: m`Nicht eindeutig`,
    cause: m`Die Antwort des Servers passt zu keinem bekannten Muster.`,
    advice: [m`Antwort des Servers lesen`],
    side: 'transit',
  },
}

export const FAILURE_KINDS: Record<FailureKind, { title: Text; hint: Text }> = {
  hard: { title: m`Dauerhaft`, hint: m`Die Adresse ist nicht erreichbar, weitere Versuche bringen nichts.` },
  soft: { title: m`Vorübergehend`, hint: m`Das Problem kann sich von selbst lösen.` },
  block: { title: m`Geblockt`, hint: m`Der Zielserver lehnt dich als Absender ab. Hier musst du handeln.` },
}
