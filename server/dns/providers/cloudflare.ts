import { canonical, readTxt, writeTxt, type PlannedSet } from '../../../shared/records.ts'
import { m } from '../../../shared/speech.ts'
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

interface Envelope<T> {
  success: boolean
  errors?: { code: number; message: string }[]
  result: T
  result_info?: { page: number; total_pages?: number }
}

interface CloudflareRecord {
  id: string
  type: string
  name: string
  content: string
  ttl: number
  proxied?: boolean
  priority?: number
  data?: Record<string, unknown>
  meta?: { read_only?: boolean } | null
}

const MANAGED = m`Cloudflare verwaltet diesen Eintrag selbst`
const PROXYABLE = new Set(['A', 'AAAA', 'CNAME'])

function valueOf(record: CloudflareRecord): string {
  const { type, content, data, priority } = record
  if (type === 'TXT') return readTxt(content)
  if (type === 'MX') return canonical('MX', `${priority ?? 0} ${content}`)
  if (type === 'SRV' && data) return canonical('SRV', `${data.priority} ${data.weight} ${data.port} ${data.target}`)
  return canonical(type, content)
}

function contentOf({ type, value }: RecordDraft): Record<string, unknown> {
  const parts = value.split(' ')
  if (type === 'TXT') return { content: writeTxt(value) }
  if (type === 'MX') return { content: parts[1], priority: Number(parts[0]) }
  if (type === 'SRV') return { data: { priority: Number(parts[0]), weight: Number(parts[1]), port: Number(parts[2]), target: parts[3] } }
  if (type === 'CAA') return { data: { flags: Number(parts[0]), tag: parts[1], value: parts.slice(2).join(' ').replace(/^"|"$/g, '') } }
  if (type === 'TLSA')
    return { data: { usage: Number(parts[0]), selector: Number(parts[1]), matching_type: Number(parts[2]), certificate: parts[3] } }
  return { content: value }
}

export class CloudflareClient extends DnsHttp implements DnsClient {
  readonly #base: string
  readonly #token: string

  constructor(token: string, base = 'https://api.cloudflare.com/client/v4') {
    super('cloudflare')
    this.#token = token
    this.#base = base
  }

  protected explain(_status: number, body: unknown): string | null {
    const first = (body as Envelope<unknown> | null)?.errors?.[0]
    return first ? first.message : null
  }

  async #ask<T>(path: string, method: 'GET' | 'POST' = 'GET', json?: unknown): Promise<Envelope<T>> {
    const { body, status } = await this.call<Envelope<T>>(`${this.#base}${path}`, {
      method,
      headers: { authorization: `Bearer ${this.#token}` },
      ...(json === undefined ? {} : { json }),
    })
    if (!body?.success) throw this.fail(status === 200 ? 400 : status, body)
    return body
  }

  async #pages<T>(path: string, size: number): Promise<T[]> {
    const found: T[] = []
    for (let page = 1; ; page++) {
      const { result, result_info } = await this.#ask<T[]>(`${path}?page=${page}&per_page=${size}`)
      found.push(...result)
      if (page >= (result_info?.total_pages ?? 1)) return found
    }
  }

  async zones(): Promise<ZoneRef[]> {
    const zones = await this.#pages<{ id: string; name: string; name_servers?: string[] }>('/zones', 50)
    return zones.map((zone) => ({ id: zone.id, name: asciiName(zone.name), nameservers: (zone.name_servers ?? []).map(asciiName) }))
  }

  async #records(zone: ZoneRef): Promise<NativeRecord[]> {
    const records = await this.#pages<CloudflareRecord>(`/zones/${zone.id}/dns_records`, 100)
    return records.map((record) => ({
      id: record.id,
      name: asciiName(record.name),
      type: record.type,
      value: valueOf(record),
      ttl: record.ttl === 1 ? null : record.ttl,
      proxied: PROXYABLE.has(record.type) ? (record.proxied ?? false) : null,
      raw: record,
      locked: record.meta?.read_only ? MANAGED : null,
    }))
  }

  async sets(zone: ZoneRef) {
    return groupRecords(await this.#records(zone), zone.name, this.types)
  }

  async apply(zone: ZoneRef, changes: PlannedSet[]) {
    const body = (draft: RecordDraft) => ({
      type: draft.type,
      name: draft.name,
      ttl: draft.proxied ? 1 : (draft.ttl ?? 1),
      ...(PROXYABLE.has(draft.type) ? { proxied: draft.proxied ?? false } : {}),
      ...contentOf(draft),
    })
    const operations = operationsFor(await this.#records(zone), changes)
    if (operations.length === 0) return
    await this.#ask(`/zones/${zone.id}/dns_records/batch`, 'POST', {
      deletes: operations.filter((entry) => entry.kind === 'remove').map((entry) => ({ id: entry.record.id })),
      patches: operations.filter((entry) => entry.kind === 'update').map((entry) => ({ id: entry.record.id, ...body(entry.draft) })),
      posts: operations.filter((entry) => entry.kind === 'create').map((entry) => body(entry.draft)),
    })
  }
}
