import { isPrivateAddress } from '../lib/net.ts'
import { classifyFailure, classifyReject } from '../parsers/failure.ts'
import { parsePostfix, queueIdOf, type PostfixEvent, type RawLog } from '../parsers/postfix.ts'
import { detectProvider, isSesRelay } from '../parsers/provider.ts'
import type { Direction, Status } from '../../shared/status.ts'
import { domainOf, type DeliveryPatch, type Ledger, type MessageRow } from './ledger.ts'

const LINGER = 5000
const QUEUE_LIFETIME = 8 * 86_400_000
const TLS_MEMORY = 10 * 60_000
const SUBMISSION = new Set(['submission', 'smtps', 'sogo', 'pickup', 'quarantine', 'bcc'])
const SES_REPLY = /\bOk ([0-9a-f]{16}-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}-\d{6})/i

type Of<K extends PostfixEvent['kind']> = Extract<PostfixEvent, { kind: K }>

interface Handle {
  id: number
  closedAt: number | null
}

interface TlsInfo {
  at: number
  protocol: string
  cipher: string
  trust: string
}

export interface PostfixOptions {
  expectSesEvents: () => boolean
  keepLogs: () => boolean
}

export class PostfixIngest {
  readonly #ledger: Ledger
  readonly #options: PostfixOptions
  readonly #open = new Map<string, Handle>()
  readonly #tls = new Map<string, TlsInfo>()

  constructor(ledger: Ledger, options: PostfixOptions) {
    this.#ledger = ledger
    this.#options = options
  }

