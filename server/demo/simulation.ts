import type { HistoryRow } from '../ingest/rspamd.ts'
import type { ServiceType } from '../../shared/services.ts'
import { refOf, type ServiceEvent } from '../services/driver.ts'
import { eventsOf, type SesEvent } from '../services/ses.ts'
import type { RawLog } from '../parsers/postfix.ts'
import { Dice } from './random.ts'
import {
  DOMAINS,
  HAM_SYMBOLS,
  HOSTNAME,
  LOCAL_PARTS,
  MAILBOXES,
  REMOTES,
  SPAM_SYMBOLS,
  SUBJECTS,
  type DemoSymbol,
  type Remote,
} from './world.ts'

const MINUTE = 60_000
const HOUR = 60 * MINUTE

export interface Output {
  postfix: RawLog[]
  dovecot: RawLog[]
  netfilter: RawLog[]
  scans: HistoryRow[]
  services: Partial<Record<ServiceType, ServiceEvent[]>>
}

interface Waiting {
  qid: string
  sender: string
  rcpt: string
  remote: Remote
  size: number
  born: number
  next: number
  attempts: number
  reason: Failure
  expires: number
}

export interface QuarantineEntry {
  id: number
  qid: string
  subject: string
  score: number
  rcpt: string
  sender: string
  action: string
  created: number
  virus: boolean
}

interface Failure {
  key: string
  weight: number
  permanent: boolean
  dsn: string
  text: (rcpt: string, remote: Remote) => string
  only?: string[]
  recovers?: number
}

const said = (remote: Remote, reply: string, phase: string) =>
  `host ${remote.relay}[${remote.ip}] said: ${reply} (in reply to ${phase} command)`

const FAILURES: Failure[] = [
  {
    key: 'unknown_google',
    weight: 5,
    permanent: true,
    dsn: '5.1.1',
    only: ['google'],
    text: (_, r) =>
      said(
        r,
        "550-5.1.1 The email account that you tried to reach does not exist. Please try 550-5.1.1 double-checking the recipient's email address for typos or 550-5.1.1 unnecessary spaces. For more information, go to 550 5.1.1 https://support.google.com/mail/?p=NoSuchUser a640c23a62f3a-aa8d4s1si4512 - gsmtp",
        'RCPT TO',
      ),
  },
  {
    key: 'unknown_microsoft',
    weight: 4,
    permanent: true,
    dsn: '5.4.1',
    only: ['microsoft'],
    text: (_, r) =>
      said(
        r,
        '550 5.4.1 Recipient address rejected: Access denied. For more information see https://aka.ms/EXOSmtpErrors [DB5PEPF00014B9C.eurprd02.prod.outlook.com]',
        'RCPT TO',
      ),
  },
  {
    key: 'unknown_gmx',
    weight: 5,
    permanent: true,
    dsn: '5.0.0',
    only: ['gmx', 'ionos'],
    text: (_, r) =>
      said(
        r,
        '550 Requested action not taken: mailbox unavailable For explanation visit https://postmaster.gmx.net/en/error-messages',
        'RCPT TO',
      ),
  },
  {
    key: 'unknown',
    weight: 5,
    permanent: true,
    dsn: '5.1.1',
    only: ['telekom', 'strato', 'posteo', 'mailbox_org', 'other', 'apple', 'proton', 'yahoo'],
    text: (rcpt, r) => said(r, `550 5.1.1 <${rcpt}>: Recipient address rejected: User unknown`, 'RCPT TO'),
  },
  {
    key: 'full',
    weight: 3,
    permanent: false,
    dsn: '4.2.2',
    recovers: 0.12,
    text: (rcpt, r) => said(r, `452 4.2.2 <${rcpt}> Mailbox full`, 'RCPT TO'),
  },
  {
    key: 'dmarc_google',
    weight: 0.6,
    permanent: true,
    dsn: '5.7.26',
    only: ['google'],
    text: (_, r) =>
      said(
        r,
        '550-5.7.26 This mail has been blocked because the sender is unauthenticated. 550-5.7.26 Gmail requires all senders to authenticate with either SPF or DKIM. - gsmtp',
        'end of DATA',
      ),
  },
  {
    key: 'spam',
    weight: 0.5,
    permanent: true,
    dsn: '5.7.1',
    only: ['strato', 'other', 'telekom'],
    text: (_, r) => said(r, '554 5.7.1 Message rejected as spam by Content Filtering.', 'end of DATA'),
  },
  {
    key: 'large',
    weight: 0.4,
    permanent: true,
    dsn: '5.3.4',
    text: (_, r) => `message size 31457280 exceeds size limit 26214400 of server ${r.relay}[${r.ip}]`,
  },
  {
    key: 'timeout',
    weight: 2.4,
    permanent: false,
    dsn: '4.4.1',
    only: ['other'],
    recovers: 0.7,
    text: (_, r) => `connect to ${r.relay}[${r.ip}]:25: Connection timed out`,
  },
  {
    key: 'rate_yahoo',
    weight: 2,
    permanent: false,
    dsn: '4.7.0',
    only: ['yahoo'],
    recovers: 0.95,
    text: (_, r) => said(r, '451 4.7.0 Too many messages from 203.0.113.25, slow down', 'MAIL FROM'),
  },
]

const BLOCK: Failure = {
  key: 'block_microsoft',
  weight: 0,
  permanent: true,
  dsn: '5.7.1',
  text: (_, r) =>
    said(
      r,
      "550 5.7.1 Unfortunately, messages from [203.0.113.25] weren't sent. Please contact your Internet service provider since part of their network is on our block list (S3150).",
      'MAIL FROM',
    ),
}

