import { createHash } from 'node:crypto'
import { readTxt, relativeName, toZoneText, type PlannedSet } from '../../../shared/records.ts'
import {
  DnsHttp,
  asciiName,
  groupRecords,
  matters,
  operationsFor,
  type DnsClient,
  type NativeRecord,
  type RecordDraft,
  type ZoneRef,
} from '../client.ts'
import { absoluteValue, nameOf } from './rrsets.ts'

interface OvhRecord {
  id: number
  fieldType: string
  subDomain: string | null
  target: string
  ttl: number
}

const REGIONS: Record<string, string> = {
  eu: 'https://eu.api.ovh.com/1.0',
  ca: 'https://ca.api.ovh.com/1.0',
  us: 'https://api.us.ovhcloud.com/1.0',
}
const TEXTS = new Set(['TXT', 'SPF', 'DKIM', 'DMARC'])
const RAW_TEXTS = new Set(['DKIM', 'DMARC'])
const PARALLEL = 8

export class OvhClient extends DnsHttp implements DnsClient {
  readonly #base: string
  readonly #app: string
  readonly #secret: string
  readonly #consumer: string
  #drift: number | null = null

  constructor(app: string, secret: string, consumer: string, region = 'eu', base?: string) {
    super('ovh')
    this.#app = app
    this.#secret = secret
    this.#consumer = consumer
    this.#base = base ?? REGIONS[region.toLowerCase()] ?? REGIONS.eu!
  }

  protected explain(_status: number, body: unknown): string | null {
    return (body as { message?: string } | null)?.message ?? null
  }

  async #ask<T>(path: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE' = 'GET', json?: unknown): Promise<T> {
    if (this.#drift === null) {
      const { body } = await this.call<number>(`${this.#base}/auth/time`)
      this.#drift = body - Math.floor(Date.now() / 1000)
    }
    const url = `${this.#base}${path}`
    const at = String(Math.floor(Date.now() / 1000) + this.#drift)
    const text = json === undefined ? '' : JSON.stringify(json)
    const signature = createHash('sha1').update([this.#secret, this.#consumer, method, url, text, at].join('+')).digest('hex')
    const { body } = await this.call<T>(url, {
      method,
      headers: {
        'x-ovh-application': this.#app,
        'x-ovh-consumer': this.#consumer,
        'x-ovh-timestamp': at,
        'x-ovh-signature': `$1$${signature}`,
      },
      ...(json === undefined ? {} : { json }),
    })
    return body
  }

  async zones(candidates: string[]): Promise<ZoneRef[]> {
    const names = await this.#ask<string[]>('/domain/zone')
    return Promise.all(
      names.map(async (id) => {
        const name = asciiName(id)
        const detail = matters(name, candidates)
          ? await this.#ask<{ nameServers?: string[] }>(`/domain/zone/${id}`).catch(() => null)
          : null
        return { id, name, nameservers: (detail?.nameServers ?? []).map(asciiName) }
      }),
    )
  }

  async #records(zone: ZoneRef): Promise<NativeRecord[]> {
    const ids = await this.#ask<number[]>(`/domain/zone/${zone.id}/record`)
    const records: OvhRecord[] = []
    const queue = [...ids]
    await Promise.all(
      Array.from({ length: PARALLEL }, async () => {
        for (let id = queue.pop(); id !== undefined; id = queue.pop())
          records.push(await this.#ask<OvhRecord>(`/domain/zone/${zone.id}/record/${id}`))
      }),
    )
    return records
      .sort((a, b) => a.id - b.id)
      .map((record) => {
        const type = TEXTS.has(record.fieldType) ? 'TXT' : record.fieldType
        const plain = RAW_TEXTS.has(record.fieldType)
        return {
          id: String(record.id),
          name: nameOf(record.subDomain ?? '', zone.name),
          type,
          value: type === 'TXT' ? (plain ? record.target : readTxt(record.target)) : absoluteValue(type, record.target, zone.name),
          ttl: record.ttl || 3600,
          proxied: null,
          raw: record,
        }
      })
  }

  async sets(zone: ZoneRef) {
    return groupRecords(await this.#records(zone), zone.name, this.types)
  }

  async apply(zone: ZoneRef, changes: PlannedSet[]) {
    const path = `/domain/zone/${zone.id}/record`
    const input = (draft: RecordDraft, native = '') => ({
      subDomain: relativeName(draft.name, zone.name),
      target: draft.type === 'TXT' && native !== 'SPF' ? draft.value : toZoneText(draft.type, draft.value),
      ttl: Math.max(draft.ttl ?? 3600, 60),
    })
    const operations = operationsFor(await this.#records(zone), changes)
    if (operations.length === 0) return
    for (const operation of operations) {
      if (operation.kind === 'create') await this.#ask(path, 'POST', { fieldType: operation.draft.type, ...input(operation.draft) })
      else if (operation.kind === 'update')
        await this.#ask(`${path}/${operation.record.id}`, 'PUT', input(operation.draft, (operation.record.raw as OvhRecord).fieldType))
      else await this.#ask(`${path}/${operation.record.id}`, 'DELETE')
    }
    await this.#ask(`/domain/zone/${zone.id}/refresh`, 'POST')
  }
}
