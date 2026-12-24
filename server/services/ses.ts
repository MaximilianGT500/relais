import type { FailureCategory } from '../../shared/failures.ts'
import { sesHost, sesRegionOf } from '../../shared/routes.ts'
import { SES_REGIONS } from '../../shared/services.ts'
import { m } from '../../shared/speech.ts'
import type { ServiceDomain, ServiceRecord } from '../../shared/types.ts'
import { SesClients, type SesIdentity } from './aws.ts'
import { EMPTY_ACCOUNT, HookRefused, refOf, trimId, type ServiceConfig, type ServiceDriver, type ServiceEvent } from './driver.ts'
import { answerTo } from './hook.ts'
import { confirmSubscription, eventFromMessage, eventFromQueue, readEnvelope } from './sns.ts'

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

const SUBTYPES: Record<string, FailureCategory> = {
  NoEmail: 'mailbox_unknown',
  Suppressed: 'suppressed',
  OnAccountSuppressionList: 'suppressed',
  MailboxFull: 'mailbox_full',
  MessageTooLarge: 'too_large',
  ContentRejected: 'spam_content',
  AttachmentRejected: 'policy',
}

const spoken = (code: string | undefined) => code?.replace(/^smtp;\s*/i, '')

export function eventsOf(event: SesEvent): ServiceEvent[] {
  const { mail } = event
  const sentAt = Date.parse(mail.timestamp)
  const id = mail.messageId.toLowerCase()
  const common = {
    remoteId: id,
    messageId: trimId(mail.commonHeaders?.messageId),
    sentAt,
    sender: mail.source ?? mail.commonHeaders?.from?.[0] ?? null,
    from: mail.commonHeaders?.from?.[0] ?? null,
    subject: mail.commonHeaders?.subject ?? null,
    recipients: mail.destination?.length ?? null,
    stream: mail.tags?.['ses:configuration-set']?.[0] ?? null,
  }
  const make = (kind: ServiceEvent['kind'], at: number, rcpt: string | null, extra: Partial<ServiceEvent> = {}): ServiceEvent => ({
    ...common,
    kind,
    at,
    rcpt,
    ref: refOf(id, kind, rcpt, at),
    ...extra,
  })
  const everyone = mail.destination ?? []
  switch ((event.eventType ?? event.notificationType ?? '').replace(/\s/g, '')) {
    case 'Send':
      return everyone.map((rcpt) => make('sent', sentAt, rcpt))
    case 'Delivery': {
      const detail = event.delivery
      return (detail?.recipients ?? []).map((rcpt) =>
        make('delivered', Date.parse(detail!.timestamp), rcpt, {
          reply: detail!.smtpResponse ?? null,
          ip: detail!.remoteMtaIp ?? null,
          delay: detail!.processingTimeMillis === undefined ? null : detail!.processingTimeMillis / 1000,
        }),
      )
    }
    case 'Bounce': {
      const detail = event.bounce
      return (detail?.bouncedRecipients ?? []).map((recipient) =>
        make('bounced', Date.parse(detail!.timestamp), recipient.emailAddress, {
          reply: spoken(recipient.diagnosticCode) ?? `${detail!.bounceType} ${detail!.bounceSubType}`,
          dsn: recipient.status ?? null,
          category: SUBTYPES[detail!.bounceSubType] ?? null,
          failure: detail!.bounceType === 'Permanent' ? 'hard' : detail!.bounceType === 'Transient' ? 'soft' : null,
          ip: detail!.remoteMtaIp ?? null,
          data: { type: detail!.bounceType, subtype: detail!.bounceSubType },
        }),
      )
    }
    case 'Complaint': {
      const detail = event.complaint
      return (detail?.complainedRecipients ?? []).map((recipient) =>
        make('complaint', Date.parse(detail!.timestamp), recipient.emailAddress, {
          note: detail!.complaintFeedbackType ?? null,
          data: { agent: detail!.userAgent },
        }),
      )
    }
    case 'DeliveryDelay': {
      const detail = event.deliveryDelay
      return (detail?.delayedRecipients ?? []).map((recipient) =>
        make('deferred', Date.parse(detail!.timestamp), recipient.emailAddress, {
          reply: spoken(recipient.diagnosticCode) ?? detail!.delayType,
          dsn: recipient.status ?? null,
          data: { expires: detail!.expirationTime },
        }),
      )
    }
    case 'Reject':
      return everyone.map((rcpt) =>
        make('bounced', sentAt, rcpt, { reply: event.reject?.reason ?? 'Bad content', category: 'spam_content' }),
      )
    case 'RenderingFailure':
      return everyone.map((rcpt) =>
        make('bounced', sentAt, rcpt, {
          reply: event.failure?.errorMessage ?? 'Rendering failure',
          category: 'protocol',
          failure: 'block',
        }),
      )
    case 'Open':
      return event.open
        ? [
            make('opened', Date.parse(event.open.timestamp), everyone.length === 1 ? everyone[0]! : null, {
              note: event.open.userAgent ?? null,
            }),
          ]
        : []
    case 'Click':
      return event.click
        ? [
            make('clicked', Date.parse(event.click.timestamp), everyone.length === 1 ? everyone[0]! : null, {
              note: event.click.link ?? null,
            }),
          ]
        : []
    default:
      return []
  }
}

