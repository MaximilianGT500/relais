import type { FailureCategory, FailureKind } from '../../shared/failures.ts'
import type { Status } from '../../shared/status.ts'
import { classifyFailure, type Failure } from '../parsers/failure.ts'
import { detectProvider } from '../parsers/provider.ts'
import { domainOf, type DeliveryPatch, type DeliveryRow, type Ledger } from './ledger.ts'

interface Recipient {
  emailAddress: string
  status?: string
  action?: string
  diagnosticCode?: string
}

export interface SesEvent {
  eventType?: string
  notificationType?: string
  mail: {
    timestamp: string
    messageId: string
    source?: string
    destination?: string[]
    tags?: Record<string, string[]>
    commonHeaders?: { from?: string[]; to?: string[]; subject?: string; messageId?: string }
  }
  bounce?: {
    bounceType: string
    bounceSubType: string
    bouncedRecipients: Recipient[]
    timestamp: string
    reportingMTA?: string
    remoteMtaIp?: string
  }
  complaint?: {
    complainedRecipients: Recipient[]
    timestamp: string
    complaintFeedbackType?: string
    complaintSubType?: string | null
    userAgent?: string
  }
  delivery?: {
    timestamp: string
    recipients: string[]
    smtpResponse?: string
    processingTimeMillis?: number
    reportingMTA?: string
    remoteMtaIp?: string
  }
  deliveryDelay?: { timestamp: string; delayType: string; delayedRecipients: Recipient[]; expirationTime?: string; reportingMTA?: string }
  reject?: { reason?: string }
  failure?: { templateName?: string; errorMessage?: string }
  open?: { timestamp: string; ipAddress?: string; userAgent?: string }
  click?: { timestamp: string; ipAddress?: string; userAgent?: string; link?: string }
}

export interface SesOptions {
  keepSubjects: () => boolean
}

const FINAL: Status[] = ['delivered', 'bounced', 'expired', 'rejected']

const SUBTYPES: Record<string, FailureCategory> = {
  NoEmail: 'mailbox_unknown',
  Suppressed: 'suppressed',
  OnAccountSuppressionList: 'suppressed',
  MailboxFull: 'mailbox_full',
  MessageTooLarge: 'too_large',
  ContentRejected: 'spam_content',
  AttachmentRejected: 'policy',
}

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

function providerOf(rcpt: string, reply: string | null | undefined, before: string | undefined): string {
  const hint = reply ? REPLY_HINTS.find(([, pattern]) => pattern.test(reply))?.[0] : undefined
  if (hint) return hint
  const detected = detectProvider(null, domainOf(rcpt))
  return detected === 'other' && before && before !== 'ses' ? before : detected
}

function failureOf(type: string, subtype: string, recipient: Recipient): Failure {
  const text = (recipient.diagnosticCode ?? '').replace(/^smtp;\s*/i, '')
  const found = classifyFailure({ text, dsn: recipient.status ?? null })
  const category = SUBTYPES[subtype] ?? found.category
  const base =
    category === found.category
      ? found.kind
      : category === 'suppressed' || category === 'spam_content' || category === 'policy'
        ? 'block'
        : found.kind
  const kind: FailureKind = base === 'block' ? 'block' : type === 'Permanent' ? 'hard' : type === 'Transient' ? 'soft' : base
  return { ...found, category, kind }
}

export class SesIngest {
  readonly #ledger: Ledger
  readonly #options: SesOptions

  constructor(ledger: Ledger, options: SesOptions) {
    this.#ledger = ledger
    this.#options = options
  }

  ingest(events: SesEvent[]) {
    this.#ledger.batch(() => events.forEach((event) => this.#apply(event)))
  }

