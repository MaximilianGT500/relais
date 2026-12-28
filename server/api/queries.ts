import type { FailureKind } from '../../shared/failures.ts'
import { addressOf } from '../../shared/roundtrips.ts'
import { routeTitle, serviceOfHost } from '../../shared/routes.ts'
import { splitWay, type ServiceType } from '../../shared/services.ts'
import { m } from '../../shared/speech.ts'
import { ACTION_ORDER, type Direction, type ScanAction, type Status } from '../../shared/status.ts'
import type {
  CategoryStat,
  DeliveryItem,
  DmarcReportItem,
  DmarcSource,
  DmarcSummary,
  DomainChange,
  DomainReport,
  IncidentItem,
  Lead,
  ListingHistory,
  LogLine,
  Mailbox,
  MailDomain,
  MailRoute,
  MessageDetail,
  OverviewData,
  Page,
  Point,
  ProbeResult,
  QuarantineItem,
  QueueItem,
  Range,
  RoundtripWatch,
  ScanDetail,
  ScanItem,
  TlsReportItem,
} from '../../shared/types.ts'
import type {
  BounceSummary,
  DmarcOverview,
  DomainOverview,
  HourCell,
  LoginFailures,
  MailboxOverview,
  ProviderDetail,
  QuarantineOverview,
  RouteDomain,
  RouteOverview,
  RouteStats,
  RspamdOverview,
  ServiceOverview,
} from '../../shared/views.ts'
import { toIncident } from '../alerts/engine.ts'
import type { Context } from '../context.ts'
import type { Db, Params } from '../db/index.ts'
import type { DeliveryRow, MessageRow } from '../ingest/ledger.ts'
import type { SymbolEntry } from '../ingest/rspamd.ts'
import { mailAddresses, mailHostname } from '../sources/jobs-checks.ts'
import { ownDomains, serverInfo } from '../mail/directory.ts'
import type { SymbolInfo } from '../sources/rspamd.ts'
import {
  boundsOf,
  failureCategories,
  fillSeries,
  flow,
  providerStats,
  rejectReasons,
  totals,
  trafficSeries,
  waySeries,
  type Bounds,
} from '../stats.ts'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const COUNT_LIMIT = 10_000

export interface DeliveryFilter {
  range: Range
  q?: string
  rcpt?: string
  status?: string[]
  direction?: string[]
  provider?: string
  category?: string
  kind?: string
  via?: string
  open?: boolean
  complaint?: boolean
  cursor?: string
  limit?: number
}

type JoinedRow = DeliveryRow & Pick<MessageRow, 'sender' | 'login' | 'subject' | 'size' | 'score' | 'action'>

export const like = (value: string) => `%${value.replace(/[\\%_]/g, (char) => `\\${char}`)}%`
const matches = (db: Db, column: string) => `${column} ${db.like} :like ESCAPE '\\'`

function toDelivery(row: JoinedRow): DeliveryItem {
  return {
    id: row.id,
    message: row.message,
    source: row.source,
    direction: row.direction,
    status: row.status,
    at: row.last_at,
    firstAt: row.first_at,
    sender: row.sender,
    user: row.login,
    rcpt: row.rcpt,
    origTo: row.orig_to,
    subject: row.subject,
    provider: row.provider,
    category: row.category,
    kind: row.kind as FailureKind | null,
    code: row.code,
    dsn: row.dsn,
    response: row.response,
    attempts: row.attempts,
    delay: row.delay,
    score: row.score,
    action: row.action as ScanAction | null,
    size: row.size,
    via: row.via,
    complaintAt: row.complaint_at,
    openedAt: row.opened_at,
    ackAt: row.ack_at,
    ackBy: row.ack_by,
  }
}

function whereDeliveries(db: Db, filter: DeliveryFilter, bounds: Bounds): { sql: string; params: Record<string, string | number> } {
  const parts = ['d.last_at >= :from']
  const params: Record<string, string | number> = { from: bounds.from }
  const inList = (column: string, values: string[], prefix: string) => {
    values.forEach((value, index) => (params[`${prefix}${index}`] = value))
    parts.push(`${column} IN (${values.map((_, index) => `:${prefix}${index}`).join(', ')})`)
  }
  if (filter.status?.length) inList('d.status', filter.status, 'status')
  if (filter.direction?.length) inList('d.direction', filter.direction, 'direction')
  else parts.push("d.direction <> 'system'")
  if (filter.rcpt) {
    parts.push('d.rcpt = :rcpt')
    params.rcpt = filter.rcpt
  }
  if (filter.provider) {
    parts.push('d.provider = :provider')
    params.provider = filter.provider
  }
  if (filter.category) {
    parts.push('d.category = :category')
    params.category = filter.category
  }
  if (filter.kind) {
    parts.push('d.kind = :kind')
    params.kind = filter.kind
  }
  if (filter.via === 'direct') parts.push('d.via IS NULL')
  else if (filter.via) {
    const { type, passage } = splitWay(filter.via)
    parts.push('d.via = :via')
    params.via = type
    if (passage) parts.push(passage === 'server' ? "d.source = 'server'" : "d.source <> 'server'")
  }
  if (filter.open) parts.push('d.ack_at IS NULL')
  if (filter.complaint) parts.push('d.complaint_at IS NOT NULL')
  const q = filter.q?.trim()
  if (q) {
    const text = ['d.rcpt', 'd.orig_to', 'm.sender', 'm.login', 'm.subject', 'm.message_id', 'd.relay_host', 'd.response']
    const exact = ['m.qid', 'm.client_ip', 'd.relay_ip']
    parts.push(`(${[...text.map((column) => matches(db, column)), ...exact.map((column) => `${column} = :exact`)].join(' OR ')})`)
    params.like = like(q)
    params.exact = q
  }
  return { sql: parts.join(' AND '), params }
}

