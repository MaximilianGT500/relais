import type { FailureCategory, FailureKind } from '../../shared/failures.ts'
import type { ServiceDomain, ServiceSuppressed } from '../../shared/types.ts'
import { DAY, EMPTY_ACCOUNT, moment, refOf, ServiceApi, type ServiceConfig, type ServiceDriver, type ServiceEvent } from './driver.ts'

interface Event {
  type: string
  event_id?: string
  message_id?: string
  rcpt_to?: string
  msg_from?: string
  friendly_from?: string
  subject?: string
  timestamp: string
  raw_reason?: string
  reason?: string
  bounce_class?: string
  ip_address?: string
  target_link_url?: string
  campaign_id?: string
}

const PAGE = 1000
const PAGES = 30
const KINDS: Record<string, ServiceEvent['kind']> = {
  injection: 'sent',
  delivery: 'delivered',
  delay: 'deferred',
  bounce: 'bounced',
  out_of_band: 'bounced',
  policy_rejection: 'bounced',
  generation_failure: 'bounced',
  generation_rejection: 'bounced',
  spam_complaint: 'complaint',
  open: 'opened',
  initial_open: 'opened',
  click: 'clicked',
  link_unsubscribe: 'unsubscribed',
  list_unsubscribe: 'unsubscribed',
}
const CLASSES: Record<string, [FailureCategory | null, FailureKind | null]> = {
  '10': ['mailbox_unknown', 'hard'],
  '20': [null, 'soft'],
  '21': ['dns', 'soft'],
  '22': ['mailbox_full', 'soft'],
  '23': ['too_large', 'soft'],
  '24': ['connection', 'soft'],
  '25': ['policy', 'soft'],
  '26': ['suppressed', 'block'],
  '30': [null, 'hard'],
  '40': [null, 'soft'],
  '50': ['reputation', 'block'],
  '51': ['spam_content', 'block'],
  '52': ['spam_content', 'block'],
  '53': ['policy', 'block'],
  '54': ['relay_denied', 'block'],
}

function toEvent(entry: Event): ServiceEvent | null {
  const kind = KINDS[entry.type]
  const at = moment(entry.timestamp)
  if (!kind || at === null || !entry.rcpt_to) return null
  const [category, failure] = CLASSES[entry.bounce_class ?? ''] ?? [null, null]
  return {
    kind,
    at,
    ref:
      ['delay', 'open', 'click'].includes(entry.type) && entry.event_id
        ? entry.event_id
        : refOf(entry.message_id ?? null, kind, entry.rcpt_to, at),
    remoteId: entry.message_id ?? null,
    rcpt: entry.rcpt_to,
    sender: entry.friendly_from ?? entry.msg_from ?? null,
    from: entry.friendly_from ?? null,
    subject: entry.subject ?? null,
    stream: entry.campaign_id || null,
    reply: ['bounced', 'deferred'].includes(kind) ? entry.raw_reason || entry.reason || null : null,
    category: entry.type.startsWith('policy') || entry.type.startsWith('generation') ? (category ?? 'policy') : category,
    failure,
    note: kind === 'clicked' ? (entry.target_link_url ?? null) : null,
  }
}