  ingest(lines: RawLog[]) {
    const keep = this.#options.keepLogs()
    this.#ledger.batch(() => {
      for (const line of lines) {
        if (keep) {
          this.#ledger.db.run('INSERT INTO logs (at, service, program, priority, qid, message) VALUES (?, ?, ?, ?, ?, ?)', [
            line.time,
            'postfix',
            line.program,
            line.priority,
            queueIdOf(line.message),
            line.message,
          ])
        }
        const event = parsePostfix(line)
        if (event) this.apply(event, line.time)
      }
    })
  }

  apply(event: PostfixEvent, at: number) {
    switch (event.kind) {
      case 'client':
        return this.#onClient(event, at)
      case 'pickup':
        return void this.#create(event.qid, at, { service: 'pickup', sender: event.sender || null, sender_domain: domainOf(event.sender) })
      case 'cleanup':
        return this.#onCleanup(event, at)
      case 'queued':
        return this.#onQueued(event, at)
      case 'delivery':
        return this.#onDelivery(event, at)
      case 'attempt':
        return this.#ledger.addEvent(this.#resolve(event.qid, at), null, at, 'attempt', event.response, { host: event.host, ip: event.ip })
      case 'expired':
        return this.#onExpired(event, at)
      case 'removed':
        return this.#onRemoved(event, at)
      case 'notice':
        return this.#onNotice(event, at)
      case 'hold':
        return this.#onHold(event, at)
      case 'reject':
        return this.#onReject(event, at)
      case 'tls':
        return this.#onTls(event, at)
      case 'auth_failed':
        return void this.#ledger.db.run('INSERT INTO auth_failures (at, service, ip, host, method, user) VALUES (?, ?, ?, ?, ?, ?)', [
          at,
          event.service,
          event.ip,
          event.host,
          event.method,
          event.user,
        ])
      case 'screen':
        return
    }
  }

  #create(qid: string | null, at: number, patch: Partial<MessageRow>): number {
    const id = this.#ledger.createMessage({ source: 'mailcow', direction: 'in', status: 'queued', first_at: at, ...patch, qid })
    if (qid) this.#remember(qid, { id, closedAt: null })
    return id
  }

  #remember(qid: string, handle: Handle) {
    this.#open.delete(qid)
    this.#open.set(qid, handle)
    if (this.#open.size > 20_000) this.#open.delete(this.#open.keys().next().value!)
  }

  #lookup(qid: string, at: number, fresh: boolean): number | null {
    let handle = this.#open.get(qid)
    if (!handle) {
      const row = this.#ledger.db.get<{ id: number; closed_at: number | null; last_at: number }>(
        'SELECT id, closed_at, last_at FROM messages WHERE qid = ? ORDER BY first_at DESC, id DESC LIMIT 1',
        [qid],
      )
      if (row && at - row.last_at < QUEUE_LIFETIME) {
        handle = { id: row.id, closedAt: row.closed_at }
        this.#remember(qid, handle)
      }
    }
    if (!handle) return null
    if (handle.closedAt === null) return handle.id
    return !fresh && at - handle.closedAt <= LINGER ? handle.id : null
  }

  #resolve(qid: string, at: number, fresh = false): number {
    return this.#lookup(qid, at, fresh) ?? this.#create(qid, at, {})
  }

  #onClient(event: Of<'client'>, at: number) {
    const tls = this.#tls.get(`in|${event.ip}`)
    const id = this.#create(event.qid, at, {
      service: event.service,
      client_host: event.host === 'unknown' ? null : event.host,
      client_ip: event.ip || null,
      user: event.user?.toLowerCase() ?? null,
      direction: event.user || SUBMISSION.has(event.service) ? 'out' : 'in',
      tls: tls && at - tls.at < TLS_MEMORY ? `${tls.protocol} ${tls.cipher}` : null,
    })
    this.#ledger.addEvent(id, null, at, 'accepted', event.host === 'unknown' ? event.ip : event.host, {
      ip: event.ip,
      user: event.user,
      service: event.service,
    })
  }

  #onCleanup(event: Of<'cleanup'>, at: number) {
    const id = this.#lookup(event.qid, at, true) ?? this.#create(event.qid, at, { service: 'local' })
    this.#ledger.patchMessage(id, { message_id: event.messageId || null })
    const scan = this.#ledger.db.get<{ id: number }>(
      'SELECT id FROM scans WHERE message IS NULL AND message_id = ? AND at BETWEEN ? AND ? ORDER BY at DESC LIMIT 1',
      [event.messageId, at - 15 * 60_000, at + 15 * 60_000],
    )
    if (scan) linkScan(this.#ledger, scan.id, id)
  }

  #onQueued(event: Of<'queued'>, at: number) {
    const id = this.#resolve(event.qid, at, true)
    const message = this.#ledger.message(id)
    const system = event.sender === '' && message.client_ip === null
    this.#ledger.patchMessage(id, {
      sender: event.sender,
      sender_domain: domainOf(event.sender),
      size: event.size,
      nrcpt: event.nrcpt,
      ...(system ? { direction: 'system' as const, service: 'dsn' } : {}),
    })
    if (message.sender === null) this.#ledger.addEvent(id, null, at, 'queued', null, { size: event.size, nrcpt: event.nrcpt })
  }

  #directionOf(message: MessageRow, agent: Of<'delivery'>['agent']): Direction {
    if (message.direction === 'system') return 'system'
    const trusted = message.user !== null || SUBMISSION.has(message.service ?? '')
    if (agent === 'local') return trusted ? 'internal' : 'in'
    if (trusted || message.client_ip === null || isPrivateAddress(message.client_ip)) return 'out'
    return 'forward'
  }

  #ownDomain(direction: Direction, message: MessageRow, rcpt: string, origTo: string | null): string | null {
    if (direction === 'out') return message.sender_domain ?? domainOf(message.user)
    if (direction === 'system') return null
    return domainOf(origTo ?? rcpt)
  }

  #onDelivery(event: Of<'delivery'>, at: number) {
    if (event.status === 'deliverable' || event.status === 'undeliverable') return
    const id = this.#resolve(event.qid, at)
    const message = this.#ledger.message(id)
    const direction = this.#directionOf(message, event.agent)
    const viaSes = event.status === 'sent' && isSesRelay(event.relay?.host ?? null)
    const sesId = viaSes ? (SES_REPLY.exec(event.response)?.[1]?.toLowerCase() ?? null) : null
    const status: Status =
      event.status === 'sent'
        ? sesId && this.#options.expectSesEvents()
          ? 'relayed'
          : 'delivered'
        : event.status === 'deferred'
          ? 'deferred'
          : event.status
    const failure = event.status === 'sent' ? null : classifyFailure({ text: event.response, dsn: event.dsn })
    const tls = event.relay ? this.#tls.get(`out|${event.relay.ip}|${event.relay.port}`) : undefined
    const [a, b, c, d] = event.delays
    const known = this.#ledger.findDelivery(id, event.rcpt)
    const patch: DeliveryPatch = {
      status,
      direction,
      own_domain: this.#ownDomain(direction, message, event.rcpt, event.origTo),
      provider: event.agent === 'local' ? 'local' : detectProvider(event.relay?.host ?? null, domainOf(event.rcpt)),
      relay_host: event.relay?.host ?? known?.relay_host ?? null,
      relay_ip: event.relay?.ip ?? known?.relay_ip ?? null,
      relay_port: event.relay?.port ?? known?.relay_port ?? null,
      dsn: failure?.dsn ?? event.dsn,
      code: failure?.code ?? (event.status === 'sent' ? 250 : null),
      response: event.response,
      category: failure?.category ?? null,
      kind: failure?.kind ?? null,
      delay: event.delay,
      delay_a: a,
      delay_b: b,
      delay_c: c,
      delay_d: d,
      attempts: (known?.attempts ?? 0) + 1,
      ses_id: sesId,
      last_at: at,
      ...(tls && at - tls.at < TLS_MEMORY ? { tls_protocol: tls.protocol, tls_cipher: tls.cipher, tls_trust: tls.trust } : {}),
    }
    const delivery = known
      ? this.#ledger.patchDelivery(known, patch).id
      : this.#ledger.createDelivery({
          ...patch,
          message: id,
          rcpt: event.rcpt,
          orig_to: event.origTo,
          source: 'mailcow',
          direction,
          status,
          provider: patch.provider!,
          first_at: at,
        })
    if (sesId) this.#ledger.patchMessage(id, { ses_id: sesId })
    this.#ledger.addEvent(id, delivery, at, status, event.response, {
      relay: event.relay,
      dsn: event.dsn,
      delays: event.delays,
      ...(failure ? { category: failure.category } : {}),
    })
    this.#ledger.settle(id, at)
    if (sesId) adoptSesMessage(this.#ledger, sesId, id, at)
  }

  #onExpired(event: Of<'expired'>, at: number) {
    const id = this.#resolve(event.qid, at)
    for (const delivery of this.#ledger.deliveries(id)) {
      if (delivery.status !== 'deferred' && delivery.status !== 'queued') continue
      this.#ledger.patchDelivery(delivery, { status: 'expired', last_at: at })
      this.#ledger.addEvent(id, delivery.id, at, 'expired', delivery.response, { category: delivery.category })
    }
    this.#ledger.settle(id, at)
  }

  #onRemoved(event: Of<'removed'>, at: number) {
    const id = this.#lookup(event.qid, at, false)
    if (id === null) return
    const open = this.#ledger.deliveries(id).filter((delivery) => ['deferred', 'queued', 'held'].includes(delivery.status))
    for (const delivery of open) this.#ledger.patchDelivery(delivery, { status: event.manual ? 'deleted' : 'lost', last_at: at })
    if (event.manual) this.#ledger.addEvent(id, null, at, 'deleted')
    if (open.length > 0) this.#ledger.settle(id, at)
    this.#ledger.patchMessage(id, {
      closed_at: at,
      ...(event.manual && this.#ledger.deliveries(id).length === 0 ? { status: 'deleted' as const } : {}),
    })
    this.#remember(event.qid, { id, closedAt: at })
  }

  #onNotice(event: Of<'notice'>, at: number) {
    const id = this.#resolve(event.qid, at)
    const child = this.#lookup(event.child, at, false) ?? this.#create(event.child, at, { service: 'dsn', direction: 'system' })
    this.#ledger.patchMessage(child, { parent: id, direction: 'system', service: 'dsn' })
    for (const delivery of this.#ledger.deliveries(child)) {
      if (delivery.direction !== 'system') this.#ledger.patchDelivery(delivery, { direction: 'system', own_domain: null })
    }
    this.#ledger.addEvent(id, null, at, 'notice', event.type, { child })
  }

  #onHold(event: Of<'hold'>, at: number) {
    const id = this.#resolve(event.qid, at)
    for (const delivery of this.#ledger.deliveries(id)) {
      if (event.on && ['deferred', 'queued'].includes(delivery.status))
        this.#ledger.patchDelivery(delivery, { status: 'held', last_at: at })
      if (!event.on && delivery.status === 'held') this.#ledger.patchDelivery(delivery, { status: 'queued', last_at: at })
    }
    this.#ledger.addEvent(id, null, at, event.on ? 'held' : 'released')
    this.#ledger.settle(id, at)
  }

  #onReject(event: Of<'reject'>, at: number) {
    const permanent = event.code !== null ? event.code >= 500 : (event.dsn ?? '5').startsWith('5')
    const status: Status = permanent ? 'rejected' : 'postponed'
    const existing = event.qid ? this.#lookup(event.qid, at, false) : null
    const sender = event.sender?.toLowerCase() ?? null
    const id =
      existing ??
      this.#create(event.qid, at, {
        service: event.service,
        client_host: event.host,
        client_ip: event.ip,
        status,
      })
    const message = this.#ledger.message(id)
    this.#ledger.patchMessage(id, {
      ...(message.sender === null && sender !== null ? { sender, sender_domain: domainOf(sender) } : {}),
      ...(event.helo ? { helo: event.helo } : {}),
    })
    const outgoing = message.user !== null || SUBMISSION.has(event.service)
    const rcpt = event.rcpt?.toLowerCase() || ''
    const found = classifyReject(`${event.dsn ?? ''} ${event.text}`)
    const reason = event.milter && permanent && found === 'other' ? 'spam' : found
    const direction: Direction = outgoing ? 'out' : 'in'
    const delivery = this.#ledger.createDelivery({
      message: id,
      source: 'mailcow',
      direction,
      status,
      rcpt,
      own_domain: outgoing ? domainOf(sender) : domainOf(rcpt),
      provider: outgoing ? 'other' : 'local',
      dsn: event.dsn,
      code: event.code,
      response: event.text,
      category: reason,
      attempts: 1,
      first_at: at,
    })
    this.#ledger.addEvent(id, delivery, at, status, event.text, { stage: event.stage, category: reason, code: event.code, dsn: event.dsn })
    this.#ledger.settle(id, at)
    if (event.milter && event.qid) {
      this.#ledger.patchMessage(id, { closed_at: at })
      this.#remember(event.qid, { id, closedAt: at })
    }
  }

  #onTls(event: Of<'tls'>, at: number) {
    const key = event.outbound ? `out|${event.ip}|${event.port}` : `in|${event.ip}`
    this.#tls.delete(key)
    this.#tls.set(key, { at, protocol: event.protocol, cipher: event.cipher, trust: event.trust })
    if (this.#tls.size > 5000) this.#tls.delete(this.#tls.keys().next().value!)
  }
}

