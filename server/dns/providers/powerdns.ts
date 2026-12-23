import { toZoneText, type PlannedSet } from '../../../shared/records.ts'
import { DnsHttp, asciiName, matters, type DnsClient, type ZoneRef } from '../client.ts'
import { absoluteValue, zoneSet } from './rrsets.ts'

interface PowerZone {
  id: string
  name: string
  kind: string
  rrsets?: { name: string; type: string; ttl: number; records: { content: string; disabled: boolean }[] }[]
}

export class PowerDnsClient extends DnsHttp implements DnsClient {
  readonly #base: string
  readonly #headers: Record<string, string>

  constructor(url: string, key: string, server = 'localhost') {
    super('powerdns')
    this.#base = `${url.replace(/\/+$/, '').replace(/\/api\/v1$/, '')}/api/v1/servers/${encodeURIComponent(server)}`
    this.#headers = { 'x-api-key': key }
  }

  protected explain(_status: number, body: unknown, text: string): string | null {
    return (body as { error?: string } | null)?.error ?? (text.length < 200 ? text.trim() || null : null)
  }

  async zones(candidates: string[]): Promise<ZoneRef[]> {
    const { body } = await this.call<PowerZone[]>(`${this.#base}/zones?dnssec=false`, { headers: this.#headers })
    const writable = body.filter((zone) => !/^(slave|secondary|consumer)$/i.test(zone.kind))
    return Promise.all(
      writable.map(async (zone) => {
        const name = asciiName(zone.name)
        const sets = matters(name, candidates) ? await this.#sets(zone.id) : []
        const own = sets.find((set) => set.type === 'NS' && asciiName(set.name) === name)
        return { id: zone.id, name, nameservers: (own?.records ?? []).map((record) => asciiName(record.content)) }
      }),
    )
  }

  async #sets(id: string) {
    const { body } = await this.call<PowerZone>(`${this.#base}/zones/${encodeURIComponent(id)}`, { headers: this.#headers })
    return body.rrsets ?? []
  }

  async sets(zone: ZoneRef) {
    return (await this.#sets(zone.id))
      .map((set) => ({ ...set, records: set.records.filter((record) => !record.disabled) }))
      .filter((set) => set.records.length > 0)
      .map((set) =>
        zoneSet(zone.name, this.types, {
          name: asciiName(set.name),
          type: set.type,
          ttl: set.ttl,
          values: set.records.map((record) => absoluteValue(set.type, record.content, zone.name)),
        }),
      )
  }

  async apply(zone: ZoneRef, changes: PlannedSet[]) {
    const path = `${this.#base}/zones/${encodeURIComponent(zone.id)}`
    await this.call(path, {
      method: 'PATCH',
      headers: this.#headers,
      json: {
        rrsets: changes.map((change) =>
          change.after.length === 0
            ? { name: `${change.name}.`, type: change.type, changetype: 'DELETE' }
            : {
                name: `${change.name}.`,
                type: change.type,
                ttl: change.ttl ?? 3600,
                changetype: 'REPLACE',
                records: change.after.map((value) => ({ content: toZoneText(change.type, value), disabled: false })),
              },
        ),
      },
    })
    await this.call(`${path}/notify`, { method: 'PUT', headers: this.#headers }).catch(() => null)
  }
}