export async function listDeliveries(db: Db, filter: DeliveryFilter): Promise<Page<DeliveryItem>> {
  const bounds = boundsOf(filter.range)
  const { sql, params } = whereDeliveries(db, filter, bounds)
  const limit = Math.min(filter.limit ?? 100, 1000)
  const [at, id] = (filter.cursor ?? '').split('-').map(Number)
  const paged = filter.cursor && Number.isFinite(at) && Number.isFinite(id)
  const rows = await db.all<JoinedRow>(
    `SELECT d.*, m.sender, m.login, m.subject, m.size, m.score, m.action FROM deliveries d JOIN messages m ON m.id = d.message
     WHERE ${sql}${paged ? ' AND (d.last_at < :at OR (d.last_at = :at AND d.id < :id))' : ''} ORDER BY d.last_at DESC, d.id DESC LIMIT :limit`,
    { ...params, limit: limit + 1, ...(paged ? { at: at!, id: id! } : {}) },
  )
  const items = rows.slice(0, limit).map(toDelivery)
  const last = items.at(-1)
  const total = paged
    ? null
    : ((await db.value<number>(
        `SELECT count(*) FROM (SELECT 1 FROM deliveries d JOIN messages m ON m.id = d.message WHERE ${sql} LIMIT ${COUNT_LIMIT}) AS hits`,
        params,
      )) ?? 0)
  return { items, next: rows.length > limit && last ? `${last.at}-${last.id}` : null, total }
}

export async function deliveryById(db: Db, id: number): Promise<DeliveryItem | null> {
  const row = await db.get<JoinedRow>(
    'SELECT d.*, m.sender, m.login, m.subject, m.size, m.score, m.action FROM deliveries d JOIN messages m ON m.id = d.message WHERE d.id = ?',
    [id],
  )
  return row ? toDelivery(row) : null
}

function describeSymbols(ctx: Context): Map<string, string | null> {
  return new Map((ctx.snapshots.data<SymbolInfo[]>('rspamd.symbols') ?? []).map((symbol) => [symbol.name, symbol.description]))
}

interface ScanRow {
  id: number
  message: number | null
  message_id: string | null
  at: number
  action: ScanAction
  score: number
  required: number | null
  sender: string | null
  rcpt: string | null
  ip: string | null
  login: string | null
  subject: string | null
  size: number | null
  duration: number | null
  symbols: string
}

const toScan = (row: ScanRow): ScanItem => ({
  id: row.id,
  message: row.message,
  at: row.at,
  action: row.action,
  score: row.score,
  required: row.required,
  sender: row.sender,
  rcpt: row.rcpt,
  ip: row.ip,
  user: row.login,
  subject: row.subject,
  size: row.size,
  duration: row.duration,
})

export async function scanDetail(ctx: Context, id: number): Promise<ScanDetail | null> {
  const row = await ctx.db.get<ScanRow>('SELECT * FROM scans WHERE id = ?', [id])
  if (!row) return null
  const descriptions = describeSymbols(ctx)
  return {
    ...toScan(row),
    messageId: row.message_id,
    symbols: (JSON.parse(row.symbols) as SymbolEntry[]).map(([name, score, options]) => ({
      name,
      score,
      options: options ?? [],
      description: descriptions.get(name) ?? null,
    })),
  }
}

export async function messageDetail(ctx: Context, id: number): Promise<MessageDetail | null> {
  const { db } = ctx
  const row = await db.get<MessageRow>('SELECT * FROM messages WHERE id = ?', [id])
  if (!row) return null
  const deliveries = await db.all<DeliveryRow>('SELECT * FROM deliveries WHERE message = ? ORDER BY id', [id])
  const events = await db.all<{ id: number; delivery: number | null; at: number; type: string; text: string | null; data: string | null }>(
    'SELECT id, delivery, at, type, text, data FROM events WHERE message = ? ORDER BY at, id LIMIT 500',
    [id],
  )
  const logs = row.qid
    ? await db.all<{ at: number; program: string; message: string }>(
        'SELECT at, program, message FROM logs WHERE qid = ? AND at BETWEEN ? AND ? ORDER BY id LIMIT 500',
        [row.qid, row.first_at - 5000, (row.closed_at ?? row.last_at) + 60_000],
      )
    : []
  return {
    id: row.id,
    source: row.source,
    direction: row.direction,
    status: row.status,
    qid: row.qid,
    via: row.via,
    remoteId: row.remote_id,
    messageId: row.message_id,
    sender: row.sender,
    fromHeader: row.from_header,
    subject: row.subject,
    size: row.size,
    service: row.service,
    clientHost: row.client_host,
    clientIp: row.client_ip,
    helo: row.helo,
    user: row.login,
    tls: row.tls,
    firstAt: row.first_at,
    lastAt: row.last_at,
    closedAt: row.closed_at,
    parent: row.parent,
    notices: await db.all<{ id: number; at: number }>('SELECT id, first_at AS at FROM messages WHERE parent = ? ORDER BY first_at', [id]),
    deliveries: deliveries.map((delivery) => ({
      ...toDelivery({
        ...delivery,
        sender: row.sender,
        login: row.login,
        subject: row.subject,
        size: row.size,
        score: row.score,
        action: row.action,
      }),
      relay: { host: delivery.relay_host, ip: delivery.relay_ip, port: delivery.relay_port },
      tls: delivery.tls_protocol
        ? { protocol: delivery.tls_protocol, cipher: delivery.tls_cipher ?? '', trust: delivery.tls_trust ?? '' }
        : null,
      delays: delivery.delay_a === null ? null : [delivery.delay_a, delivery.delay_b ?? 0, delivery.delay_c ?? 0, delivery.delay_d ?? 0],
    })),
    events: events.map((event) => ({ ...event, data: event.data ? (JSON.parse(event.data) as Record<string, unknown>) : null })),
    scan: row.scan ? await scanDetail(ctx, row.scan) : null,
    logs,
  }
}

