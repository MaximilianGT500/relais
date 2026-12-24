import { m } from '../../shared/speech.ts'
import type { ServiceDomain, ServiceRecord, ServiceSuppressed } from '../../shared/types.ts'
import {
  DAY,
  dayOf,
  EMPTY_ACCOUNT,
  HOUR,
  moment,
  refOf,
  ServiceApi,
  trimId,
  type ServiceConfig,
  type ServiceDriver,
  type ServiceEvent,
} from './driver.ts'
import { answerTo, parseEvents } from './hook.ts'

interface Account {
  email: string
  companyName: string
  plan: { type: string; credits: number; creditsType: string }[]
  relay?: { enabled: boolean }
}

interface Event {
  date: string
  email: string
  event: string
  from?: string
  messageId: string
  reason?: string
  subject?: string
  link?: string
  ip?: string
  tag?: string
}

interface HookEvent {
  event: string
  email: string
  'message-id'?: string
  ts_event?: number
  ts_epoch?: number
  ts?: number
  date?: string
  reason?: string
  subject?: string
  sender_email?: string
  link?: string
  id?: number
}

interface DnsRecord {
  type: string
  host_name: string
  value: string
  status: boolean
}

const PAGE = 2500
const PLANS: Record<string, string> = { free: m`Kostenlos`, subscription: m`Abo`, payAsYouGo: m`Guthaben` }
const LIMIT = 50_000
const KINDS: Record<string, Partial<ServiceEvent> & Pick<ServiceEvent, 'kind'>> = {
  requests: { kind: 'sent' },
  delivered: { kind: 'delivered' },
  deferred: { kind: 'deferred' },
  hardbounces: { kind: 'bounced', failure: 'hard' },
  softbounces: { kind: 'bounced', failure: 'soft' },
  bounces: { kind: 'bounced' },
  blocked: { kind: 'bounced', category: 'suppressed', failure: 'block' },
  invalid: { kind: 'bounced', category: 'mailbox_unknown', failure: 'hard' },
  error: { kind: 'bounced', category: 'protocol' },
  spam: { kind: 'complaint' },
  opened: { kind: 'opened' },
  clicks: { kind: 'clicked' },
  unsubscribed: { kind: 'unsubscribed' },
}
const HOOK_NAMES: Record<string, string> = {
  request: 'requests',
  hard_bounce: 'hardbounces',
  soft_bounce: 'softbounces',
  invalid_email: 'invalid',
  click: 'clicks',
  complaint: 'spam',
  unique_opened: 'opened',
  proxy_open: 'loadedbyproxy',
}
const HOOK_EVENTS = [
  'request',
  'delivered',
  'hardBounce',
  'softBounce',
  'blocked',
  'spam',
  'invalid',
  'deferred',
  'click',
  'opened',
  'unsubscribed',
]

const REASONS: Record<string, ServiceSuppressed['reason']> = {
  hardBounce: 'bounce',
  contactFlaggedAsSpam: 'complaint',
  adminBlocked: 'manual',
  unsubscribedViaMA: 'unsubscribe',
  unsubscribedViaEmail: 'unsubscribe',
  unsubscribedViaApi: 'unsubscribe',
}

function toEvent(name: string, at: number | null, entry: Omit<Event, 'date' | 'event'>): ServiceEvent | null {
  const kind = KINDS[name.toLowerCase()]
  if (!kind || at === null) return null
  const id = trimId(entry.messageId)
  return {
    ...kind,
    at,
    ref: refOf(id, kind.kind, entry.email, at),
    remoteId: id,
    messageId: id,
    rcpt: entry.email,
    sender: entry.from ?? null,
    from: entry.from ?? null,
    subject: entry.subject ?? null,
    reply: ['deferred', 'bounced'].includes(kind.kind) ? (entry.reason ?? null) : null,
    note: kind.kind === 'clicked' ? (entry.link ?? null) : null,
  }
}

const roleOf = (name: string): ServiceRecord['role'] => (name.startsWith('dkim') ? 'dkim' : name === 'dmarc_record' ? 'dmarc' : 'verify')

