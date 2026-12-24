import { isPrivateAddress } from '../lib/net.ts'
import { Recent } from '../lib/recent.ts'
import { classifyFailure, classifyReject } from '../parsers/failure.ts'
import { parsePostfix, queueIdOf, type PostfixEvent, type RawLog } from '../parsers/postfix.ts'
import { serviceOfHost } from '../../shared/routes.ts'
import type { ServiceType } from '../../shared/services.ts'
import { detectProvider, remoteIdIn } from '../parsers/provider.ts'
import type { Direction, Status } from '../../shared/status.ts'
import { domainOf, type DeliveryPatch, type Ledger, type MessageRow } from './ledger.ts'
import { adoptServiceMessage } from './services.ts'

const LINGER = 5000
const QUEUE_LIFETIME = 8 * 86_400_000
const TLS_MEMORY = 10 * 60_000
const SUBMISSION = new Set(['submission', 'smtps', 'sogo', 'pickup', 'quarantine', 'bcc'])
const SETTLED: Status[] = ['delivered', 'bounced', 'expired']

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
  expects: (type: ServiceType) => boolean
  keepLogs: () => boolean
}

export class PostfixIngest {
  readonly #ledger: Ledger
  readonly #options: PostfixOptions
  readonly #open = new Recent<Handle>(20_000)
  readonly #tls = new Recent<TlsInfo>(5000)

  constructor(ledger: Ledger, options: PostfixOptions) {
    this.#ledger = ledger
    this.#options = options
  }

