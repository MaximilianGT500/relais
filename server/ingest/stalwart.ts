import { createHash } from 'node:crypto'
import { serviceOfHost } from '../../shared/routes.ts'
import type { ServiceType } from '../../shared/services.ts'
import type { Direction, ScanAction, Status } from '../../shared/status.ts'
import type { QueueItem } from '../../shared/types.ts'
import { Recent } from '../lib/recent.ts'
import { stalwartId } from '../mail/jmap.ts'
import { classifyFailure, classifyReject } from '../parsers/failure.ts'
import { detectProvider, remoteIdIn } from '../parsers/provider.ts'
import { BUCKET, domainOf, type DeliveryPatch, type DeliveryRow, type Ledger, type MessageRow } from './ledger.ts'
import { adoptServiceMessage } from './services.ts'

export interface StalwartEvent {
  id: string
  createdAt: string
  type: string
  data: Record<string, unknown>
}

export interface StalwartOptions {
  expects: (type: ServiceType) => boolean
  isLocal: (domain: string | null) => boolean
  keepLogs: () => boolean
}

type Verdict = 'pass' | 'fail' | 'none'

interface Session {
  ip: string | null
  listener: string | null
  helo: string | null
  from: string | null
  login: string | null
  tls: string | null
  rcpts: string[]
  checks: Partial<Record<'spf' | 'dkim' | 'dmarc', Verdict>>
}

interface Peer {
  ip: string | null
  port: number | null
  protocol: string | null
  cipher: string | null
}

interface Attempt {
  qid: string | null
  peers: Map<string, Peer>
  last: string | null
}

const OPEN: Status[] = ['queued', 'deferred', 'held']
const LIFETIME = 8 * 86_400_000
const FORGOTTEN = 15 * 60_000
const CHUNK = 400

const REFUSALS: Record<string, string> = {
  'smtp.loop-detected': '450 4.4.6 Too many Received headers. Possible loop detected.',
  'smtp.mail-from-not-allowed': '550 5.7.1 Sender address not allowed.',
  'smtp.mail-from-unauthenticated': '503 5.5.1 You must authenticate first.',
  'smtp.mail-from-unauthorized': '501 5.5.4 You are not allowed to send from this address.',
  'smtp.mailbox-does-not-exist': '550 5.1.1 Mailbox does not exist.',
  'smtp.message-too-large': '552 5.3.4 Message too big for system.',
  'smtp.rate-limit-exceeded': '452 4.4.5 Rate limit exceeded, try again later.',
  'smtp.rcpt-to-greylisted': '452 4.2.2 Greylisted, please try again in a few moments.',
  'smtp.relay-not-allowed': '550 5.7.1 Relay not allowed.',
  'smtp.too-many-recipients': '455 4.5.3 Too many recipients.',
}

const PROBLEMS = new Set([
  'delivery.auth-failed',
  'delivery.connect-error',
  'delivery.ehlo-rejected',
  'delivery.greeting-failed',
  'delivery.implicit-tls-error',
  'delivery.ip-lookup-failed',
  'delivery.mail-from-rejected',
  'delivery.message-rejected',
  'delivery.mx-lookup-failed',
  'delivery.null-mx',
  'delivery.start-tls-error',
])

const text = (value: unknown) => (typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '')
const lower = (value: unknown) => text(value).toLowerCase()
const recipients = (value: unknown): string[] => [value].flat().map(lower).filter(Boolean)
const senderOf = (value: unknown) => lower(value).replace(/^<>$/, '')
const protocolOf = (value: unknown) => text(value).replace(/^TLSv1_/, 'TLSv1.') || null
const cipherOf = (value: unknown) => text(value).replace(/^TLS13_/, 'TLS_') || null

