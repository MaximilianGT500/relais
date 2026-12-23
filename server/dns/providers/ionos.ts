import type { DnsProviderId } from '../../../shared/dns.ts'
import { canonical, readTxt, type PlannedSet } from '../../../shared/records.ts'
import {
  DnsApiError,
  DnsHttp,
  asciiName,
  groupRecords,
  operationsFor,
  type DnsClient,
  type NativeRecord,
  type RecordDraft,
  type ZoneRef,
} from '../client.ts'

interface IonosRecord {
  id: string
  name: string
  type: string
  content: string
  ttl: number
  prio?: number
  disabled?: boolean
}

function valueOf({ type, content, prio }: IonosRecord): string {
  if (type === 'TXT') return readTxt(content)
  if (type === 'MX') return canonical('MX', `${prio ?? 0} ${content}`)
  if (type === 'SRV') return canonical('SRV', content.trim().split(/\s+/).length === 3 ? `${prio ?? 0} ${content}` : content)
  return canonical(type, content)
}

function bodyOf({ type, value, ttl }: RecordDraft) {
  const parts = value.split(' ')
  const ranked = type === 'MX' || type === 'SRV'
  return {
    content: ranked ? parts.slice(1).join(' ') : value,
    ttl: Math.max(ttl ?? 3600, 60),
    prio: ranked ? Number(parts[0]) : 0,
    disabled: false,
  }
}

export class IonosClient extends DnsHttp implements DnsClient {
  readonly #base: string
  readonly #headers: Record<string, string>

  constructor(provider: Extract<DnsProviderId, 'ionos' | 'united_domains'>, key: string, base?: string) {
    super(provider)
    this.#headers = { 'x-api-key': key }
    this.#base = base ?? (provider === 'ionos' ? 'https://api.hosting.ionos.com/dns/v1' : 'https://dnsapi.united-domains.de/dns/v1')
  }

  protected explain(_status: number, body: unknown): string | null {
    const first = (Array.isArray(body) ? body[0] : body) as { message?: string; code?: string } | null
    return first?.message ?? first?.code ?? null
  }

  async zones(): Promise<ZoneRef[]> {
    const { body } = await this.call<{ id: string; name: string }[]>(`${this.#base}/zones`, { headers: this.#headers })
    return body.map((zone) => ({ id: zone.id, name: asciiName(zone.name), nameservers: [] }))
  }

  async #records(zone: ZoneRef): Promise<NativeRecord[]> {
    const { body } = await this.call<{ records: IonosRecord[] }>(`${this.#base}/zones/${zone.id}`, { headers: this.#headers })
    return body.records
      .filter((record) => !record.disabled)
      .map((record) => ({
        id: record.id,
        name: asciiName(record.name),
        type: record.type,
        value: valueOf(record),
        ttl: record.ttl,
        proxied: null,
        raw: record,
      }))
  }

  async sets(zone: ZoneRef) {
    return groupRecords(await this.#records(zone), zone.name, this.types)
  }

  async apply(zone: ZoneRef, changes: PlannedSet[]) {
    const url = `${this.#base}/zones/${zone.id}/records`
    for (const operation of operationsFor(await this.#records(zone), changes)) {
      if (operation.kind === 'create')
        await this.call(url, {
          method: 'POST',
          headers: this.#headers,
          json: [{ name: operation.draft.name, type: operation.draft.type, ...bodyOf(operation.draft) }],
        })
      else if (operation.kind === 'update')
        await this.call(`${url}/${operation.record.id}`, { method: 'PUT', headers: this.#headers, json: bodyOf(operation.draft) })
      else
        await this.call(`${url}/${operation.record.id}`, { method: 'DELETE', headers: this.#headers }).catch((error: unknown) => {
          if (!(error instanceof DnsApiError && error.status === 404)) throw error
        })
    }
  }
}
