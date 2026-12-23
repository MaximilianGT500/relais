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
import { isChannelType, CHANNELS } from '../alerts/channels.ts'
import { toIncident, type AlertEngine } from '../alerts/engine.ts'
import type { Context } from '../context.ts'
import { storeReport } from '../ingest/reports.ts'
import { plural } from '../lib/format.ts'
import { InputError, describeError } from '../lib/http.ts'
import { logger } from '../lib/log.ts'
import { readReports } from '../parsers/reports.ts'
import { isSettingsGroup } from '../settings.ts'
import { checkBlocklists, checkDomain, checkDomains, runProbes } from '../sources/jobs-checks.ts'
import { ownDomains, refreshQuarantine, refreshQueue } from '../sources/jobs-mailcow.ts'
import type { QuarantineAction, QueueAction } from '../sources/mailcow.ts'
import { refreshSuppression } from '../sources/jobs-ses.ts'
import { confirmSubscription, eventFromMessage, readEnvelope } from '../sources/sns.ts'
import { isRange } from '../stats.ts'
import type { SettingsGroup } from '../../shared/settings.ts'
import type { AuditItem, SessionInfo } from '../../shared/types.ts'
import type { Accounts, Principal } from './auth.ts'
import { body, type Env, type Request } from './common.ts'
import { manageApi } from './manage.ts'
import { prometheus } from './metrics.ts'
import * as query from './queries.ts'

z.config(z.locales.de())

const log = logger('api')
const COOKIE = 'relais_session'

const QUEUE_ACTIONS: Record<QueueAction, string> = {
  deliver: 'erneut zugestellt',
  hold: 'angehalten',
  unhold: 'fortgesetzt',
  delete: 'gelöscht',
  flush: 'alles erneut zugestellt',
}
const QUARANTINE_ACTIONS: Record<QuarantineAction, string> = {
  release: 'zugestellt',
  learnham: 'als erwünscht gelernt',
  learnspam: 'als Spam gelernt',
  delete: 'gelöscht',
}
const SETTINGS_TITLES: Record<SettingsGroup, string> = {
  general: 'Adresse von Relais',
  mailcow: 'Mailcow',
  rspamd: 'Rspamd',
  ses: 'Amazon SES',
  checks: 'DNS und Blocklisten',
  reports: 'DMARC-Postfach',
  roundtrip: 'Testnachricht',
  privacy: 'Daten und Speicher',
  digest: 'Tagesbericht',
}

