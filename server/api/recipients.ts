import type { FailureCategory, FailureKind } from '../../shared/failures.ts'
import type { Status } from '../../shared/status.ts'
import type { Range, ServiceSuppressed } from '../../shared/types.ts'
import type { RecipientBlock, RecipientDetail, RecipientItem, RecipientOverview } from '../../shared/views.ts'
import type { Context } from '../context.ts'
import { boundsOf } from '../stats.ts'
import { like, listDeliveries } from './queries.ts'

const OUTWARD = "direction IN ('out', 'forward')"
const BAD = "status IN ('bounced', 'expired')"
const GOOD = "status IN ('delivered', 'relayed')"

interface Row {
  address: string
  provider: string
  status: Status
  category: FailureCategory | null
  kind: FailureKind | null
  delivered: number
  failed: number
  at: number
}

function blocksOf(ctx: Context): Map<string, RecipientBlock[]> {
  const found = new Map<string, RecipientBlock[]>()
  for (const { id, type, name, driver } of ctx.services.active()) {
    for (const entry of ctx.snapshots.data<ServiceSuppressed[]>(ctx.services.key(id, 'suppressed')) ?? []) {
      const address = entry.address.toLowerCase()
      const block = { service: id, type, name, entry, removable: driver.unsuppress !== undefined }
      const known = found.get(address)
      if (known) known.push(block)
      else found.set(address, [block])
    }
  }
  return found
}

export async function recipientOverview(ctx: Context, range: Range, q: string, limit = 200): Promise<RecipientOverview> {
  const { db } = ctx
  const bounds = boundsOf(range)
  const wanted = q.trim().toLowerCase()
  const filter = `last_at >= :from AND ${OUTWARD}`
  const rows = await db.all<Row>(
    `WITH hits AS (
       SELECT rcpt, provider, status, category, kind, last_at, row_number() OVER (PARTITION BY rcpt ORDER BY last_at DESC, id DESC) AS place
       FROM deliveries WHERE ${filter}${wanted ? ` AND rcpt ${db.like} :like ESCAPE '\\'` : ''}
     )
     SELECT rcpt AS address, max(CASE WHEN place = 1 THEN provider END) AS provider, max(CASE WHEN place = 1 THEN status END) AS status,
       max(CASE WHEN place = 1 THEN category END) AS category, max(CASE WHEN place = 1 THEN kind END) AS kind,
       sum(CASE WHEN ${GOOD} THEN 1 ELSE 0 END) AS delivered, sum(CASE WHEN ${BAD} THEN 1 ELSE 0 END) AS failed, max(last_at) AS at
     FROM hits GROUP BY rcpt${wanted ? '' : ` HAVING sum(CASE WHEN ${BAD} THEN 1 ELSE 0 END) > 0`}
     ORDER BY failed DESC, at DESC LIMIT :limit`,
    { from: bounds.from, limit: limit + 1, ...(wanted ? { like: like(wanted) } : {}) },
  )
  const totals = (await db.get<Pick<RecipientOverview['totals'], 'addresses' | 'failing'>>(
    `SELECT count(DISTINCT rcpt) AS addresses, count(DISTINCT CASE WHEN ${BAD} THEN rcpt END) AS failing FROM deliveries WHERE ${filter}`,
    { from: bounds.from },
  ))!
  const blocks = blocksOf(ctx)
  const items: RecipientItem[] = rows.slice(0, limit).map((row) => ({ ...row, blocks: blocks.get(row.address) ?? [] }))
  if (wanted) {
    const known = new Set(items.map((item) => item.address))
    for (const [address, entries] of blocks) {
      if (items.length >= limit) break
      if (known.has(address) || !address.includes(wanted)) continue
      items.push({ address, provider: null, status: null, category: null, kind: null, delivered: 0, failed: 0, at: null, blocks: entries })
    }
  }
  return { range: bounds, totals: { ...totals, blocked: blocks.size }, items, more: rows.length > limit }
}

export async function recipientDetail(ctx: Context, address: string): Promise<RecipientDetail> {
  const rows = await ctx.db.all<{ status: Status; count: number; first: number; last: number }>(
    `SELECT status, count(*) AS count, min(first_at) AS first, max(last_at) AS last FROM deliveries WHERE rcpt = ? AND ${OUTWARD} GROUP BY status`,
    [address],
  )
  const { items } = await listDeliveries(ctx.db, { range: '1y', rcpt: address, direction: ['out', 'forward'], limit: 30 })
  return {
    address,
    provider: items[0]?.provider ?? null,
    firstAt: rows.length > 0 ? Math.min(...rows.map((row) => row.first)) : null,
    deliveredAt: rows.find((row) => row.status === 'delivered')?.last ?? null,
    counts: Object.fromEntries(rows.map((row) => [row.status, row.count])),
    items,
    blocks: blocksOf(ctx).get(address) ?? [],
  }
}
