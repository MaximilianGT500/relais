export interface RawLog {
  time: number
  program: string
  priority: string
  message: string
}

export type DeliveryAgent = 'smtp' | 'local' | 'none'
export type DeliveryStatus = 'sent' | 'deferred' | 'bounced' | 'undeliverable' | 'deliverable' | 'expired'

export interface Relay {
  host: string
  ip: string | null
  port: number | null
}

export type PostfixEvent =
  | { kind: 'client'; qid: string; service: string; host: string; ip: string; user: string | null }
  | { kind: 'pickup'; qid: string; sender: string }
  | { kind: 'cleanup'; qid: string; messageId: string }
  | { kind: 'queued'; qid: string; sender: string; size: number; nrcpt: number }
  | {
      kind: 'delivery'
      qid: string
      agent: DeliveryAgent
      rcpt: string
      origTo: string | null
      relay: Relay | null
      delay: number
      delays: [number, number, number, number]
      dsn: string
      status: DeliveryStatus
      response: string
    }
  | { kind: 'attempt'; qid: string; host: string; ip: string; response: string }
  | { kind: 'expired'; qid: string; sender: string }
  | { kind: 'removed'; qid: string; manual: boolean }
  | { kind: 'notice'; qid: string; type: 'bounce' | 'delay' | 'success'; child: string }
  | { kind: 'hold'; qid: string; on: boolean }
  | {
      kind: 'reject'
      qid: string | null
      service: string
      milter: boolean
      stage: string
      host: string | null
      ip: string | null
      code: number | null
      dsn: string | null
      text: string
      sender: string | null
      rcpt: string | null
      helo: string | null
    }
  | {
      kind: 'tls'
      outbound: boolean
      trust: string
      host: string
      ip: string
      port: number | null
      protocol: string
      cipher: string
      bits: number
    }
  | { kind: 'auth_failed'; service: string; host: string; ip: string; method: string; user: string | null; reason: string }
  | { kind: 'screen'; ip: string; reason: 'dnsbl' | 'pregreet' | 'hangup' | 'denylisted'; detail: string }

const NOT_A_QUEUE_ID = new Set([
  'warning',
  'fatal',
  'error',
  'panic',
  'statistics',
  'Deleted',
  'Requeued',
  'NOQUEUE',
  'connect',
  'improper',
  'mapping',
  'refreshing',
  'unknown',
])

const QUEUE_ID = /^([0-9A-Za-z]{6,22}): (.*)$/s
const PEER = /^([^\s[]*)\[([^\]]*)\](?::(\d+))?$/
const DELIVERY =
  /^to=<(.*?)>,(?: orig_to=<(.*?)>,)? relay=([^,]+),(?: [a-z_]+=[^,]+,)*? delay=([\d.]+), delays=([\d./]+),(?: [a-z_]+=[^,]+,)*? dsn=([\d.]+), status=([a-z]+) \((.*)\)$/s
const REJECT = /^(milter-)?(reject|reject_warning|discard|hold|quarantine): (\S+(?: \S+)??) from (\S*?)\[([^\]]*)\](?::\d+)?: (.*)$/s
const TLS =
  /^(Anonymous|Untrusted|Trusted|Verified) TLS connection established (from|to) ([^\s[]+)\[([^\]]*)\](?::(\d+))?: (\S+) with cipher (\S+) \((\d+)\/\d+ bits\)/
const AUTH = /^warning: (\S*?)\[([^\]]*)\]: SASL (\S+) authentication failed: ?(.*?)(?:, sasl_username=(.*))?$/s
const ENVELOPE = /; (?:client \[[^\]]*\] [^;]*; )?from=<(.*?)>,? to=<(.*?)>(?:,? proto=\S+)?(?:,? helo=<(.*?)>)?/s

const LOCAL_AGENTS = new Set(['lmtp', 'local', 'virtual', 'pipe', 'maildrop'])
const REMOTE_AGENTS = new Set(['smtp', 'relay'])

interface Program {
  service: string
  daemon: string
}

