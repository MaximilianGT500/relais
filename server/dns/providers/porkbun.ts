import { canonical, relativeName, type PlannedSet } from '../../../shared/records.ts'
import { m } from '../../../shared/speech.ts'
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

interface PorkbunRecord {
  id: string
  name: string
  type: string
  content: string
  ttl: string
  prio: string | null
}

const PAGE = 1000

function valueOf({ type, content, prio }: PorkbunRecord): string {
  if (type === 'TXT') return content
  if (type === 'MX' || type === 'SRV') return canonical(type, `${Number(prio) || 0} ${content}`)
  return canonical(type, content)
}

export class PorkbunClient extends DnsHttp implements DnsClient {
  readonly #base: string
  readonly #login: { apikey: string; secretapikey: string }

  constructor(key: string, secret: string, base = 'https://api.porkbun.com/api/json/v3') {
    super('porkbun')
    this.#login = { apikey: key, secretapikey: secret }
    this.#base = base
  }

  protected explain(_status: number, body: unknown): string | null {
    const said = (body as { message?: string } | null)?.message ?? null
    if (said && /not opted in to api/i.test(said)) return m`Für diese Domain ist der API-Zugriff bei Porkbun noch ausgeschaltet`
    return said
  }

  async #ask<T>(path: string, params: Record<string, unknown> = {}): Promise<T> {
    const { body, status } = await this.call<T & { status: string }>(`${this.#base}${path}`, {
      method: 'POST',
      json: { ...params, ...this.#login },
    })
    if (body?.status !== 'SUCCESS') throw this.fail(status === 200 ? 400 : status, body)
    return body
  }

  async zones(candidates: string[]): Promise<ZoneRef[]> {
    const found: string[] = []
    for (let start = 0; ; start += PAGE) {
      const { domains } = await this.#ask<{ domains: { domain: string }[] }>('/domain/listAll', { start: String(start) })
      found.push(...domains.map((entry) => entry.domain))
      if (domains.length < PAGE) break
    }
    return Promise.all(
      found.map(async (domain) => {
        const name = asciiName(domain)
        const servers = matters(name, candidates) ? await this.#ask<{ ns: string[] }>(`/domain/getNs/${domain}`).catch(() => null) : null
        return { id: domain, name, nameservers: (servers?.ns ?? []).map(asciiName) }
      }),
    )
  }

  async #records(zone: ZoneRef): Promise<NativeRecord[]> {
    const { records } = await this.#ask<{ records: PorkbunRecord[] }>(`/dns/retrieve/${zone.id}`)
    return records.map((record) => ({
      id: record.id,
      name: asciiName(record.name),
      type: record.type,
      value: valueOf(record),
      ttl: Number(record.ttl) || null,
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
      const ranked = type === 'MX' || type === 'SRV'
      return {
        name: relativeName(name, zone.name),
        type,
        content: ranked ? parts.slice(1).join(' ') : value,
        ttl: String(Math.max(ttl ?? 600, 600)),
        ...(ranked ? { prio: parts[0] } : {}),
      }
    }
    for (const operation of operationsFor(await this.#records(zone), changes)) {
      if (operation.kind === 'create') await this.#ask(`/dns/create/${zone.id}`, input(operation.draft))
      else if (operation.kind === 'update') await this.#ask(`/dns/edit/${zone.id}/${operation.record.id}`, input(operation.draft))
      else await this.#ask(`/dns/delete/${zone.id}/${operation.record.id}`)
    }
  }
}