export async function openIncidents(db: Db): Promise<IncidentItem[]> {
  return (
    await db.all<Parameters<typeof toIncident>[0]>(
      `SELECT * FROM incidents WHERE resolved_at IS NULL
       ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END, opened_at DESC`,
    )
  ).map(toIncident)
}

export async function countOpenBounces(db: Db, since: number): Promise<number> {
  return (
    (await db.value<number>(
      "SELECT count(*) FROM deliveries WHERE status IN ('bounced', 'expired') AND ack_at IS NULL AND direction IN ('out', 'forward') AND last_at >= ?",
      [since],
    )) ?? 0
  )
}

function leadOf(ctx: Context, incidents: IncidentItem[], openBounces: number, lastMessageAt: number | null): Lead {
  const status = ctx.scheduler.status().filter((source) => source.enabled)
  const configured = ctx.clients()
  if (!configured.mail.configured && !ctx.services.connected) {
    return {
      tone: 'wait',
      headline: m`Noch keine Daten.`,
      detail: m`Verbinde deinen Mailserver, dann geht es los.`,
    }
  }
  const critical = incidents.filter((incident) => incident.severity === 'critical' && incident.ackAt === null)
  const warnings = incidents.filter((incident) => incident.severity === 'warning' && incident.ackAt === null)
  const down = status.filter((source) => !source.ok && source.group !== 'system')
  const names = [
    configured.mail.configured ? configured.mail.title : null,
    configured.rspamd.configured ? 'Rspamd' : null,
    ...ctx.services.active().map((service) => service.name),
  ].filter((name) => name !== null)
  const health =
    down.length === 1
      ? m`Eine Datenquelle antwortet nicht.`
      : down.length > 1
        ? m`${down.length} Datenquellen antworten nicht.`
        : names.length === 1
          ? m`${names[0]} antwortet.`
          : m`${{ list: names, and: true }} antworten.`
  const detail = lastMessageAt ? health : m`${health} Bisher kam noch keine Nachricht vorbei.`
  if (critical.length > 0)
    return {
      tone: 'fail',
      headline: critical.length === 1 ? m`${critical[0]!.title}.` : m`${critical.length} Probleme brauchen dich.`,
      detail,
    }
  if (warnings.length > 0)
    return {
      tone: 'wait',
      headline: warnings.length === 1 ? m`${warnings[0]!.title}.` : m`Zustellung läuft, ${warnings.length} Hinweise sind offen.`,
      detail,
    }
  if (openBounces > 0)
    return {
      tone: 'wait',
      headline: openBounces === 1 ? m`Zustellung läuft, ein Bounce ist neu.` : m`Zustellung läuft, ${openBounces} Bounces sind neu.`,
      detail,
    }
  return { tone: 'ok', headline: m`Alles wird zugestellt.`, detail }
}

export async function unconnectedServices(ctx: Context): Promise<ServiceType[]> {
  const used = await ctx.db.all<{ via: ServiceType }>('SELECT DISTINCT via FROM deliveries WHERE via IS NOT NULL AND last_at >= ?', [
    Date.now() - 7 * DAY,
  ])
  const routes = (ctx.snapshots.data<MailRoute[]>('routes') ?? []).filter((route) => route.active).map((route) => serviceOfHost(route.host))
  const connected = new Set(ctx.services.active().map((service) => service.type))
  return [...new Set([...used.map((row) => row.via), ...routes])].filter((type) => type !== null && !connected.has(type)) as ServiceType[]
}

export async function overview(ctx: Context, range: Range): Promise<OverviewData> {
  const { db } = ctx
  const bounds = boundsOf(range)
  const length = bounds.to - bounds.from
  const incidents = await openIncidents(db)
  const openBounces = await countOpenBounces(db, Date.now() - 30 * DAY)
  const lastMessageAt = (await db.value<number | null>("SELECT max(last_at) FROM deliveries WHERE direction <> 'system'")) ?? null
  const queue = ctx.snapshots.data<QueueItem[]>('queue')
  const clients = ctx.clients()
  return {
    range: bounds,
    lead: leadOf(ctx, incidents, openBounces, lastMessageAt),
    totals: await totals(db, bounds.from, bounds.to),
    previous: await totals(db, bounds.from - length, bounds.from),
    series: await trafficSeries(db, bounds),
    ways: await waySeries(db, bounds),
    flow: await flow(db, bounds.from, bounds.to),
    providers: await providerStats(db, bounds.from, bounds.to),
    failures: await failureCategories(db, bounds.from, bounds.to),
    rejects: await rejectReasons(db, bounds.from, bounds.to),
    openBounces,
    queue: queue ? { total: queue.length, oldest: queue[0]?.at ?? null } : null,
    lastMessageAt,
    incidents,
    sources: {
      server: serverInfo(ctx),
      rspamd: clients.rspamd.configured,
      sending: ctx.services.active().map(({ id, type, name }) => ({ id, type, name })),
    },
  }
}

