import type { ServiceDomain, ServiceRecord, ServiceSuppressed } from '../../shared/types.ts'
import { fullName } from './brevo.ts'
import { DAY, EMPTY_ACCOUNT, moment, refOf, ServiceApi, type ServiceConfig, type ServiceDriver, type ServiceEvent } from './driver.ts'

interface Domain {
  id: string
  name: string
  is_verified: boolean
}

interface Activity {
  id: string
  created_at: string
  type: string
  email: { id: string; from: string; subject: string; created_at?: string; recipient: { email: string } }
  morph?: { reason?: string | null } | null
}

const PAGE = 100
const PAGES = 50
const KINDS: Record<string, ServiceEvent['kind']> = {
  sent: 'sent',
  delivered: 'delivered',
  deferred: 'deferred',
  soft_bounced: 'bounced',
  hard_bounced: 'bounced',
  suppressed: 'bounced',
  opened: 'opened',
  clicked: 'clicked',
  unsubscribed: 'unsubscribed',
  spam_complaints: 'complaint',
}
const ROLES: Record<string, ServiceRecord['role']> = { spf: 'spf', dkim: 'dkim', return_path: 'return_path', custom_tracking: 'tracking' }
const LISTS: [string, ServiceSuppressed['reason']][] = [
  ['hard-bounces', 'bounce'],
  ['spam-complaints', 'complaint'],
  ['unsubscribes', 'unsubscribe'],
  ['blocklist', 'manual'],
]

function toEvent(entry: Activity): ServiceEvent | null {
  const kind = KINDS[entry.type]
  const at = moment(entry.created_at)
  const rcpt = entry.email?.recipient?.email
  if (!kind || at === null || !rcpt) return null
  return {
    kind,
    at,
    ref: kind === 'deferred' || kind === 'opened' || kind === 'clicked' ? entry.id : refOf(entry.email.id, kind, rcpt, at),
    remoteId: entry.email.id,
    rcpt,
    sentAt: moment(entry.email.created_at),
    sender: entry.email.from,
    from: entry.email.from,
    subject: entry.email.subject,
    reply: ['bounced', 'deferred'].includes(kind) ? (entry.morph?.reason ?? null) : null,
    category: entry.type === 'suppressed' ? 'suppressed' : null,
    failure: entry.type === 'hard_bounced' ? 'hard' : entry.type === 'soft_bounced' ? 'soft' : null,
  }
}

export function mailersend(config: ServiceConfig, base = 'https://api.mailersend.com/v1'): ServiceDriver {
  const api = new ServiceApi(base, { authorization: `Bearer ${config.apiKey ?? ''}`, 'x-requested-with': 'XMLHttpRequest' })
  const list = async () => {
    const found: Domain[] = []
    for (let page = 1; page <= 10; page++) {
      const result = await api.ask<{ data?: Domain[] }>('/domains', { query: { limit: PAGE, page } })
      found.push(...(result.data ?? []))
      if ((result.data?.length ?? 0) < PAGE) break
    }
    return found
  }

  return {
    account: async () => {
      await api.ask('/domains', { query: { limit: 10 } })
      const since = Math.floor(Date.now() / 1000) - 30 * 86_400
      const totals = await api
        .ask<{ data?: { stats?: Record<string, number>[] } }>(
          `/analytics/date?date_from=${since}&date_to=${Math.floor(Date.now() / 1000)}&group_by=months&event[]=sent&event[]=hard_bounced&event[]=spam_complaints`,
        )
        .catch(() => null)
      const sum = (key: string) => (totals?.data?.stats ?? []).reduce((total, entry) => total + (entry[key] ?? 0), 0)
      const sent = sum('sent')
      return {
        ...EMPTY_ACCOUNT,
        bounceRate: sent > 0 ? sum('hard_bounced') / sent : null,
        complaintRate: sent > 0 ? sum('spam_complaints') / sent : null,
        measuredAt: sent > 0 ? Date.now() : null,
      }
    },
    domains: async () =>
      Promise.all(
        (await list()).map(async (domain): Promise<ServiceDomain> => {
          const detail = await api
            .ask<{ data?: Record<string, { hostname: string; type: string; value: string } | string | null> }>(
              `/domains/${domain.id}/dns-records`,
            )
            .catch(() => null)
          const records = Object.entries(detail?.data ?? {}).flatMap(([key, record]): ServiceRecord[] => {
            const role = ROLES[key]
            if (!role || !record || typeof record === 'string' || !record.value) return []
            return [{ role, type: record.type.toUpperCase(), name: fullName(record.hostname, domain.name), value: record.value, ok: null }]
          })
          return {
            id: domain.id,
            name: domain.name,
            state: domain.is_verified ? 'verified' : 'pending',
            records,
            returnPath: null,
            score: null,
            detail: null,
          }
        }),
      ),
    suppressed: async () => {
      const found: ServiceSuppressed[] = []
      for (const [kind, reason] of LISTS) {
        for (let page = 1; page <= 100; page++) {
          const result = await api.ask<{
            data?: {
              id: string
              type?: string
              reason?: string
              readable_reason?: string
              pattern?: string
              created_at: string
              recipient?: { email: string }
              domain?: { name: string }
            }[]
          }>(`/suppressions/${kind}`, { query: { limit: PAGE, page } })
          for (const entry of result.data ?? [])
            found.push({
              id: `${kind}/${entry.id}`,
              address: entry.recipient?.email ?? entry.pattern ?? '',
              reason,
              at: moment(entry.created_at),
              detail: entry.readable_reason ?? entry.reason ?? null,
              scope: entry.domain?.name ?? null,
            })
          if ((result.data?.length ?? 0) < PAGE) break
        }
      }
      return found
    },
    suppress: async (address) => {
      for (const domain of await list()) await api.ask('/suppressions/blocklist', { json: { domain_id: domain.id, recipients: [address] } })
    },
    unsuppress: async (entry) => {
      const [kind, id] = entry.id.split('/')
      await api.ask(`/suppressions/${kind}`, { method: 'DELETE', json: { ids: [id] } })
    },
    pull: async (cursor) => {
      const since = typeof cursor === 'number' ? cursor : Date.now() - 7 * DAY
      const events: ServiceEvent[] = []
      let latest = since
      for (const domain of await list()) {
        for (let page = 1; page <= PAGES; page++) {
          const result = await api.ask<{ data?: Activity[] }>(`/activity/${domain.id}`, {
            query: { date_from: Math.floor((since - 30 * 60_000) / 1000), date_to: Math.floor(Date.now() / 1000), limit: PAGE, page },
          })
          for (const entry of result.data ?? []) {
            latest = Math.max(latest, moment(entry.created_at) ?? 0)
            const event = toEvent(entry)
            if (event) events.push({ ...event, stream: domain.name })
          }
          if ((result.data?.length ?? 0) < PAGE) break
        }
      }
      return { events, cursor: latest }
    },
  }
}
