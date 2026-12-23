import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import type { HistoryRow } from '../ingest/rspamd.ts'
import type { RawLog } from '../parsers/postfix.ts'
import { cloudflareApi, hetznerApi, type ZoneStore } from './dns.ts'
import type { DemoMailcow } from './mailcow.ts'
import type { Simulation } from './simulation.ts'
import { CONTAINERS, DEMO_KEY, DEMO_TOKEN, HAM_SYMBOLS, SPAM_SYMBOLS } from './world.ts'
import type { DemoIdentity } from './zones.ts'

export const DEMO_PASSWORD = 'demo-passwort'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const LIMIT = 9999

type LogName = 'postfix' | 'dovecot' | 'netfilter'

export interface DemoStores {
  mailcow: DemoMailcow
  cloudflare: ZoneStore
  hetzner: ZoneStore
  identities: DemoIdentity[]
  resolves: (type: 'CNAME' | 'MX' | 'TXT', name: string) => boolean
}

export class DemoUpstream {
  readonly #sim: Simulation
  readonly #stores: DemoStores
  readonly #logs: Record<LogName, RawLog[]> = { postfix: [], dovecot: [], netfilter: [] }
  readonly #started = Date.now() - 11 * DAY - 4 * HOUR
  #history: HistoryRow[] = []
  #suppressed: { EmailAddress: string; Reason: string; LastUpdateTime: number }[] = []
  #scanned = { total: 0, actions: {} as Record<string, number> }
  #sent = 0
  #bans: { network: string; until: number }[] = []
  #server: Server | null = null

