import { createHash } from 'node:crypto'
import { m } from '../../shared/speech.ts'
import type { BanInfo, DkimKey, MailAlias, Mailbox, MailDomain, MailFeature, MailRoute, QueueItem } from '../../shared/types.ts'
import { domainOf } from '../ingest/ledger.ts'
import { InputError } from '../lib/http.ts'
import { Problem } from '../../shared/problem.ts'
import { classifyFailure } from '../parsers/failure.ts'
import { detectProvider } from '../parsers/provider.ts'
import type { Settings } from '../settings.ts'
import { escaped, indexed, Jmap, keysOf, listOf, members, type JmapObject } from './jmap.ts'
import type { AliasDraft, MailboxDraft, MailServer, PasswordPolicy, QueueAction, RouteDraft } from './types.ts'

const FEATURES: MailFeature[] = ['bans', 'catch_all', 'comments', 'dkim_rotation', 'reports']
const HOUR = 3_600_000

interface Rule {
  if: string
  then: string
}

interface Expression {
  match?: Record<string, Rule>
  else: string
}

interface Address {
  name: string
  domainId: string
  enable?: boolean
  description?: string | null
}

interface AliasPlace {
  kind: 'account' | 'list' | 'catchall'
  owner: string
  key: string
}

const LOCAL: Rule = { if: 'is_local_domain(rcpt_domain)', then: "'local'" }
const MARK = 'Relais'

const surrogate = (...parts: string[]) => Number.parseInt(createHash('sha1').update(parts.join('\n')).digest('hex').slice(0, 12), 16)
const time = (value: unknown) => (typeof value === 'string' ? Date.parse(value) || null : null)
const text = (value: unknown) => (typeof value === 'string' ? value : '')
const quoted = (value: string) => `'${value.replaceAll("'", '')}'`
const nameIn = (value: string) => /^\s*'([^']*)'\s*$/.exec(value)?.[1] ?? null
const conditionFor = (sender: string) => (sender.includes('@') ? `sender == ${quoted(sender)}` : `sender_domain == ${quoted(sender)}`)
const senderIn = (condition: string) => /^\s*sender(?:_domain)?\s*==\s*'([^']+)'\s*$/.exec(condition)?.[1]?.toLowerCase() ?? null

function dkimOf(entry: JmapObject): DkimKey {
  const rsa = !text(entry['@type']).includes('Ed25519')
  return {
    selector: text(entry.selector),
    length: rsa ? '2048' : 'ed25519',
    record: `v=DKIM1; k=${rsa ? 'rsa' : 'ed25519'}; h=sha256; p=${text(entry.publicKey).replace(/\s+/g, '')}`,
  }
}

function reasonOf(status: Record<string, unknown>): string | null {
  const parts = [status.responseCode, status.responseEnhanced, status.responseMessage].filter(Boolean)
  const said = parts.length > 0 ? parts.join(' ') : text(status.errorMessage)
  const host = text(status.responseHostname)
  return said ? `${host ? `${host}: ` : ''}${said}` : text(status.errorType) || null
}

export class StalwartClient implements MailServer {
  readonly kind = 'stalwart'
  readonly title = 'Stalwart'
  readonly features = FEATURES
  readonly jmap: Jmap
  #writable: boolean | null = null
  readonly #aliases = new Map<number, AliasPlace>()
  readonly #routes = new Map<number, { id: string; name: string }>()

  constructor(settings: Settings['stalwart']) {
    this.jmap = new Jmap(settings)
  }

  get configured() {
    return this.jmap.configured
  }

  retry() {
    this.jmap.retry()
    this.#writable = null
  }

  async version(): Promise<string | null> {
    await this.jmap.session()
    return null
  }

  async writable(): Promise<boolean> {
    if (this.#writable !== null) return this.#writable
    this.#writable = await this.jmap.calls([['x:Account/set', {}]]).then(
      () => true,
      (error: unknown) => {
        if (error instanceof InputError) return false
        throw error
      },
    )
    return this.#writable
  }

