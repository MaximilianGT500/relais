import type { DnsEditItem, DomainHosting } from './dns.ts'
import type { FailureCategory, FailureKind } from './failures.ts'
import type { PublicSettings } from './settings.ts'
import type { ServiceType } from './services.ts'
import { type Text } from './speech.ts'
import type { ScanAction, Status } from './status.ts'
import type {
  AuditItem,
  BanInfo,
  CategoryStat,
  ChannelField,
  ChannelItem,
  ChannelType,
  ContainerInfo,
  DeliveryItem,
  DmarcReportItem,
  DmarcSource,
  DmarcSummary,
  DomainChange,
  DomainReport,
  FallbackItem,
  HostInfo,
  IncidentItem,
  ListingHistory,
  ListingReport,
  LogLine,
  MailAlias,
  MailDomain,
  MailRoute,
  MailServerInfo,
  Mailbox,
  Point,
  ProbeResult,
  ProviderStat,
  QuarantineItem,
  QueueItem,
  RoundtripWatch,
  RspamdError,
  RspamdStat,
  RuleItem,
  ServerReport,
  ServiceAccount,
  ServiceDomain,
  ServiceItem,
  ServicePoint,
  ServiceSet,
  ServiceSuppressed,
  SourceStatus,
  TlsReportItem,
  TokenItem,
  Totals,
  UserItem,
} from './types.ts'

export interface Bounds {
  from: number
  to: number
  step: number
}

export interface RecipientBlock {
  service: number
  type: ServiceType
  name: string
  entry: ServiceSuppressed
  removable: boolean
}

export interface RecipientItem {
  address: string
  provider: string | null
  status: Status | null
  category: FailureCategory | null
  kind: FailureKind | null
  delivered: number
  failed: number
  at: number | null
  blocks: RecipientBlock[]
}

export interface RecipientOverview {
  range: Bounds
  totals: { addresses: number; failing: number; blocked: number }
  items: RecipientItem[]
  more: boolean
}

export interface RecipientDetail {
  address: string
  provider: string | null
  firstAt: number | null
  deliveredAt: number | null
  counts: Partial<Record<Status, number>>
  items: DeliveryItem[]
  blocks: RecipientBlock[]
}

export interface Snapshot<T> {
  at: number
  data: T
}

export interface GaugePoint {
  ts: number
  value: number
}

export interface Badges {
  bounces: number
  incidents: number
  queue: number
  quarantine: number
  server: MailServerInfo
  rspamd: boolean
  sending: { id: number; type: ServiceType; name: string }[]
  unconnected: ServiceType[]
  sources: Pick<SourceStatus, 'id' | 'title' | 'group' | 'enabled' | 'ok' | 'lastOkAt' | 'lastError'>[]
}

export interface Ranked {
  key: string
  count: number
  open: number
}

export interface BounceSummary {
  range: Bounds
  totals: Totals
  previous: Totals
  complaints: number
  series: Point[]
  categories: Ranked[]
  providers: Ranked[]
  recipients: Ranked[]
  senders: Ranked[]
}

export interface ProviderEntry extends ProviderStat {
  median: number | null
  slow: number | null
  tls: number | null
  causes: CategoryStat[]
  series: Point[]
}

export interface HourCell {
  day: number
  hour: number
  total: number
  bounced: number
}

export interface ProviderDetail {
  range: Bounds
  hours: HourCell[]
  providers: ProviderEntry[]
}

export interface SymbolRow {
  symbol: string
  count: number
  score: number
  spam: number
  group: string | null
  weight: number | null
  description: string | null
}

export interface Offender {
  key: string
  count: number
  score: number
}

export interface RspamdOverview {
  range: Bounds
  stat: Snapshot<RspamdStat> | null
  series: Point[]
  actions: { action: string; count: number; outbound: number; score: number; duration: number }[]
  scores: { bucket: number; count: number }[]
  symbols: SymbolRow[]
  senders: Offender[]
  networks: Offender[]
  scanTime: GaugePoint[]
  errors: Snapshot<RspamdError[]> | null
  direct: boolean
}

export interface SendingEntry {
  item: ServiceItem
  account: Snapshot<ServiceAccount> | null
  stats: RouteStats
  series: Point[]
  domains: number | null
  verified: number | null
  suppressed: number | null
}

export interface SendingOverview {
  range: Bounds
  items: SendingEntry[]
  secure: boolean
}

