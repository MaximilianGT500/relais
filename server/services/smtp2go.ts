import type { ServiceDomain, ServiceRecord, ServiceSuppressed } from '../../shared/types.ts'
import { DAY, EMPTY_ACCOUNT, moment, refOf, ServiceApi, type ServiceConfig, type ServiceDriver, type ServiceEvent } from './driver.ts'

interface Event {
  email_id: string
  date: string
  event: string
  recipient: string
  sender?: string
  from?: string
  subject?: string
  smtp_response?: string
  reason?: string
  host?: string
  metadata?: { url?: string }
}

interface Domain {
  fulldomain: string
  dkim_selector?: string
  dkim_value?: string
  dkim_verified?: boolean
  rpath_selector?: string
  rpath_value?: string
  rpath_verified?: boolean
}

const PAGE = 1000
const PAGES = 30
const KINDS: Record<string, ServiceEvent['kind']> = {
  processed: 'sent',
  delivered: 'delivered',
  'soft-bounced': 'bounced',
  'hard-bounced': 'bounced',
  rejected: 'bounced',
  spam: 'complaint',
  opened: 'opened',
  clicked: 'clicked',
  unsubscribed: 'unsubscribed',
}
const REASONS: Record<string, ServiceSuppressed['reason']> = {
  bounce: 'bounce',
  hard_bounce: 'bounce',
  spam: 'complaint',
  unsubscribe: 'unsubscribe',
  manual: 'manual',
  blocked: 'manual',
}

function toEvent(entry: Event): ServiceEvent | null {
  const kind = KINDS[entry.event]
  const at = moment(entry.date)
  if (!kind || at === null || !entry.recipient) return null
  return {
    kind,
    at,
    ref: refOf(entry.email_id, kind, entry.recipient, at),
    remoteId: entry.email_id || null,
    rcpt: entry.recipient,
    sender: entry.sender ?? entry.from ?? null,
    from: entry.from ?? entry.sender ?? null,
    subject: entry.subject ?? null,
    reply: ['delivered', 'bounced'].includes(kind) ? entry.smtp_response || entry.reason || null : null,
    category: entry.event === 'rejected' ? 'suppressed' : null,
    failure: entry.event === 'hard-bounced' ? 'hard' : entry.event === 'soft-bounced' ? 'soft' : null,
    ip: kind === 'delivered' && /^[\d.:a-f]+$/i.test(entry.host ?? '') ? entry.host! : null,
    note: kind === 'clicked' ? (entry.metadata?.url ?? null) : null,
  }
}

export function smtp2go(
  config: ServiceConfig,
  base = `https://${config.region && config.region !== 'global' ? `${config.region}-` : ''}api.smtp2go.com/v3`,
): ServiceDriver {
  const api = new ServiceApi(base, { 'x-smtp2go-api-key': config.apiKey ?? '' })
  const ask = async <T>(path: string, json: Record<string, unknown> = {}) => (await api.ask<{ data?: T }>(path, { json })).data ?? ({} as T)

  return {
    account: async () => {
      const cycle = await ask<{ cycle_end?: string; cycle_used?: number; cycle_max?: number }>('/stats/email_cycle')
      const bounces = await ask<{ emails?: number; bounce_percent?: string }>('/stats/email_bounces').catch(() => null)
      const spam = await ask<{ emails?: number; spam_percent?: string }>('/stats/email_spam').catch(() => null)
      const rate = (value: string | undefined, emails: number | undefined) =>
        emails && value !== undefined ? Number.parseFloat(value) / 100 : null
      return {
        ...EMPTY_ACCOUNT,
        quota: cycle.cycle_max
          ? { used: cycle.cycle_used ?? 0, limit: cycle.cycle_max, period: 'month', resetAt: moment(cycle.cycle_end) }
          : null,
        bounceRate: rate(bounces?.bounce_percent, bounces?.emails),
        complaintRate: rate(spam?.spam_percent, spam?.emails),
        measuredAt: bounces?.emails ? Date.now() : null,
      }
    },
    domains: async () => {
      const list = await ask<{ domains?: { domain: Domain }[] }>('/domain/view')
      return (list.domains ?? []).map(({ domain }): ServiceDomain => {
        const name = domain.fulldomain.toLowerCase()
        const records: ServiceRecord[] = []
        if (domain.dkim_selector && domain.dkim_value)
          records.push({
            role: 'dkim',
            type: 'CNAME',
            name: `${domain.dkim_selector}._domainkey.${name}`,
            value: domain.dkim_value,
            ok: domain.dkim_verified ?? null,
          })
        if (domain.rpath_selector && domain.rpath_value)
          records.push({
            role: 'return_path',
            type: 'CNAME',
            name: `${domain.rpath_selector}.${name}`,
            value: domain.rpath_value,
            ok: domain.rpath_verified ?? null,
          })
        return {
          id: name,
          name,
          state: domain.dkim_verified && domain.rpath_verified !== false ? 'verified' : 'pending',
          records,
          returnPath: domain.rpath_selector ? `${domain.rpath_selector}.${name}` : null,
          score: null,
          detail: null,
        }
      })
    },
    addDomain: async (name) => void (await ask('/domain/add', { domain: name })),
    suppressed: async () => {
      const list = await ask<{
        suppressions?: { email_address: string; reason?: string; block_description?: string; complain?: string; timestamp?: string }[]
      }>('/suppression/view')
      return (list.suppressions ?? []).map((entry) => ({
        id: `${entry.reason ?? ''}/${entry.email_address}`,
        address: entry.email_address,
        reason: REASONS[entry.reason ?? ''] ?? 'block',
        at: moment(entry.timestamp),
        detail: entry.block_description || entry.complain || null,
        scope: null,
      }))
    },
    suppress: async (address) => void (await ask('/suppression/add', { email_address: address, block_description: 'Relais' })),
    unsuppress: async (entry) => {
      const reason = entry.id.split('/')[0]
      await ask('/suppression/remove', { email_address: entry.address, ...(reason ? { reasons: [reason] } : {}) })
    },
    pull: async (cursor) => {
      const since = typeof cursor === 'number' ? cursor : Date.now() - 7 * DAY
      const events: ServiceEvent[] = []
      let latest = since
      let token: string | undefined
      for (let page = 0; page < PAGES; page++) {
        const result = await ask<{ events?: Event[]; continue_token?: string | null }>('/activity/search', {
          start_date: new Date(since - 30 * 60_000).toISOString(),
          end_date: new Date(Date.now() + 60_000).toISOString(),
          limit: PAGE,
          ...(token ? { continue_token: token } : {}),
        })
        for (const entry of result.events ?? []) {
          latest = Math.max(latest, moment(entry.date) ?? 0)
          const event = toEvent(entry)
          if (event) events.push(event)
        }
        token = result.continue_token ?? undefined
        if (!token || (result.events?.length ?? 0) === 0) break
      }
      return { events, cursor: latest }
    },
  }
}
