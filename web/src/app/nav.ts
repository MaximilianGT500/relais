import type { Badges } from '@shared/views.ts'

export interface NavItem {
  to: string
  title: string
  words?: string
  badge?: (badges: Badges) => number
  urgent?: boolean
}

export const NAV: NavItem[][] = [
  [
    { to: '/', title: 'Übersicht', words: 'start dashboard' },
    { to: '/nachrichten', title: 'Nachrichten', words: 'zustellungen mails suche' },
    { to: '/bounces', title: 'Bounces', words: 'rückläufer fehler', badge: (badges) => badges.bounces, urgent: true },
    { to: '/warteschlange', title: 'Warteschlange', words: 'queue postfix', badge: (badges) => badges.queue },
    { to: '/anbieter', title: 'Anbieter', words: 'google microsoft gmx zustellrate' },
  ],
  [
    { to: '/rspamd', title: 'Rspamd', words: 'spam filter symbole' },
    { to: '/quarantaene', title: 'Quarantäne', words: 'spam freigeben', badge: (badges) => badges.quarantine },
    { to: '/ses', title: 'Amazon SES', words: 'aws versand ruf sperrliste' },
  ],
  [
    { to: '/domains', title: 'Domains', words: 'dns spf dkim dmarc zone einträge nameserver cloudflare' },
    { to: '/blocklisten', title: 'Blocklisten', words: 'blacklist spamhaus' },
    { to: '/berichte', title: 'Berichte', words: 'dmarc tls report' },
  ],
  [
    { to: '/postfaecher', title: 'Postfächer', words: 'speicher quota alias aliasse passwort' },
    { to: '/versandwege', title: 'Versandwege', words: 'relay relayhost transport senderabhängig smarthost ses mailgun' },
    { to: '/dienste', title: 'Dienste', words: 'server ports zertifikate container fail2ban' },
    { to: '/protokolle', title: 'Protokolle', words: 'logs' },
  ],
  [
    { to: '/alarme', title: 'Alarme', words: 'regeln kanäle discord telegram', badge: (badges) => badges.incidents, urgent: true },
    { to: '/einstellungen', title: 'Einstellungen', words: 'verbindungen konto zugänge' },
  ],
]

export const PAGES = NAV.flat()

export const SECTIONS: { id: string; title: string; words?: string }[] = [
  { id: 'mailcow', title: 'Mailcow', words: 'api schlüssel' },
  { id: 'rspamd', title: 'Rspamd', words: 'passwort controller' },
  { id: 'ses', title: 'Amazon SES', words: 'aws iam sns sqs' },
  { id: 'dns', title: 'DNS-Anbieter', words: 'cloudflare hetzner ionos netcup inwx token zone' },
  { id: 'checks', title: 'DNS und Blocklisten', words: 'hostname selektor' },
  { id: 'reports', title: 'DMARC-Postfach', words: 'imap' },
  { id: 'roundtrip', title: 'Testnachricht', words: 'rundlauf smtp' },
  { id: 'notices', title: 'Benachrichtigungen', words: 'adresse tagesbericht digest link' },
  { id: 'sources', title: 'Datenquellen', words: 'abfrage status' },
  { id: 'data', title: 'Daten und Speicher', words: 'aufbewahrung datenschutz' },
  { id: 'access', title: 'Zugänge', words: 'benutzer rollen token' },
  { id: 'account', title: 'Mein Konto', words: 'passwort zwei-faktor totp' },
  { id: 'audit', title: 'Änderungsverlauf', words: 'audit' },
]
