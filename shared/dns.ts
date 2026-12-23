import type { PlannedSet, ZoneSet } from './records.ts'

export type DnsProviderId =
  | 'cloudflare'
  | 'hetzner'
  | 'ionos'
  | 'netcup'
  | 'netcup_ccp'
  | 'inwx'
  | 'route53'
  | 'desec'
  | 'digitalocean'
  | 'gandi'
  | 'ovh'
  | 'porkbun'
  | 'united_domains'
  | 'powerdns'

export interface DnsField {
  key: string
  label: string
  secret: boolean
  optional: boolean
  placeholder: string
}

export interface DnsProviderInfo {
  title: string
  note: string
  fields: DnsField[]
  steps: string[]
  url: string | null
  minTtl: number
  ttl: boolean
  auto: boolean
  proxy: boolean
  types: string[]
}

const field = (key: string, label: string, extra: Partial<DnsField> = {}): DnsField => ({
  key,
  label,
  secret: false,
  optional: false,
  placeholder: '',
  ...extra,
})
const secret = (key: string, label: string, placeholder = '') => field(key, label, { secret: true, placeholder })

const COMMON = ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'SRV', 'CAA', 'NS']
const FULL = [...COMMON, 'TLSA']
const base = { note: '', minTtl: 300, ttl: true, auto: false, proxy: false, types: FULL }

