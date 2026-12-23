import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import { DNS_PROVIDERS, isDnsProvider } from '../../shared/dns.ts'
import { isHost, isIp4, isUnder, type RecordEdit } from '../../shared/records.ts'
import { isRoutePreset, routeTitle, ROUTE_PRESETS, sesHost, sesRegionOf } from '../../shared/routes.ts'
import type { Mailbox, MailDomain, MailRoute, SesIdentity } from '../../shared/types.ts'
import type { Context } from '../context.ts'
import { DnsConflict } from '../dns/service.ts'
import { plural } from '../lib/format.ts'
import { InputError, describeError } from '../lib/http.ts'
import { logger } from '../lib/log.ts'
import { checkDomain, checkServer, mailHostname } from '../sources/jobs-checks.ts'
import { aliasesSnapshot, ownDomains, refreshDirectory, routesSnapshot } from '../sources/jobs-mailcow.ts'
import { refreshIdentities } from '../sources/jobs-ses.ts'
import { body, idOf, type Audit, type Env } from './common.ts'
import * as query from './queries.ts'

const log = logger('api')
const MB = 1_048_576
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const edit = z.object({
  name: z
    .string()
    .trim()
    .toLowerCase()
    .min(1)
    .max(253)
    .transform((value) => value.replace(/\.$/, '')),
  type: z.string().regex(/^[A-Z0-9]{1,12}$/, 'Unbekannter Typ'),
  add: z.array(z.string().max(4000)).max(50),
  remove: z.union([z.array(z.string().max(8000)).max(50), z.object({ prefix: z.string().max(40) })]),
  ttl: z.number().int().min(0).max(604_800).nullable().optional(),
  proxied: z.boolean().optional(),
})
const edits = z.array(edit).min(1, 'Keine Änderung angegeben').max(60)

const emailAddress = z.email('Das ist keine gültige Adresse').max(254).toLowerCase()
const protocol = z.enum(['imap', 'pop3', 'smtp', 'sieve', 'eas', 'dav'])
const limit = z.object({ value: z.number().int().min(1).max(1_000_000), frame: z.enum(['s', 'm', 'h', 'd']) }).nullable()

const mailbox = z.object({
  name: z.string().trim().max(200),
  active: z.boolean(),
  quota: z.number().int().min(0),
  password: z.string().max(500),
  protocols: z.array(protocol),
  webmail: z.boolean(),
  forceTlsIn: z.boolean(),
  forceTlsOut: z.boolean(),
  forcePassword: z.boolean(),
  route: z.number().int().min(0),
  limit,
  force: z.boolean(),
})

const alias = z.object({
  address: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[^\s@]*@[^\s@]+$/, 'Das ist keine gültige Adresse'),
  goto: z.array(emailAddress).max(200),
  target: z.enum(['forward', 'discard', 'spam', 'ham']),
  active: z.boolean(),
  senderAllowed: z.boolean(),
  comment: z.string().trim().max(160, 'Der Kommentar darf höchstens 160 Zeichen haben'),
})

const server = z
  .string()
  .trim()
  .toLowerCase()
  .refine((value) => isHost(value) || isIp4(value), 'Der Server muss ein Hostname oder eine IPv4-Adresse sein')
const port = z
  .number()
  .int()
  .min(1)
  .max(65535)
  .refine((value) => value !== 465 && value !== 2465, 'Mailcow verbindet sich nur mit STARTTLS. Nimm Port 587.')

class RouteRisk extends Error {
  readonly domain: string
  readonly known: boolean

  constructor(domain: string, known: boolean) {
    super(
      known
        ? `Amazon SES hat ${domain} noch nicht bestätigt und lehnt E-Mails dieser Domain ab. Sie kämen mit einem Fehler zurück.`
        : `Amazon SES kennt ${domain} noch nicht und lehnt E-Mails dieser Domain ab. Sie kämen mit einem Fehler zurück.`,
    )
    this.domain = domain
    this.known = known
  }
}

