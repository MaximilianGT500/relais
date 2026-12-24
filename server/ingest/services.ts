import type { ServiceType } from '../../shared/services.ts'
import { SERVICES } from '../../shared/services.ts'
import type { Status } from '../../shared/status.ts'
import { classifyFailure } from '../parsers/failure.ts'
import { detectProvider } from '../parsers/provider.ts'
import type { ServiceEvent } from '../services/driver.ts'
import { domainOf, type DeliveryPatch, type DeliveryRow, type Ledger, type MessageRow } from './ledger.ts'

export interface ServiceOptions {
  keepSubjects: () => boolean
}

export interface Origin {
  id: number
  type: ServiceType
}

const LOOSE = new Set<ServiceEvent['kind']>(['opened', 'clicked'])
const FINAL: Status[] = ['delivered', 'bounced', 'expired', 'rejected']
const DAY = 86_400_000
const EARLY = 10 * 60_000
const LATE = 3 * 60_000

const REPLY_HINTS: [string, RegExp][] = [
  ['google', /gsmtp|google\.com/i],
  ['microsoft', /outlook\.com|office365|\bOLC\b/i],
  ['yahoo', /yahoo/i],
  ['gmx', /gmx\.|web\.de|Nemesis/i],
  ['apple', /icloud|apple\.com/i],
  ['telekom', /t-online/i],
]

export function addressOf(value: string): string {
  return (/<([^<>]+)>\s*$/.exec(value)?.[1] ?? value).trim().toLowerCase()
}

function providerOf(rcpt: string, relay: string | null | undefined, reply: string | null | undefined, before: string | undefined): string {
  const hint = reply ? REPLY_HINTS.find(([, pattern]) => pattern.test(reply))?.[0] : undefined
  if (hint) return hint
  const detected = detectProvider(relay ?? null, domainOf(rcpt))
  return detected === 'other' && before ? before : detected
}

export class ServiceIngest {
  readonly #ledger: Ledger
  readonly #options: ServiceOptions

  constructor(ledger: Ledger, options: ServiceOptions) {
    this.#ledger = ledger
    this.#options = options
  }

