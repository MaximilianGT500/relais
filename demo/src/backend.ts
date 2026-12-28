import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { ZodError } from 'zod'
import { Problem, textOf } from '@shared/problem.ts'
import type { ServiceType } from '@shared/services.ts'
import { m, unpackText } from '@shared/speech.ts'
import type { AuditItem, DeliveryItem, DomainChange, ProbeResult } from '@shared/types.ts'
import type {
  DomainOverview,
  MailboxOverview,
  RouteOverview,
  RouteStats,
  SendingDetail,
  SendingOverview,
  SettingsOverview,
} from '@shared/views.ts'
import { failure, range, Refused, type Audit, type Env } from '../../server/api/common.ts'
import { manageApi } from '../../server/api/manage.ts'
import { roundtripsWatched } from '../../server/api/queries.ts'
import { roundtripApi } from '../../server/api/roundtrips.ts'
import { sendingApi, sendingDetail, sendingOverview } from '../../server/api/sending.ts'
import type { Context } from '../../server/context.ts'
import { cloudflareApi, hetznerApi } from '../../server/demo/dns.ts'
import { createKey } from '../../server/demo/mailcow.ts'
import { DemoNetwork } from '../../server/demo/network.ts'
import { Dice } from '../../server/demo/random.ts'
import { demoRunner, fillRoundtrips } from '../../server/demo/roundtrips.ts'
import { serviceApis } from '../../server/demo/services.ts'
import { DEMO_KEY, DEMO_TOKEN } from '../../server/demo/world.ts'
import { createMailcow, createZones, SCALEWAY_SELECTOR } from '../../server/demo/zones.ts'
import { DnsService } from '../../server/dns/service.ts'
import { problemsOf } from '../../server/lib/validation.ts'
import { refreshDirectory } from '../../server/mail/directory.ts'
import { MailcowClient } from '../../server/mail/mailcow.ts'
import { Fallbacks } from '../../server/roundtrips/fallbacks.ts'
import { Roundtrips } from '../../server/roundtrips/manager.ts'
import { SendingServices } from '../../server/services/manager.ts'
import { checkDomain, checkDomains } from '../../server/sources/jobs-checks.ts'
import type { Job } from '../../server/sources/scheduler.ts'
import * as data from './data.ts'
import { createHash } from './shims/crypto.ts'
import { serve } from './shims/http.ts'
import { Tables, type Row } from './tables.ts'

const HERE = 'https://demo.example'
const HOME = 'https://relais.emi.example'
const NOBODY: RouteStats = { sent: 0, delivered: 0, deferred: 0, bounced: 0, lastAt: null }
const PARTS = ['account', 'domains', 'suppressed', 'statistics'] as const

function createDb(mailboxes: MailboxOverview, routes: RouteOverview, changes: DomainChange[]) {
  const tables = new Tables({ domain_changes: changes })
  const counts = (key: 'sent24h' | 'received24h' | 'attacks24h', name: string) =>
    mailboxes.mailboxes.filter((box) => box[key] > 0).map((box) => ({ [name]: box.address, n: box[key], failed: box.failed24h }))
  const all = (sql: string, params: any[] = []): Row[] => {
    if (sql.includes('JOIN deliveries')) return counts('sent24h', 'login')
    if (sql.includes('SELECT rcpt')) return counts('received24h', 'rcpt')
    if (sql.includes('FROM auth_failures')) return counts('attacks24h', 'login')
    if (/FROM (stats|deliveries)\b/.test(sql)) {
      if (sql.includes('relay_host = ?')) return [routes.routes.find((route) => route.host === params[0])?.stats ?? NOBODY]
      if (sql.includes('relay_host IS NOT NULL')) return [routes.direct]
      if (sql.includes('opened_at')) return [{ delivered: 0, opened: 0, clicked: 0, complained: 0 }]
      return []
    }
    return tables.select(sql, params) ?? []
  }
  return {
    all: async (sql: string, params?: any[]) => all(sql, params),
    get: async (sql: string, params?: any[]) => all(sql, params)[0],
    value: async (sql: string, params?: any[]) => {
      const [row] = all(sql, params)
      return row && Object.values(row)[0]
    },
    insert: async (table: string, values: Row) => tables.insert(table, values),
    run: async (sql: string, params: any[] = []) => tables.change(sql, params),
    tx: <T>(work: () => Promise<T>) => work(),
  }
}

