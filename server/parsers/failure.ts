import type { FailureCategory, FailureKind } from '../../shared/failures.ts'
import type { RejectReason } from '../../shared/rejects.ts'

export interface FailureInput {
  text: string
  dsn?: string | null
  relay?: string | null
}

export interface Failure {
  category: FailureCategory
  kind: FailureKind
  code: number | null
  dsn: string | null
}

export interface ReplyParts {
  code: number | null
  dsn: string | null
  host: string | null
  phase: string | null
  text: string
}

const REPLY = /(?:^|\b(?:said|refused to talk to me|with):\s*|\()\s*([245]\d\d)(?:[ -]+#?([245]\.\d{1,3}\.\d{1,3}))?/i
const PHASE = /\s*\(in reply to (.+?)(?: command)?\)\s*$/i
const HOST = /^(?:host )([^\s[]+)\[([^\]]*)\] (?:said|refused to talk to me): /i

export function splitReply(raw: string): ReplyParts {
  const phase = PHASE.exec(raw)
  const host = HOST.exec(raw)
  const match = REPLY.exec(raw)
  let text = raw
  if (phase) text = text.slice(0, phase.index)
  if (host) text = text.slice(host[0].length)
  const code = match?.[1] ? Number(match[1]) : null
  const dsn = match?.[2] ?? null
  if (new RegExp(`^\\s*${code}-`).test(text))
    text = text.replace(new RegExp(`(^|\\s)${code}[- ](?:[245]\\.\\d{1,3}\\.\\d{1,3}\\s+)?`, 'g'), '$1')
  text = text.replace(/^\s*[245]\d\d[ -]+#?(?:[245]\.\d{1,3}\.\d{1,3}\s+)?/, '')
  text = text.replace(/\s{2,}/g, ' ').trim()
  return { code, dsn, host: host?.[1] ?? null, phase: phase?.[1] ?? null, text: text || raw.trim() }
}

const KIND: Record<FailureCategory, FailureKind | 'by_class'> = {
  mailbox_unknown: 'hard',
  mailbox_disabled: 'hard',
  mailbox_full: 'soft',
  domain_unknown: 'hard',
  domain_no_mail: 'hard',
  blocklisted: 'block',
  reputation: 'block',
  authentication: 'block',
  reverse_dns: 'block',
  spam_content: 'block',
  policy: 'block',
  rate_limited: 'soft',
  greylisted: 'soft',
  too_large: 'hard',
  too_many_recipients: 'soft',
  tls: 'soft',
  relay_denied: 'hard',
  login_failed: 'soft',
  connection: 'soft',
  dns: 'soft',
  server_busy: 'soft',
  protocol: 'by_class',
  loop: 'hard',
  suppressed: 'block',
  unknown: 'by_class',
}

type Rule = [FailureCategory, (text: string, dsn: string, permanent: boolean) => boolean]

const has = (pattern: RegExp) => (text: string) => pattern.test(text)
const status =
  (...codes: string[]) =>
  (_: string, dsn: string) =>
    codes.includes(dsn.slice(2))

const RULES: Rule[] = [
  ['suppressed', has(/suppression list/i)],
  ['loop', status('4.6')],
  ['loop', has(/loops? back to|too many hops|routing loop|mail loop|loop detected|hop count exceeded/i)],
  ['login_failed', status('7.8')],
  ['login_failed', has(/SASL authentication failed|authentication credentials invalid|\b535\b/i)],
  ['rate_limited', has(/receiving mail (at a rate|too quickly)|received too many messages/i)],
  ['too_large', status('3.4', '2.3')],
  ['too_large', has(/message (size|too (large|big))|size limit|exceeds? .{0,30}(size|limit of \d+ ?(MB|bytes))|message file too big/i)],
  ['too_many_recipients', status('5.3')],
  ['too_many_recipients', has(/too many recipients/i)],
  ['greylisted', has(/gr[ea]y-?list/i)],
  ['greylisted', (text, dsn) => dsn === '4.7.1' && /^(?:.*4\.7\.1 )?(?:<[^>]*>: )?(?:try again later|please try again)/i.test(text)],
  ['reverse_dns', status('7.25')],
  [
    'reverse_dns',
    has(/\bPTR\b|reverse (dns|hostname|lookup)|\brdns\b|cannot find your (reverse )?hostname|bad dns ptr|helo command rejected/i),
  ],
  ['policy', has(/sender address rejected/i)],
  [
    'reputation',
    has(
      /\bS31[45]0\b|on our block ?list|banned sending IP|\[?TSS\d\d\]?|\[(HM|CS)\d\d\]|low reputation|poor reputation|bad reputation|reputation (of|is|for)|IP=\d[\d.]+ - |traffic not accepted from this IP/i,
    ),
  ],
  ['reputation', (_, dsn) => /^5\.7\.(511|60[5-9]|6[1-4]\d|708|750)$/.test(dsn)],
  ['rate_limited', status('7.28', '4.5')],
  [
    'rate_limited',
    has(
      /rate.?limit|unusual rate|too many (messages|connections|concurrent|emails|errors)|throttl|sending (limit|quota)|maximum sending rate|daily message quota|slow down/i,
    ),
  ],
  [
    'blocklisted',
    has(
      /spamhaus|spamcop|barracudacentral|sorbs|uceprotect|\bRBL\b|dnsbl|blocked using|black[- ]?list|block[- ]?list|\blisted (at|by|in|on)\b/i,
    ),
  ],
  ['authentication', status('7.20', '7.21', '7.22', '7.23', '7.24', '7.26', '7.27', '7.30', '7.32', '7.40', '7.509', '7.515')],
  [
    'authentication',
    has(
      /unauthenticated|\bDMARC\b|\bDKIM\b|\bSPF\b|sender policy framework|required authentication level|not authorized to send (on behalf|from)/i,
    ),
  ],
  ['relay_denied', status('7.64')],
  ['relay_denied', has(/relay(ing)?( access)? (denied|not (permitted|allowed))|unable to relay|do(es)? not relay|not permitted to relay/i)],
  ['mailbox_full', status('2.2')],
  [
    'mailbox_full',
    has(/over ?quota|quota (exceeded|full)|mailbox (is )?full|out of storage|exceeded.{0,30}(storage|quota)|storage.{0,20}exceed/i),
  ],
  ['mailbox_disabled', status('2.1')],
  [
    'mailbox_disabled',
    has(/(mailbox|account|user|recipient|address).{0,40}\b(disabled|inactive|suspended|deactivated|closed|locked|not active)\b/i),
  ],
  ['domain_no_mail', has(/null ?MX|does not accept (e?mail|messages)|domain .{0,60}not accept/i)],
  ['tls', status('7.4', '7.5', '7.10', '7.11')],
  [
    'tls',
    has(
      /\bTLSA?\b.{0,60}(required|fail|handshake|not|error|unavailable)|STARTTLS|certificate|\bDANE\b|MTA-STS|encryption (is )?(needed|required)|cannot start tls/i,
    ),
  ],
  ['connection', (_, dsn, permanent) => !permanent && ['4.1', '4.2'].includes(dsn.slice(2))],
  [
    'connection',
    has(
      /connection (refused|timed out|reset|closed|dropped)|timed out while|no route to host|network is unreachable|lost connection|delivery temporarily suspended: connect|conversation with .{0,80} timed out/i,
    ),
  ],
  [
    'dns',
    (text, _, permanent) =>
      !permanent &&
      /name service error|host (or domain name )?not found|temporary (name )?resolution failure|unable to look up host/i.test(text),
  ],
  ['dns', (text, _, permanent) => !permanent && /^DNS lookup failed/i.test(text) && !/no MX record|not found/i.test(text)],
  ['domain_unknown', (text) => /^DNS lookup failed: .*(no MX record|not found)/i.test(text)],
  ['domain_unknown', status('1.2')],
  [
    'domain_unknown',
    has(
      /host (or domain name )?not found|domain (name )?not found|no such domain|nxdomain|bad destination host|unable to look up host|domain does ?n[o']t exist/i,
    ),
  ],
  [
    'mailbox_unknown',
    (text, dsn) =>
      ['1.1', '1.0', '1.3', '1.6', '1.10'].includes(dsn.slice(2)) ||
      (dsn.slice(2) === '4.1' && /access denied/i.test(text)) ||
      /user unknown|unknown (user|recipient|mailbox|address)|no such (user|recipient|mailbox|address|person)|(mailbox|account|recipient|user|address).{0,40}(does(n't| not) exist|not found|unknown|unavailable|is invalid|not (a )?valid)|invalid (recipient|mailbox|address)|unrouteable address|recipientnotfound|recipient address rejected: (undeliverable|unverified|user)|not a (known|valid) (user|recipient|mailbox)|does(n't| not) have a \S+ account|no user record/i.test(
        text,
      ),
  ],
  [
    'spam_content',
    has(/spam|unsolicited|junk|\bUBE\b|content (rejected|filter|denied)|virus|malware|phish|suspicious|blocked because its content/i),
  ],
  ['dns', status('4.3', '4.4')],
  [
    'server_busy',
    (text, _, permanent) =>
      !permanent &&
      /unavailable|not available|busy|try again|insufficient system|resources|internal (server )?error|write error|temporar/i.test(text),
  ],
  ['server_busy', (_, dsn, permanent) => !permanent && dsn.slice(2, 3) === '3'],
  ['policy', (_, dsn) => dsn.slice(2, 3) === '7'],
  ['policy', has(/policy|prohibit|not allowed|access denied|\bdenied\b|refused|rejected/i)],
  ['protocol', (_, dsn) => dsn.slice(2, 3) === '5' || dsn.slice(2, 3) === '6'],
  ['protocol', has(/syntax|bad sequence|command (not|unrecogni[sz]ed)|\bRFC ?\d|header/i)],
]

export function classifyFailure(input: FailureInput): Failure {
  const reply = splitReply(input.text)
  const dsn = reply.dsn ?? input.dsn ?? ''
  const permanent = dsn ? dsn.startsWith('5') : reply.code !== null && reply.code >= 500
  const rule = RULES.find(([, test]) => test(input.text, dsn, permanent))
  const category = rule?.[0] ?? 'unknown'
  const mapped = KIND[category]
  return { category, kind: mapped === 'by_class' ? (permanent ? 'hard' : 'soft') : mapped, code: reply.code, dsn: dsn || null }
}

const REJECT_RULES: [RejectReason, RegExp][] = [
  ['virus', /virus|malware|clamav|infected/i],
  ['rate_limited', /rate.?limit|too (many|much) (mail|messages|connections|errors)|connection (rate|concurrency) limit/i],
  ['greylisted', /gr[ea]y-?list|\b4\.7\.1 try again later/i],
  ['spam', /spam message rejected|gtube|\bspam\b|score (is )?too high|matched map|rejected by rspamd/i],
  ['relay_denied', /relay access denied|relaying denied|relay not allowed/i],
  ['client_listed', /blocked using|dnsbl|client \[?[^\]]*\]? blocked/i],
  [
    'sender_forbidden',
    /not owned by user|not logged in|sender address rejected: access denied|sender address not allowed|not allowed to send from this address|must authenticate first/i,
  ],
  ['sender_domain', /sender address rejected: (domain not found|malformed|undeliverable)/i],
  ['sender_unknown', /sender address rejected/i],
  [
    'recipient_unknown',
    /user unknown|recipient address rejected|user does(n't| not) exist|mailbox (unavailable|not found|does not exist)/i,
  ],
  ['authentication', /\b(DMARC|SPF|DKIM|ARC)\b/i],
  ['helo', /helo command rejected|\bhelo\b/i],
  ['reverse_dns', /client host rejected: cannot find your|reverse/i],
  ['too_large', /message size|too (large|big)|exceeds/i],
  ['protocol', /protocol error|improper|pipelining|pregreet|non-smtp|syntax|bare (newline|lf)|command rejected: need/i],
  ['temporary', /service (currently )?unavailable|temporar|try again|tempfail|server configuration|internal|lookup failure/i],
  ['policy', /access denied|policy|rejected|blocked|denied/i],
]

export function classifyReject(text: string): RejectReason {
  return REJECT_RULES.find(([, pattern]) => pattern.test(text))?.[0] ?? 'other'
}