export async function bounceSummary(db: Db, range: Range): Promise<BounceSummary> {
  const bounds = boundsOf(range)
  const rows = await db.all<{ ts: number; name: string; value: number }>(
    `SELECT last_at AS ts, coalesce(kind, 'soft') AS name, count(*) AS value FROM deliveries
     WHERE last_at >= ? AND status IN ('bounced', 'expired') AND direction IN ('out', 'forward') GROUP BY 1, 2`,
    [bounds.from],
  )
  const group = (column: string, limit: number) =>
    db.all<{ key: string; count: number; open: number }>(
      `SELECT ${column} AS key, count(*) AS count, count(*) FILTER (WHERE ack_at IS NULL) AS open FROM deliveries
       WHERE last_at >= ? AND status IN ('bounced', 'expired') AND direction IN ('out', 'forward') GROUP BY 1 ORDER BY count DESC LIMIT ?`,
      [bounds.from, limit],
    )
  const sums = await totals(db, bounds.from, bounds.to)
  const before = await totals(db, bounds.from - (bounds.to - bounds.from), bounds.from)
  const complaints = (await db.value<number>('SELECT count(*) FROM deliveries WHERE complaint_at >= ?', [bounds.from])) ?? 0
  return {
    range: bounds,
    totals: sums,
    previous: before,
    complaints,
    series: fillSeries(bounds, ['hard', 'block', 'soft'], rows),
    categories: await group('category', 20),
    providers: await group('provider', 12),
    recipients: (await group('rcpt', 10)).filter((row) => row.count > 1),
    senders: await db.all<{ key: string; count: number; open: number }>(
      `SELECT coalesce(m.login, m.sender, '') AS key, count(*) AS count, count(*) FILTER (WHERE d.ack_at IS NULL) AS open FROM deliveries d JOIN messages m ON m.id = d.message
       WHERE d.last_at >= ? AND d.status IN ('bounced', 'expired') AND d.direction IN ('out', 'forward') GROUP BY 1 ORDER BY count DESC LIMIT 10`,
      [bounds.from],
    ),
  }
}

function quantile(sorted: number[], share: number): number | null {
  if (sorted.length === 0) return null
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))]!
}

function weekdayHours(rows: { ts: number; total: number; bounced: number }[]): HourCell[] {
  const cells = new Map<number, HourCell>()
  for (const row of rows) {
    const time = new Date(row.ts)
    const [day, hour] = [time.getDay(), time.getHours()]
    const cell = cells.get(day * 24 + hour) ?? { day, hour, total: 0, bounced: 0 }
    cell.total += row.total
    cell.bounced += row.bounced
    cells.set(day * 24 + hour, cell)
  }
  return [...cells.values()]
}

export async function providerDetail(db: Db, range: Range): Promise<ProviderDetail> {
  const bounds = boundsOf(range)
  const stats = await providerStats(db, bounds.from, bounds.to)
  const delays = new Map<string, number[]>()
  for (const row of await db.all<{ provider: string; delay: number }>(
    "SELECT provider, delay FROM deliveries WHERE last_at >= ? AND status = 'delivered' AND direction IN ('out', 'forward') AND delay IS NOT NULL ORDER BY delay LIMIT 100000",
    [bounds.from],
  )) {
    const list = delays.get(row.provider)
    if (list) list.push(row.delay)
    else delays.set(row.provider, [row.delay])
  }
  const secure = new Map(
    (
      await db.all<{ provider: string; share: number }>(
        `SELECT provider, avg(CASE WHEN tls_protocol IS NULL THEN 0.0 ELSE 1.0 END) AS share FROM deliveries
         WHERE last_at >= ? AND status = 'delivered' AND direction IN ('out', 'forward') AND source = 'server' AND via IS NULL GROUP BY provider`,
        [bounds.from],
      )
    ).map((row) => [row.provider, row.share]),
  )
  const causes = await db.all<{ provider: string; category: string; count: number }>(
    `SELECT provider, category, sum(n) AS count FROM stats
     WHERE ts >= ? AND ts < ? AND direction IN ('out', 'forward') AND status IN ('bounced', 'expired', 'deferred') AND category <> '' GROUP BY 1, 2 HAVING sum(n) > 0 ORDER BY count DESC`,
    [bounds.from, bounds.to],
  )
  const rows = await db.all<{ ts: number; provider: string; delivered: number; bounced: number }>(
    `SELECT ts, provider, sum(CASE WHEN status IN ('delivered', 'relayed') THEN n ELSE 0 END) AS delivered, sum(CASE WHEN status IN ('bounced', 'expired') THEN n ELSE 0 END) AS bounced
     FROM stats WHERE ts >= ? AND ts < ? AND direction IN ('out', 'forward') GROUP BY 1, 2`,
    [bounds.from, bounds.to],
  )
  const hourly = await db.all<{ ts: number; total: number; bounced: number }>(
    `SELECT ts - ts % ${HOUR} AS ts, sum(n) AS total, sum(CASE WHEN status IN ('bounced', 'expired') THEN n ELSE 0 END) AS bounced
     FROM stats WHERE ts >= ? AND ts < ? AND direction IN ('out', 'forward') AND status NOT IN ('rejected', 'postponed') GROUP BY 1`,
    [Math.min(bounds.from, bounds.to - 7 * DAY), bounds.to],
  )
  return {
    range: bounds,
    hours: weekdayHours(hourly),
    providers: stats.map((stat) => {
      const own = rows.filter((row) => row.provider === stat.provider)
      const series = fillSeries(
        bounds,
        ['delivered', 'bounced'],
        own.flatMap((row) => [
          { ts: row.ts, name: 'delivered', value: row.delivered },
          { ts: row.ts, name: 'bounced', value: row.bounced },
        ]),
      )
      return {
        ...stat,
        median: quantile(delays.get(stat.provider) ?? [], 0.5),
        slow: quantile(delays.get(stat.provider) ?? [], 0.95),
        tls: secure.get(stat.provider) ?? null,
        causes: causes
          .filter((cause) => cause.provider === stat.provider)
          .map(({ category, count }): CategoryStat => ({ category, count })),
        series,
      }
    }),
  }
}

function clampScores(rows: { bucket: number; count: number }[]): { bucket: number; count: number }[] {
  const sums = new Map<number, number>()
  for (const row of rows) {
    const bucket = Math.max(-15, Math.min(30, row.bucket))
    sums.set(bucket, (sums.get(bucket) ?? 0) + row.count)
  }
  return [...sums].map(([bucket, count]) => ({ bucket, count })).sort((a, b) => a.bucket - b.bucket)
}

