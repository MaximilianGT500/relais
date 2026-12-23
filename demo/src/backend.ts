import { Hono } from 'hono'
import type { AuditItem, DomainChange, ProbeResult, SesIdentity } from '@shared/types.ts'
import type { DomainOverview, MailboxOverview, RouteOverview, RouteStats, SettingsOverview } from '@shared/views.ts'
import { manageApi } from '../../server/api/manage.ts'
import type { Env } from '../../server/api/common.ts'
import type { Context } from '../../server/context.ts'
import { cloudflareApi, hetznerApi } from '../../server/demo/dns.ts'
import { createKey } from '../../server/demo/mailcow.ts'
import { DemoNetwork } from '../../server/demo/network.ts'
import { Dice } from '../../server/demo/random.ts'
import { DEMO_KEY, DEMO_TOKEN } from '../../server/demo/world.ts'
import { createMailcow, createZones, type DemoIdentity } from '../../server/demo/zones.ts'
import { DnsService } from '../../server/dns/service.ts'
import { checkDomain, checkDomains } from '../../server/sources/jobs-checks.ts'
import { refreshDirectory } from '../../server/sources/jobs-mailcow.ts'
import { MailcowClient } from '../../server/sources/mailcow.ts'
import * as data from './data.ts'
import { createHash } from './shims/crypto.ts'
import { InputError, serve } from './shims/http.ts'
import { refreshIdentities } from './shims/ses.ts'

const HERE = 'https://demo.example'
const REGION = 'eu-central-1'
const NOBODY: RouteStats = { sent: 0, delivered: 0, deferred: 0, bounced: 0, lastAt: null }

type Row = Record<string, any>

function createDb(mailboxes: MailboxOverview, routes: RouteOverview, changes: DomainChange[]) {
  const accounts: Row[] = []
  const edits: Row[] = []
  const counts = (key: 'sent24h' | 'received24h' | 'attacks24h', name: string) =>
    mailboxes.mailboxes.filter((box) => box[key] > 0).map((box) => ({ [name]: box.address, n: box[key], failed: box.failed24h }))
  const unknown = (sql: string) => {
    throw new Error(`In der Demo nicht enthalten: ${sql.slice(0, 60)}`)
  }
  return {
    all(sql: string, params: any[] = []): Row[] {
      if (sql.includes('FROM dns_accounts')) return accounts
      if (sql.includes('FROM dns_edits')) return edits.toReversed().slice(0, params[0])
      if (sql.includes('FROM domain_changes')) return changes.toSorted((a, b) => b.at - a.at)
      if (sql.includes('JOIN deliveries')) return counts('sent24h', 'user')
      if (sql.includes('SELECT rcpt')) return counts('received24h', 'rcpt')
      if (sql.includes('FROM auth_failures')) return counts('attacks24h', 'user')
      return unknown(sql)
    },
    get(sql: string, params: any[] = []): Row | undefined {
      if (sql.includes('FROM dns_accounts')) return accounts.find((row) => row.id === params[0])
      if (sql.includes('FROM dns_edits')) return edits.findLast((row) => row.name === params[0] && row.type === params[1])
      if (sql.includes('FROM deliveries WHERE relay_host = ?'))
        return routes.routes.find((route) => route.host === params[0])?.stats ?? NOBODY
      if (sql.includes('FROM deliveries')) return routes.direct
      return unknown(sql)
    },
    value(sql: string, params: any[] = []) {
      if (sql.startsWith('SELECT count(*) FROM dns_accounts')) return accounts.length
      if (sql.startsWith('SELECT name FROM dns_accounts')) return accounts.find((row) => row.id === params[0])?.name
      return unknown(sql)
    },
    run(sql: string, params: any[] = []) {
      if (sql.startsWith('INSERT INTO dns_accounts')) {
        const [name, config, zones, last_ok_at, provider, created_at] = params
        const id = (accounts.at(-1)?.id ?? 0) + 1
        accounts.push({ id, name, config, zones, last_ok_at, provider, created_at, last_error: null, last_error_at: null })
        return { id, changes: 1 }
      }
      if (sql.startsWith('UPDATE dns_accounts SET name')) {
        const [name, config, zones, last_ok_at, id] = params
        Object.assign(
          accounts.find((row) => row.id === id)!,
          { name, config, zones, last_ok_at },
        )
      } else if (sql.startsWith('DELETE FROM dns_accounts')) {
        accounts.splice(
          accounts.findIndex((row) => row.id === params[0]),
          1,
        )
      } else if (sql.trimStart().startsWith('INSERT INTO dns_edits')) {
        const [at, actor, account, zone, name, type, before, after, ttl_before, ttl, proxied_before, proxied] = params
        const flag = (value: unknown) => (value === null ? null : Number(value))
        edits.push({
          id: edits.length + 1,
          at,
          actor,
          account,
          zone,
          name,
          type,
          before,
          after,
          ttl_before,
          ttl,
          proxied_before: flag(proxied_before),
          proxied: flag(proxied),
        })
      } else if (sql.startsWith('INSERT INTO domain_changes')) {
        const [domain, at, record, before, after] = params
        changes.push({ domain, at, record, before, after })
      } else unknown(sql)
      return { id: 0, changes: 1 }
    },
    tx: <T>(work: () => T) => work(),
  }
}

