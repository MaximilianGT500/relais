import { addressOf, isSlow, judge, streak, type Bar } from '../../shared/roundtrips.ts'
import { routeTitle } from '../../shared/routes.ts'
import { m, packText, type Text } from '../../shared/speech.ts'
import type {
  FallbackConfig,
  FallbackItem,
  FallbackMove,
  FallbackStay,
  Mailbox,
  MailDomain,
  MailRoute,
  QueueItem,
  RoundtripRun,
} from '../../shared/types.ts'
import type { Context } from '../context.ts'
import { duration, joined, plural } from '../lib/format.ts'
import { InputError, describeError } from '../lib/http.ts'
import { logger } from '../lib/log.ts'
import { ownDomains, refreshDirectory, routesSnapshot } from '../mail/directory.ts'
import type { Roundtrip } from './manager.ts'

const log = logger(m`ausweichweg`)
const MINUTE = 60_000
const RETRY = 500

interface Fallback {
  id: number
  route: number
  config: FallbackConfig
  move: FallbackMove | null
  since: number
}

interface Row {
  id: number
  server: string
  route: number
  target: number
  config: string
  move: string | null
  since: number
}

interface Places {
  domains: string[]
  mailboxes: string[]
}

interface Plan extends Places {
  stays: FallbackStay[]
}

interface Watched {
  item: Roundtrip
  bar: Bar
  runs: RoundtripRun[]
}

const domainOf = (address: string) => address.split('@').at(-1)!.toLowerCase()

export const describePlaces = ({ domains, mailboxes }: Places): Text => {
  const names = [...domains, ...mailboxes]
  if (names.length <= 3) return joined(names)
  const parts = [
    domains.length > 0 ? plural(domains.length, m`Domain`, m`Domains`) : null,
    mailboxes.length > 0 ? plural(mailboxes.length, m`Postfach`, m`Postfächer`) : null,
  ].filter((part) => part !== null)
  return joined(parts)
}

export class Fallbacks {
  readonly #ctx: Context
  #items: Fallback[] = []
  #tail: Promise<unknown> = Promise.resolve()

  constructor(ctx: Context) {
    this.#ctx = ctx
  }

  async load() {
    const server = this.#ctx.clients().mail.kind
    const rows = await this.#ctx.db.all<Row & Record<string, string | number | null>>('SELECT * FROM fallbacks ORDER BY id')
    this.#items = rows
      .filter((row) => row.server === server)
      .map((row) => ({
        id: row.id,
        route: row.route,
        config: { ...(JSON.parse(row.config) as FallbackConfig), target: row.target },
        move: row.move ? (JSON.parse(row.move) as FallbackMove) : null,
        since: row.since,
      }))
  }