export async function rspamdOverview(ctx: Context, range: Range): Promise<RspamdOverview> {
  const { db, snapshots, gauges } = ctx
  const bounds = boundsOf(range)
  const rows = await db.all<{ ts: number; name: string; value: number }>(
    'SELECT ts, action AS name, sum(n) AS value FROM scan_stats WHERE ts >= ? AND ts < ? GROUP BY 1, 2',
    [bounds.from, bounds.to],
  )
  const actions = await db.all<{ action: string; count: number; outbound: number; score: number; duration: number }>(
    `SELECT action, sum(n) AS count, sum(CASE WHEN outbound = 1 THEN n ELSE 0 END) AS outbound, sum(score_sum) AS score, sum(duration_sum) AS duration
     FROM scan_stats WHERE ts >= ? AND ts < ? GROUP BY action`,
    [bounds.from, bounds.to],
  )
  const symbols = await db.all<{ symbol: string; count: number; score: number; spam: number }>(
    `SELECT symbol, sum(n) AS count, sum(score_sum) AS score, sum(spam) AS spam FROM symbol_stats WHERE ts >= ? AND ts < ?
     GROUP BY symbol ORDER BY abs(sum(score_sum)) DESC LIMIT 400`,
    [Math.floor(bounds.from / HOUR) * HOUR, bounds.to],
  )
  const scores = await db.all<{ bucket: number; count: number }>(
    'SELECT CAST(floor(score) AS INTEGER) AS bucket, count(*) AS count FROM scans WHERE at >= ? AND login IS NULL GROUP BY 1',
    [bounds.from],
  )
  const info = new Map((snapshots.data<SymbolInfo[]>('rspamd.symbols') ?? []).map((symbol) => [symbol.name, symbol]))
  return {
    range: bounds,
    stat: snapshots.get('rspamd.stat'),
    series: fillSeries(bounds, ACTION_ORDER, rows),
    actions,
    scores: clampScores(scores),
    symbols: symbols.map((row) => ({
      ...row,
      group: info.get(row.symbol)?.group ?? null,
      weight: info.get(row.symbol)?.weight ?? null,
      description: info.get(row.symbol)?.description ?? null,
    })),
    senders: await db.all<{ key: string; count: number; score: number }>(
      `SELECT sender_domain AS key, count(*) AS count, avg(score) AS score FROM scans
       WHERE at >= ? AND login IS NULL AND action IN ('reject', 'add header', 'rewrite subject') AND sender_domain IS NOT NULL GROUP BY 1 ORDER BY count DESC LIMIT 10`,
      [bounds.from],
    ),
    networks: await db.all<{ key: string; count: number; score: number }>(
      `SELECT ip AS key, count(*) AS count, avg(score) AS score FROM scans
       WHERE at >= ? AND login IS NULL AND ip IS NOT NULL AND action IN ('reject', 'add header', 'rewrite subject') GROUP BY 1 ORDER BY count DESC LIMIT 10`,
      [bounds.from],
    ),
    scanTime: await gauges.series('rspamd.scan_time', '', bounds.from, bounds.to, bounds.step),
    errors: snapshots.get('rspamd.errors'),
    direct: ctx.clients().rspamd.direct,
  }
}

export async function listScans(
  db: Db,
  filter: { range: Range; q?: string; action?: string; outbound?: boolean; symbol?: string; cursor?: string; limit?: number },
): Promise<Page<ScanItem>> {
  const bounds = boundsOf(filter.range)
  const parts = ['at >= :from']
  const params: Record<string, string | number> = { from: bounds.from }
  if (filter.action) {
    parts.push('action = :action')
    params.action = filter.action
  }
  if (filter.outbound !== undefined) parts.push(filter.outbound ? 'login IS NOT NULL' : 'login IS NULL')
  if (filter.symbol) {
    parts.push("symbols LIKE :symbol ESCAPE '\\'")
    params.symbol = `%["${filter.symbol.replace(/[\\%_]/g, (char) => `\\${char}`)}",%`
  }
  if (filter.q?.trim()) {
    const text = ['sender', 'rcpt', 'subject', 'login', 'message_id'].map((column) => matches(db, column))
    parts.push(`(${[...text, 'ip = :exact'].join(' OR ')})`)
    params.like = like(filter.q.trim())
    params.exact = filter.q.trim()
  }
  const where = parts.join(' AND ')
  const limit = Math.min(filter.limit ?? 100, 500)
  const [at, id] = (filter.cursor ?? '').split('-').map(Number)
  const paged = filter.cursor && Number.isFinite(at) && Number.isFinite(id)
  const rows = await db.all<ScanRow>(
    `SELECT * FROM scans WHERE ${where}${paged ? ' AND (at < :at OR (at = :at AND id < :id))' : ''} ORDER BY at DESC, id DESC LIMIT :limit`,
    { ...params, limit: limit + 1, ...(paged ? { at: at!, id: id! } : {}) },
  )
  const items = rows.slice(0, limit).map(toScan)
  const last = items.at(-1)
  const total = paged
    ? null
    : ((await db.value<number>(`SELECT count(*) FROM (SELECT 1 FROM scans WHERE ${where} LIMIT ${COUNT_LIMIT}) AS hits`, params)) ?? 0)
  return { items, next: rows.length > limit && last ? `${last.at}-${last.id}` : null, total }
}

export async function quarantineOverview(ctx: Context): Promise<QuarantineOverview> {
  const snapshot = ctx.snapshots.get<QuarantineItem[]>('quarantine')
  if (!snapshot) return { at: null, data: [] }
  const messages = new Map<string, number>()
  for (let start = 0; start < snapshot.data.length; start += 500) {
    const part = snapshot.data.slice(start, start + 500).map((item) => item.qid)
    const rows = await ctx.db.all<{ id: number; qid: string }>(
      `SELECT id, qid FROM messages WHERE qid IN (${part.map(() => '?').join(', ')}) ORDER BY id`,
      part,
    )
    for (const row of rows) messages.set(row.qid, row.id)
  }
  return { at: snapshot.at, data: snapshot.data.map((item) => ({ ...item, message: messages.get(item.qid) ?? null })) }
}

