export type RejectReason =
  | 'spam'
  | 'virus'
  | 'greylisted'
  | 'recipient_unknown'
  | 'relay_denied'
  | 'sender_unknown'
  | 'sender_domain'
  | 'sender_forbidden'
  | 'helo'
  | 'client_listed'
  | 'reverse_dns'
  | 'protocol'
  | 'rate_limited'
  | 'authentication'
  | 'too_large'
  | 'policy'
  | 'temporary'
  | 'other'

export const REJECTS: Record<RejectReason, { title: string; cause: string }> = {
  spam: { title: 'Von Rspamd als Spam abgewiesen', cause: 'Die Bewertung lag über der Grenze für Abweisung.' },
  virus: { title: 'Schadsoftware gefunden', cause: 'Der Virenscanner hat einen Anhang erkannt.' },
  greylisted: { title: 'Greylisting', cause: 'Der Absender ist noch unbekannt und soll es gleich noch einmal versuchen.' },
  recipient_unknown: { title: 'Postfach gibt es hier nicht', cause: 'Die Zieladresse existiert auf deinem Server nicht.' },
  relay_denied: { title: 'Fremde Domain', cause: 'Jemand wollte deinen Server als offenes Relay benutzen.' },
  sender_unknown: { title: 'Absender unbekannt', cause: 'Die Absenderadresse gehört zu deiner Domain, existiert dort aber nicht.' },
  sender_domain: { title: 'Absender-Domain nicht gefunden', cause: 'Für die Domain des Absenders gibt es keinen DNS-Eintrag.' },
  sender_forbidden: { title: 'Absender nicht erlaubt', cause: 'Das angemeldete Postfach darf diese Absenderadresse nicht benutzen.' },
  helo: { title: 'Ungültige Begrüßung', cause: 'Der fremde Server hat sich mit einem unbrauchbaren Namen gemeldet.' },
  client_listed: {
    title: 'Absender-IP auf Blockliste',
    cause: 'Postscreen hat die Verbindung wegen mehrerer Treffer auf Blocklisten beendet.',
  },
  reverse_dns: { title: 'Absender ohne Reverse DNS', cause: 'Die IP des fremden Servers hat keinen passenden PTR-Eintrag.' },
  protocol: { title: 'Protokollverstoß', cause: 'Der fremde Server hält sich nicht an SMTP, typisch für Spam-Programme.' },
  rate_limited: { title: 'Rate-Limit erreicht', cause: 'Es kamen zu viele Nachrichten in kurzer Zeit.' },
  authentication: {
    title: 'SPF, DKIM oder DMARC verletzt',
    cause: 'Die Absender-Domain verlangt, dass solche Nachrichten abgewiesen werden.',
  },
  too_large: { title: 'Nachricht zu groß', cause: 'Die Größengrenze deines Servers ist überschritten.' },
  policy: { title: 'Durch Regel abgewiesen', cause: 'Eine eigene Regel oder Sperrliste hat gegriffen.' },
  temporary: { title: 'Vorübergehend zurückgestellt', cause: 'Dein Server konnte die Nachricht gerade nicht prüfen oder annehmen.' },
  other: { title: 'Sonstiger Grund', cause: 'Die Meldung passt zu keinem bekannten Muster.' },
}
