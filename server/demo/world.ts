export const DEMO_KEY = 'demo-schluessel'
export const DEMO_TOKEN = 'demo-token'

export const HOSTNAME = 'mail.emi.example'
export const ADDRESSES = ['203.0.113.25', '2001:db8:25::25']
export const DOMAINS = ['emi.example', 'mia-studio.example', 'lea-shop.example']

export interface DemoMailbox {
  address: string
  name: string
  quota: number
  fill: number
  messages: number
  sends: number
  receives: number
}

const GB = 1024 ** 3

export const MAILBOXES: DemoMailbox[] = [
  { address: 'emi@emi.example', name: 'Emi', quota: 10 * GB, fill: 0.62, messages: 18_412, sends: 5, receives: 9 },
  { address: 'emily@emi.example', name: 'Emily', quota: 5 * GB, fill: 0.31, messages: 7203, sends: 3, receives: 6 },
  { address: 'kontakt@emi.example', name: 'Emi Kontakt', quota: 5 * GB, fill: 0.12, messages: 2911, sends: 2, receives: 4 },
  { address: 'mia@mia-studio.example', name: 'Mia', quota: 20 * GB, fill: 0.78, messages: 41_006, sends: 7, receives: 9 },
  { address: 'rechnung@mia-studio.example', name: 'Mia Rechnung', quota: 5 * GB, fill: 0.44, messages: 9120, sends: 4, receives: 3 },
  { address: 'lea@lea-shop.example', name: 'Lea', quota: 10 * GB, fill: 0.55, messages: 15_877, sends: 5, receives: 8 },
  { address: 'support@lea-shop.example', name: 'Lea Support', quota: 5 * GB, fill: 0.964, messages: 22_340, sends: 8, receives: 10 },
  { address: 'bestellung@lea-shop.example', name: 'Lea Bestellung', quota: 5 * GB, fill: 0.27, messages: 12_655, sends: 14, receives: 2 },
  { address: 'newsletter@lea-shop.example', name: 'Lea Newsletter', quota: 2 * GB, fill: 0.08, messages: 803, sends: 0, receives: 1 },
]

export const PROBE_BOX: DemoMailbox = {
  address: 'test@mia-studio.example',
  name: 'Mia Test',
  quota: GB,
  fill: 0.001,
  messages: 3,
  sends: 0,
  receives: 0,
}

export interface Remote {
  domain: string
  provider: string
  relay: string
  ip: string
  weight: number
  greylists: boolean
  down?: boolean
}

export const REMOTES: Remote[] = [
  { domain: 'familie-berg.example', provider: 'google', relay: 'aspmx.l.google.com', ip: '192.0.2.26', weight: 26, greylists: false },
  {
    domain: 'atelier-sued.example',
    provider: 'microsoft',
    relay: 'atelier-sued-example.mail.protection.outlook.com',
    ip: '192.0.2.68',
    weight: 15,
    greylists: false,
  },
  {
    domain: 'kanzlei-hafen.example',
    provider: 'microsoft',
    relay: 'kanzlei-hafen-example.mail.protection.outlook.com',
    ip: '192.0.2.69',
    weight: 9,
    greylists: false,
  },
  { domain: 'bergpost.example', provider: 'gmx', relay: 'mx00.gmx.net', ip: '192.0.2.15', weight: 14, greylists: false },
  { domain: 'werkstatt-nord.example', provider: 'ionos', relay: 'mx00.kundenserver.de', ip: '192.0.2.41', weight: 8, greylists: false },
  { domain: 'stadtverein.example', provider: 'telekom', relay: 'mx00.t-online.de', ip: '192.0.2.8', weight: 7, greylists: false },
  { domain: 'sternwarte.example', provider: 'apple', relay: 'mx01.mail.icloud.com', ip: '192.0.2.152', weight: 6, greylists: false },
  { domain: 'kleinstadt.example', provider: 'strato', relay: 'smtpin.rzone.de', ip: '192.0.2.97', weight: 5, greylists: false },
  { domain: 'quellort.example', provider: 'yahoo', relay: 'mta5.am0.yahoodns.net', ip: '192.0.2.74', weight: 4, greylists: false },
  { domain: 'blumenladen.example', provider: 'posteo', relay: 'mx01.posteo.de', ip: '192.0.2.144', weight: 3, greylists: false },
  { domain: 'buchwerk.example', provider: 'mailbox_org', relay: 'mx1.mailbox.org', ip: '192.0.2.31', weight: 3, greylists: false },
  { domain: 'feldweg.example', provider: 'proton', relay: 'mail.protonmail.ch', ip: '192.0.2.176', weight: 2, greylists: false },
  { domain: 'gruenhof.example', provider: 'other', relay: 'mx.gruenhof.example', ip: '198.51.100.40', weight: 4, greylists: true },
  {
    domain: 'hofladen-west.example',
    provider: 'other',
    relay: 'mail.hofladen-west.example',
    ip: '198.51.100.71',
    weight: 3,
    greylists: true,
  },
  {
    domain: 'altes-rathaus.example',
    provider: 'other',
    relay: 'mx.altes-rathaus.example',
    ip: '198.51.100.90',
    weight: 0.6,
    greylists: false,
    down: true,
  },
]