function createStore() {
  const known = new Map<string, { at: number; data: unknown }>()
  return {
    get: (key: string) => known.get(key),
    data: (key: string) => known.get(key)?.data ?? null,
    keys: (prefix: string) => [...known.keys()].filter((key) => key.startsWith(prefix)),
    put: async (key: string, value: unknown) => void known.set(key, { at: Date.now(), data: value }),
    remove: async (key: string) => void known.delete(key),
  }
}

function createScheduler() {
  const jobs = new Map<string, { job: Job; at: number }>()
  const statusOf = ({ job, at }: { job: Job; at: number }) => {
    const every = job.every()
    return {
      id: job.id,
      enabled: every !== null,
      ok: true,
      lastOkAt: Date.now(),
      lastError: null,
      lastErrorAt: null,
      nextAt: every && at + Math.ceil((Date.now() - at) / every) * every,
    }
  }
  return {
    add: (job: Job) => void jobs.set(job.id, { job, at: Date.now() - 4 * 60_000 }),
    remove: (prefix: string) => [...jobs.keys()].forEach((id) => id.startsWith(prefix) && jobs.delete(id)),
    drop: (id: string) => void jobs.delete(id),
    status: () => [...jobs.values()].map(statusOf),
    trigger: async (id: string) => {
      const found = jobs.get(id)
      if (!found) return null
      if (found.job.every() === null) return statusOf(found)
      const note = await found.job.run(AbortSignal.timeout(60_000))
      jobs.set(id, { ...found, at: Date.now() })
      return { ...statusOf(jobs.get(id)!), note }
    },
  }
}

const refusedBy = (deliveries: DeliveryItem[], type: ServiceType) =>
  deliveries
    .filter((item) => item.via === type && item.status === 'bounced' && item.category === 'mailbox_unknown')
    .map((item) => ({ address: item.rcpt, at: item.at }))

