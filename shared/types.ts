import type { FailureCategory, FailureKind } from './failures.ts'
import type { RecordEdit } from './records.ts'
import type { ServiceType } from './services.ts'
import type { SecretState } from './settings.ts'
import { type Language, type Text } from './speech.ts'
import type { Direction, ScanAction, Source, Status } from './status.ts'

export type Range = '1h' | '6h' | '24h' | '7d' | '30d' | '90d' | '1y'

export interface SourceStatus {
  id: string
  title: Text
  group: 'server' | 'rspamd' | 'sending' | 'dns' | 'services' | 'reports' | 'system'
  enabled: boolean
  running: boolean
  ok: boolean
  lastRunAt: number | null
  lastOkAt: number | null
  lastError: Text | null
  lastErrorAt: number | null
  note: Text | null
  durationMs: number | null
  nextAt: number | null
  failures: number
}

export interface SessionInfo {
  state: 'setup' | 'login' | 'ready'
  user: { id: number; name: string; role: 'admin' | 'viewer'; totp: boolean; language: Language | null } | null
  language: Language
  demo: boolean
  home: string | null
  version: string
}

export interface QueueRecipient {
  address: string
  reason: string | null
  category: FailureCategory | null
  provider: string
}

export interface QueueItem {
  id: string
  queue: string
  at: number
  size: number
  sender: string
  recipients: QueueRecipient[]
  message: number | null
}

export interface QuarantineItem {
  id: number
  qid: string
  subject: string
  virus: boolean
  score: number
  rcpt: string
  sender: string
  action: string
  at: number
  notified: boolean
}

export interface ContainerInfo {
  name: string
  state: string
  startedAt: number | null
  image: string
}

export interface HostInfo {
  version: string | null
  cores: number | null
  cpu: number | null
  memoryTotal: number | null
  memory: number | null
  uptime: number | null
  architecture: string | null
  disk: { device: string; total: number | null; used: number | null; percent: number } | null
}

export type MailServerKind = 'mailcow' | 'stalwart'

export type MailFeature =
  | 'aliases'
  | 'bans'
  | 'catch_all'
  | 'comments'
  | 'containers'
  | 'dkim_replace'
  | 'dkim_rotation'
  | 'hold'
  | 'host'
  | 'limits'
  | 'mailbox_details'
  | 'mta_sts'
  | 'protocols'
  | 'quarantine'
  | 'reports'
  | 'route_switch'
  | 'route_test'
  | 'rspamd'
  | 'tls_policy'

export interface MailServerInfo {
  kind: MailServerKind
  title: string
  configured: boolean
  writable: boolean | null
  features: readonly MailFeature[]
}

export interface DkimKey {
  selector: string
  length: string
  record: string
}

export interface MailDomain {
  name: string
  active: boolean
  mailboxes: number
  maxMailboxes: number
  aliases: number
  maxAliases: number
  bytes: number
  quota: number
  quotaLeft: number
  mailboxQuota: number
  defaultQuota: number
  messages: number
  route: number | null
  backup: boolean
  dkim: DkimKey[]
}

export type MailProtocol = 'imap' | 'pop3' | 'smtp' | 'sieve' | 'eas' | 'dav'

export interface Mailbox {
  address: string
  name: string
  domain: string
  active: boolean
  quota: number
  quotaMax: number
  used: number
  messages: number
  protocols: MailProtocol[]
  webmail: boolean
  forceTlsIn: boolean
  forceTlsOut: boolean
  forcePassword: boolean
  shared: boolean
  login: string
  route: number | null
  lastImap: number | null
  lastSmtp: number | null
  lastPop3: number | null
  lastSogo: number | null
  limit: { value: number; frame: string } | null
  limitInherited: boolean
  created: string | null
}

export interface MailAlias {
  id: number
  address: string
  domain: string
  goto: string[]
  target: 'forward' | 'discard' | 'spam' | 'ham'
  active: boolean
  catchAll: boolean
  senderAllowed: boolean
  comment: string
  group: string | null
}

export interface MailRoute {
  id: number
  host: string
  port: number
  user: string
  active: boolean
}

