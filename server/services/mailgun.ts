import { m } from '../../shared/speech.ts'
import type { ServiceDomain, ServiceRecord, ServiceSuppressed } from '../../shared/types.ts'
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
import { answerTo, checkAge, checkHmac, parseEvents } from './hook.ts'

interface Event {
  id: string
  event: string
  timestamp: number
  severity?: string
  reason?: string
  recipient?: string
  url?: string
  message?: { headers?: Record<string, string>; recipients?: string[] }
  envelope?: { sender?: string; 'sending-ip'?: string }
  'delivery-status'?: {
    code?: number
    message?: string
    description?: string
    'mx-host'?: string
    'enhanced-code'?: string
    'session-seconds'?: number
  }
}

interface Domain {
  name: string
  state: string
  is_disabled?: boolean
}

interface DnsRecord {
  record_type: string
  name?: string
  value: string
  valid: string
  priority?: string
}

const PAGE = 300
const PAGES = 40
const KINDS: Record<string, ServiceEvent['kind']> = {
  accepted: 'sent',
  delivered: 'delivered',
  complained: 'complaint',
  opened: 'opened',
  clicked: 'clicked',
  unsubscribed: 'unsubscribed',
  rejected: 'bounced',
}
const HOOKS = ['accepted', 'delivered', 'temporary_fail', 'permanent_fail', 'complained', 'opened', 'clicked', 'unsubscribed']

function toEvent(entry: Event, domain: string | null): ServiceEvent | null {
  const at = seconds(entry.timestamp)
  const temporary = entry.severity === 'temporary'
  const kind = entry.event === 'failed' ? (temporary ? 'deferred' : 'bounced') : KINDS[entry.event]
  if (!kind || at === null || !entry.recipient) return null
  const status = entry['delivery-status']
  const text = [status?.message, status?.description, entry.reason].find((part) => part?.trim()) ?? null
  const reply = text && status?.code && !/^\d{3}\b/.test(text) ? `${status.code} ${text}` : text
  const id = trimId(entry.message?.headers?.['message-id'])
  return {
    kind,
    at,
    ref: kind === 'deferred' ? entry.id : refOf(id, kind, entry.recipient, at),
    remoteId: id,
    messageId: id,
    rcpt: entry.recipient,
    sender: entry.envelope?.sender ?? null,
    from: entry.message?.headers?.from ?? null,
    subject: entry.message?.headers?.subject ?? null,
    stream: domain,
    reply: ['delivered', 'deferred', 'bounced'].includes(kind) ? reply : null,
    dsn: status?.['enhanced-code'] || null,
    category: entry.reason === 'suppress-bounce' || entry.reason === 'suppress-complaint' ? 'suppressed' : null,
    failure: kind === 'bounced' && status?.code && status.code >= 500 && status.code < 600 ? 'hard' : null,
    relay: status?.['mx-host'] || null,
    ip: entry.envelope?.['sending-ip'] ?? null,
    note: kind === 'clicked' ? (entry.url ?? null) : null,
  }
}