function createSes(identities: DemoIdentity[], network: DemoNetwork) {
  const view = (identity: DemoIdentity): SesIdentity => {
    const domain = !identity.name.includes('@')
    const good =
      identity.tokens.length > 0 &&
      identity.tokens.every((token) => network.resolve('CNAME', `${token}._domainkey.${identity.name}`).length > 0)
    const status = good ? 'SUCCESS' : 'PENDING'
    return {
      name: identity.name,
      type: domain ? 'DOMAIN' : 'EMAIL_ADDRESS',
      sending: good,
      verified: good,
      status,
      dkim: {
        enabled: domain,
        status: domain ? status : 'NOT_STARTED',
        origin: 'AWS_SES',
        length: domain ? 'RSA_2048_BIT' : null,
        tokens: identity.tokens,
        zone: 'dkim.amazonses.com',
      },
      mailFrom: identity.mailFrom
        ? { domain: identity.mailFrom, status: network.resolve('MX', identity.mailFrom).length > 0 ? 'SUCCESS' : 'PENDING' }
        : null,
      configurationSet: identity.set || null,
    }
  }
  const dice = new Dice(4711)
  return {
    configured: true,
    region: REGION,
    identities: async () => identities.map(view).toSorted((a, b) => a.name.localeCompare(b.name)),
    async addDomain(name: string, mailFrom: string | null) {
      if (identities.some((identity) => identity.name === name)) throw new InputError('Diese Domain gibt es in Amazon SES schon')
      identities.push({ name, tokens: Array.from({ length: 3 }, () => dice.hex(32)), mailFrom: mailFrom ?? '', set: '' })
    },
    async setMailFrom(name: string, mailFrom: string | null) {
      identities.find((identity) => identity.name === name)!.mailFrom = mailFrom ?? ''
    },
    smtpLogin: () => ({ user: 'AKIADEMO7EXAMPLE', password: 'demo-smtp-passwort' }),
  }
}

