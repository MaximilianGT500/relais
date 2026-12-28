import type { Badges } from '@shared/views.ts'
import { t } from '../lib/i18n.ts'

export interface NavItem {
  to: string
  title: string
  words?: string
  shown?: (badges: Badges) => boolean
  badge?: (badges: Badges) => number
  urgent?: boolean
}

export const NAV: NavItem[][] = [
  [
    { to: '/', title: t`Übersicht`, words: t`start dashboard` },
    { to: '/nachrichten', title: t`Nachrichten`, words: t`zustellungen mails suche` },
    { to: '/bounces', title: t`Bounces`, words: t`rückläufer fehler`, badge: (badges) => badges.bounces, urgent: true },
    { to: '/empfaenger', title: t`Empfänger`, words: t`adresse verteiler sperrliste` },
    { to: '/warteschlange', title: t`Warteschlange`, words: t`queue postfix`, badge: (badges) => badges.queue },
    { to: '/anbieter', title: t`Anbieter|mehrere`, words: t`google microsoft gmx zustellrate` },
  ],
  [
    {
      to: '/rspamd',
      title: 'Rspamd',
      words: t`spam filter symbole`,
      shown: ({ server, rspamd }) => server.features.includes('rspamd') || rspamd,
    },
    {
      to: '/quarantaene',
      title: t`Quarantäne`,
      words: t`spam freigeben`,
      badge: (badges) => badges.quarantine,
      shown: ({ server }) => server.features.includes('quarantine'),
    },
    {
      to: '/versand',
      title: t`Versanddienste`,
      words: t`amazon ses aws brevo scaleway mailgun mailjet postmark sendgrid resend ruf sperrliste kontingent`,
    },
  ],
  [
    { to: '/domains', title: t`Domains`, words: t`dns spf dkim dmarc zone einträge nameserver cloudflare` },
    { to: '/blocklisten', title: t`Blocklisten`, words: t`blacklist spamhaus` },
    { to: '/berichte', title: t`Berichte`, words: t`dmarc tls report` },
  ],
  [
    { to: '/postfaecher', title: t`Postfächer`, words: t`speicher quota alias aliasse passwort` },
    { to: '/versandwege', title: t`Versandwege`, words: t`relay relayhost transport senderabhängig smarthost ausweichweg failover` },
    { to: '/dienste', title: t`Dienste`, words: t`server ports zertifikate container fail2ban` },
    { to: '/protokolle', title: t`Protokolle`, words: t`logs` },
  ],
  [
    { to: '/alarme', title: t`Alarme`, words: t`regeln kanäle discord telegram`, badge: (badges) => badges.incidents, urgent: true },
    { to: '/einstellungen', title: t`Einstellungen`, words: t`verbindungen konto zugänge` },
  ],
]

export const PAGES = NAV.flat()

export const pageFor = (pathname: string) =>
  PAGES.find((page) => page.to === pathname) ?? PAGES.find((page) => page.to !== '/' && pathname.startsWith(`${page.to}/`))

export const SECTIONS: { id: string; title: string; words?: string }[] = [
  { id: 'server', title: t`Mailserver`, words: t`mailcow stalwart api schlüssel` },
  { id: 'rspamd', title: 'Rspamd', words: t`passwort controller` },
  { id: 'dns', title: t`DNS-Anbieter`, words: t`cloudflare hetzner ionos netcup inwx token zone` },
  { id: 'checks', title: t`DNS und Blocklisten`, words: t`hostname selektor` },
  { id: 'reports', title: t`DMARC-Postfach`, words: t`imap` },
  { id: 'roundtrip', title: t`Testnachrichten`, words: t`rundlauf smtp laufzeit` },
  { id: 'notices', title: t`Benachrichtigungen`, words: t`adresse tagesbericht digest link ruhezeit nacht` },
  { id: 'sources', title: t`Datenquellen`, words: t`abfrage status` },
  { id: 'data', title: t`Daten und Speicher`, words: t`aufbewahrung datenschutz` },
  { id: 'access', title: t`Zugänge`, words: t`benutzer rollen token` },
  { id: 'account', title: t`Mein Konto`, words: t`passwort zwei-faktor totp` },
  { id: 'audit', title: t`Änderungsverlauf`, words: t`audit` },
]
