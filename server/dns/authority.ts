import { cleanHost, isUnder } from '../../shared/records.ts'
import type { NetworkTools, ProbeOutcome, ProbeTarget, RecordMap, RecordType } from '../sources/network.ts'

export interface Delegation {
  zone: string
  nameservers: string[]
}

const MAX_ALIASES = 8

export async function findDelegation(net: Pick<NetworkTools, 'lookup'>, name: string): Promise<Delegation | null> {
  const labels = cleanHost(name).split('.')
  for (let index = 0; index <= labels.length - 2; index++) {
    const zone = labels.slice(index).join('.')
    const nameservers = await net.lookup('NS', zone)
    if (nameservers.length > 0) return { zone, nameservers: nameservers.map(cleanHost) }
  }
  return null
}

export async function addressesOf(net: Pick<NetworkTools, 'lookup'>, host: string): Promise<string[]> {
  const four = await net.lookup('A', host).catch(() => [] as string[])
  return four.length > 0 ? four : net.lookup('AAAA', host).catch(() => [] as string[])
}

export class AuthorityNetwork implements NetworkTools {
  readonly #net: NetworkTools
  readonly #domains: string[]
  readonly #zones = new Map<string, Promise<{ zone: string; servers: string[] } | null>>()

  constructor(net: NetworkTools, domains: string[]) {
    this.#net = net
    this.#domains = domains.toSorted((a, b) => b.length - a.length)
  }

  ask<T extends RecordType>(server: string, type: T, name: string): Promise<RecordMap[T][]> {
    return this.#net.ask(server, type, name)
  }

  probe(target: ProbeTarget): Promise<ProbeOutcome> {
    return this.#net.probe(target)
  }

  fetchText(url: string): Promise<string> {
    return this.#net.fetchText(url)
  }

  async lookup<T extends RecordType>(type: T, name: string, depth = 0): Promise<RecordMap[T][]> {
    const host = cleanHost(name)
    const cut = type === 'PTR' ? null : await this.#cut(host)
    if (!cut || depth > MAX_ALIASES) return this.#net.lookup(type, name)
    const direct = await this.#first(cut.servers, (server) => this.#net.ask(server, type, host))
    if (direct === null) return this.#net.lookup(type, name)
    if (direct.length > 0) return direct
    if (type !== 'CNAME') {
      const alias = (await this.#first(cut.servers, (server) => this.#net.ask(server, 'CNAME', host)))?.[0]
      if (alias) return this.lookup(type, alias, depth + 1)
    }
    const cached = await this.#net.lookup(type, name).catch(() => [])
    if (cached.length === 0) return []
    const nearest = await findDelegation(this.#net, host).catch(() => null)
    return nearest && nearest.zone !== cut.zone && isUnder(nearest.zone, cut.zone) ? cached : []
  }

  async #first<R>(servers: string[], ask: (server: string) => Promise<R>): Promise<R | null> {
    for (const server of servers.slice(0, 3)) {
      try {
        return await ask(server)
      } catch {
        continue
      }
    }
    return null
  }

  #cut(host: string) {
    const domain = this.#domains.find((entry) => isUnder(host, entry))
    if (!domain) return Promise.resolve(null)
    const known = this.#zones.get(domain)
    if (known) return known
    const found = this.#locate(domain).catch(() => null)
    this.#zones.set(domain, found)
    return found
  }

  async #locate(domain: string) {
    const delegation = await findDelegation(this.#net, domain)
    if (!delegation) return null
    const { zone, nameservers } = delegation
    const answering = await Promise.all(
      nameservers.slice(0, 4).map(async (host) => {
        const [server] = await addressesOf(this.#net, host)
        if (!server) return null
        return this.#net.ask(server, 'NS', zone).then(
          (names) => (names.length > 0 ? server : null),
          () => null,
        )
      }),
    )
    const servers = answering.filter((server) => server !== null)
    return servers.length > 0 ? { zone, servers } : null
  }
}
