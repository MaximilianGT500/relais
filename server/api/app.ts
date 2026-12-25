import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getConnInfo } from '@hono/node-server/conninfo'
import { serveStatic } from '@hono/node-server/serve-static'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { compress } from 'hono/compress'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { HTTPException } from 'hono/http-exception'
import { secureHeaders } from 'hono/secure-headers'
import { streamSSE } from 'hono/streaming'
import { ZodError, z } from 'zod'
import { Problem } from '../../shared/problem.ts'
import { isChannelType, CHANNELS } from '../alerts/channels.ts'
import { toIncident, type AlertEngine } from '../alerts/engine.ts'
import type { Context } from '../context.ts'
import { storeReport } from '../ingest/reports.ts'
import { plural } from '../lib/format.ts'
import { InputError, describeError } from '../lib/http.ts'
import { logger } from '../lib/log.ts'
import { speechOf } from '../lib/speech.ts'
import { problemsOf } from '../lib/validation.ts'
import { readReports } from '../parsers/reports.ts'
import { isSettingsGroup } from '../settings.ts'
import { checkBlocklists, checkDomain, checkDomains, dropService, runProbes } from '../sources/jobs-checks.ts'
import { ownDomains, serverInfo } from '../mail/directory.ts'
import { receiveStalwart } from '../mail/jobs-stalwart.ts'
import { refreshBans, refreshQuarantine, refreshQueue } from '../mail/jobs.ts'
import type { QuarantineAction, QueueAction } from '../mail/types.ts'
import { HookRefused } from '../services/driver.ts'
import { sendingApi } from './sending.ts'
import type { SettingsGroup } from '../../shared/settings.ts'
import { isLanguage, LANGUAGE_IDS, m, unpackText, type Text } from '../../shared/speech.ts'
import type { AuditItem, SessionInfo } from '../../shared/types.ts'
import type { Badges } from '../../shared/views.ts'
import type { Accounts, Principal } from './auth.ts'
import { body, type Env, failure, range, Refused, type Request } from './common.ts'
import { manageApi } from './manage.ts'
import { prometheus } from './metrics.ts'
import * as query from './queries.ts'
import { recipientDetail, recipientOverview } from './recipients.ts'

const log = logger('api')
const COOKIE = 'relais_session'

const QUEUE_ACTIONS: Record<QueueAction, string> = {
  deliver: m`erneut zugestellt`,
  hold: m`angehalten`,
  unhold: 'fortgesetzt',
  delete: m`gelöscht`,
  flush: m`alles erneut zugestellt`,
}
const QUARANTINE_ACTIONS: Record<QuarantineAction, string> = {
  release: m`zugestellt`,
  learnham: m`als erwünscht gelernt`,
  learnspam: m`als Spam gelernt`,
  delete: m`gelöscht`,
}
const SETTINGS_TITLES: Record<SettingsGroup, string> = {
  general: m`Adresse und Sprache`,
  mailcow: 'Mailcow',
  stalwart: 'Stalwart',
  rspamd: 'Rspamd',
  checks: m`DNS und Blocklisten`,
  reports: m`DMARC-Postfach`,
  roundtrip: m`Testnachricht`,
  privacy: m`Daten und Speicher`,
  digest: m`Tagesbericht`,
}

const name = z
  .string()
  .trim()
  .min(2, m`Name ist zu kurz`)
  .max(60, m`Name ist zu lang`)
const password = z
  .string()
  .min(10, m`Das Passwort braucht mindestens 10 Zeichen`)
  .max(200, m`Das Passwort ist zu lang`)
const list = (value: string | undefined) => (value ? value.split(',').filter(Boolean) : undefined)

function clientIp(c: Request, trustProxy: boolean): string | null {
  if (trustProxy) {
    const forwarded = c.req.header('x-forwarded-for')?.split(',').at(-1)?.trim()
    if (forwarded) return forwarded
  }
  try {
    return getConnInfo(c).remote.address?.replace(/^::ffff:/, '') ?? null
  } catch {
    return null
  }
}