const GREYLIST: Failure = {
  key: 'greylist',
  weight: 0,
  permanent: false,
  dsn: '4.2.0',
  recovers: 1,
  text: (rcpt, r) => said(r, `450 4.2.0 <${rcpt}>: Recipient address rejected: Greylisted, please try again in 300 seconds`, 'RCPT TO'),
}

const DOWN: Failure = {
  key: 'timeout',
  weight: 0,
  permanent: false,
  dsn: '4.4.1',
  recovers: 0,
  text: (_, r) => `connect to ${r.relay}[${r.ip}]:25: Connection timed out`,
}

const CURVE = [
  0.18, 0.12, 0.1, 0.1, 0.12, 0.25, 0.5, 0.95, 1.5, 1.95, 2.05, 1.9, 1.5, 1.6, 1.85, 1.8, 1.65, 1.35, 1.05, 0.95, 0.8, 0.65, 0.45, 0.28,
]

export function activity(at: number): number {
  const date = new Date(at)
  const weekend = date.getDay() === 0 || date.getDay() === 6
  const hour = date.getHours()
  const blend = date.getMinutes() / 60
  const base = CURVE[hour]! * (1 - blend) + CURVE[(hour + 1) % 24]! * blend
  return base * (weekend ? 0.45 : 1.15)
}

export interface DemoRelay {
  host: string
  service: ServiceType | null
}

const emptyOutput = (): Output => ({ postfix: [], dovecot: [], netfilter: [], scans: [], services: {} })

export class Simulation {
  readonly dice: Dice
  readonly relays = new Map<string, DemoRelay>()
  readonly silent = new Set<string>()
  #now: number
  #future: { at: number; run: (at: number) => void }[] = []
  #waiting: Waiting[] = []
  #out: Output = emptyOutput()
  #quarantine: QuarantineEntry[] = []
  #quarantineId = 4100
  #blockFrom = Number.POSITIVE_INFINITY
  #attackFrom = Number.POSITIVE_INFINITY

  constructor(seed: number, start: number) {
    this.dice = new Dice(seed)
    this.#now = start
  }

  get now() {
    return this.#now
  }

  trouble(options: { blockFrom: number; attackFrom: number }) {
    this.#blockFrom = options.blockFrom
    this.#attackFrom = options.attackFrom
  }