function wordsOf(value: unknown): string {
  if (Array.isArray(value)) return value.map(wordsOf).filter(Boolean).join(', ')
  if (typeof value !== 'object' || value === null) return text(value)
  const { data, type } = value as { type?: unknown; data?: Record<string, unknown> }
  const inner = [data?.code, data?.details, data?.reason, data?.causedBy].map(wordsOf).filter(Boolean)
  return inner.length > 0 ? inner.join(' ') : text(type)
}

function replyOf(raw: string, host: string | null, ip: string | null): string {
  const answer = /^Unexpected response for (.*?): Code: (\d{3})(?:, Enhanced code: (\d\.\d+\.\d+))?, Message: (.*)$/s.exec(raw)
  if (!answer) return raw
  const [, command = '', code, dsn, message] = answer
  const place = host && ip ? `host ${host}[${ip}] said: ` : ''
  const phase = /^(RCPT TO|MAIL FROM|DATA|BDAT|EHLO|STARTTLS|AUTH)/i.exec(command)?.[1]?.toUpperCase()
  return `${place}${code} ${dsn && dsn !== '0.0.0' ? `${dsn} ` : ''}${message}${phase ? ` (in reply to ${phase} command)` : ''}`
}

const verdictOf = (type: string, result: unknown): Verdict => {
  if (type.endsWith('pass')) return 'pass'
  const name = Array.isArray(result) ? (result.length === 0 ? 'none' : '') : text((result as { type?: unknown } | undefined)?.type)
  return name.endsWith('none') ? 'none' : 'fail'
}

function arrange(events: StalwartEvent[]): StalwartEvent[] {
  const births = new Map(
    events
      .filter((event) => /^queue\..+-queued$/.test(event.type))
      .map((event): [string, StalwartEvent] => [text(event.data.queueId), event]),
  )
  const ordered = new Set<StalwartEvent>()
  for (const event of events) {
    const birth = births.get(text(event.data.queueId))
    if (birth) ordered.add(birth)
    ordered.add(event)
  }
  return [...ordered]
}

const hashOf = (event: StalwartEvent) =>
  `stalwart:${createHash('sha1')
    .update(`${event.id}\n${event.type}\n${JSON.stringify(event.data)}`)
    .digest('base64url')}`

function lineOf(event: StalwartEvent): string {
  const parts = Object.entries(event.data)
    .filter(([key]) => key !== 'spanId' && key !== 'queueId')
    .map(([key, value]) => `${key}=${typeof value === 'object' ? wordsOf(value) : String(value)}`)
  return `${event.type}: ${parts.join(', ')}`.slice(0, 4000)
}

const priorityOf = (type: string) =>
  /^security\.|(failed|rejected|error|perm-fail|not-allowed|not-exist|exceeded|unauthorized)$/.test(type) ? 'warn' : 'info'

export class StalwartIngest {
  readonly #ledger: Ledger
  readonly #options: StalwartOptions
  readonly #messages = new Recent<number>(20_000)
  readonly #sessions = new Recent<Session>(5000)
  readonly #attempts = new Recent<Attempt>(5000)
  readonly #failures = new Recent<string>(20_000)
  #last = 0

  constructor(ledger: Ledger, options: StalwartOptions) {
    this.#ledger = ledger
    this.#options = options
  }

  async ingest(events: StalwartEvent[]): Promise<number> {
    return this.#ledger.batch(async () => {
      const fresh = await this.#unseen(events)
      const stamped = arrange(fresh).map((event) => ({ event, at: this.#stamp(Date.parse(event.createdAt) || Date.now()) }))
      if (this.#options.keepLogs()) {
        await this.#ledger.db.insertMany(
          'logs',
          ['at', 'service', 'program', 'priority', 'qid', 'message'],
          stamped.map(({ event, at }) => [
            at,
            'stalwart',
            event.type.split('.')[0]!,
            priorityOf(event.type),
            event.data.queueId ? stalwartId(text(event.data.queueId)) : null,
            lineOf(event),
          ]),
        )
      }
      for (const { event, at } of stamped) await this.#apply(event, at)
      return fresh.length
    })
  }

