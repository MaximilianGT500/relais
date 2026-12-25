import type { FailureCategory } from '../../shared/failures.ts'
import type { ServiceDomain, ServiceRecord, ServiceSuppressed } from '../../shared/types.ts'
import { fullName } from './brevo.ts'
import {
  DAY,
  EMPTY_ACCOUNT,
  moment,
  refOf,
  ServiceApi,
  trimId,
  type ServiceConfig,
  type ServiceDriver,
  type ServiceEvent,
} from './driver.ts'

interface Email {
  id: string
  message_id: string
  mail_from: string
  mail_rcpt: string
  rcpt_to?: string
  subject: string
  created_at: string
  updated_at: string
  status: string
  status_details?: string | null
  try_count: number
  last_tries?: { rank: number; tried_at: string; code: number; message: string }[] | null
  flags?: string[] | null
}

interface Domain {
  id: string
  name: string
  status: string
  records?: Partial<Record<'dkim' | 'spf' | 'dmarc' | 'mx', { name: string; value: string } | null>> | null
  reputation?: { status: string; score: number } | null
  last_error?: string | null
}

type RecordName = 'dkim' | 'spf' | 'dmarc' | 'mx'
type LastStatus = Partial<Record<`${RecordName}_record`, { status: string } | null>>

const PAGE = 100
const PAGES = 30
const FIRST_PAGES = 200
const FLAGS: [string, FailureCategory][] = [
  ['blocklisted', 'suppressed'],
  ['mailbox_not_found', 'mailbox_unknown'],
  ['mailbox_full', 'mailbox_full'],
  ['spam', 'spam_content'],
]

type Attempt = NonNullable<Email['last_tries']>[number]

const replyOf = (attempt: Attempt | undefined, detail: string | null | undefined) => {
  const text = attempt?.message?.trim() ?? ''
  if (!attempt?.code || !text) return text || detail || null
  return text.startsWith(String(attempt.code)) ? text : `${attempt.code} ${text}`
}

export function eventsOf(email: Email): ServiceEvent[] {
  const created = moment(email.created_at)
  const updated = moment(email.updated_at) ?? created
  if (created === null || updated === null) return []
  const rcpt = email.mail_rcpt || email.rcpt_to || null
  const tries = (email.last_tries ?? []).toSorted((a, b) => a.rank - b.rank)
  const last = tries.at(-1)
  const flags = email.flags ?? []
  const common = {
    remoteId: email.id.toLowerCase(),
    messageId: trimId(email.message_id),
    rcpt,
    sentAt: created,
    sender: email.mail_from,
    from: email.mail_from,
    subject: email.subject,
  }
  const events: ServiceEvent[] = [{ ...common, kind: 'sent', at: created, ref: refOf(email.id, 'sent', rcpt, created) }]
  const open = email.status === 'sent' || email.status === 'failed' ? tries.slice(0, -1) : tries
  for (const attempt of open) {
    const at = moment(attempt.tried_at) ?? updated
    events.push({
      ...common,
      kind: 'deferred',
      at,
      ref: `${email.id}|deferred|${attempt.rank}`,
      reply: replyOf(attempt, null),
      ...(flags.includes('greylisted') ? { category: 'greylisted' as const } : {}),
    })
  }
  const at = moment(last?.tried_at) ?? updated
  if (email.status === 'sent')
    events.push({ ...common, kind: 'delivered', at, ref: refOf(email.id, 'delivered', rcpt, at), reply: replyOf(last, null) })
  if (email.status === 'failed' || email.status === 'canceled') {
    const category = email.status === 'canceled' ? 'policy' : (FLAGS.find(([flag]) => flags.includes(flag))?.[1] ?? null)
    events.push({
      ...common,
      kind: 'bounced',
      at,
      ref: refOf(email.id, 'bounced', rcpt, at),
      reply: replyOf(last, email.status_details),
      category,
      failure: flags.includes('hard_bounce') ? 'hard' : flags.includes('soft_bounce') ? 'soft' : null,
    })
  }
  return events
}