  constructor(sim: Simulation, stores: DemoStores) {
    this.#sim = sim
    this.#stores = stores
    const { dice } = sim
    this.#suppressed = Array.from({ length: 37 }, () => ({
      EmailAddress: `${dice.pick(['emi', 'emily', 'mia', 'lea'])}.${dice.hex(3)}@${dice.pick(['familie-berg', 'bergpost', 'kleinstadt', 'quellort'])}.example`,
      Reason: dice.chance(0.12) ? 'COMPLAINT' : 'BOUNCE',
      LastUpdateTime: (Date.now() - dice.next() * 90 * DAY) / 1000,
    }))
    this.#bans = Array.from({ length: 6 }, (_, index) => ({
      network: `198.51.100.${200 + index}/32`,
      until: Date.now() + dice.int(4, 28) * 60_000,
    }))
  }

  push(logs: Partial<Record<LogName, RawLog[]>>, scans: HistoryRow[]) {
    for (const [name, lines] of Object.entries(logs) as [LogName, RawLog[]][]) {
      this.#logs[name] = [...lines.toReversed(), ...this.#logs[name]].slice(0, LIMIT)
    }
    this.#history = [...scans.toReversed(), ...this.#history].slice(0, 1000)
    for (const scan of scans) {
      this.#scanned.total++
      this.#scanned.actions[scan.action] = (this.#scanned.actions[scan.action] ?? 0) + 1
    }
  }

  setSent(count: number) {
    this.#sent = count
  }

  async listen(): Promise<string> {
    const app = this.#build()
    return new Promise((resolve) => {
      this.#server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 }, (info: AddressInfo) =>
        resolve(`http://127.0.0.1:${info.port}`),
      ) as Server
    })
  }

  close() {
    this.#server?.closeAllConnections()
    this.#server?.close()
  }

  #build() {
    const app = new Hono()
    app.route('/api/v1', this.#mailcow())
    app.route('/api/v1', this.#stores.mailcow.api())
    app.get('/inc/ajax/transport_check.php', (c) =>
      c.html(
        this.#stores.mailcow.testPage(Number(c.req.query('transport_id')), c.req.query('mail_from') ?? '', c.req.query('mail_rcpt') ?? ''),
      ),
    )
    app.route('/cloudflare', cloudflareApi(this.#stores.cloudflare, DEMO_TOKEN))
    app.route('/hetzner', hetznerApi(this.#stores.hetzner, DEMO_TOKEN))
    app.route('/rspamd', this.#rspamd())
    app.route('/v2/email', this.#ses())
    app.post('/', async (c) => {
      const target = c.req.header('x-amz-target') ?? ''
      if (target.endsWith('GetMetricData')) {
        const at = Math.floor(Date.now() / HOUR) * 3600
        return c.json(
          {
            MetricDataResults: [
              { Id: 'bounce', Label: 'bounce', Timestamps: [at], Values: [0.0142], StatusCode: 'Complete' },
              { Id: 'complaint', Label: 'complaint', Timestamps: [at], Values: [0.00041], StatusCode: 'Complete' },
            ],
          },
          200,
          { 'content-type': 'application/x-amz-json-1.0' },
        )
      }
      return c.body(this.#statistics(), 200, { 'content-type': 'text/xml' })
    })
    return app
  }

  #statistics(): string {
    const { dice } = this.#sim
    const points: string[] = []
    const now = Math.floor(Date.now() / (15 * 60_000)) * 15 * 60_000
    for (let at = now - 14 * DAY; at <= now; at += 15 * 60_000) {
      const hour = new Date(at).getHours()
      const attempts = dice.poisson(hour >= 8 && hour <= 20 ? 3.2 : 0.7)
      const bounces = dice.chance(attempts * 0.013) ? 1 : 0
      points.push(
        `<member><Timestamp>${new Date(at).toISOString()}</Timestamp><DeliveryAttempts>${attempts}</DeliveryAttempts><Bounces>${bounces}</Bounces><Complaints>0</Complaints><Rejects>0</Rejects></member>`,
      )
    }
    return `<GetSendStatisticsResponse xmlns="http://ses.amazonaws.com/doc/2010-12-01/"><GetSendStatisticsResult><SendDataPoints>${points.join('')}</SendDataPoints></GetSendStatisticsResult><ResponseMetadata><RequestId>demo</RequestId></ResponseMetadata></GetSendStatisticsResponse>`
  }

  #mailcow() {
    const app = new Hono()
    const done = [{ type: 'success', log: ['demo'], msg: 'queue_command_success' }]
    app.use(async (c, next) => {
      if (c.req.header('x-api-key') !== DEMO_KEY) return c.json({ type: 'error', msg: 'authentication failed' }, 401)
      await next()
    })
    app.get('/get/logs/:service/:count', (c) => {
      const count = Number(c.req.param('count')) || 100
      const service = c.req.param('service')
      const lines = this.#logs[service as LogName]
      if (!lines || lines.length === 0) return c.json({})
      return c.json(
        lines.slice(0, count).map((line) => ({
          time: String(Math.floor(line.time / 1000)),
          priority: line.priority,
          program: line.program,
          message: line.message,
        })),
      )
    })
    app.get('/get/logs/:service', (c) => c.json({}, c.req.param('service') === 'rspamd-stats' ? 200 : 404))
    app.get('/get/status/version', (c) => c.json({ version: '2026-12' }))
    app.get('/get/status/vmail', (c) => c.json({ type: 'info', disk: '/dev/sda1', used: '131G', total: '206G', used_percent: '64%' }))
    app.get('/get/status/host', (c) =>
      c.json({
        cpu: { cores: 6, usage: Math.round(this.#sim.dice.between(6, 24) * 10) / 10 },
        memory: { total: 12_582_912_000, usage: Math.round(this.#sim.dice.between(52, 58) * 10) / 10, swap: [0, 0, 0, 0, 0, 0] },
        uptime: (Date.now() - this.#started) / 1000,
        system_time: new Date().toLocaleString('de-DE'),
        architecture: 'x86_64',
      }),
    )
    app.get('/get/status/containers', (c) =>
      c.json(
        Object.fromEntries(
          CONTAINERS.map(([name, image], index) => [
            `${name}-mailcow`,
            {
              type: 'info',
              container: `${name}-mailcow`,
              state: 'running',
              started_at: new Date(this.#started + index * 2400).toISOString(),
              image,
            },
          ]),
        ),
      ),
    )
    app.get('/get/mailq/all', (c) => c.json(this.#sim.queue()))
    app.post('/edit/mailq', async (c) => {
      const body = (await c.req.json()) as { items?: string[]; attr: { action: string } }
      if (body.attr.action === 'flush') this.#sim.retry('all')
      if (body.attr.action === 'deliver') this.#sim.retry(body.items ?? [])
      return c.json(done)
    })
    app.post('/delete/mailq', async (c) => {
      this.#sim.dropQueue((await c.req.json()) as string[])
      return c.json(done)
    })
    app.get('/get/quarantine/all', (c) => c.json(this.#sim.quarantine()))
    const quarantine = async (ids: unknown) => this.#sim.dropQuarantine((ids as string[]).map(Number))
    app.post('/edit/qitem', async (c) => {
      await quarantine(((await c.req.json()) as { items: string[] }).items)
      return c.json([{ type: 'success', log: ['quarantine'], msg: ['item_released'] }])
    })
    app.post('/delete/qitem', async (c) => {
      await quarantine(await c.req.json())
      return c.json([{ type: 'success', log: ['quarantine'], msg: ['item_deleted'] }])
    })
    app.get('/get/fail2ban', (c) => {
      const now = Date.now()
      this.#bans = this.#bans.filter((ban) => ban.until > now)
      for (let host = 200; this.#bans.length < 5; host++) {
        const network = `198.51.100.${host}/32`
        if (!this.#bans.some((ban) => ban.network === network))
          this.#bans.push({ network, until: now + this.#sim.dice.int(8, 30) * 60_000 })
      }
      return c.json({
        ban_time: 1800,
        max_attempts: 10,
        retry_window: 600,
        active_bans: this.#bans.map((ban) => {
          const left = Math.floor((ban.until - now) / 1000)
          return {
            queued_for_unban: 0,
            network: ban.network,
            ip: ban.network.split('/')[0],
            banned_until: `00h ${String(Math.floor(left / 60)).padStart(2, '0')}m ${String(left % 60).padStart(2, '0')}s`,
          }
        }),
        perm_bans: [{ network: '192.0.2.250/32', ip: '192.0.2.250' }],
      })
    })
    app.post('/edit/fail2ban', async (c) => {
      const body = (await c.req.json()) as { items: string[] }
      this.#bans = this.#bans.filter((ban) => !body.items.includes(ban.network))
      return c.json([{ type: 'success', log: ['fail2ban'], msg: 'f2b_modified' }])
    })
    return app
  }

  #rspamd() {
    const app = new Hono()
    app.use(async (c, next) => {
      if (c.req.header('password') !== DEMO_PASSWORD) return c.json({ error: 'Unauthorized' }, 401)
      await next()
    })
    app.get('/history', (c) => c.json({ version: 2, rows: this.#history.slice(0, Number(c.req.query('to')) || 200) }))
    app.get('/actions', (c) =>
      c.json([
        { action: 'greylist', value: 7 },
        { action: 'add header', value: 8 },
        { action: 'reject', value: 15 },
        { action: 'no action', value: null },
      ]),
    )
    app.get('/symbols', (c) => {
      const groups = Map.groupBy([...HAM_SYMBOLS, ...SPAM_SYMBOLS], (symbol) => symbol.group)
      return c.json(
        [...groups].map(([group, rules]) => ({
          group,
          rules: rules.map((rule) => ({
            symbol: rule.name,
            weight: rule.weight,
            description: rule.description,
            frequency: 0.1,
            frequency_stddev: 0,
            time: 0.4,
          })),
        })),
      )
    })
    app.get('/errors', (c) => {
      const now = Date.now() / 1000
      return c.json([
        {
          ts: now - 4100,
          pid: 41,
          type: 'normal',
          id: '9b1c04',
          module: 'rspamd_redis',
          message: 'got error timeout while connecting to redis, retransmits left: 1',
        },
        {
          ts: now - 9300,
          pid: 38,
          type: 'controller',
          id: 'e77a21',
          module: 'dkim',
          message: 'cannot load dkim key for domain example.net selector dkim: No such file or directory',
        },
        {
          ts: now - 18_400,
          pid: 41,
          type: 'normal',
          id: '52fd90',
          module: 'rbl',
          message: 'error looking up 7.100.51.198.b.barracudacentral.org: request timed out',
        },
      ])
    })
    app.get('/stat', (c) =>
      c.json({
        version: '4.3.2',
        config_id: 'demo',
        uptime: Math.floor((Date.now() - this.#started) / 1000),
        read_only: false,
        scanned: this.#scanned.total,
        learned: 1284,
        actions: this.#scanned.actions,
        scan_times: Array.from({ length: 31 }, () => this.#sim.dice.between(0.12, 0.6)),
        spam_count: (this.#scanned.actions.reject ?? 0) + (this.#scanned.actions['add header'] ?? 0),
        ham_count: this.#scanned.actions['no action'] ?? 0,
        connections: this.#scanned.total,
        control_connections: 210,
        bytes_allocated: 61_429_552,
        total_learns: 1284,
        statfiles: [
          { revision: 412, users: 9, used: 0, total: 0, size: 0, symbol: 'BAYES_SPAM', type: 'redis', languages: 0 },
          { revision: 872, users: 9, used: 0, total: 0, size: 0, symbol: 'BAYES_HAM', type: 'redis', languages: 0 },
        ],
        fuzzy_hashes: { local: 318, mailcow: 1_204_113 },
      }),
    )
    return app
  }

  #ses() {
    const app = new Hono()
    app.get('/account', (c) =>
      c.json({
        DedicatedIpAutoWarmupEnabled: false,
        EnforcementStatus: 'HEALTHY',
        ProductionAccessEnabled: true,
        SendQuota: { Max24HourSend: 50_000, MaxSendRate: 14, SentLast24Hours: this.#sent },
        SendingEnabled: true,
        SuppressionAttributes: { SuppressedReasons: ['BOUNCE', 'COMPLAINT'] },
        VdmAttributes: { VdmEnabled: 'DISABLED' },
      }),
    )
    const { identities, resolves } = this.#stores
    const published = (identity: DemoIdentity) =>
      identity.tokens.length > 0 && identity.tokens.every((token) => resolves('CNAME', `${token}._domainkey.${identity.name}`))
    const listing = () => ({
      EmailIdentities: identities.map((identity) => ({
        IdentityType: identity.name.includes('@') ? 'EMAIL_ADDRESS' : 'DOMAIN',
        IdentityName: identity.name,
        SendingEnabled: published(identity),
        VerificationStatus: published(identity) ? 'SUCCESS' : 'PENDING',
      })),
    })
    const detail = (identity: DemoIdentity) => {
      const domain = !identity.name.includes('@')
      const status = published(identity) ? 'SUCCESS' : 'PENDING'
      return {
        IdentityType: domain ? 'DOMAIN' : 'EMAIL_ADDRESS',
        VerifiedForSendingStatus: status === 'SUCCESS',
        VerificationStatus: status,
        DkimAttributes: {
          SigningEnabled: domain,
          Status: domain ? status : 'NOT_STARTED',
          SigningAttributesOrigin: 'AWS_SES',
          SigningHostedZone: 'dkim.amazonses.com',
          CurrentSigningKeyLength: domain ? 'RSA_2048_BIT' : undefined,
          Tokens: identity.tokens,
        },
        MailFromAttributes: identity.mailFrom
          ? {
              MailFromDomain: identity.mailFrom,
              MailFromDomainStatus: resolves('MX', identity.mailFrom) ? 'SUCCESS' : 'PENDING',
              BehaviorOnMxFailure: 'USE_DEFAULT_VALUE',
            }
          : {},
        ConfigurationSetName: identity.set || undefined,
      }
    }
    const missing = { __type: 'NotFoundException', message: 'Email identity does not exist.' }
    app.post('/list-identities', (c) => c.json(listing()))
    app.get('/identities', (c) => c.json(listing()))
    app.post('/identities', async (c) => {
      const { EmailIdentity: name } = (await c.req.json()) as { EmailIdentity: string }
      if (identities.some((identity) => identity.name === name))
        return c.json({ __type: 'AlreadyExistsException', message: 'exists' }, 400, { 'x-amzn-errortype': 'AlreadyExistsException' })
      const created = { name, tokens: Array.from({ length: 3 }, () => this.#sim.dice.hex(32)), mailFrom: '', set: '' }
      identities.push(created)
      return c.json(detail(created))
    })
    app.put('/identities/:name/mail-from', async (c) => {
      const identity = identities.find((entry) => entry.name === c.req.param('name'))
      if (!identity) return c.json(missing, 404)
      identity.mailFrom = ((await c.req.json()) as { MailFromDomain?: string }).MailFromDomain ?? ''
      return c.json({})
    })
    app.get('/identities/:name', (c) => {
      const identity = identities.find((entry) => entry.name === c.req.param('name'))
      return identity ? c.json(detail(identity)) : c.json(missing, 404)
    })
    app.get('/configuration-sets', (c) => c.json({ ConfigurationSets: ['lea-shop'] }))
    app.post('/list-configuration-sets', (c) => c.json({ ConfigurationSets: ['lea-shop'] }))
    app.get('/configuration-sets/:name/event-destinations', (c) =>
      c.json({
        EventDestinations: [
          {
            Name: 'relais',
            Enabled: true,
            MatchingEventTypes: ['SEND', 'DELIVERY', 'BOUNCE', 'COMPLAINT', 'DELIVERY_DELAY', 'REJECT', 'OPEN', 'CLICK'],
            SnsDestination: { TopicArn: 'arn:aws:sns:eu-central-1:000000000000:relais' },
          },
        ],
      }),
    )
    app.get('/suppression/addresses', (c) => c.json({ SuppressedDestinationSummaries: this.#suppressed }))
    app.put('/suppression/addresses', async (c) => {
      const body = (await c.req.json()) as { EmailAddress: string; Reason: string }
      this.#suppressed.unshift({ ...body, LastUpdateTime: Date.now() / 1000 })
      return c.json({})
    })
    app.delete('/suppression/addresses/:address', (c) => {
      this.#suppressed = this.#suppressed.filter((entry) => entry.EmailAddress !== c.req.param('address'))
      return c.json({})
    })
    return app
  }
}
