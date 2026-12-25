import { Hono } from 'hono'
import { z } from 'zod'
import { isServiceType, SERVICES } from '../../shared/services.ts'
import { isHost, isUnder } from '../../shared/records.ts'
import { m } from '../../shared/speech.ts'
import type { Point, Range, ServiceAccount, ServiceDomain, ServiceSuppressed } from '../../shared/types.ts'
import type { RouteStats, SendingDetail, SendingEntry, SendingOverview } from '../../shared/views.ts'
import type { Context } from '../context.ts'
import { InputError } from '../lib/http.ts'
import { checkDomain } from '../sources/jobs-checks.ts'
import { ownDomains } from '../mail/directory.ts'
import { boundsOf, fillSeries, type Bounds } from '../stats.ts'
import { body, idOf, range, type Audit, type Env } from './common.ts'

const STATES = ['delivered', 'relayed', 'deferred', 'bounced']
const FOLDED = `CASE WHEN status IN ('bounced', 'expired', 'rejected') THEN 'bounced' WHEN status = 'deferred' THEN 'deferred'
  WHEN status = 'delivered' THEN 'delivered' ELSE 'relayed' END`

type Service = ReturnType<Context['services']['find']>

const isOnly = (ctx: Context, service: Service) => ctx.services.active(service.type).length <= 1

async function seriesOf(ctx: Context, service: Service, bounds: Bounds): Promise<Point[]> {
  const only = isOnly(ctx, service)
  const rows = await ctx.db.all<{ ts: number; name: string; value: number }>(
    only
      ? `SELECT ts, ${FOLDED} AS name, sum(n) AS value FROM stats
         WHERE ts >= :from AND ts < :to AND source = :type AND direction IN ('out', 'forward') GROUP BY 1, 2`
      : `SELECT last_at - last_at % 300000 AS ts, ${FOLDED} AS name, count(*) AS value FROM deliveries
         WHERE last_at >= :from AND last_at < :to AND via = :type AND account = :id GROUP BY 1, 2`,
    { from: bounds.from, to: bounds.to, type: service.type, ...(only ? {} : { id: service.id }) },
  )
  return fillSeries(bounds, STATES, rows)
}

function statsOf(series: Point[]): Omit<RouteStats, 'lastAt'> {
  const sum = (name: string) => series.reduce((total, point) => total + (point[name] ?? 0), 0)
  const [delivered, relayed, deferred, bounced] = STATES.map(sum) as [number, number, number, number]
  return { sent: delivered + relayed + deferred + bounced, delivered: delivered + relayed, deferred, bounced }
}

async function lastAtOf(ctx: Context, service: Service): Promise<number | null> {
  const only = isOnly(ctx, service)
  const last = await ctx.db.value<number | null>(
    `SELECT max(last_at) FROM deliveries WHERE via = :type${only ? '' : ' AND account = :id'}`,
    only ? { type: service.type } : { type: service.type, id: service.id },
  )
  return last ?? null
}

export async function sendingOverview(ctx: Context, span: Range, admin: boolean): Promise<SendingOverview> {
  const bounds = boundsOf(span)
  const items = ctx.services.items(admin)
  const entries = await Promise.all(
    items.map(async (item): Promise<SendingEntry> => {
      const service = ctx.services.find(item.id)
      const series = await seriesOf(ctx, service, bounds)
      const domains = ctx.snapshots.data<ServiceDomain[]>(ctx.services.key(item.id, 'domains'))
      return {
        item,
        account: ctx.snapshots.get<ServiceAccount>(ctx.services.key(item.id, 'account')),
        stats: { ...statsOf(series), lastAt: await lastAtOf(ctx, service) },
        series,
        domains: domains?.length ?? null,
        verified: domains?.filter((domain) => domain.state === 'verified').length ?? null,
        suppressed: ctx.snapshots.data<ServiceSuppressed[]>(ctx.services.key(item.id, 'suppressed'))?.length ?? null,
      }
    }),
  )
  return { range: bounds, items: entries, secure: ctx.settings.get('general').publicUrl.startsWith('https://') }
}