export const LOCAL_PARTS = [
  'emi',
  'emily',
  'mia',
  'lea',
  'emi.b',
  'emily.w',
  'mia.k',
  'lea.s',
  'mia.h',
  'lea.r',
  'emily.t',
  'emi.v',
  'mia.d',
  'lea.f',
  'emily.n',
  'emi.j',
]

export const SUBJECTS = {
  personal: [
    'Protokoll vom Dienstag',
    'Re: Termin am Freitag',
    'Entwurf für die Startseite',
    'Re: Entwurf für die Startseite',
    'Fotos vom Wochenende',
    'Unterlagen für das Gespräch',
    'Re: Unterlagen für das Gespräch',
    'Kurze Rückfrage zum Angebot',
    'Freigabe Logo, Version 3',
    'Urlaubsplanung Januar',
    'Agenda für Montag',
    'Re: Schlüsselübergabe',
  ],
  order: [
    'Deine Bestellung ist eingegangen',
    'Deine Bestellung ist unterwegs',
    'Rückfrage zu deiner Bestellung',
    'Deine Rücksendung ist angekommen',
  ],
  invoice: ['Rechnung 2026-1187', 'Rechnung 2026-1188', 'Rechnung 2026-1191', 'Zahlungserinnerung 2026-1142', 'Angebot 2026-0318'],
  newsletter: [
    'Neu im Laden: Winterkollektion',
    'Letzte Versandtage vor den Feiertagen',
    'Drei Ideen für kleine Geschenke',
    'Danke für dieses Jahr',
  ],
  account: ['Dein Anmeldecode', 'Bestätige deine E-Mail-Adresse', 'Neue Anmeldung erkannt', 'Passwort zurücksetzen'],
  app: ['Bestätige deine E-Mail-Adresse', 'Dein Anmeldecode', 'Passwort zurücksetzen', 'Deine Bestellung ist eingegangen'],
  inbound: [
    'Anfrage zu eurem Angebot',
    'Re: Rechnung 2026-1187',
    'Lieferung kommt morgen',
    'Newsletter Dezember',
    'Einladung zum Jahresabschluss',
    'Re: Freigabe Logo, Version 3',
    'Neue Nachricht im Portal',
    'Vertrag zur Unterschrift',
    'Rückruf gewünscht',
    'Wartungsfenster am Sonntag',
  ],
  spam: [
    'Ihr Paket wartet auf Zustellung',
    'Dringend: Konto bestätigen',
    'Sie haben eine Gutschrift erhalten',
    'Letzte Mahnung vor Sperrung',
    'Kredit ohne Schufa in 24 Stunden',
    'Your invoice is attached',
    'Business proposal',
    'Re: payment confirmation',
  ],
}

export interface DemoSymbol {
  name: string
  group: string
  weight: number
  description: string
}

