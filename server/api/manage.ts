import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import { DNS_PROVIDERS, isDnsProvider } from '../../shared/dns.ts'
import { Problem } from '../../shared/problem.ts'
import { isHost, isIp4, isUnder, type RecordEdit } from '../../shared/records.ts'
import { isRoutePreset, routeTitle, ROUTE_PRESETS, serviceOfHost } from '../../shared/routes.ts'
import { m } from '../../shared/speech.ts'
import type { Mailbox, MailDomain, MailRoute } from '../../shared/types.ts'
import type { Context } from '../context.ts'
import { DnsConflict } from '../dns/service.ts'
import { joined, plural } from '../lib/format.ts'
import { InputError, describeError } from '../lib/http.ts'
import { logger } from '../lib/log.ts'
import { checkDomain, checkServer, mailHostname } from '../sources/jobs-checks.ts'
import { aliasesSnapshot, ownDomains, refreshDirectory, routesSnapshot } from '../mail/directory.ts'
import { Refused, body, failure, idOf, type Audit, type Env } from './common.ts'
import * as query from './queries.ts'

const log = logger('api')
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
const edits = z
  .array(edit)
  .min(1, m`Keine Änderung angegeben`)
  .max(60)

const emailAddress = z
  .email(m`Das ist keine gültige Adresse`)
  .max(254)
  .toLowerCase()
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
  comment: z
    .string()
    .trim()
    .max(160, m`Der Kommentar darf höchstens 160 Zeichen haben`),
})

const server = z
  .string()
  .trim()
  .toLowerCase()
  .refine((value) => isHost(value) || isIp4(value), m`Der Server muss ein Hostname oder eine IPv4-Adresse sein`)
const port = z.number().int().min(1).max(65535)
const fallback = z.object({
  target: z.number().int().min(0),
  auto: z.boolean(),
  roundtrip: z.number().int().nullable().default(null),
  control: z.number().int().nullable().default(null),
  fails: z.number().int().min(1).max(20).default(3),
  slow: z.boolean().default(true),
  back: z.enum(['auto', 'hand']).default('auto'),
  goods: z.number().int().min(1).max(20).default(3),
  minutes: z.number().int().min(0).max(1440).default(60),
})
const IMPLICIT_TLS = new Set([465, 2465])

class RouteRisk extends Problem {
  readonly risk: { domain: string; known: boolean; service: number }

  constructor(domain: string, known: boolean, service: { id: number; name: string }) {
    super(
      known
        ? m`${service.name} hat ${domain} noch nicht bestätigt und lehnt E-Mails dieser Domain ab. Sie kämen mit einem Fehler zurück.`
        : m`${service.name} kennt ${domain} noch nicht und lehnt E-Mails dieser Domain ab. Sie kämen mit einem Fehler zurück.`,
    )
    this.risk = { domain, known, service: service.id }
  }
}