export async function sendingDetail(ctx: Context, id: number, span: Range, admin: boolean): Promise<SendingDetail> {
  const { services, snapshots, gauges, db } = ctx
  const bounds = boundsOf(span)
  const service = services.find(id)
  const item = services.items(admin).find((entry) => entry.id === id)!
  const only = isOnly(ctx, service)
  const engagement = (await db.get<{ delivered: number; opened: number; clicked: number; complained: number }>(
    `SELECT count(*) AS delivered, count(opened_at) AS opened, count(clicked_at) AS clicked, count(complaint_at) AS complained
     FROM deliveries WHERE last_at >= :from AND via = :type AND status = 'delivered'${only ? '' : ' AND account = :id'}`,
    { from: bounds.from, type: service.type, ...(only ? {} : { id }) },
  ))!
  const passages = (await db.get<{ app: number; server: number }>(
    `SELECT count(*) FILTER (WHERE source <> 'server') AS app, count(*) FILTER (WHERE source = 'server') AS server
     FROM deliveries WHERE last_at >= :from AND via = :type${only ? '' : ' AND account = :id'}`,
    { from: bounds.from, type: service.type, ...(only ? {} : { id }) },
  ))!
  const rate = (name: string) => gauges.series(`service.${name}`, String(id), bounds.from, bounds.to, bounds.step)
  const { driver } = service
  return {
    range: bounds,
    item,
    can: {
      suppress: driver.suppress !== undefined,
      unsuppress: driver.unsuppress !== undefined,
      addDomain: driver.addDomain !== undefined,
      returnPath: driver.setReturnPath !== undefined,
      connect: driver.connect !== undefined,
    },
    secure: ctx.settings.get('general').publicUrl.startsWith('https://'),
    account: snapshots.get(services.key(id, 'account')),
    statistics: snapshots.get(services.key(id, 'statistics')),
    domains: driver.domains ? (snapshots.get(services.key(id, 'domains')) ?? { at: 0, data: [] }) : null,
    sets: snapshots.get(services.key(id, 'sets')),
    suppressed: driver.suppressed ? (snapshots.get(services.key(id, 'suppressed')) ?? { at: 0, data: [] }) : null,
    series: await seriesOf(ctx, service, bounds),
    engagement,
    passages,
    bounceRate: await rate('bounce_rate'),
    complaintRate: await rate('complaint_rate'),
    own: ownDomains(ctx),
  }
}