export const HAM_SYMBOLS: DemoSymbol[] = [
  { name: 'BAYES_HAM', group: 'statistics', weight: -3, description: 'Message probably ham, probability: ' },
  { name: 'DMARC_POLICY_ALLOW', group: 'policies', weight: -0.5, description: 'DMARC permit policy' },
  { name: 'R_DKIM_ALLOW', group: 'policies', weight: -0.2, description: 'DKIM verification succeed' },
  { name: 'R_SPF_ALLOW', group: 'policies', weight: -0.2, description: 'SPF verification allows sending' },
  { name: 'MIME_GOOD', group: 'mime_types', weight: -0.1, description: 'Known content-type' },
  { name: 'IP_REPUTATION_HAM', group: 'reputation', weight: -0.6, description: 'IP reputation is good' },
  { name: 'HAS_LIST_UNSUB', group: 'headers', weight: -0.01, description: 'Has List-Unsubscribe header' },
  { name: 'RCVD_TLS_LAST', group: 'headers', weight: 0, description: 'Last hop used encrypted transports' },
  { name: 'FROM_HAS_DN', group: 'headers', weight: 0, description: 'From header has a display name' },
  { name: 'TO_MATCH_ENVRCPT_ALL', group: 'headers', weight: 0, description: 'All of the recipients match the envelope' },
]

export const SPAM_SYMBOLS: DemoSymbol[] = [
  { name: 'BAYES_SPAM', group: 'statistics', weight: 5.1, description: 'Message probably spam, probability: ' },
  { name: 'FUZZY_DENIED', group: 'fuzzy', weight: 12, description: 'Denied fuzzy hash, Rspamd fuzzy service' },
  { name: 'PHISHING', group: 'phishing', weight: 4, description: 'Phished URL found' },
  { name: 'ABUSE_SURBL', group: 'surbl', weight: 5, description: 'A domain in the message is listed in SURBL as abused' },
  { name: 'URIBL_BLACK', group: 'surbl', weight: 7.5, description: 'A domain in the message is listed in URIBL.com black' },
  { name: 'RBL_SPAMHAUS_CSS', group: 'rbl', weight: 2, description: 'From address is listed in ZEN CSS' },
  { name: 'RBL_SENDERSCORE_REPUT_0', group: 'rbl', weight: 4, description: 'SenderScore Reputation: Very Bad' },
  { name: 'DMARC_POLICY_REJECT', group: 'policies', weight: 2, description: 'DMARC reject policy' },
  { name: 'R_SPF_FAIL', group: 'policies', weight: 1, description: 'SPF verification failed' },
  {
    name: 'HFILTER_HOSTNAME_UNKNOWN',
    group: 'hfilter',
    weight: 2.5,
    description: 'Unknown client hostname (PTR or FCrDNS verification failed)',
  },
  { name: 'RDNS_NONE', group: 'headers', weight: 2, description: 'Cannot resolve reverse DNS for sender IP' },
  { name: 'MIME_HTML_ONLY', group: 'headers', weight: 0.2, description: 'Message has only an HTML part' },
  {
    name: 'FORGED_SENDER',
    group: 'headers',
    weight: 0.3,
    description: 'Sender is forged (different From: header and smtp MAIL FROM: addresses)',
  },
  { name: 'GREYLIST', group: 'greylist', weight: 0, description: 'Message was greylisted' },
]

export const CONTAINERS: [name: string, image: string][] = [
  ['acme', 'ghcr.io/mailcow/acme:2.00'],
  ['clamd', 'ghcr.io/mailcow/clamd:1.4.7-1'],
  ['dockerapi', 'ghcr.io/mailcow/dockerapi:2.17'],
  ['dovecot', 'ghcr.io/mailcow/dovecot:2.3.21.1-6'],
  ['memcached', 'memcached:alpine'],
  ['mysql', 'mariadb:10.11'],
  ['netfilter', 'ghcr.io/mailcow/netfilter:1.67'],
  ['nginx', 'ghcr.io/mailcow/nginx:1.30.9-1'],
  ['ofelia', 'mcuadros/ofelia:latest'],
  ['olefy', 'ghcr.io/mailcow/olefy:1.16'],
  ['php-fpm', 'ghcr.io/mailcow/phpfpm:8.5.14-1'],
  ['postfix', 'ghcr.io/mailcow/postfix:3.10.13-2'],
  ['postfix-tlspol', 'ghcr.io/mailcow/postfix-tlspol:1.14.5'],
  ['redis', 'redis:7.4.12-alpine'],
  ['rspamd', 'ghcr.io/mailcow/rspamd:4.3.2-1'],
  ['sogo', 'ghcr.io/mailcow/sogo:5.12.14-1'],
  ['unbound', 'ghcr.io/mailcow/unbound:1.26.3-1'],
  ['watchdog', 'ghcr.io/mailcow/watchdog:2.14'],
]