export function manageApi(ctx: Context, audit: Audit) {
  const api = new Hono<Env>()
  const mailcow = () => ctx.clients().mailcow
  const reload = () =>
    refreshDirectory(ctx).catch((error: unknown) => log.warn(`Mailcow neu einlesen nach einer Änderung: ${describeError(error)}`))
  const reloadIdentities = () =>
    refreshIdentities(ctx).catch((error: unknown) => log.warn(`SES neu einlesen nach einer Änderung: ${describeError(error)}`))

  api.onError((error, c) => {
    if (error instanceof DnsConflict) return c.json({ error: error.message, previews: error.previews }, 409)
    if (error instanceof RouteRisk) return c.json({ error: error.message, risk: { domain: error.domain, known: error.known } }, 409)
    throw error
  })

  const knownDomain = (name: string) => {
    if (!ownDomains(ctx).includes(name)) throw new HTTPException(404, { message: 'Domain ist nicht eingetragen' })
    return name
  }
  const mailDomain = (name: string): MailDomain => {
    const found = (ctx.snapshots.data<MailDomain[]>('domains') ?? []).find((domain) => domain.name === name)
    if (!found) throw new HTTPException(404, { message: 'Diese Domain gibt es in Mailcow nicht' })
    return found
  }
  const mailboxOf = (address: string): Mailbox => {
    const found = (ctx.snapshots.data<Mailbox[]>('mailboxes') ?? []).find((box) => box.address === address)
    if (!found) throw new HTTPException(404, { message: 'Dieses Postfach gibt es nicht mehr' })
    return found
  }
  const routeOf = (id: number): MailRoute => {
    const found = routesSnapshot(ctx).find((route) => route.id === id)
    if (!found) throw new HTTPException(404, { message: 'Diesen Versandweg gibt es nicht mehr' })
    return found
  }
  const routeName = (id: number | null) => (id ? routeTitle(routeOf(id).host) : 'Direkt')
  const checkRoute = (id: number | undefined, senders: string[], force: boolean) => {
    if (!id) return
    const { host } = routeOf(id)
    const { ses } = ctx.clients()
    const identities = ctx.snapshots.data<SesIdentity[]>('ses.identities')
    if (force || !identities || !ses.configured || sesRegionOf(host) !== ses.region) return
    for (const sender of senders) {
      const domain = sender.split('@').at(-1)!
      const matching = identities.filter((identity) => identity.name.toLowerCase() === sender || isUnder(domain, identity.name))
      if (!matching.some((identity) => identity.verified)) throw new RouteRisk(domain, matching.length > 0)
    }
  }

  const recheck = async (names: string[]) => {
    const own = ownDomains(ctx).filter((domain) =>
      names.some((name) => isUnder(name, domain) || isUnder(domain, name) || name.startsWith(`${domain}.`)),
    )
    const host = mailHostname(ctx)
    await Promise.all([...own.map((domain) => checkDomain(ctx, domain)), ...(host && names.includes(host) ? [checkServer(ctx)] : [])])
  }

  api.get('/domains', (c) => c.json(query.domainOverview(ctx)))

  api.post('/domains/:domain/dkim', async (c) => {
    const domain = knownDomain(c.req.param('domain'))
    const input = await body(c, z.object({ replace: z.boolean().default(false) }))
    const before = mailDomain(domain).dkim?.selector ?? null
    if (before && !input.replace) throw new InputError('Mailcow hat für diese Domain schon einen Schlüssel')
    const selector = await mailcow().createDkim(domain, before)
    audit(c, before ? 'DKIM-Schlüssel ersetzt' : 'DKIM-Schlüssel angelegt', `${domain}, Selektor ${selector}, 2048 Bit`)
    await refreshDirectory(ctx)
    const report = await checkDomain(ctx, domain)
    const records = report.checks.find((entry) => entry.id === 'dkim')?.records ?? []
    return c.json({ edits: records.flatMap((record) => (record.state === 'ok' ? [] : record.edits)) })
  })

  api.post('/domains/:domain/mta-sts', async (c) => {
    const domain = knownDomain(c.req.param('domain'))
    const input = await body(c, z.object({ mode: z.enum(['testing', 'enforce']) }))
    const host = mailHostname(ctx)
    if (!host) throw new InputError('Trage zuerst in den Einstellungen den Hostnamen des Mailservers ein')
    mailDomain(domain)
    await mailcow().setMtaSts(domain, host, input.mode)
    audit(c, 'MTA-STS eingerichtet', `${domain}, ${input.mode === 'enforce' ? 'erzwingen' : 'Testmodus'}`)
    const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14)
    const wanted: RecordEdit[] = [
      { type: 'CNAME', name: `mta-sts.${domain}`, remove: { prefix: '' }, add: [host], proxied: false },
      { type: 'TXT', name: `_mta-sts.${domain}`, remove: { prefix: 'v=STSv1' }, add: [`v=STSv1; id=${stamp}`] },
    ]
    return c.json({ edits: wanted })
  })

  api.get('/dns/accounts', (c) => {
    if (c.get('user').role !== 'admin') throw new HTTPException(403, { message: 'Dafür brauchst du Admin-Rechte' })
    return c.json({ accounts: ctx.dns.accounts() })
  })

  const account = z.object({
    provider: z.string().refine(isDnsProvider, 'Unbekannter Anbieter'),
    name: z.string().trim().max(60).default(''),
    config: z.record(z.string(), z.string().max(2000)),
  })
  const saveAccount = async (id: number | null, input: z.output<typeof account>) => {
    const saved = await ctx.dns.save(id, input)
    await ctx.dns.learnDelegations([...new Set([...ownDomains(ctx), mailHostname(ctx)].filter(Boolean))])
    return ctx.dns.accounts().find((entry) => entry.id === saved)
  }
  api.post('/dns/accounts', async (c) => {
    const input = await body(c, account)
    const saved = await saveAccount(null, input)
    audit(c, 'DNS-Anbieter verbunden', saved?.name ?? DNS_PROVIDERS[input.provider].title)
    return c.json(saved)
  })
  api.put('/dns/accounts/:id', async (c) => {
    const input = await body(c, account)
    const saved = await saveAccount(idOf(c), input)
    audit(c, 'DNS-Anbieter geändert', saved?.name ?? '')
    return c.json(saved)
  })
  api.delete('/dns/accounts/:id', (c) => {
    const name = ctx.dns.remove(idOf(c))
    if (name === null) return c.json({ error: 'Diese Verbindung gibt es nicht mehr' }, 404)
    audit(c, 'DNS-Anbieter getrennt', name)
    return c.json({ ok: true })
  })

  api.get('/dns/zone', async (c) => c.json(await ctx.dns.zone(knownDomain(c.req.query('domain') ?? ''))))

  api.get('/dns/spread', async (c) => {
    const input = z.object({ type: z.string().max(12), name: z.string().min(1).max(253) }).parse(c.req.query())
    return c.json({ answers: await ctx.dns.spread(input.type, input.name.toLowerCase()) })
  })

  api.post('/dns/preview', async (c) => {
    const input = await body(c, z.object({ edits }))
    return c.json({ previews: await ctx.dns.preview(input.edits) })
  })

  api.post('/dns/apply', async (c) => {
    const input = await body(c, z.object({ edits, expect: z.record(z.string(), z.array(z.string())) }))
    const previews = await ctx.dns.apply(input.edits, input.expect, c.get('user').name)
    const changes = previews.flatMap((preview) => preview.changes)
    for (const preview of previews)
      for (const change of preview.changes) {
        const action = change.after.length === 0 ? 'gelöscht' : change.before.length === 0 ? 'angelegt' : 'geändert'
        audit(c, `DNS-Eintrag ${action}`, `${change.type} ${change.name} bei ${preview.account.name}`)
      }
    if (changes.length > 0) {
      await pause(ctx.config.DEMO ? 0 : 1200)
      await recheck(changes.map((change) => change.name)).catch(() => null)
    }
    return c.json({ changes: changes.length })
  })

  api.get('/mailboxes', (c) => c.json(query.mailboxOverview(ctx)))

  api.post('/mailboxes', async (c) => {
    const input = await body(
      c,
      mailbox.extend({
        address: emailAddress,
        password: z.string().min(1, 'Das Passwort fehlt').max(500),
        force: z.boolean().default(false),
      }),
    )
    const { address, force, ...draft } = input
    mailDomain(address.split('@')[1]!)
    checkRoute(draft.route, [address], force)
    await mailcow().addMailbox(address, draft)
    audit(c, 'Postfach angelegt', address)
    await reload()
    return c.json({ ok: true })
  })

  api.put('/mailboxes/:address', async (c) => {
    const box = mailboxOf(c.req.param('address').toLowerCase())
    const { force = false, ...input } = await body(c, mailbox.partial())
    checkRoute(input.route, [box.address], force)
    if (input.quota !== undefined && input.quota > 0 && input.quota < box.used)
      throw new InputError(`Das Postfach belegt schon ${Math.ceil(box.used / MB).toLocaleString('de-DE')} MB`)
    await mailcow().editMailbox(box.address, input)
    const parts = [
      input.password ? 'neues Passwort' : null,
      input.active === undefined || input.active === box.active ? null : input.active ? 'eingeschaltet' : 'ausgeschaltet',
      input.route === undefined || (input.route || null) === box.route ? null : `Versandweg ${routeName(input.route || null)}`,
    ].filter(Boolean)
    audit(c, 'Postfach geändert', [box.address, ...parts].join(', '))
    await reload()
    return c.json({ ok: true })
  })

  api.delete('/mailboxes/:address', async (c) => {
    const box = mailboxOf(c.req.param('address').toLowerCase())
    await mailcow().deleteMailbox(box.address)
    audit(c, 'Postfach gelöscht', `${box.address}, ${plural(box.messages, 'Nachricht', 'Nachrichten')}`)
    await reload()
    return c.json({ ok: true })
  })

  const checkAlias = (input: z.output<typeof alias>) => {
    mailDomain(input.address.split('@')[1]!)
    if (input.target === 'forward' && input.goto.length === 0) throw new InputError('Das Ziel fehlt')
    return input
  }
  api.post('/aliases', async (c) => {
    const input = checkAlias(await body(c, alias))
    await mailcow().addAlias(input)
    audit(c, 'Alias angelegt', input.address)
    await reload()
    return c.json({ ok: true })
  })
  const aliasOf = (id: number) => {
    const found = aliasesSnapshot(ctx).find((entry) => entry.id === id)
    if (!found) throw new HTTPException(404, { message: 'Diesen Alias gibt es nicht mehr' })
    if (found.group) throw new InputError('Diesen Alias verwaltet eine Gruppe in Mailcow')
    return found
  }
  api.put('/aliases/:id', async (c) => {
    const known = aliasOf(idOf(c))
    const input = checkAlias(await body(c, alias))
    await mailcow().editAlias(known.id, input)
    audit(c, 'Alias geändert', known.address === input.address ? input.address : `${known.address} zu ${input.address}`)
    await reload()
    return c.json({ ok: true })
  })
  api.delete('/aliases/:id', async (c) => {
    const known = aliasOf(idOf(c))
    await mailcow().deleteAlias(known.id)
    audit(c, 'Alias gelöscht', known.address)
    await reload()
    return c.json({ ok: true })
  })

  api.get('/routes', (c) => c.json(query.routeOverview(ctx)))

  api.post('/routes', async (c) => {
    const input = await body(
      c,
      z.object({
        preset: z.string().refine(isRoutePreset, 'Unbekannter Dienst'),
        host: server,
        port,
        user: z.string().trim().max(500).default(''),
        password: z.string().max(2000).default(''),
        stored: z.boolean().default(false),
      }),
    )
    let { user, password } = input
    const region = sesRegionOf(input.host)
    if (input.stored) {
      if (input.preset !== 'ses' || !region || input.host !== sesHost(region))
        throw new InputError('Der gespeicherte Zugang passt nur zu Amazon SES')
      if (!ctx.clients().ses.configured) throw new InputError('Amazon SES ist noch nicht verbunden')
      ;({ user, password } = ctx.clients().ses.smtpLogin(region))
    } else if (ROUTE_PRESETS[input.preset].pattern && (!user || !password)) throw new InputError('Benutzer und Passwort fehlen')
    const same = routesSnapshot(ctx).some((route) => route.host === input.host && route.port === input.port && route.user === user)
    if (same) throw new InputError('Diesen Versandweg gibt es schon')
    const id = await mailcow().addRoute({ host: input.host, port: input.port, user, password })
    audit(c, 'Versandweg angelegt', `${routeTitle(input.host)}, ${input.host}:${input.port}`)
    await reload()
    return c.json({ id })
  })

  api.put('/routes/:id', async (c) => {
    const known = routeOf(idOf(c))
    const input = await body(
      c,
      z.object({
        host: server.optional(),
        port: port.optional(),
        user: z.string().trim().max(500).optional(),
        password: z.string().max(2000).optional(),
        active: z.boolean().optional(),
      }),
    )
    await mailcow().editRoute(known.id, { ...input, host: input.host ?? known.host, port: input.port ?? known.port })
    const switched = input.active === undefined || input.active === known.active ? '' : input.active ? ', eingeschaltet' : ', ausgeschaltet'
    audit(c, 'Versandweg geändert', `${routeTitle(input.host ?? known.host)}${switched}`)
    await reload()
    return c.json({ ok: true })
  })

  api.delete('/routes/:id', async (c) => {
    const known = routeOf(idOf(c))
    const boxes = (ctx.snapshots.data<Mailbox[]>('mailboxes') ?? []).filter((box) => box.route === known.id).map((box) => box.address)
    if (boxes.length > 0) await mailcow().assignMailboxes(boxes, 0)
    await mailcow().deleteRoute(known.id)
    audit(c, 'Versandweg gelöscht', `${routeTitle(known.host)}, ${known.host}:${known.port}`)
    await reload()
    return c.json({ ok: true })
  })

  api.post('/routes/:id/test', async (c) => {
    const known = routeOf(idOf(c))
    const input = await body(c, z.object({ from: emailAddress, to: emailAddress }))
    const result = await mailcow().testRoute(known.id, input.from, input.to)
    audit(c, 'Versandweg getestet', `${routeTitle(known.host)}, von ${input.from} an ${input.to}`)
    return c.json(result)
  })

  api.put('/assignments', async (c) => {
    const input = await body(
      c,
      z.object({
        domain: z.string().toLowerCase().optional(),
        mailboxes: z.array(emailAddress).max(500).default([]),
        route: z.number().int().min(0),
        force: z.boolean().default(false),
      }),
    )
    checkRoute(input.route, [...(input.domain ? [mailDomain(input.domain).name] : []), ...input.mailboxes], input.force)
    if (input.domain) {
      await mailcow().assignDomain(mailDomain(input.domain).name, input.route)
      audit(c, 'Versandweg zugeordnet', `${input.domain}: ${routeName(input.route || null)}`)
    }
    if (input.mailboxes.length > 0) {
      const addresses = input.mailboxes.map((address) => mailboxOf(address).address)
      await mailcow().assignMailboxes(addresses, input.route)
      audit(c, 'Versandweg zugeordnet', `${addresses.join(', ')}: ${input.route ? routeName(input.route) : 'wie die Domain'}`)
    }
    await reload()
    return c.json({ ok: true })
  })

  const mailFrom = z.string().trim().toLowerCase().refine(isHost, 'Das ist kein gültiger Hostname').nullable()
  const checkMailFrom = (domain: string, value: string | null) => {
    if (value && (value === domain || !isUnder(value, domain))) throw new InputError(`MAIL FROM muss eine Subdomain von ${domain} sein`)
    return value
  }
  api.post('/ses/domains', async (c) => {
    const input = await body(
      c,
      z.object({
        domain: z.string().trim().toLowerCase().refine(isHost, 'Das ist keine gültige Domain'),
        mailFrom: mailFrom.default(null),
      }),
    )
    await ctx.clients().ses.addDomain(input.domain, checkMailFrom(input.domain, input.mailFrom))
    audit(c, 'SES-Domain angelegt', input.domain)
    await reloadIdentities()
    if (ownDomains(ctx).includes(input.domain)) await checkDomain(ctx, input.domain)
    return c.json({ ok: true })
  })
  api.put('/ses/domains/:domain', async (c) => {
    const domain = c.req.param('domain').toLowerCase()
    const input = await body(c, z.object({ mailFrom }))
    await ctx.clients().ses.setMailFrom(domain, checkMailFrom(domain, input.mailFrom))
    audit(c, 'SES-Domain geändert', `${domain}, MAIL FROM ${input.mailFrom ?? 'entfernt'}`)
    await reloadIdentities()
    if (ownDomains(ctx).includes(domain)) await checkDomain(ctx, domain)
    return c.json({ ok: true })
  })
  api.post('/ses/domains/refresh', async (c) => {
    await refreshIdentities(ctx)
    return c.json({ ok: true })
  })

  return api
}
