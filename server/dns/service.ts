import {
  DNS_PROVIDERS,
  detectHoster,
  isDnsProvider,
  type DnsAccount,
  type DnsEditItem,
  type DnsProviderId,
  type DomainHosting,
  type EditPreview,
  type SpreadAnswer,
  type ZoneView,
} from '../../shared/dns.ts'
import { Problem } from '../../shared/problem.ts'
import { checkRecord, isUnder, PlanProblem, planEdits, type PlannedSet, type RecordEdit, type ZoneSet } from '../../shared/records.ts'
import { m, packText, type Text, unpackText } from '../../shared/speech.ts'
import type { RecordCheck } from '../../shared/types.ts'
import type { Context } from '../context.ts'
import { InputError, describeError } from '../lib/http.ts'
import { logger } from '../lib/log.ts'
import type { MxRecord, RecordType, TlsaRecord } from '../sources/network.ts'
import { addressesOf, findDelegation, type Delegation } from './authority.ts'
import type { DnsClient, ZoneRef } from './client.ts'
import { openDnsClient, type DnsConfig } from './providers/index.ts'

const log = logger('dns')
const PENDING = 60 * 60_000
const PUBLIC_RESOLVERS = [
  ['1.1.1.1', 'Cloudflare'],
  ['8.8.8.8', 'Google'],
  ['9.9.9.9', 'Quad9'],
] as const
const SPREAD_TYPES = new Set<string>(['A', 'AAAA', 'MX', 'TXT', 'CNAME', 'TLSA', 'NS', 'SRV', 'CAA'])

interface AccountRow {
  id: number
  provider: string
  name: string
  config: string
  zones: string
  created_at: number
  last_ok_at: number | null
  last_error: string | null
  last_error_at: number | null
}

interface EditRow {
  id: number
  at: number
  actor: string
  account: number | null
  zone: string
  name: string
  type: string
  before: string
  after: string
  ttl_before: number | null
  ttl: number | null
  proxied_before: number | null
  proxied: number | null
}

interface Place {
  account: { id: number; name: string; provider: DnsProviderId }
  zone: ZoneRef
}

export interface AccountInput {
  provider: DnsProviderId
  name: string
  config: DnsConfig
}

export class DnsConflict extends Problem {
  readonly previews: EditPreview[]

  constructor(previews: EditPreview[]) {
    super(m`In der Zone hat sich inzwischen etwas geändert. Sieh dir die Änderung noch einmal an.`)
    this.previews = previews
  }
}

const sameValues = (a: string[], b: string[]) => a.length === b.length && a.every((value) => b.includes(value))
const keyOf = (change: Pick<PlannedSet, 'name' | 'type'>) => `${change.type} ${change.name}`
const familyOf = (provider: string) => provider.replace(/_ccp$/, '')

export class DnsService {
  readonly #ctx: Context
  #accounts: AccountRow[] = []

  constructor(ctx: Context) {
    this.#ctx = ctx
  }

  async load() {
    this.#accounts = await this.#ctx.db.all<AccountRow>('SELECT * FROM dns_accounts ORDER BY id')
  }

  #config(row: Pick<AccountRow, 'config'>): DnsConfig {
    return JSON.parse(this.#ctx.vault.open(row.config) ?? '{}') as DnsConfig
  }

  accounts(): DnsAccount[] {
    return this.#accounts
      .filter((row) => isDnsProvider(row.provider))
      .map((row) => {
        const provider = row.provider as DnsProviderId
        const config = this.#config(row)
        return {
          id: row.id,
          provider,
          name: row.name,
          config: Object.fromEntries(
            DNS_PROVIDERS[provider].fields.map((field) => [
              field.key,
              field.secret ? { set: Boolean(config[field.key]) } : (config[field.key] ?? ''),
            ]),
          ),
          zones: (JSON.parse(row.zones) as ZoneRef[]).map((zone) => zone.name),
          lastOkAt: row.last_ok_at,
          lastError: unpackText(row.last_error),
          lastErrorAt: row.last_error_at,
        }
      })
  }

