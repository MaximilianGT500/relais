import type { FailureCategory } from '../../shared/failures.ts'
import type { ServiceDomain, ServiceRecord } from '../../shared/types.ts'
import {
  basic,
  DAY,
  EMPTY_ACCOUNT,
  moment,
  refOf,
  seconds,
  ServiceApi,
  trimId,
  type ServiceConfig,
  type ServiceDriver,
  type ServiceEvent,
} from './driver.ts'
import { answerTo, parseEvents } from './hook.ts'

interface HookEvent {
  event: string
  time: number
  MessageID?: number | string
  Message_GUID?: string
  email: string
  smtp_reply?: string
  hard_bounce?: boolean
  blocked?: boolean
  error_related_to?: string
  error?: string
  comment?: string
  source?: string
  url?: string
  agent?: string
  ip?: string
}

interface Dns {
  ID: number
  Domain: string
  DKIMRecordName?: string
  DKIMRecordValue?: string
  DKIMStatus?: string
  SPFRecordValue?: string
  SPFStatus?: string
  OwnerShipToken?: string
  OwnerShipTokenRecordName?: string
  LastCheckAt?: string
}

interface Message {
  ArrivedAt?: string
  Subject?: string
  SenderID?: number
  UUID?: string
}

const TYPES = ['sent', 'open', 'click', 'bounce', 'blocked', 'spam', 'unsub']
const KINDS: Record<string, ServiceEvent['kind']> = {
  sent: 'delivered',
  open: 'opened',
  click: 'clicked',
  bounce: 'bounced',
  blocked: 'bounced',
  spam: 'complaint',
  unsub: 'unsubscribed',
}
const ERRORS: Record<string, FailureCategory> = {
  'user unknown': 'mailbox_unknown',
  'mailbox inactive': 'mailbox_disabled',
  'quota exceeded': 'mailbox_full',
  'invalid domain': 'domain_unknown',
  'no mail host': 'domain_no_mail',
  'relay/access denied': 'relay_denied',
  'sender blocked': 'reputation',
  'content blocked': 'spam_content',
  'policy issue': 'policy',
  preblocked: 'suppressed',
  'duplicate in campaign': 'policy',
  'connection issue': 'connection',
  'protocol error': 'protocol',
  greylisted: 'greylisted',
}

const checked = (status: string | undefined) => (status === 'OK' ? true : status === 'Error' || status === 'Not found' ? false : null)
const known = new Map<string, Pick<ServiceEvent, 'sender' | 'subject' | 'sentAt'>>()

