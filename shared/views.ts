import type { DnsEditItem, DomainHosting } from './dns.ts'
import type { FailureKind } from './failures.ts'
import type { PublicSettings } from './settings.ts'
import type { ScanAction } from './status.ts'
import type {
  AuditItem,
  BanInfo,
  CategoryStat,
  ChannelField,
  ChannelItem,
  ChannelType,
  ContainerInfo,
  DmarcReportItem,
  DmarcSource,
  DmarcSummary,
  DomainChange,
  DomainReport,
  HostInfo,
  IncidentItem,
  ListingHistory,
  ListingReport,
  LogLine,
  MailAlias,
  MailDomain,
  MailRoute,
  Mailbox,
  Point,
  ProbeResult,
  ProviderStat,
  QuarantineItem,
  QueueItem,
  RoundtripRun,
  RspamdError,
  RspamdStat,
  RuleItem,
  ServerReport,
  SesAccount,
  SesConfigurationSet,
  SesIdentity,
  SesPoint,
  SesSuppressed,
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

export interface SesOverview {
  range: Bounds
  account: Snapshot<SesAccount> | null
  statistics: Snapshot<SesPoint[]> | null
  identities: Snapshot<SesIdentity[]> | null
  sets: Snapshot<SesConfigurationSet[]> | null
  suppressed: Snapshot<SesSuppressed[]> | null
  series: Point[]
  engagement: { delivered: number; opened: number; clicked: number; complained: number }
  bounceRate: GaugePoint[]
  complaintRate: GaugePoint[]
  intake: Pick<PublicSettings['ses'], 'enabled' | 'events' | 'topics' | 'region'> & { hook: string | null; lastEventAt: number | null }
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
  title: string
  domains: string[]
  mailboxes: string[]
  stats: RouteStats
}

export interface RouteDomain {
  name: string
  route: number | null
  ses: 'verified' | 'pending' | 'missing' | null
  mailboxes: { address: string; route: number | null }[]
}

export interface RouteOverview {
  at: number | null
  writable: boolean | null
  since: number
  routes: RouteEntry[]
  direct: RouteStats
  domains: RouteDomain[]
  ses: { connected: boolean; region: string }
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
  roundtrip: RoundtripRun[]
  roundtripEnabled: boolean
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
  mailcow: string[]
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
  types: { type: ChannelType; title: string; fields: ChannelField[] }[]
  sent: { id: number; at: number; channel: string; title: string; ok: number; error: string | null }[]
}

export interface SettingsOverview {
  settings: PublicSettings
  sources: SourceStatus[]
  users: UserItem[]
  tokens: TokenItem[]
  audit: AuditItem[]
  storage: { bytes: number; messages: number; logs: number; scans: number }
}

export type QueueOverview = Snapshot<QueueItem[]> | { at: null; data: QueueItem[] }
export type QuarantineEntry = QuarantineItem & { message: number | null }
export type QuarantineOverview = Snapshot<QuarantineEntry[]> | { at: null; data: QuarantineEntry[] }

export type { FailureKind, ScanAction }