export function linkScan(ledger: Ledger, scan: number, message: number) {
  const row = ledger.db.get<{
    at: number
    action: string
    score: number
    required: number | null
    subject: string | null
    from_header: string | null
    duration: number | null
  }>('SELECT at, action, score, required, subject, from_header, duration FROM scans WHERE id = ?', [scan])
  if (!row) return
  ledger.db.run('UPDATE scans SET message = ? WHERE id = ?', [message, scan])
  ledger.patchMessage(message, {
    scan,
    action: row.action,
    score: row.score,
    required: row.required,
    subject: row.subject,
    from_header: row.from_header,
  })
  ledger.addEvent(message, null, row.at, 'scanned', row.action, { score: row.score, required: row.required, duration: row.duration })
}

export function adoptSesMessage(ledger: Ledger, sesId: string, message: number, at: number) {
  const other = ledger.db.get<{ id: number }>("SELECT id FROM messages WHERE ses_id = ? AND source = 'ses' AND id <> ?", [sesId, message])
  if (!other) return
  for (const theirs of ledger.deliveries(other.id)) {
    const ours = ledger.findDelivery(message, theirs.rcpt)
    if (ours && theirs.status !== 'relayed') {
      ledger.patchDelivery(ours, {
        status: theirs.status,
        dsn: theirs.dsn,
        code: theirs.code,
        response: theirs.response,
        category: theirs.category,
        kind: theirs.kind,
        complaint_at: theirs.complaint_at,
        opened_at: theirs.opened_at,
        clicked_at: theirs.clicked_at,
        last_at: theirs.last_at,
      })
    }
    ledger.discardDelivery(theirs)
  }
  ledger.db.run('UPDATE events SET message = ?, delivery = NULL WHERE message = ?', [message, other.id])
  ledger.db.run('DELETE FROM messages WHERE id = ?', [other.id])
  ledger.settle(message, at)
}