export interface BanInfo {
  banTime: number | null
  maxAttempts: number | null
  active: { network: string; until: string; leaving: boolean }[]
  permanent: string[]
}

export interface RspamdStat {
  version: string
  uptime: number
  scanned: number
  learned: number
  spam: number
  ham: number
  actions: Record<string, number>
  connections: number
  scanTimes: number[]
  bytes: number
  bayes: { symbol: string; revision: number; users: number; used: number }[]
  fuzzy: { name: string; count: number }[]
  thresholds: { action: string; value: number }[]
  readOnly: boolean
}

export interface RspamdError {
  at: number
  type: string
  module: string
  message: string
  pid: number
}

export interface ServiceAccount {
  name: Text | null
  plan: Text | null
  state: 'active' | 'sandbox' | 'review' | 'paused'
  quota: { used: number; limit: number | null; period: 'day' | 'rolling' | 'month'; resetAt: number | null } | null
  rate: number | null
  bounceRate: number | null
  complaintRate: number | null
  score: number | null
  measuredAt: number | null
}

export interface ServicePoint {
  ts: number
  sent: number
  bounced: number
  complaints: number
  rejected: number
}

export type RecordRole = 'dkim' | 'spf' | 'dmarc' | 'return_path' | 'verify' | 'tracking' | 'mx'

export interface ServiceRecord {
  role: RecordRole
  type: string
  name: string
  value: string
  ok: boolean | null
}

export interface ServiceDomain {
  id: string
  name: string
  state: 'verified' | 'pending' | 'failed'
  records: ServiceRecord[]
  returnPath: string | null
  score: number | null
  detail: Text | null
}

export interface ServiceSuppressed {
  id: string
  address: string
  reason: 'bounce' | 'complaint' | 'unsubscribe' | 'invalid' | 'block' | 'manual'
  at: number | null
  detail: string | null
  scope: string | null
}

export interface ServiceSet {
  name: string
  destinations: { name: string; enabled: boolean; events: string[]; target: string }[]
}

export interface ServiceItem {
  id: number
  type: ServiceType
  name: string
  enabled: boolean
  config: Record<string, string | { set: boolean }>
  intake: 'pull' | 'push' | 'queue' | 'none'
  live: boolean
  hook: string | null
  lastOkAt: number | null
  lastError: Text | null
  lastErrorAt: number | null
  lastEventAt: number | null
}

export type CheckState = 'ok' | 'warn' | 'fail' | 'info' | 'unknown'

export type RecordState = 'ok' | 'missing' | 'wrong' | 'advice'

export interface RecordCheck {
  type: string
  name: string
  state: RecordState
  live: string[]
  want: string | null
  edits: RecordEdit[]
  pending: number | null
}

export interface DomainCheck {
  id: 'mx' | 'spf' | 'dkim' | 'dmarc' | 'service' | 'mta_sts' | 'tls_rpt' | 'dane' | 'bimi' | 'autoconfig' | 'address' | 'caa'
  title: Text
  state: CheckState
  summary: Text
  notes: Text[]
  records: RecordCheck[]
  setup: 'dkim' | 'dkim_replace' | 'mta_sts' | null
}

export interface DomainReport {
  domain: string
  at: number
  checks: DomainCheck[]
  basis?: string
}

export interface ServerAddress {
  ip: string
  state: CheckState
  names: string[]
  summary: Text
}

export interface ServerReport {
  hostname: string
  at: number
  addresses: ServerAddress[]
  checks: DomainCheck[]
}

export interface DomainChange {
  domain: string
  at: number
  record: string
  before: string | null
  after: string | null
}

export interface ListingResult {
  list: string
  title: string
  state: 'clean' | 'listed' | 'refused' | 'error'
  code: string | null
  reason: Text | null
  url: string | null
}

export interface ListingTarget {
  target: string
  kind: 'ip' | 'domain'
  results: ListingResult[]
}

export interface ListingReport {
  at: number
  targets: ListingTarget[]
}

export interface ListingHistory {
  target: string
  list: string
  code: string
  reason: Text | null
  firstAt: number
  lastAt: number
  clearedAt: number | null
}