const programs = new Map<string, Program>()

export function parseProgram(value: string): Program {
  const known = programs.get(value)
  if (known) return known
  const parts = value.replace(/\[\d+\]$/, '').split('/')
  const daemon = parts.at(-1) ?? ''
  const middle = parts.length > 2 ? (parts[1] ?? '') : ''
  const prefix = parts[0] === 'postfix' ? '' : (parts[0] ?? '')
  const service = (middle || prefix || 'smtp').replace(/-haproxy$/, '').replace(/^haproxy$/, 'smtp')
  const program = { service, daemon }
  if (programs.size < 500) programs.set(value, program)
  return program
}

function parseRelay(value: string): Relay | null {
  if (value === 'none' || value === 'local' || value === 'virtual') return null
  const peer = PEER.exec(value)
  if (peer) return { host: peer[1] || peer[2] || value, ip: peer[2] || null, port: peer[3] ? Number(peer[3]) : null }
  return { host: value, ip: null, port: null }
}

function parseDelays(value: string): [number, number, number, number] {
  const [a = 0, b = 0, c = 0, d = 0] = value.split('/').map(Number)
  return [a, b, c, d]
}

function parseReject(service: string, qid: string | null, text: string): PostfixEvent | null {
  const match = REJECT.exec(text)
  if (!match) return null
  const [, milter, action, stage = '', host = '', ip = '', rest = ''] = match
  if (action === 'reject_warning') return null
  const envelope = ENVELOPE.exec(rest)
  const reason = envelope
    ? rest.slice(0, envelope.index) +
      (/; (client \[[^\]]*\] [^;]*); /.exec(envelope[0])?.[1] ? `; ${/; (client \[[^\]]*\] [^;]*); /.exec(envelope[0])![1]}` : '')
    : rest
  const code = /^(\d{3}) (?:(\d\.\d{1,3}\.\d{1,3}) )?/.exec(reason)
  const dsnOnly = /^(\d\.\d{1,3}\.\d{1,3}) /.exec(reason)
  return {
    kind: 'reject',
    qid,
    service,
    milter: Boolean(milter),
    stage,
    host: host && host !== 'unknown' ? host : null,
    ip: ip && ip !== 'unknown' ? ip : null,
    code: code ? Number(code[1]) : null,
    dsn: code?.[2] ?? dsnOnly?.[1] ?? null,
    text: reason.replace(/^\d{3} (?:\d\.\d{1,3}\.\d{1,3} )?/, '').replace(/^\d\.\d{1,3}\.\d{1,3} /, ''),
    sender: envelope?.[1] ?? null,
    rcpt: envelope?.[2] ?? null,
    helo: envelope?.[3] ?? null,
  }
}

function parseScreen(text: string): PostfixEvent | null {
  const ip = /\[([^\]]+)\]:\d+/.exec(text)?.[1]
  if (!ip) return null
  if (text.startsWith('DNSBL rank ')) return { kind: 'screen', ip, reason: 'dnsbl', detail: text }
  if (text.startsWith('PREGREET ')) return { kind: 'screen', ip, reason: 'pregreet', detail: text }
  if (text.startsWith('HANGUP ')) return { kind: 'screen', ip, reason: 'hangup', detail: text }
  if (text.startsWith('BLACKLISTED ') || text.startsWith('DENYLISTED ')) return { kind: 'screen', ip, reason: 'denylisted', detail: text }
  return null
}