export function sparkpost(
  config: ServiceConfig,
  base = `https://api${config.region === 'us' ? '' : '.eu'}.sparkpost.com/api/v1`,
): ServiceDriver {
  const api = new ServiceApi(base, { authorization: config.apiKey ?? '' })
  const origin = new URL(base).origin

  const pages = async <T>(path: string, query: Record<string, string | number>, visit: (entry: T) => void) => {
    let next: string | undefined = path
    for (let round = 0; next && round < PAGES; round++) {
      const page: { results?: T[]; links?: { next?: string } | { href: string; rel: string }[] } = await api.ask(
        round === 0 ? next : `${origin}${next}`,
        round === 0 ? { query: { ...query, cursor: 'initial' } } : {},
      )
      for (const entry of page.results ?? []) visit(entry)
      const links = page.links
      next =
        (page.results?.length ?? 0) === 0 ? undefined : Array.isArray(links) ? links.find((link) => link.rel === 'next')?.href : links?.next
    }
  }

  return {
    smtpLogin: () => ({ user: 'SMTP_Injection', password: config.apiKey ?? '' }),
    account: async () => {
      const { results } = await api.ask<{
        results: {
          company_name?: string
          status?: string
          subscription?: { name?: string }
          usage?: Record<'day' | 'month', { used: number; limit?: number; end?: string } | undefined>
        }
      }>('/account', { query: { include: 'usage' } })
      const month = results.usage?.month
      const day = results.usage?.day
      const chosen = month?.limit ? { ...month, period: 'month' as const } : day ? { ...day, period: 'day' as const } : null
      return {
        ...EMPTY_ACCOUNT,
        name: results.company_name ?? null,
        plan: results.subscription?.name ?? null,
        state: results.status === 'active' || results.status === undefined ? 'active' : 'paused',
        quota: chosen ? { used: chosen.used, limit: chosen.limit ?? null, period: chosen.period, resetAt: moment(chosen.end) } : null,
      }
    },
    domains: async () => {
      const list = await api.ask<{
        results?: { domain: string; status: { ownership_verified: boolean; dkim_status: string; compliance_status?: string } }[]
      }>('/sending-domains')
      return Promise.all(
        (list.results ?? []).map(async (entry): Promise<ServiceDomain> => {
          const detail = await api
            .ask<{ results?: { dkim?: { public?: string; selector?: string; signing_domain?: string } } }>(
              `/sending-domains/${encodeURIComponent(entry.domain)}`,
            )
            .catch(() => null)
          const dkim = detail?.results?.dkim
          return {
            id: entry.domain,
            name: entry.domain,
            state:
              entry.status.ownership_verified && entry.status.dkim_status === 'valid'
                ? 'verified'
                : entry.status.compliance_status === 'blocked'
                  ? 'failed'
                  : 'pending',
            records:
              dkim?.public && dkim.selector
                ? [
                    {
                      role: 'dkim',
                      type: 'TXT',
                      name: `${dkim.selector}._domainkey.${dkim.signing_domain ?? entry.domain}`,
                      value: `v=DKIM1; k=rsa; h=sha256; p=${dkim.public.replace(/\s+/g, '')}`,
                      ok: entry.status.dkim_status === 'valid' ? true : entry.status.dkim_status === 'invalid' ? false : null,
                    },
                  ]
                : [],
            returnPath: null,
            score: null,
            detail: null,
          }
        }),
      )
    },
    addDomain: async (name) => void (await api.ask('/sending-domains', { json: { domain: name } })),
    suppressed: async () => {
      const found: ServiceSuppressed[] = []
      await pages<{ recipient: string; type?: string; source?: string; description?: string; updated?: string; created?: string }>(
        '/suppression-list',
        { per_page: PAGE },
        (entry) =>
          found.push({
            id: `${entry.type ?? 'transactional'}/${entry.recipient}`,
            address: entry.recipient,
            reason: /spam|complaint/i.test(entry.source ?? '')
              ? 'complaint'
              : /unsub/i.test(entry.source ?? '')
                ? 'unsubscribe'
                : /manual/i.test(entry.source ?? '')
                  ? 'manual'
                  : 'bounce',
            at: moment(entry.updated ?? entry.created),
            detail: entry.description || null,
            scope: entry.type ?? null,
          }),
      )
      return found
    },
    suppress: async (address) => {
      await api.ask(`/suppression-list/${encodeURIComponent(address)}`, {
        method: 'PUT',
        json: { type: 'transactional', description: 'Relais' },
      })
    },
    unsuppress: async (entry) => {
      await api.ask(`/suppression-list/${encodeURIComponent(entry.address)}`, {
        method: 'DELETE',
        ...(entry.scope ? { json: { type: entry.scope } } : {}),
      })
    },
    pull: async (cursor) => {
      const since = typeof cursor === 'number' ? cursor : Date.now() - 7 * DAY
      const events: ServiceEvent[] = []
      let latest = since
      await pages<Event>(
        '/events/message',
        { from: `${new Date(since - 30 * 60_000).toISOString().slice(0, 19)}Z`, per_page: PAGE },
        (entry) => {
          latest = Math.max(latest, moment(entry.timestamp) ?? 0)
          const event = toEvent(entry)
          if (event) events.push(event)
        },
      )
      return { events, cursor: latest }
    },
  }
}
