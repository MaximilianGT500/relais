import { canonical, type PlannedSet } from '../../../shared/records.ts'
import {
  DnsHttp,
  asciiName,
  groupRecords,
  operationsFor,
  type DnsClient,
  type NativeRecord,
  type RecordDraft,
  type ZoneRef,
} from '../client.ts'
import { labelOf, nameOf } from './rrsets.ts'

interface OceanRecord {
  id: number
  type: string
  name: string
  data: string
  priority: number | null
  port: number | null
  weight: number | null
  flags: number | null
  tag: string | null
  ttl: number
}

const NAMESERVERS = ['ns1.digitalocean.com', 'ns2.digitalocean.com', 'ns3.digitalocean.com']

function valueOf(record: OceanRecord, zone: string): string {
  const { type } = record
  if (type === 'TXT') return record.data
  const host = record.data === '@' ? zone : record.data
  if (type === 'MX') return canonical('MX', `${record.priority ?? 0} ${host}`)
  if (type === 'SRV') return canonical('SRV', `${record.priority ?? 0} ${record.weight ?? 0} ${record.port ?? 0} ${host}`)
  if (type === 'CAA') return canonical('CAA', `${record.flags ?? 0} ${record.tag} ${record.data.replace(/\.$/, '')}`)
  return canonical(type, host)
}

export class DigitalOceanClient extends DnsHttp implements DnsClient {
  readonly #base: string
  readonly #headers: Record<string, string>

  constructor(token: string, base = 'https://api.digitalocean.com/v2') {
    super('digitalocean')
    this.#headers = { authorization: `Bearer ${token}` }
    this.#base = base
  }

  protected explain(_status: number, body: unknown): string | null {
    return (body as { message?: string } | null)?.message ?? null
  }

  async #pages<T>(path: string, key: string): Promise<T[]> {
    const found: T[] = []
    for (let page = 1; ; page++) {
      const { body } = await this.call<Record<string, unknown> & { links?: { pages?: { next?: string } } }>(
        `${this.#base}${path}?page=${page}&per_page=200`,
        { headers: this.#headers },
      )
      found.push(...(body[key] as T[]))
      if (!body.links?.pages?.next) return found
    }
  }

  async zones(): Promise<ZoneRef[]> {
    const domains = await this.#pages<{ name: string; ttl: number | null }>('/domains', 'domains')
    return domains.map((domain) => ({ id: domain.name, name: asciiName(domain.name), nameservers: NAMESERVERS, ttl: domain.ttl }))
  }

  async #records(zone: ZoneRef): Promise<NativeRecord[]> {
    const records = await this.#pages<OceanRecord>(`/domains/${zone.id}/records`, 'domain_records')
    return records.map((record) => ({
      id: String(record.id),
      name: nameOf(record.name, zone.name),
      type: record.type,
      value: valueOf(record, zone.name),
      ttl: record.ttl,
      proxied: null,
      raw: record,
    }))
  }

  async sets(zone: ZoneRef) {
    return groupRecords(await this.#records(zone), zone.name, this.types)
  }

  async apply(zone: ZoneRef, changes: PlannedSet[]) {
    const input = ({ name, type, value, ttl }: RecordDraft) => {
      const parts = value.split(' ')
      const common = { type, name: labelOf(name, zone.name), ttl: Math.max(ttl ?? 1800, 30) }
      if (type === 'MX') return { ...common, priority: Number(parts[0]), data: `${parts[1]}.` }
      if (type === 'SRV')
        return { ...common, priority: Number(parts[0]), weight: Number(parts[1]), port: Number(parts[2]), data: `${parts[3]}.` }
      if (type === 'CAA')
        return { ...common, flags: Number(parts[0]), tag: parts[1], data: `${parts.slice(2).join(' ').replace(/^"|"$/g, '')}.` }
      if (type === 'CNAME' || type === 'NS') return { ...common, data: `${value}.` }
      return { ...common, data: value }
    }
    const url = `${this.#base}/domains/${zone.id}/records`
    for (const operation of operationsFor(await this.#records(zone), changes)) {
      if (operation.kind === 'create') await this.call(url, { method: 'POST', headers: this.#headers, json: input(operation.draft) })
      else if (operation.kind === 'update')
        await this.call(`${url}/${operation.record.id}`, { method: 'PUT', headers: this.#headers, json: input(operation.draft) })
      else await this.call(`${url}/${operation.record.id}`, { method: 'DELETE', headers: this.#headers })
    }
  }
}