export interface SendingDetail {
  range: Bounds
  item: ServiceItem
  can: { suppress: boolean; unsuppress: boolean; addDomain: boolean; returnPath: boolean; connect: boolean }
  secure: boolean
  account: Snapshot<ServiceAccount> | null
  statistics: Snapshot<ServicePoint[]> | null
  domains: Snapshot<ServiceDomain[]> | null
  sets: Snapshot<ServiceSet[]> | null
  suppressed: Snapshot<ServiceSuppressed[]> | null
  series: Point[]
  engagement: { delivered: number; opened: number; clicked: number; complained: number }
  passages: { app: number; server: number }
  bounceRate: GaugePoint[]
  complaintRate: GaugePoint[]
  own: string[]
}

export interface MailboxEntry extends Mailbox {
  sent24h: number
  failed24h: number
  received24h: number
  attacks24h: number
}

export interface PasswordRules {
  length: number
  letters: boolean
  numbers: boolean
  mixedCase: boolean
  special: boolean
}

export interface MailboxOverview {
  at: number | null
  writable: boolean | null
  domains: MailDomain[]
  mailboxes: MailboxEntry[]
  aliases: MailAlias[]
  routes: MailRoute[]
  password: PasswordRules | null
}

export interface RouteStats {
  sent: number
  delivered: number
  deferred: number
  bounced: number
  lastAt: number | null
}

export interface RouteEntry extends MailRoute {
  title: Text
  domains: string[]
  mailboxes: string[]
  fallback: FallbackItem | null
  stats: RouteStats
}

export interface RouteDomain {
  name: string
  route: number | null
  standing: { route: number; service: number; title: string; state: 'verified' | 'pending' | 'missing' }[]
  mailboxes: { address: string; route: number | null }[]
}

export interface RouteOverview {
  at: number | null
  writable: boolean | null
  since: number
  routes: RouteEntry[]
  direct: RouteStats
  domains: RouteDomain[]
  stored: { id: number; type: ServiceType; name: string; region: string | null }[]
  roundtrips: { id: number; name: string; enabled: boolean; from: string; to: string }[]
}

export interface LoginGroup {
  key: string
  count: number
  spread: number
  lastAt: number
}

export interface LoginFailures {
  range: Bounds
  total: number
  series: Point[]
  addresses: LoginGroup[]
  users: LoginGroup[]
}

export interface ProbeEntry extends ProbeResult {
  strip: ({ ok: boolean; latency: number | null } | null)[]
  uptime: number | null
}

export interface ServiceOverview {
  at: number | null
  since: number
  slot: number
  probes: ProbeEntry[]
  host: Snapshot<HostInfo> | null
  containers: Snapshot<ContainerInfo[]> | null
  bans: Snapshot<BanInfo> | null
  roundtrips: RoundtripWatch[]
  disk: GaugePoint[]
  sources: SourceStatus[]
}

export interface LogPage {
  items: LogLine[]
  next: string | null
  services: { service: string; count: number; lastAt: number }[]
}

export interface DomainOverview {
  server: ServerReport | null
  domains: DomainReport[]
  changes: DomainChange[]
  hosting: DomainHosting[]
  edits: DnsEditItem[]
  hosted: string[]
  writable: boolean | null
}

export interface BlocklistOverview {
  report: ListingReport | null
  history: ListingHistory[]
  key: boolean
}

export interface DmarcOverview {
  range: Bounds
  summary: DmarcSummary[]
  sources: DmarcSource[]
  reports: DmarcReportItem[]
  tls: TlsReportItem[]
  series: Point[]
  mailbox: boolean
}

export interface IncidentOverview {
  open: IncidentItem[]
  closed: IncidentItem[]
  rules: RuleItem[]
  channels: ChannelItem[]
  types: { type: ChannelType; title: Text; fields: ChannelField[] }[]
  sent: { id: number; at: number; channel: string; title: Text; ok: number; error: Text | null }[]
}

export interface SettingsOverview {
  settings: PublicSettings
  sources: SourceStatus[]
  users: UserItem[]
  tokens: TokenItem[]
  audit: AuditItem[]
  storage: { engine: 'sqlite' | 'postgres'; bytes: number; messages: number; logs: number; scans: number }
}

export type QueueOverview = Snapshot<QueueItem[]> | { at: null; data: QueueItem[] }
export type QuarantineEntry = QuarantineItem & { message: number | null }
export type QuarantineOverview = Snapshot<QuarantineEntry[]> | { at: null; data: QuarantineEntry[] }

export type { FailureKind, ScanAction }