export async function mailboxOverview(ctx: Context): Promise<MailboxOverview> {
  const since = Date.now() - DAY
  const sent = new Map(
    (
      await ctx.db.all<{ login: string; n: number; failed: number }>(
        `SELECT m.login AS login, count(*) AS n, count(*) FILTER (WHERE d.status IN ('bounced', 'expired')) AS failed
         FROM messages m JOIN deliveries d ON d.message = m.id WHERE m.first_at >= ? AND m.login IS NOT NULL GROUP BY m.login`,
        [since],
      )
    ).map((row) => [row.login, row]),
  )
  const received = new Map(
    (
      await ctx.db.all<{ rcpt: string; n: number }>(
        "SELECT rcpt, count(*) AS n FROM deliveries WHERE last_at >= ? AND direction IN ('in', 'internal') AND status = 'delivered' GROUP BY rcpt",
        [since],
      )
    ).map((row) => [row.rcpt, row.n]),
  )
  const attacks = new Map(
    (
      await ctx.db.all<{ login: string; n: number }>(
        'SELECT login, count(*) AS n FROM auth_failures WHERE at >= ? AND login IS NOT NULL GROUP BY login',
        [since],
      )
    ).map((row) => [row.login, row.n]),
  )
  const snapshot = ctx.snapshots.get<Mailbox[]>('mailboxes')
  return {
    at: snapshot?.at ?? null,
    writable: ctx.snapshots.data<boolean>('server.writable'),
    domains: ctx.snapshots.data('domains') ?? [],
    mailboxes: (snapshot?.data ?? []).map((mailbox) => ({
      ...mailbox,
      sent24h: sent.get(mailbox.address)?.n ?? 0,
      failed24h: sent.get(mailbox.address)?.failed ?? 0,
      received24h: received.get(mailbox.address) ?? 0,
      attacks24h: attacks.get(mailbox.address) ?? 0,
    })),
    aliases: ctx.snapshots.data('aliases') ?? [],
    routes: ctx.snapshots.data('routes') ?? [],
    password: ctx.snapshots.data('server.policy'),
  }
}

export async function domainOverview(ctx: Context): Promise<DomainOverview> {
  const domains = ownDomains(ctx)
  return {
    server: ctx.snapshots.data('server'),
    domains: domains.map((domain) => ctx.snapshots.data<DomainReport>(`domain.${domain}`) ?? { domain, at: 0, checks: [] }),
    changes: await ctx.db.all<DomainChange>('SELECT domain, at, record, before, after FROM domain_changes ORDER BY at DESC LIMIT 100'),
    hosting: ctx.dns.hosting([...new Set([...domains, mailHostname(ctx)].filter(Boolean))]),
    edits: await ctx.dns.edits(100),
    hosted: (ctx.snapshots.data<MailDomain[]>('domains') ?? []).map((domain) => domain.name),
    writable: ctx.snapshots.data<boolean>('server.writable'),
  }
}

export async function routeOverview(ctx: Context): Promise<RouteOverview> {
  const since = Date.now() - 7 * DAY
  const snapshot = ctx.snapshots.get<MailRoute[]>('routes')
  const domains = ctx.snapshots.data<MailDomain[]>('domains') ?? []
  const mailboxes = ctx.snapshots.data<Mailbox[]>('mailboxes') ?? []
  const count = async (where: string, params: (string | number)[]): Promise<RouteStats> => {
    const row = await ctx.db.get<{ sent: number; delivered: number; deferred: number; bounced: number; lastAt: number | null }>(
      `SELECT count(*) AS sent, count(*) FILTER (WHERE status IN ('delivered', 'relayed')) AS delivered,
         count(*) FILTER (WHERE status = 'deferred') AS deferred, count(*) FILTER (WHERE status IN ('bounced', 'expired')) AS bounced, max(last_at) AS "lastAt" FROM deliveries WHERE ${where}`,
      params,
    )
    return row ?? { sent: 0, delivered: 0, deferred: 0, bounced: 0, lastAt: null }
  }
  const routes = await Promise.all(
    (snapshot?.data ?? []).map(async (route) => ({
      ...route,
      title: routeTitle(route.host),
      domains: domains.filter((domain) => domain.route === route.id).map((domain) => domain.name),
      mailboxes: mailboxes.filter((mailbox) => mailbox.route === route.id).map((mailbox) => mailbox.address),
      fallback: ctx.fallbacks.item(route.id),
      stats: await count(`relay_host = ? AND last_at >= ? AND direction = 'out'`, [route.host, since]),
    })),
  )
  const hosts = [...new Set(routes.map((route) => route.host))]
  const standing = (domain: string): RouteDomain['standing'] =>
    routes.flatMap((route) => {
      const found = ctx.services.standing(route.host, domain)
      return found ? [{ route: route.id, service: found.service.id, title: found.service.name, state: found.state }] : []
    })
  return {
    at: snapshot?.at ?? null,
    writable: ctx.snapshots.data<boolean>('server.writable'),
    since,
    routes,
    direct: await count(
      `source = 'server' AND last_at >= ? AND direction = 'out' AND relay_host IS NOT NULL${hosts.length > 0 ? ` AND relay_host NOT IN (${hosts.map(() => '?').join(', ')})` : ''}`,
      [since, ...hosts],
    ),
    domains: domains.map((domain) => ({
      name: domain.name,
      route: domain.route,
      standing: standing(domain.name),
      mailboxes: mailboxes
        .filter((mailbox) => mailbox.domain === domain.name)
        .map((mailbox) => ({ address: mailbox.address, route: mailbox.route })),
    })),
    stored: ctx.services
      .active()
      .filter((service) => service.driver.smtpLogin)
      .map(({ id, type, name, config }) => ({ id, type, name, region: config.region || null })),
    roundtrips: ctx.roundtrips
      .all()
      .map(({ id, name, enabled, config }) => ({ id, name, enabled, from: addressOf(config.from), to: addressOf(config.to) })),
  }
}

