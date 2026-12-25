import type { CategoryStat, FlowLink, Point, ProviderStat, Range, Totals } from '../shared/types.ts'
import type { Db } from './db/index.ts'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

export const RANGES: Record<Range, { length: number; step: number }> = {
  '1h': { length: HOUR, step: 5 * MINUTE },
  '6h': { length: 6 * HOUR, step: 10 * MINUTE },
  '24h': { length: DAY, step: 30 * MINUTE },
  '7d': { length: 7 * DAY, step: 3 * HOUR },
  '30d': { length: 30 * DAY, step: 12 * HOUR },
  '90d': { length: 90 * DAY, step: DAY },
  '1y': { length: 364 * DAY, step: 7 * DAY },
}

export interface Bounds {
  from: number
  to: number
  step: number
}

export const isRange = (value: string | undefined): value is Range => value !== undefined && Object.hasOwn(RANGES, value)

export function bucketOf(ts: number, step: number): number {
  const shift = step >= 12 * HOUR ? -new Date(ts).getTimezoneOffset() * MINUTE : 0
  return Math.floor((ts + shift) / step) * step - shift
}

export function boundsOf(range: Range, now = Date.now()): Bounds {
  const { length, step } = RANGES[range]
  const to = bucketOf(now, step) + step
  return { from: to - length, to, step }
}

export function emptySeries(bounds: Bounds, names: string[]): Point[] {
  const points: Point[] = []
  for (let ts = bounds.from; ts < bounds.to; ts += bounds.step) points.push({ ts, ...Object.fromEntries(names.map((name) => [name, 0])) })
  return points
}

export function fillSeries(bounds: Bounds, names: string[], rows: { ts: number; name: string; value: number }[]): Point[] {
  const points = emptySeries(bounds, names)
  const last = points.length - 1
  for (const row of rows) {
    const index = Math.min(last, Math.max(0, Math.round((bucketOf(row.ts, bounds.step) - bounds.from) / bounds.step)))
    const point = points[index]
    if (point && row.name in point) point[row.name] = (point[row.name] ?? 0) + row.value
  }
  return points
}

const OUT = "direction IN ('out', 'forward')"
const SENT = "status NOT IN ('rejected', 'postponed')"

export async function totals(db: Db, from: number, to: number, domain?: string): Promise<Totals> {
  const row = (await db.get<Record<string, number | null>>(
    `SELECT
      sum(CASE WHEN ${OUT} AND ${SENT} THEN n ELSE 0 END) AS sent,
      sum(CASE WHEN ${OUT} AND status IN ('delivered', 'relayed') THEN n ELSE 0 END) AS delivered,
      sum(CASE WHEN ${OUT} AND status IN ('deferred', 'queued', 'held') THEN n ELSE 0 END) AS deferred,
      sum(CASE WHEN ${OUT} AND status IN ('bounced', 'expired') THEN n ELSE 0 END) AS bounced,
      sum(CASE WHEN direction = 'in' AND status = 'delivered' THEN n ELSE 0 END) AS received,
      sum(CASE WHEN direction = 'in' AND status = 'rejected' THEN n ELSE 0 END) AS rejected,
      sum(CASE WHEN direction = 'in' AND status = 'postponed' THEN n ELSE 0 END) AS postponed,
      sum(CASE WHEN direction = 'internal' AND status = 'delivered' THEN n ELSE 0 END) AS internal,
      sum(CASE WHEN ${OUT} AND status = 'delivered' THEN delay_sum ELSE 0 END) AS delay,
      sum(CASE WHEN ${OUT} AND status = 'delivered' THEN n ELSE 0 END) AS timed
     FROM stats WHERE ts >= :from AND ts < :to${domain ? ' AND domain = :domain' : ''}`,
    { from, to, ...(domain ? { domain } : {}) },
  ))!
  const value = (key: string) => row[key] ?? 0
  return {
    sent: value('sent'),
    delivered: value('delivered'),
    deferred: value('deferred'),
    bounced: value('bounced'),
    received: value('received'),
    rejected: value('rejected'),
    postponed: value('postponed'),
    internal: value('internal'),
    avgDelay: value('timed') > 0 ? value('delay') / value('timed') : null,
  }
}

export const TRAFFIC = ['delivered', 'deferred', 'bounced', 'received', 'postponed', 'rejected']

export async function trafficSeries(db: Db, bounds: Bounds): Promise<Point[]> {
  const rows = await db.all<{ ts: number; name: string; value: number }>(
    `SELECT ts, CASE
        WHEN ${OUT} AND status IN ('delivered', 'relayed') THEN 'delivered'
        WHEN ${OUT} AND status IN ('deferred', 'queued', 'held') THEN 'deferred'
        WHEN ${OUT} AND status IN ('bounced', 'expired') THEN 'bounced'
        WHEN direction = 'in' AND status = 'delivered' THEN 'received'
        WHEN direction = 'in' AND status IN ('rejected', 'postponed') THEN status
      END AS name, sum(n) AS value
     FROM stats WHERE ts >= ? AND ts < ? GROUP BY 1, 2`,
    [bounds.from, bounds.to],
  )
  return fillSeries(
    bounds,
    TRAFFIC,
    rows.filter((row) => row.name !== null),
  )
}