export function scaleway(config: ServiceConfig, base = 'https://api.scaleway.com'): ServiceDriver {
  const api = new ServiceApi(`${base}/transactional-email/v1alpha1/regions/fr-par`, { 'x-auth-token': config.secretKey ?? '' })
  const project = { project_id: config.projectId ?? '' }
  const reach = config.scope === 'all' ? {} : project

  const list = async () => {
    const found: Domain[] = []
    for (let page = 1; page <= 10; page++) {
      const result = await api.ask<{ domains?: Domain[] }>('/domains', { query: { ...reach, page, page_size: PAGE } })
      found.push(...(result.domains ?? []))
      if ((result.domains?.length ?? 0) < PAGE) break
    }
    return found.filter((domain) => domain.status !== 'revoked')
  }

  return {
    smtpLogin: () => ({ user: config.projectId ?? '', password: config.secretKey ?? '' }),
    account: async () => {
      const [consumption, offers] = await Promise.all([
        api.ask<{ monthly_emails_count?: number }>('/project-consumption', { query: project }),
        api
          .ask<{ offer_subscriptions?: { offer_name: string; included_monthly_emails: number }[] }>('/offer-subscriptions', {
            query: project,
          })
          .catch(() => null),
      ])
      const offer = offers?.offer_subscriptions?.[0]
      const now = new Date()
      return {
        ...EMPTY_ACCOUNT,
        name: 'Paris',
        plan: offer?.offer_name ?? null,
        quota: {
          used: consumption.monthly_emails_count ?? 0,
          limit: offer && offer.included_monthly_emails > 0 ? offer.included_monthly_emails : null,
          period: 'month',
          resetAt: Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1),
        },
      }
    },
    domains: async () =>
      Promise.all(
        (await list()).map(async (domain): Promise<ServiceDomain> => {
          const status = await api.ask<LastStatus>(`/domains/${domain.id}/verification`).catch(() => null)
          const records = (['dkim', 'spf', 'dmarc', 'mx'] as const).flatMap((role): ServiceRecord[] => {
            const record = domain.records?.[role]
            if (!record?.value) return []
            const state = status?.[`${role}_record`]?.status
            return [
              {
                role,
                type: role === 'mx' ? 'MX' : 'TXT',
                name: fullName(record.name, domain.name),
                value: record.value,
                ok: state === undefined || state === 'unknown_record_status' ? null : state === 'valid',
              },
            ]
          })
          return {
            id: domain.id,
            name: domain.name,
            state: domain.status === 'checked' ? 'verified' : ['invalid', 'locked'].includes(domain.status) ? 'failed' : 'pending',
            records,
            returnPath: null,
            score: domain.reputation?.score ?? null,
            detail: domain.last_error || null,
          }
        }),
      ),
    addDomain: async (name) =>
      void (await api.ask('/domains', { json: { domain_name: name, project_id: project.project_id, autoconfig: false } })),
    suppressed: async () => {
      const found: ServiceSuppressed[] = []
      for (const domain of await list()) {
        for (let page = 1; page <= 50; page++) {
          const result = await api.ask<{
            blocklists?: { id: string; email: string; type: string; reason: string; created_at: string; custom: boolean }[]
          }>('/blocklists', { query: { domain_id: domain.id, page, page_size: PAGE } })
          for (const entry of result.blocklists ?? []) {
            found.push({
              id: entry.id,
              address: entry.email,
              reason: entry.custom ? 'manual' : 'bounce',
              at: moment(entry.created_at),
              detail: entry.reason || null,
              scope: domain.name,
            })
          }
          if ((result.blocklists?.length ?? 0) < PAGE) break
        }
      }
      return found
    },
    suppress: async (address) => {
      for (const domain of await list())
        await api.ask('/blocklists', {
          json: { domain_id: domain.id, emails: [address], type: 'mailbox_not_found', reason: 'Relais' },
        })
    },
    unsuppress: async (entry) => void (await api.ask(`/blocklists/${encodeURIComponent(entry.id)}`, { method: 'DELETE' })),
    pull: async (cursor, signal) => {
      const pages = typeof cursor === 'number' ? PAGES : FIRST_PAGES
      const since = typeof cursor === 'number' ? cursor : Date.now() - 7 * DAY
      const events: ServiceEvent[] = []
      let latest = since
      for (let page = 1; page <= pages; page++) {
        signal.throwIfAborted()
        const result = await api.ask<{ emails?: Email[] }>('/emails', {
          query: { ...reach, order_by: 'updated_at_desc', page, page_size: PAGE },
        })
        const emails = result.emails ?? []
        for (const email of emails) {
          const updated = moment(email.updated_at) ?? 0
          latest = Math.max(latest, updated)
          if (updated >= since - 60_000) events.push(...eventsOf(email))
        }
        if (emails.length < PAGE || (moment(emails.at(-1)!.updated_at) ?? 0) < since - 60_000) break
      }
      return { events, cursor: latest }
    },
  }
}