async function open() {
  const { replies } = await data.snapshot()
  const recorded = <T>(path: string) => structuredClone(replies[path]) as T
  const { settings } = recorded<SettingsOverview>('settings')
  const past = recorded<DomainOverview>('domains')
  const mailcow = createMailcow()
  const { cloudflare, hetzner, elsewhere, identities } = createZones(mailcow, new Dice(815))
  const network = new DemoNetwork([cloudflare, hetzner, elsewhere], mailcow, mailcow.keys['emi.example']!.pubkey, createKey(2048).pubkey)
  const ses = createSes(identities, network)

  const upstream = new Hono()
  upstream.route('/api/v1', mailcow.api())
  upstream.get('/inc/ajax/transport_check.php', (c) =>
    c.html(mailcow.testPage(Number(c.req.query('transport_id')), c.req.query('mail_from') ?? '', c.req.query('mail_rcpt') ?? '')),
  )
  serve(`${HERE}/mailcow`, upstream)
  serve(`${HERE}/cloudflare`, cloudflareApi(cloudflare, DEMO_TOKEN))
  serve(`${HERE}/hetzner`, hetznerApi(hetzner, DEMO_TOKEN))

  const client = new MailcowClient({ url: `${HERE}/mailcow`, apiKey: DEMO_KEY, insecure: false, logInterval: 10 })
  const store = new Map<string, { at: number; data: unknown }>()
  const parts = {
    config: { DEMO: true },
    settings: { get: (group: string) => ({ ...(settings as unknown as Record<string, object>)[group] }) },
    snapshots: {
      get: (key: string) => store.get(key),
      data: (key: string) => store.get(key)?.data ?? null,
      put: (key: string, value: unknown) => void store.set(key, { at: Date.now(), data: value }),
    },
    vault: { seal: (text: string) => text, open: (text: string) => text },
    db: createDb(recorded('mailboxes'), recorded('routes'), past.changes),
    network,
    clients: () => ({ mailcow: client, ses }),
  }
  const ctx = parts as unknown as Context
  Object.assign(parts, { dns: new DnsService(ctx) })

  const spki = createHash('sha256').update(mailcow.keys['emi.example']!.pubkey, 'base64').digest('hex')
  const outcome = await network.probe({ host: 'mail.emi.example', port: 25, greeting: 'smtp', security: 'starttls' })
  ctx.snapshots.put('smtp.fingerprints', { spki, certificate: '' })
  ctx.snapshots.put('probes', [{ id: 'smtp', tls: outcome.tls } as unknown as ProbeResult])
  await refreshDirectory(ctx)
  await refreshIdentities(ctx)
  await ctx.dns.save(null, { provider: 'cloudflare', name: 'Cloudflare', config: { token: DEMO_TOKEN } }, `${HERE}/cloudflare`)
  await ctx.dns.save(null, { provider: 'hetzner', name: 'Hetzner', config: { token: DEMO_TOKEN } }, `${HERE}/hetzner`)
  await checkDomains(ctx)

  const audit: AuditItem[] = []
  const api = new Hono<Env>()
  api.use(async (c, next) => {
    c.set('user', { id: 0, name: 'Demo', role: 'admin', totp: false, session: null })
    await next()
  })
  api.post('/domains/check', async (c) => {
    const { domain } = (await c.req.json()) as { domain?: string }
    await (domain ? checkDomain(ctx, domain) : checkDomains(ctx))
    return c.json({ ok: true })
  })
  api.route(
    '/',
    manageApi(
      ctx,
      (_, action, detail) =>
        void audit.unshift({ id: 100_000 + audit.length, at: Date.now(), actor: 'Demo', action, detail, ip: '203.0.113.7' }),
    ),
  )
  api.onError((error, c) => {
    const status = 'getResponse' in error ? (error as unknown as { status: number }).status : 400
    const issues = (error as { issues?: { message: string }[] }).issues
    return c.json({ error: issues?.[0]?.message ?? error.message }, status as 400)
  })
  return { api, audit, identities: async () => ({ at: Date.now(), data: (ctx.snapshots.data('ses.identities') ?? []) as SesIdentity[] }) }
}

let running: ReturnType<typeof open> | null = null
export const backend = () => (running ??= open())

export const isLive = (path: string) =>
  /^(domains|dns|mailboxes|aliases|routes|assignments)(\/|$)/.test(path) || path.startsWith('ses/domains')