  #inTurn<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#tail.then(work, work)
    this.#tail = next.catch(() => {})
    return next
  }

  #route(id: number): MailRoute | null {
    return routesSnapshot(this.#ctx).find((route) => route.id === id) ?? null
  }

  #name(id: number): Text {
    if (id === 0) return m`Direkt`
    const route = this.#route(id)
    return route ? routeTitle(route.host) : m`Unbekannt`
  }

  #domains(): MailDomain[] {
    return this.#ctx.snapshots.data<MailDomain[]>('domains') ?? []
  }

  #boxes(): Mailbox[] {
    return this.#ctx.snapshots.data<Mailbox[]>('mailboxes') ?? []
  }

  #of(route: number): Fallback | null {
    return this.#items.find((item) => item.route === route) ?? null
  }

  known(): { route: MailRoute; item: FallbackItem }[] {
    return this.#items.flatMap((entry) => {
      const route = this.#route(entry.route)
      return route ? [{ route, item: this.#describe(entry, route) }] : []
    })
  }

  item(route: number): FallbackItem | null {
    return this.known().find((entry) => entry.route.id === route)?.item ?? null
  }

  sparesOf(routes: number[]): number[] {
    return this.#items.flatMap(({ route, config, move }) => [
      ...(routes.includes(route) ? [config.target] : []),
      ...(move && routes.includes(config.target) ? [route] : []),
    ])
  }

  titleOfRoundtrip(id: number): Text | null {
    const names = this.#items.filter(({ config }) => config.auto && config.roundtrip === id).map(({ route }) => this.#name(route))
    return names.length > 0 ? joined(names) : null
  }

  #state(entry: Fallback, route: MailRoute) {
    const problem = entry.config.auto ? this.#bond(route, entry.config) : null
    const watched = entry.config.auto && !problem ? this.#watched(entry, route) : null
    const counted = watched ? streak(watched.runs, watched.bar) : { good: 0, bad: 0 }
    return { problem, ...counted, down: watched && counted.bad >= entry.config.fails ? this.#reason(watched) : null }
  }

  #describe(entry: Fallback, route: MailRoute): FallbackItem {
    const state = this.#state(entry, route)
    return {
      ...entry.config,
      ...state,
      title: this.#name(entry.config.target),
      move: entry.move,
      stays: entry.move || state.down ? this.#plan(entry).stays : [],
      blocked: state.down && !entry.move ? this.#blocked(entry) : null,
    }
  }

  #bond(route: MailRoute, config: Pick<FallbackConfig, 'roundtrip' | 'control'>): Text | null {
    const item = this.#ctx.roundtrips.get(config.roundtrip)
    if (!item) return m`Es fehlt eine Testnachricht, die diesen Versandweg prüft`
    if (!item.enabled) return m`Die Testnachricht ${item.name} ist ausgeschaltet`
    const lost = this.#leads(item, route)
    if (lost) return lost
    const control = this.#ctx.roundtrips.get(config.control)
    if (!control) return config.control ? m`Die Gegenprobe gibt es nicht mehr` : null
    if (addressOf(control.config.to) !== addressOf(item.config.to))
      return m`Die Gegenprobe ${control.name} geht an ein anderes Ziel als ${item.name}`
    if (!this.#leads(control, route)) return m`Die Gegenprobe ${control.name} läuft über denselben Versandweg`
    return null
  }

  #leads({ name, config }: Roundtrip, route: MailRoute): Text | null {
    if (config.smtpHost.toLowerCase() === route.host.toLowerCase()) return null
    const from = addressOf(config.from)
    if (ownDomains(this.#ctx).includes(domainOf(addressOf(config.to))))
      return m`Das Ziel von ${name} liegt auf deinem eigenen Server, die Testnachricht nimmt also keinen Versandweg`
    const box = this.#boxes().find((entry) => entry.address === from)
    if (!box) return m`${from} ist kein Postfach auf deinem Mailserver, ${name} prüft diesen Versandweg also nicht`
    if (box.route !== route.id) return m`Das Prüfpostfach ${from} ist diesem Versandweg nicht fest zugeordnet`
    return null
  }

  #watched({ config, since }: Fallback, route: MailRoute): Watched | null {
    const item = this.#ctx.roundtrips.get(config.roundtrip)
    if (!item) return null
    return {
      item,
      bar: { seconds: item.config.seconds, slow: config.slow, direct: item.config.smtpHost.toLowerCase() === route.host.toLowerCase() },
      runs: this.#ctx.roundtrips
        .runs(item.id)
        .filter((run) => run.at >= since)
        .map((run) => (config.control !== null && run.control === null ? { ...run, control: false } : run)),
    }
  }

  #reason({ item, bar, runs }: Watched): Text {
    const last = runs.find((run) => judge(run, bar) === 'bad')
    if (last && isSlow(last, bar.seconds)) return m`Die Testnachricht ${item.name} brauchte zuletzt ${duration(last.deliverMs!)}`
    return m`Die Testnachricht ${item.name}: ${last?.error ?? m`kam nicht an`}`
  }

  #guardsWith({ roundtrip, control }: Pick<FallbackConfig, 'roundtrip' | 'control'>): string[] {
    return [roundtrip, control].flatMap((id) => {
      const item = this.#ctx.roundtrips.get(id)
      return item ? [addressOf(item.config.from)] : []
    })
  }

  #plan({ id, route, config: { target } }: Pick<Fallback, 'id' | 'route' | 'config'>): Plan {
    const host = target === 0 ? null : (this.#route(target)?.host ?? null)
    const guards = new Set(this.#items.flatMap((item) => this.#guardsWith(item.config)))
    const stays: FallbackStay[] = []
    const guest = (name: string, kind: 'domains' | 'mailboxes') =>
      this.#items.find((other) => other.id !== id && other.config.target === route && other.move?.[kind].includes(name))
    const goes = (name: string, kind: 'domains' | 'mailboxes'): boolean => {
      const other = guest(name, kind)
      if (other) {
        stays.push({ name, reason: m`Weicht schon von ${this.#name(other.route)} hierher aus` })
        return false
      }
      const found = host ? this.#ctx.services.standing(host, name) : null
      if (!found || found.state === 'verified') return true
      stays.push({
        name,
        reason:
          found.state === 'pending'
            ? m`${found.service.name} hat die Domain noch nicht bestätigt`
            : m`${found.service.name} kennt die Domain nicht`,
      })
      return false
    }
    const domains = this.#domains()
      .filter((domain) => domain.route === route)
      .map((domain) => domain.name)
      .filter((name) => goes(name, 'domains'))
    const stuck = new Set(
      this.#domains()
        .filter((domain) => domain.route === route && !domains.includes(domain.name))
        .map((domain) => domain.name),
    )
    const mailboxes = this.#boxes()
      .filter((box) => box.route === route && !guards.has(box.address))
      .filter((box) => {
        if (target !== 0 || !stuck.has(box.domain)) return goes(box.address, 'mailboxes')
        stays.push({ name: box.address, reason: m`Folgt ohne eigenen Weg der Domain, und die bleibt hier` })
        return false
      })
      .map((box) => box.address)
    return { domains, mailboxes, stays }
  }

  #blocked(entry: Fallback): Text | null {
    const { target } = entry.config
    if (target === 0) return null
    const route = this.#route(target)
    if (!route) return m`Den Ausweichweg gibt es nicht mehr`
    if (!route.active) return m`Der Ausweichweg ${this.#name(target)} ist ausgeschaltet`
    const own = this.#of(target)
    if (own && (own.move || this.#state(own, route).down)) return m`Der Ausweichweg ${this.#name(target)} ist selbst gestört`
    return null
  }

  async #store(entry: Fallback) {
    await this.#ctx.db.run('UPDATE fallbacks SET move = ?, since = ? WHERE id = ?', [
      entry.move && JSON.stringify(entry.move),
      entry.since,
      entry.id,
    ])
  }

  async #audit(actor: string, action: Text, detail: Text) {
    await this.#ctx.db.run('INSERT INTO audit (at, actor, action, detail, ip) VALUES (?, ?, ?, ?, ?)', [
      Date.now(),
      actor,
      packText(action),
      packText(detail),
      null,
    ])
  }

  async #assign(places: Places, route: number) {
    const { mail } = this.#ctx.clients()
    const done: Places = { domains: [], mailboxes: [] }
    let problem: Text | null = null
    for (const domain of places.domains) {
      try {
        await mail.assignDomain(domain, route)
        done.domains.push(domain)
      } catch (error) {
        problem = describeError(error)
      }
    }
    if (places.mailboxes.length > 0) {
      try {
        await mail.assignMailboxes(places.mailboxes, route)
        done.mailboxes = places.mailboxes
      } catch (error) {
        problem = describeError(error)
      }
    }
    return { done, problem }
  }

  #on({ domains, mailboxes }: Places, route: number): Places {
    const there = (place: { route: number | null } | undefined) => place !== undefined && (place.route ?? 0) === route
    return {
      domains: domains.filter((name) => there(this.#domains().find((domain) => domain.name === name))),
      mailboxes: mailboxes.filter((address) => there(this.#boxes().find((box) => box.address === address))),
    }
  }

  async #landed(places: Places, route: number): Promise<Places> {
    try {
      await refreshDirectory(this.#ctx)
    } catch {
      return places
    }
    return this.#on(places, route)
  }

  async #resend(places: Places) {
    const { mail } = this.#ctx.clients()
    const affected = (item: QueueItem) =>
      item.queue !== 'hold' &&
      item.sender !== null &&
      (places.mailboxes.includes(item.sender.toLowerCase()) || places.domains.includes(domainOf(item.sender)))
    try {
      const ids = (await mail.queue()).filter(affected).map((item) => item.id)
      if (ids.length > 0) await mail.queueAction('deliver', ids.slice(0, RETRY))
    } catch (error) {
      log.warn(m`Wartende Nachrichten ließen sich nicht anstoßen: ${describeError(error)}`)
    }
  }

  async #leave(entry: Fallback, by: FallbackMove['by'], actor: string, reason: Text | null): Promise<void> {
    await refreshDirectory(this.#ctx)
    const blocked = this.#blocked(entry)
    if (blocked) throw new InputError(blocked)
    const { domains, mailboxes, stays } = this.#plan(entry)
    if (domains.length + mailboxes.length === 0) {
      if (entry.move) return
      if (stays.length === 0) throw new InputError(m`Über diesen Versandweg sendet gerade niemand`)
      throw new InputError(m`Niemand kann ausweichen. ${stays[0]!.name}: ${stays[0]!.reason}`)
    }
    const before = entry.move
    const target = this.#name(entry.config.target)
    entry.move = {
      ...(before ?? { at: Date.now(), by, actor, reason, target }),
      domains: [...new Set([...(before?.domains ?? []), ...domains])],
      mailboxes: [...new Set([...(before?.mailboxes ?? []), ...mailboxes])],
    }
    if (!before) entry.since = entry.move.at
    await this.#store(entry)
    const { done: told, problem } = await this.#assign({ domains, mailboxes }, entry.config.target)
    const done = problem === null ? told : await this.#landed({ domains, mailboxes }, entry.config.target)
    const moved = (names: string[], tried: string[], done: string[]) => names.filter((name) => !tried.includes(name) || done.includes(name))
    entry.move = {
      ...entry.move,
      domains: moved(entry.move.domains, domains, done.domains),
      mailboxes: moved(entry.move.mailboxes, mailboxes, done.mailboxes),
    }
    if (entry.move.domains.length + entry.move.mailboxes.length === 0) entry.move = null
    await this.#store(entry)
    await refreshDirectory(this.#ctx).catch((error: unknown) => log.warn(m`Mailserver neu einlesen: ${describeError(error)}`))
    if (done.domains.length + done.mailboxes.length > 0) {
      await this.#audit(actor, m`Ausweichweg genommen`, m`${this.#name(entry.route)} zu ${target}: ${describePlaces(done)}`)
      await this.#resend(done)
    }
    if (problem) throw new InputError(m`Nicht alles ließ sich umstellen: ${problem}`)
  }

  async #return(entry: Fallback, actor: string): Promise<void> {
    const { move } = entry
    if (!move) return
    await refreshDirectory(this.#ctx)
    const route = this.#route(entry.route)
    if (!route) throw new InputError(m`Diesen Versandweg gibt es nicht mehr`)
    if (!route.active) throw new InputError(m`Schalte den Versandweg ${this.#name(entry.route)} zuerst wieder ein`)
    const { domains, mailboxes } = this.#on(move, entry.config.target)
    const { done, problem } = await this.#assign({ domains, mailboxes }, entry.route)
    const rest = {
      domains: domains.filter((name) => !done.domains.includes(name)),
      mailboxes: mailboxes.filter((name) => !done.mailboxes.includes(name)),
    }
    entry.move = rest.domains.length + rest.mailboxes.length > 0 ? { ...move, ...rest } : null
    if (!entry.move) entry.since = Date.now()
    await this.#store(entry)
    await refreshDirectory(this.#ctx).catch((error: unknown) => log.warn(m`Mailserver neu einlesen: ${describeError(error)}`))
    if (!entry.move || done.domains.length + done.mailboxes.length > 0)
      await this.#audit(
        actor,
        m`Ausweichweg beendet`,
        done.domains.length + done.mailboxes.length > 0
          ? m`Zurück zu ${this.#name(entry.route)}: ${describePlaces(done)}`
          : m`Zurück zu ${this.#name(entry.route)}, die Zuordnungen waren schon von Hand geändert`,
      )
    if (problem) throw new InputError(m`Nicht alles ließ sich umstellen: ${problem}`)
  }

  async #confirm(entry: Fallback, route: MailRoute) {
    const watched = this.#watched(entry, route)
    const { roundtrips } = this.#ctx
    const control = roundtrips.get(entry.config.control)
    const last = watched && roundtrips.runs(watched.item.id)[0]
    if (!watched || !control || !last || last.at < entry.since || last.control !== null || judge(last, watched.bar) !== 'bad') return
    const recent = roundtrips.runs(control.id)[0]
    const proof = recent && recent.at >= last.at ? recent : await roundtrips.measure(control.id).catch(() => null)
    const good = proof !== null && judge(proof, { seconds: control.config.seconds, slow: entry.config.slow }) === 'good'
    await roundtrips.note(watched.item.id, last.ref, good)
  }

  async check(roundtrip: number) {
    for (const { id } of this.#items.filter(({ config }) => config.auto && config.roundtrip === roundtrip)) {
      const now = () => {
        const entry = this.#items.find((item) => item.id === id)
        const route = entry && this.#route(entry.route)
        return entry && route && !this.#bond(route, entry.config) ? { entry, route } : null
      }
      const before = now()
      if (!before) continue
      await this.#confirm(before.entry, before.route)
      await this.#inTurn(async () => {
        const current = now()
        if (current) await this.#decide(current.entry, current.route)
      })
    }
  }

  async #decide(entry: Fallback, route: MailRoute) {
    const watched = this.#watched(entry, route)
    if (!watched) return
    const { good, bad } = streak(watched.runs, watched.bar)
    const { config, move } = entry
    if (bad >= config.fails) {
      if (move) {
        const { domains, mailboxes } = this.#plan(entry)
        if (move.by === 'hand' || domains.length + mailboxes.length === 0) return
      }
      await this.#leave(entry, 'auto', 'Relais', this.#reason(watched)).catch((error: unknown) => {
        if (!(error instanceof InputError)) throw error
        log.warn(m`${this.#name(entry.route)}: ${error.text}`)
      })
      if (!move && entry.move) log.warn(m`${this.#name(entry.route)} weicht auf ${this.#name(config.target)} aus`)
      return
    }
    if (move?.by !== 'auto' || config.back !== 'auto') return
    if (good < config.goods || Date.now() - move.at < config.minutes * MINUTE) return
    await this.#return(entry, 'Relais')
    log.info(m`${this.#name(entry.route)} wird wieder benutzt`)
  }

  switch(route: number, away: boolean, actor: string): Promise<void> {
    return this.#inTurn(async () => {
      const entry = this.#of(route)
      if (!entry) throw new InputError(m`Für diesen Versandweg ist kein Ausweichweg eingerichtet`)
      if (away && entry.move) throw new InputError(m`Dieser Versandweg weicht schon aus`)
      if (!away && !entry.move) throw new InputError(m`Dieser Versandweg weicht gerade nicht aus`)
      await (away ? this.#leave(entry, 'hand', actor, null) : this.#return(entry, actor))
    })
  }

  #loose(route: MailRoute, config: FallbackConfig): string | null {
    const item = config.auto ? this.#ctx.roundtrips.get(config.roundtrip) : null
    if (!item || item.config.smtpHost.toLowerCase() === route.host.toLowerCase()) return null
    if (ownDomains(this.#ctx).includes(domainOf(addressOf(item.config.to)))) return null
    const from = addressOf(item.config.from)
    const box = this.#boxes().find((entry) => entry.address === from)
    return box && box.route !== route.id ? from : null
  }

  async #bind(route: MailRoute, config: FallbackConfig): Promise<string | null> {
    const address = this.#loose(route, config)
    if (!address) return null
    const item = this.#ctx.roundtrips.find(config.roundtrip!)
    const other = this.#items.find(
      (entry) =>
        entry.route !== route.id && entry.config.auto && this.#guardsWith(entry.config).includes(address) && this.#route(entry.route),
    )
    if (other)
      throw new InputError(m`${address} prüft schon ${this.#name(other.route)}. Nimm für ${item.name} ein eigenes Postfach als Absender.`)
    const found = this.#ctx.services.standing(route.host, address)
    if (found && found.state !== 'verified')
      throw new InputError(m`${found.service.name} kennt ${domainOf(address)} nicht, das Prüfpostfach kann darüber also nicht senden`)
    await this.#ctx.clients().mail.assignMailboxes([address], route.id)
    await refreshDirectory(this.#ctx)
    return address
  }

  save(route: MailRoute, config: FallbackConfig): Promise<string | null> {
    return this.#inTurn(async () => {
      const known = this.#of(route.id)
      if (known?.move && known.config.target !== config.target)
        throw new InputError(m`Stell zuerst zurück, bevor du den Ausweichweg wechselst`)
      if (config.target === route.id) throw new InputError(m`Ein Versandweg kann nicht auf sich selbst ausweichen`)
      if (config.target !== 0 && !this.#route(config.target)) throw new InputError(m`Den Ausweichweg gibt es nicht mehr`)
      if (config.control !== null && config.control === config.roundtrip)
        throw new InputError(m`Die Gegenprobe muss eine andere Testnachricht sein`)
      const bound = await this.#bind(route, config)
      const problem = config.auto ? this.#bond(route, config) : null
      if (problem) throw new InputError(problem)
      const { target, ...rest } = config
      const { db } = this.#ctx
      const at = Date.now()
      if (known)
        await db.run('UPDATE fallbacks SET target = ?, config = ?, since = ? WHERE id = ?', [
          target,
          JSON.stringify(rest),
          known.move ? known.since : at,
          known.id,
        ])
      else
        await db.insert('fallbacks', {
          server: this.#ctx.clients().mail.kind,
          route: route.id,
          target,
          config: JSON.stringify(rest),
          since: at,
          created_at: at,
        })
      await this.load()
      return bound
    })
  }

  remove(route: number): Promise<void> {
    return this.#inTurn(async () => {
      const known = this.#of(route)
      if (!known) return
      if (known.move) throw new InputError(m`Stell zuerst zurück, bevor du den Ausweichweg entfernst`)
      await this.#ctx.db.run('DELETE FROM fallbacks WHERE id = ?', [known.id])
      await this.load()
    })
  }

  guardOf(id: number): Text | null {
    const found = this.#items.find(({ config }) => config.auto && (config.roundtrip === id || config.control === id))
    return found ? this.#name(found.route) : null
  }

  leadsTo(target: number): Text | null {
    const found = this.#items.find((item) => item.config.target === target && this.#route(item.route))
    return found ? this.#name(found.route) : null
  }
}