function toDomain(identity: SesIdentity, region: string): ServiceDomain {
  const dkim = (identity.name.includes('@') ? [] : identity.dkim.tokens).map((token): ServiceRecord => ({
    role: 'dkim',
    type: 'CNAME',
    name: `${token}._domainkey.${identity.name}`,
    value: `${token}.${identity.dkim.zone}`,
    ok: identity.dkim.status === 'SUCCESS' ? true : identity.dkim.status === 'FAILED' ? false : null,
  }))
  const right = identity.mailFrom?.status === 'SUCCESS' ? true : identity.mailFrom?.status === 'FAILED' ? false : null
  const bounce: ServiceRecord[] = identity.mailFrom
    ? [
        { role: 'return_path', type: 'MX', name: identity.mailFrom.domain, value: `10 feedback-smtp.${region}.amazonses.com`, ok: right },
        { role: 'spf', type: 'TXT', name: identity.mailFrom.domain, value: 'v=spf1 include:amazonses.com ~all', ok: right },
      ]
    : []
  return {
    id: identity.name,
    name: identity.name,
    state: identity.verified ? 'verified' : identity.status === 'FAILED' ? 'failed' : 'pending',
    records: [...dkim, ...bounce],
    returnPath: identity.mailFrom?.domain ?? null,
    score: null,
    detail:
      !identity.verified && identity.name.includes('@')
        ? m`Wartet auf die Bestätigung per E-Mail`
        : identity.configurationSet
          ? m`Konfigurationssatz ${identity.configurationSet}`
          : null,
  }
}

const listOf = (value: string | undefined) => (value ?? '').split(/[\s,]+/).filter(Boolean)

export function ses(config: ServiceConfig, endpoint?: string): ServiceDriver {
  const region = config.region || 'eu-central-1'
  const place = String(SES_REGIONS.find(([id]) => id === region)?.[1] ?? region)
  const client = new SesClients({
    region,
    accessKeyId: config.accessKeyId ?? '',
    secretAccessKey: config.secretAccessKey ?? '',
    queueUrl: config.queueUrl ?? '',
    endpoint: endpoint ?? '',
  })
  const topics = listOf(config.topics)

  return {
    account: async () => {
      const account = await client.account()
      return {
        ...EMPTY_ACCOUNT,
        name: place,
        plan: account.insights ? 'Virtual Deliverability Manager' : null,
        state:
          !account.sending || account.enforcement === 'SHUTDOWN'
            ? 'paused'
            : account.enforcement === 'PROBATION'
              ? 'review'
              : account.production
                ? 'active'
                : 'sandbox',
        quota: { used: account.sent24h, limit: account.max24h > 0 ? account.max24h : null, period: 'rolling', resetAt: null },
        rate: account.rate,
        bounceRate: account.bounceRate,
        complaintRate: account.complaintRate,
        measuredAt: account.reputationAt,
      }
    },
    domains: async () => (await client.identities()).map((entry) => toDomain(entry, region)),
    addDomain: (name, returnPath) => client.addDomain(name, returnPath),
    setReturnPath: (name, returnPath) => client.setMailFrom(name, returnPath),
    sets: () => client.configurationSets(),
    smtpLogin: (host) => {
      const place = sesRegionOf(host)
      return place && host === sesHost(place) ? client.smtpLogin(place) : null
    },
    statistics: async () =>
      (await client.statistics()).map((point) => ({
        ts: point.ts,
        sent: point.attempts,
        bounced: point.bounces,
        complaints: point.complaints,
        rejected: point.rejects,
      })),
    suppressed: async () =>
      (await client.suppressed()).map((entry) => ({
        id: entry.address,
        address: entry.address,
        reason: entry.reason === 'COMPLAINT' ? ('complaint' as const) : ('bounce' as const),
        at: entry.at || null,
        detail: null,
        scope: null,
      })),
    suppress: (address, reason) => client.suppress(address, reason === 'complaint' ? 'COMPLAINT' : 'BOUNCE'),
    unsuppress: (entry) => client.unsuppress(entry.address),
    ...(config.events === 'queue' && config.queueUrl
      ? {
          pull: async (cursor: unknown, signal: AbortSignal) => {
            const events: ServiceEvent[] = []
            const done: string[] = []
            for (let round = 0; round < 20; round++) {
              const messages = await client.receive(signal, round === 0 ? 20 : 0)
              if (messages.length === 0) break
              for (const message of messages) {
                const event = eventFromQueue(message.body)
                if (event) events.push(...eventsOf(event))
                done.push(message.done)
              }
            }
            const acknowledge = async () => {
              for (let start = 0; start < done.length; start += 10) await client.acknowledge(done.slice(start, start + 10))
            }
            return { events, cursor, done: acknowledge }
          },
        }
      : {}),
    ...(config.events === 'webhook'
      ? {
          receive: async (request) => {
            const envelope = await readEnvelope(request.body)
            if (envelope.Type === 'SubscriptionConfirmation') {
              await confirmSubscription(envelope)
              return topics.includes(envelope.TopicArn)
                ? { events: [] }
                : { events: [], config: { topics: [...topics, envelope.TopicArn].join(' ') } }
            }
            if (envelope.Type !== 'Notification') return { events: [] }
            if (!topics.includes(envelope.TopicArn)) throw new HookRefused(m`Dieses Thema ist nicht freigegeben`)
            const event = eventFromMessage(envelope.Message)
            return answerTo(event ? eventsOf(event) : [])
          },
        }
      : {}),
    close: () => client.close(),
  }
}