export function brevo(config: ServiceConfig, base = 'https://api.brevo.com/v3'): ServiceDriver {
  const api = new ServiceApi(base, { 'api-key': config.apiKey ?? '' })

  const records = (domain: string, found: Record<string, DnsRecord> | undefined): ServiceRecord[] =>
    Object.entries(found ?? {})
      .filter(([, record]) => record?.value)
      .map(([name, record]) => ({
        role: roleOf(name),
        type: record.type.toUpperCase(),
        name: fullName(record.host_name, domain),
        value: record.value,
        ok: record.status,
      }))

  return {
    account: async () => {
      const account = await api.ask<Account>('/account')
      const plan = account.plan.find((entry) => entry.creditsType === 'sendLimit') ?? account.plan[0]
      const since = Math.floor(Date.now() / DAY) * DAY
      const today = await api
        .ask<{ requests?: number }>('/smtp/statistics/aggregatedReport', { query: { startDate: dayOf(since), endDate: dayOf(since) } })
        .catch(() => null)
      const used = today?.requests ?? 0
      return {
        ...EMPTY_ACCOUNT,
        name: account.companyName || account.email,
        plan: plan ? (PLANS[plan.type] ?? plan.type) : null,
        state: account.relay?.enabled === false ? 'paused' : 'active',
        quota: plan
          ? {
              used,
              limit: used + plan.credits,
              period: plan.type === 'free' ? 'day' : 'month',
              resetAt: plan.type === 'free' ? since + DAY : null,
            }
          : null,
      }
    },
    domains: async () => {
      const list = await api.ask<{ domains?: { id: string; domain_name: string; authenticated: boolean; verified: boolean }[] }>(
        '/senders/domains',
      )
      return Promise.all(
        (list.domains ?? []).slice(0, 200).map(async (entry): Promise<ServiceDomain> => {
          const detail = await api
            .ask<{ dns_records?: Record<string, DnsRecord> }>(`/senders/domains/${encodeURIComponent(entry.domain_name)}`)
            .catch(() => null)
          return {
            id: String(entry.id),
            name: entry.domain_name,
            state: entry.authenticated ? 'verified' : 'pending',
            records: records(entry.domain_name, detail?.dns_records),
            returnPath: null,
            score: null,
            detail: null,
          }
        }),
      )
    },
    addDomain: async (name) => void (await api.ask('/senders/domains', { json: { name } })),
    suppressed: async () => {
      const found: ServiceSuppressed[] = []
      for (let offset = 0; offset < 10_000; offset += 100) {
        const page = await api.ask<{
          contacts?: { email: string; blockedAt: string; senderEmail: string | null; reason?: { code?: string; message?: string } }[]
        }>('/smtp/blockedContacts', { query: { limit: 100, offset } })
        for (const entry of page.contacts ?? []) {
          found.push({
            id: `${entry.email} ${entry.senderEmail ?? ''}`.trim(),
            address: entry.email,
            reason: REASONS[entry.reason?.code ?? ''] ?? 'block',
            at: moment(entry.blockedAt),
            detail: entry.reason?.message || null,
            scope: entry.senderEmail,
          })
        }
        if ((page.contacts?.length ?? 0) < 100) break
      }
      return found
    },
    unsuppress: async (entry) => void (await api.ask(`/smtp/blockedContacts/${encodeURIComponent(entry.address)}`, { method: 'DELETE' })),
    pull: async (cursor) => {
      const since = typeof cursor === 'number' ? cursor : Date.now() - 7 * DAY
      const events: ServiceEvent[] = []
      let latest = since
      for (let offset = 0; offset < LIMIT; offset += PAGE) {
        const page = await api.ask<{ events?: Event[] }>('/smtp/statistics/events', {
          query: { startDate: dayOf(since - 2 * HOUR), endDate: dayOf(Date.now() + 14 * HOUR), limit: PAGE, offset, sort: 'desc' },
        })
        const items = page.events ?? []
        let oldest = Infinity
        for (const item of items) {
          const at = moment(item.date)
          if (at === null) continue
          oldest = Math.min(oldest, at)
          latest = Math.max(latest, at)
          if (at < since - 2 * HOUR) continue
          const event = toEvent(item.event, at, item)
          if (event) events.push(event)
        }
        if (items.length < PAGE || oldest < since - 2 * HOUR) break
      }
      return { events, cursor: Math.min(latest, Date.now()) }
    },
    receive: async (request) =>
      answerTo(
        parseEvents<HookEvent>(request.body).map((entry) =>
          toEvent(
            HOOK_NAMES[entry.event] ?? entry.event,
            entry.ts_epoch ?? ((entry.ts_event ?? entry.ts) ? (entry.ts_event ?? entry.ts)! * 1000 : moment(entry.date)),
            {
              email: entry.email,
              messageId: entry['message-id'] ?? '',
              ...(entry.reason ? { reason: entry.reason } : {}),
              ...(entry.subject ? { subject: entry.subject } : {}),
              ...(entry.sender_email ? { from: entry.sender_email } : {}),
              ...(entry.link ? { link: entry.link } : {}),
            },
          ),
        ),
      ),
    connect: async (url) => {
      const known = await api
        .ask<{ webhooks?: { id: number; url: string }[] }>('/webhooks', { query: { type: 'transactional' } })
        .catch(() => null)
      const same = known?.webhooks?.find((hook) => hook.url === url)
      if (same) await api.ask(`/webhooks/${same.id}`, { method: 'PUT', json: { url, events: HOOK_EVENTS } })
      else await api.ask('/webhooks', { json: { url, events: HOOK_EVENTS, type: 'transactional', description: 'Relais' } })
      return {}
    },
  }
}

export function fullName(host: string, domain: string): string {
  const name = host.trim().toLowerCase().replace(/\.$/, '')
  if (name === '' || name === '@') return domain
  return name === domain || name.endsWith(`.${domain}`) ? name : `${name}.${domain}`
}