  get connected() {
    return this.#accounts.length > 0
  }

  #candidates(): string[] {
    const { settings, snapshots } = this.#ctx
    const names = [
      ...(snapshots.data<{ name: string }[]>('domains') ?? []).map((domain) => domain.name),
      ...settings.get('checks').domains,
      settings.get('checks').hostname,
      (snapshots.data<{ hostname: string }>('server') ?? { hostname: '' }).hostname,
    ]
    return [...new Set(names.filter(Boolean).map((name) => name.toLowerCase()))]
  }

  async #with<T>(provider: DnsProviderId, config: DnsConfig, work: (client: DnsClient) => Promise<T>): Promise<T> {
    const client = openDnsClient(provider, config, config.endpoint)
    try {
      return await work(client)
    } finally {
      await client.close?.()
    }
  }

  #clean(provider: DnsProviderId, config: DnsConfig, before: DnsConfig = {}): DnsConfig {
    const clean: DnsConfig = before.endpoint ? { endpoint: before.endpoint } : {}
    for (const field of DNS_PROVIDERS[provider].fields) {
      const value = (config[field.key] ?? '').trim() || (field.secret ? (before[field.key] ?? '') : '')
      if (!value && !field.optional) throw new InputError(m`${field.label} fehlt`)
      clean[field.key] = value
    }
    if (clean.url && !/^https?:\/\/[^\s/]+/i.test(clean.url)) throw new InputError(m`Die Adresse muss mit http:// oder https:// beginnen`)
    return clean
  }

  async save(id: number | null, input: AccountInput, endpoint?: string): Promise<number> {
    const { db, vault } = this.#ctx
    const row = this.#accounts.find((account) => account.id === id)
    if (id !== null && !row) throw new InputError(m`Diese Verbindung gibt es nicht mehr`)
    if (row && row.provider !== input.provider) throw new InputError(m`Der Anbieter einer Verbindung lässt sich nicht ändern`)
    const config = this.#clean(input.provider, input.config, row ? this.#config(row) : endpoint ? { endpoint } : {})
    const zones = await this.#with(input.provider, config, (client) => client.zones(this.#candidates()))
    const values = {
      name: input.name.trim() || DNS_PROVIDERS[input.provider].title,
      config: vault.seal(JSON.stringify(config)),
      zones: JSON.stringify(zones),
      last_ok_at: Date.now(),
    }
    if (row) {
      await db.run(
        'UPDATE dns_accounts SET name = :name, config = :config, zones = :zones, last_ok_at = :last_ok_at, last_error = NULL WHERE id = :id',
        { ...values, id: row.id },
      )
      await this.load()
      return row.id
    }
    const added = await db.insert('dns_accounts', { ...values, provider: input.provider, created_at: Date.now() })
    await this.load()
    return added
  }

  async remove(id: number): Promise<string | null> {
    const name = this.#accounts.find((account) => account.id === id)?.name ?? null
    await this.#ctx.db.run('DELETE FROM dns_accounts WHERE id = ?', [id])
    await this.load()
    return name
  }

  async refresh(): Promise<{ zones: number; failed: Text[] }> {
    const { db } = this.#ctx
    let zones = 0
    const failed: Text[] = []
    for (const row of this.#accounts) {
      if (!isDnsProvider(row.provider)) continue
      try {
        const found = await this.#with(row.provider, this.#config(row), (client) => client.zones(this.#candidates()))
        zones += found.length
        await db.run('UPDATE dns_accounts SET zones = ?, last_ok_at = ?, last_error = NULL WHERE id = ?', [
          JSON.stringify(found),
          Date.now(),
          row.id,
        ])
      } catch (error) {
        const reason = describeError(error)
        failed.push(m`${row.name}: ${reason}`)
        await db.run('UPDATE dns_accounts SET last_error = ?, last_error_at = ? WHERE id = ?', [packText(reason), Date.now(), row.id])
      }
    }
    await this.load()
    return { zones, failed }
  }

  #delegation(name: string): Delegation | null {
    const known = this.#ctx.snapshots.data<Record<string, Delegation>>('dns.delegations') ?? {}
    return known[name] ?? Object.values(known).find((entry) => isUnder(name, entry.zone)) ?? null
  }

  async learnDelegations(domains: string[]): Promise<void> {
    const known = { ...this.#ctx.snapshots.data<Record<string, Delegation>>('dns.delegations') }
    for (const domain of domains) {
      try {
        known[domain] = (await findDelegation(this.#ctx.network, domain)) ?? { zone: domain, nameservers: [] }
      } catch (error) {
        log.debug(m`Nameserver von ${domain}: ${describeError(error)}`)
      }
    }
    await this.#ctx.snapshots.put('dns.delegations', known)
  }

  #isDelegated(place: Place): boolean {
    const live = this.#delegation(place.zone.name)
    if (!live || live.zone !== place.zone.name) return live === null
    if (place.zone.nameservers.length > 0) return live.nameservers.some((server) => place.zone.nameservers.includes(server))
    const hoster = detectHoster(live.nameservers)
    return !hoster?.provider || familyOf(hoster.provider) === familyOf(place.account.provider)
  }

  #places(name: string): Place[] {
    return this.#accounts
      .filter((row) => isDnsProvider(row.provider))
      .flatMap((row) =>
        (JSON.parse(row.zones) as ZoneRef[])
          .filter((zone) => isUnder(name, zone.name))
          .map((zone) => ({ account: { id: row.id, name: row.name, provider: row.provider as DnsProviderId }, zone })),
      )
      .map((place) => ({ place, delegated: this.#isDelegated(place) }))
      .sort((a, b) => b.place.zone.name.length - a.place.zone.name.length || Number(b.delegated) - Number(a.delegated))
      .map(({ place }) => place)
  }

  hosting(domains: string[]): DomainHosting[] {
    return domains.map((domain) => {
      const delegation = this.#delegation(domain)
      const place = this.#places(domain)[0]
      return {
        domain,
        zone: place?.zone.name ?? delegation?.zone ?? null,
        nameservers: delegation?.nameservers ?? [],
        hoster: delegation ? detectHoster(delegation.nameservers) : null,
        account: place?.account ?? null,
        delegated: place ? this.#isDelegated(place) : false,
      }
    })
  }

  #configOf(account: number): DnsConfig {
    const row = this.#accounts.find((entry) => entry.id === account)
    if (!row) throw new InputError(m`Diese Verbindung gibt es nicht mehr`)
    return this.#config(row)
  }

  async zone(name: string): Promise<ZoneView> {
    const place = this.#places(name)[0]
    if (!place) throw new InputError(m`Für ${name} ist kein DNS-Anbieter verbunden`)
    const sets = await this.#with(place.account.provider, this.#configOf(place.account.id), (client) => client.sets(place.zone))
    return {
      zone: place.zone.name,
      account: place.account,
      delegated: this.#isDelegated(place),
      nameservers: this.#delegation(place.zone.name)?.nameservers ?? [],
      sets: sortSets(sets, place.zone.name),
    }
  }

  #group(edits: RecordEdit[]): { place: Place; edits: RecordEdit[] }[] {
    const groups = new Map<string, { place: Place; edits: RecordEdit[] }>()
    for (const edit of edits) {
      const place = this.#places(edit.name)[0]
      if (!place) throw new InputError(m`Für ${edit.name} ist kein DNS-Anbieter verbunden`)
      for (const value of edit.add) {
        const problem = checkRecord(edit.type, edit.name, value, place.zone.name)
        if (problem) throw new InputError(m`${edit.name}: ${problem}`)
      }
      const { types } = DNS_PROVIDERS[place.account.provider]
      if (!types.includes(edit.type))
        throw new InputError(m`${place.account.name} unterstützt über die API keine Einträge vom Typ ${edit.type}`)
      const key = `${place.account.id} ${place.zone.name}`
      const group = groups.get(key) ?? { place, edits: [] }
      group.edits.push(edit)
      groups.set(key, group)
    }
    return [...groups.values()]
  }

  #plan({ place, edits }: { place: Place; edits: RecordEdit[] }, sets: ZoneSet[]): PlannedSet[] {
    const { ttl, auto, minTtl } = DNS_PROVIDERS[place.account.provider]
    try {
      return planEdits(sets, edits, ttl && !auto ? Math.max(3600, minTtl) : null)
    } catch (error) {
      throw error instanceof PlanProblem ? new InputError(error.message) : error
    }
  }

  async preview(edits: RecordEdit[]): Promise<EditPreview[]> {
    const previews: EditPreview[] = []
    for (const group of this.#group(edits)) {
      const { account, zone } = group.place
      const sets = await this.#with(account.provider, this.#configOf(account.id), (client) => client.sets(zone))
      previews.push({ zone: zone.name, account, delegated: this.#isDelegated(group.place), changes: this.#plan(group, sets) })
    }
    return previews
  }

  async apply(edits: RecordEdit[], expect: Record<string, string[]>, actor: string): Promise<EditPreview[]> {
    const groups = this.#group(edits)
    const planned: { group: (typeof groups)[number]; changes: PlannedSet[] }[] = []
    for (const group of groups) {
      const { account, zone } = group.place
      const sets = await this.#with(account.provider, this.#configOf(account.id), (client) => client.sets(zone))
      planned.push({ group, changes: this.#plan(group, sets) })
    }
    const previews = planned.map(({ group, changes }) => ({
      zone: group.place.zone.name,
      account: group.place.account,
      delegated: this.#isDelegated(group.place),
      changes,
    }))
    const outdated = planned.some(({ changes }) =>
      changes.some((change) => !sameValues(change.before, expect[keyOf(change)] ?? ['\u0000'])),
    )
    if (outdated) throw new DnsConflict(previews)
    for (const { group, changes } of planned) {
      if (changes.length === 0) continue
      const { account, zone } = group.place
      await this.#with(account.provider, this.#configOf(account.id), async (client) => {
        try {
          await client.apply(zone, changes)
        } catch (error) {
          throw new Problem(await this.#restore(client, zone, changes, describeError(error)))
        }
      })
      await this.#record(account.id, zone.name, changes, actor)
    }
    return previews
  }

  async #restore(client: DnsClient, zone: ZoneRef, changes: PlannedSet[], problem: Text): Promise<Text> {
    try {
      const now = await client.sets(zone)
      const back = changes.flatMap((change): PlannedSet[] => {
        const current = now.find((set) => set.name === change.name && set.type === change.type)
        const values = current?.values ?? []
        if (sameValues(values, change.before)) return []
        return [{ ...change, before: values, after: change.before, ttl: change.ttlBefore ?? change.ttl, proxied: change.proxiedBefore }]
      })
      if (back.length === 0) return problem
      await client.apply(zone, back)
      return m`${problem}. Der alte Stand ist wiederhergestellt.`
    } catch (error) {
      log.error(m`${zone.name}: Der alte Stand ließ sich nicht wiederherstellen`, error)
      return m`${problem}. Ein Teil der Änderung ist schon gespeichert. Sieh dir die Zone an.`
    }
  }

  async #record(account: number, zone: string, changes: PlannedSet[], actor: string) {
    const { db } = this.#ctx
    const at = Date.now()
    await db.tx(async () => {
      for (const change of changes) {
        await db.run(
          `INSERT INTO dns_edits (at, actor, account, zone, name, type, before, after, ttl_before, ttl, proxied_before, proxied)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            at,
            actor,
            account,
            zone,
            change.name,
            change.type,
            JSON.stringify(change.before),
            JSON.stringify(change.after),
            change.ttlBefore,
            change.ttl,
            change.proxiedBefore,
            change.proxied,
          ],
        )
      }
    })
  }

  async edits(limit = 200): Promise<DnsEditItem[]> {
    return (await this.#ctx.db.all<EditRow>('SELECT * FROM dns_edits ORDER BY id DESC LIMIT ?', [limit])).map((row) => ({
      id: row.id,
      at: row.at,
      actor: row.actor,
      zone: row.zone,
      name: row.name,
      type: row.type,
      before: JSON.parse(row.before) as string[],
      after: JSON.parse(row.after) as string[],
      ttlBefore: row.ttl_before,
      proxiedBefore: row.proxied_before === null ? null : row.proxied_before === 1,
    }))
  }

  async pendingSince(record: Pick<RecordCheck, 'edits' | 'live'>, now = Date.now()): Promise<number | null> {
    let since: number | null = null
    for (const { name, type, add, remove } of record.edits) {
      if (add.length === 0) continue
      const place = this.#places(name)[0]
      if (!place || !this.#isDelegated(place)) return null
      const row = await this.#ctx.db.get<EditRow>('SELECT * FROM dns_edits WHERE name = ? AND type = ? ORDER BY id DESC LIMIT 1', [
        name,
        type,
      ])
      if (!row || now - row.at > PENDING) return null
      const prefix = Array.isArray(remove) ? '' : remove.prefix.toLowerCase()
      const saved = (JSON.parse(row.after) as string[]).filter((value) => value.toLowerCase().startsWith(prefix))
      if (saved.length === 0 || sameValues(saved, record.live)) return null
      since = Math.max(since ?? 0, row.at)
    }
    return since
  }

  async spread(type: string, name: string): Promise<SpreadAnswer[]> {
    if (!SPREAD_TYPES.has(type)) throw new InputError(m`Einträge vom Typ ${type} lassen sich nicht vergleichen`)
    const { network } = this.#ctx
    const ask = async (server: string, title: string, kind: SpreadAnswer['kind']): Promise<SpreadAnswer> => {
      try {
        const records = await network.ask(server, type as RecordType, name)
        return { server, title, kind, values: records.map((record) => printRecord(type as RecordType, record)).sort(), error: null }
      } catch (error) {
        return { server, title, kind, values: null, error: describeError(error) }
      }
    }
    const delegation = await findDelegation(network, name).catch(() => null)
    const authorities = await Promise.all(
      (delegation?.nameservers ?? []).slice(0, 6).map(async (host) => {
        const [address] = await addressesOf(network, host)
        return address
          ? ask(address, host, 'authority')
          : ({ server: host, title: host, kind: 'authority', values: null, error: m`Keine IP-Adresse gefunden` } satisfies SpreadAnswer)
      }),
    )
    const publics = await Promise.all(PUBLIC_RESOLVERS.map(([server, title]) => ask(server, title, 'public')))
    return [...authorities, ...publics]
  }
}

export function printRecord(type: RecordType, record: unknown): string {
  const entry = record as Record<string, string | number>
  if (type === 'MX') return `${(record as MxRecord).priority} ${(record as MxRecord).exchange}`
  if (type === 'SRV') return `${entry.priority} ${entry.weight} ${entry.port} ${entry.name}`
  if (type === 'CAA') return `${entry.critical} ${entry.tag} "${entry.value}"`
  if (type === 'TLSA') {
    const { usage, selector, match, data } = record as TlsaRecord
    return `${usage} ${selector} ${match} ${data}`
  }
  return String(record)
}

const TYPE_ORDER = ['SOA', 'NS', 'A', 'AAAA', 'CNAME', 'MX', 'TXT', 'SRV', 'CAA', 'TLSA']

function sortSets(sets: ZoneSet[], zone: string): ZoneSet[] {
  const rank = (type: string) => (TYPE_ORDER.includes(type) ? TYPE_ORDER.indexOf(type) : TYPE_ORDER.length)
  const path = (name: string) =>
    name === zone
      ? ''
      : name
          .slice(0, -zone.length - 1)
          .split('.')
          .reverse()
          .join('.')
  return sets.toSorted((a, b) => path(a.name).localeCompare(path(b.name)) || rank(a.type) - rank(b.type) || a.type.localeCompare(b.type))
}
