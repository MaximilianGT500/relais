import type { Direction, Source, Status } from '../../shared/status.ts'
import type { Db, Param } from '../db/index.ts'
import type { Bus } from '../lib/bus.ts'

export const BUCKET = 5 * 60_000

export interface MessageRow {
  id: number
  source: Source
  qid: string | null
  ses_id: string | null
  message_id: string | null
  direction: Direction
  status: Status
  sender: string | null
  sender_domain: string | null
  from_header: string | null
  subject: string | null
  size: number | null
  nrcpt: number | null
  service: string | null
  client_host: string | null
  client_ip: string | null
  helo: string | null
  user: string | null
  tls: string | null
  action: string | null
  score: number | null
  required: number | null
  scan: number | null
  parent: number | null
  first_at: number
  last_at: number
  closed_at: number | null
}

export interface DeliveryRow {
  id: number
  message: number
  source: Source
  direction: Direction
  status: Status
  own_domain: string | null
  rcpt: string
  rcpt_domain: string | null
  orig_to: string | null
  provider: string
  relay_host: string | null
  relay_ip: string | null
  relay_port: number | null
  dsn: string | null
  code: number | null
  response: string | null
  category: string | null
  kind: string | null
  delay: number | null
  delay_a: number | null
  delay_b: number | null
  delay_c: number | null
  delay_d: number | null
  attempts: number
  tls_protocol: string | null
  tls_cipher: string | null
  tls_trust: string | null
  ses_id: string | null
  complaint_at: number | null
  opened_at: number | null
  clicked_at: number | null
  ack_at: number | null
  ack_by: string | null
  first_at: number
  last_at: number
}

export type MessagePatch = Partial<Omit<MessageRow, 'id'>>
export type DeliveryPatch = Partial<Omit<DeliveryRow, 'id' | 'message' | 'rcpt'>>

const LIVE_WINDOW = 10 * 60_000
const RANK: Status[] = [
  'bounced',
  'expired',
  'held',
  'deferred',
  'queued',
  'relayed',
  'rejected',
  'postponed',
  'deleted',
  'lost',
  'delivered',
]

export function domainOf(address: string | null | undefined): string | null {
  if (!address) return null
  const at = address.lastIndexOf('@')
  return at < 0 ? null : address.slice(at + 1).toLowerCase() || null
}

export class Ledger {
  readonly db: Db
  readonly bus: Bus
  #touched = new Set<number>()
  #bounces: { id: number; message: number; rcpt: string; category: string; provider: string; at: number }[] = []

  constructor(db: Db, bus: Bus) {
    this.db = db
    this.bus = bus
  }

