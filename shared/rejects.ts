import { m, type Text } from './speech.ts'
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

export const REJECTS: Record<RejectReason, { title: Text; cause: Text }> = {
  spam: { title: m`Von Rspamd als Spam abgewiesen`, cause: m`Die Bewertung lag über der Grenze für Abweisung.` },
  virus: { title: m`Schadsoftware gefunden`, cause: m`Der Virenscanner hat einen Anhang erkannt.` },
  greylisted: { title: m`Greylisting`, cause: m`Der Absender ist noch unbekannt und soll es gleich noch einmal versuchen.` },
  recipient_unknown: { title: m`Postfach gibt es hier nicht`, cause: m`Die Zieladresse existiert auf deinem Server nicht.` },
  relay_denied: { title: m`Fremde Domain`, cause: m`Jemand wollte deinen Server als offenes Relay benutzen.` },
  sender_unknown: { title: m`Absender unbekannt`, cause: m`Die Absenderadresse gehört zu deiner Domain, existiert dort aber nicht.` },
  sender_domain: { title: m`Absender-Domain nicht gefunden`, cause: m`Für die Domain des Absenders gibt es keinen DNS-Eintrag.` },
  sender_forbidden: { title: m`Absender nicht erlaubt`, cause: m`Das angemeldete Postfach darf diese Absenderadresse nicht benutzen.` },
  helo: { title: m`Ungültige Begrüßung`, cause: m`Der fremde Server hat sich mit einem unbrauchbaren Namen gemeldet.` },
  client_listed: {
    title: m`Absender-IP auf Blockliste`,
    cause: m`Postscreen hat die Verbindung wegen mehrerer Treffer auf Blocklisten beendet.`,
  },
  reverse_dns: { title: m`Absender ohne Reverse DNS`, cause: m`Die IP des fremden Servers hat keinen passenden PTR-Eintrag.` },
  protocol: { title: m`Protokollverstoß`, cause: m`Der fremde Server hält sich nicht an SMTP, typisch für Spam-Programme.` },
  rate_limited: { title: m`Rate-Limit erreicht`, cause: m`Es kamen zu viele Nachrichten in kurzer Zeit.` },
  authentication: {
    title: m`SPF, DKIM oder DMARC verletzt`,
    cause: m`Die Absender-Domain verlangt, dass solche Nachrichten abgewiesen werden.`,
  },
  too_large: { title: m`Nachricht zu groß`, cause: m`Die Größengrenze deines Servers ist überschritten.` },
  policy: { title: m`Durch Regel abgewiesen`, cause: m`Eine eigene Regel oder Sperrliste hat gegriffen.` },
  temporary: { title: m`Vorübergehend zurückgestellt`, cause: m`Dein Server konnte die Nachricht gerade nicht prüfen oder annehmen.` },
  other: { title: m`Sonstiger Grund`, cause: m`Die Meldung passt zu keinem bekannten Muster.` },
}