const name = z.string().trim().min(2, 'Name ist zu kurz').max(60, 'Name ist zu lang')
const password = z.string().min(10, 'Das Passwort braucht mindestens 10 Zeichen').max(200, 'Das Passwort ist zu lang')
const range = (c: Request) => {
  const value = c.req.query('range')
  return isRange(value) ? value : '24h'
}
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
  const audit = (c: Request, action: string, detail: string) => accounts.audit(c.get('user').name, action, detail, ipOf(c))

  app.onError((error, c) => {
    if (error instanceof ZodError) return c.json({ error: error.issues[0]?.message ?? 'Ungültige Eingabe' }, 400)
    if (error instanceof InputError) return c.json({ error: error.message }, 400)
    if (error instanceof HTTPException) return c.json({ error: error.message || 'Anfrage abgelehnt' }, error.status)
    log.error(`${c.req.method} ${c.req.path}`, error)
    return c.json({ error: describeError(error) }, 502)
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

  app.post('/hooks/ses/:token', bodyLimit({ maxSize: 512 * 1024 }), async (c) => {
    const settings = ctx.settings.get('ses')
    if (!settings.enabled || settings.events !== 'webhook' || c.req.path !== settings.hookPath)
      return c.json({ error: 'Nicht gefunden' }, 404)
    let envelope
    try {
      envelope = await readEnvelope(await c.req.text())
    } catch (error) {
      log.warn('SNS-Nachricht abgelehnt', error)
      return c.json({ error: describeError(error) }, 403)
    }
    if (envelope.Type === 'SubscriptionConfirmation') {
      await confirmSubscription(envelope)
      if (!settings.topics.includes(envelope.TopicArn)) ctx.settings.update('ses', { topics: [...settings.topics, envelope.TopicArn] })
      log.info(`SNS-Thema bestätigt: ${envelope.TopicArn}`)
      return c.json({ ok: true })
    }
    if (envelope.Type === 'Notification') {
      if (!settings.topics.includes(envelope.TopicArn)) return c.json({ error: 'Thema ist nicht freigegeben' }, 403)
      const event = eventFromMessage(envelope.Message)
      if (event) ctx.ses.ingest([event])
      ctx.cursors.set('ses.last_event', Date.now())
    }
    return c.json({ ok: true })
  })

  app.get('/metrics', (c) => {
    const token = c.req.header('authorization')?.replace(/^Bearer\s+/i, '')
    if (!token || !accounts.checkToken(token)) return c.text('Token fehlt oder ist ungültig\n', 401)
    return c.text(prometheus(ctx), 200, { 'content-type': 'text/plain; version=0.0.4; charset=utf-8' })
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
      if (foreign && !c.req.header('authorization')) throw new HTTPException(403, { message: 'Anfrage kommt von einer fremden Seite' })
    }
    await next()
  })

  const current = (c: Request): Principal | null => {
    if (config.DEMO) return { id: 0, name: 'Demo', role: 'admin', totp: false, session: null }
    const bearer = c.req.header('authorization')?.replace(/^Bearer\s+/i, '')
    if (bearer) return accounts.checkToken(bearer)
    const token = getCookie(c, COOKIE)
    return token ? accounts.resolve(token) : null
  }

  const grant = (c: Request, session: string) =>
    setCookie(c, COOKIE, session, { httpOnly: true, sameSite: 'Strict', secure: isSecure(c), path: '/', maxAge: 30 * 86_400 })

  api.use(compress({ contentTypeFilter: /^application\/json/ }))

  api.get('/session', (c) => {
    const user = current(c)
    const state = user ? 'ready' : accounts.empty ? 'setup' : 'login'
    return c.json({
      state,
      user: user && user.id >= 0 ? { id: user.id, name: user.name, role: user.role, totp: user.totp } : null,
      demo: config.DEMO,
      home: null,
      version,
    } satisfies SessionInfo)
  })

  api.post('/setup', async (c) => {
    const input = await body(c, z.object({ code: z.string().max(40), name, password }))
    const result = await accounts.setup(input.code, input.name, input.password)
    if (typeof result === 'string') return c.json({ error: result }, 400)
    grant(c, result.session)
    accounts.audit(input.name, 'Eingerichtet', 'Erster Zugang angelegt', ipOf(c))
    return c.json({ ok: true })
  })

  api.post('/login', async (c) => {
    const input = await body(
      c,
      z.object({ name: z.string().max(100), password: z.string().max(400), code: z.string().max(12).default('') }),
    )
    const result = await accounts.login(input.name.trim(), input.password, input.code, ipOf(c), c.req.header('user-agent') ?? null)
    if ('error' in result) return c.json({ error: result.error }, 401)
    if ('needsCode' in result) return c.json({ needsCode: true })
    grant(c, result.session)
    accounts.audit(input.name.trim(), 'Angemeldet', '', ipOf(c))
    return c.json({ ok: true })
  })

  api.use(async (c, next) => {
    const user = current(c)
    if (!user) throw new HTTPException(401, { message: 'Bitte melde dich an' })
    c.set('user', user)
    const own = user.session !== null && (c.req.path.startsWith('/api/account/') || c.req.path === '/api/logout')
    if (c.req.method !== 'GET' && user.role !== 'admin' && !own) throw new HTTPException(403, { message: 'Dafür brauchst du Admin-Rechte' })
    await next()
  })

  api.post('/logout', (c) => {
    const { session } = c.get('user')
    if (session) accounts.close(session)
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

  api.get('/badges', (c) => {
    const incidents = query.openIncidents(db)
    return c.json({
      bounces: query.countOpenBounces(db, Date.now() - 30 * 86_400_000),
      incidents: incidents.filter((incident) => incident.ackAt === null && incident.severity !== 'info').length,
      queue: ctx.snapshots.data<unknown[]>('queue')?.length ?? 0,
      quarantine: ctx.snapshots.data<unknown[]>('quarantine')?.length ?? 0,
      sources: ctx.scheduler
        .status()
        .map(({ id, title, group, enabled, ok, lastOkAt, lastError }) => ({ id, title, group, enabled, ok, lastOkAt, lastError })),
    })
  })

  api.get('/overview', (c) => c.json(query.overview(ctx, range(c))))
  api.get('/providers', (c) => c.json(query.providerDetail(db, range(c))))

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

  api.get('/deliveries', (c) => c.json(query.listDeliveries(db, deliveryFilter(c))))

  api.get('/deliveries.csv', (c) => {
    const rows: (string | number | null)[][] = [
      [
        'Zeit',
        'Status',
        'Richtung',
        'Absender',
        'Empfänger',
        'Betreff',
        'Anbieter',
        'Grund',
        'Code',
        'Antwort',
        'Versuche',
        'Dauer in Sekunden',
      ],
    ]
    let cursor: string | undefined
    for (let page = 0; page < 50; page++) {
      const result = query.listDeliveries(db, { ...deliveryFilter(c), cursor, limit: 1000 })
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
    audit(c, 'Export', `${rows.length - 1} Zustellungen`)
    return c.body(query.csv(rows), 200, {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': 'attachment; filename="zustellungen.csv"',
    })
  })

  api.get('/messages/:id', (c) => {
    const detail = query.messageDetail(ctx, Number(c.req.param('id')))
    return detail ? c.json(detail) : c.json({ error: 'Nachricht nicht gefunden' }, 404)
  })

  api.get('/bounces/summary', (c) => c.json(query.bounceSummary(db, range(c))))

  api.post('/bounces/ack', async (c) => {
    const input = await body(
      c,
      z.object({ ids: z.array(z.number().int()).max(5000).optional(), all: z.boolean().optional(), done: z.boolean().default(true) }),
    )
    const at = input.done ? Date.now() : null
    const by = input.done ? c.get('user').name : null
    const scope = "status IN ('bounced', 'expired')"
    const changes = db.tx(() => {
      if (input.all) return db.run(`UPDATE deliveries SET ack_at = ?, ack_by = ? WHERE ${scope} AND ack_at IS NULL`, [at, by]).changes
      return (input.ids ?? []).reduce(
        (sum, id) => sum + db.run(`UPDATE deliveries SET ack_at = ?, ack_by = ? WHERE id = ? AND ${scope}`, [at, by, id]).changes,
        0,
      )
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
    if (input.action !== 'flush' && input.ids.length === 0) throw new HTTPException(400, { message: 'Keine Nachricht gewählt' })
    await ctx.clients().mailcow.queueAction(input.action, input.ids)
    audit(c, `Warteschlange: ${QUEUE_ACTIONS[input.action]}`, input.ids.join(', ') || 'Alle Nachrichten')
    await refreshQueue(ctx).catch(() => null)
    return c.json({ ok: true })
  })

  api.get('/quarantine', (c) => c.json(query.quarantineOverview(ctx)))

  api.post('/quarantine/action', async (c) => {
    const input = await body(
      c,
      z.object({ action: z.enum(['release', 'learnham', 'learnspam', 'delete']), ids: z.array(z.number().int()).min(1).max(500) }),
    )
    await ctx.clients().mailcow.quarantineAction(input.action, input.ids)
    audit(c, `Quarantäne: ${QUARANTINE_ACTIONS[input.action]}`, input.ids.join(', '))
    await refreshQuarantine(ctx).catch(() => null)
    return c.json({ ok: true })
  })

  api.get('/rspamd', (c) => c.json(query.rspamdOverview(ctx, range(c))))
  api.get('/scans', (c) => {
    const outbound = c.req.query('outbound')
    return c.json(
      query.listScans(db, {
        range: range(c),
        q: c.req.query('q'),
        action: c.req.query('action'),
        symbol: c.req.query('symbol'),
        cursor: c.req.query('cursor'),
        ...(outbound === undefined ? {} : { outbound: outbound === '1' }),
      }),
    )
  })
  api.get('/scans/:id', (c) => {
    const detail = query.scanDetail(ctx, Number(c.req.param('id')))
    return detail ? c.json(detail) : c.json({ error: 'Prüfung nicht gefunden' }, 404)
  })

  api.get('/ses', (c) => c.json(query.sesOverview(ctx, range(c), c.get('user').role === 'admin')))

  api.post('/ses/suppression', async (c) => {
    const input = await body(
      c,
      z.object({ address: z.email('Das ist keine gültige Adresse'), reason: z.enum(['BOUNCE', 'COMPLAINT']).default('BOUNCE') }),
    )
    await ctx.clients().ses.suppress(input.address, input.reason)
    audit(c, 'SES-Sperrliste: hinzugefügt', input.address)
    await refreshSuppression(ctx)
    return c.json({ ok: true })
  })

  api.delete('/ses/suppression/:address', async (c) => {
    const address = c.req.param('address')
    await ctx.clients().ses.unsuppress(address)
    audit(c, 'SES-Sperrliste: entfernt', address)
    await refreshSuppression(ctx)
    return c.json({ ok: true })
  })

  api.route('/', manageApi(ctx, audit))

  api.post('/domains/check', async (c) => {
    const input = await body(c, z.object({ domain: z.string().max(253).optional() }))
    if (input.domain) {
      if (!ownDomains(ctx).includes(input.domain)) throw new HTTPException(404, { message: 'Domain ist nicht eingetragen' })
      await ctx.dns.learnDelegations([input.domain])
      await checkDomain(ctx, input.domain)
    } else {
      await checkDomains(ctx)
    }
    return c.json({ ok: true })
  })

  api.get('/blocklists', (c) =>
    c.json({
      report: ctx.snapshots.data('blocklists'),
      history: query.listingHistory(db),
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
    bodyLimit({ maxSize: 25 * 1024 * 1024, onError: (c) => c.json({ error: 'Die Datei ist zu groß' }, 413) }),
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
          throw new HTTPException(400, { message: `${file.name}: ${describeError(error)}` })
        }
        for (const report of parsed) {
          if (await storeReport(ctx, report)) added++
          else known++
        }
      }
      return c.json({ added, known })
    },
  )

  api.get('/services', (c) => c.json(query.serviceOverview(ctx)))
  api.get('/logins', (c) => c.json(query.loginFailures(db, range(c))))

  api.post('/services/check', async (c) => {
    await runProbes(ctx)
    return c.json({ ok: true })
  })

  api.post('/services/unban', async (c) => {
    const input = await body(c, z.object({ network: z.string().regex(/^[0-9a-f.:]+(\/\d{1,3})?$/i, 'Ungültiges Netz') }))
    await ctx.clients().mailcow.unban(input.network)
    audit(c, 'Sperre aufgehoben', input.network)
    ctx.snapshots.put('bans', await ctx.clients().mailcow.bans())
    return c.json({ ok: true })
  })

  api.get('/logs', (c) =>
    c.json({
      ...query.listLogs(db, {
        service: c.req.query('service'),
        priority: c.req.query('priority'),
        q: c.req.query('q'),
        cursor: c.req.query('cursor'),
        limit: Number(c.req.query('limit')) || undefined,
      }),
      services: query.logServices(db),
    }),
  )

  api.get('/incidents', (c) =>
    c.json({
      open: query.openIncidents(db),
      closed: db
        .all<Parameters<typeof toIncident>[0]>('SELECT * FROM incidents WHERE resolved_at IS NOT NULL ORDER BY resolved_at DESC LIMIT 200')
        .map(toIncident),
      rules: alerts.rules(),
      channels: alerts.channels(),
      types: Object.entries(CHANNELS).map(([type, entry]) => ({ type, ...entry })),
      sent: db.all<{ id: number; at: number; channel: string; title: string; ok: number; error: string | null }>(
        'SELECT n.id AS id, n.at AS at, c.name AS channel, n.title AS title, n.ok AS ok, n.error AS error FROM notifications n JOIN channels c ON c.id = n.channel ORDER BY n.id DESC LIMIT 50',
      ),
    }),
  )

  api.post('/incidents/:id/ack', async (c) => {
    const input = await body(c, z.object({ done: z.boolean().default(true) }))
    db.run('UPDATE incidents SET ack_at = ?, ack_by = ? WHERE id = ?', [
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
    const rule = alerts.updateRule(c.req.param('type'), input)
    if (!rule) return c.json({ error: 'Regel nicht gefunden' }, 404)
    audit(c, 'Regel geändert', rule.title)
    return c.json(rule)
  })

  const channelInput = z.object({
    type: z.string().refine(isChannelType, 'Unbekannte Art'),
    name: z.string().trim().min(1, 'Name fehlt').max(60),
    enabled: z.boolean().default(true),
    digest: z.boolean().default(false),
    config: z.record(z.string(), z.string().max(2000)),
  })

  api.post('/channels', async (c) => {
    const input = await body(c, channelInput)
    const id = alerts.saveChannel(null, input)
    audit(c, 'Kanal angelegt', input.name)
    return c.json({ id })
  })
  api.put('/channels/:id', async (c) => {
    const input = await body(c, channelInput)
    alerts.saveChannel(Number(c.req.param('id')), input)
    audit(c, 'Kanal geändert', input.name)
    return c.json({ ok: true })
  })
  api.delete('/channels/:id', (c) => {
    const id = Number(c.req.param('id'))
    const channel = alerts.channels().find((entry) => entry.id === id)
    if (!channel) return c.json({ error: 'Kanal nicht gefunden' }, 404)
    alerts.removeChannel(id)
    audit(c, 'Kanal gelöscht', channel.name)
    return c.json({ ok: true })
  })
  api.post('/channels/:id/test', async (c) => {
    const problem = await alerts.test(Number(c.req.param('id')))
    return problem ? c.json({ error: problem }, 502) : c.json({ ok: true })
  })

  api.get('/settings', (c) => {
    if (c.get('user').role !== 'admin') throw new HTTPException(403, { message: 'Dafür brauchst du Admin-Rechte' })
    return c.json({
      settings: ctx.settings.public(),
      sources: ctx.scheduler.status(),
      users: accounts.list(),
      tokens: accounts.tokens(),
      audit: db.all<AuditItem>('SELECT * FROM audit ORDER BY id DESC LIMIT 100'),
      storage: {
        bytes: (db.value<number>('PRAGMA page_count') ?? 0) * (db.value<number>('PRAGMA page_size') ?? 0),
        messages: db.value<number>('SELECT count(*) FROM messages') ?? 0,
        logs: db.value<number>('SELECT count(*) FROM logs') ?? 0,
        scans: db.value<number>('SELECT count(*) FROM scans') ?? 0,
      },
    })
  })

  api.put('/settings/:group', async (c) => {
    const group = c.req.param('group')
    if (!isSettingsGroup(group)) return c.json({ error: 'Unbekannter Bereich' }, 404)
    const raw = await c.req.json().catch(() => null)
    const patch = ctx.settings.parsePatch(group, raw)
    if (group === 'ses') delete (patch as { hookPath?: string }).hookPath
    ctx.settings.update(group, patch)
    audit(c, 'Einstellungen geändert', SETTINGS_TITLES[group])
    return c.json(ctx.settings.public())
  })

  api.post('/sources/:id/run', async (c) => {
    const id = c.req.param('id')
    if (id.startsWith('mailcow.')) ctx.clients().mailcow.retry()
    if (id.startsWith('rspamd.')) ctx.clients().rspamd.retry()
    const status = await ctx.scheduler.trigger(id)
    return status ? c.json(status) : c.json({ error: 'Quelle nicht gefunden' }, 404)
  })

  api.post('/test/:target', async (c) => {
    const clients = ctx.clients()
    switch (c.req.param('target')) {
      case 'mailcow': {
        clients.mailcow.retry()
        const version = await clients.mailcow.version()
        const domains = await clients.mailcow.domains()
        ctx.scheduler.resume('mailcow')
        return c.json({
          message: `Verbunden mit Mailcow${version ? ` ${version}` : ''}, ${plural(domains.length, 'Domain', 'Domains')} gefunden`,
        })
      }
      case 'rspamd': {
        clients.rspamd.retry()
        const stat = await clients.rspamd.stat()
        ctx.scheduler.resume('rspamd')
        return c.json({ message: `Verbunden mit Rspamd ${stat.version}${clients.rspamd.direct ? '' : ' über die Mailcow-API'}` })
      }
      case 'ses': {
        const account = await clients.ses.account()
        ctx.scheduler.resume('ses')
        return c.json({ message: `Verbunden mit Amazon SES in ${account.region}, Limit ${account.max24h.toLocaleString('de-DE')} je Tag` })
      }
      case 'reports': {
        const status = await ctx.scheduler.trigger('reports.mailbox')
        if (status?.lastError) throw new Error(status.lastError)
        return c.json({ message: status?.note ?? 'Postfach gelesen' })
      }
      case 'roundtrip': {
        const status = await ctx.scheduler.trigger('services.roundtrip')
        if (status?.lastError) throw new Error(status.lastError)
        return c.json({ message: status?.note ?? 'Die Testnachricht ist angekommen' })
      }
      default:
        return c.json({ error: 'Unbekanntes Ziel' }, 404)
    }
  })

  api.post('/account/password', async (c) => {
    const user = c.get('user')
    const input = await body(c, z.object({ current: z.string().max(400), next: password }))
    const problem = await accounts.changePassword(user.id, input.current, input.next, user.session)
    if (problem) return c.json({ error: problem }, 400)
    audit(c, 'Passwort geändert', '')
    return c.json({ ok: true })
  })
  api.post('/account/totp', (c) => c.json(accounts.beginTotp(c.get('user'))))
  api.put('/account/totp', async (c) => {
    const input = await body(c, z.object({ code: z.string().max(12) }))
    if (!accounts.confirmTotp(c.get('user').id, input.code)) return c.json({ error: 'Der Code stimmt nicht' }, 400)
    audit(c, 'Zwei-Faktor-Schutz eingeschaltet', '')
    return c.json({ ok: true })
  })
  api.post('/account/totp/remove', async (c) => {
    const input = await body(c, z.object({ password: z.string().max(400) }))
    if (!(await accounts.removeTotp(c.get('user').id, input.password))) return c.json({ error: 'Das Passwort stimmt nicht' }, 400)
    audit(c, 'Zwei-Faktor-Schutz ausgeschaltet', '')
    return c.json({ ok: true })
  })

  api.post('/users', async (c) => {
    const input = await body(c, z.object({ name, password, role: z.enum(['admin', 'viewer']) }))
    if (accounts.list().some((user) => user.name.toLowerCase() === input.name.toLowerCase()))
      return c.json({ error: 'Diesen Namen gibt es schon' }, 400)
    await accounts.create(input.name, input.password, input.role)
    audit(c, 'Zugang angelegt', input.name)
    return c.json({ ok: true })
  })
  api.put('/users/:id', async (c) => {
    const id = Number(c.req.param('id'))
    const target = accounts.list().find((user) => user.id === id)
    if (!target) return c.json({ error: 'Zugang nicht gefunden' }, 404)
    const input = await body(c, z.object({ role: z.enum(['admin', 'viewer']).optional(), password: password.optional() }))
    if (input.role) {
      const problem = accounts.setRole(id, input.role)
      if (problem) return c.json({ error: problem }, 400)
    }
    if (input.password) await accounts.resetPassword(id, input.password)
    audit(c, 'Zugang geändert', target.name)
    return c.json({ ok: true })
  })
  api.delete('/users/:id', (c) => {
    const id = Number(c.req.param('id'))
    const target = accounts.list().find((user) => user.id === id)
    if (!target) return c.json({ error: 'Zugang nicht gefunden' }, 404)
    const problem = accounts.remove(id)
    if (problem) return c.json({ error: problem }, 400)
    audit(c, 'Zugang gelöscht', target.name)
    return c.json({ ok: true })
  })

  api.post('/tokens', async (c) => {
    const input = await body(c, z.object({ name: z.string().trim().min(1, 'Name fehlt').max(60) }))
    const token = accounts.createToken(input.name)
    audit(c, 'Token angelegt', input.name)
    return c.json({ token })
  })
  api.delete('/tokens/:id', (c) => {
    const id = Number(c.req.param('id'))
    const token = accounts.tokens().find((entry) => entry.id === id)
    if (!token) return c.json({ error: 'Token nicht gefunden' }, 404)
    accounts.removeToken(id)
    audit(c, 'Token gelöscht', token.name)
    return c.json({ ok: true })
  })

  api.all('*', (c) => c.json({ error: 'Nicht gefunden' }, 404))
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
    app.get('*', (c) => (/\.[a-z0-9]{2,5}$/i.test(c.req.path) ? c.text('Nicht gefunden', 404) : shell(c)))
  } else {
    app.get('*', (c) => c.text('Die Oberfläche ist noch nicht gebaut. Führe „npm run build“ aus.', 503))
  }

  return app
}
