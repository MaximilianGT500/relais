import { relativeName, toZoneText, type PlannedSet } from '../../../shared/records.ts'
import { DnsHttp, type DnsClient, type Reply, type ZoneRef } from '../client.ts'
import { absoluteValue, nameOf, zoneSet } from './rrsets.ts'

interface DesecSet {
  subname: string
  type: string
  ttl: number
  records: string[]
}

const NAMESERVERS = ['ns1.desec.io', 'ns2.desec.org']

export class DesecClient extends DnsHttp implements DnsClient {
  readonly #base: string
  readonly #token: string

  constructor(token: string, base = 'https://desec.io/api/v1') {
    super('desec')
    this.#token = token
    this.#base = base
  }

  protected explain(_status: number, body: unknown): string | null {
    const texts: string[] = []
    const collect = (value: unknown) => {
      if (typeof value === 'string') texts.push(value)
      else if (Array.isArray(value)) value.forEach(collect)
      else if (value && typeof value === 'object') Object.values(value).forEach(collect)
    }
    collect(body)
    return texts[0] ?? null
  }

  async #list<T>(path: string): Promise<T[]> {
    const headers = { authorization: `Token ${this.#token}` }
    const found: T[] = []
    for (let url: string | null = `${this.#base}${path}?cursor=`; url;) {
      const reply: Reply<T[]> = await this.call<T[]>(url, { headers })
      found.push(...reply.body)
      const next: string | undefined = /<([^>]+)>;\s*rel="next"/.exec(String(reply.headers.link ?? ''))?.[1]
      url = next && next.startsWith(this.#base) ? next : null
    }
    return found
  }

  async zones(): Promise<ZoneRef[]> {
    const domains = await this.#list<{ name: string; minimum_ttl: number }>('/domains/')
    return domains.map((domain) => ({ id: domain.name, name: domain.name, nameservers: NAMESERVERS, ttl: domain.minimum_ttl }))
  }

  async sets(zone: ZoneRef) {
    const sets = await this.#list<DesecSet>(`/domains/${zone.id}/rrsets/`)
    return sets.map((set) =>
      zoneSet(zone.name, this.types, {
        name: nameOf(set.subname, zone.name),
        type: set.type,
        ttl: set.ttl,
        values: set.records.map((record) => absoluteValue(set.type, record, zone.name)),
      }),
    )
  }

  async apply(zone: ZoneRef, changes: PlannedSet[]) {
    const lowest = zone.ttl ?? 3600
    await this.call(`${this.#base}/domains/${zone.id}/rrsets/`, {
      method: 'PATCH',
      headers: { authorization: `Token ${this.#token}` },
      json: changes.map((change) => ({
        subname: relativeName(change.name, zone.name),
        type: change.type,
        ttl: Math.max(change.ttl ?? lowest, lowest),
        records: change.after.map((value) => toZoneText(change.type, value)),
      })),
    })
  }
}
