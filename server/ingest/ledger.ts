import type { Direction, Source, Status } from '../../shared/status.ts'
import type { Db, Param } from '../db/index.ts'
import type { ServiceType } from '../../shared/services.ts'
import type { Bus } from '../lib/bus.ts'

export const BUCKET = 5 * 60_000

export interface MessageRow {
  id: number
  source: Source
  qid: string | null
  via: ServiceType | null
  remote_id: string | null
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
  login: string | null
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
  via: ServiceType | null
  account: number | null
  remote_id: string | null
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

  async batch<T>(work: () => Promise<T>): Promise<T> {
    const result = await this.db.tx(work)
    const ids = [...this.#touched]
    const bounces = this.#bounces
    this.#touched.clear()
    this.#bounces = []
    if (ids.length > 0) this.bus.emit('message', { ids: ids.slice(-200) })
    for (const bounce of bounces.slice(-100)) this.bus.emit('bounce', bounce)
    return result
  }

  async message(id: number): Promise<MessageRow> {
    return (await this.db.get<MessageRow>('SELECT * FROM messages WHERE id = ?', [id]))!
  }

  deliveries(message: number): Promise<DeliveryRow[]> {
    return this.db.all<DeliveryRow>('SELECT * FROM deliveries WHERE message = ? ORDER BY id', [message])
  }

  async createMessage(input: MessagePatch & Pick<MessageRow, 'source' | 'direction' | 'status' | 'first_at'>): Promise<number> {
    const row = { last_at: input.first_at, sender_domain: domainOf(input.sender), ...input }
    const id = await this.db.insert('messages', row as Record<string, Param>)
    this.#touched.add(id)
    return id
  }

  async patchMessage(id: number, patch: MessagePatch) {
    const fields = Object.keys(patch)
    if (fields.length === 0) return
    await this.db.run(`UPDATE messages SET ${fields.map((field) => `${field} = :${field}`).join(', ')} WHERE id = :id`, { ...patch, id })
    this.#touched.add(id)
  }

  async createDelivery(
    input: DeliveryPatch & Pick<DeliveryRow, 'message' | 'rcpt' | 'source' | 'direction' | 'status' | 'provider' | 'first_at'>,
  ): Promise<number> {
    const row = { rcpt_domain: domainOf(input.rcpt), last_at: input.first_at, attempts: 0, ...input }
    const id = await this.db.insert('deliveries', row as Record<string, Param>)
    const stored = (await this.db.get<DeliveryRow>('SELECT * FROM deliveries WHERE id = ?', [id]))!
    await this.#count(stored, 1)
    this.#announce(null, stored)
    this.#touched.add(stored.message)
    return id
  }

  async patchDelivery(before: DeliveryRow, patch: DeliveryPatch): Promise<DeliveryRow> {
    const fields = Object.keys(patch)
    if (fields.length === 0) return before
    await this.#count(before, -1)
    await this.db.run(`UPDATE deliveries SET ${fields.map((field) => `${field} = :${field}`).join(', ')} WHERE id = :id`, {
      ...patch,
      id: before.id,
    })
    const after = { ...before, ...patch } as DeliveryRow
    await this.#count(after, 1)
    this.#announce(before, after)
    this.#touched.add(before.message)
    return after
  }

  async discardDelivery(row: DeliveryRow) {
    await this.#count(row, -1)
    await this.db.run('DELETE FROM deliveries WHERE id = ?', [row.id])
  }

  findDelivery(message: number, rcpt: string): Promise<DeliveryRow | undefined> {
    return this.db.get<DeliveryRow>('SELECT * FROM deliveries WHERE message = ? AND rcpt = ? ORDER BY id DESC LIMIT 1', [message, rcpt])
  }

  async addEvent(message: number, delivery: number | null, at: number, type: string, text: string | null = null, data: unknown = null) {
    await this.db.run('INSERT INTO events (message, delivery, at, type, text, data) VALUES (?, ?, ?, ?, ?, ?)', [
      message,
      delivery,
      at,
      type,
      text,
      data === null ? null : JSON.stringify(data),
    ])
  }

  async settle(message: number, at: number) {
    const rows = await this.db.all<{ status: Status; direction: Direction }>('SELECT status, direction FROM deliveries WHERE message = ?', [
      message,
    ])
    if (rows.length === 0) return
    const present = new Set(rows.map((row) => row.status))
    const status = RANK.find((candidate) => present.has(candidate)) ?? 'queued'
    const directions = new Set(rows.map((row) => row.direction))
    const direction = (['system', 'out', 'forward', 'internal', 'in'] as Direction[]).find((candidate) => directions.has(candidate)) ?? 'in'
    await this.db.run(
      'UPDATE messages SET status = :status, direction = :direction, last_at = CASE WHEN last_at > :at THEN last_at ELSE :at END WHERE id = :message',
      { status, direction, at, message },
    )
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

  async #count(row: DeliveryRow, sign: 1 | -1) {
    const delay = row.status === 'delivered' && row.delay !== null ? row.delay : 0
    await this.db.run(
      `INSERT INTO stats (ts, direction, source, provider, domain, status, category, n, delay_sum)
       VALUES (:ts, :direction, :source, :provider, :domain, :status, :category, :n, :delay)
       ON CONFLICT (ts, direction, source, provider, domain, status, category)
       DO UPDATE SET n = stats.n + excluded.n, delay_sum = stats.delay_sum + excluded.delay_sum`,
      {
        ts: Math.floor(row.last_at / BUCKET) * BUCKET,
        direction: row.direction,
        source: row.via ?? row.source,
        provider: row.provider,
        domain: row.own_domain ?? '',
        status: row.status,
        category: row.category ?? '',
        n: sign,
        delay: sign * delay,
      },
    )
  }
}