export const DNS_PROVIDERS: Record<DnsProviderId, DnsProviderInfo> = {
  cloudflare: {
    ...base,
    title: 'Cloudflare',
    fields: [secret('token', 'API-Token')],
    steps: [
      'Öffne in Cloudflare „My Profile“, „API Tokens“ und erstelle einen Token mit der Vorlage „Edit zone DNS“.',
      'Ergänze die Berechtigung „Zone, Zone, Read“, damit Relais deine Zonen findet.',
      'Wähle unter „Zone Resources“ nur die Domains aus, die Relais verwalten soll.',
    ],
    url: 'https://dash.cloudflare.com/profile/api-tokens',
    minTtl: 60,
    auto: true,
    proxy: true,
  },
  hetzner: {
    ...base,
    title: 'Hetzner',
    note: 'DNS in der Hetzner Console',
    fields: [secret('token', 'API-Token')],
    steps: [
      'Öffne in der Hetzner Console das Projekt, in dem deine DNS-Zonen liegen.',
      'Erstelle unter „Sicherheit“, „API-Tokens“ einen Token mit den Rechten „Lesen & Schreiben“.',
      'Zonen aus der alten DNS Console musst du vorher in die Hetzner Console umziehen.',
    ],
    url: 'https://console.hetzner.com/',
    minTtl: 60,
  },
  ionos: {
    ...base,
    title: 'IONOS',
    note: 'Domains und Webhosting, nicht IONOS Cloud',
    fields: [secret('key', 'API-Schlüssel', 'Präfix.Geheimnis')],
    steps: [
      'Melde dich im Entwicklerportal von IONOS an und erstelle einen Schlüssel.',
      'Setze Präfix und Geheimnis mit einem Punkt dazwischen zusammen.',
    ],
    url: 'https://developer.hosting.ionos.de/keys',
    minTtl: 60,
    types: COMMON,
  },
  netcup: {
    ...base,
    title: 'netcup',
    note: 'CloudDNS',
    fields: [secret('key', 'API-Schlüssel')],
    steps: [
      'Erstelle im Customer Control Panel unter „Stammdaten“, „API“ einen Schlüssel für die netcup-API.',
      'Das gilt für Domains, die schon auf CloudDNS umgestellt sind. Für andere nimmst du „netcup CCP“.',
    ],
    url: 'https://www.customercontrolpanel.de/',
  },
  netcup_ccp: {
    ...base,
    title: 'netcup CCP',
    note: 'Ältere Schnittstelle, ohne eigene TTL je Eintrag',
    fields: [field('customer', 'Kundennummer', { placeholder: '123456' }), secret('key', 'API-Key'), secret('password', 'API-Passwort')],
    steps: ['Erstelle im Customer Control Panel unter „Stammdaten“, „API“ einen API-Key und ein API-Passwort.'],
    url: 'https://www.customercontrolpanel.de/',
    ttl: false,
    types: FULL.filter((type) => type !== 'NS'),
  },
  inwx: {
    ...base,
    title: 'INWX',
    fields: [
      field('user', 'Benutzer'),
      secret('password', 'Passwort'),
      field('totp', 'Geheimer Schlüssel für zwei Faktoren', { secret: true, optional: true }),
    ],
    steps: [
      'Lege am besten einen Unterbenutzer nur für die Nameserver-Verwaltung an.',
      'Ist die Zwei-Faktor-Anmeldung an, brauchst du den geheimen Schlüssel aus der Einrichtung, nicht den sechsstelligen Code.',
    ],
    url: 'https://www.inwx.de/de/customer',
  },
  route53: {
    ...base,
    title: 'Amazon Route 53',
    fields: [field('id', 'Zugangsschlüssel', { placeholder: 'AKIA…' }), secret('secret', 'Geheimer Schlüssel')],
    steps: [
      'Der IAM-Benutzer braucht route53:ListHostedZones, route53:ListResourceRecordSets und route53:ChangeResourceRecordSets.',
      'Du kannst denselben Benutzer wie für Amazon SES nehmen, wenn du ihm diese Rechte dazugibst.',
    ],
    url: 'https://console.aws.amazon.com/iam/',
    minTtl: 60,
  },
  desec: {
    ...base,
    title: 'deSEC',
    fields: [secret('token', 'Token')],
    steps: ['Erstelle bei deSEC unter „Token Management“ einen Token. Beschränke ihn am besten auf deine Domains.'],
    url: 'https://desec.io/tokens',
    minTtl: 3600,
  },
  digitalocean: {
    ...base,
    title: 'DigitalOcean',
    fields: [secret('token', 'API-Token', 'dop_v1_…')],
    steps: ['Erstelle unter „API“, „Tokens“ einen Token mit den Rechten „domain: read, create, update, delete“.'],
    url: 'https://cloud.digitalocean.com/account/api/tokens',
    minTtl: 30,
    types: COMMON,
  },
  gandi: {
    ...base,
    title: 'Gandi',
    fields: [secret('token', 'Persönlicher Zugangstoken')],
    steps: ['Erstelle in der Verwaltung deiner Organisation einen Token mit dem Recht, technische Einstellungen von Domains zu verwalten.'],
    url: 'https://admin.gandi.net/organizations/account/pat',
  },
  ovh: {
    ...base,
    title: 'OVHcloud',
    fields: [
      field('app', 'Anwendungsschlüssel'),
      secret('secret', 'Anwendungsgeheimnis'),
      secret('consumer', 'Verbraucherschlüssel'),
      field('region', 'Region', { optional: true, placeholder: 'eu, ca oder us' }),
    ],
    steps: [
      'Erstelle auf der Token-Seite von OVHcloud einen Zugang ohne Ablaufdatum.',
      'Trage bei den Rechten GET, POST, PUT und DELETE jeweils mit dem Pfad /domain/zone/* ein.',
    ],
    url: 'https://eu.api.ovh.com/createToken/',
    minTtl: 60,
  },
  porkbun: {
    ...base,
    title: 'Porkbun',
    fields: [field('key', 'API-Schlüssel', { placeholder: 'pk1_…' }), secret('secret', 'Geheimer Schlüssel', 'sk1_…')],
    steps: ['Erstelle unter „API Access“ ein Schlüsselpaar.', 'Schalte bei jeder Domain in den Details „API Access“ ein.'],
    url: 'https://porkbun.com/account/api',
    minTtl: 600,
  },
  united_domains: {
    ...base,
    title: 'United Domains',
    fields: [secret('key', 'API-Schlüssel', 'Präfix.Geheimnis')],
    steps: ['Erstelle im Kundenbereich einen Schlüssel für die DNS-API und setze Präfix und Geheimnis mit einem Punkt zusammen.'],
    url: 'https://www.united-domains.de/dns-apidoc/',
    types: COMMON,
  },
  powerdns: {
    ...base,
    title: 'PowerDNS',
    note: 'Eigener Nameserver',
    fields: [
      field('url', 'Adresse der API', { placeholder: 'http://ns1.example.com:8081' }),
      secret('key', 'API-Schlüssel'),
      field('server', 'Server-ID', { optional: true, placeholder: 'localhost' }),
    ],
    steps: [
      'Schalte in der pdns.conf „api=yes“ und „webserver=yes“ ein und setze „api-key“.',
      'Erlaube die Adresse von Relais mit „webserver-allow-from“.',
    ],
    url: null,
    minTtl: 0,
  },
}