export function createApp(ctx: Context, accounts: Accounts, alerts: AlertEngine, version: string) {
  const app = new Hono<Env>()
  const { db, config } = ctx
  const ipOf = (c: Request) => clientIp(c, config.TRUST_PROXY)
  const isSecure = (c: Request) => c.req.url.startsWith('https:') || (config.TRUST_PROXY && c.req.header('x-forwarded-proto') === 'https')
  const audit = (c: Request, action: Text, detail: Text) => accounts.audit(c.get('user').name, action, detail, ipOf(c))

  app.onError((error, c) => {
    if (error instanceof ZodError) return c.json(failure(problemsOf(error)[0]?.text ?? m`Ungültige Eingabe`), 400)
    if (error instanceof InputError) return c.json(failure(error.text), 400)
    if (error instanceof Refused) return c.json(failure(error.text), error.status)
    if (error instanceof HTTPException) return c.json({ error: error.message || m`Anfrage abgelehnt` }, error.status)
    log.error(`${c.req.method} ${c.req.path}`, error)
    return c.json(failure(describeError(error)), 502)
  })

  app.use(
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:'],
        fontSrc: ["'self'"],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        frameAncestors: ["'none'"],
        formAction: ["'self'"],
      },
      crossOriginEmbedderPolicy: false,
      strictTransportSecurity: false,
      xFrameOptions: 'DENY',
      referrerPolicy: 'no-referrer',
      permissionsPolicy: { camera: [], microphone: [], geolocation: [] },
    }),
  )

  app.get('/healthz', (c) => c.json({ ok: true }))

  app.post('/hooks/:type/:token', bodyLimit({ maxSize: 4 * 1024 * 1024 }), async (c) => {
    const request = {
      body: await c.req.text(),
      headers: Object.fromEntries([...c.req.raw.headers].map(([key, value]) => [key.toLowerCase(), value])),
      now: Date.now(),
    }
    try {
      const { type, token } = c.req.param()
      const known = type === 'stalwart' ? await receiveStalwart(ctx, token, request) : await ctx.services.receive(type, token, request)
      return known ? c.json({ ok: true }) : c.json({ error: m`Nicht gefunden` }, 404)
    } catch (error) {
      if (!(error instanceof HookRefused)) throw error
      log.warn(m`Rückmeldung abgelehnt`, error)
      return c.json(failure(error.text), 403)
    }
  })

  app.get('/metrics', async (c) => {
    const token = c.req.header('authorization')?.replace(/^Bearer\s+/i, '')
    if (!token || !(await accounts.checkToken(token))) return c.text('Missing or invalid token\n', 401)
    return c.text(await prometheus(ctx), 200, { 'content-type': 'text/plain; version=0.0.4; charset=utf-8' })
  })

  const api = new Hono<Env>()

  api.use(async (c, next) => {
    c.header('cache-control', 'no-store')
    if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
      const site = c.req.header('sec-fetch-site')
      const origin = c.req.header('origin')
      const host = (config.TRUST_PROXY && c.req.header('x-forwarded-host')) || c.req.header('host')
      const foreign = site
        ? !['same-origin', 'none'].includes(site)
        : origin !== undefined && (!URL.canParse(origin) || new URL(origin).host !== host)
      if (foreign && !c.req.header('authorization')) throw new HTTPException(403, { message: m`Anfrage kommt von einer fremden Seite` })
    }
    await next()
  })

  const current = async (c: Request): Promise<Principal | null> => {
    if (config.DEMO) return { id: 0, name: 'Demo', role: 'admin', totp: false, language: null, session: null }
    const bearer = c.req.header('authorization')?.replace(/^Bearer\s+/i, '')
    if (bearer) return accounts.checkToken(bearer)
    const token = getCookie(c, COOKIE)
    return token ? accounts.resolve(token) : null
  }

  const grant = (c: Request, session: string) =>
    setCookie(c, COOKIE, session, { httpOnly: true, sameSite: 'Strict', secure: isSecure(c), path: '/', maxAge: 30 * 86_400 })

  api.use(compress({ contentTypeFilter: /^application\/json/ }))

  api.get('/session', async (c) => {
    const user = await current(c)
    const state = user ? 'ready' : (await accounts.isEmpty()) ? 'setup' : 'login'
    return c.json({
      state,
      user: user && user.id >= 0 ? { id: user.id, name: user.name, role: user.role, totp: user.totp, language: user.language } : null,
      language: ctx.settings.get('general').language,
      demo: config.DEMO,
      home: null,
      version,
    } satisfies SessionInfo)
  })

  api.post('/setup', async (c) => {
    const input = await body(c, z.object({ code: z.string().max(40), name, password }))
    const result = await accounts.setup(input.code, input.name, input.password)
    if ('error' in result) return c.json(failure(result.error), 400)
    grant(c, result.session)
    await accounts.audit(input.name, m`Eingerichtet`, m`Erster Zugang angelegt`, ipOf(c))
    return c.json({ ok: true })
  })

  api.post('/login', async (c) => {
    const input = await body(
      c,
      z.object({ name: z.string().max(100), password: z.string().max(400), code: z.string().max(12).default('') }),
    )
    const result = await accounts.login(input.name.trim(), input.password, input.code, ipOf(c), c.req.header('user-agent') ?? null)
    if ('error' in result) return c.json(failure(result.error), 401)
    if ('needsCode' in result) return c.json({ needsCode: true })
    grant(c, result.session)
    await accounts.audit(input.name.trim(), m`Angemeldet`, '', ipOf(c))
    return c.json({ ok: true })
  })

  api.use(async (c, next) => {
    const user = await current(c)
    if (!user) throw new HTTPException(401, { message: m`Bitte melde dich an` })
    c.set('user', user)
    const own = user.session !== null && (c.req.path.startsWith('/api/account/') || c.req.path === '/api/logout')
    if (c.req.method !== 'GET' && user.role !== 'admin' && !own)
      throw new HTTPException(403, { message: m`Dafür brauchst du Admin-Rechte` })
    await next()
  })

  api.post('/logout', async (c) => {
    const { session } = c.get('user')
    if (session) await accounts.close(session)
    deleteCookie(c, COOKIE, { path: '/' })
    return c.json({ ok: true })
  })

  api.get('/stream', (c) => {
    c.header('x-accel-buffering', 'no')
    return streamSSE(c, async (stream) => {
      const pending = new Map<string, unknown>()
      let wake: (() => void) | null = null
      const off = ctx.bus.onAny((event, payload) => {
        pending.set(
          event === 'bounce' || event === 'incident'
            ? `${event}:${(payload as { id: number }).id}`
            : event === 'snapshot'
              ? `snapshot:${(payload as { key: string }).key}`
              : event,
          { event, payload },
        )
        wake?.()
      })
      stream.onAbort(() => {
        off()
        wake?.()
      })
      await stream.writeSSE({ event: 'hello', data: '{}' })
      while (!stream.aborted) {
        if (pending.size === 0) {
          let timer: NodeJS.Timeout | undefined
          await new Promise<void>((resolve) => {
            wake = resolve
            timer = setTimeout(resolve, 25_000)
          })
          clearTimeout(timer)
          wake = null
        }
        if (stream.aborted) break
        if (pending.size === 0) {
          await stream.writeSSE({ event: 'ping', data: '{}' })
          continue
        }
        const batch = [...pending.values()] as { event: string; payload: unknown }[]
        pending.clear()
        for (const { event, payload } of batch) await stream.writeSSE({ event, data: JSON.stringify(payload) })
        await stream.sleep(1000)
      }
      off()
    })
  })

  api.get('/badges', async (c) => {
    const incidents = await query.openIncidents(db)
    return c.json<Badges>({
      bounces: await query.countOpenBounces(db, Date.now() - 30 * 86_400_000),
      incidents: incidents.filter((incident) => incident.ackAt === null && incident.severity !== 'info').length,
      queue: ctx.snapshots.data<unknown[]>('queue')?.length ?? 0,
      quarantine: ctx.snapshots.data<unknown[]>('quarantine')?.length ?? 0,
      server: serverInfo(ctx),
      rspamd: ctx.clients().rspamd.configured,
      sending: ctx.services.active().map(({ id, type, name }) => ({ id, type, name })),
      unconnected: await query.unconnectedServices(ctx),
      sources: ctx.scheduler
        .status()
        .map(({ id, title, group, enabled, ok, lastOkAt, lastError }) => ({ id, title, group, enabled, ok, lastOkAt, lastError })),
    })
  })

  api.get('/overview', async (c) => c.json(await query.overview(ctx, range(c))))
  api.get('/providers', async (c) => c.json(await query.providerDetail(db, range(c))))

  const deliveryFilter = (c: Request): query.DeliveryFilter => ({
    range: range(c),
    q: c.req.query('q'),
    status: list(c.req.query('status')),
    direction: list(c.req.query('direction')),
    provider: c.req.query('provider'),
    category: c.req.query('category'),
    kind: c.req.query('kind'),
    via: c.req.query('via'),
    open: c.req.query('open') === '1',
    complaint: c.req.query('complaint') === '1',
    cursor: c.req.query('cursor'),
    limit: Number(c.req.query('limit')) || 100,
  })

  api.get('/deliveries', async (c) => c.json(await query.listDeliveries(db, deliveryFilter(c))))

  const voice = (c: Request) => {
    const asked = (c.req.header('accept-language') ?? '').split(',').map((entry) => entry.trim().slice(0, 2).toLowerCase())
    return speechOf(c.get('user').language ?? asked.find(isLanguage) ?? ctx.settings.get('general').language)
  }

  const sendCsv = (c: Request, name: string, heads: Text[], rows: (string | number | null)[][]) =>
    c.body(query.csv([heads.map(voice(c).say), ...rows]), 200, {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${name}"`,
    })

  api.get('/recipients', async (c) => c.json(await recipientOverview(ctx, range(c), c.req.query('q') ?? '')))

  api.get('/recipients.csv', async (c) => {
    const { items } = await recipientOverview(ctx, range(c), c.req.query('q') ?? '', 20_000)
    await audit(c, m`Export als CSV`, plural(items.length, m`Empfänger|einer`, m`Empfänger`))
    return sendCsv(
      c,
      'recipients.csv',
      [m`Empfänger`, m`Anbieter`, m`Status`, m`Grund`, m`Zugestellt`, m`Gescheitert`, m`Gesperrt bei`, m`Zeit`],
      items.map((item) => [
        item.address,
        item.provider,
        item.status,
        item.category,
        item.delivered,
        item.failed,
        item.blocks.map((block) => block.name).join(', '),
        item.at && new Date(item.at).toISOString(),
      ]),
    )
  })

  api.get('/recipients/:address', async (c) => c.json(await recipientDetail(ctx, c.req.param('address').trim().toLowerCase())))

  api.get('/deliveries.csv', async (c) => {
    const heads = [
      m`Zeit`,
      m`Status`,
      m`Richtung`,
      m`Absender`,
      m`Empfänger`,
      m`Betreff`,
      m`Anbieter`,
      m`Grund`,
      m`Code`,
      m`Antwort`,
      m`Versuche`,
      m`Dauer in Sekunden`,
    ]
    const rows: (string | number | null)[][] = []
    let cursor: string | undefined
    for (let page = 0; page < 50; page++) {
      const result = await query.listDeliveries(db, { ...deliveryFilter(c), cursor, limit: 1000 })
      for (const item of result.items) {
        rows.push([
          new Date(item.at).toISOString(),
          item.status,
          item.direction,
          item.sender,
          item.rcpt,
          item.subject,
          item.provider,
          item.category,
          item.dsn ?? item.code,
          item.response,
          item.attempts,
          item.delay,
        ])
      }
      if (!result.next) break
      cursor = result.next
    }
    await audit(c, m`Export als CSV`, plural(rows.length, m`Zustellung`, m`Zustellungen`))
    return sendCsv(c, 'relais.csv', heads, rows)
  })

  api.get('/messages/:id', async (c) => {
    const detail = await query.messageDetail(ctx, Number(c.req.param('id')))
    return detail ? c.json(detail) : c.json({ error: m`Nachricht nicht gefunden` }, 404)
  })

  api.get('/bounces/summary', async (c) => c.json(await query.bounceSummary(db, range(c))))

  api.post('/bounces/ack', async (c) => {
    const input = await body(
      c,
      z.object({ ids: z.array(z.number().int()).max(5000).optional(), all: z.boolean().optional(), done: z.boolean().default(true) }),
    )
    const at = input.done ? Date.now() : null
    const by = input.done ? c.get('user').name : null
    const scope = "status IN ('bounced', 'expired')"
    const changes = await db.tx(async () => {
      if (input.all) return db.run(`UPDATE deliveries SET ack_at = ?, ack_by = ? WHERE ${scope} AND ack_at IS NULL`, [at, by])
      let sum = 0
      for (const id of input.ids ?? [])
        sum += await db.run(`UPDATE deliveries SET ack_at = ?, ack_by = ? WHERE id = ? AND ${scope}`, [at, by, id])
      return sum
    })
    return c.json({ changes })
  })

  api.get('/queue', (c) => c.json(ctx.snapshots.get('queue') ?? { at: null, data: [] }))

  api.post('/queue/action', async (c) => {
    const input = await body(
      c,
      z.object({
        action: z.enum(['deliver', 'hold', 'unhold', 'delete', 'flush']),
        ids: z
          .array(z.string().regex(/^[0-9A-Za-z]{6,22}$/, 'Ungültige Queue-ID'))
          .max(1000)
          .default([]),
      }),
    )
    if (input.action !== 'flush' && input.ids.length === 0) throw new HTTPException(400, { message: m`Keine Nachricht gewählt` })
    const { mail } = ctx.clients()
    await mail.queueAction(input.action, input.ids)
    if (mail.kind === 'stalwart' && input.action === 'delete') await ctx.stalwart.removed(input.ids)
    await audit(c, m`Warteschlange: ${QUEUE_ACTIONS[input.action]}`, input.ids.join(', ') || m`Alle Nachrichten`)
    await refreshQueue(ctx).catch(() => null)
    return c.json({ ok: true })
  })

  api.get('/quarantine', async (c) => c.json(await query.quarantineOverview(ctx)))

  api.post('/quarantine/action', async (c) => {
    const input = await body(
      c,
      z.object({ action: z.enum(['release', 'learnham', 'learnspam', 'delete']), ids: z.array(z.number().int()).min(1).max(500) }),
    )
    const { mail } = ctx.clients()
    if (!mail.quarantineAction) throw new Refused(404, m`${mail.title} hat keine Quarantäne`)
    await mail.quarantineAction(input.action, input.ids)
    await audit(c, m`Quarantäne: ${QUARANTINE_ACTIONS[input.action]}`, input.ids.join(', '))
    await refreshQuarantine(ctx).catch(() => null)
    return c.json({ ok: true })
  })

  api.get('/rspamd', async (c) => c.json(await query.rspamdOverview(ctx, range(c))))
  api.get('/scans', async (c) => {
    const outbound = c.req.query('outbound')
    return c.json(
      await query.listScans(db, {
        range: range(c),
        q: c.req.query('q'),
        action: c.req.query('action'),
        symbol: c.req.query('symbol'),
        cursor: c.req.query('cursor'),
        ...(outbound === undefined ? {} : { outbound: outbound === '1' }),
      }),
    )
  })
  api.get('/scans/:id', async (c) => {
    const detail = await query.scanDetail(ctx, Number(c.req.param('id')))
    return detail ? c.json(detail) : c.json({ error: m`Prüfung nicht gefunden` }, 404)
  })

  api.route('/', sendingApi(ctx, audit))
  api.route('/', manageApi(ctx, audit))

  api.post('/domains/check', async (c) => {
    const input = await body(c, z.object({ domain: z.string().max(253).optional() }))
    if (input.domain) {
      if (!ownDomains(ctx).includes(input.domain)) throw new HTTPException(404, { message: m`Domain ist nicht eingetragen` })
      await ctx.dns.learnDelegations([input.domain])
      await checkDomain(ctx, input.domain)
    } else {
      await checkDomains(ctx)
    }
    return c.json({ ok: true })
  })

  api.get('/blocklists', async (c) =>
    c.json({
      report: ctx.snapshots.data('blocklists'),
      history: await query.listingHistory(db),
      key: ctx.settings.public().checks.spamhausKey.set,
    }),
  )

  api.post('/blocklists/check', async (c) => {
    await checkBlocklists(ctx)
    return c.json({ ok: true })
  })

  api.get('/reports', async (c) => c.json(await query.dmarcOverview(ctx, range(c), c.req.query('domain') || null)))

  api.post(
    '/reports/upload',
    bodyLimit({ maxSize: 25 * 1024 * 1024, onError: (c) => c.json({ error: m`Die Datei ist zu groß` }, 413) }),
    async (c) => {
      const form = await c.req.formData()
      let added = 0
      let known = 0
      for (const file of form.getAll('files')) {
        if (typeof file === 'string') continue
        let parsed
        try {
          parsed = readReports(file.name, new Uint8Array(await file.arrayBuffer()))
        } catch (error) {
          throw new Refused(400, m`${file.name}: ${describeError(error)}`)
        }
        for (const report of parsed) {
          if (await storeReport(ctx, report)) added++
          else known++
        }
      }
      return c.json({ added, known })
    },
  )

  api.get('/services', async (c) => c.json(await query.serviceOverview(ctx)))
  api.get('/logins', async (c) => c.json(await query.loginFailures(db, range(c))))

  api.post('/services/check', async (c) => {
    await runProbes(ctx)
    return c.json({ ok: true })
  })

  api.post('/services/drop', async (c) => {
    const input = await body(c, z.object({ id: z.string().max(40) }))
    const dropped = await dropService(ctx, input.id)
    if (!dropped) return c.json({ error: m`Diesen Dienst kennt Relais nicht` }, 404)
    await audit(c, m`Dienst nicht mehr überwacht`, `${dropped.host}:${dropped.port}`)
    return c.json({ ok: true })
  })

  api.post('/services/unban', async (c) => {
    const input = await body(c, z.object({ network: z.string().regex(/^[0-9a-f.:]+(\/\d{1,3})?$/i, 'Ungültiges Netz') }))
    await ctx.clients().mail.unban(input.network)
    await audit(c, m`Sperre aufgehoben`, input.network)
    await refreshBans(ctx)
    return c.json({ ok: true })
  })

  api.get('/logs', async (c) =>
    c.json({
      ...(await query.listLogs(db, {
        service: c.req.query('service'),
        priority: c.req.query('priority'),
        q: c.req.query('q'),
        cursor: c.req.query('cursor'),
        limit: Number(c.req.query('limit')) || undefined,
      })),
      services: await query.logServices(db),
    }),
  )

  api.get('/incidents', async (c) =>
    c.json({
      open: await query.openIncidents(db),
      closed: (
        await db.all<Parameters<typeof toIncident>[0]>(
          'SELECT * FROM incidents WHERE resolved_at IS NOT NULL ORDER BY resolved_at DESC LIMIT 200',
        )
      ).map(toIncident),
      rules: await alerts.rules(),
      channels: await alerts.channels(),
      types: Object.entries(CHANNELS).map(([type, entry]) => ({ type, ...entry })),
      sent: (
        await db.all<{ id: number; at: number; channel: string; title: string; ok: number; error: string | null }>(
          'SELECT n.id AS id, n.at AS at, c.name AS channel, n.title AS title, n.ok AS ok, n.error AS error FROM notifications n JOIN channels c ON c.id = n.channel ORDER BY n.id DESC LIMIT 50',
        )
      ).map((entry) => ({ ...entry, title: unpackText(entry.title), error: unpackText(entry.error) })),
    }),
  )

  api.post('/incidents/:id/ack', async (c) => {
    const input = await body(c, z.object({ done: z.boolean().default(true) }))
    await db.run('UPDATE incidents SET ack_at = ?, ack_by = ? WHERE id = ?', [
      input.done ? Date.now() : null,
      input.done ? c.get('user').name : null,
      Number(c.req.param('id')),
    ])
    return c.json({ ok: true })
  })

  api.put('/rules/:type', async (c) => {
    const input = await body(
      c,
      z.object({
        enabled: z.boolean().optional(),
        severity: z.enum(['critical', 'warning', 'info']).optional(),
        params: z.record(z.string(), z.number()).optional(),
        channels: z.array(z.number().int()).optional(),
        mutedUntil: z.number().nullable().optional(),
      }),
    )
    const rule = await alerts.updateRule(c.req.param('type'), input)
    if (!rule) return c.json({ error: m`Regel nicht gefunden` }, 404)
    await audit(c, m`Regel geändert`, rule.title)
    return c.json(rule)
  })

  const channelInput = z.object({
    type: z.string().refine(isChannelType, m`Unbekannte Art`),
    name: z
      .string()
      .trim()
      .min(1, m`Name fehlt`)
      .max(60),
    enabled: z.boolean().default(true),
    digest: z.boolean().default(false),
    config: z.record(z.string(), z.string().max(2000)),
  })

  api.post('/channels', async (c) => {
    const input = await body(c, channelInput)
    const id = await alerts.saveChannel(null, input)
    await audit(c, m`Kanal angelegt`, input.name)
    return c.json({ id })
  })
  api.put('/channels/:id', async (c) => {
    const input = await body(c, channelInput)
    await alerts.saveChannel(Number(c.req.param('id')), input)
    await audit(c, m`Kanal geändert`, input.name)
    return c.json({ ok: true })
  })
  api.delete('/channels/:id', async (c) => {
    const id = Number(c.req.param('id'))
    const channel = (await alerts.channels()).find((entry) => entry.id === id)
    if (!channel) return c.json({ error: m`Kanal nicht gefunden` }, 404)
    await alerts.removeChannel(id)
    await audit(c, m`Kanal gelöscht`, channel.name)
    return c.json({ ok: true })
  })
  api.post('/channels/:id/test', async (c) => {
    const problem = await alerts.test(Number(c.req.param('id')))
    return problem ? c.json(failure(problem), 502) : c.json({ ok: true })
  })

  api.get('/settings', async (c) => {
    if (c.get('user').role !== 'admin') throw new HTTPException(403, { message: m`Dafür brauchst du Admin-Rechte` })
    return c.json({
      settings: ctx.settings.public(),
      sources: ctx.scheduler.status(),
      users: await accounts.list(),
      tokens: await accounts.tokens(),
      audit: (await db.all<AuditItem & { action: string; detail: string }>('SELECT * FROM audit ORDER BY id DESC LIMIT 100')).map(
        (entry) => ({
          ...entry,
          action: unpackText(entry.action),
          detail: unpackText(entry.detail),
        }),
      ),
      storage: {
        engine: db.dialect,
        bytes: await db.size(),
        messages: (await db.value<number>('SELECT count(*) FROM messages')) ?? 0,
        logs: (await db.value<number>('SELECT count(*) FROM logs')) ?? 0,
        scans: (await db.value<number>('SELECT count(*) FROM scans')) ?? 0,
      },
    })
  })

  api.put('/settings/:group', async (c) => {
    const group = c.req.param('group')
    if (!isSettingsGroup(group)) return c.json({ error: m`Unbekannter Bereich` }, 404)
    const raw = await c.req.json().catch(() => null)
    const patch = ctx.settings.parsePatch(group, raw)
    await ctx.settings.update(group, patch)
    await audit(c, m`Einstellungen geändert`, SETTINGS_TITLES[group])
    return c.json(ctx.settings.public())
  })

  api.post('/sources/:id/run', async (c) => {
    const id = c.req.param('id')
    if (id.startsWith('server.')) ctx.clients().mail.retry()
    if (id.startsWith('rspamd.')) ctx.clients().rspamd.retry()
    const status = await ctx.scheduler.trigger(id)
    return status ? c.json(status) : c.json({ error: m`Quelle nicht gefunden` }, 404)
  })

  api.post('/test/:target', async (c) => {
    const clients = ctx.clients()
    switch (c.req.param('target')) {
      case 'server': {
        const { mail } = clients
        mail.retry()
        const version = await mail.version()
        const domains = await mail.domains()
        ctx.scheduler.resume('server')
        return c.json({
          message: m`Verbunden mit ${[mail.title, version].filter(Boolean).join(' ')}, ${plural(domains.length, m`Domain gefunden`, m`Domains gefunden`)}`,
        })
      }
      case 'rspamd': {
        clients.rspamd.retry()
        const stat = await clients.rspamd.stat()
        ctx.scheduler.resume('rspamd')
        return c.json({
          message: clients.rspamd.direct
            ? m`Verbunden mit Rspamd ${stat.version}`
            : m`Verbunden mit Rspamd ${stat.version} über die Mailcow-API`,
        })
      }
      case 'reports': {
        const status = await ctx.scheduler.trigger('reports.mailbox')
        if (status?.lastError) throw new Problem(status.lastError)
        return c.json({ message: status?.note ?? m`Postfach gelesen` })
      }
      case 'roundtrip': {
        const status = await ctx.scheduler.trigger('services.roundtrip')
        if (status?.lastError) throw new Problem(status.lastError)
        return c.json({ message: status?.note ?? m`Die Testnachricht ist angekommen` })
      }
      default:
        return c.json({ error: m`Unbekanntes Ziel` }, 404)
    }
  })

  api.post('/account/password', async (c) => {
    const user = c.get('user')
    const input = await body(c, z.object({ current: z.string().max(400), next: password }))
    const problem = await accounts.changePassword(user.id, input.current, input.next, user.session)
    if (problem) return c.json({ error: problem }, 400)
    await audit(c, m`Passwort geändert`, '')
    return c.json({ ok: true })
  })
  api.put('/account/language', async (c) => {
    const { language } = await body(c, z.object({ language: z.enum(LANGUAGE_IDS).nullable() }))
    await accounts.setLanguage(c.get('user').id, language)
    return c.json({ ok: true })
  })
  api.post('/account/totp', (c) => c.json(accounts.beginTotp(c.get('user'))))
  api.put('/account/totp', async (c) => {
    const input = await body(c, z.object({ code: z.string().max(12) }))
    if (!(await accounts.confirmTotp(c.get('user').id, input.code))) return c.json({ error: m`Der Code stimmt nicht` }, 400)
    await audit(c, m`Zwei-Faktor-Schutz eingeschaltet`, '')
    return c.json({ ok: true })
  })
  api.post('/account/totp/remove', async (c) => {
    const input = await body(c, z.object({ password: z.string().max(400) }))
    if (!(await accounts.removeTotp(c.get('user').id, input.password))) return c.json({ error: m`Das Passwort stimmt nicht` }, 400)
    await audit(c, m`Zwei-Faktor-Schutz ausgeschaltet`, '')
    return c.json({ ok: true })
  })

  api.post('/users', async (c) => {
    const input = await body(c, z.object({ name, password, role: z.enum(['admin', 'viewer']) }))
    if ((await accounts.list()).some((user) => user.name.toLowerCase() === input.name.toLowerCase()))
      return c.json({ error: m`Diesen Namen gibt es schon` }, 400)
    await accounts.create(input.name, input.password, input.role)
    await audit(c, m`Zugang angelegt`, input.name)
    return c.json({ ok: true })
  })
  api.put('/users/:id', async (c) => {
    const id = Number(c.req.param('id'))
    const target = (await accounts.list()).find((user) => user.id === id)
    if (!target) return c.json({ error: m`Zugang nicht gefunden` }, 404)
    const input = await body(c, z.object({ role: z.enum(['admin', 'viewer']).optional(), password: password.optional() }))
    if (input.role) {
      const problem = await accounts.setRole(id, input.role)
      if (problem) return c.json({ error: problem }, 400)
    }
    if (input.password) await accounts.resetPassword(id, input.password)
    await audit(c, m`Zugang geändert`, target.name)
    return c.json({ ok: true })
  })
  api.delete('/users/:id', async (c) => {
    const id = Number(c.req.param('id'))
    const target = (await accounts.list()).find((user) => user.id === id)
    if (!target) return c.json({ error: m`Zugang nicht gefunden` }, 404)
    const problem = await accounts.remove(id)
    if (problem) return c.json({ error: problem }, 400)
    await audit(c, m`Zugang gelöscht`, target.name)
    return c.json({ ok: true })
  })

  api.post('/tokens', async (c) => {
    const input = await body(
      c,
      z.object({
        name: z
          .string()
          .trim()
          .min(1, m`Name fehlt`)
          .max(60),
      }),
    )
    const token = await accounts.createToken(input.name)
    await audit(c, m`Token angelegt`, input.name)
    return c.json({ token })
  })
  api.delete('/tokens/:id', async (c) => {
    const id = Number(c.req.param('id'))
    const token = (await accounts.tokens()).find((entry) => entry.id === id)
    if (!token) return c.json({ error: m`Token nicht gefunden` }, 404)
    await accounts.removeToken(id)
    await audit(c, m`Token gelöscht`, token.name)
    return c.json({ ok: true })
  })

  api.all('*', (c) => c.json({ error: m`Nicht gefunden` }, 404))
  app.route('/api', api)

  if (existsSync(join(config.webRoot, 'index.html'))) {
    app.use(compress())
    app.use('/assets/*', async (c, next) => {
      await next()
      if (c.res.status === 200) c.header('cache-control', 'public, max-age=31536000, immutable')
    })
    const shell = async (c: Request) =>
      c.html(await readFile(join(config.webRoot, 'index.html'), 'utf8'), 200, { 'cache-control': 'no-cache' })
    app.get('/', shell)
    app.use('*', serveStatic({ root: config.webRoot }))
    app.get('*', (c) => (/\.[a-z0-9]{2,5}$/i.test(c.req.path) ? c.text(m`Nicht gefunden`, 404) : shell(c)))
  } else {
    app.get('*', (c) => c.text(m`Die Oberfläche ist noch nicht gebaut. Führe „npm run build“ aus.`, 503))
  }

  return app
}
