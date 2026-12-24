import type { FailureCategory } from '../../shared/failures.ts'
import type { ServiceDomain, ServiceRecord, ServiceSuppressed } from '../../shared/types.ts'
import {
  DAY,
  dayOf,
  EMPTY_ACCOUNT,
  moment,
  refOf,
  ServiceApi,
  trimId,
  type ServiceConfig,
  type ServiceDriver,
  type ServiceEvent,
} from './driver.ts'
import { answerTo, parseEvents } from './hook.ts'

interface Bounce {
  ID: number
  Type: string
  MessageID: string
  Description?: string
  Details?: string
  Email: string
  From?: string
  BouncedAt: string
  Subject?: string
  MessageStream?: string
}

interface HookPayload extends Partial<Bounce> {
  RecordType: string
  Recipient?: string
  DeliveredAt?: string
  ReceivedAt?: string
  ChangedAt?: string
  Details?: string
  OriginalLink?: string
  UserAgent?: string
  SuppressSending?: boolean
}

interface Outbound {
  MessageID: string
  From: string
  Subject: string
  ReceivedAt: string
  Recipients: string[]
  MessageStream?: string
}

interface Detail extends Outbound {
  MessageEvents?: { Recipient: string; Type: string; ReceivedAt: string; Details?: Record<string, string | number | null> }[]
}

interface Cursor {
  messages: number
  bounces: number
  open: [id: string, at: number][]
}

const CATEGORIES: Record<string, FailureCategory> = {
  BadEmailAddress: 'mailbox_unknown',
  DnsError: 'dns',
  SpamNotification: 'spam_content',
  Blocked: 'policy',
  VirusNotification: 'spam_content',
  DMARCPolicy: 'authentication',
  ManuallyDeactivated: 'suppressed',
}
const SOFT = new Set(['Transient', 'SoftBounce', 'DnsError', 'Unknown', 'Undeliverable', 'AutoResponder'])
const NOT_FAILED = new Set(['AutoResponder', 'Subscribe', 'Unsubscribe', 'ChallengeVerification', 'AddressChange'])
const TRACKED = 400
const FOLLOWED = 3 * DAY

export function bounceEvent(entry: Bounce): ServiceEvent | null {
  const at = moment(entry.BouncedAt)
  if (at === null || NOT_FAILED.has(entry.Type)) return null
  const complaint = entry.Type === 'SpamComplaint'
  const id = trimId(entry.MessageID)?.toLowerCase() ?? null
  return {
    kind: complaint ? 'complaint' : 'bounced',
    at,
    ref: refOf(id, complaint ? 'complaint' : 'bounced', entry.Email, at),
    remoteId: id,
    rcpt: entry.Email,
    sender: entry.From ?? null,
    from: entry.From ?? null,
    subject: entry.Subject ?? null,
    stream: entry.MessageStream ?? null,
    reply: complaint ? null : entry.Details || entry.Description || null,
    category: CATEGORIES[entry.Type] ?? null,
    failure: entry.Type === 'HardBounce' || entry.Type === 'BadEmailAddress' ? 'hard' : SOFT.has(entry.Type) ? 'soft' : null,
    data: { type: entry.Type },
  }
}