export async function waySeries(db: Db, bounds: Bounds): Promise<Point[]> {
  const rows = await db.all<{ ts: number; name: string; value: number }>(
    `SELECT ts, source AS name, sum(n) AS value FROM stats WHERE ts >= ? AND ts < ? AND ${OUT} GROUP BY 1, 2`,
    [bounds.from, bounds.to],
  )
  return fillSeries(bounds, [...new Set(['server', ...rows.map((row) => row.name)])], rows)
}

export async function providerStats(db: Db, from: number, to: number): Promise<ProviderStat[]> {
  const rows = await db.all<{
    provider: string
    delivered: number
    deferred: number
    bounced: number
    total: number
    delay: number
    timed: number
  }>(
    `SELECT provider,
      sum(CASE WHEN status IN ('delivered', 'relayed') THEN n ELSE 0 END) AS delivered,
      sum(CASE WHEN status IN ('deferred', 'queued', 'held') THEN n ELSE 0 END) AS deferred,
      sum(CASE WHEN status IN ('bounced', 'expired') THEN n ELSE 0 END) AS bounced,
      sum(n) AS total,
      sum(CASE WHEN status = 'delivered' THEN delay_sum ELSE 0 END) AS delay,
      sum(CASE WHEN status = 'delivered' THEN n ELSE 0 END) AS timed
     FROM stats WHERE ts >= ? AND ts < ? AND ${OUT} AND ${SENT} AND status <> 'deleted' AND provider <> 'local'
     GROUP BY provider HAVING sum(n) > 0 ORDER BY total DESC`,
    [from, to],
  )
  const ranked = await db.all<{ provider: string; category: string; value: number }>(
    `SELECT provider, category, sum(n) AS value FROM stats
     WHERE ts >= ? AND ts < ? AND ${OUT} AND status IN ('bounced', 'expired', 'deferred') AND category <> ''
     GROUP BY 1, 2 HAVING sum(n) > 0 ORDER BY value`,
    [from, to],
  )
  const causes = new Map(ranked.map((row) => [row.provider, row.category]))
  return rows.map((row) => ({
    provider: row.provider,
    total: row.total,
    delivered: row.delivered,
    deferred: row.deferred,
    bounced: row.bounced,
    rate: row.delivered + row.bounced > 0 ? row.delivered / (row.delivered + row.bounced) : null,
    avgDelay: row.timed > 0 ? row.delay / row.timed : null,
    topCategory: causes.get(row.provider) ?? null,
  }))
}

export function failureCategories(db: Db, from: number, to: number, statuses = ['bounced', 'expired']): Promise<CategoryStat[]> {
  return db.all<CategoryStat>(
    `SELECT category, sum(n) AS count FROM stats
     WHERE ts >= ? AND ts < ? AND ${OUT} AND status IN (${statuses.map((status) => `'${status}'`).join(', ')}) AND category <> ''
     GROUP BY category HAVING sum(n) > 0 ORDER BY count DESC`,
    [from, to],
  )
}

export function rejectReasons(db: Db, from: number, to: number): Promise<CategoryStat[]> {
  return db.all<CategoryStat>(
    `SELECT category, sum(n) AS count FROM stats
     WHERE ts >= ? AND ts < ? AND direction = 'in' AND status IN ('rejected', 'postponed') AND category <> ''
     GROUP BY category HAVING sum(n) > 0 ORDER BY count DESC`,
    [from, to],
  )
}

interface FlowRow {
  origin: string
  target: string
  value: number
}

async function splitServices(db: Db, from: number, to: number, rows: FlowRow[]): Promise<FlowRow[]> {
  const shares = await db.all<{ via: string; app: number; server: number }>(
    `SELECT via, count(*) FILTER (WHERE source <> 'server') AS app, count(*) FILTER (WHERE source = 'server') AS server
     FROM deliveries WHERE via IS NOT NULL AND last_at >= ? AND last_at < ? AND ${OUT} GROUP BY via`,
    [from, to],
  )
  const targets = await db.all<{ via: string; target: string; app: number; total: number }>(
    `SELECT via, CASE WHEN status IN ('delivered', 'relayed') THEN 'delivered' WHEN status IN ('bounced', 'expired') THEN 'bounced' ELSE 'waiting' END AS target,
       count(*) FILTER (WHERE source <> 'server') AS app, count(*) AS total
     FROM deliveries WHERE via IS NOT NULL AND last_at >= ? AND last_at < ? AND ${OUT} GROUP BY 1, 2`,
    [from, to],
  )
  return rows.flatMap((row) => {
    const share = shares.find((entry) => entry.via === row.origin)
    if (!share) return [row]
    if (share.app === 0 || share.server === 0) return [{ ...row, origin: `${row.origin}.${share.app === 0 ? 'server' : 'app'}` }]
    const part = targets.find((entry) => entry.via === row.origin && entry.target === row.target)
    const app = part && part.total > 0 ? Math.round((row.value * part.app) / part.total) : 0
    return [
      { ...row, origin: `${row.origin}.app`, value: app },
      { ...row, origin: `${row.origin}.server`, value: row.value - app },
    ].filter((entry) => entry.value > 0)
  })
}