  ingest(origin: Origin, events: ServiceEvent[]): Promise<number> {
    const ordered = events.filter((event) => Number.isFinite(event.at) && (event.rcpt || LOOSE.has(event.kind))).sort((a, b) => a.at - b.at)
    return this.#ledger.batch(async () => {
      let added = 0
      for (const event of ordered) {
        const fresh = await this.#ledger.db.run('INSERT INTO seen (ref, at) VALUES (?, ?) ON CONFLICT (ref) DO NOTHING', [
          `${origin.type}:${event.ref}`,
          event.at,
        ])
        if (fresh === 0) continue
        await this.#apply(origin, event)
        added++
      }
      return added
    })
  }

  async #apply(origin: Origin, event: ServiceEvent) {
    const message = await this.#message(origin, event)
    switch (event.kind) {
      case 'sent':
        return this.#sent(origin, message, event)
      case 'delivered':
        return this.#delivered(origin, message, event)
      case 'deferred':
        return this.#deferred(origin, message, event)
      case 'bounced':
        return this.#bounced(origin, message, event)
      case 'complaint':
        return this.#complaint(origin, message, event)
      default:
        return this.#engaged(origin, message, event.kind, event)
    }
  }

  async #message(origin: Origin, event: ServiceEvent): Promise<number> {
    const known = await findMessage(this.#ledger, origin.type, event)
    if (known !== null) {
      const row = await this.#ledger.message(known)
      const missing = {
        ...(row.remote_id === null && event.remoteId ? { remote_id: event.remoteId } : {}),
        ...(row.via === null ? { via: origin.type } : {}),
        ...(row.subject === null && event.subject && this.#options.keepSubjects() ? { subject: event.subject } : {}),
      }
      await this.#ledger.patchMessage(known, missing)
      return known
    }
    const at = event.sentAt ?? event.at
    const sender = event.sender ? addressOf(event.sender) : null
    const id = await this.#ledger.createMessage({
      source: origin.type,
      direction: 'out',
      status: 'relayed',
      via: origin.type,
      remote_id: event.remoteId,
      message_id: event.messageId ?? null,
      sender,
      from_header: event.from ? addressOf(event.from) : null,
      subject: this.#options.keepSubjects() ? (event.subject ?? null) : null,
      nrcpt: event.recipients ?? null,
      service: event.stream ?? origin.type,
      first_at: at,
    })
    await this.#ledger.addEvent(id, null, at, 'accepted', SERVICES[origin.type].title, { service: origin.type })
    return id
  }

  async #upsert(origin: Origin, message: number, event: ServiceEvent, patch: DeliveryPatch): Promise<DeliveryRow> {
    const address = addressOf(event.rcpt!)
    const known = await this.#ledger.findDelivery(message, address)
    const place = { via: origin.type, account: origin.id }
    if (known) return this.#ledger.patchDelivery(known, { ...patch, ...place, last_at: Math.max(event.at, known.first_at) })
    const owner = await this.#ledger.message(message)
    const id = await this.#ledger.createDelivery({
      status: 'relayed',
      attempts: 1,
      ...patch,
      ...place,
      message,
      rcpt: address,
      source: owner.source,
      direction: 'out',
      own_domain: owner.sender_domain,
      provider: patch.provider ?? providerOf(address, event.relay, null, undefined),
      remote_id: event.remoteId,
      first_at: event.at,
    })
    return (await this.#ledger.db.get<DeliveryRow>('SELECT * FROM deliveries WHERE id = ?', [id]))!
  }

  #before(message: number, event: ServiceEvent) {
    return this.#ledger.findDelivery(message, addressOf(event.rcpt!))
  }

  async #sent(origin: Origin, message: number, event: ServiceEvent) {
    const before = await this.#before(message, event)
    if (!before) await this.#upsert(origin, message, event, { status: 'relayed' })
    else if (before.account === null) await this.#ledger.patchDelivery(before, { via: origin.type, account: origin.id })
    await this.#ledger.settle(message, event.at)
  }

  async #delivered(origin: Origin, message: number, event: ServiceEvent) {
    const before = await this.#before(message, event)
    if (before?.status === 'bounced') return
    const reply = event.reply ?? null
    const row = await this.#upsert(origin, message, event, {
      status: 'delivered',
      provider: providerOf(event.rcpt!, event.relay, reply, before?.provider),
      relay_host: before?.relay_host ?? event.relay ?? null,
      relay_ip: event.ip ?? before?.relay_ip ?? null,
      response: reply ?? before?.response ?? null,
      dsn: /\b(2\.\d{1,3}\.\d{1,3})\b/.exec(reply ?? '')?.[1] ?? null,
      code: 250,
      category: null,
      kind: null,
      delay: event.delay ?? (event.sentAt && !event.rough ? Math.max(0, (event.at - event.sentAt) / 1000) : (before?.delay ?? null)),
    })
    await this.#ledger.addEvent(message, row.id, event.at, 'delivered', reply, { via: origin.type, ...event.data })
    await this.#ledger.settle(message, event.at)
  }

  async #bounced(origin: Origin, message: number, event: ServiceEvent) {
    const before = await this.#before(message, event)
    const response = event.reply ?? event.note ?? null
    const found = classifyFailure({ text: response ?? '', dsn: event.dsn ?? null })
    const category = event.category ?? found.category
    const blocking = category === 'suppressed' || category === 'spam_content' || category === 'policy'
    const base = category === found.category ? found.kind : blocking ? 'block' : found.kind
    const kind = base === 'block' ? 'block' : (event.failure ?? base)
    const row = await this.#upsert(origin, message, event, {
      status: 'bounced',
      provider: providerOf(event.rcpt!, event.relay, response, before?.provider),
      relay_ip: event.ip ?? before?.relay_ip ?? null,
      response,
      dsn: found.dsn ?? event.dsn ?? null,
      code: found.code,
      category,
      kind,
    })
    await this.#ledger.addEvent(message, row.id, event.at, 'bounced', response, { via: origin.type, category, ...event.data })
    await this.#ledger.settle(message, event.at)
  }

  async #deferred(origin: Origin, message: number, event: ServiceEvent) {
    const before = await this.#before(message, event)
    if (before && FINAL.includes(before.status)) return
    const response = event.reply ?? event.note ?? null
    const found = classifyFailure({ text: response ?? '', dsn: event.dsn ?? null })
    const row = await this.#upsert(origin, message, event, {
      status: 'deferred',
      dsn: found.dsn,
      code: found.code,
      response,
      category: event.category ?? found.category,
      kind: 'soft',
      attempts: (before?.attempts ?? 0) + 1,
    })
    await this.#ledger.addEvent(message, row.id, event.at, 'deferred', response, { via: origin.type, ...event.data })
    await this.#ledger.settle(message, event.at)
  }

  async #complaint(origin: Origin, message: number, event: ServiceEvent) {
    const row = (await this.#before(message, event)) ?? (await this.#upsert(origin, message, event, { status: 'delivered' }))
    if (row.complaint_at === null) await this.#ledger.patchDelivery(row, { complaint_at: event.at })
    await this.#ledger.addEvent(message, row.id, event.at, 'complaint', event.note ?? null, { via: origin.type, ...event.data })
    await this.#ledger.settle(message, event.at)
  }

  async #engaged(origin: Origin, message: number, kind: 'opened' | 'clicked' | 'unsubscribed', event: ServiceEvent) {
    const row = event.rcpt ? await this.#before(message, event) : undefined
    const field = kind === 'opened' ? 'opened_at' : kind === 'clicked' ? 'clicked_at' : null
    if (row && field && row[field] === null) await this.#ledger.patchDelivery(row, { [field]: event.at })
    await this.#ledger.addEvent(message, row?.id ?? null, event.at, kind, event.note ?? null, { via: origin.type, ...event.data })
  }
}