export async function loginFailures(db: Db, range: Range): Promise<LoginFailures> {
  const bounds = boundsOf(range)
  const rows = await db.all<{ ts: number; name: string; value: number }>(
    "SELECT at AS ts, 'failed' AS name, count(*) AS value FROM auth_failures WHERE at >= ? GROUP BY 1",
    [bounds.from],
  )
  const top = (column: string, other: string) =>
    db.all<{ key: string; count: number; spread: number; lastAt: number }>(
      `SELECT ${column} AS key, count(*) AS count, count(DISTINCT ${other}) AS spread, max(at) AS "lastAt" FROM auth_failures WHERE at >= ? AND ${column} IS NOT NULL AND ${column} <> '' GROUP BY 1 ORDER BY count DESC LIMIT 15`,
      [bounds.from],
    )
  return {
    range: bounds,
    total: rows.reduce((sum, row) => sum + row.value, 0),
    series: fillSeries(bounds, ['failed'], rows),
    addresses: await top('ip', 'login'),
    users: await top('login', 'ip'),
  }
}

export const roundtripsWatched = (ctx: Context): RoundtripWatch[] =>
  ctx.roundtrips.all().map(({ id, name, enabled, config }) => ({
    id,
    name,
    enabled,
    from: addressOf(config.from),
    to: addressOf(config.to),
    minutes: config.minutes,
    seconds: config.seconds,
    running: ctx.roundtrips.isRunning(id),
    nextAt: ctx.roundtrips.nextAt(id),
    route: ctx.fallbacks.titleOfRoundtrip(id),
    runs: ctx.roundtrips.runs(id),
  }))

export async function serviceOverview(ctx: Context): Promise<ServiceOverview> {
  const now = Date.now()
  const since = now - DAY
  const slot = 16 * 60_000
  const slots = Math.floor(DAY / slot)
  const history = await ctx.db.all<{ dim: string; slot: number; ok: number; latency: number | null }>(
    `SELECT dim, CAST((ts - :since) / :slot AS INTEGER) AS slot, min(CASE WHEN metric = 'probe.ok' THEN value END) AS ok, avg(CASE WHEN metric = 'probe.latency' THEN value END) AS latency
     FROM gauges WHERE metric IN ('probe.ok', 'probe.latency') AND ts >= :since GROUP BY 1, 2`,
    { since, slot },
  )
  const uptime = await ctx.db.all<{ dim: string; share: number }>(
    `SELECT dim, avg(share) AS share
     FROM (SELECT dim, ts - ts % :hour AS hour, avg(value) AS share FROM gauges WHERE metric = 'probe.ok' AND ts >= :from GROUP BY 1, 2) AS hours
     GROUP BY dim`,
    { hour: HOUR, from: now - 30 * DAY },
  )
  const probes = ctx.snapshots.get<ProbeResult[]>('probes')
  return {
    at: probes?.at ?? null,
    since,
    slot,
    probes: (probes?.data ?? []).map((probe) => {
      const own = history.filter((row) => row.dim === probe.id)
      const strip = Array.from({ length: slots }, (_, index) => {
        const row = own.find((entry) => entry.slot === index)
        return row ? { ok: row.ok === 1, latency: row.latency } : null
      })
      return { ...probe, strip, uptime: uptime.find((row) => row.dim === probe.id)?.share ?? null }
    }),
    host: ctx.snapshots.get('host'),
    containers: ctx.snapshots.get('containers'),
    bans: ctx.snapshots.get('bans'),
    roundtrips: roundtripsWatched(ctx),
    disk: await ctx.gauges.series('host.disk', '', now - 30 * DAY, now, DAY / 2),
    sources: ctx.scheduler.status(),
  }
}

export async function listLogs(
  db: Db,
  filter: { service?: string; priority?: string; q?: string; cursor?: string; limit?: number },
): Promise<{ items: LogLine[]; next: string | null }> {
  const parts = ['1 = 1']
  const params: Record<string, string | number> = {}
  if (filter.service) {
    parts.push('service = :service')
    params.service = filter.service
  }
  if (filter.priority === 'problem') parts.push("priority NOT IN ('info', 'notice', 'debug', '6', '5', '7')")
  const [at, id] = (filter.cursor ?? '').split('-').map(Number)
  if (filter.cursor && Number.isFinite(at) && Number.isFinite(id)) {
    parts.push('(at < :at OR (at = :at AND id < :id))')
    params.at = at!
    params.id = id!
  }
  if (filter.q?.trim()) {
    parts.push(`(${matches(db, 'message')} OR ${matches(db, 'program')})`)
    params.like = like(filter.q.trim())
  }
  const limit = Math.min(filter.limit ?? 300, 1000)
  const items = await db.all<LogLine>(`SELECT * FROM logs WHERE ${parts.join(' AND ')} ORDER BY at DESC, id DESC LIMIT :limit`, {
    ...params,
    limit,
  })
  const last = items.at(-1)
  return { items, next: items.length === limit && last ? `${last.at}-${last.id}` : null }
}

export function logServices(db: Db): Promise<{ service: string; count: number; lastAt: number }[]> {
  return db.all('SELECT service, count(*) AS count, max(at) AS "lastAt" FROM logs GROUP BY service ORDER BY service')
}

