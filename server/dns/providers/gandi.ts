import { toZoneText, type PlannedSet } from '../../../shared/records.ts'
import { DnsHttp, asciiName, matters, type DnsClient, type ZoneRef } from '../client.ts'
import { absoluteValue, labelOf, nameOf, pathLabel, zoneSet } from './rrsets.ts'

interface GandiSet {
  rrset_name: string
  rrset_type: string
  rrset_ttl: number
  rrset_values: string[]
}

export class GandiClient extends DnsHttp implements DnsClient {
  readonly #base: string
  readonly #headers: Record<string, string>

  constructor(token: string, base = 'https://api.gandi.net/v5/livedns') {
    super('gandi')
    this.#headers = { authorization: `Bearer ${token}` }
    this.#base = base
  }

  protected explain(_status: number, body: unknown): string | null {
    const said = body as { message?: string; cause?: string; errors?: { description?: string }[] } | null
    return said?.errors?.[0]?.description ?? said?.message ?? said?.cause ?? null
  }

  async #pages<T>(path: string): Promise<T[]> {
    const found: T[] = []
    for (let page = 1; ; page++) {
      const { body, headers } = await this.call<T[]>(`${this.#base}${path}?page=${page}&per_page=100`, { headers: this.#headers })
      found.push(...body)
      const total = Number(headers['total-count'])
      if (body.length < 100 || (Number.isFinite(total) && found.length >= total)) return found
    }
  }

  async zones(candidates: string[]): Promise<ZoneRef[]> {
    const domains = await this.#pages<{ fqdn: string }>('/domains')
    return Promise.all(
      domains.map(async ({ fqdn }) => {
        const name = asciiName(fqdn)
        const servers = matters(name, candidates)
          ? await this.call<string[]>(`${this.#base}/domains/${fqdn}/nameservers`, { headers: this.#headers }).catch(() => null)
          : null
        return { id: fqdn, name, nameservers: (servers?.body ?? []).map(asciiName) }
      }),
    )
  }

  async sets(zone: ZoneRef) {
    const sets = await this.#pages<GandiSet>(`/domains/${zone.id}/records`)
    return sets.map((set) =>
      zoneSet(zone.name, this.types, {
        name: nameOf(set.rrset_name, zone.name),
        type: set.rrset_type,
        ttl: set.rrset_ttl,
        values: set.rrset_values.map((value) => absoluteValue(set.rrset_type, value, zone.name)),
      }),
    )
  }

  async apply(zone: ZoneRef, changes: PlannedSet[]) {
    const ordered = [...changes.filter((change) => change.after.length === 0), ...changes.filter((change) => change.after.length > 0)]
    for (const change of ordered) {
      const url = `${this.#base}/domains/${zone.id}/records/${pathLabel(labelOf(change.name, zone.name))}/${change.type}`
      if (change.after.length === 0) await this.call(url, { method: 'DELETE', headers: this.#headers })
      else
        await this.call(url, {
          method: 'PUT',
          headers: this.#headers,
          json: { rrset_ttl: Math.max(change.ttl ?? 3600, 300), rrset_values: change.after.map((value) => toZoneText(change.type, value)) },
        })
    }
  }
}
