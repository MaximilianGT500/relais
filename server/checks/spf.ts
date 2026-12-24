import { isIPv6 } from 'node:net'
import { m, type Text } from '../../shared/speech.ts'
import { inNetwork } from '../lib/net.ts'
import type { MxRecord, NetworkTools } from '../sources/network.ts'

export type SpfResult = 'pass' | 'fail' | 'softfail' | 'neutral' | 'none' | 'permerror' | 'temperror'

export interface SpfReport {
  record: string | null
  records: string[]
  result: SpfResult
  lookups: number
  includes: string[]
  all: SpfResult | null
  problems: Text[]
  dead: string[]
}

interface Term {
  qualifier: SpfResult
  name: string
  value: string
}

const QUALIFIERS: Record<string, SpfResult> = { '+': 'pass', '-': 'fail', '~': 'softfail', '?': 'neutral' }
const COSTLY = new Set(['include', 'a', 'mx', 'ptr', 'exists', 'redirect'])
const MAX_DEPTH = 12

export function parseSpf(record: string): Term[] {
  return record
    .trim()
    .split(/\s+/)
    .slice(1)
    .filter((part) => part !== '')
    .map((part) => {
      const modifier = /^(redirect|exp)=(.*)$/i.exec(part)
      if (modifier) return { qualifier: 'pass', name: modifier[1]!.toLowerCase(), value: modifier[2]!.toLowerCase() }
      const match = /^([+\-~?])?([a-z0-9]+)(?:[:=]?(.*))?$/i.exec(part)
      return {
        qualifier: QUALIFIERS[match?.[1] ?? '+']!,
        name: (match?.[2] ?? part).toLowerCase(),
        value: (match?.[3] ?? '').toLowerCase(),
      }
    })
}

export function amendSpf(record: string | string[], allow: string | string[] | null, drop: string[] = []): string {
  const terms = [record].flat().flatMap((entry) => entry.trim().split(/\s+/).slice(1))
  const plain = (term: string) => term.replace(/^\+/, '').toLowerCase()
  const known = new Set(terms.map(plain))
  const added = [allow ?? []].flat().filter((term) => !known.has(plain(term)))
  const isAll = (term: string) => /^[+?~-]?all$/i.test(term)
  const dropped = new Set(drop.map(plain))
  const kept = terms.filter((term, index) => {
    const first = terms.findIndex((other) => plain(other) === plain(term)) === index
    return first && !isAll(term) && !dropped.has(plain(term))
  })
  const all = terms.find((term) => isAll(term) && /^[~-]/.test(term))
  const redirected = kept.some((term) => /^redirect=/i.test(term))
  const closing = all ? [all] : redirected && !terms.some(isAll) ? [] : ['~all']
  return ['v=spf1', ...added, ...kept, ...closing].join(' ')
}

function splitTarget(value: string, domain: string): { host: string; prefix4: string; prefix6: string } {
  const match = /^([^/]*)(?:\/(\d+))?(?:\/\/(\d+))?$/.exec(value)
  return { host: match?.[1] || domain, prefix4: match?.[2] ?? '32', prefix6: match?.[3] ?? '128' }
}

export class SpfChecker {
  readonly #net: NetworkTools
  readonly #mail: Map<string, MxRecord[]>
  readonly #records = new Map<string, Promise<string[]>>()

  constructor(net: NetworkTools, mail: Map<string, MxRecord[]> = new Map()) {
    this.#net = net
    this.#mail = mail
  }

  async inspect(domain: string, ip: string | null): Promise<SpfReport> {
    const records = await this.#load(domain)
    const record = records[0] ?? null
    if (!record) return { record: null, records, result: 'none', lookups: 0, includes: [], all: null, problems: [], dead: [] }
    const problems: Text[] = []
    const includes: string[] = []
    const dead: string[] = []
    const lookups = await this.#cost(domain, 0, includes, dead)
    problems.push(...dead.map((target) => m`Der Verweis auf ${target} führt ins Leere`))
    const terms = parseSpf(record)
    const all = await this.#closing(domain, 0)
    if (terms.some((term) => term.name === 'ptr')) problems.push(m`Der Mechanismus „ptr“ ist veraltet und langsam`)
    if (records.length > 1) problems.push(m`${records.length} SPF-Einträge gefunden, erlaubt ist nur einer`)
    if (lookups > 10) problems.push(m`${lookups} DNS-Abfragen nötig, erlaubt sind 10`)
    const result = records.length > 1 || lookups > 10 ? 'permerror' : ip ? await this.#evaluate(domain, ip, 0) : 'none'
    return { record, records, result, lookups, includes, all, problems, dead }
  }