export function mailjet(config: ServiceConfig, base = 'https://api.mailjet.com/v3/REST'): ServiceDriver {
  const api = new ServiceApi(base, { authorization: basic(config.apiKey ?? '', config.secretKey ?? '') })
  const rows = async <T>(path: string, query: Record<string, string | number> = {}) =>
    (await api.ask<{ Data?: T[] }>(path, { query })).Data ?? []

  const describe = async (id: string) => {
    const cached = known.get(id)
    if (cached) return cached
    const [message] = await rows<Message>(`/message/${encodeURIComponent(id)}`, { ShowSubject: 'true' }).catch(() => [])
    const [sender] = message?.SenderID ? await rows<{ Email: string }>(`/sender/${message.SenderID}`).catch(() => []) : []
    const found = { sender: sender?.Email ?? null, subject: message?.Subject || null, sentAt: moment(message?.ArrivedAt) }
    if (known.size > 2000) known.clear()
    known.set(id, found)
    return found
  }

  const toEvent = async (entry: HookEvent): Promise<ServiceEvent | null> => {
    const kind = KINDS[entry.event]
    const at = seconds(entry.time)
    if (!kind || at === null || !entry.email) return null
    const id = entry.MessageID === undefined ? null : String(entry.MessageID)
    const about = id ? await describe(id) : {}
    const reply = /\((.+)\)\s*$/s.exec(entry.smtp_reply ?? '')?.[1] ?? entry.smtp_reply ?? null
    return {
      ...about,
      from: about.sender ?? null,
      kind,
      at,
      ref: refOf(id, kind, entry.email, at),
      remoteId: entry.Message_GUID?.toLowerCase() ?? trimId(id),
      rcpt: entry.email,
      reply: kind === 'delivered' ? reply : kind === 'bounced' ? entry.comment || entry.error || null : null,
      category: kind === 'bounced' ? (ERRORS[entry.error?.toLowerCase() ?? ''] ?? null) : null,
      failure: kind === 'bounced' ? (entry.event === 'blocked' ? 'block' : entry.hard_bounce ? 'hard' : 'soft') : null,
      note: kind === 'clicked' ? (entry.url ?? null) : kind === 'complaint' ? (entry.source ?? null) : null,
    }
  }

  return {
    smtpLogin: () => ({ user: config.apiKey ?? '', password: config.secretKey ?? '' }),
    account: async () => {
      const [[profile], [counters]] = await Promise.all([
        rows<{ CompanyName?: string; Email?: string }>('/myprofile'),
        rows<{ Total?: number; MessageSentCount?: number; MessageHardBouncedCount?: number; MessageSpamCount?: number }>('/statcounters', {
          CounterSource: 'APIKey',
          CounterTiming: 'Message',
          CounterResolution: 'Lifetime',
        }).catch(() => []),
      ])
      const total = counters?.Total ?? 0
      return {
        ...EMPTY_ACCOUNT,
        name: profile?.CompanyName || profile?.Email || null,
        bounceRate: total > 100 ? (counters?.MessageHardBouncedCount ?? 0) / total : null,
        complaintRate: total > 100 ? (counters?.MessageSpamCount ?? 0) / total : null,
        measuredAt: total > 100 ? Date.now() : null,
      }
    },
    domains: async () =>
      (await rows<Dns>('/dns', { Limit: 500 })).map((entry): ServiceDomain => {
        const name = (value: string | undefined, fallback: string) => value?.replace(/\.$/, '').toLowerCase() || fallback
        const dkim = checked(entry.DKIMStatus)
        const spf = checked(entry.SPFStatus)
        const records: ServiceRecord[] = [
          ...(entry.DKIMRecordValue
            ? [
                {
                  role: 'dkim' as const,
                  type: 'TXT',
                  name: name(entry.DKIMRecordName, `mailjet._domainkey.${entry.Domain}`),
                  value: entry.DKIMRecordValue,
                  ok: dkim,
                },
              ]
            : []),
          ...(entry.SPFRecordValue
            ? [{ role: 'spf' as const, type: 'TXT', name: entry.Domain, value: entry.SPFRecordValue, ok: spf }]
            : []),
        ]
        return {
          id: String(entry.ID),
          name: entry.Domain,
          state: dkim && spf ? 'verified' : dkim === false || spf === false ? 'failed' : 'pending',
          records,
          returnPath: null,
          score: null,
          detail: null,
        }
      }),
    statistics: async () => {
      const from = Math.floor((Date.now() - 30 * DAY) / 1000)
      const points = await rows<{
        Timeslice: string
        MessageSentCount: number
        MessageHardBouncedCount: number
        MessageSoftBouncedCount: number
        MessageSpamCount: number
        MessageBlockedCount: number
      }>('/statcounters', { CounterSource: 'APIKey', CounterTiming: 'Message', CounterResolution: 'Day', FromTS: from, Limit: 1000 })
      return points
        .map((point) => ({
          ts: moment(point.Timeslice) ?? 0,
          sent: point.MessageSentCount,
          bounced: point.MessageHardBouncedCount + point.MessageSoftBouncedCount,
          complaints: point.MessageSpamCount,
          rejected: point.MessageBlockedCount,
        }))
        .filter((point) => point.ts > 0)
        .sort((a, b) => a.ts - b.ts)
    },
    receive: async (request) => {
      const events: (ServiceEvent | null)[] = []
      for (const entry of parseEvents<HookEvent>(request.body)) events.push(await toEvent(entry))
      return answerTo(events)
    },
    connect: async (url) => {
      const present = await rows<{ ID: number; EventType: string; Url: string }>('/eventcallbackurl', { Limit: 100 })
      for (const type of TYPES) {
        const same = present.find((entry) => entry.EventType === type)
        const json = { EventType: type, Url: url, Version: 2, Status: 'alive' }
        if (same) await api.ask(`/eventcallbackurl/${same.ID}`, { method: 'PUT', json })
        else await api.ask('/eventcallbackurl', { json })
      }
      return {}
    },
  }
}