  #stamp(second: number): number {
    const at = this.#last >= second && this.#last < second + 999 ? this.#last + 1 : second
    this.#last = at
    return at
  }

  async #unseen(events: StalwartEvent[]): Promise<StalwartEvent[]> {
    const refs = new Map(events.map((event) => [hashOf(event), event]))
    const names = [...refs.keys()]
    const { db } = this.#ledger
    for (let start = 0; start < names.length; start += CHUNK) {
      const part = names.slice(start, start + CHUNK)
      const known = await db.all<{ ref: string }>(`SELECT ref FROM seen WHERE ref IN (${part.map(() => '?').join(', ')})`, part)
      for (const { ref } of known) refs.delete(ref)
    }
    const now = Date.now()
    await db.insertMany(
      'seen',
      ['ref', 'at'],
      [...refs.keys()].map((ref) => [ref, now]),
    )
    return [...refs.values()]
  }

  async #apply({ type, data }: StalwartEvent, at: number) {
    if (type.startsWith('delivery.')) this.#attempt(data)
    if (type in REFUSALS) return this.#refused(data, at, REFUSALS[type]!)
    if (PROBLEMS.has(type)) return this.#problem(type, data)
    switch (type) {
      case 'auth.success':
        this.#session(data).login = lower(data.accountName) || null
        return
      case 'auth.failed':
      case 'auth.too-many-attempts':
        return this.#authFailed(data, at)
      case 'tls.handshake':
        this.#session(data).tls = [protocolOf(data.version), cipherOf(data.cipher)].filter(Boolean).join(' ') || null
        return
      case 'smtp.ehlo':
        this.#session(data).helo = text(data.domain) || null
        return
      case 'smtp.mail-from': {
        const session = this.#session(data)
        session.from = senderOf(data.from)
        session.rcpts = []
        delete session.checks.dkim
        delete session.checks.dmarc
        return
      }
      case 'smtp.rcpt-to':
        this.#session(data).rcpts.push(lower(data.to))
        return
      case 'smtp.spf-from-pass':
      case 'smtp.spf-from-fail':
        this.#session(data).checks.spf = verdictOf(type, data.result)
        return
      case 'smtp.dkim-pass':
      case 'smtp.dkim-fail':
        this.#session(data).checks.dkim = verdictOf(type, data.result)
        return
      case 'smtp.dmarc-pass':
      case 'smtp.dmarc-fail':
        return this.#dmarc(verdictOf(type, data.result), data, at)
      case 'spam.classify':
        return this.#classified(data, at)
      case 'queue.authenticated-message-queued':
        return this.#queued('out', data, at)
      case 'queue.message-queued':
        return this.#queued('in', data, at)
      case 'queue.dsn-queued':
        return this.#queued('system', data, at, 'dsn')
      case 'queue.report-queued':
        return this.#queued('system', data, at, 'report')
      case 'queue.autogenerated-queued':
        return this.#queued('system', data, at, 'autoreply')
      case 'delivery.connect': {
        const attempt = this.#attempt(data)
        const host = lower(data.hostname)
        attempt?.peers.set(host, { ip: text(data.remoteIp) || null, port: Number(data.remotePort) || null, protocol: null, cipher: null })
        if (attempt) attempt.last = host
        return
      }
      case 'delivery.start-tls': {
        const peer = this.#attempt(data)?.peers.get(lower(data.hostname))
        if (peer) Object.assign(peer, { protocol: protocolOf(data.version), cipher: cipherOf(data.cipher) })
        return
      }
      case 'delivery.rcpt-to-rejected':
      case 'delivery.rcpt-to-failed':
        return this.#fail(data, lower(data.to), this.#reasonIn(type, data))
      case 'delivery.delivered':
        return this.#delivered(data, at, `${text(data.code) || 250} ${text(data.details)}`.trim(), false)
      case 'delivery.dsn-success':
        return this.#delivered(data, at, `${text(data.code) || 250} ${text(data.details)}`.trim(), true)
      case 'delivery.dsn-perm-fail':
        return this.#bounced(data, at)
      case 'delivery.failed':
        return this.#expired(data, at)
      case 'queue.rescheduled':
        return this.#rescheduled(data, at)
      case 'delivery.completed':
        return this.#completed(data, at)
      case 'message-ingest.ham':
      case 'message-ingest.spam':
        return this.#stored(type.endsWith('spam'), data)
      case 'message-ingest.error':
        for (const rcpt of recipients(data.to)) this.#fail(data, rcpt, wordsOf(data.reason ?? data.details ?? data.causedBy))
        return
      default:
        return
    }
  }

  #session(data: Record<string, unknown>): Session {
    const span = text(data.spanId)
    const known = this.#sessions.get(span)
    if (known) {
      known.ip ??= text(data.remoteIp) || null
      known.listener ??= text(data.listenerId) || null
      return known
    }
    const fresh: Session = {
      ip: text(data.remoteIp) || null,
      listener: text(data.listenerId) || null,
      helo: null,
      from: null,
      login: null,
      tls: null,
      rcpts: [],
      checks: {},
    }
    if (span) this.#sessions.set(span, fresh)
    return fresh
  }

  #attempt(data: Record<string, unknown>): Attempt | null {
    const span = text(data.spanId)
    if (!span) return null
    const qid = data.queueId ? stalwartId(text(data.queueId)) : null
    const known = this.#attempts.get(span)
    if (known) {
      known.qid ??= qid
      return known
    }
    const fresh: Attempt = { qid, peers: new Map(), last: null }
    this.#attempts.set(span, fresh)
    return fresh
  }

  async #authFailed(data: Record<string, unknown>, at: number) {
    const session = this.#session(data)
    await this.#ledger.db.insert('auth_failures', {
      at,
      service: session.listener ?? 'stalwart',
      ip: session.ip ?? '',
      host: null,
      method: null,
      login: lower(data.accountName) || null,
    })
  }

  async #count(action: ScanAction, outbound: boolean, at: number) {
    await this.#ledger.db.run(
      `INSERT INTO scan_stats (ts, action, outbound, n, score_sum, duration_sum) VALUES (?, ?, ?, 1, 0, 0)
       ON CONFLICT (ts, action, outbound) DO UPDATE SET n = scan_stats.n + 1`,
      [Math.floor(at / BUCKET) * BUCKET, action, outbound],
    )
  }

  async #create(qid: string | null, at: number, patch: Partial<MessageRow>): Promise<number> {
    const id = await this.#ledger.createMessage({ source: 'server', direction: 'in', status: 'queued', first_at: at, ...patch, qid })
    if (qid) this.#messages.set(qid, id)
    return id
  }

  async #lookup(qid: string, at: number): Promise<number | null> {
    const known = this.#messages.get(qid)
    if (known !== undefined) return known
    const row = await this.#ledger.db.get<{ id: number; last_at: number }>(
      'SELECT id, last_at FROM messages WHERE qid = ? ORDER BY first_at DESC, id DESC LIMIT 1',
      [qid],
    )
    if (!row || at - row.last_at > LIFETIME) return null
    this.#messages.set(qid, row.id)
    return row.id
  }

  async #resolve(data: Record<string, unknown>, at: number): Promise<number | null> {
    if (!data.queueId) return null
    const qid = stalwartId(text(data.queueId))
    const known = await this.#lookup(qid, at)
    if (known !== null) return known
    const sender = senderOf(data.from)
    return this.#create(qid, at, {
      direction: data.from === '<>' ? 'system' : this.#options.isLocal(domainOf(sender)) ? 'out' : 'in',
      sender,
      sender_domain: domainOf(sender),
      size: Number(data.size) || null,
    })
  }

  #directionOf(message: Pick<MessageRow, 'direction' | 'login'>, local: boolean): Direction {
    if (message.direction === 'system') return 'system'
    const own = message.login !== null || message.direction === 'out' || message.direction === 'internal'
    return local ? (own ? 'internal' : 'in') : own ? 'out' : 'forward'
  }

  #ownDomain(direction: Direction, message: MessageRow, rcpt: string): string | null {
    if (direction === 'system') return null
    return direction === 'out' ? (message.sender_domain ?? domainOf(message.login)) : domainOf(rcpt)
  }

  async #queued(kind: 'in' | 'out' | 'system', data: Record<string, unknown>, at: number, service?: string) {
    const qid = stalwartId(text(data.queueId))
    const session = this.#session(data)
    const parent = kind === 'system' ? await this.#parentOf(data, at) : null
    const sender = senderOf(data.from)
    const rcpts = recipients(data.to)
    const login = kind === 'out' ? (session.login ?? sender) : null
    const patch: Partial<MessageRow> = {
      direction: kind,
      sender,
      sender_domain: domainOf(sender),
      size: Number(data.size) || null,
      nrcpt: rcpts.length,
      service: service ?? session.listener ?? 'smtp',
      client_ip: kind === 'system' ? null : session.ip,
      helo: kind === 'system' ? null : session.helo,
      tls: kind === 'system' ? null : session.tls,
      login,
      parent,
    }
    const known = await this.#lookup(qid, at)
    if (known !== null) await this.#ledger.patchMessage(known, patch)
    const id = known ?? (await this.#create(qid, at, patch))
    const message = await this.#ledger.message(id)
    if (kind !== 'system') {
      await this.#ledger.addEvent(id, null, at, 'accepted', session.ip, { ip: session.ip, user: login, service: session.listener })
      if (kind === 'in' && Object.keys(session.checks).length > 0)
        await this.#ledger.addEvent(id, null, at, 'verified', null, session.checks)
    }
    await this.#ledger.addEvent(id, null, at, 'queued', null, { size: message.size, nrcpt: rcpts.length })
    for (const rcpt of rcpts)
      if (known === null || !(await this.#ledger.findDelivery(id, rcpt)))
        await this.#recipient(message, rcpt, this.#options.isLocal(domainOf(rcpt)), at)
    if (parent !== null) await this.#ledger.addEvent(parent, null, at, 'notice', 'non-delivery', { child: id })
    await this.#ledger.settle(id, at)
    session.checks = {}
  }

  async #parentOf(data: Record<string, unknown>, at: number): Promise<number | null> {
    const attempt = this.#attempts.get(text(data.spanId))
    return attempt?.qid ? this.#lookup(attempt.qid, at) : null
  }

  async #recipient(message: MessageRow, rcpt: string, local: boolean, at: number): Promise<DeliveryRow> {
    const direction = this.#directionOf(message, local)
    const id = await this.#ledger.createDelivery({
      message: message.id,
      rcpt,
      source: 'server',
      direction,
      status: 'queued',
      own_domain: this.#ownDomain(direction, message, rcpt),
      provider: local ? 'local' : detectProvider(null, domainOf(rcpt)),
      first_at: at,
    })
    return (await this.#ledger.db.get<DeliveryRow>('SELECT * FROM deliveries WHERE id = ?', [id]))!
  }

  async #delivery(data: Record<string, unknown>, at: number, rcpt = lower(data.to)): Promise<[MessageRow, DeliveryRow] | null> {
    const id = rcpt ? await this.#resolve(data, at) : null
    if (id === null) return null
    const message = await this.#ledger.message(id)
    const known = await this.#ledger.findDelivery(id, rcpt)
    return [message, known ?? (await this.#recipient(message, rcpt, data.queueName === 'local', at))]
  }

  #peer(data: Record<string, unknown>): { host: string | null; peer: Peer | null } {
    const attempt = this.#attempts.get(text(data.spanId))
    const given = lower(data.hostname)
    const host = attempt?.peers.has(given) ? given : (attempt?.last ?? null)
    return { host, peer: (host && attempt?.peers.get(host)) || null }
  }

  #placement(data: Record<string, unknown>, message: MessageRow, row: DeliveryRow): DeliveryPatch {
    const local = data.queueName === 'local'
    const { host, peer } = this.#peer(data)
    const direction = this.#directionOf(message, local)
    return {
      direction,
      own_domain: this.#ownDomain(direction, message, row.rcpt),
      provider: local ? 'local' : detectProvider(host, row.rcpt_domain),
      ...(local
        ? {}
        : {
            relay_host: host ?? row.relay_host,
            relay_ip: peer?.ip ?? row.relay_ip,
            relay_port: peer?.port ?? row.relay_port,
            ...(peer?.protocol ? { tls_protocol: peer.protocol, tls_cipher: peer.cipher } : {}),
          }),
    }
  }

  async #settle(id: number, at: number) {
    await this.#ledger.settle(id, at)
    const open = (await this.#ledger.deliveries(id)).some((row) => OPEN.includes(row.status))
    if (!open) await this.#ledger.patchMessage(id, { closed_at: at })
  }

  async #delivered(data: Record<string, unknown>, at: number, response: string, late: boolean) {
    const found = await this.#delivery(data, at)
    if (!found) return
    const [message, row] = found
    if (late && !OPEN.includes(row.status)) return
    const placement = this.#placement(data, message, row)
    const via = serviceOfHost(placement.relay_host)
    const remoteId = via ? remoteIdIn(via, response) : null
    const status: Status = via && this.#options.expects(via) ? 'relayed' : 'delivered'
    const after = await this.#ledger.patchDelivery(row, {
      ...placement,
      status,
      dsn: /\b(2\.\d{1,3}\.\d{1,3})\b/.exec(response)?.[1] ?? null,
      code: Number(data.code) || 250,
      response,
      category: null,
      kind: null,
      delay: Math.round((at - message.first_at) / 1000),
      attempts: row.attempts + 1,
      via,
      remote_id: remoteId,
      last_at: at,
    })
    if (via) await this.#ledger.patchMessage(message.id, { via, ...(remoteId ? { remote_id: remoteId } : {}) })
    const relay = after.relay_host ? { host: after.relay_host, ip: after.relay_ip, port: after.relay_port } : null
    await this.#ledger.addEvent(message.id, row.id, at, status, response, { relay })
    await this.#settle(message.id, at)
    if (via) await adoptServiceMessage(this.#ledger, via, await this.#ledger.message(message.id), row.rcpt, at)
  }

  #reasonIn(type: string, data: Record<string, unknown>): string {
    if (type === 'delivery.null-mx') return '550 5.1.10 Domain does not accept mail (null MX)'
    const code = text(data.code)
    const said = [data.details, data.reason, data.causedBy].map(wordsOf).filter(Boolean).join(' ')
    const { host, peer } = this.#peer(data)
    if (code) return `${host && peer?.ip ? `host ${host}[${peer.ip}] said: ` : ''}${code} ${said}`
    if (type === 'delivery.connect-error')
      return `connect to ${text(data.hostname)}[${text(data.remoteIp)}]:${text(data.remotePort)}: ${said}`
    return said
  }

  #problem(type: string, data: Record<string, unknown>) {
    if (type === 'delivery.mx-lookup-failed' && !data.causedBy) return
    const reason = this.#reasonIn(type, data)
    const domain = lower(data.domain)
    for (const rcpt of recipients(data.to)) if (!domain || domainOf(rcpt) === domain) this.#fail(data, rcpt, reason)
  }

  #fail(data: Record<string, unknown>, rcpt: string, reason: string) {
    if (reason && rcpt && data.queueId) this.#failures.set(`${stalwartId(text(data.queueId))}|${rcpt}`, reason)
  }

  async #bounced(data: Record<string, unknown>, at: number) {
    const found = await this.#delivery(data, at)
    if (!found) return
    const [message, row] = found
    if (!OPEN.includes(row.status)) return
    const { host, peer } = this.#peer(data)
    const response = replyOf(text(data.details), host, peer?.ip ?? null)
    const failure = classifyFailure({ text: response, dsn: null })
    await this.#ledger.patchDelivery(row, {
      ...this.#placement(data, message, row),
      status: 'bounced',
      dsn: failure.dsn,
      code: failure.code,
      response,
      category: failure.category,
      kind: failure.kind,
      attempts: row.attempts + 1,
      last_at: at,
    })
    await this.#ledger.addEvent(message.id, row.id, at, 'bounced', response, { category: failure.category, dsn: failure.dsn })
    await this.#settle(message.id, at)
  }

  async #expired(data: Record<string, unknown>, at: number) {
    const found = await this.#delivery(data, at)
    if (!found) return
    const [message, row] = found
    if (!OPEN.includes(row.status)) return
    const response = row.response ?? wordsOf(data.reason)
    await this.#ledger.patchDelivery(row, {
      status: 'expired',
      response,
      category: row.category ?? classifyFailure({ text: response, dsn: null }).category,
      kind: row.kind ?? 'soft',
      last_at: at,
    })
    await this.#ledger.addEvent(message.id, row.id, at, 'expired', response, { category: row.category })
    await this.#settle(message.id, at)
  }

  async #rescheduled(data: Record<string, unknown>, at: number) {
    const qid = stalwartId(text(data.queueId))
    const id = await this.#resolve(data, at)
    if (id === null) return
    for (const rcpt of recipients(data.to)) {
      const found = await this.#delivery(data, at, rcpt)
      if (!found || !OPEN.includes(found[1].status)) continue
      const [message, row] = found
      const response = this.#failures.get(`${qid}|${rcpt}`) ?? null
      const failure = response ? classifyFailure({ text: response, dsn: null }) : null
      await this.#ledger.patchDelivery(row, {
        ...this.#placement(data, message, row),
        status: 'deferred',
        ...(failure ? { response, dsn: failure.dsn, code: failure.code, category: failure.category, kind: 'soft' as const } : {}),
        attempts: row.attempts + 1,
        last_at: at,
      })
      await this.#ledger.addEvent(id, row.id, at, 'deferred', response, { nextRetry: data.nextRetry, category: failure?.category })
    }
    await this.#ledger.settle(id, at)
  }

  async #completed(data: Record<string, unknown>, at: number) {
    const id = data.queueId ? await this.#lookup(stalwartId(text(data.queueId)), at) : null
    if (id === null) return
    await this.#close(id, at, 'lost')
  }

  async #close(id: number, at: number, status: 'lost' | 'deleted') {
    const open = (await this.#ledger.deliveries(id)).filter((row) => OPEN.includes(row.status))
    for (const row of open) await this.#ledger.patchDelivery(row, { status, last_at: at })
    if (status === 'deleted') await this.#ledger.addEvent(id, null, at, 'deleted')
    if (open.length > 0) await this.#ledger.settle(id, at)
    await this.#ledger.patchMessage(id, { closed_at: at })
  }

  async #stored(spam: boolean, data: Record<string, unknown>) {
    const id = data.queueId ? await this.#lookup(stalwartId(text(data.queueId)), Date.now()) : null
    if (id === null) return
    const message = await this.#ledger.message(id)
    const action: ScanAction = spam ? 'add header' : 'no action'
    await this.#ledger.patchMessage(id, {
      ...(message.message_id === null && data.messageId ? { message_id: text(data.messageId) } : {}),
      ...(message.direction === 'in' && (spam || message.action === null) ? { action } : {}),
    })
    if (message.direction === 'in') await this.#count(action, false, message.first_at)
  }

  async #dmarc(verdict: Verdict, data: Record<string, unknown>, at: number) {
    this.#session(data).checks.dmarc = verdict
    if (verdict !== 'fail' || data.strict !== true || lower(data.policy) !== 'reject') return
    const temporary = /temp/i.test(text((data.result as { type?: unknown } | undefined)?.type))
    const reply = temporary ? '451 4.7.1 Email temporarily rejected per DMARC policy.' : '550 5.7.1 Email rejected per DMARC policy.'
    await this.#refused(data, at, reply)
  }

  async #classified(data: Record<string, unknown>, at: number) {
    if (data.result !== 'reject' && data.result !== 'discard') return
    await this.#refused(data, at, '550 5.7.1 Message rejected due to excessive spam score.', 'reject')
    await this.#count('reject', false, at)
  }

  async #refused(data: Record<string, unknown>, at: number, reply: string, action: ScanAction | null = null) {
    const session = this.#session(data)
    const [, code, dsn, words = ''] = /^(\d{3}) (\d\.\d+\.\d+) (.*)$/.exec(reply)!
    const status: Status = reply.startsWith('5') ? 'rejected' : 'postponed'
    const outgoing = session.login !== null
    const given = recipients(data.to)
    const rcpts = given.length > 0 ? given : session.rcpts.length > 0 ? session.rcpts : ['']
    const sender = session.from
    const id = await this.#create(null, at, {
      direction: outgoing ? 'out' : 'in',
      status,
      sender,
      sender_domain: domainOf(sender),
      service: session.listener ?? 'smtp',
      client_ip: session.ip,
      helo: session.helo,
      login: session.login,
      tls: session.tls,
      action,
    })
    const category = classifyReject(reply)
    for (const rcpt of rcpts) {
      const delivery = await this.#ledger.createDelivery({
        message: id,
        source: 'server',
        direction: outgoing ? 'out' : 'in',
        status,
        rcpt,
        own_domain: outgoing ? domainOf(sender) : domainOf(rcpt),
        provider: outgoing ? 'other' : 'local',
        dsn: dsn ?? null,
        code: Number(code),
        response: words,
        category,
        attempts: 1,
        first_at: at,
      })
      await this.#ledger.addEvent(id, delivery, at, status, words, { category, code: Number(code), dsn })
    }
    await this.#ledger.settle(id, at)
    await this.#ledger.patchMessage(id, { closed_at: at })
  }

  async removed(qids: string[], at = Date.now()) {
    await this.#ledger.batch(async () => {
      for (const qid of qids) {
        const id = await this.#lookup(qid, at)
        if (id !== null) await this.#close(id, at, 'deleted')
      }
    })
  }

  async compare(items: QueueItem[], at = Date.now()) {
    await this.#ledger.batch(async () => {
      for (const item of items) {
        const id = await this.#lookup(item.id, at)
        if (id === null) continue
        for (const recipient of item.recipients) {
          const row = recipient.reason ? await this.#ledger.findDelivery(id, recipient.address) : undefined
          if (!row || row.status !== 'deferred' || row.response) continue
          const failure = classifyFailure({ text: recipient.reason!, dsn: null })
          await this.#ledger.patchDelivery(row, {
            response: recipient.reason,
            dsn: failure.dsn,
            code: failure.code,
            category: failure.category,
            kind: 'soft',
          })
        }
      }
      const waiting = new Set(items.map((item) => item.id))
      const open = await this.#ledger.db.all<{ id: number; qid: string }>(
        "SELECT id, qid FROM messages WHERE source = 'server' AND qid IS NOT NULL AND closed_at IS NULL AND last_at < ? ORDER BY id LIMIT 2000",
        [at - FORGOTTEN],
      )
      for (const row of open) if (!waiting.has(row.qid)) await this.#close(row.id, at, 'lost')
    })
  }
}
