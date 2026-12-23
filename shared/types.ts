import type { FailureCategory, FailureKind } from './failures.ts'
import type { RecordEdit } from './records.ts'
import type { Direction, ScanAction, Source, Status } from './status.ts'

export type Range = '1h' | '6h' | '24h' | '7d' | '30d' | '90d' | '1y'

export interface SourceStatus {
  id: string
  title: string
  group: 'mailcow' | 'rspamd' | 'ses' | 'dns' | 'services' | 'reports' | 'system'
  enabled: boolean
  running: boolean
  ok: boolean
  lastRunAt: number | null
  lastOkAt: number | null
  lastError: string | null
  lastErrorAt: number | null
  note: string | null
  durationMs: number | null
  nextAt: number | null
  failures: number
}

export interface SessionInfo {
  state: 'setup' | 'login' | 'ready'
  user: { id: number; name: string; role: 'admin' | 'viewer'; totp: boolean } | null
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
  disk: { device: string; total: string; used: string; percent: number } | null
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
  dkim: { selector: string; length: string; record: string } | null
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

export interface SesAccount {
  region: string
  production: boolean
  sending: boolean
  enforcement: string
  max24h: number
  sent24h: number
  rate: number
  suppressed: string[]
  insights: boolean
  bounceRate: number | null
  complaintRate: number | null
  reputationAt: number | null
}

export interface SesPoint {
  ts: number
  attempts: number
  bounces: number
  complaints: number
  rejects: number
}

export interface SesIdentity {
  name: string
  type: string
  sending: boolean
  verified: boolean
  status: string
  dkim: { enabled: boolean; status: string; origin: string; length: string | null; tokens: string[]; zone: string }
  mailFrom: { domain: string; status: string } | null
  configurationSet: string | null
}

export interface SesConfigurationSet {
  name: string
  destinations: { name: string; enabled: boolean; events: string[]; target: string }[]
}

export interface SesSuppressed {
  address: string
  reason: 'BOUNCE' | 'COMPLAINT'
  at: number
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
  id: 'mx' | 'spf' | 'dkim' | 'dmarc' | 'mail_from' | 'mta_sts' | 'tls_rpt' | 'dane' | 'bimi' | 'autoconfig' | 'address' | 'caa'
  title: string
  state: CheckState
  summary: string
  notes: string[]
  record: string | null
  records: RecordCheck[]
  setup: 'dkim' | 'dkim_replace' | 'mta_sts' | null
}

export interface DomainReport {
  domain: string
  at: number
  checks: DomainCheck[]
}

export interface ServerAddress {
  ip: string
  state: CheckState
  names: string[]
  summary: string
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
  reason: string | null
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
  reason: string | null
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
  problem: string | null
}

export interface ProbeResult {
  id: string
  title: string
  host: string
  port: number
  at: number
  ok: boolean
  latency: number | null
  banner: string | null
  error: string | null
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
  error: string | null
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
  viaSes: boolean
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
  sesId: string | null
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
  headline: string
  detail: string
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
  flow: FlowLink[]
  providers: ProviderStat[]
  failures: CategoryStat[]
  rejects: CategoryStat[]
  openBounces: number
  queue: { total: number; oldest: number | null } | null
  lastMessageAt: number | null
  incidents: IncidentItem[]
  sources: { mailcow: boolean; rspamd: boolean; ses: boolean }
}

export type Severity = 'critical' | 'warning' | 'info'

export interface IncidentItem {
  id: number
  rule: string
  subject: string
  severity: Severity
  title: string
  detail: string
  link: string | null
  openedAt: number
  updatedAt: number
  resolvedAt: number | null
  ackAt: number | null
  ackBy: string | null
}

export interface RuleField {
  key: string
  label: string
  unit: string
  min: number
  max: number
  step: number
}

export interface RuleItem {
  type: string
  group: string
  title: string
  description: string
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
  label: string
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
  lastError: string | null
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
  action: string
  detail: string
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