  async #closing(domain: string, depth: number): Promise<SpfResult | null> {
    if (depth > MAX_DEPTH) return null
    const record = (await this.#load(domain).catch(() => [] as string[]))[0]
    const terms = record ? parseSpf(record) : []
    const all = terms.find((term) => term.name === 'all')
    if (all) return all.qualifier
    const redirect = terms.find((term) => term.name === 'redirect')
    return redirect ? this.#closing(redirect.value, depth + 1) : null
  }

  #load(domain: string): Promise<string[]> {
    const known = this.#records.get(domain)
    if (known) return known
    const loaded = this.#net.lookup('TXT', domain).then((records) => records.filter((record) => /^v=spf1(\s|$)/i.test(record.trim())))
    this.#records.set(domain, loaded)
    return loaded
  }

  async #cost(domain: string, depth: number, includes: string[], dead: string[]): Promise<number> {
    if (depth > MAX_DEPTH) return 0
    let record: string | undefined
    try {
      record = (await this.#load(domain))[0]
    } catch {
      return 0
    }
    if (!record) {
      if (depth > 0) dead.push(domain)
      return 0
    }
    let total = 0
    for (const term of parseSpf(record)) {
      if (COSTLY.has(term.name)) total++
      if ((term.name === 'include' || term.name === 'redirect') && term.value && !term.value.includes('%')) {
        includes.push(term.value)
        total += await this.#cost(term.value, depth + 1, includes, dead)
      }
    }
    return total
  }

  async #evaluate(domain: string, ip: string, depth: number): Promise<SpfResult> {
    if (depth > MAX_DEPTH) return 'permerror'
    let records: string[]
    try {
      records = await this.#load(domain)
    } catch {
      return 'temperror'
    }
    if (records.length === 0) return 'none'
    if (records.length > 1) return 'permerror'
    const terms = parseSpf(records[0]!)
    for (const term of terms) {
      if (term.name === 'all') return term.qualifier
      const matched = await this.#matches(term, domain, ip, depth)
      if (matched === 'permerror' || matched === 'temperror') return matched
      if (matched) return term.qualifier
    }
    const redirect = terms.find((term) => term.name === 'redirect')
    if (redirect) return this.#evaluate(redirect.value, ip, depth + 1)
    return 'neutral'
  }

  async #matches(term: Term, domain: string, ip: string, depth: number): Promise<boolean | 'permerror' | 'temperror'> {
    try {
      switch (term.name) {
        case 'ip4':
        case 'ip6':
          return inNetwork(ip, term.value)
        case 'a':
          return this.#hostMatches(splitTarget(term.value, domain), ip)
        case 'mx': {
          const target = splitTarget(term.value, domain)
          const hosts = this.#mail.get(target.host) ?? (await this.#net.lookup('MX', target.host))
          for (const host of hosts) if (await this.#hostMatches({ ...target, host: host.exchange }, ip)) return true
          return false
        }
        case 'include': {
          const inner = await this.#evaluate(term.value, ip, depth + 1)
          if (inner === 'none') return 'permerror'
          if (inner === 'permerror' || inner === 'temperror') return inner
          return inner === 'pass'
        }
        case 'exists':
          return term.value.includes('%') ? false : (await this.#net.lookup('A', term.value)).length > 0
        default:
          return false
      }
    } catch {
      return 'temperror'
    }
  }

  async #hostMatches(target: { host: string; prefix4: string; prefix6: string }, ip: string): Promise<boolean> {
    const six = isIPv6(ip)
    const addresses = await this.#net.lookup(six ? 'AAAA' : 'A', target.host)
    return addresses.some((address) => inNetwork(ip, `${address}/${six ? target.prefix6 : target.prefix4}`))
  }
}
