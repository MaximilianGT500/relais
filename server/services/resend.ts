import type { ServiceDomain, ServiceRecord, ServiceSuppressed } from '../../shared/types.ts'
import { fullName } from './brevo.ts'
import {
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

interface Email {
  id: string
  message_id?: string | null
  to: string[]
  cc?: string[] | null
  bcc?: string[] | null
  from: string
  created_at: string
  subject: string
  last_event: string | null
}

interface HookPayload {
  type: string
  created_at: string
  data: {
    email_id?: string
    message_id?: string
    from?: string
    to?: string[]
    subject?: string
    created_at?: string
    bounce?: { message?: string; type?: string; subType?: string; diagnosticCode?: string[] }
    suppressed?: { message?: string; reason?: string; type?: string }
    failed?: { reason?: string }
    click?: { link?: string }
  }
}

const KINDS: Record<string, ServiceEvent['kind']> = {
  sent: 'sent',
  delivered: 'delivered',
  delivery_delayed: 'deferred',
  bounced: 'bounced',
  suppressed: 'bounced',
  failed: 'bounced',
  complained: 'complaint',
  opened: 'opened',
  clicked: 'clicked',
}
const IMPLIED: Record<string, ServiceEvent['kind'][]> = {
  opened: ['delivered'],
  clicked: ['delivered', 'opened'],
  complained: ['delivered'],
}
const HOOKS = Object.keys(KINDS).map((name) => `email.${name}`)
const PAGE = 100
const PAGES = 20

export function resend(config: ServiceConfig, base = 'https://api.resend.com'): ServiceDriver {
  const api = new ServiceApi(base, { authorization: `Bearer ${config.apiKey ?? ''}` })

  const roleOf = (record: { record: string; type: string }): ServiceRecord['role'] =>
    record.record === 'DKIM' ? 'dkim' : record.record.startsWith('Tracking') ? 'tracking' : record.type === 'MX' ? 'return_path' : 'spf'

  return {
    smtpLogin: () => ({ user: 'resend', password: config.apiKey ?? '' }),
    account: async () => {
      await api.ask('/domains')
      return { ...EMPTY_ACCOUNT }
    },
    domains: async () => {
      const list = await api.ask<{ data?: { id: string; name: string; status: string; region?: string }[] }>('/domains', {
        query: { limit: PAGE },
      })
      return Promise.all(
        (list.data ?? []).map(async (entry): Promise<ServiceDomain> => {
          const detail = await api
            .ask<{ records?: { record: string; name: string; type: string; status: string; value: string; priority?: number }[] }>(
              `/domains/${entry.id}`,
            )
            .catch(() => null)
          return {
            id: entry.id,
            name: entry.name,
            state: entry.status === 'verified' ? 'verified' : entry.status.includes('failed') ? 'failed' : 'pending',
            records: (detail?.records ?? [])
              .filter((record) => record.record !== 'Receiving')
              .map((record) => ({
                role: roleOf(record),
                type: record.type.toUpperCase(),
                name: fullName(record.name, entry.name),
                value: record.type === 'MX' ? `${record.priority ?? 10} ${record.value}` : record.value,
                ok: record.status === 'verified' ? true : ['failed', 'temporary_failure'].includes(record.status) ? false : null,
              })),
            returnPath: null,
            score: null,
            detail: entry.region ?? null,
          }
        }),
      )
    },
    addDomain: async (name) => void (await api.ask('/domains', { json: { name, region: 'eu-west-1' } })),
    suppressed: async () => {
      const found: ServiceSuppressed[] = []
      let after: string | undefined
      for (let page = 0; page < 100; page++) {
        const result = await api.ask<{ has_more?: boolean; data?: { id: string; email: string; origin: string; created_at: string }[] }>(
          '/suppressions',
          {
            query: { limit: PAGE, after },
          },
        )
        for (const entry of result.data ?? []) {
          found.push({
            id: entry.id,
            address: entry.email,
            reason: entry.origin === 'complaint' ? 'complaint' : entry.origin === 'manual' ? 'manual' : 'bounce',
            at: moment(entry.created_at),
            detail: null,
            scope: null,
          })
        }
        after = result.data?.at(-1)?.id
        if (!result.has_more || !after) break
      }
      return found
    },
    suppress: async (address) => void (await api.ask('/suppressions', { json: { email: address } })),
    unsuppress: async (entry) => void (await api.ask(`/suppressions/${encodeURIComponent(entry.id)}`, { method: 'DELETE' })),
    pull: async (cursor) => {
      const seen = new Map((cursor ?? []) as [id: string, event: string][])
      const next = new Map<string, string>()
      const events: ServiceEvent[] = []
      const limit = Date.now() - 3 * DAY
      let after: string | undefined
      for (let page = 0; page < PAGES; page++) {
        const result = await api.ask<{ has_more?: boolean; data?: Email[] }>('/emails', { query: { limit: PAGE, after } })
        const emails = result.data ?? []
        for (const email of emails) {
          const created = moment(email.created_at)
          const last = email.last_event ?? 'queued'
          if (created === null || created < limit) continue
          next.set(email.id, last)
          if (seen.get(email.id) === last) continue
          const kinds = [...new Set<ServiceEvent['kind']>(['sent', ...(IMPLIED[last] ?? []), ...(KINDS[last] ? [KINDS[last]] : [])])]
          for (const rcpt of [...email.to, ...(email.cc ?? []), ...(email.bcc ?? [])]) {
            for (const kind of kinds) {
              const at = kind === 'sent' ? created : seen.has(email.id) ? Date.now() : created + 1000
              events.push({
                kind,
                at,
                ref: `${email.id}|${kind}|${rcpt.toLowerCase()}`,
                remoteId: email.id.toLowerCase(),
                messageId: trimId(email.message_id),
                rcpt,
                sentAt: created,
                sender: email.from,
                from: email.from,
                subject: email.subject,
                rough: kind !== 'sent',
                ...(last === 'suppressed' ? { category: 'suppressed' as const } : {}),
              })
            }
          }
        }
        after = emails.at(-1)?.id
        if (!result.has_more || !after || (moment(emails.at(-1)!.created_at) ?? 0) < limit) break
      }
      return { events, cursor: [...next] }
    },
    receive: async (request) => {
      if (config.signingSecret) {
        const id = request.headers['svix-id'] ?? ''
        const stamp = request.headers['svix-timestamp'] ?? ''
        const given = (request.headers['svix-signature'] ?? '').split(' ').find((part) => part.startsWith('v1,'))
        checkHmac(
          Buffer.from(config.signingSecret.replace(/^whsec_/, ''), 'base64'),
          `${id}.${stamp}.${request.body}`,
          given?.slice(3),
          'base64',
        )
        checkAge(seconds(stamp), request.now)
      }
      return answerTo(
        parseEvents<HookPayload>(request.body).flatMap(({ type, created_at: created, data }): (ServiceEvent | null)[] => {
          const name = type.replace(/^email\./, '')
          const kind = KINDS[name]
          const at = moment(created)
          if (!kind || at === null || !data.email_id) return []
          const id = data.email_id.toLowerCase()
          return (data.to ?? []).map((rcpt) => ({
            kind,
            at,
            ref:
              kind === 'deferred' || kind === 'opened' || kind === 'clicked'
                ? refOf(id, kind, rcpt, at)
                : `${id}|${kind}|${rcpt.toLowerCase()}`,
            remoteId: id,
            messageId: trimId(data.message_id),
            rcpt,
            sentAt: moment(data.created_at),
            sender: data.from ?? null,
            from: data.from ?? null,
            subject: data.subject ?? null,
            reply:
              data.bounce?.diagnosticCode?.[0]?.replace(/^smtp;\s*/i, '') ??
              data.bounce?.message ??
              data.suppressed?.message ??
              data.failed?.reason ??
              null,
            category: name === 'suppressed' ? 'suppressed' : null,
            failure: data.bounce?.type === 'Permanent' ? 'hard' : data.bounce?.type === 'Transient' ? 'soft' : null,
            note: data.click?.link ?? null,
          }))
        }),
      )
    },
    connect: async (url): Promise<ServiceConfig> => {
      const known = await api.ask<{ data?: { id: string; endpoint: string }[] }>('/webhooks')
      for (const hook of known.data ?? []) if (hook.endpoint === url) await api.ask(`/webhooks/${hook.id}`, { method: 'DELETE' })
      const created = await api.ask<{ signing_secret?: string }>('/webhooks', { json: { endpoint: url, events: HOOKS } })
      return created.signing_secret ? { signingSecret: created.signing_secret } : {}
    },
  }
}