export async function flow(db: Db, from: number, to: number): Promise<FlowLink[]> {
  const rows = await db.all<{ origin: string; target: string; value: number }>(
    `SELECT CASE
        WHEN ${OUT} THEN source
        WHEN direction = 'in' THEN 'inbound'
        ELSE 'internal'
      END AS origin,
      CASE
        WHEN ${OUT} AND status IN ('delivered', 'relayed') THEN 'delivered'
        WHEN ${OUT} AND status IN ('deferred', 'queued', 'held') THEN 'waiting'
        WHEN ${OUT} AND status IN ('bounced', 'expired') THEN 'bounced'
        WHEN direction IN ('in', 'internal') AND status = 'delivered' THEN 'inbox'
        WHEN direction = 'in' AND status = 'postponed' THEN 'postponed'
        WHEN direction = 'in' AND status = 'rejected' THEN 'rejected'
      END AS target, sum(n) AS value
     FROM stats WHERE ts >= ? AND ts < ? AND direction <> 'system' GROUP BY 1, 2 HAVING sum(n) > 0`,
    [from, to],
  )
  const junk =
    (await db.value<number>(
      "SELECT sum(n) FROM scan_stats WHERE ts >= ? AND ts < ? AND outbound = 0 AND action IN ('add header', 'rewrite subject')",
      [from, to],
    )) ?? 0
  const links = (
    await splitServices(
      db,
      from,
      to,
      rows.filter((row) => row.target !== null),
    )
  ).map((row) => ({
    from: row.origin,
    to: row.target,
    value: row.value,
  }))
  const inbox = links.find((link) => link.from === 'inbound' && link.to === 'inbox')
  if (inbox && junk > 0) {
    const moved = Math.min(junk, inbox.value)
    inbox.value -= moved
    links.push({ from: 'inbound', to: 'junk', value: moved })
  }
  return links.filter((link) => link.value > 0)
}

export async function compact(db: Db, now = Date.now()) {
  const steps: [number, number][] = [
    [now - 14 * DAY, HOUR],
    [now - 120 * DAY, DAY],
  ]
  await db.tx(async () => {
    await db.run('DELETE FROM stats WHERE n = 0 AND ts < ?', [now - DAY])
    for (const [before, step] of steps) {
      const limit = Math.floor(before / step) * step
      const stale = (await db.value<number>('SELECT count(*) FROM stats WHERE ts < ? AND ts % ? <> 0', [limit, step])) ?? 0
      if (stale > 0) {
        await db.run(
          `INSERT INTO stats (ts, direction, source, provider, domain, status, category, n, delay_sum)
           SELECT ts - ts % :step, direction, source, provider, domain, status, category, sum(n), sum(delay_sum)
           FROM stats WHERE ts < :limit AND ts % :step <> 0 GROUP BY 1, 2, 3, 4, 5, 6, 7
           ON CONFLICT (ts, direction, source, provider, domain, status, category)
           DO UPDATE SET n = stats.n + excluded.n, delay_sum = stats.delay_sum + excluded.delay_sum`,
          { step, limit },
        )
        await db.run('DELETE FROM stats WHERE ts < ? AND ts % ? <> 0', [limit, step])
      }
      const scans = (await db.value<number>('SELECT count(*) FROM scan_stats WHERE ts < ? AND ts % ? <> 0', [limit, step])) ?? 0
      if (scans > 0) {
        await db.run(
          `INSERT INTO scan_stats (ts, action, outbound, n, score_sum, duration_sum)
           SELECT ts - ts % :step, action, outbound, sum(n), sum(score_sum), sum(duration_sum)
           FROM scan_stats WHERE ts < :limit AND ts % :step <> 0 GROUP BY 1, 2, 3
           ON CONFLICT (ts, action, outbound) DO UPDATE SET n = scan_stats.n + excluded.n,
             score_sum = scan_stats.score_sum + excluded.score_sum, duration_sum = scan_stats.duration_sum + excluded.duration_sum`,
          { step, limit },
        )
        await db.run('DELETE FROM scan_stats WHERE ts < ? AND ts % ? <> 0', [limit, step])
      }
    }
    const settled = Math.floor((now - 14 * DAY) / HOUR) * HOUR
    const first = await db.value<number>('SELECT min(ts) FROM gauges WHERE ts < ? AND ts % ? <> 0', [settled, HOUR])
    if (first) {
      await db.run(
        `INSERT INTO gauges (metric, dim, ts, value)
         SELECT metric, dim, ts - ts % :hour, avg(value) FROM gauges WHERE ts >= :from AND ts < :settled GROUP BY 1, 2, 3
         ON CONFLICT (metric, dim, ts) DO UPDATE SET value = excluded.value`,
        { hour: HOUR, from: first - (first % HOUR), settled },
      )
      await db.run('DELETE FROM gauges WHERE ts < ? AND ts % ? <> 0', [settled, HOUR])
    }
  })
}