export const isDnsProvider = (value: string): value is DnsProviderId => Object.hasOwn(DNS_PROVIDERS, value)

const HOSTERS: [RegExp, DnsProviderId | null, string][] = [
  [/\.ns\.cloudflare\.com$/, 'cloudflare', 'Cloudflare'],
  [/(\.ns\.hetzner\.com|^(helium|hydrogen|oxygen)\.ns\.hetzner\.(com|de)|\.second-ns\.(com|de)|\.first-ns\.de)$/, 'hetzner', 'Hetzner'],
  [/\.ui-dns\.(com|de|org|biz)$/, 'ionos', 'IONOS'],
  [/^(root|second|third)-dns\.netcup\.net$/, 'netcup_ccp', 'netcup'],
  [/^netcup\.(firstns|secondns|thirdns)\.\w+$/, 'netcup', 'netcup'],
  [/(^|\.)inwx\.(net|de|eu|com|ch|at|org)$/, 'inwx', 'INWX'],
  [/\.awsdns-\d+\./, 'route53', 'Amazon Route 53'],
  [/\.desec\.(io|org)$/, 'desec', 'deSEC'],
  [/\.digitalocean\.com$/, 'digitalocean', 'DigitalOcean'],
  [/\.gandi\.net$/, 'gandi', 'Gandi'],
  [/(\.ovh\.(net|ca)|\.anycast\.me|\.ovhcloud\.com)$/, 'ovh', 'OVHcloud'],
  [/(\.ns\.porkbun\.com|^(curitiba|fortaleza|maceio|salvador)\.)/, 'porkbun', 'Porkbun'],
  [/^ns\.udag\.(de|net|org)$/, 'united_domains', 'United Domains'],
  [/(\.rzone\.de|\.strato\.de)$/, null, 'STRATO'],
  [/\.kasserver\.com$/, null, 'ALL-INKL'],
  [/\.domaincontrol\.com$/, null, 'GoDaddy'],
  [/\.registrar-servers\.com$/, null, 'Namecheap'],
  [/\.dns-parking\.com$/, null, 'Hostinger'],
  [/\.googledomains\.com$/, null, 'Google Cloud DNS'],
  [/\.azure-dns\./, null, 'Azure DNS'],
  [/\.(schlundtech|autodns\d*|ns14|ns15)\./, null, 'InterNetX'],
  [/\.infomaniak\.(ch|com)$/, null, 'Infomaniak'],
  [/\.hosting\.de$/, null, 'hosting.de'],
  [/\.(agenturserver|mittwald)\.(de|co|info|com|it)$/, null, 'mittwald'],
]

export function detectHoster(nameservers: string[]): { provider: DnsProviderId | null; title: string } | null {
  for (const server of nameservers) {
    const found = HOSTERS.find(([pattern]) => pattern.test(server.toLowerCase()))
    if (found) return { provider: found[1], title: found[2] }
  }
  return null
}

export interface DnsAccount {
  id: number
  provider: DnsProviderId
  name: string
  config: Record<string, string | { set: boolean }>
  zones: string[]
  lastOkAt: number | null
  lastError: string | null
  lastErrorAt: number | null
}

export interface DomainHosting {
  domain: string
  zone: string | null
  nameservers: string[]
  hoster: { provider: DnsProviderId | null; title: string } | null
  account: { id: number; name: string; provider: DnsProviderId } | null
  delegated: boolean
}

export interface ZoneView {
  zone: string
  account: { id: number; name: string; provider: DnsProviderId }
  delegated: boolean
  nameservers: string[]
  sets: ZoneSet[]
}

export interface EditPreview {
  zone: string
  account: { id: number; name: string; provider: DnsProviderId }
  delegated: boolean
  changes: PlannedSet[]
}

export interface DnsEditItem {
  id: number
  at: number
  actor: string
  zone: string
  name: string
  type: string
  before: string[]
  after: string[]
  ttlBefore: number | null
  proxiedBefore: boolean | null
}

export interface SpreadAnswer {
  server: string
  title: string
  kind: 'authority' | 'public'
  values: string[] | null
  error: string | null
}

export interface DnsOverview {
  accounts: DnsAccount[]
}
