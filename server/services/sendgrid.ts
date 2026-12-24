import type { FailureCategory } from '../../shared/failures.ts'
import { m } from '../../shared/speech.ts'
import type { ServiceDomain, ServiceRecord, ServiceSuppressed } from '../../shared/types.ts'
import {
  DAY,
  dayOf,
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
import { answerTo, checkAge, checkEcdsa, parseEvents } from './hook.ts'

interface HookEvent {
  email: string
  timestamp: number
  event: string
  sg_event_id?: string
  sg_message_id?: string
  'smtp-id'?: string
  type?: string
  reason?: string
  status?: string
  response?: string
  attempt?: string
  bounce_classification?: string
  url?: string
  ip?: string
}

interface Entry {
  email: string
  created: number
  reason?: string
  status?: string
}

interface DnsRecord {
  valid: boolean
  type: string
  host: string
  data: string
}

const KINDS: Record<string, ServiceEvent['kind']> = {
  processed: 'sent',
  delivered: 'delivered',
  deferred: 'deferred',
  bounce: 'bounced',
  dropped: 'bounced',
  spamreport: 'complaint',
  open: 'opened',
  click: 'clicked',
  unsubscribe: 'unsubscribed',
  group_unsubscribe: 'unsubscribed',
}
const CLASSES: Record<string, FailureCategory> = {
  'Invalid Address': 'mailbox_unknown',
  'Mailbox Unavailable': 'mailbox_full',
  Content: 'spam_content',
  Reputation: 'reputation',
  'Frequency or Volume Too High': 'rate_limited',
}
const PLANS: Record<string, string> = { free: m`Kostenlos`, paid: m`Bezahlt` }
const LISTS: [string, ServiceSuppressed['reason']][] = [
  ['bounces', 'bounce'],
  ['blocks', 'block'],
  ['invalid_emails', 'invalid'],
  ['spam_reports', 'complaint'],
]

function toEvent(entry: HookEvent): ServiceEvent | null {
  const kind = KINDS[entry.event]
  const at = seconds(entry.timestamp)
  if (!kind || at === null || !entry.email) return null
  const id = entry.sg_message_id?.split('.')[0] ?? null
  const dropped = entry.event === 'dropped'
  return {
    kind,
    at,
    ref: entry.sg_event_id ?? refOf(id, kind, entry.email, at),
    remoteId: id,
    messageId: trimId(entry['smtp-id']),
    rcpt: entry.email,
    reply: entry.response || entry.reason || null,
    dsn: entry.status || null,
    category: dropped ? 'suppressed' : (CLASSES[entry.bounce_classification ?? ''] ?? null),
    failure: dropped ? 'block' : entry.event === 'bounce' ? (entry.type === 'blocked' ? 'block' : 'hard') : null,
    ip: kind === 'delivered' ? (entry.ip ?? null) : null,
    note: kind === 'clicked' ? (entry.url ?? null) : null,
    ...(entry.bounce_classification ? { data: { class: entry.bounce_classification } } : {}),
  }
}

export function sendgrid(config: ServiceConfig, base = `https://api${config.region === 'eu' ? '.eu' : ''}.sendgrid.com/v3`): ServiceDriver {
  const api = new ServiceApi(base, { authorization: `Bearer ${config.apiKey ?? ''}` })
  return {
    smtpLogin: () => ({ user: 'apikey', password: config.apiKey ?? '' }),
    account: async () => {
      const [account, credits, stats] = await Promise.all([
        api.ask<{ type?: string; reputation?: number }>('/user/account'),
        api.ask<{ used?: number; total?: number; next_reset?: string; reset_frequency?: string }>('/user/credits').catch(() => null),
        api
          .ask<{ stats: { metrics: { requests: number; bounces: number; spam_reports: number } }[] }[]>('/stats', {
            query: { start_date: dayOf(Date.now() - 30 * DAY), aggregated_by: 'month' },
          })
          .catch(() => []),
      ])
      const sum = (key: 'requests' | 'bounces' | 'spam_reports') =>
        (Array.isArray(stats) ? stats : []).reduce((total, month) => total + (month.stats[0]?.metrics[key] ?? 0), 0)
      const requests = sum('requests')
      return {
        ...EMPTY_ACCOUNT,
        name: config.region === 'eu' ? m`Europa` : 'USA',
        plan: account.type ? (PLANS[account.type] ?? account.type) : null,
        score: account.reputation ?? null,
        quota: credits?.total
          ? {
              used: credits.used ?? 0,
              limit: credits.total,
              period: credits.reset_frequency === 'daily' ? 'day' : 'month',
              resetAt: moment(credits.next_reset),
            }
          : null,
        bounceRate: requests > 0 ? sum('bounces') / requests : null,
        complaintRate: requests > 0 ? sum('spam_reports') / requests : null,
        measuredAt: requests > 0 ? Date.now() : null,
      }
    },
    domains: async () => {
      const list = await api.ask<{ id: number; domain: string; subdomain?: string; valid: boolean; dns?: Record<string, DnsRecord> }[]>(
        '/whitelabel/domains',
        {
          query: { limit: 100 },
        },
      )
      return (Array.isArray(list) ? list : []).map((entry): ServiceDomain => ({
        id: String(entry.id),
        name: entry.domain,
        state: entry.valid ? 'verified' : 'pending',
        records: Object.entries(entry.dns ?? {}).map(([key, record]): ServiceRecord => ({
          role: key.startsWith('dkim') ? 'dkim' : key.includes('spf') ? 'spf' : key === 'mail_server' ? 'mx' : 'return_path',
          type: record.type.toUpperCase(),
          name: record.host.toLowerCase(),
          value: record.data,
          ok: record.valid,
        })),
        returnPath: entry.subdomain ? `${entry.subdomain}.${entry.domain}` : null,
        score: null,
        detail: null,
      }))
    },
    statistics: async () => {
      const days = await api.ask<
        {
          date: string
          stats: { metrics: { requests: number; bounces: number; spam_reports: number; blocks: number; invalid_emails: number } }[]
        }[]
      >('/stats', { query: { start_date: dayOf(Date.now() - 30 * DAY), aggregated_by: 'day' } })
      return (Array.isArray(days) ? days : []).map((day) => {
        const metrics = day.stats[0]?.metrics
        return {
          ts: moment(day.date) ?? 0,
          sent: metrics?.requests ?? 0,
          bounced: metrics?.bounces ?? 0,
          complaints: metrics?.spam_reports ?? 0,
          rejected: (metrics?.blocks ?? 0) + (metrics?.invalid_emails ?? 0),
        }
      })
    },
    suppressed: async () => {
      const found: ServiceSuppressed[] = []
      for (const [list, reason] of LISTS) {
        for (let offset = 0; offset < 10_000; offset += 500) {
          const page = await api.ask<Entry[]>(`/suppression/${list}`, { query: { limit: 500, offset } })
          const entries = Array.isArray(page) ? page : []
          for (const entry of entries)
            found.push({
              id: `${list}/${entry.email}`,
              address: entry.email,
              reason,
              at: seconds(entry.created),
              detail: entry.reason || null,
              scope: null,
            })
          if (entries.length < 500) break
        }
      }
      return found
    },
    unsuppress: async (entry) => {
      const list = entry.id.split('/')[0]!
      await api.ask(`/suppression/${list}/${encodeURIComponent(entry.address)}`, { method: 'DELETE' })
    },
    receive: async (request) => {
      if (config.publicKey) {
        const stamp = request.headers['x-twilio-email-event-webhook-timestamp']
        checkEcdsa(config.publicKey, `${stamp ?? ''}${request.body}`, request.headers['x-twilio-email-event-webhook-signature'])
        checkAge(seconds(stamp), request.now)
      }
      return answerTo(parseEvents<HookEvent>(request.body).map(toEvent))
    },
    connect: async (url): Promise<ServiceConfig> => {
      const flags = {
        enabled: true,
        url,
        friendly_name: 'Relais',
        processed: true,
        delivered: true,
        deferred: true,
        bounce: true,
        dropped: true,
        spam_report: true,
        open: true,
        click: true,
        unsubscribe: true,
        group_unsubscribe: true,
        group_resubscribe: false,
      }
      const all = await api.ask<{ webhooks?: { id: string; url: string }[] }>('/user/webhooks/event/settings/all').catch(() => null)
      const same = all?.webhooks?.find((hook) => hook.url === url)
      const { id } = same
        ? await api.ask<{ id: string }>(`/user/webhooks/event/settings/${same.id}`, { method: 'PATCH', json: flags })
        : await api.ask<{ id: string }>('/user/webhooks/event/settings', { json: flags })
      const signed = await api.ask<{ public_key?: string }>(`/user/webhooks/event/settings/signed/${id ?? same?.id}`, {
        method: 'PATCH',
        json: { enabled: true },
      })
      return signed.public_key ? { publicKey: signed.public_key } : {}
    },
  }
}