  advance(to: number): Output {
    this.#out = emptyOutput()
    while (this.#now < to) {
      const span = Math.min(MINUTE, to - this.#now)
      this.#minute(this.#now, span)
      this.#now += span
      this.#run(this.#now)
    }
    this.#out.postfix.sort((a, b) => a.time - b.time)
    this.#out.scans.sort((a, b) => a.unix_time - b.unix_time)
    return this.#out
  }

  queue() {
    const groups = Map.groupBy(
      this.#waiting.toSorted((a, b) => a.born - b.born),
      (entry) => entry.qid,
    )
    return [...groups.values()].map((entries) => {
      const first = entries[0]!
      return {
        queue_name: 'deferred',
        queue_id: first.qid,
        arrival_time: Math.floor(first.born / 1000),
        message_size: first.size,
        forced_expire: false,
        sender: first.sender,
        recipients: entries.map((entry) => `${entry.rcpt} (${entry.reason.text(entry.rcpt, entry.remote)})`),
      }
    })
  }

  quarantine() {
    return this.#quarantine.map((entry) => ({
      id: entry.id,
      qid: entry.qid,
      subject: entry.subject,
      virus_flag: entry.virus ? 1 : 0,
      score: entry.score,
      rcpt: entry.rcpt,
      sender: entry.sender,
      action: entry.action,
      created: Math.floor(entry.created / 1000),
      notified: 1,
    }))
  }

  dropQuarantine(ids: number[]) {
    this.#quarantine = this.#quarantine.filter((entry) => !ids.includes(entry.id))
  }

  dropQueue(ids: string[], at = Date.now()) {
    const gone = new Set(this.#waiting.filter((item) => ids.includes(item.qid)).map((item) => item.qid))
    this.#waiting = this.#waiting.filter((entry) => !gone.has(entry.qid))
    this.#later(at, (moment) => gone.forEach((qid) => this.#log(moment, 'postfix/postsuper', `${qid}: removed`)))
  }

  retry(ids: string[] | 'all', at = Date.now()) {
    for (const entry of this.#waiting) if (ids === 'all' || ids.includes(entry.qid)) entry.next = at
  }

  #run(to: number) {
    this.#future.sort((a, b) => a.at - b.at)
    while (this.#future[0] && this.#future[0].at <= to) {
      const item = this.#future.shift()!
      item.run(item.at)
    }
    for (const entry of [...this.#waiting]) if (entry.next <= to) this.#attempt(entry, Math.max(entry.next, to - MINUTE))
  }

  #later(at: number, run: (at: number) => void) {
    this.#future.push({ at, run })
  }

  #minute(at: number, span: number) {
    const share = (activity(at) * span) / (24 * HOUR)
    const spread = () => at + this.dice.next() * span
    const times = (perDay: number, work: (at: number) => void) => {
      for (let index = this.dice.poisson(perDay * share); index > 0; index--) work(spread())
    }
    const steady = (perDay: number, work: (at: number) => void) => {
      for (let index = this.dice.poisson((perDay * span) / (24 * HOUR)); index > 0; index--) work(spread())
    }
    times(360, (moment) => this.#outbound(moment))
    times(150, (moment) => this.#appMail(moment))
    times(85, (moment) => this.#accountMail(moment))
    times(430, (moment) => this.#inbound(moment))
    steady(70, (moment) => this.#junk(moment))
    steady(150, (moment) => this.#spamReject(moment))
    steady(45, (moment) => this.#greylisted(moment))
    steady(210, (moment) => this.#refused(moment))
    steady(120, (moment) => this.#screened(moment))
    steady(85, (moment) => this.#badLogin(moment, null))
    times(520, (moment) => this.#login(moment))
    if (at >= this.#attackFrom)
      for (let index = this.dice.poisson(0.9 * (span / MINUTE)); index > 0; index--) this.#badLogin(spread(), 'emi@emi.example')
    if (at >= this.#blockFrom)
      for (let index = this.dice.poisson(0.05 * (span / MINUTE)); index > 0; index--)
        this.#outbound(spread(), REMOTES[this.dice.chance(0.6) ? 1 : 2]!)
    const date = new Date(at)
    if (span === MINUTE && [2, 5].includes(date.getDay()) && date.getHours() === 10 && date.getMinutes() < 12) {
      for (let index = 0; index < 28; index++) this.#newsletter(spread(), date)
    }
  }

  #log(at: number, program: string, message: string, priority = 'info') {
    this.#out.postfix.push({ time: Math.round(at), program, priority, message })
  }

  #qid(): string {
    return this.dice
      .hex(11)
      .toUpperCase()
      .replace(/^\d/, (digit) => 'ABCDEF0123'[Number(digit)]!)
  }

  #ip(): string {
    return this.dice.chance(0.5) ? `198.51.100.${this.dice.int(2, 250)}` : `203.0.113.${this.dice.int(60, 250)}`
  }

  #remote(): Remote {
    return this.dice.weighted(REMOTES, (remote) => remote.weight)
  }

  #person(remote: Remote): string {
    const suffix = this.dice.chance(0.35) ? String(this.dice.int(1, 9)) : ''
    return `${this.dice.pick(LOCAL_PARTS)}${suffix}@${remote.domain}`
  }

  #symbols(pool: DemoSymbol[], count: number, strong: string[]): HistoryRow['symbols'] {
    const chosen = pool.filter((symbol) => strong.includes(symbol.name) || this.dice.chance(count / pool.length))
    return Object.fromEntries(
      chosen.map((symbol) => {
        const score = symbol.name.startsWith('BAYES') ? Math.round(symbol.weight * this.dice.between(0.7, 1) * 100) / 100 : symbol.weight
        const options = symbol.name.startsWith('BAYES') ? [`${(95 + this.dice.next() * 5).toFixed(2)}%`] : []
        return [symbol.name, { score, options, description: symbol.description }]
      }),
    )
  }

  #scan(
    at: number,
    input: {
      mid: string
      from: string
      rcpt: string[]
      ip: string
      user: string | null
      subject: string
      size: number
      action: string
      pool: DemoSymbol[]
      strong: string[]
      score?: number
    },
  ) {
    const symbols = this.#symbols(input.pool, 6, input.strong)!
    const total = Object.values(symbols).reduce((sum, symbol) => sum + (symbol.score ?? 0), 0)
    const score = Math.round((input.score ?? total) * 100) / 100
    this.#out.scans.push({
      'message-id': input.mid,
      unix_time: at / 1000,
      action: input.action,
      score,
      required_score: 15,
      sender_smtp: input.from,
      sender_mime: input.from,
      rcpt_smtp: input.rcpt,
      rcpt_mime: input.rcpt,
      ip: input.ip,
      user: input.user ?? 'unknown',
      subject: input.subject,
      size: input.size,
      time_real: Math.round(this.dice.between(0.08, 0.9) * 1000) / 1000,
      symbols,
    })
    return score
  }

  #accept(at: number, program: string, client: string, mid: string, sender: string, size: number, rcpts: number): string {
    const qid = this.#qid()
    this.#log(at, program, `${qid}: client=${client}`)
    this.#log(at + 40, 'postfix/cleanup', `${qid}: message-id=<${mid}>`)
    this.#log(at + 320, 'postfix/qmgr', `${qid}: from=<${sender}>, size=${size}, nrcpt=${rcpts} (queue active)`)
    return qid
  }

  #outbound(at: number, forced?: Remote) {
    const box = this.dice.weighted(MAILBOXES, (mailbox) => (this.silent.has(mailbox.address) ? 0 : mailbox.sends))
    const kind = box.address.startsWith('bestellung') ? 'order' : box.address.startsWith('rechnung') ? 'invoice' : 'personal'
    const subject = this.dice.pick(SUBJECTS[kind])
    const size = this.dice.chance(0.15) ? this.dice.int(400_000, 9_000_000) : this.dice.int(3200, 90_000)
    const mid = `${this.dice.hex(12)}@${box.address.split('@')[1]}`
    const ip = `198.51.100.${10 + MAILBOXES.indexOf(box)}`
    if (!forced && this.dice.chance(0.12)) return this.#internal(at, box.address, subject, size, mid, ip)
    const many = !forced && this.dice.chance(0.12) ? this.dice.int(2, 4) : 1
    const targets = Array.from({ length: many }, () => {
      const remote = forced ?? this.#remote()
      return { remote, rcpt: this.#person(remote) }
    })
    const service = this.dice.chance(0.6) ? 'postfix/submission/smtpd' : 'postfix/sogo/smtpd'
    const qid = this.#accept(
      at,
      service,
      `client.${box.address.split('@')[1]}[${ip}], sasl_method=PLAIN, sasl_username=${box.address}`,
      mid,
      box.address,
      size,
      many,
    )
    this.#scan(at + 200, {
      mid,
      from: box.address,
      rcpt: targets.map((target) => target.rcpt),
      ip,
      user: box.address,
      subject,
      size,
      action: 'no action',
      pool: HAM_SYMBOLS,
      strong: ['MIME_GOOD', 'BAYES_HAM'],
    })
    let open = 0
    const relay = this.relays.get(box.address)
    for (const { remote, rcpt } of targets) {
      if (relay) this.#relayed(at + 400, { qid, mid, sender: box.address, rcpt, subject }, remote, relay)
      else if (!this.#deliver(at + 340, qid, box.address, rcpt, remote, size, at)) open++
    }
    if (open === 0) this.#log(at + 4200, 'postfix/qmgr', `${qid}: removed`)
  }

  #relayed(
    at: number,
    { qid, mid, sender, rcpt, subject }: { qid: string; mid: string; sender: string; rcpt: string; subject: string },
    remote: Remote,
    { host, service }: DemoRelay,
  ) {
    const total = this.dice.between(0.4, 0.9)
    const id = service === 'ses' ? this.#sesId() : service === 'brevo' ? this.#brevoId(at) : this.dice.hex(24)
    const reply = service === 'ses' ? `250 Ok ${id}` : `250 2.0.0 OK: queued as ${service === 'brevo' ? `<${id}>` : id}`
    this.#log(
      at + total * 1000,
      'postfix/smtp',
      `${qid}: to=<${rcpt}>, relay=${host}[192.0.2.${service === 'ses' ? 200 : 210}]:587, delay=${total.toFixed(2)}, delays=0.21/0.01/0.2/${(total - 0.42).toFixed(2)}, dsn=2.0.0, status=sent (${reply})`,
    )
    if (service === 'ses') this.#sesOutcome(at + 1100, id, sender, rcpt, subject, remote, 0.24)
    if (service === 'brevo') this.#outcome('brevo', at + 1100, { id, mid, sender, rcpt, subject }, remote, 0.52)
  }

  #internal(at: number, sender: string, subject: string, size: number, mid: string, ip: string) {
    const target = this.dice.pick(MAILBOXES.filter((mailbox) => mailbox.address !== sender && !this.silent.has(mailbox.address)))
    const qid = this.#accept(
      at,
      'postfix/submission/smtpd',
      `client.${sender.split('@')[1]}[${ip}], sasl_method=PLAIN, sasl_username=${sender}`,
      mid,
      sender,
      size,
      1,
    )
    this.#scan(at + 200, {
      mid,
      from: sender,
      rcpt: [target.address],
      ip,
      user: sender,
      subject,
      size,
      action: 'no action',
      pool: HAM_SYMBOLS,
      strong: ['MIME_GOOD'],
    })
    this.#lmtp(at + 420, qid, target.address)
    this.#log(at + 520, 'postfix/qmgr', `${qid}: removed`)
  }

  #lmtp(at: number, qid: string, rcpt: string, origTo?: string) {
    const delay = this.dice.between(0.2, 0.9)
    this.#log(
      at,
      'postfix/lmtp',
      `${qid}: to=<${rcpt}>,${origTo ? ` orig_to=<${origTo}>,` : ''} relay=dovecot[172.22.1.250]:24, delay=${delay.toFixed(2)}, delays=${(delay * 0.7).toFixed(2)}/0.01/0.02/${(delay * 0.25).toFixed(2)}, dsn=2.0.0, status=sent (250 2.0.0 <${rcpt}> ${this.dice.hex(22)} Saved)`,
    )
  }

  #failureFor(remote: Remote, at: number): Failure | null {
    if (remote.down) return DOWN
    if (remote.provider === 'microsoft' && at >= this.#blockFrom && this.dice.chance(0.8)) return BLOCK
    if (remote.greylists && this.dice.chance(0.45)) return GREYLIST
    const rate = remote.provider === 'yahoo' ? 0.07 : remote.provider === 'other' ? 0.06 : 0.02
    if (!this.dice.chance(rate)) return null
    const options = FAILURES.filter((failure) => !failure.only || failure.only.includes(remote.provider))
    return this.dice.weighted(options, (failure) => failure.weight)
  }

  #tls(at: number, remote: Remote) {
    const modern = this.dice.chance(0.94)
    const cipher = modern ? 'TLSv1.3 with cipher TLS_AES_256_GCM_SHA384' : 'TLSv1.2 with cipher ECDHE-RSA-AES256-GCM-SHA384'
    this.#log(
      at,
      'postfix/smtp',
      `${this.dice.chance(0.3) ? 'Verified' : 'Trusted'} TLS connection established to ${remote.relay}[${remote.ip}]:25: ${cipher} (256/256 bits) key-exchange X25519 server-signature RSA-PSS (2048 bits) server-digest SHA256`,
    )
  }

  #deliver(at: number, qid: string, sender: string, rcpt: string, remote: Remote, size: number, born: number): boolean {
    const failure = this.#failureFor(remote, at)
    const slow = remote.provider === 'telekom' || remote.provider === 'other' ? 2.2 : 1
    const connect = this.dice.between(0.12, 0.7) * slow
    const transfer = this.dice.between(0.2, 1.6) * slow + size / 6_000_000
    const total = 0.3 + connect + transfer
    const done = at + total * 1000
    const relay = `${remote.relay}[${remote.ip}]:25`
    const delays = `0.3/0.01/${connect.toFixed(2)}/${transfer.toFixed(2)}`
    if (!failure) {
      this.#tls(at + connect * 1000, remote)
      this.#log(
        done,
        'postfix/smtp',
        `${qid}: to=<${rcpt}>, relay=${relay}, delay=${total.toFixed(1)}, delays=${delays}, dsn=2.0.0, status=sent (${this.#accepted(remote)})`,
      )
      return true
    }
    const reached = failure.key !== 'timeout'
    if (reached) this.#tls(at + connect * 1000, remote)
    const line = `${qid}: to=<${rcpt}>, relay=${reached ? relay : 'none'}, delay=${total.toFixed(1)}, delays=${delays}, dsn=${failure.dsn}, status=${failure.permanent ? 'bounced' : 'deferred'} (${failure.text(rcpt, remote)})`
    this.#log(done, 'postfix/smtp', line)
    if (failure.permanent) {
      this.#notice(done + 30, qid, sender)
      return true
    }
    this.#waiting.push({
      qid,
      sender,
      rcpt,
      remote,
      size,
      born,
      next: done + this.dice.between(4, 7) * MINUTE,
      attempts: 1,
      reason: failure,
      expires: born + 5 * 24 * HOUR,
    })
    return false
  }

  #accepted(remote: Remote): string {
    if (remote.provider === 'google') return `250 2.0.0 OK  ${Math.floor(this.#now / 1000)} a640c23a62f3a-${this.dice.hex(10)} - gsmtp`
    if (remote.provider === 'microsoft')
      return `250 2.6.0 <${this.dice.hex(12)}@emi.example> [InternalId=${this.dice.int(10 ** 9, 9 * 10 ** 9)}, Hostname=DB9PR02MB.eurprd02.prod.outlook.com] ${this.dice.int(8000, 40_000)} bytes in 0.${this.dice.int(100, 400)}, 80.1 KB/sec Queued mail for delivery`
    if (remote.provider === 'gmx') return `250 Requested mail action okay, completed: id=${this.dice.hex(18)}`
    return `250 2.0.0 Ok: queued as ${this.dice.hex(10).toUpperCase()}`
  }

  #notice(at: number, qid: string, sender: string) {
    const child = this.#qid()
    this.#log(at, 'postfix/cleanup', `${child}: message-id=<20261223.${child}@${HOSTNAME}>`)
    this.#log(at + 10, 'postfix/bounce', `${qid}: sender non-delivery notification: ${child}`)
    this.#log(at + 20, 'postfix/qmgr', `${child}: from=<>, size=${this.dice.int(3000, 9000)}, nrcpt=1 (queue active)`)
    this.#lmtp(at + 60, child, sender)
    this.#log(at + 80, 'postfix/qmgr', `${child}: removed`)
  }

  #attempt(entry: Waiting, at: number) {
    entry.attempts++
    const age = (at - entry.born) / 1000
    this.#log(at - 200, 'postfix/qmgr', `${entry.qid}: from=<${entry.sender}>, size=${entry.size}, nrcpt=1 (queue active)`)
    const relay = `${entry.remote.relay}[${entry.remote.ip}]:25`
    const recovers = entry.reason.recovers ?? 0
    const settled = this.dice.chance(recovers / Math.max(1, 4 - Math.min(3, entry.attempts)))
    if (settled) {
      this.#tls(at + 200, entry.remote)
      this.#log(
        at + 900,
        'postfix/smtp',
        `${entry.qid}: to=<${entry.rcpt}>, relay=${relay}, delay=${age.toFixed(0)}, delays=${(age - 0.9).toFixed(0)}/0.02/0.31/0.55, dsn=2.0.0, status=sent (${this.#accepted(entry.remote)})`,
      )
      this.#release(entry, at + 950)
      return
    }
    this.#log(
      at + 900,
      'postfix/smtp',
      `${entry.qid}: to=<${entry.rcpt}>, relay=${entry.reason.key === 'timeout' ? 'none' : relay}, delay=${age.toFixed(0)}, delays=${(age - 0.9).toFixed(0)}/0.02/0.61/0.2, dsn=${entry.reason.dsn}, status=deferred (${entry.reason.text(entry.rcpt, entry.remote)})`,
    )
    if (at >= entry.expires) {
      this.#log(at + 1000, 'postfix/qmgr', `${entry.qid}: from=<${entry.sender}>, status=expired, returned to sender`)
      this.#notice(at + 1020, entry.qid, entry.sender)
      this.#release(entry, at + 1200)
      return
    }
    entry.next = at + Math.min(4 * HOUR, 5 * MINUTE * 2 ** Math.min(entry.attempts, 7)) * this.dice.between(0.85, 1.15)
  }

  #release(entry: Waiting, at: number) {
    this.#waiting = this.#waiting.filter((item) => item !== entry)
    if (!this.#waiting.some((item) => item.qid === entry.qid)) this.#log(at, 'postfix/qmgr', `${entry.qid}: removed`)
  }

  #brevoId(at: number): string {
    const stamp = new Date(at).toISOString().replace(/\D/g, '').slice(0, 12)
    return `${stamp}.${this.dice.int(10_000_000_000, 99_999_999_999)}@smtp-relay.mailin.fr`
  }

  #emit(type: ServiceType, events: ServiceEvent[]) {
    ;(this.#out.services[type] ??= []).push(...events)
  }

  #outcome(
    type: ServiceType,
    at: number,
    mail: { id: string; mid: string; sender: string; rcpt: string; subject: string },
    remote: Remote,
    openRate: number,
  ) {
    const common = {
      remoteId: mail.id,
      messageId: mail.mid,
      rcpt: mail.rcpt,
      sentAt: Math.round(at),
      sender: mail.sender,
      from: mail.sender,
      subject: mail.subject,
    }
    const send = (moment: number, kind: ServiceEvent['kind'], extra: Partial<ServiceEvent> = {}) =>
      this.#later(moment, () =>
        this.#emit(type, [{ ...common, kind, at: Math.round(moment), ref: refOf(mail.id, kind, mail.rcpt, moment), ...extra }]),
      )
    send(at + 200, 'sent')
    const moment = at + this.dice.between(700, 4200)
    if (this.dice.chance(0.016)) {
      const full = this.dice.chance(0.3)
      const failure = full
        ? FAILURES.find((item) => item.key === 'full')!
        : (FAILURES.find((item) => item.key.startsWith('unknown') && item.only?.includes(remote.provider)) ?? FAILURES[3]!)
      const reply = failure
        .text(mail.rcpt, remote)
        .replace(/^host \S+ said: /, '')
        .replace(/ \(in reply to .*$/, '')
      return send(moment, 'bounced', { reply, dsn: failure.dsn, failure: full ? 'soft' : 'hard' })
    }
    send(moment, 'delivered', { reply: this.#accepted(remote), relay: remote.relay, ip: remote.ip })
    if (!this.dice.chance(openRate)) return
    const opened = moment + this.dice.between(0.5, 240) * MINUTE
    send(opened, 'opened')
    if (this.dice.chance(0.2)) send(opened + this.dice.between(5, 90) * 1000, 'clicked', { note: 'https://mia-studio.example/rechnung' })
  }

  #sesId(): string {
    return `0107019${this.dice.hex(9)}-${this.dice.hex(8)}-${this.dice.hex(4)}-${this.dice.hex(4)}-${this.dice.hex(4)}-${this.dice.hex(12)}-000000`
  }

  #newsletter(at: number, date: Date) {
    const sender = 'newsletter@lea-shop.example'
    const remote = this.#remote()
    const rcpt = this.#person(remote)
    const subject = SUBJECTS.newsletter[Math.floor(date.getTime() / (3.5 * 24 * HOUR)) % SUBJECTS.newsletter.length]!
    const mid = `${this.dice.hex(12)}@lea-shop.example`
    const size = this.dice.int(38_000, 52_000)
    const qid = this.#accept(
      at,
      'postfix/submission/smtpd',
      `shop.lea-shop.example[198.51.100.18], sasl_method=PLAIN, sasl_username=${sender}`,
      mid,
      sender,
      size,
      1,
    )
    this.#scan(at + 200, {
      mid,
      from: sender,
      rcpt: [rcpt],
      ip: '198.51.100.18',
      user: sender,
      subject,
      size,
      action: 'no action',
      pool: HAM_SYMBOLS,
      strong: ['HAS_LIST_UNSUB', 'MIME_GOOD'],
    })
    const sesId = this.#sesId()
    const total = this.dice.between(0.4, 0.9)
    this.#log(
      at + 400 + total * 1000,
      'postfix/smtp',
      `${qid}: to=<${rcpt}>, relay=email-smtp.eu-central-1.amazonaws.com[192.0.2.200]:587, delay=${total.toFixed(2)}, delays=0.21/0.01/0.2/${(total - 0.42).toFixed(2)}, dsn=2.0.0, status=sent (250 Ok ${sesId})`,
    )
    this.#log(at + 450 + total * 1000, 'postfix/qmgr', `${qid}: removed`)
    this.#sesOutcome(at + 1500, sesId, sender, rcpt, subject, remote, 0.24)
  }

  #accountMail(at: number) {
    const remote = this.#remote()
    const id = [8, 4, 4, 4, 12].map((length) => this.dice.hex(length)).join('-')
    const mail = { id, mid: `${id}@tem.scaleway.com`, sender: 'konto@emi.example', rcpt: this.#person(remote) }
    this.#outcome('scaleway', at, { ...mail, subject: this.dice.pick(SUBJECTS.account) }, remote, 0)
  }

  #appMail(at: number) {
    const remote = this.#remote()
    const sender = 'shop@lea-shop.example'
    const subject = this.dice.pick(SUBJECTS.app)
    this.#sesOutcome(at, this.#sesId(), sender, this.#person(remote), subject, remote, 0.4)
  }

  #sesOutcome(at: number, sesId: string, sender: string, rcpt: string, subject: string, remote: Remote, openRate: number) {
    const mail: SesEvent['mail'] = {
      timestamp: new Date(at).toISOString(),
      messageId: sesId,
      source: sender,
      destination: [rcpt],
      tags: { 'ses:configuration-set': ['lea-shop'] },
      commonHeaders: { from: [sender], to: [rcpt], subject, messageId: `<${sesId}@eu-central-1.amazonses.com>` },
    }
    const send = (moment: number, event: Omit<SesEvent, 'mail'>) =>
      this.#later(moment, () => this.#emit('ses', eventsOf({ ...event, mail })))
    send(at + 300, { eventType: 'Send' })
    const bounced = this.dice.chance(0.014)
    if (bounced) {
      const full = this.dice.chance(0.25)
      const failure = full
        ? FAILURES.find((item) => item.key === 'full')!
        : (FAILURES.find((item) => item.key.startsWith('unknown') && item.only?.includes(remote.provider)) ?? FAILURES[3]!)
      const reply = failure
        .text(rcpt, remote)
        .replace(/^host \S+ said: /, '')
        .replace(/ \(in reply to .*$/, '')
      const suppressed = !full && this.dice.chance(0.2)
      const moment = at + this.dice.between(1500, 9000)
      send(moment, {
        eventType: 'Bounce',
        bounce: {
          bounceType: full ? 'Transient' : 'Permanent',
          bounceSubType: suppressed ? 'OnAccountSuppressionList' : full ? 'MailboxFull' : 'General',
          bouncedRecipients: [
            {
              emailAddress: rcpt,
              action: 'failed',
              status: failure.dsn,
              diagnosticCode: suppressed
                ? 'Amazon SES did not send the message to this address because it is on the suppression list for your account.'
                : `smtp; ${reply}`,
            },
          ],
          timestamp: new Date(moment).toISOString(),
          remoteMtaIp: remote.ip,
          reportingMTA: 'dns; b224-13.smtp-out.eu-central-1.amazonses.com',
        },
      })
      return
    }
    const wait = this.dice.between(600, 3800)
    const moment = at + wait
    send(moment, {
      eventType: 'Delivery',
      delivery: {
        timestamp: new Date(moment).toISOString(),
        processingTimeMillis: Math.round(wait),
        recipients: [rcpt],
        smtpResponse: this.#accepted(remote),
        remoteMtaIp: remote.ip,
        reportingMTA: 'b224-13.smtp-out.eu-central-1.amazonses.com',
      },
    })
    if (this.dice.chance(openRate)) {
      const opened = moment + this.dice.between(0.5, 300) * MINUTE
      send(opened, {
        eventType: 'Open',
        open: { timestamp: new Date(opened).toISOString(), ipAddress: '192.0.2.99', userAgent: 'Mozilla/5.0' },
      })
      if (this.dice.chance(0.28)) {
        const clicked = opened + this.dice.between(5, 90) * 1000
        send(clicked, {
          eventType: 'Click',
          click: { timestamp: new Date(clicked).toISOString(), ipAddress: '192.0.2.99', link: 'https://lea-shop.example/winter' },
        })
      }
    }
    if (this.dice.chance(0.0006)) {
      const complained = moment + this.dice.between(10, 600) * MINUTE
      send(complained, {
        eventType: 'Complaint',
        complaint: {
          timestamp: new Date(complained).toISOString(),
          complainedRecipients: [{ emailAddress: rcpt }],
          complaintFeedbackType: 'abuse',
          userAgent: 'Yahoo!-Mail-Feedback/2.0',
        },
      })
    }
  }

  #target() {
    return this.dice.weighted(MAILBOXES, (mailbox) => (this.silent.has(mailbox.address) ? 0 : mailbox.receives))
  }

  #inbound(at: number, retried = false) {
    const box = this.#target()
    const remote = this.#remote()
    const sender = this.#person(remote)
    const subject = this.dice.pick(SUBJECTS.inbound)
    const size = this.dice.chance(0.2) ? this.dice.int(300_000, 6_000_000) : this.dice.int(4000, 120_000)
    const mid = `${this.dice.hex(14)}@${remote.domain}`
    const client = `${remote.relay}[${remote.ip}]`
    const alias = !retried && this.dice.chance(0.14) ? `info@${box.address.split('@')[1]}` : undefined
    this.#log(
      at - 60,
      'postfix/smtpd',
      `Anonymous TLS connection established from ${client}: TLSv1.3 with cipher TLS_AES_256_GCM_SHA384 (256/256 bits) key-exchange X25519 server-signature ECDSA (prime256v1) server-digest SHA256`,
    )
    const qid = this.#accept(at, 'postfix/smtpd', client, mid, sender, size, 1)
    this.#scan(at + 220, {
      mid,
      from: sender,
      rcpt: [alias ?? box.address],
      ip: remote.ip,
      user: null,
      subject,
      size,
      action: 'no action',
      pool: HAM_SYMBOLS,
      strong: ['R_SPF_ALLOW', 'R_DKIM_ALLOW'],
    })
    if (!alias && this.dice.chance(0.03)) {
      const forward = REMOTES[0]!
      this.#deliver(at + 420, qid, sender, `emi@${forward.domain}`, forward, size, at)
    } else {
      this.#lmtp(at + 480, qid, box.address, alias)
    }
    this.#log(at + 3600, 'postfix/qmgr', `${qid}: removed`)
  }

  #spammer() {
    const ip = this.#ip()
    const domain = `${this.dice.pick(['angebot', 'konto', 'paket', 'sicher', 'bonus', 'mailer'])}-${this.dice.int(10, 99)}.invalid`
    const host = this.dice.chance(0.45) ? 'unknown' : `host-${ip.replaceAll('.', '-')}.${domain}`
    return { ip, domain, host, sender: `${this.dice.pick(['info', 'service', 'noreply', 'kunden'])}@${domain}` }
  }

  #junk(at: number) {
    const box = this.#target()
    const from = this.#spammer()
    const subject = this.dice.pick(SUBJECTS.spam)
    const mid = `${this.dice.hex(14)}@${from.domain}`
    const size = this.dice.int(3000, 60_000)
    const qid = this.#accept(at, 'postfix/smtpd', `${from.host}[${from.ip}]`, mid, from.sender, size, 1)
    const score = this.#scan(at + 260, {
      mid,
      from: from.sender,
      rcpt: [box.address],
      ip: from.ip,
      user: null,
      subject,
      size,
      action: 'add header',
      pool: SPAM_SYMBOLS,
      strong: ['BAYES_SPAM', 'R_SPF_FAIL'],
      score: this.dice.between(8, 14.8),
    })
    this.#lmtp(at + 520, qid, box.address)
    this.#log(at + 600, 'postfix/qmgr', `${qid}: removed`)
    if (this.dice.chance(0.4)) this.#hold(at, qid, subject, score, box.address, from.sender, 'add header')
  }

  #hold(at: number, qid: string, subject: string, score: number, rcpt: string, sender: string, action: string) {
    this.#quarantine.push({
      id: ++this.#quarantineId,
      qid,
      subject,
      score,
      rcpt,
      sender,
      action,
      created: at,
      virus: action === 'reject' && this.dice.chance(0.06),
    })
    if (this.#quarantine.length > 140) this.#quarantine.shift()
  }

  #spamReject(at: number) {
    const box = this.#target()
    const from = this.#spammer()
    const subject = this.dice.pick(SUBJECTS.spam)
    const mid = `${this.dice.hex(14)}@${from.domain}`
    const size = this.dice.int(3000, 60_000)
    const qid = this.#qid()
    this.#log(at, 'postfix/smtpd', `${qid}: client=${from.host}[${from.ip}]`)
    this.#log(at + 40, 'postfix/cleanup', `${qid}: message-id=<${mid}>`)
    const score = this.#scan(at + 240, {
      mid,
      from: from.sender,
      rcpt: [box.address],
      ip: from.ip,
      user: null,
      subject,
      size,
      action: 'reject',
      pool: SPAM_SYMBOLS,
      strong: ['BAYES_SPAM', 'FUZZY_DENIED'],
      score: this.dice.between(15.2, 29),
    })
    this.#log(
      at + 300,
      'postfix/cleanup',
      `${qid}: milter-reject: END-OF-MESSAGE from ${from.host}[${from.ip}]: 5.7.1 Spam message rejected; from=<${from.sender}> to=<${box.address}> proto=ESMTP helo=<${from.domain}>`,
    )
    if (this.dice.chance(0.45)) this.#hold(at, qid, subject, score, box.address, from.sender, 'reject')
  }

  #greylisted(at: number) {
    const box = this.#target()
    const remote = REMOTES[this.dice.int(10, 13)]!
    const sender = this.#person(remote)
    const mid = `${this.dice.hex(14)}@${remote.domain}`
    const qid = this.#qid()
    const size = this.dice.int(3000, 40_000)
    this.#log(at, 'postfix/smtpd', `${qid}: client=${remote.relay}[${remote.ip}]`)
    this.#log(at + 40, 'postfix/cleanup', `${qid}: message-id=<${mid}>`)
    this.#scan(at + 200, {
      mid,
      from: sender,
      rcpt: [box.address],
      ip: remote.ip,
      user: null,
      subject: this.dice.pick(SUBJECTS.inbound),
      size,
      action: 'greylist',
      pool: SPAM_SYMBOLS,
      strong: ['GREYLIST'],
      score: this.dice.between(7, 7.9),
    })
    this.#log(
      at + 260,
      'postfix/cleanup',
      `${qid}: milter-reject: END-OF-MESSAGE from ${remote.relay}[${remote.ip}]: 4.7.1 Try again later; from=<${sender}> to=<${box.address}> proto=ESMTP helo=<${remote.relay}>`,
    )
    if (this.dice.chance(0.8)) this.#later(at + this.dice.between(5, 14) * MINUTE, (moment) => this.#inbound(moment, true))
  }

  #refused(at: number) {
    const from = this.#spammer()
    const domain = this.dice.pick(DOMAINS)
    const guess = this.dice.pick(['admin', 'office', 'sales', 'webmaster', 'kontakt1', 'mia1', 'lea2'])
    const reasons: [number, string, string][] = [
      [5, '554 5.7.1 <{rcpt}>: Relay access denied', `${guess}@example.net`],
      [6, '550 5.1.1 <{rcpt}>: Recipient address rejected: User unknown in virtual mailbox table', `${guess}@${domain}`],
      [3, `450 4.1.8 <${from.sender}>: Sender address rejected: Domain not found`, `${guess}@${domain}`],
      [1, '504 5.5.2 <User>: Helo command rejected: need fully-qualified hostname', `${guess}@${domain}`],
    ]
    const [, text, rcpt] = this.dice.weighted(reasons, ([weight]) => weight)
    this.#log(
      at,
      'postfix/smtpd',
      `NOQUEUE: reject: RCPT from ${from.host}[${from.ip}]: ${text.replace('{rcpt}', rcpt)}; from=<${from.sender}> to=<${rcpt}> proto=ESMTP helo=<${from.domain}>`,
    )
  }

  #screened(at: number) {
    const from = this.#spammer()
    const rcpt = this.#target().address
    const port = this.dice.int(20_000, 60_000)
    this.#log(at - 400, 'postfix/postscreen', `DNSBL rank ${this.dice.int(6, 18)} for [${from.ip}]:${port}`)
    this.#log(
      at,
      'postfix/postscreen',
      `NOQUEUE: reject: RCPT from [${from.ip}]:${port}: 550 5.7.1 Service unavailable; client [${from.ip}] blocked using zen.spamhaus.org; from=<${from.sender}>, to=<${rcpt}>, proto=ESMTP, helo=<${from.domain}>`,
    )
  }

  #badLogin(at: number, target: string | null) {
    const user =
      target ??
      this.dice.pick([
        'admin@emi.example',
        'test@mia-studio.example',
        'info@lea-shop.example',
        'mia@mia-studio.example',
        'lea@lea-shop.example',
      ])
    const ip = target ? `198.51.100.${200 + this.dice.int(0, 6)}` : this.#ip()
    this.#log(
      at,
      this.dice.chance(0.6) ? 'postfix/smtps/smtpd' : 'postfix/submission/smtpd',
      `warning: unknown[${ip}]: SASL LOGIN authentication failed: UGFzc3dvcmQ6, sasl_username=${user}`,
      'warn',
    )
    if (this.dice.chance(0.12))
      this.#out.netfilter.push({
        time: Math.round(at + 900),
        program: 'netfilter',
        priority: 'crit',
        message: `Banning ${ip}/32 for 30 minutes`,
      })
  }

  #login(at: number) {
    const box = this.#target()
    const ip = `198.51.100.${10 + MAILBOXES.indexOf(box)}`
    this.#out.dovecot.push({
      time: Math.round(at),
      program: 'dovecot',
      priority: 'info',
      message: `imap-login: Login: user=<${box.address}>, method=PLAIN, rip=${ip}, lip=172.22.1.250, mpid=${this.dice.int(100, 30_000)}, TLS, session=<${this.dice.hex(16)}>`,
    })
  }
}