export interface Certificate {
  subject: string
  issuer: string
  names: string[]
  validFrom: number
  validTo: number
  fingerprint: string
  trusted: boolean
  problem: Text | null
}

export interface ProbeResult {
  id: string
  title: Text
  host: string
  port: number
  at: number
  ok: boolean
  offered: boolean
  latency: number | null
  banner: string | null
  error: Text | null
  tls: { protocol: string; cipher: string; certificate: Certificate } | null
}

export interface RoundtripRun {
  at: number
  ok: boolean
  sendMs: number | null
  deliverMs: number | null
  spf: string | null
  dkim: string | null
  dmarc: string | null
  error: Text | null
  ref: string
  fault: RoundtripFault | null
  spam: boolean
  lateMs: number | null
  control: boolean | null
}

export type RoundtripFault = 'send' | 'missing' | 'receive'

export interface RoundtripAccess {
  minutes: number
  seconds: number
  smtpHost: string
  smtpPort: number
  smtpSecure: boolean
  smtpUser: string
  from: string
  to: string
  imapHost: string
  imapPort: number
  imapSecure: boolean
  imapUser: string
  insecure: boolean
}

export interface RoundtripItem {
  id: number
  name: string
  enabled: boolean
  config: RoundtripAccess & { smtpPassword: SecretState; imapPassword: SecretState }
  last: RoundtripRun | null
}

export interface RoundtripWatch {
  id: number
  name: string
  enabled: boolean
  from: string
  to: string
  minutes: number
  seconds: number
  running: boolean
  nextAt: number | null
  route: Text | null
  runs: RoundtripRun[]
}

export interface FallbackConfig {
  target: number
  auto: boolean
  roundtrip: number | null
  control: number | null
  fails: number
  slow: boolean
  back: 'auto' | 'hand'
  goods: number
  minutes: number
}

export interface FallbackMove {
  at: number
  by: 'auto' | 'hand'
  actor: string
  reason: Text | null
  target: Text
  domains: string[]
  mailboxes: string[]
}

export interface FallbackStay {
  name: string
  reason: Text
}

export interface FallbackItem extends FallbackConfig {
  title: Text
  move: FallbackMove | null
  down: Text | null
  blocked: Text | null
  stays: FallbackStay[]
  problem: Text | null
  bad: number
  good: number
}

export interface Point {
  ts: number
  [series: string]: number
}

export interface DeliveryItem {
  id: number
  message: number
  source: Source
  direction: Direction
  status: Status
  at: number
  firstAt: number
  sender: string | null
  user: string | null
  rcpt: string
  origTo: string | null
  subject: string | null
  provider: string
  category: string | null
  kind: FailureKind | null
  code: number | null
  dsn: string | null
  response: string | null
  attempts: number
  delay: number | null
  score: number | null
  action: ScanAction | null
  size: number | null
  via: ServiceType | null
  complaintAt: number | null
  openedAt: number | null
  ackAt: number | null
  ackBy: string | null
}

export interface Page<T> {
  items: T[]
  next: string | null
  total: number | null
}

export interface MessageDetail {
  id: number
  source: Source
  direction: Direction
  status: Status
  qid: string | null
  via: ServiceType | null
  remoteId: string | null
  messageId: string | null
  sender: string | null
  fromHeader: string | null
  subject: string | null
  size: number | null
  service: string | null
  clientHost: string | null
  clientIp: string | null
  helo: string | null
  user: string | null
  tls: string | null
  firstAt: number
  lastAt: number
  closedAt: number | null
  parent: number | null
  notices: { id: number; at: number }[]
  deliveries: (DeliveryItem & {
    relay: { host: string | null; ip: string | null; port: number | null }
    tls: { protocol: string; cipher: string; trust: string } | null
    delays: [number, number, number, number] | null
  })[]
  events: { id: number; delivery: number | null; at: number; type: string; text: string | null; data: Record<string, unknown> | null }[]
  scan: ScanDetail | null
  logs: { at: number; program: string; message: string }[]
}