  batch<T>(work: () => T): T {
    const result = this.db.tx(work)
    const ids = [...this.#touched]
    const bounces = this.#bounces
    this.#touched.clear()
    this.#bounces = []
    if (ids.length > 0) this.bus.emit('message', { ids: ids.slice(-200) })
    for (const bounce of bounces.slice(-100)) this.bus.emit('bounce', bounce)
    return result
  }

  message(id: number): MessageRow {
    return this.db.get<MessageRow>('SELECT * FROM messages WHERE id = ?', [id])!
  }

  deliveries(message: number): DeliveryRow[] {
    return this.db.all<DeliveryRow>('SELECT * FROM deliveries WHERE message = ? ORDER BY id', [message])
  }

  createMessage(input: MessagePatch & Pick<MessageRow, 'source' | 'direction' | 'status' | 'first_at'>): number {
    const row = { last_at: input.first_at, sender_domain: domainOf(input.sender), ...input }
    const id = this.#insert('messages', row)
    this.#touched.add(id)
    return id
  }

  patchMessage(id: number, patch: MessagePatch) {
    const fields = Object.keys(patch)
    if (fields.length === 0) return
    this.db.run(`UPDATE messages SET ${fields.map((field) => `${field} = :${field}`).join(', ')} WHERE id = :id`, { ...patch, id })
    this.#touched.add(id)
  }

  createDelivery(
    input: DeliveryPatch & Pick<DeliveryRow, 'message' | 'rcpt' | 'source' | 'direction' | 'status' | 'provider' | 'first_at'>,
  ): number {
    const row = { rcpt_domain: domainOf(input.rcpt), last_at: input.first_at, attempts: 0, ...input }
    const id = this.#insert('deliveries', row)
    const stored = this.db.get<DeliveryRow>('SELECT * FROM deliveries WHERE id = ?', [id])!
    this.#count(stored, 1)
    this.#announce(null, stored)
    this.#touched.add(stored.message)
    return id
  }

  patchDelivery(before: DeliveryRow, patch: DeliveryPatch): DeliveryRow {
    const fields = Object.keys(patch)
    if (fields.length === 0) return before
    this.#count(before, -1)
    this.db.run(`UPDATE deliveries SET ${fields.map((field) => `${field} = :${field}`).join(', ')} WHERE id = :id`, {
      ...patch,
      id: before.id,
    })
    const after = { ...before, ...patch } as DeliveryRow
    this.#count(after, 1)
    this.#announce(before, after)
    this.#touched.add(before.message)
    return after
  }

  discardDelivery(row: DeliveryRow) {
    this.#count(row, -1)
    this.db.run('DELETE FROM deliveries WHERE id = ?', [row.id])
  }

  findDelivery(message: number, rcpt: string): DeliveryRow | undefined {
    return this.db.get<DeliveryRow>('SELECT * FROM deliveries WHERE message = ? AND rcpt = ? ORDER BY id DESC LIMIT 1', [message, rcpt])
  }

  addEvent(message: number, delivery: number | null, at: number, type: string, text: string | null = null, data: unknown = null) {
    this.db.run('INSERT INTO events (message, delivery, at, type, text, data) VALUES (?, ?, ?, ?, ?, ?)', [
      message,
      delivery,
      at,
      type,
      text,
      data === null ? null : JSON.stringify(data),
    ])
  }

  settle(message: number, at: number) {
    const rows = this.db.all<{ status: Status; direction: Direction }>('SELECT status, direction FROM deliveries WHERE message = ?', [
      message,
    ])
    if (rows.length === 0) return
    const present = new Set(rows.map((row) => row.status))
    const status = RANK.find((candidate) => present.has(candidate)) ?? 'queued'
    const directions = new Set(rows.map((row) => row.direction))
    const direction = (['system', 'out', 'forward', 'internal', 'in'] as Direction[]).find((candidate) => directions.has(candidate)) ?? 'in'
    this.db.run('UPDATE messages SET status = ?, direction = ?, last_at = max(last_at, ?) WHERE id = ?', [status, direction, at, message])
    this.#touched.add(message)
  }

  #announce(before: DeliveryRow | null, after: DeliveryRow) {
    const failed = after.status === 'bounced' || after.status === 'expired'
    const wasFailed = before?.status === 'bounced' || before?.status === 'expired'
    if (!failed || wasFailed || after.direction === 'system' || after.last_at < Date.now() - LIVE_WINDOW) return
    this.#bounces.push({
      id: after.id,
      message: after.message,
      rcpt: after.rcpt,
      category: after.category ?? 'unknown',
      provider: after.provider,
      at: after.last_at,
    })
  }

  #count(row: DeliveryRow, sign: 1 | -1) {
    const delay = row.status === 'delivered' && row.delay !== null ? row.delay : 0
    this.db.run(
      `INSERT INTO stats (ts, direction, source, provider, domain, status, category, n, delay_sum)
       VALUES (:ts, :direction, :source, :provider, :domain, :status, :category, :n, :delay)
       ON CONFLICT DO UPDATE SET n = n + excluded.n, delay_sum = delay_sum + excluded.delay_sum`,
      {
        ts: Math.floor(row.last_at / BUCKET) * BUCKET,
        direction: row.direction,
        source: row.ses_id ? 'ses' : row.source,
        provider: row.provider,
        domain: row.own_domain ?? '',
        status: row.status,
        category: row.category ?? '',
        n: sign,
        delay: sign * delay,
      },
    )
  }

  #insert(table: string, row: object): number {
    const entries = Object.entries(row).filter(([, value]) => value !== undefined) as [string, Param][]
    const names = entries.map(([name]) => name)
    return this.db.run(
      `INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map((name) => `:${name}`).join(', ')})`,
      Object.fromEntries(entries),
    ).id
  }
}