  async ingest(lines: RawLog[]) {
    const keep = this.#options.keepLogs()
    await this.#ledger.batch(async () => {
      if (keep) {
        await this.#ledger.db.insertMany(
          'logs',
          ['at', 'service', 'program', 'priority', 'qid', 'message'],
          lines.map((line) => [line.time, 'postfix', line.program, line.priority, queueIdOf(line.message), line.message]),
        )
      }
      for (const line of lines) {
        const event = parsePostfix(line)
        if (event) await this.apply(event, line.time)
      }
    })
  }

  async apply(event: PostfixEvent, at: number) {
    switch (event.kind) {
      case 'client':
        return this.#onClient(event, at)
      case 'pickup':
        await this.#create(event.qid, at, { service: 'pickup', sender: event.sender || null, sender_domain: domainOf(event.sender) })
        return
      case 'cleanup':
        return this.#onCleanup(event, at)
      case 'queued':
        return this.#onQueued(event, at)
      case 'delivery':
        return this.#onDelivery(event, at)
      case 'attempt':
        return this.#ledger.addEvent(await this.#resolve(event.qid, at), null, at, 'attempt', event.response, {
          host: event.host,
          ip: event.ip,
        })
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
        await this.#ledger.db.insert('auth_failures', {
          at,
          service: event.service,
          ip: event.ip,
          host: event.host,
          method: event.method,
          login: event.user,
        })
        return
      case 'screen':
        return
    }
  }

  async #create(qid: string | null, at: number, patch: Partial<MessageRow>): Promise<number> {
    const id = await this.#ledger.createMessage({ source: 'server', direction: 'in', status: 'queued', first_at: at, ...patch, qid })
    if (qid) this.#open.set(qid, { id, closedAt: null })
    return id
  }

  async #lookup(qid: string, at: number, fresh: boolean): Promise<number | null> {
    let handle = this.#open.get(qid)
    if (!handle) {
      const row = await this.#ledger.db.get<{ id: number; closed_at: number | null; last_at: number }>(
        'SELECT id, closed_at, last_at FROM messages WHERE qid = ? ORDER BY first_at DESC, id DESC LIMIT 1',
        [qid],
      )
      if (row && at - row.last_at < QUEUE_LIFETIME) {
        handle = { id: row.id, closedAt: row.closed_at }
        this.#open.set(qid, handle)
      }
    }
    if (!handle) return null
    if (handle.closedAt === null) return handle.id
    return !fresh && at - handle.closedAt <= LINGER ? handle.id : null
  }

  async #resolve(qid: string, at: number, fresh = false): Promise<number> {
    return (await this.#lookup(qid, at, fresh)) ?? this.#create(qid, at, {})
  }

  async #onClient(event: Of<'client'>, at: number) {
    const tls = this.#tls.get(`in|${event.ip}`)
    const id = await this.#create(event.qid, at, {
      service: event.service,
      client_host: event.host === 'unknown' ? null : event.host,
      client_ip: event.ip || null,
      login: event.user?.toLowerCase() ?? null,
      direction: event.user || SUBMISSION.has(event.service) ? 'out' : 'in',
      tls: tls && at - tls.at < TLS_MEMORY ? `${tls.protocol} ${tls.cipher}` : null,
    })
    await this.#ledger.addEvent(id, null, at, 'accepted', event.host === 'unknown' ? event.ip : event.host, {
      ip: event.ip,
      user: event.user,
      service: event.service,
    })
  }

  async #onCleanup(event: Of<'cleanup'>, at: number) {
    const id = (await this.#lookup(event.qid, at, true)) ?? (await this.#create(event.qid, at, { service: 'local' }))
    await this.#ledger.patchMessage(id, { message_id: event.messageId || null })
    const scan = await this.#ledger.db.get<{ id: number }>(
      'SELECT id FROM scans WHERE message IS NULL AND message_id = ? AND at BETWEEN ? AND ? ORDER BY at DESC LIMIT 1',
      [event.messageId, at - 15 * 60_000, at + 15 * 60_000],
    )
    if (scan) await linkScan(this.#ledger, scan.id, id)
  }

  async #onQueued(event: Of<'queued'>, at: number) {
    const id = await this.#resolve(event.qid, at, true)
    const message = await this.#ledger.message(id)
    const system = event.sender === '' && message.client_ip === null
    await this.#ledger.patchMessage(id, {
      sender: event.sender,
      sender_domain: domainOf(event.sender),
      size: event.size,
      nrcpt: event.nrcpt,
      ...(system ? { direction: 'system' as const, service: 'dsn' } : {}),
    })
    if (message.sender === null) await this.#ledger.addEvent(id, null, at, 'queued', null, { size: event.size, nrcpt: event.nrcpt })
  }

  #directionOf(message: MessageRow, agent: Of<'delivery'>['agent']): Direction {
    if (message.direction === 'system') return 'system'
    const trusted = message.login !== null || SUBMISSION.has(message.service ?? '')
    if (agent === 'local') return trusted ? 'internal' : 'in'
    if (trusted || message.client_ip === null || isPrivateAddress(message.client_ip)) return 'out'
    return 'forward'
  }

  #ownDomain(direction: Direction, message: MessageRow, rcpt: string, origTo: string | null): string | null {
    if (direction === 'out') return message.sender_domain ?? domainOf(message.login)
    if (direction === 'system') return null
    return domainOf(origTo ?? rcpt)
  }

  async #onDelivery(event: Of<'delivery'>, at: number) {
    if (event.status === 'deliverable' || event.status === 'undeliverable') return
    const id = await this.#resolve(event.qid, at)
    const message = await this.#ledger.message(id)
    const direction = this.#directionOf(message, event.agent)
    const known = await this.#ledger.findDelivery(id, event.rcpt)
    const via = event.status === 'sent' ? serviceOfHost(event.relay?.host) : null
    const remoteId = via ? remoteIdIn(via, event.response) : null
    const reported = via !== null && known !== undefined && known.via === via && SETTLED.includes(known.status) ? known : null
    const status: Status =
      event.status === 'sent' ? (reported?.status ?? (via && this.#options.expects(via) ? 'relayed' : 'delivered')) : event.status
    const failure = event.status === 'sent' ? null : classifyFailure({ text: event.response, dsn: event.dsn })
    const tls = event.relay ? this.#tls.get(`out|${event.relay.ip}|${event.relay.port}`) : undefined
    const [a, b, c, d] = event.delays
    const patch: DeliveryPatch = {
      status,
      direction,
      own_domain: this.#ownDomain(direction, message, event.rcpt, event.origTo),
      provider: event.agent === 'local' ? 'local' : detectProvider(event.relay?.host ?? null, domainOf(event.rcpt)),
      relay_host: event.relay?.host ?? known?.relay_host ?? null,
      relay_ip: event.relay?.ip ?? known?.relay_ip ?? null,
      relay_port: event.relay?.port ?? known?.relay_port ?? null,
      dsn: reported?.dsn ?? failure?.dsn ?? event.dsn,
      code: reported?.code ?? failure?.code ?? (event.status === 'sent' ? 250 : null),
      response: reported?.response ?? event.response,
      category: reported?.category ?? failure?.category ?? null,
      kind: reported?.kind ?? failure?.kind ?? null,
      delay: event.delay,
      delay_a: a,
      delay_b: b,
      delay_c: c,
      delay_d: d,
      attempts: (known?.attempts ?? 0) + 1,
      via,
      account: reported?.account ?? null,
      remote_id: reported?.remote_id ?? remoteId,
      last_at: reported ? Math.max(at, reported.last_at) : at,
      ...(tls && at - tls.at < TLS_MEMORY ? { tls_protocol: tls.protocol, tls_cipher: tls.cipher, tls_trust: tls.trust } : {}),
    }
    const delivery = known
      ? (await this.#ledger.patchDelivery(known, patch)).id
      : await this.#ledger.createDelivery({
          ...patch,
          message: id,
          rcpt: event.rcpt,
          orig_to: event.origTo,
          source: 'server',
          direction,
          status,
          provider: patch.provider!,
          first_at: at,
        })
    if (via) await this.#ledger.patchMessage(id, { via, ...(remoteId ? { remote_id: remoteId } : {}) })
    await this.#ledger.addEvent(id, delivery, at, reported ? 'relayed' : status, event.response, {
      relay: event.relay,
      dsn: event.dsn,
      delays: event.delays,
      ...(failure ? { category: failure.category } : {}),
    })
    await this.#ledger.settle(id, at)
    if (via && !reported) await adoptServiceMessage(this.#ledger, via, await this.#ledger.message(id), event.rcpt, at)
  }

  async #onExpired(event: Of<'expired'>, at: number) {
    const id = await this.#resolve(event.qid, at)
    for (const delivery of await this.#ledger.deliveries(id)) {
      if (delivery.status !== 'deferred' && delivery.status !== 'queued') continue
      await this.#ledger.patchDelivery(delivery, { status: 'expired', last_at: at })
      await this.#ledger.addEvent(id, delivery.id, at, 'expired', delivery.response, { category: delivery.category })
    }
    await this.#ledger.settle(id, at)
  }

  async #onRemoved(event: Of<'removed'>, at: number) {
    const id = await this.#lookup(event.qid, at, false)
    if (id === null) return
    const open = (await this.#ledger.deliveries(id)).filter((delivery) => ['deferred', 'queued', 'held'].includes(delivery.status))
    for (const delivery of open) await this.#ledger.patchDelivery(delivery, { status: event.manual ? 'deleted' : 'lost', last_at: at })
    if (event.manual) await this.#ledger.addEvent(id, null, at, 'deleted')
    if (open.length > 0) await this.#ledger.settle(id, at)
    await this.#ledger.patchMessage(id, {
      closed_at: at,
      ...(event.manual && (await this.#ledger.deliveries(id)).length === 0 ? { status: 'deleted' as const } : {}),
    })
    this.#open.set(event.qid, { id, closedAt: at })
  }

  async #onNotice(event: Of<'notice'>, at: number) {
    const id = await this.#resolve(event.qid, at)
    const child =
      (await this.#lookup(event.child, at, false)) ?? (await this.#create(event.child, at, { service: 'dsn', direction: 'system' }))
    await this.#ledger.patchMessage(child, { parent: id, direction: 'system', service: 'dsn' })
    for (const delivery of await this.#ledger.deliveries(child)) {
      if (delivery.direction !== 'system') await this.#ledger.patchDelivery(delivery, { direction: 'system', own_domain: null })
    }
    await this.#ledger.addEvent(id, null, at, 'notice', event.type, { child })
  }

  async #onHold(event: Of<'hold'>, at: number) {
    const id = await this.#resolve(event.qid, at)
    for (const delivery of await this.#ledger.deliveries(id)) {
      if (event.on && ['deferred', 'queued'].includes(delivery.status))
        await this.#ledger.patchDelivery(delivery, { status: 'held', last_at: at })
      if (!event.on && delivery.status === 'held') await this.#ledger.patchDelivery(delivery, { status: 'queued', last_at: at })
    }
    await this.#ledger.addEvent(id, null, at, event.on ? 'held' : 'released')
    await this.#ledger.settle(id, at)
  }

  async #onReject(event: Of<'reject'>, at: number) {
    const permanent = event.code !== null ? event.code >= 500 : (event.dsn ?? '5').startsWith('5')
    const status: Status = permanent ? 'rejected' : 'postponed'
    const existing = event.qid ? await this.#lookup(event.qid, at, false) : null
    const sender = event.sender?.toLowerCase() ?? null
    const id =
      existing ??
      (await this.#create(event.qid, at, {
        service: event.service,
        client_host: event.host,
        client_ip: event.ip,
        status,
      }))
    const message = await this.#ledger.message(id)
    await this.#ledger.patchMessage(id, {
      ...(message.sender === null && sender !== null ? { sender, sender_domain: domainOf(sender) } : {}),
      ...(event.helo ? { helo: event.helo } : {}),
    })
    const outgoing = message.login !== null || SUBMISSION.has(event.service)
    const rcpt = event.rcpt?.toLowerCase() || ''
    const found = classifyReject(`${event.dsn ?? ''} ${event.text}`)
    const reason = event.milter && permanent && found === 'other' ? 'spam' : found
    const direction: Direction = outgoing ? 'out' : 'in'
    const delivery = await this.#ledger.createDelivery({
      message: id,
      source: 'server',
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
    await this.#ledger.addEvent(id, delivery, at, status, event.text, {
      stage: event.stage,
      category: reason,
      code: event.code,
      dsn: event.dsn,
    })
    await this.#ledger.settle(id, at)
    if (event.milter && event.qid) {
      await this.#ledger.patchMessage(id, { closed_at: at })
      this.#open.set(event.qid, { id, closedAt: at })
    }
  }

  #onTls(event: Of<'tls'>, at: number) {
    const key = event.outbound ? `out|${event.ip}|${event.port}` : `in|${event.ip}`
    this.#tls.set(key, { at, protocol: event.protocol, cipher: event.cipher, trust: event.trust })
  }
}

export async function linkScan(ledger: Ledger, scan: number, message: number) {
  const row = await ledger.db.get<{
    at: number
    action: string
    score: number
    required: number | null
    subject: string | null
    from_header: string | null
    duration: number | null
  }>('SELECT at, action, score, required, subject, from_header, duration FROM scans WHERE id = ?', [scan])
  if (!row) return
  await ledger.db.run('UPDATE scans SET message = ? WHERE id = ?', [message, scan])
  await ledger.patchMessage(message, {
    scan,
    action: row.action,
    score: row.score,
    required: row.required,
    subject: row.subject,
    from_header: row.from_header,
  })
  await ledger.addEvent(message, null, row.at, 'scanned', row.action, { score: row.score, required: row.required, duration: row.duration })
}