export interface ScanItem {
  id: number
  message: number | null
  at: number
  action: ScanAction
  score: number
  required: number | null
  sender: string | null
  rcpt: string | null
  ip: string | null
  user: string | null
  subject: string | null
  size: number | null
  duration: number | null
}

export interface ScanDetail extends ScanItem {
  messageId: string | null
  symbols: { name: string; score: number; options: string[]; description: string | null }[]
}

export interface Totals {
  sent: number
  delivered: number
  deferred: number
  bounced: number
  received: number
  rejected: number
  postponed: number
  internal: number
  avgDelay: number | null
}

export interface Lead {
  tone: 'ok' | 'wait' | 'fail'
  headline: Text
  detail: Text
}

export interface FlowLink {
  from: string
  to: string
  value: number
}

export interface ProviderStat {
  provider: string
  total: number
  delivered: number
  deferred: number
  bounced: number
  rate: number | null
  avgDelay: number | null
  topCategory: string | null
}

export interface CategoryStat {
  category: string
  count: number
}

export interface OverviewData {
  range: { from: number; to: number; step: number }
  lead: Lead
  totals: Totals
  previous: Totals
  series: Point[]
  ways: Point[]
  flow: FlowLink[]
  providers: ProviderStat[]
  failures: CategoryStat[]
  rejects: CategoryStat[]
  openBounces: number
  queue: { total: number; oldest: number | null } | null
  lastMessageAt: number | null
  incidents: IncidentItem[]
  sources: { server: MailServerInfo; rspamd: boolean; sending: { id: number; type: ServiceType; name: string }[] }
}

export type Severity = 'critical' | 'warning' | 'info'

export interface IncidentItem {
  id: number
  rule: string
  subject: string
  severity: Severity
  title: Text
  detail: Text
  link: string | null
  openedAt: number
  updatedAt: number
  resolvedAt: number | null
  ackAt: number | null
  ackBy: string | null
}

export interface RuleField {
  key: string
  label: Text
  unit: Text
  min: number
  max: number
  step: number
}

export interface RuleItem {
  type: string
  group: Text
  title: Text
  description: Text
  fields: RuleField[]
  enabled: boolean
  severity: Severity
  params: Record<string, number>
  channels: number[]
  mutedUntil: number | null
  open: number
}

export type ChannelType = 'discord' | 'telegram' | 'ntfy' | 'slack' | 'webhook' | 'email'

export interface ChannelField {
  key: string
  label: Text
  placeholder: string
  secret: boolean
  optional: boolean
}

export interface ChannelItem {
  id: number
  type: ChannelType
  name: string
  enabled: boolean
  digest: boolean
  config: Record<string, string | { set: boolean }>
  lastOkAt: number | null
  lastError: Text | null
  lastErrorAt: number | null
}

export interface DmarcSummary {
  domain: string
  reports: number
  messages: number
  aligned: number
  spf: number
  dkim: number
  rejected: number
  quarantined: number
  policy: string | null
}

export interface DmarcSource {
  ip: string
  host: string | null
  domain: string
  messages: number
  aligned: number
  spf: number
  dkim: number
  disposition: Record<string, number>
  own: boolean
  orgs: number
  lastAt: number
}

export interface DmarcReportItem {
  id: number
  org: string
  domain: string
  beginAt: number
  endAt: number
  messages: number
  aligned: number
}

export interface TlsReportItem {
  id: number
  org: string
  domain: string
  beginAt: number
  endAt: number
  policyType: string
  success: number
  failure: number
  failures: { type: string; count: number; host: string | null }[]
}

export interface LogLine {
  id: number
  at: number
  service: string
  program: string
  priority: string
  qid: string | null
  message: string
}

export interface AuditItem {
  id: number
  at: number
  actor: string
  action: Text
  detail: Text
  ip: string | null
}

export interface UserItem {
  id: number
  name: string
  role: 'admin' | 'viewer'
  totp: boolean
  createdAt: number
  lastLoginAt: number | null
}

export interface TokenItem {
  id: number
  name: string
  hint: string
  createdAt: number
  usedAt: number | null
}