export function mailgun(config: ServiceConfig, base = `https://api${config.region === 'us' ? '' : '.eu'}.mailgun.net`): ServiceDriver {
  const api = new ServiceApi(base, { authorization: basic('api', config.apiKey ?? '') })

  const list = async () => {
    const found: Domain[] = []
    for (let skip = 0; skip < 1000; skip += 100) {
      const page = await api.ask<{ items?: Domain[] }>('/v4/domains', { query: { limit: 100, skip } })
      found.push(...(page.items ?? []))
      if ((page.items?.length ?? 0) < 100) break
    }
    return found
  }

  const pages = async <T>(path: string): Promise<T[]> => {
    const found: T[] = []
    let next: string | undefined = path
    for (let round = 0; next && round < 10; round++) {
      const page: { items?: T[]; paging?: { next?: string } } = await api.ask(next, round === 0 ? { query: { limit: 1000 } } : {})
      found.push(...(page.items ?? []))
      next = (page.items?.length ?? 0) === 1000 ? page.paging?.next : undefined
    }
    return found
  }

  const roleOf = (record: DnsRecord): ServiceRecord['role'] =>
    record.record_type === 'CNAME'
      ? record.name?.includes('._domainkey.')
        ? 'dkim'
        : 'tracking'
      : record.value.startsWith('v=spf1')
        ? 'spf'
        : 'dkim'

  return {
    account: async () => {
      const domains = await list()
      const limit = await api.ask<{ limit?: number; current?: number }>('/v5/accounts/limit/custom/monthly').catch(() => null)
      const now = new Date()
      return {
        ...EMPTY_ACCOUNT,
        name: config.region === 'us' ? 'USA' : m`Europa`,
        state: domains.length > 0 && domains.every((domain) => domain.is_disabled) ? 'paused' : 'active',
        quota: limit?.limit
          ? {
              used: limit.current ?? 0,
              limit: limit.limit,
              period: 'month',
              resetAt: Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1),
            }
          : null,
      }
    },
    domains: async () =>
      Promise.all(
        (await list()).map(async (domain): Promise<ServiceDomain> => {
          const detail = await api
            .ask<{ sending_dns_records?: DnsRecord[] }>(`/v4/domains/${encodeURIComponent(domain.name)}`)
            .catch(() => null)
          return {
            id: domain.name,
            name: domain.name,
            state: domain.state === 'active' ? 'verified' : domain.state === 'disabled' ? 'failed' : 'pending',
            records: (detail?.sending_dns_records ?? []).map((record) => ({
              role: roleOf(record),
              type: record.record_type.toUpperCase(),
              name: record.name?.toLowerCase() || domain.name,
              value: record.value,
              ok: record.valid === 'valid' ? true : record.valid === 'invalid' ? false : null,
            })),
            returnPath: null,
            score: null,
            detail: null,
          }
        }),
      ),
    addDomain: async (name) => void (await api.ask('/v4/domains', { form: { name } })),
    suppressed: async () => {
      const found: ServiceSuppressed[] = []
      for (const { name } of await list()) {
        const [bounces, complaints, unsubscribes] = await Promise.all(
          ['bounces', 'complaints', 'unsubscribes'].map((kind) =>
            pages<{ address: string; error?: string; created_at: string }>(`/v3/${encodeURIComponent(name)}/${kind}`),
          ),
        )
        const add = (kind: string, reason: ServiceSuppressed['reason'], entries: typeof bounces) => {
          for (const entry of entries ?? [])
            found.push({
              id: `${kind}/${entry.address}`,
              address: entry.address,
              reason,
              at: moment(entry.created_at),
              detail: entry.error || null,
              scope: name,
            })
        }
        add('bounces', 'bounce', bounces)
        add('complaints', 'complaint', complaints)
        add('unsubscribes', 'unsubscribe', unsubscribes)
      }
      return found
    },
    suppress: async (address, reason) => {
      for (const { name } of await list())
        await api.ask(`/v3/${encodeURIComponent(name)}/${reason === 'complaint' ? 'complaints' : 'bounces'}`, { form: { address } })
    },
    unsuppress: async (entry) => {
      const kind = entry.id.split('/')[0]!
      await api.ask(`/v3/${encodeURIComponent(entry.scope!)}/${kind}/${encodeURIComponent(entry.address)}`, { method: 'DELETE' })
    },
    pull: async (cursor) => {
      const known = (cursor ?? {}) as Record<string, number>
      const next: Record<string, number> = {}
      const events: ServiceEvent[] = []
      for (const { name } of await list()) {
        const since = known[name] ?? Date.now() - 3 * DAY
        let latest = since
        let url: string | undefined = `/v3/${encodeURIComponent(name)}/events`
        for (let round = 0; url && round < PAGES; round++) {
          const page: { items?: Event[]; paging?: { next?: string } } = await api.ask(
            url,
            round === 0 ? { query: { begin: Math.floor((since - 30 * 60_000) / 1000), ascending: 'yes', limit: PAGE } } : {},
          )
          const items = page.items ?? []
          for (const item of items) {
            const event = toEvent(item, name)
            latest = Math.max(latest, seconds(item.timestamp) ?? 0)
            if (event) events.push(event)
          }
          url = items.length > 0 ? page.paging?.next : undefined
        }
        next[name] = latest
      }
      return { events, cursor: next }
    },
    receive: async (request) => {
      const [payload] = parseEvents<{ signature?: { timestamp: string; token: string; signature: string }; 'event-data'?: Event }>(
        request.body,
      )
      const signature = payload?.signature
      if (!signature || !payload['event-data']) return answerTo([])
      if (config.signingKey) {
        checkHmac(config.signingKey, `${signature.timestamp}${signature.token}`, signature.signature, 'hex')
        checkAge(seconds(signature.timestamp), request.now)
      }
      return answerTo([toEvent(payload['event-data'], null)])
    },
    connect: async (url): Promise<ServiceConfig> => {
      const key = await api.ask<{ http_signing_key?: string }>('/v5/accounts/http_signing_key').catch(() => null)
      for (const { name } of await list()) {
        const path = `/v3/domains/${encodeURIComponent(name)}/webhooks`
        const known = await api.ask<{ webhooks?: Record<string, { urls?: string[] } | null> }>(path)
        for (const id of HOOKS) {
          const urls = known.webhooks?.[id]?.urls ?? []
          if (urls.includes(url)) continue
          const form = new URLSearchParams([...urls, url].map((entry) => ['url', entry])).toString()
          if (urls.length === 0) await api.ask(path, { method: 'POST', body: `id=${id}&${form}` })
          else await api.ask(`${path}/${id}`, { method: 'PUT', body: form })
        }
      }
      return key?.http_signing_key ? { signingKey: key.http_signing_key } : {}
    },
  }
}