export function manageApi(ctx: Context, audit: Audit) {
  const api = new Hono<Env>()
  const mail = () => ctx.clients().mail
  const checkPort = (value: number | undefined) => {
    if (value !== undefined && IMPLICIT_TLS.has(value) && mail().kind === 'mailcow')
      throw new InputError(m`Mailcow verbindet sich nur mit STARTTLS. Nimm Port 587.`)
  }
  const reload = () =>
    refreshDirectory(ctx).catch((error: unknown) => log.warn(m`Mailserver neu einlesen nach einer Änderung: ${describeError(error)}`))

  api.onError((error, c) => {
    if (error instanceof DnsConflict) return c.json({ ...failure(error.text), previews: error.previews }, 409)
    if (error instanceof RouteRisk) return c.json({ ...failure(error.text), risk: error.risk }, 409)
    throw error
  })

  const knownDomain = (name: string) => {
    if (!ownDomains(ctx).includes(name)) throw new HTTPException(404, { message: m`Domain ist nicht eingetragen` })
    return name
  }
  const mailDomain = (name: string): MailDomain => {
    const found = (ctx.snapshots.data<MailDomain[]>('domains') ?? []).find((domain) => domain.name === name)
    if (!found) throw new Refused(404, m`Diese Domain gibt es in ${mail().title} nicht`)
    return found
  }
  const mailboxOf = (address: string): Mailbox => {
    const found = (ctx.snapshots.data<Mailbox[]>('mailboxes') ?? []).find((box) => box.address === address)
    if (!found) throw new HTTPException(404, { message: m`Dieses Postfach gibt es nicht mehr` })
    return found
  }
  const routeOf = (id: number): MailRoute => {
    const found = routesSnapshot(ctx).find((route) => route.id === id)
    if (!found) throw new HTTPException(404, { message: m`Diesen Versandweg gibt es nicht mehr` })
    return found
  }
  const routeName = (id: number | null) => (id ? routeTitle(routeOf(id).host) : m`Direkt`)
  const checkRoute = (id: number | undefined, senders: string[], force: boolean) => {
    if (!id) return
    const { host } = routeOf(id)
    if (force) return
    for (const sender of senders) {
      const found = ctx.services.standing(host, sender)
      if (found && found.state !== 'verified') throw new RouteRisk(sender.split('@').at(-1)!, found.state === 'pending', found.service)
    }
  }

  const recheck = async (names: string[]) => {
    const own = ownDomains(ctx).filter((domain) =>
      names.some((name) => isUnder(name, domain) || isUnder(domain, name) || name.startsWith(`${domain}.`)),
    )
    const host = mailHostname(ctx)
    await Promise.all([...own.map((domain) => checkDomain(ctx, domain)), ...(host && names.includes(host) ? [await checkServer(ctx)] : [])])
  }

  api.get('/domains', async (c) => c.json(await query.domainOverview(ctx)))

  api.post('/domains/:domain/dkim', async (c) => {
    const domain = knownDomain(c.req.param('domain'))
    const input = await body(c, z.object({ replace: z.boolean().default(false) }))
    const before = mailDomain(domain).dkim[0]?.selector ?? null
    if (before && !(input.replace && mail().features.includes('dkim_replace')))
      throw new InputError(m`${mail().title} hat für diese Domain schon einen Schlüssel`)
    const selector = await mail().createDkim(domain, before)
    await audit(c, before ? m`DKIM-Schlüssel ersetzt` : m`DKIM-Schlüssel angelegt`, m`${domain}, Selektor ${selector}`)
    await refreshDirectory(ctx)
    const report = await checkDomain(ctx, domain)
    const records = report.checks.find((entry) => entry.id === 'dkim')?.records ?? []
    return c.json({ edits: records.flatMap((record) => (record.state === 'ok' ? [] : record.edits)) })
  })

  api.post('/domains/:domain/mta-sts', async (c) => {
    const domain = knownDomain(c.req.param('domain'))
    const input = await body(c, z.object({ mode: z.enum(['testing', 'enforce']) }))
    const host = mailHostname(ctx)
    if (!host) throw new InputError(m`Trage zuerst in den Einstellungen den Hostnamen des Mailservers ein`)
    mailDomain(domain)
    if (!mail().setMtaSts) throw new InputError(m`${mail().title} richtet MTA-STS selbst ein`)
    await mail().setMtaSts!(domain, host, input.mode)
    await audit(c, m`MTA-STS eingerichtet`, input.mode === 'enforce' ? m`${domain}, erzwingen` : m`${domain}, Testmodus`)
    const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14)
    const wanted: RecordEdit[] = [
      { type: 'CNAME', name: `mta-sts.${domain}`, remove: { prefix: '' }, add: [host], proxied: false },
      { type: 'TXT', name: `_mta-sts.${domain}`, remove: { prefix: 'v=STSv1' }, add: [`v=STSv1; id=${stamp}`] },
    ]
    return c.json({ edits: wanted })
  })

  api.get('/dns/accounts', (c) => {
    if (c.get('user').role !== 'admin') throw new HTTPException(403, { message: m`Dafür brauchst du Admin-Rechte` })
    return c.json({ accounts: ctx.dns.accounts() })
  })

  const account = z.object({
    provider: z.string().refine(isDnsProvider, m`Unbekannter Anbieter`),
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
    await audit(c, m`DNS-Anbieter verbunden`, saved?.name ?? DNS_PROVIDERS[input.provider].title)
    return c.json(saved)
  })
  api.put('/dns/accounts/:id', async (c) => {
    const input = await body(c, account)
    const saved = await saveAccount(idOf(c), input)
    await audit(c, m`DNS-Anbieter geändert`, saved?.name ?? '')
    return c.json(saved)
  })
  api.delete('/dns/accounts/:id', async (c) => {
    const name = await ctx.dns.remove(idOf(c))
    if (name === null) return c.json({ error: m`Diese Verbindung gibt es nicht mehr` }, 404)
    await audit(c, m`DNS-Anbieter getrennt`, name)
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
        const action =
          change.after.length === 0
            ? m`DNS-Eintrag gelöscht`
            : change.before.length === 0
              ? m`DNS-Eintrag angelegt`
              : m`DNS-Eintrag geändert`
        await audit(c, action, m`${change.type} ${change.name} bei ${preview.account.name}`)
      }
    if (changes.length > 0) {
      await pause(ctx.config.DEMO ? 0 : 1200)
      await recheck(changes.map((change) => change.name)).catch(() => null)
    }
    return c.json({ changes: changes.length })
  })

  api.get('/mailboxes', async (c) => c.json(await query.mailboxOverview(ctx)))

  api.post('/mailboxes', async (c) => {
    const input = await body(
      c,
      mailbox.extend({
        address: emailAddress,
        password: z
          .string()
          .min(1, m`Das Passwort fehlt`)
          .max(500),
        force: z.boolean().default(false),
      }),
    )
    const { address, force, ...draft } = input
    mailDomain(address.split('@')[1]!)
    checkRoute(draft.route, [address], force)
    await mail().addMailbox(address, draft)
    await audit(c, m`Postfach angelegt`, address)
    await reload()
    return c.json({ ok: true })
  })

  api.put('/mailboxes/:address', async (c) => {
    const box = mailboxOf(c.req.param('address').toLowerCase())
    const { force = false, ...input } = await body(c, mailbox.partial())
    checkRoute(input.route, [box.address], force)
    if (input.quota !== undefined && input.quota > 0 && input.quota < box.used)
      throw new InputError(m`Das Postfach belegt schon ${{ bytes: box.used }}`)
    await mail().editMailbox(box.address, input)
    const parts = [
      input.password ? m`neues Passwort` : null,
      input.active === undefined || input.active === box.active ? null : input.active ? m`eingeschaltet` : m`ausgeschaltet`,
      input.route === undefined || (input.route || null) === box.route ? null : m`Versandweg ${routeName(input.route || null)}`,
    ].filter(Boolean)
    await audit(c, m`Postfach geändert`, joined([box.address, ...parts]))
    await reload()
    return c.json({ ok: true })
  })

  api.delete('/mailboxes/:address', async (c) => {
    const box = mailboxOf(c.req.param('address').toLowerCase())
    await mail().deleteMailbox(box.address)
    await audit(c, m`Postfach gelöscht`, m`${box.address}, ${plural(box.messages, m`Nachricht`, m`Nachrichten`)}`)
    await reload()
    return c.json({ ok: true })
  })

  const checkAlias = (input: z.output<typeof alias>) => {
    mailDomain(input.address.split('@')[1]!)
    if (input.target === 'forward' && input.goto.length === 0) throw new InputError(m`Das Ziel fehlt`)
    return input
  }
  api.post('/aliases', async (c) => {
    const input = checkAlias(await body(c, alias))
    await mail().addAlias(input)
    await audit(c, m`Alias angelegt`, input.address)
    await reload()
    return c.json({ ok: true })
  })
  const aliasOf = (id: number) => {
    const found = aliasesSnapshot(ctx).find((entry) => entry.id === id)
    if (!found) throw new HTTPException(404, { message: m`Diesen Alias gibt es nicht mehr` })
    if (found.group) throw new InputError(m`Diesen Alias verwaltet eine Gruppe in ${mail().title}`)
    return found
  }
  api.put('/aliases/:id', async (c) => {
    const known = aliasOf(idOf(c))
    const input = checkAlias(await body(c, alias))
    await mail().editAlias(known.id, input)
    await audit(c, m`Alias geändert`, known.address === input.address ? input.address : m`${known.address} zu ${input.address}`)
    await reload()
    return c.json({ ok: true })
  })
  api.delete('/aliases/:id', async (c) => {
    const known = aliasOf(idOf(c))
    await mail().deleteAlias(known.id)
    await audit(c, m`Alias gelöscht`, known.address)
    await reload()
    return c.json({ ok: true })
  })

  api.get('/routes', async (c) => c.json(await query.routeOverview(ctx)))

  api.post('/routes', async (c) => {
    const input = await body(
      c,
      z.object({
        preset: z.string().refine(isRoutePreset, m`Unbekannter Dienst`),
        host: server,
        port,
        user: z.string().trim().max(500).default(''),
        password: z.string().max(2000).default(''),
        stored: z.number().int().nullable().default(null),
      }),
    )
    let { user, password } = input
    if (input.stored !== null) {
      const service = ctx.services.find(input.stored)
      const login = serviceOfHost(input.host) === service.type ? service.driver.smtpLogin?.(input.host) : null
      if (!login) throw new InputError(m`Der gespeicherte Zugang von ${service.name} passt nicht zu ${input.host}`)
      ;({ user, password } = login)
    } else if (ROUTE_PRESETS[input.preset].pattern && (!user || !password)) throw new InputError(m`Benutzer und Passwort fehlen`)
    checkPort(input.port)
    const same = routesSnapshot(ctx).some((route) => route.host === input.host && route.port === input.port && route.user === user)
    if (same) throw new InputError(m`Diesen Versandweg gibt es schon`)
    const id = await mail().addRoute({ host: input.host, port: input.port, user, password })
    await audit(c, m`Versandweg angelegt`, m`${routeTitle(input.host)}, ${`${input.host}:${input.port}`}`)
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
    checkPort(input.port)
    await mail().editRoute(known.id, { ...input, host: input.host ?? known.host, port: input.port ?? known.port })
    const title = routeTitle(input.host ?? known.host)
    const switched = input.active === undefined || input.active === known.active ? null : input.active
    await audit(c, m`Versandweg geändert`, switched === null ? title : switched ? m`${title}, eingeschaltet` : m`${title}, ausgeschaltet`)
    await reload()
    return c.json({ ok: true })
  })

  api.delete('/routes/:id', async (c) => {
    const known = routeOf(idOf(c))
    const leading = ctx.fallbacks.leadsTo(known.id)
    if (leading) throw new InputError(m`Auf diesen Versandweg weicht ${leading} aus. Ändere zuerst dort den Ausweichweg.`)
    if (ctx.fallbacks.item(known.id)?.move) throw new InputError(m`Stell zuerst zurück, bevor du den Ausweichweg entfernst`)
    const boxes = (ctx.snapshots.data<Mailbox[]>('mailboxes') ?? []).filter((box) => box.route === known.id).map((box) => box.address)
    if (boxes.length > 0) await mail().assignMailboxes(boxes, 0)
    await mail().deleteRoute(known.id)
    await ctx.fallbacks.remove(known.id)
    await audit(c, m`Versandweg gelöscht`, m`${routeTitle(known.host)}, ${`${known.host}:${known.port}`}`)
    await reload()
    return c.json({ ok: true })
  })

  api.put('/routes/:id/fallback', async (c) => {
    const known = routeOf(idOf(c))
    const input = await body(c, fallback)
    const bound = await ctx.fallbacks.save(known, input)
    const title = routeTitle(known.host)
    if (bound) await audit(c, m`Versandweg zugeordnet`, m`${bound}: ${title}`)
    await audit(c, m`Ausweichweg gespeichert`, m`${title} zu ${routeName(input.target || null)}`)
    return c.json({ bound })
  })

  api.delete('/routes/:id/fallback', async (c) => {
    const known = routeOf(idOf(c))
    await ctx.fallbacks.remove(known.id)
    await audit(c, m`Ausweichweg entfernt`, routeTitle(known.host))
    return c.json({ ok: true })
  })

  api.post('/routes/:id/fallback/switch', async (c) => {
    const known = routeOf(idOf(c))
    const { away } = await body(c, z.object({ away: z.boolean() }))
    await ctx.fallbacks.switch(known.id, away, c.get('user').name)
    return c.json({ ok: true })
  })

  api.post('/routes/:id/test', async (c) => {
    const known = routeOf(idOf(c))
    const input = await body(c, z.object({ from: emailAddress, to: emailAddress }))
    if (!mail().testRoute) throw new InputError(m`${mail().title} kann Versandwege nicht testen`)
    const result = await mail().testRoute!(known.id, input.from, input.to)
    await audit(c, m`Versandweg getestet`, m`${routeTitle(known.host)}, von ${input.from} an ${input.to}`)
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
      await mail().assignDomain(mailDomain(input.domain).name, input.route)
      await audit(c, m`Versandweg zugeordnet`, m`${input.domain}: ${routeName(input.route || null)}`)
    }
    if (input.mailboxes.length > 0) {
      const addresses = input.mailboxes.map((address) => mailboxOf(address).address)
      await mail().assignMailboxes(addresses, input.route)
      await audit(c, m`Versandweg zugeordnet`, m`${addresses.join(', ')}: ${input.route ? routeName(input.route) : m`wie die Domain`}`)
    }
    await reload()
    return c.json({ ok: true })
  })

  return api
}
