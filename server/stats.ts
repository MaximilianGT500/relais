import type { CategoryStat, FlowLink, Point, ProviderStat, Range, Totals } from '../shared/types.ts'
import type { Db } from './db/index.ts'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

const RANGES: Record<Range, { length: number; step: number }> = {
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

export function totals(db: Db, from: number, to: number, domain?: string): Totals {
  const row = db.get<Record<string, number | null>>(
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
     FROM stats WHERE ts >= :from AND ts < :to AND (:domain IS NULL OR domain = :domain)`,
    { from, to, domain: domain ?? null },
  )!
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

export function trafficSeries(db: Db, bounds: Bounds): Point[] {
  const rows = db.all<{ ts: number; name: string; value: number }>(
    `SELECT ts, CASE
        WHEN ${OUT} AND status IN ('delivered', 'relayed') THEN 'delivered'
        WHEN ${OUT} AND status IN ('deferred', 'queued', 'held') THEN 'deferred'
        WHEN ${OUT} AND status IN ('bounced', 'expired') THEN 'bounced'
        WHEN direction = 'in' AND status = 'delivered' THEN 'received'
        WHEN direction = 'in' AND status IN ('rejected', 'postponed') THEN status
      END AS name, sum(n) AS value
     FROM stats WHERE ts >= ? AND ts < ? GROUP BY 1, 2 HAVING name IS NOT NULL AND value <> 0`,
    [bounds.from, bounds.to],
  )
  return fillSeries(bounds, TRAFFIC, rows)
}

export function providerStats(db: Db, from: number, to: number): ProviderStat[] {
  const rows = db.all<{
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
     GROUP BY provider HAVING total > 0 ORDER BY total DESC`,
    [from, to],
  )
  const causes = new Map(
    db
      .all<{ provider: string; category: string }>(
        `SELECT provider, category, max(value) FROM (
           SELECT provider, category, sum(n) AS value FROM stats
           WHERE ts >= ? AND ts < ? AND ${OUT} AND status IN ('bounced', 'expired', 'deferred') AND category <> '' GROUP BY 1, 2 HAVING value > 0
         ) GROUP BY provider`,
        [from, to],
      )
      .map((row) => [row.provider, row.category]),
  )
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

export function failureCategories(db: Db, from: number, to: number, statuses = ['bounced', 'expired']): CategoryStat[] {
  return db.all<CategoryStat>(
    `SELECT category, sum(n) AS count FROM stats
     WHERE ts >= ? AND ts < ? AND ${OUT} AND status IN (${statuses.map((status) => `'${status}'`).join(', ')}) AND category <> ''
     GROUP BY category HAVING count > 0 ORDER BY count DESC`,
    [from, to],
  )
}

export function rejectReasons(db: Db, from: number, to: number): CategoryStat[] {
  return db.all<CategoryStat>(
    `SELECT category, sum(n) AS count FROM stats
     WHERE ts >= ? AND ts < ? AND direction = 'in' AND status IN ('rejected', 'postponed') AND category <> ''
     GROUP BY category HAVING count > 0 ORDER BY count DESC`,
    [from, to],
  )
}

export function flow(db: Db, from: number, to: number): FlowLink[] {
  const rows = db.all<{ origin: string; target: string; value: number }>(
    `SELECT CASE
        WHEN ${OUT} AND source = 'ses' THEN 'ses'
        WHEN ${OUT} THEN 'mailcow'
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
     FROM stats WHERE ts >= ? AND ts < ? AND direction <> 'system' GROUP BY 1, 2 HAVING target IS NOT NULL AND value > 0`,
    [from, to],
  )
  const junk =
    db.value<number>(
      "SELECT sum(n) FROM scan_stats WHERE ts >= ? AND ts < ? AND outbound = 0 AND action IN ('add header', 'rewrite subject')",
      [from, to],
    ) ?? 0
  const links = rows.map((row) => ({ from: row.origin, to: row.target, value: row.value }))
  const inbox = links.find((link) => link.from === 'inbound' && link.to === 'inbox')
  if (inbox && junk > 0) {
    const moved = Math.min(junk, inbox.value)
    inbox.value -= moved
    links.push({ from: 'inbound', to: 'junk', value: moved })
  }
  return links.filter((link) => link.value > 0)
}

export function compact(db: Db, now = Date.now()) {
  const steps: [number, number][] = [
    [now - 14 * DAY, HOUR],
    [now - 120 * DAY, DAY],
  ]
  db.tx(() => {
    db.run('DELETE FROM stats WHERE n = 0 AND ts < ?', [now - DAY])
    for (const [before, step] of steps) {
      const limit = Math.floor(before / step) * step
      const stale = db.value<number>('SELECT count(*) FROM stats WHERE ts < ? AND ts % ? <> 0', [limit, step]) ?? 0
      if (stale > 0) {
        db.run(
          `INSERT INTO stats (ts, direction, source, provider, domain, status, category, n, delay_sum)
           SELECT ts - ts % :step, direction, source, provider, domain, status, category, sum(n), sum(delay_sum)
           FROM stats WHERE ts < :limit AND ts % :step <> 0 GROUP BY 1, 2, 3, 4, 5, 6, 7
           ON CONFLICT DO UPDATE SET n = n + excluded.n, delay_sum = delay_sum + excluded.delay_sum`,
          { step, limit },
        )
        db.run('DELETE FROM stats WHERE ts < ? AND ts % ? <> 0', [limit, step])
      }
      const scans = db.value<number>('SELECT count(*) FROM scan_stats WHERE ts < ? AND ts % ? <> 0', [limit, step]) ?? 0
      if (scans > 0) {
        db.run(
          `INSERT INTO scan_stats (ts, action, outbound, n, score_sum, duration_sum)
           SELECT ts - ts % :step, action, outbound, sum(n), sum(score_sum), sum(duration_sum)
           FROM scan_stats WHERE ts < :limit AND ts % :step <> 0 GROUP BY 1, 2, 3
           ON CONFLICT DO UPDATE SET n = n + excluded.n, score_sum = score_sum + excluded.score_sum, duration_sum = duration_sum + excluded.duration_sum`,
          { step, limit },
        )
        db.run('DELETE FROM scan_stats WHERE ts < ? AND ts % ? <> 0', [limit, step])
      }
    }
  })
}