async function open() {
  const [{ replies, shared }, deliveries] = await Promise.all([data.snapshot(), data.deliveries()])
  const recorded = <T>(path: string) => structuredClone({ ...shared[path.split('?')[0]!], ...(replies[path] as object) }) as T
  const { settings } = recorded<SettingsOverview>('settings')
  Object.assign(settings.general, { publicUrl: HOME })
  const past = recorded<DomainOverview>('domains')
  const sending = recorded<SendingOverview>('sending?range=24h')
  const mailcow = createMailcow()
  const { cloudflare, hetzner, elsewhere, identities, serviceKeys } = createZones(mailcow, new Dice(815))
  const network = new DemoNetwork([cloudflare, hetzner, elsewhere], mailcow, mailcow.keys['emi.example']!.pubkey, createKey(2048).pubkey)

  const upstream = new Hono()
  upstream.route('/api/v1', mailcow.api())
  upstream.get('/inc/ajax/transport_check.php', (c) =>
    c.html(mailcow.testPage(Number(c.req.query('transport_id')), c.req.query('mail_from') ?? '', c.req.query('mail_rcpt') ?? '')),
  )
  serve(`${HERE}/mailcow`, upstream)
  serve(`${HERE}/cloudflare`, cloudflareApi(cloudflare, DEMO_TOKEN))
  serve(`${HERE}/hetzner`, hetznerApi(hetzner, DEMO_TOKEN))
  serve(
    `${HERE}/services`,
    serviceApis({
      identities,
      serviceKeys,
      resolves: (type, name) => network.resolve(type, name).length > 0,
      dice: new Dice(4711),
      sent: (type) => sending.items.find(({ item }) => item.type === type)?.stats.sent ?? 0,
      refused: (type) => refusedBy(deliveries, type),
    }),
  )

  const client = new MailcowClient({ url: `${HERE}/mailcow`, apiKey: DEMO_KEY, insecure: false, logInterval: 10 })
  const cursors = new Map<string, unknown>()
  for (const { item } of sending.items) cursors.set(`service.${item.id}.event`, item.lastEventAt)
  const parts = {
    config: { DEMO: true },
    settings: { get: (group: string) => ({ ...(settings as unknown as Record<string, object>)[group] }) },
    snapshots: createStore(),
    cursors: {
      get: (key: string) => cursors.get(key) ?? null,
      set: async (key: string, value: unknown) => void cursors.set(key, value),
      remove: async (key: string) => void cursors.delete(key),
    },
    gauges: { record: async () => {}, series: async () => [] },
    vault: { seal: (text: string) => text, open: (text: string) => text },
    db: createDb(recorded('mailboxes'), recorded('routes'), past.changes),
    scheduler: createScheduler(),
    network,
    clients: () => ({ mail: client }),
  }
  const ctx = parts as unknown as Context
  Object.assign(parts, {
    dns: new DnsService(ctx),
    services: new SendingServices(ctx),
    roundtrips: new Roundtrips(ctx, demoRunner()),
    fallbacks: new Fallbacks(ctx),
  })

  const spki = createHash('sha256').update(mailcow.keys['emi.example']!.pubkey, 'base64').digest('hex')
  const outcome = await network.probe({ host: 'mail.emi.example', port: 25, greeting: 'smtp', security: 'starttls' })
  await ctx.snapshots.put('smtp.fingerprints', { spki, certificate: '' })
  await ctx.snapshots.put('probes', [{ id: 'smtp', tls: outcome.tls } as unknown as ProbeResult])
  await refreshDirectory(ctx)
  const access: Partial<Record<ServiceType, Record<string, string>>> = {
    ses: {
      region: 'eu-central-1',
      accessKeyId: 'demo',
      secretAccessKey: 'demo',
      events: 'webhook',
      topics: 'demo',
      endpoint: `${HERE}/services`,
    },
    brevo: { apiKey: 'demo', connected: '1', endpoint: `${HERE}/services/brevo` },
    scaleway: { secretKey: 'demo', projectId: SCALEWAY_SELECTOR, endpoint: `${HERE}/services/scaleway` },
  }
  for (const { item } of sending.items)
    await ctx.services.add({ type: item.type, name: item.name, enabled: true, config: access[item.type]! })
  for (const { id } of ctx.services.active()) for (const part of PARTS) await ctx.services.refresh(id, part)
  await ctx.dns.save(null, { provider: 'cloudflare', name: 'Cloudflare', config: { token: DEMO_TOKEN } }, `${HERE}/cloudflare`)
  await ctx.dns.save(null, { provider: 'hetzner', name: 'Hetzner', config: { token: DEMO_TOKEN } }, `${HERE}/hetzner`)
  await checkDomains(ctx)
  await fillRoundtrips(ctx, Date.now())

  const log: AuditItem[] = []
  const audit: Audit = async (_, action, detail) =>
    void log.unshift({ id: 100_000 + log.length, at: Date.now(), actor: 'Demo', action, detail, ip: '203.0.113.7' })
  const api = new Hono<Env>()
  api.use(async (c, next) => {
    c.set('user', { id: 0, name: 'Demo', role: 'admin', totp: false, language: null, session: null })
    await next()
  })
  api.post('/domains/check', async (c) => {
    const { domain } = (await c.req.json()) as { domain?: string }
    await (domain ? checkDomain(ctx, domain) : checkDomains(ctx))
    return c.json({ ok: true })
  })
  api.get('/sending', async (c) => {
    const [live, before] = [await sendingOverview(ctx, range(c), true), recorded<SendingOverview>(`sending?range=${range(c)}`)]
    const items = live.items.map((entry) => {
      const old = before.items.find(({ item }) => item.id === entry.item.id)
      return old ? { ...entry, stats: old.stats, series: old.series } : entry
    })
    return c.json({ ...live, items })
  })
  api.get('/sending/:id', async (c) => {
    const id = Number(c.req.param('id'))
    const live = await sendingDetail(ctx, id, range(c), true)
    const { series, engagement, bounceRate, complaintRate, statistics } = recorded<SendingDetail>(`sending/${id}?range=${range(c)}`)
    return c.json(series ? { ...live, series, engagement, bounceRate, complaintRate, statistics } : live)
  })
  api.route('/', sendingApi(ctx, audit))
  api.route('/', manageApi(ctx, audit))
  api.route('/', roundtripApi(ctx, audit))
  api.onError((error, c) => {
    if (error instanceof ZodError) return c.json(failure(problemsOf(error)[0]?.text ?? m`Ungültige Eingabe`), 400)
    if (error instanceof Refused) return c.json(failure(error.text), error.status)
    if (error instanceof HTTPException) return c.json({ error: error.message }, error.status)
    return c.json(failure(textOf(error)), error instanceof Problem ? 400 : 502)
  })
  const history = async () => {
    const own = await ctx.db.all<AuditItem & { action: string; detail: string }>('SELECT * FROM audit')
    const told = own.map((entry) => ({ ...entry, action: unpackText(entry.action), detail: unpackText(entry.detail) }))
    return [...log, ...told].sort((a, b) => b.at - a.at)
  }
  return { api, ctx, history, watched: () => roundtripsWatched(ctx) }
}

let running: ReturnType<typeof open> | null = null
export const backend = () => (running ??= open())

export const isLive = (path: string) => /^(domains|dns|mailboxes|aliases|routes|assignments|roundtrips|sending)(\/|$)/.test(path)
