import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import type { ServiceType } from '../../shared/services.ts'
import type { HistoryRow } from '../ingest/rspamd.ts'
import type { ServiceEvent } from '../services/driver.ts'
import type { RawLog } from '../parsers/postfix.ts'
import { cloudflareApi, hetznerApi, type ZoneStore } from './dns.ts'
import type { DemoMailcow } from './mailcow.ts'
import type { Simulation } from './simulation.ts'
import { serviceApis, type ServiceWorld } from './services.ts'
import { CONTAINERS, DEMO_KEY, DEMO_TOKEN, HAM_SYMBOLS, SPAM_SYMBOLS } from './world.ts'

export const DEMO_PASSWORD = 'demo-passwort'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const LIMIT = 9999

type LogName = 'postfix' | 'dovecot' | 'netfilter'

export interface DemoStores extends Pick<ServiceWorld, 'identities' | 'serviceKeys' | 'resolves'> {
  mailcow: DemoMailcow
  cloudflare: ZoneStore
  hetzner: ZoneStore
}

export class DemoUpstream {
  readonly #sim: Simulation
  readonly #stores: DemoStores
  readonly #logs: Record<LogName, RawLog[]> = { postfix: [], dovecot: [], netfilter: [] }
  readonly #started = Date.now() - 11 * DAY - 4 * HOUR
  #history: HistoryRow[] = []
  #scanned = { total: 0, actions: {} as Record<string, number> }
  #sent: Partial<Record<ServiceType, number>> = {}
  readonly #refused: Partial<Record<ServiceType, { address: string; at: number }[]>> = {}
  #bans: { network: string; until: number }[] = []
  #server: Server | null = null

  constructor(sim: Simulation, stores: DemoStores) {
    this.#sim = sim
    this.#stores = stores
    const { dice } = sim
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

  learn(type: ServiceType, events: ServiceEvent[]) {
    for (const { kind, failure, category, rcpt, at } of events)
      if (kind === 'bounced' && rcpt && (failure === 'hard' || category === 'mailbox_unknown'))
        (this.#refused[type] ??= []).push({ address: rcpt, at })
  }

  setSent(counts: Partial<Record<ServiceType, number>>) {
    this.#sent = counts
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
    app.route(
      '/',
      serviceApis({
        ...this.#stores,
        dice: this.#sim.dice,
        sent: (type) => this.#sent[type] ?? 0,
        refused: (type) => this.#refused[type] ?? [],
      }),
    )
    return app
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
}