export function sendingApi(ctx: Context, audit: Audit) {
  const api = new Hono<Env>()
  const { services } = ctx
  const isAdmin = (c: Parameters<Audit>[0]) => c.get('user').role === 'admin'

  api.get('/sending', async (c) => c.json(await sendingOverview(ctx, range(c), isAdmin(c))))
  api.get('/sending/:id', async (c) => c.json(await sendingDetail(ctx, idOf(c), range(c), isAdmin(c))))

  const input = z.object({
    type: z.string().refine(isServiceType, m`Unbekannter Dienst`),
    name: z
      .string()
      .trim()
      .max(60, m`Name ist zu lang`)
      .default(''),
    enabled: z.boolean().default(true),
    config: z.record(z.string(), z.string().max(2000)),
  })
  api.post('/sending', async (c) => {
    const given = await body(c, input)
    const id = await services.save(null, given)
    await audit(c, m`Versanddienst verbunden`, services.find(id).name)
    return c.json({ id })
  })
  api.put('/sending/:id', async (c) => {
    const given = await body(c, input)
    const id = await services.save(idOf(c), given)
    await audit(c, m`Versanddienst geändert`, given.enabled ? services.find(id).name : m`${services.find(id).name}, ausgeschaltet`)
    return c.json({ id })
  })
  api.delete('/sending/:id', async (c) => {
    const name = await services.remove(idOf(c))
    await audit(c, m`Versanddienst getrennt`, name)
    return c.json({ ok: true })
  })
  api.post('/sending/:id/connect', async (c) => {
    const name = await services.connect(idOf(c))
    await audit(c, m`Rückmeldungen eingerichtet`, name)
    return c.json({ ok: true })
  })
  api.post('/sending/:id/refresh', async (c) => {
    const { part } = await body(c, z.object({ part: z.enum(['account', 'domains', 'suppressed', 'statistics']) }))
    return c.json({ note: await services.refresh(idOf(c), part) })
  })

  const host = z
    .string()
    .trim()
    .toLowerCase()
    .refine(isHost, m`Das ist kein gültiger Hostname`)
  const checkReturnPath = (domain: string, value: string | null) => {
    if (value && (value === domain || !isUnder(value, domain))) throw new InputError(m`Der Rückweg muss eine Subdomain von ${domain} sein`)
    return value
  }
  const reload = async (id: number, domain: string) => {
    await services.refresh(id, 'domains')
    if (ownDomains(ctx).includes(domain)) await checkDomain(ctx, domain)
  }
  api.post('/sending/:id/domains', async (c) => {
    const id = idOf(c)
    const { domain, returnPath } = await body(c, z.object({ domain: host, returnPath: host.nullable().default(null) }))
    const service = services.find(id)
    if (!service.driver.addDomain) throw new InputError(m`Bei ${service.name} legst du Domains direkt im Konto an`)
    await service.driver.addDomain(domain, checkReturnPath(domain, returnPath))
    await audit(c, m`Domain beim Versanddienst angelegt`, `${service.name}, ${domain}`)
    await reload(id, domain)
    return c.json({ ok: true })
  })
  api.put('/sending/:id/domains/:domain', async (c) => {
    const id = idOf(c)
    const domain = c.req.param('domain').toLowerCase()
    const { returnPath } = await body(c, z.object({ returnPath: host.nullable() }))
    const service = services.find(id)
    if (!service.driver.setReturnPath) throw new InputError(m`Bei ${service.name} änderst du das direkt im Konto`)
    await service.driver.setReturnPath(domain, checkReturnPath(domain, returnPath))
    await audit(
      c,
      m`Domain beim Versanddienst geändert`,
      returnPath ? `${service.name}, ${domain}, MAIL FROM ${returnPath}` : m`${service.name}, ${domain}, MAIL FROM entfernt`,
    )
    await reload(id, domain)
    return c.json({ ok: true })
  })

  api.post('/sending/:id/suppressed', async (c) => {
    const id = idOf(c)
    const { address, reason } = await body(
      c,
      z.object({ address: z.email(m`Das ist keine gültige Adresse`), reason: z.enum(['bounce', 'complaint']).default('bounce') }),
    )
    const service = services.find(id)
    if (!service.driver.suppress) throw new InputError(m`${SERVICES[service.type].title} nimmt über die API keine Sperren an`)
    await service.driver.suppress(address, reason)
    await audit(c, m`Sperrliste: hinzugefügt`, `${service.name}, ${address}`)
    await services.refresh(id, 'suppressed')
    return c.json({ ok: true })
  })
  api.post('/sending/:id/suppressed/remove', async (c) => {
    const id = idOf(c)
    const { entry } = await body(c, z.object({ entry: z.string().max(500) }))
    const service = services.find(id)
    const found = ctx.snapshots.data<ServiceSuppressed[]>(services.key(id, 'suppressed'))?.find((item) => item.id === entry)
    if (!found || !service.driver.unsuppress) throw new InputError(m`Dieser Eintrag steht nicht mehr auf der Sperrliste`)
    await service.driver.unsuppress(found)
    await audit(c, m`Sperrliste: entfernt`, `${service.name}, ${found.address}`)
    await services.refresh(id, 'suppressed')
    return c.json({ ok: true })
  })

  return api
}