export function listingHistory(db: Db): Promise<ListingHistory[]> {
  return db.all<ListingHistory>(
    'SELECT target, list, code, reason, first_at AS "firstAt", last_at AS "lastAt", cleared_at AS "clearedAt" FROM listings ORDER BY CASE WHEN cleared_at IS NULL THEN 0 ELSE 1 END, first_at DESC LIMIT 200',
  )
}

export async function dmarcOverview(ctx: Context, range: Range, domain: string | null): Promise<DmarcOverview> {
  const { db } = ctx
  const bounds = boundsOf(range)
  const params: Params = { from: bounds.from, ...(domain ? { domain } : {}) }
  const scope = `r.end_at >= :from${domain ? ' AND r.domain = :domain' : ''}`
  const domains = await db.all<Omit<DmarcSummary, 'policy'>>(
    `SELECT r.domain AS domain, count(DISTINCT r.id) AS reports, sum(w.n) AS messages,
      sum(CASE WHEN w.dkim = 'pass' OR w.spf = 'pass' THEN w.n ELSE 0 END) AS aligned,
      sum(CASE WHEN w.spf = 'pass' THEN w.n ELSE 0 END) AS spf, sum(CASE WHEN w.dkim = 'pass' THEN w.n ELSE 0 END) AS dkim,
      sum(CASE WHEN w.disposition = 'reject' THEN w.n ELSE 0 END) AS rejected, sum(CASE WHEN w.disposition = 'quarantine' THEN w.n ELSE 0 END) AS quarantined
     FROM dmarc_reports r JOIN dmarc_rows w ON w.report = r.id WHERE ${scope} GROUP BY r.domain ORDER BY messages DESC`,
    params,
  )
  const summary: DmarcSummary[] = []
  for (const row of domains) {
    const policy = await db.value<string>('SELECT policy FROM dmarc_reports WHERE domain = ? ORDER BY end_at DESC LIMIT 1', [row.domain])
    summary.push({ ...row, policy: policy ? ((JSON.parse(policy) as { p?: string }).p ?? null) : null })
  }
  const own = new Set(await mailAddresses(ctx))
  const sources = (
    await db.all<Omit<DmarcSource, 'disposition' | 'own'> & { rejected: number; quarantined: number; untouched: number }>(
      `SELECT w.ip AS ip, max(w.host) AS host, r.domain AS domain, sum(w.n) AS messages,
        sum(CASE WHEN w.dkim = 'pass' OR w.spf = 'pass' THEN w.n ELSE 0 END) AS aligned,
        sum(CASE WHEN w.spf = 'pass' THEN w.n ELSE 0 END) AS spf, sum(CASE WHEN w.dkim = 'pass' THEN w.n ELSE 0 END) AS dkim,
        sum(CASE WHEN w.disposition = 'reject' THEN w.n ELSE 0 END) AS rejected, sum(CASE WHEN w.disposition = 'quarantine' THEN w.n ELSE 0 END) AS quarantined,
        sum(CASE WHEN w.disposition = 'none' THEN w.n ELSE 0 END) AS untouched, count(DISTINCT r.org) AS orgs, max(r.end_at) AS "lastAt"
       FROM dmarc_reports r JOIN dmarc_rows w ON w.report = r.id WHERE ${scope} GROUP BY w.ip, r.domain ORDER BY messages DESC LIMIT 200`,
      params,
    )
  ).map(({ rejected, quarantined, untouched, ...row }): DmarcSource => ({
    ...row,
    disposition: { none: untouched, quarantine: quarantined, reject: rejected },
    own: own.has(row.ip),
  }))
  const rows = await db.all<{ ts: number; name: string; value: number }>(
    `SELECT r.end_at - 1 AS ts, CASE WHEN w.dkim = 'pass' OR w.spf = 'pass' THEN 'aligned' ELSE 'failed' END AS name, sum(w.n) AS value
     FROM dmarc_reports r JOIN dmarc_rows w ON w.report = r.id WHERE ${scope} GROUP BY 1, 2`,
    params,
  )
  const reports = await db.all<DmarcReportItem>(
    `SELECT r.id AS id, r.org AS org, r.domain AS domain, r.begin_at AS "beginAt", r.end_at AS "endAt", sum(w.n) AS messages,
      sum(CASE WHEN w.dkim = 'pass' OR w.spf = 'pass' THEN w.n ELSE 0 END) AS aligned
     FROM dmarc_reports r JOIN dmarc_rows w ON w.report = r.id WHERE ${scope} GROUP BY r.id ORDER BY r.end_at DESC LIMIT 200`,
    params,
  )
  const tls = (
    await db.all<Omit<TlsReportItem, 'failures'> & { failures: string }>(
      `SELECT id, org, domain, begin_at AS "beginAt", end_at AS "endAt", policy_type AS "policyType", success, failure, failures
       FROM tls_reports WHERE end_at >= :from${domain ? ' AND domain = :domain' : ''} ORDER BY end_at DESC LIMIT 200`,
      params,
    )
  ).map((row): TlsReportItem => ({ ...row, failures: JSON.parse(row.failures) as TlsReportItem['failures'] }))
  return {
    range: bounds,
    summary,
    sources,
    reports,
    tls,
    series: fillSeries(bounds, ['aligned', 'failed'], rows),
    mailbox: ctx.settings.get('reports').enabled,
  }
}

export function csv(rows: (string | number | null)[][]): string {
  const cell = (value: string | number | null) => {
    if (value === null) return ''
    const text = String(value)
    const safe = typeof value === 'string' && /^[=+\-@\t\r]/.test(text) ? `'${text}` : text
    return /[";\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe
  }
  return `\uFEFF${rows.map((row) => row.map(cell).join(';')).join('\r\n')}\r\n`
}

export function gaugePoints(points: { ts: number; value: number }[], name: string): Point[] {
  return points.map((point) => ({ ts: point.ts, [name]: point.value }))
}

export type { Direction, Status }