type Trace = Pick<ServiceEvent, 'remoteId' | 'messageId' | 'rcpt' | 'at' | 'sentAt' | 'subject'>

async function findMessage(ledger: Ledger, type: ServiceType, trace: Trace): Promise<number | null> {
  const { db } = ledger
  const own = "CASE WHEN source = 'server' THEN 0 ELSE 1 END"
  if (trace.remoteId) {
    const direct = await db.value<number>(`SELECT id FROM messages WHERE remote_id = ? AND via = ? ORDER BY ${own}, id LIMIT 1`, [
      trace.remoteId,
      type,
    ])
    if (direct !== undefined) return direct
    const single = await db.value<number>('SELECT message FROM deliveries WHERE remote_id = ? AND via = ? ORDER BY id LIMIT 1', [
      trace.remoteId,
      type,
    ])
    if (single !== undefined) return single
  }
  if (trace.messageId) {
    const named = await db.value<number>(
      `SELECT id FROM messages WHERE message_id = :id AND direction IN ('out', 'forward') AND (via = :type OR via IS NULL)
       AND first_at BETWEEN :from AND :to ORDER BY ${own}, id LIMIT 1`,
      { id: trace.messageId, type, from: trace.at - 14 * DAY, to: trace.at + DAY },
    )
    if (named !== undefined) return named
  }
  return trace.rcpt ? findByRecipient(ledger, type, trace, "m.source = 'server'") : null
}

async function findByRecipient(ledger: Ledger, type: ServiceType, trace: Trace, scope: string): Promise<number | null> {
  const at = trace.sentAt ?? trace.at
  const rows = await ledger.db.all<{ message: number; subject: string | null }>(
    `SELECT d.message AS message, m.subject AS subject FROM deliveries d JOIN messages m ON m.id = d.message
     WHERE d.via = :type AND d.rcpt = :rcpt AND ${scope} AND m.remote_id IS NULL AND d.first_at BETWEEN :from AND :to
     ORDER BY abs(d.first_at - :at) LIMIT 5`,
    { type, rcpt: addressOf(trace.rcpt!), at, from: at - EARLY, to: at + LATE },
  )
  return rows.find((row) => !row.subject || !trace.subject || row.subject === trace.subject)?.message ?? null
}

export async function adoptServiceMessage(ledger: Ledger, type: ServiceType, message: MessageRow, rcpt: string, at: number) {
  const { db } = ledger
  const other =
    (message.remote_id
      ? await db.value<number>('SELECT id FROM messages WHERE remote_id = ? AND source = ? AND id <> ?', [
          message.remote_id,
          type,
          message.id,
        ])
      : undefined) ??
    (message.message_id
      ? await db.value<number>('SELECT id FROM messages WHERE message_id = ? AND source = ? AND id <> ? ORDER BY id LIMIT 1', [
          message.message_id,
          type,
          message.id,
        ])
      : undefined) ??
    (await db.value<number>(
      `SELECT m.id FROM messages m JOIN deliveries d ON d.message = m.id
       WHERE m.source = :type AND d.rcpt = :rcpt AND m.first_at BETWEEN :from AND :to AND (m.subject IS NULL OR :subject = '' OR m.subject = :subject)
       ORDER BY abs(m.first_at - :at) LIMIT 1`,
      { type, rcpt: addressOf(rcpt), at, from: at - LATE, to: at + LATE, subject: message.subject ?? '' },
    ))
  if (other === undefined) return
  const theirs = await ledger.message(other)
  for (const row of await ledger.deliveries(other)) {
    const ours = await ledger.findDelivery(message.id, row.rcpt)
    if (ours && row.status !== 'relayed') {
      await ledger.patchDelivery(ours, {
        status: row.status,
        via: row.via,
        account: row.account,
        remote_id: row.remote_id,
        dsn: row.dsn,
        code: row.code,
        response: row.response,
        category: row.category,
        kind: row.kind,
        complaint_at: row.complaint_at,
        opened_at: row.opened_at,
        clicked_at: row.clicked_at,
        last_at: Math.max(ours.first_at, row.last_at),
      })
    }
    if (ours) await ledger.discardDelivery(row)
    else await db.run('UPDATE deliveries SET message = ?, source = ? WHERE id = ?', [message.id, message.source, row.id])
  }
  await db.run('UPDATE events SET message = ?, delivery = NULL WHERE message = ?', [message.id, other])
  await db.run('DELETE FROM messages WHERE id = ?', [other])
  if (message.remote_id === null && theirs.remote_id) await ledger.patchMessage(message.id, { remote_id: theirs.remote_id })
  await ledger.settle(message.id, at)
}