  async passwordPolicy(): Promise<PasswordPolicy | null> {
    return { length: 8, letters: false, numbers: false, mixedCase: false, special: false }
  }

  async #domainNames(): Promise<Map<string, string>> {
    return new Map((await this.jmap.all('Domain')).map((entry) => [entry.id, text(entry.name).toLowerCase()]))
  }

  async #domainId(name: string): Promise<string> {
    const found = [...(await this.#domainNames())].find(([, known]) => known === name.toLowerCase())?.[0]
    if (!found) throw new InputError(m`Die Domain ${name} gibt es in Stalwart nicht`)
    return found
  }

  async #users(): Promise<JmapObject[]> {
    return (await this.jmap.all('Account')).filter((entry) => entry['@type'] === 'User')
  }

  async #user(address: string): Promise<JmapObject> {
    const found = (await this.#users()).find((entry) => text(entry.emailAddress).toLowerCase() === address)
    if (!found) throw new InputError(m`Dieses Postfach gibt es nicht mehr`)
    return found
  }

  async domains(): Promise<MailDomain[]> {
    const [domains, accounts, lists, signatures, senders] = await Promise.all([
      this.jmap.all('Domain'),
      this.#users(),
      this.jmap.all('MailingList'),
      this.jmap.all('DkimSignature'),
      this.#senders(),
    ])
    return domains.map((entry) => {
      const name = text(entry.name).toLowerCase()
      const own = accounts.filter((account) => account.domainId === entry.id)
      const aliases = accounts.flatMap((account) => listOf<Address>(account.aliases)).filter((alias) => alias.domainId === entry.id)
      const keys = signatures
        .filter((signature) => signature.domainId === entry.id && ['active', 'pending'].includes(text(signature.stage)))
        .filter((signature) => text(signature['@type']).startsWith('Dkim1'))
        .sort((a, b) => Number(text(a['@type']).includes('Ed25519')) - Number(text(b['@type']).includes('Ed25519')))
        .map(dkimOf)
      const used = own.reduce((sum, account) => sum + (Number(account.usedDiskQuota) || 0), 0)
      return {
        name,
        active: entry.enable !== false,
        mailboxes: own.length,
        maxMailboxes: 0,
        aliases: aliases.length + lists.filter((list) => list.domainId === entry.id).length + (entry.catchAllAddress ? 1 : 0),
        maxAliases: 0,
        bytes: used,
        quota: 0,
        quotaLeft: 0,
        mailboxQuota: 0,
        defaultQuota: 0,
        messages: 0,
        route: senders.get(name) ?? null,
        backup: false,
        dkim: keys,
      }
    })
  }

  async mailboxes(): Promise<Mailbox[]> {
    const [accounts, senders] = await Promise.all([this.#users(), this.#senders()])
    return accounts.map((entry) => {
      const address = text(entry.emailAddress).toLowerCase()
      const quota = Number((entry.quotas as Record<string, unknown> | undefined)?.maxDiskQuota) || 0
      return {
        address,
        name: text(entry.description),
        domain: domainOf(address) ?? '',
        active: true,
        quota,
        quotaMax: 0,
        used: Number(entry.usedDiskQuota) || 0,
        messages: 0,
        protocols: [],
        webmail: false,
        forceTlsIn: false,
        forceTlsOut: false,
        forcePassword: false,
        shared: false,
        login: address,
        route: senders.get(address) ?? null,
        lastImap: null,
        lastSmtp: null,
        lastPop3: null,
        lastSogo: null,
        limit: null,
        limitInherited: false,
        created: text(entry.createdAt) || null,
      }
    })
  }

  async aliases(): Promise<MailAlias[]> {
    const [domains, accounts, lists] = await Promise.all([this.jmap.all('Domain'), this.#users(), this.jmap.all('MailingList')])
    const names = new Map(domains.map((entry) => [entry.id, text(entry.name).toLowerCase()]))
    const found: MailAlias[] = []
    this.#aliases.clear()
    const add = (place: AliasPlace, alias: Pick<MailAlias, 'address' | 'goto' | 'active' | 'comment'> & { catchAll?: boolean }) => {
      const id = surrogate(place.kind, place.owner, place.key)
      this.#aliases.set(id, place)
      found.push({
        ...alias,
        id,
        domain: domainOf(alias.address) ?? '',
        target: 'forward',
        catchAll: alias.catchAll ?? false,
        senderAllowed: place.kind === 'account',
        group: null,
      })
    }
    for (const account of accounts) {
      const goto = [text(account.emailAddress).toLowerCase()]
      for (const alias of listOf<Address>(account.aliases)) {
        const address = `${alias.name}@${names.get(alias.domainId) ?? ''}`.toLowerCase()
        add(
          { kind: 'account', owner: account.id, key: address },
          { address, goto, active: alias.enable !== false, comment: alias.description ?? '' },
        )
      }
    }
    for (const list of lists) {
      const address = (text(list.emailAddress) || `${text(list.name)}@${names.get(text(list.domainId)) ?? ''}`).toLowerCase()
      add(
        { kind: 'list', owner: list.id, key: '' },
        { address, goto: keysOf(list.recipients), active: true, comment: text(list.description) },
      )
    }
    for (const domain of domains) {
      const target = text(domain.catchAllAddress).toLowerCase()
      if (!target) continue
      const address = `@${text(domain.name).toLowerCase()}`
      add({ kind: 'catchall', owner: domain.id, key: '' }, { address, goto: [target], active: true, comment: '', catchAll: true })
    }
    return found
  }

  async #strategy(): Promise<{ rules: Rule[]; otherwise: string }> {
    const expression = (await this.jmap.single('MtaOutboundStrategy')).route as Expression
    const rules = Object.entries(expression.match ?? {})
      .sort((a, b) => Number(a[0]) - Number(b[0]))
      .map(([, rule]) => rule)
    return { rules, otherwise: expression.else }
  }

  async #relays(): Promise<JmapObject[]> {
    const relays = (await this.jmap.all('MtaRoute')).filter((entry) => entry['@type'] === 'Relay')
    this.#routes.clear()
    for (const entry of relays) this.#routes.set(surrogate('route', entry.id), { id: entry.id, name: text(entry.name) })
    return relays
  }

  async #senders(): Promise<Map<string, number>> {
    const [{ rules, otherwise }, relays, domains] = await Promise.all([this.#strategy(), this.#relays(), this.#domainNames()])
    const ids = new Map(relays.map((entry) => [text(entry.name), surrogate('route', entry.id)]))
    const found = new Map<string, number>()
    const everyone = ids.get(nameIn(otherwise) ?? '')
    if (everyone !== undefined) for (const name of domains.values()) found.set(name, everyone)
    for (const rule of rules.toReversed()) {
      const sender = senderIn(rule.if)
      if (!sender) continue
      const id = ids.get(nameIn(rule.then) ?? '')
      if (id === undefined) found.delete(sender)
      else found.set(sender, id)
    }
    return found
  }

  async routes(): Promise<MailRoute[]> {
    return (await this.#relays()).map((entry) => ({
      id: surrogate('route', entry.id),
      host: text(entry.host).toLowerCase(),
      port: Number(entry.port) || 25,
      user: text((entry.auth as Record<string, unknown> | undefined)?.username),
      active: true,
    }))
  }

  async queue(): Promise<QueueItem[]> {
    return (await this.jmap.all('QueuedMessage')).flatMap((entry) => {
      const recipients = Object.entries((entry.recipients ?? {}) as Record<string, { retryCount: number; status: Record<string, unknown> }>)
      const open = recipients.filter(([, { status }]) => !['Completed', 'PermanentFailure'].includes(text(status?.['@type'])))
      if (open.length === 0) return []
      const waiting = open.some(([, { status, retryCount }]) => status['@type'] === 'TemporaryFailure' || retryCount > 0)
      return [
        {
          id: entry.id,
          queue: waiting ? 'deferred' : 'active',
          at: time(entry.createdAt) ?? 0,
          size: Number(entry.size) || 0,
          sender: text(entry.returnPath).replace(/^<>$/, '').toLowerCase(),
          message: null,
          recipients: open.map(([address, { status }]) => {
            const reason = status['@type'] === 'TemporaryFailure' ? reasonOf(status) : null
            const host = text(status.responseHostname) || null
            return {
              address: address.toLowerCase(),
              reason,
              category: reason ? classifyFailure({ text: reason, dsn: text(status.responseEnhanced) || '4.0.0' }).category : null,
              provider: detectProvider(host, domainOf(address)),
            }
          }),
        },
      ]
    })
  }

  async queueAction(action: QueueAction, ids: string[]): Promise<void> {
    if (action === 'delete') return void (await this.jmap.set('QueuedMessage', { destroy: ids }))
    if (action !== 'deliver' && action !== 'flush') throw new InputError(m`Stalwart kann Nachrichten nicht einzeln anhalten`)
    const messages = (await this.jmap.all('QueuedMessage')).filter((entry) => action === 'flush' || ids.includes(entry.id))
    const now = `${new Date().toISOString().slice(0, 19)}Z`
    for (let start = 0; start < messages.length; start += 100) {
      const update = Object.fromEntries(
        messages.slice(start, start + 100).map((entry) => [
          entry.id,
          {
            nextRetry: now,
            ...Object.fromEntries(
              Object.entries((entry.recipients ?? {}) as Record<string, { status: Record<string, unknown> }>)
                .filter(([, { status }]) => ['Scheduled', 'TemporaryFailure'].includes(text(status?.['@type'])))
                .map(([address]) => [`recipients/${escaped(address)}/retryDue`, now]),
            ),
          },
        ]),
      )
      await this.jmap.set('QueuedMessage', { update })
    }
  }

  async bans(): Promise<BanInfo> {
    const entries = await this.jmap.all('BlockedIp')
    const active = entries.flatMap((entry) => {
      const until = time(entry.expiresAt)
      return until ? [{ network: text(entry.address), until: new Date(until).toISOString(), leaving: until - Date.now() < HOUR / 12 }] : []
    })
    return {
      banTime: null,
      maxAttempts: null,
      active,
      permanent: entries.filter((entry) => !entry.expiresAt).map((entry) => text(entry.address)),
    }
  }

  async unban(network: string): Promise<void> {
    const ids = (await this.jmap.all('BlockedIp')).filter((entry) => text(entry.address) === network).map((entry) => entry.id)
    if (ids.length === 0) throw new InputError(m`Diese Adresse ist nicht mehr gesperrt`)
    await this.jmap.set('BlockedIp', { destroy: ids })
    await this.jmap.act('ReloadBlockedIps')
  }

  async addMailbox(address: string, draft: MailboxDraft): Promise<void> {
    const [name, domain] = address.split('@') as [string, string]
    await this.jmap.set('Account', {
      create: {
        a: {
          '@type': 'User',
          name,
          domainId: await this.#domainId(domain),
          description: draft.name || null,
          credentials: indexed([{ '@type': 'Password', secret: draft.password }]),
          ...(draft.quota > 0 ? { quotas: { maxDiskQuota: draft.quota } } : {}),
        },
      },
    })
    if (draft.route) await this.assignMailboxes([address], draft.route)
  }

  async editMailbox(address: string, draft: Partial<MailboxDraft>): Promise<void> {
    const account = await this.#user(address)
    const password = Object.entries((account.credentials ?? {}) as Record<string, Record<string, unknown>>).find(
      ([, credential]) => credential['@type'] === 'Password',
    )?.[0]
    const patch = {
      ...(draft.name === undefined ? {} : { description: draft.name || null }),
      ...(draft.quota === undefined
        ? {}
        : { quotas: { ...(account.quotas as object), maxDiskQuota: draft.quota > 0 ? draft.quota : null } }),
      ...(draft.password
        ? password === undefined
          ? { credentials: indexed([{ '@type': 'Password', secret: draft.password }]) }
          : { [`credentials/${password}/secret`]: draft.password }
        : {}),
    }
    if (patch.quotas?.maxDiskQuota === null) delete (patch.quotas as { maxDiskQuota?: number | null }).maxDiskQuota
    if (Object.keys(patch).length > 0) await this.jmap.set('Account', { update: { [account.id]: patch } })
    if (draft.route !== undefined) await this.assignMailboxes([address], draft.route)
  }

  async deleteMailbox(address: string): Promise<void> {
    await this.jmap.set('Account', { destroy: [(await this.#user(address)).id] })
    await this.#assign([address], 0)
  }

  async #place(id: number): Promise<AliasPlace> {
    if (!this.#aliases.has(id)) await this.aliases()
    const place = this.#aliases.get(id)
    if (!place) throw new InputError(m`Diesen Alias gibt es nicht mehr`)
    return place
  }

  async addAlias(draft: AliasDraft): Promise<void> {
    const [name = '', domain = ''] = draft.address.split('@')
    const domainId = await this.#domainId(domain)
    if (!name) {
      if (draft.goto.length !== 1) throw new InputError(m`Ein Catch-all hat in Stalwart genau ein Ziel`)
      return void (await this.jmap.set('Domain', { update: { [domainId]: { catchAllAddress: draft.goto[0] } } }))
    }
    const description = draft.comment || null
    const owner =
      draft.goto.length === 1 ? (await this.#users()).find((entry) => text(entry.emailAddress).toLowerCase() === draft.goto[0]) : undefined
    if (!owner) {
      const create = { l: { name, domainId, description, recipients: members(draft.goto) } }
      return void (await this.jmap.set('MailingList', { create }))
    }
    const aliases = indexed([...listOf<Address>(owner.aliases), { name, domainId, description, enable: draft.active }])
    await this.jmap.set('Account', { update: { [owner.id]: { aliases } } })
  }

  async editAlias(id: number, draft: AliasDraft): Promise<void> {
    const before = (await this.aliases()).find((entry) => entry.id === id)
    if (!before) throw new InputError(m`Diesen Alias gibt es nicht mehr`)
    await this.deleteAlias(id)
    try {
      await this.addAlias(draft)
    } catch (error) {
      await this.addAlias(before)
      throw error
    }
  }

  async deleteAlias(id: number): Promise<void> {
    const place = await this.#place(id)
    if (place.kind === 'list') return void (await this.jmap.set('MailingList', { destroy: [place.owner] }))
    if (place.kind === 'catchall') return void (await this.jmap.set('Domain', { update: { [place.owner]: { catchAllAddress: null } } }))
    const [names, users] = await Promise.all([this.#domainNames(), this.#users()])
    const owner = users.find((entry) => entry.id === place.owner)
    if (!owner) throw new InputError(m`Diesen Alias gibt es nicht mehr`)
    const rest = listOf<Address>(owner.aliases).filter(
      (alias) => `${alias.name}@${names.get(alias.domainId) ?? ''}`.toLowerCase() !== place.key,
    )
    await this.jmap.set('Account', { update: { [owner.id]: { aliases: indexed(rest) } } })
  }

  async #route(id: number): Promise<{ id: string; name: string }> {
    if (!this.#routes.has(id)) await this.#relays()
    const route = this.#routes.get(id)
    if (!route) throw new InputError(m`Diesen Versandweg gibt es nicht mehr`)
    return route
  }

  async addRoute({ host, port, user, password }: RouteDraft): Promise<number | null> {
    const taken = new Set((await this.jmap.all('MtaRoute')).map((entry) => text(entry.name)))
    const base =
      host
        .split('.')
        .slice(-2, -1)[0]
        ?.replace(/[^a-z0-9-]/g, '') || 'relay'
    let name = base
    for (let next = 2; taken.has(name); next++) name = `${base}-${next}`
    const auth = user ? { '@type': 'Basic', username: user, secret: { '@type': 'Value', secret: password } } : { '@type': 'None' }
    const relay = { '@type': 'Relay', name, description: MARK, host, port, implicitTls: port === 465 || port === 2465, auth }
    const { created } = await this.jmap.set('MtaRoute', { create: { r: relay } })
    await this.jmap.act('ReloadSettings')
    return created?.r ? surrogate('route', created.r.id) : null
  }

  async editRoute(id: number, draft: Partial<RouteDraft> & { active?: boolean }): Promise<void> {
    if (draft.active === false)
      throw new InputError(m`Stalwart kann Versandwege nicht ausschalten. Ordne stattdessen einen anderen Weg zu.`)
    const route = await this.#route(id)
    const patch = {
      ...(draft.host === undefined ? {} : { host: draft.host }),
      ...(draft.port === undefined ? {} : { port: draft.port, implicitTls: draft.port === 465 || draft.port === 2465 }),
      ...(draft.user && draft.password
        ? { auth: { '@type': 'Basic', username: draft.user, secret: { '@type': 'Value', secret: draft.password } } }
        : draft.user
          ? { 'auth/username': draft.user }
          : draft.password
            ? { 'auth/secret': { '@type': 'Value', secret: draft.password } }
            : {}),
    }
    await this.jmap.set('MtaRoute', { update: { [route.id]: patch } })
    await this.jmap.act('ReloadSettings')
  }

  async deleteRoute(id: number): Promise<void> {
    const route = await this.#route(id)
    const { rules, otherwise } = await this.#strategy()
    const kept = rules.filter((rule) => nameIn(rule.then) !== route.name)
    if (kept.length !== rules.length || nameIn(otherwise) === route.name)
      await this.#store(kept, nameIn(otherwise) === route.name ? "'mx'" : otherwise)
    await this.jmap.set('MtaRoute', { destroy: [route.id] })
    await this.jmap.act('ReloadSettings')
  }

  async #store(rules: Rule[], otherwise: string): Promise<void> {
    await this.jmap.set('MtaOutboundStrategy', { update: { singleton: { route: { match: indexed(rules), else: otherwise } } } })
    await this.jmap.act('ReloadSettings')
  }

  async #assign(senders: string[], route: number): Promise<void> {
    const name = route ? (await this.#route(route)).name : null
    const { rules, otherwise } = await this.#strategy()
    const chosen = new Set(senders.map((sender) => sender.toLowerCase()))
    const others = rules.filter((rule) => !chosen.has(senderIn(rule.if) ?? ''))
    const everyone = nameIn(otherwise)
    const direct = everyone !== null && everyone !== 'mx'
    const added = [...chosen].flatMap((sender): Rule[] => {
      const inherited = sender.includes('@') && !name
      if (inherited || (!name && !direct)) return []
      return [{ if: conditionFor(sender), then: quoted(name ?? 'mx') }]
    })
    const foreign = others.filter((rule) => senderIn(rule.if) === null)
    const own = [...others.filter((rule) => senderIn(rule.if) !== null), ...added]
    const mailboxes = own.filter((rule) => senderIn(rule.if)!.includes('@'))
    const domains = own.filter((rule) => !senderIn(rule.if)!.includes('@'))
    const next = [...(foreign.length > 0 ? foreign : [LOCAL]), ...mailboxes, ...domains]
    if (JSON.stringify(next) !== JSON.stringify(rules)) await this.#store(next, otherwise)
  }

  assignDomain(domain: string, route: number): Promise<void> {
    return this.#assign([domain], route)
  }

  assignMailboxes(addresses: string[], route: number): Promise<void> {
    return this.#assign(addresses, route)
  }

  async createDkim(domain: string): Promise<string> {
    const id = await this.#domainId(domain)
    await this.jmap.set('Domain', { update: { [id]: { dkimManagement: { '@type': 'Automatic' } } } })
    for (let round = 0; round < 10; round++) {
      const keys = (await this.jmap.all('DkimSignature')).filter((entry) => entry.domainId === id)
      if (keys.length > 0) return text(keys[0]!.selector)
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
    throw new Problem(m`Stalwart hat noch keinen Schlüssel erzeugt. Sieh gleich noch einmal nach.`)
  }

  async hostname(): Promise<string> {
    return text((await this.jmap.single('SystemSettings')).defaultHostname).toLowerCase()
  }

  async hook(id: string): Promise<{ id: string; url: string; active: boolean } | null> {
    const entry = (await this.jmap.all('WebHook')).find((hook) => hook.id === id)
    return entry ? { id, url: text(entry.url), active: entry.enable === true && keysOf(entry.events).length === HOOK_EVENTS.length } : null
  }

  async connectHook(url: string, key: string): Promise<string> {
    const known = (await this.jmap.all('WebHook')).filter((entry) => /\/hooks\/stalwart\//.test(text(entry.url)))
    const hook = {
      url,
      enable: true,
      signatureKey: { '@type': 'Value', secret: key },
      events: members(HOOK_EVENTS),
      eventsPolicy: 'include',
      level: 'trace',
      lossy: false,
      throttle: 1000,
      discardAfter: 24 * HOUR,
    }
    const [first, ...rest] = known
    const { created } = await this.jmap.set('WebHook', {
      ...(first ? { update: { [first.id]: hook } } : { create: { h: hook } }),
      ...(rest.length > 0 ? { destroy: rest.map((entry) => entry.id) } : {}),
    })
    await this.jmap.act('ReloadSettings')
    return first?.id ?? created!.h!.id
  }
}

export const HOOK_EVENTS = [
  'auth.failed',
  'auth.success',
  'auth.too-many-attempts',
  'delivery.auth-failed',
  'delivery.completed',
  'delivery.connect',
  'delivery.connect-error',
  'delivery.delivered',
  'delivery.dsn-perm-fail',
  'delivery.dsn-success',
  'delivery.ehlo-rejected',
  'delivery.failed',
  'delivery.greeting-failed',
  'delivery.implicit-tls-error',
  'delivery.ip-lookup-failed',
  'delivery.mail-from-rejected',
  'delivery.message-rejected',
  'delivery.mx-lookup-failed',
  'delivery.null-mx',
  'delivery.rcpt-to-failed',
  'delivery.rcpt-to-rejected',
  'delivery.start-tls',
  'delivery.start-tls-error',
  'incoming-report.dmarc-report',
  'incoming-report.dmarc-report-with-warnings',
  'incoming-report.tls-report',
  'incoming-report.tls-report-with-warnings',
  'message-ingest.error',
  'message-ingest.ham',
  'message-ingest.spam',
  'queue.authenticated-message-queued',
  'queue.autogenerated-queued',
  'queue.dsn-queued',
  'queue.message-queued',
  'queue.quota-exceeded',
  'queue.report-queued',
  'queue.rescheduled',
  'security.abuse-ban',
  'security.authentication-ban',
  'security.loiter-ban',
  'security.scan-ban',
  'smtp.dkim-fail',
  'smtp.dkim-pass',
  'smtp.dmarc-fail',
  'smtp.dmarc-pass',
  'smtp.ehlo',
  'smtp.loop-detected',
  'smtp.mail-from',
  'smtp.mail-from-not-allowed',
  'smtp.mail-from-unauthenticated',
  'smtp.mail-from-unauthorized',
  'smtp.mailbox-does-not-exist',
  'smtp.message-too-large',
  'smtp.rate-limit-exceeded',
  'smtp.rcpt-to',
  'smtp.rcpt-to-greylisted',
  'smtp.relay-not-allowed',
  'smtp.spf-from-fail',
  'smtp.spf-from-pass',
  'smtp.too-many-recipients',
  'spam.classify',
  'tls.handshake',
]