function parseQueued(qid: string, rest: string, program: Program): PostfixEvent | null {
  const { service, daemon } = program
  if (rest.startsWith('client=')) {
    const match = /^client=([^\s[]*)\[([^\]]*)\]/.exec(rest)
    const user = /sasl_username=([^,\s]+)/.exec(rest)?.[1] ?? null
    return { kind: 'client', qid, service, host: match?.[1] ?? 'unknown', ip: match?.[2] ?? '', user }
  }
  if (rest.startsWith('message-id=')) return { kind: 'cleanup', qid, messageId: rest.slice(11).trim().replace(/^<|>$/g, '') }
  if (rest.startsWith('to=<')) {
    const match = DELIVERY.exec(rest)
    if (!match) return null
    const [, rcpt = '', origTo, relay = '', delay = '0', delays = '', dsn = '', status = '', response = ''] = match
    const agent: DeliveryAgent = LOCAL_AGENTS.has(daemon) ? 'local' : REMOTE_AGENTS.has(daemon) ? 'smtp' : 'none'
    return {
      kind: 'delivery',
      qid,
      agent,
      rcpt: rcpt.toLowerCase(),
      origTo: origTo?.toLowerCase() ?? null,
      relay: parseRelay(relay),
      delay: Number(delay),
      delays: parseDelays(delays),
      dsn,
      status: status as DeliveryStatus,
      response,
    }
  }
  if (rest.startsWith('from=<')) {
    const expired = /^from=<(.*?)>, status=(?:force-)?expired/.exec(rest)
    if (expired) return { kind: 'expired', qid, sender: (expired[1] ?? '').toLowerCase() }
    const queued = /^from=<(.*?)>, size=(\d+), nrcpt=(\d+)/.exec(rest)
    if (queued) return { kind: 'queued', qid, sender: (queued[1] ?? '').toLowerCase(), size: Number(queued[2]), nrcpt: Number(queued[3]) }
    return null
  }
  if (rest === 'removed') return { kind: 'removed', qid, manual: daemon === 'postsuper' }
  if (rest.startsWith('placed on hold')) return { kind: 'hold', qid, on: true }
  if (rest.startsWith('released from hold')) return { kind: 'hold', qid, on: false }
  if (rest.startsWith('uid=')) return { kind: 'pickup', qid, sender: (/from=<(.*?)>/.exec(rest)?.[1] ?? '').toLowerCase() }
  const notice = /^(?:sender|postmaster) (non-delivery|delay|delivery status) notification: (\S+)/.exec(rest)
  if (notice) {
    const type = notice[1] === 'non-delivery' ? 'bounce' : notice[1] === 'delay' ? 'delay' : 'success'
    return { kind: 'notice', qid, type, child: notice[2] ?? '' }
  }
  if (rest.startsWith('host ')) {
    const match = /^host ([^\s[]+)\[([^\]]*)\] (?:said|refused to talk to me): (.*)$/s.exec(rest)
    if (match) return { kind: 'attempt', qid, host: match[1] ?? '', ip: match[2] ?? '', response: match[3] ?? '' }
  }
  return parseReject(service, qid, rest)
}

export function parsePostfix(line: Pick<RawLog, 'program' | 'message'>): PostfixEvent | null {
  const program = parseProgram(line.program)
  const message = line.message.trim()
  if (message.startsWith('NOQUEUE: ')) return parseReject(program.service, null, message.slice(9))
  if (program.daemon === 'postscreen') return parseScreen(message)
  const queued = QUEUE_ID.exec(message)
  if (queued && !NOT_A_QUEUE_ID.has(queued[1]!)) return parseQueued(queued[1]!, queued[2]!, program)
  const tls = TLS.exec(message)
  if (tls) {
    return {
      kind: 'tls',
      trust: tls[1]!.toLowerCase(),
      outbound: tls[2] === 'to',
      host: tls[3]!,
      ip: tls[4]!,
      port: tls[5] ? Number(tls[5]) : null,
      protocol: tls[6]!,
      cipher: tls[7]!,
      bits: Number(tls[8]),
    }
  }
  const auth = AUTH.exec(message)
  if (auth) {
    return {
      kind: 'auth_failed',
      service: program.service,
      host: auth[1] || 'unknown',
      ip: auth[2] ?? '',
      method: auth[3] ?? '',
      reason: auth[4]?.trim() ?? '',
      user: auth[5]?.trim().toLowerCase() || null,
    }
  }
  return null
}

export function queueIdOf(message: string): string | null {
  const match = QUEUE_ID.exec(message)
  return match && !NOT_A_QUEUE_ID.has(match[1]!) ? match[1]! : null
}