export function postmark(config: ServiceConfig, base = 'https://api.postmarkapp.com'): ServiceDriver {
  const server = new ServiceApi(base, { accept: 'application/json', 'x-postmark-server-token': config.serverToken ?? '' })
  const account = config.accountToken
    ? new ServiceApi(base, { accept: 'application/json', 'x-postmark-account-token': config.accountToken })
    : null

  const streams = async () => {
    const list = await server.ask<{ MessageStreams?: { ID: string; MessageStreamType: string }[] }>('/message-streams', {
      query: { MessageStreamType: 'All' },
    })
    return (list.MessageStreams ?? []).filter((stream) => stream.MessageStreamType !== 'Inbound').map((stream) => stream.ID)
  }

  const common = (entry: Outbound) => ({
    remoteId: entry.MessageID.toLowerCase(),
    sentAt: moment(entry.ReceivedAt),
    sender: entry.From,
    from: entry.From,
    subject: entry.Subject,
    stream: entry.MessageStream ?? null,
    recipients: entry.Recipients.length,
  })

  const details = async (id: string): Promise<{ events: ServiceEvent[]; done: boolean }> => {
    const entry = await server.ask<Detail>(`/messages/outbound/${encodeURIComponent(id)}/details`)
    const events: ServiceEvent[] = []
    const settled = new Set<string>()
    for (const event of entry.MessageEvents ?? []) {
      const at = moment(event.ReceivedAt)
      const rcpt = event.Recipient.toLowerCase()
      if (at === null) continue
      const reply = String(event.Details?.DeliveryMessage ?? '') || null
      if (event.Type === 'Delivered' || event.Type === 'Bounced') settled.add(rcpt)
      const kind = event.Type === 'Delivered' ? 'delivered' : event.Type === 'Transient' ? 'deferred' : null
      if (!kind) continue
      events.push({
        ...common(entry),
        kind,
        at,
        ref: refOf(entry.MessageID.toLowerCase(), kind, rcpt, at),
        rcpt,
        reply,
        relay: String(event.Details?.DestinationServer ?? '') || null,
        ip: String(event.Details?.DestinationIP ?? '') || null,
      })
    }
    return { events, done: entry.Recipients.every((address) => settled.has(address.toLowerCase())) }
  }

  const receive = async (entry: HookPayload): Promise<ServiceEvent | null> => {
    const id = entry.MessageID?.toLowerCase() ?? null
    const rcpt = entry.Recipient ?? entry.Email ?? null
    const simple = (kind: ServiceEvent['kind'], value: string | undefined, extra: Partial<ServiceEvent> = {}): ServiceEvent | null => {
      const at = moment(value)
      return at === null
        ? null
        : { kind, at, ref: refOf(id, kind, rcpt, at), remoteId: id, rcpt, stream: entry.MessageStream ?? null, ...extra }
    }
    switch (entry.RecordType) {
      case 'Delivery': {
        const message = id ? await server.ask<Outbound>(`/messages/outbound/${id}/details`).catch(() => null) : null
        return simple('delivered', entry.DeliveredAt, { ...(message ? common(message) : {}), reply: entry.Details ?? null })
      }
      case 'Bounce':
      case 'SpamComplaint':
        return bounceEvent({
          ...(entry as Bounce),
          Type: entry.RecordType === 'SpamComplaint' ? 'SpamComplaint' : (entry.Type ?? 'Unknown'),
        })
      case 'Open':
        return simple('opened', entry.ReceivedAt)
      case 'Click':
        return simple('clicked', entry.ReceivedAt, { note: entry.OriginalLink ?? null })
      case 'SubscriptionChange':
        return entry.SuppressSending ? simple('unsubscribed', entry.ChangedAt) : null
      default:
        return null
    }
  }

  return {
    smtpLogin: () => ({ user: config.serverToken ?? '', password: config.serverToken ?? '' }),
    account: async () => {
      const info = await server.ask<{ Name: string; DeliveryType?: string }>('/server')
      const since = dayOf(Date.now() - 30 * DAY)
      const stats = await server
        .ask<{ Sent?: number; BounceRate?: number; SpamComplaintsRate?: number }>('/stats/outbound', { query: { fromdate: since } })
        .catch(() => null)
      const measured = (stats?.Sent ?? 0) > 0
      return {
        ...EMPTY_ACCOUNT,
        name: info.Name,
        state: info.DeliveryType === 'Sandbox' ? 'sandbox' : 'active',
        bounceRate: measured ? (stats!.BounceRate ?? 0) / 100 : null,
        complaintRate: measured ? (stats!.SpamComplaintsRate ?? 0) / 100 : null,
        measuredAt: measured ? Date.now() : null,
      }
    },
    ...(account
      ? {
          domains: async () => {
            const list = await account.ask<{ Domains?: { ID: number; Name: string }[] }>('/domains', { query: { count: 500, offset: 0 } })
            return Promise.all(
              (list.Domains ?? []).map(async ({ ID, Name }): Promise<ServiceDomain> => {
                const entry = await account.ask<Record<string, string | boolean>>(`/domains/${ID}`)
                const text = (key: string) => String(entry[key] ?? '').toLowerCase()
                const pending = text('DKIMPendingHost') !== ''
                const records: ServiceRecord[] = [
                  {
                    role: 'dkim',
                    type: 'TXT',
                    name: pending ? text('DKIMPendingHost') : text('DKIMHost'),
                    value: String(entry[pending ? 'DKIMPendingTextValue' : 'DKIMTextValue'] ?? ''),
                    ok: pending ? false : entry.DKIMVerified === true,
                  },
                  {
                    role: 'return_path',
                    type: 'CNAME',
                    name: text('ReturnPathDomain') || `pm-bounces.${Name}`,
                    value: text('ReturnPathDomainCNAMEValue') || 'pm.mtasv.net',
                    ok: entry.ReturnPathDomainVerified === true,
                  },
                ]
                return {
                  id: String(ID),
                  name: Name,
                  state: entry.DKIMVerified ? 'verified' : 'pending',
                  records: records.filter((record) => record.name && record.value),
                  returnPath: text('ReturnPathDomain') || null,
                  score: null,
                  detail: null,
                }
              }),
            )
          },
        }
      : {}),
    suppressed: async () => {
      const found: ServiceSuppressed[] = []
      for (const stream of await streams()) {
        const page = await server.ask<{
          Suppressions?: { EmailAddress: string; SuppressionReason: string; Origin: string; CreatedAt: string }[]
        }>(`/message-streams/${encodeURIComponent(stream)}/suppressions/dump`)
        for (const entry of page.Suppressions ?? []) {
          found.push({
            id: `${stream}/${entry.EmailAddress}`,
            address: entry.EmailAddress,
            reason:
              entry.SuppressionReason === 'SpamComplaint'
                ? 'complaint'
                : entry.SuppressionReason === 'HardBounce'
                  ? 'bounce'
                  : entry.Origin === 'Recipient'
                    ? 'unsubscribe'
                    : 'manual',
            at: moment(entry.CreatedAt),
            detail: null,
            scope: stream,
          })
        }
      }
      return found
    },
    suppress: async (address) => {
      for (const stream of await streams())
        await server.ask(`/message-streams/${encodeURIComponent(stream)}/suppressions`, {
          json: { Suppressions: [{ EmailAddress: address }] },
        })
    },
    unsuppress: async (entry) => {
      await server.ask(`/message-streams/${encodeURIComponent(entry.scope!)}/suppressions/delete`, {
        json: { Suppressions: [{ EmailAddress: entry.address }] },
      })
    },
    pull: async (cursor) => {
      const state = (cursor ?? { messages: Date.now() - 3 * DAY, bounces: Date.now() - 7 * DAY, open: [] }) as Cursor
      const events: ServiceEvent[] = []
      const open = new Map(state.open)
      const next = { messages: state.messages, bounces: state.bounces }
      const names = await streams()
      for (const stream of names) {
        for (let offset = 0; offset < 10_000; offset += 500) {
          const page = await server.ask<{ Messages?: Outbound[] }>('/messages/outbound', {
            query: { count: 500, offset, messagestream: stream, fromdate: dayOf(state.messages - DAY / 2) },
          })
          const messages = page.Messages ?? []
          for (const message of messages) {
            const at = moment(message.ReceivedAt)
            if (at === null || at <= state.messages - 60_000) continue
            next.messages = Math.max(next.messages, at)
            for (const rcpt of message.Recipients)
              events.push({ ...common(message), kind: 'sent', at, ref: refOf(message.MessageID.toLowerCase(), 'sent', rcpt, at), rcpt })
            open.set(message.MessageID, at)
          }
          if (messages.length < 500 || (moment(messages.at(-1)!.ReceivedAt) ?? 0) <= state.messages - 60_000) break
        }
        for (let offset = 0; offset < 10_000; offset += 500) {
          const page = await server.ask<{ Bounces?: Bounce[] }>('/bounces', {
            query: { count: 500, offset, messagestream: stream, fromdate: dayOf(state.bounces - DAY / 2) },
          })
          const bounces = page.Bounces ?? []
          for (const entry of bounces) {
            const at = moment(entry.BouncedAt) ?? 0
            next.bounces = Math.max(next.bounces, at)
            const event = at > state.bounces - 60 * 60_000 ? bounceEvent(entry) : null
            if (event) events.push(event)
          }
          if (bounces.length < 500) break
        }
      }
      const limit = Date.now() - FOLLOWED
      const queue = [...open].sort((a, b) => b[1] - a[1]).slice(0, TRACKED)
      await Promise.all(
        Array.from({ length: 4 }, async () => {
          for (let entry = queue.shift(); entry; entry = queue.shift()) {
            const result = await details(entry[0]).catch(() => null)
            if (!result) continue
            events.push(...result.events)
            if (result.done) open.delete(entry[0])
          }
        }),
      )
      return { events, cursor: { ...next, open: [...open].filter(([, at]) => at > limit).slice(-2000) } satisfies Cursor }
    },
    receive: async (request) => {
      const events: (ServiceEvent | null)[] = []
      for (const entry of parseEvents<HookPayload>(request.body)) events.push(await receive(entry))
      return answerTo(events)
    },
    connect: async (url) => {
      const known = await server.ask<{ Webhooks?: { ID: number; Url: string; MessageStream: string }[] }>('/webhooks')
      const on = { Enabled: true }
      const Triggers = {
        Delivery: on,
        Open: { ...on, PostFirstOpenOnly: true },
        Click: on,
        SubscriptionChange: on,
        Bounce: { ...on, IncludeContent: false },
        SpamComplaint: { ...on, IncludeContent: false },
      }
      for (const stream of await streams()) {
        const same = known.Webhooks?.find((hook) => hook.Url === url && hook.MessageStream === stream)
        if (same) await server.ask(`/webhooks/${same.ID}`, { method: 'PUT', json: { Url: url, Triggers } })
        else await server.ask('/webhooks', { json: { Url: url, MessageStream: stream, Triggers } })
      }
      return {}
    },
  }
}