  #apply(event: SesEvent) {
    const type = (event.eventType ?? event.notificationType ?? '').replace(/\s/g, '')
    const message = this.#message(event)
    switch (type) {
      case 'Send':
        return this.#send(event, message)
      case 'Delivery':
        return this.#delivery(event, message)
      case 'Bounce':
        return this.#bounce(event, message)
      case 'Complaint':
        return this.#complaint(event, message)
      case 'DeliveryDelay':
        return this.#delay(event, message)
      case 'Reject':
        return this.#refuse(message, Date.parse(event.mail.timestamp), event.reject?.reason ?? 'Bad content', 'spam_content')
      case 'RenderingFailure':
        return this.#refuse(message, Date.parse(event.mail.timestamp), event.failure?.errorMessage ?? 'Rendering failure', 'protocol')
      case 'Open':
        return this.#engage(message, 'opened', event.open?.timestamp, event.open?.userAgent ?? null)
      case 'Click':
        return this.#engage(message, 'clicked', event.click?.timestamp, event.click?.link ?? null)
    }
  }

  #message(event: SesEvent): number {
    const sesId = event.mail.messageId.toLowerCase()
    const known = this.#ledger.db.get<{ id: number }>('SELECT id FROM messages WHERE ses_id = ? ORDER BY source LIMIT 1', [sesId])
    if (known) return known.id
    const at = Date.parse(event.mail.timestamp)
    const headers = event.mail.commonHeaders
    const sender = addressOf(event.mail.source ?? headers?.from?.[0] ?? '')
    const id = this.#ledger.createMessage({
      source: 'ses',
      direction: 'out',
      status: 'relayed',
      ses_id: sesId,
      message_id: headers?.messageId?.replace(/^<|>$/g, '') ?? null,
      sender: sender || null,
      from_header: headers?.from?.[0] ? addressOf(headers.from[0]) : null,
      subject: this.#options.keepSubjects() ? (headers?.subject ?? null) : null,
      nrcpt: event.mail.destination?.length ?? null,
      service: event.mail.tags?.['ses:configuration-set']?.[0] ?? 'ses',
      first_at: at,
    })
    this.#ledger.addEvent(id, null, at, 'accepted', 'Amazon SES', { service: 'ses' })
    return id
  }

  #upsert(message: number, rcpt: string, at: number, patch: DeliveryPatch): DeliveryRow {
    const address = addressOf(rcpt)
    const known = this.#ledger.findDelivery(message, address)
    if (known) return this.#ledger.patchDelivery(known, { ...patch, last_at: Math.max(at, known.first_at) })
    const owner = this.#ledger.message(message)
    const id = this.#ledger.createDelivery({
      status: 'relayed',
      attempts: 1,
      ...patch,
      message,
      rcpt: address,
      source: 'ses',
      direction: 'out',
      own_domain: owner.sender_domain,
      provider: patch.provider ?? providerOf(address, null, undefined),
      ses_id: owner.ses_id,
      first_at: at,
    })
    return this.#ledger.db.get<DeliveryRow>('SELECT * FROM deliveries WHERE id = ?', [id])!
  }

  #before(message: number, rcpt: string) {
    return this.#ledger.findDelivery(message, addressOf(rcpt))
  }

  #send(event: SesEvent, message: number) {
    const at = Date.parse(event.mail.timestamp)
    for (const rcpt of event.mail.destination ?? []) {
      if (!this.#before(message, rcpt)) this.#upsert(message, rcpt, at, { status: 'relayed' })
    }
    this.#ledger.settle(message, at)
  }

  #delivery(event: SesEvent, message: number) {
    const detail = event.delivery
    if (!detail) return
    const at = Date.parse(detail.timestamp)
    for (const rcpt of detail.recipients) {
      const before = this.#before(message, rcpt)
      if (before?.status === 'bounced') continue
      const row = this.#upsert(message, rcpt, at, {
        status: 'delivered',
        provider: providerOf(rcpt, detail.smtpResponse, before?.provider),
        relay_host: before?.relay_host ?? detail.reportingMTA ?? null,
        relay_ip: detail.remoteMtaIp ?? before?.relay_ip ?? null,
        response: detail.smtpResponse ?? null,
        dsn: /\b(2\.\d{1,3}\.\d{1,3})\b/.exec(detail.smtpResponse ?? '')?.[1] ?? null,
        code: 250,
        category: null,
        kind: null,
        delay: detail.processingTimeMillis === undefined ? null : detail.processingTimeMillis / 1000,
      })
      this.#ledger.addEvent(message, row.id, at, 'delivered', detail.smtpResponse ?? null, { via: 'ses' })
    }
    this.#ledger.settle(message, at)
  }

  #bounce(event: SesEvent, message: number) {
    const detail = event.bounce
    if (!detail) return
    const at = Date.parse(detail.timestamp)
    for (const recipient of detail.bouncedRecipients) {
      const failure = failureOf(detail.bounceType, detail.bounceSubType, recipient)
      const response = recipient.diagnosticCode?.replace(/^smtp;\s*/i, '') ?? `${detail.bounceType} ${detail.bounceSubType}`
      const before = this.#before(message, recipient.emailAddress)
      const row = this.#upsert(message, recipient.emailAddress, at, {
        status: 'bounced',
        provider: providerOf(recipient.emailAddress, response, before?.provider),
        dsn: failure.dsn ?? recipient.status ?? null,
        code: failure.code,
        response,
        category: failure.category,
        kind: failure.kind,
        relay_ip: detail.remoteMtaIp ?? before?.relay_ip ?? null,
      })
      this.#ledger.addEvent(message, row.id, at, 'bounced', response, {
        via: 'ses',
        category: failure.category,
        type: detail.bounceType,
        subtype: detail.bounceSubType,
      })
    }
    this.#ledger.settle(message, at)
  }

  #complaint(event: SesEvent, message: number) {
    const detail = event.complaint
    if (!detail) return
    const at = Date.parse(detail.timestamp)
    for (const recipient of detail.complainedRecipients) {
      const before = this.#before(message, recipient.emailAddress)
      const row = before ?? this.#upsert(message, recipient.emailAddress, at, { status: 'delivered' })
      if (row.complaint_at === null) this.#ledger.patchDelivery(row, { complaint_at: at })
      this.#ledger.addEvent(message, row.id, at, 'complaint', detail.complaintFeedbackType ?? null, { agent: detail.userAgent })
    }
    this.#ledger.settle(message, at)
  }

  #delay(event: SesEvent, message: number) {
    const detail = event.deliveryDelay
    if (!detail) return
    const at = Date.parse(detail.timestamp)
    for (const recipient of detail.delayedRecipients) {
      const before = this.#before(message, recipient.emailAddress)
      if (before && FINAL.includes(before.status)) continue
      const failure = classifyFailure({
        text: (recipient.diagnosticCode ?? detail.delayType).replace(/^smtp;\s*/i, ''),
        dsn: recipient.status ?? null,
      })
      const row = this.#upsert(message, recipient.emailAddress, at, {
        status: 'deferred',
        dsn: failure.dsn,
        code: failure.code,
        response: recipient.diagnosticCode?.replace(/^smtp;\s*/i, '') ?? detail.delayType,
        category: failure.category,
        kind: 'soft',
        attempts: (before?.attempts ?? 0) + 1,
      })
      this.#ledger.addEvent(message, row.id, at, 'deferred', recipient.diagnosticCode ?? detail.delayType, {
        via: 'ses',
        expires: detail.expirationTime,
      })
    }
    this.#ledger.settle(message, at)
  }

  #refuse(message: number, at: number, reason: string, category: FailureCategory) {
    for (const row of this.#ledger.deliveries(message)) {
      this.#ledger.patchDelivery(row, { status: 'bounced', response: reason, category, kind: 'block', last_at: at })
      this.#ledger.addEvent(message, row.id, at, 'bounced', reason, { via: 'ses', category })
    }
    this.#ledger.settle(message, at)
  }

  #engage(message: number, type: 'opened' | 'clicked', timestamp: string | undefined, text: string | null) {
    if (!timestamp) return
    const at = Date.parse(timestamp)
    const rows = this.#ledger.deliveries(message)
    const row = rows.length === 1 ? rows[0] : undefined
    const field = type === 'opened' ? 'opened_at' : 'clicked_at'
    if (row && row[field] === null) this.#ledger.patchDelivery(row, { [field]: at })
    this.#ledger.addEvent(message, row?.id ?? null, at, type, text)
  }
}
