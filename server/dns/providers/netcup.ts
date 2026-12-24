import { canonical, relativeName, toZoneText, type PlannedSet } from '../../../shared/records.ts'
import { m } from '../../../shared/speech.ts'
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
import { absoluteValue, labelOf, nameOf } from './rrsets.ts'

interface Envelope<T> {
  success: boolean
  errors?: { code?: string; message?: string }[]
  meta?: { pagination?: { lastPage?: number } | null } | null
  result: T
}

interface CloudRecord {
  identifier: string
  name: string
  type: string
  rdata: string
  ttl: number | null
  immutable: boolean
}

const FIXED = m`netcup verwaltet diesen Eintrag selbst`

export class NetcupClient extends DnsHttp implements DnsClient {
  readonly #base: string
  readonly #headers: Record<string, string>

  constructor(key: string, base = 'https://api.netcup.com/v1') {
    super('netcup')
    this.#headers = { authorization: `Bearer ${key}` }
    this.#base = base
  }

  protected explain(_status: number, body: unknown): string | null {
    const first = (body as Envelope<unknown> | null)?.errors?.[0]
    return first?.message ?? first?.code ?? null
  }

  async #ask<T>(path: string, json?: unknown): Promise<Envelope<T>> {
    const { body, status } = await this.call<Envelope<T>>(`${this.#base}${path}`, {
      method: json === undefined ? 'GET' : 'POST',
      headers: this.#headers,
      ...(json === undefined ? {} : { json }),
    })
    if (!body?.success) throw this.fail(status === 200 ? 400 : status, body)
    return body
  }

  async #pages<T>(path: string): Promise<T[]> {
    const found: T[] = []
    for (let page = 1; ; page++) {
      const { result, meta } = await this.#ask<T[]>(`${path}?page=${page}&perPage=50`)
      found.push(...result)
      if (page >= (meta?.pagination?.lastPage ?? 1)) return found
    }
  }

  async zones(): Promise<ZoneRef[]> {
    const domains = await this.#pages<{ id: number; fqdn: string; isDnsManaged: boolean }>('/domain')
    return domains
      .filter((domain) => domain.isDnsManaged)
      .map((domain) => ({ id: String(domain.id), name: asciiName(domain.fqdn), nameservers: [] }))
  }

  async #records(zone: ZoneRef): Promise<NativeRecord[]> {
    const revisions = await this.#pages<{ identifier: string; state: string }>(`/domain/${zone.id}/dns/revision`)
    const active = revisions.find((revision) => revision.state.toLowerCase() === 'active')
    if (!active) throw new DnsApiError(m`netcup hat für ${zone.name} keinen aktiven Stand der Zone`)
    const { result } = await this.#ask<CloudRecord[]>(`/domain/${zone.id}/dns/revision/${encodeURIComponent(active.identifier)}/record`)
    return result.map((record) => ({
      id: record.identifier,
      name: nameOf(record.name, zone.name),
      type: record.type,
      value: absoluteValue(record.type, record.rdata, zone.name),
      ttl: record.ttl,
      proxied: null,
      raw: record,
      locked: record.immutable && record.type !== 'SOA' && record.type !== 'NS' ? FIXED : null,
    }))
  }

  async sets(zone: ZoneRef) {
    return groupRecords(await this.#records(zone), zone.name, this.types)
  }

  async apply(zone: ZoneRef, changes: PlannedSet[]) {
    const input = (draft: RecordDraft) => ({
      name: labelOf(draft.name, zone.name),
      type: draft.type,
      rdata: toZoneText(draft.type, draft.value),
      ttl: Math.max(draft.ttl ?? 3600, 300),
    })
    const old = (record: NativeRecord) => {
      const { name, type, rdata, ttl } = record.raw as CloudRecord
      return { name, type, rdata, ttl }
    }
    const operations = operationsFor(await this.#records(zone), changes)
    if (operations.length === 0) return
    const create = operations.filter((entry) => entry.kind !== 'remove').map((entry) => input(entry.draft))
    const remove = operations.filter((entry) => entry.kind !== 'create').map((entry) => old(entry.record))
    await this.#ask(`/domain/${zone.id}/changeset`, {
      autoCommit: true,
      strict: true,
      ...(create.length > 0 ? { create } : {}),
      ...(remove.length > 0 ? { delete: remove } : {}),
    })
  }
}

interface CcpAnswer<T> {
  status: string
  statuscode: number
  shortmessage: string
  longmessage: string
  responsedata: T
}

interface CcpRecord {
  id: string
  hostname: string
  type: string
  priority: string
  destination: string
  deleterecord: boolean
  state: string
}

const EMPTY_ZONE = 5029
const EXPIRED = 4001

export class NetcupCcpClient extends DnsHttp implements DnsClient {
  readonly #url: string
  readonly #account: { customernumber: string; apikey: string }
  readonly #password: string
  #session: string | null = null

  constructor(customer: string, key: string, password: string, url = 'https://ccp.netcup.net/run/webservice/servers/endpoint.php?JSON') {
    super('netcup_ccp')
    this.#account = { customernumber: customer, apikey: key }
    this.#password = password
    this.#url = url
  }

  protected explain(): string | null {
    return null
  }

  async #post<T>(action: string, param: Record<string, unknown>): Promise<CcpAnswer<T>> {
    const { body } = await this.call<CcpAnswer<T>>(this.#url, { method: 'POST', json: { action, param: { ...this.#account, ...param } } })
    if (!body) throw new DnsApiError(m`netcup antwortet nicht im erwarteten Format`)
    return body
  }

  async #login() {
    const answer = await this.#post<{ apisessionid: string }>('login', { apipassword: this.#password })
    if (answer.statuscode !== 2000)
      throw new DnsApiError(m`netcup lehnt die Anmeldung ab: ${answer.longmessage || answer.shortmessage}`, 401)
    this.#session = answer.responsedata.apisessionid
  }

  async #ask<T>(action: string, param: Record<string, unknown>, repeat = true): Promise<CcpAnswer<T>> {
    if (!this.#session) await this.#login()
    const answer = await this.#post<T>(action, { ...param, apisessionid: this.#session })
    if (answer.statuscode === EXPIRED && repeat) {
      this.#session = null
      return this.#ask(action, param, false)
    }
    return answer
  }

  async close() {
    if (!this.#session) return
    await this.#post('logout', { apisessionid: this.#session }).catch(() => null)
    this.#session = null
  }

  async zones(candidates: string[]): Promise<ZoneRef[]> {
    await this.#login()
    const names = new Set(
      candidates.flatMap((name) => {
        const labels = name.split('.')
        return labels.slice(0, -1).map((_, index) => labels.slice(index).join('.'))
      }),
    )
    const found: ZoneRef[] = []
    for (const name of names) {
      const answer = await this.#ask('infoDnsZone', { domainname: name })
      if (answer.statuscode === 2000) found.push({ id: name, name, nameservers: [] })
    }
    return found
  }

  async #records(zone: ZoneRef): Promise<NativeRecord[]> {
    const answer = await this.#ask<{ dnsrecords?: CcpRecord[] }>('infoDnsRecords', { domainname: zone.id })
    if (answer.statuscode !== 2000 && answer.statuscode !== EMPTY_ZONE)
      throw new DnsApiError(m`netcup meldet: ${answer.longmessage || answer.shortmessage}`)
    return (answer.responsedata?.dnsrecords ?? []).map((record) => ({
      id: record.id,
      name: nameOf(record.hostname, zone.name),
      type: record.type,
      value: this.#valueOf(record, zone.name),
      ttl: null,
      proxied: null,
      raw: record,
    }))
  }

  #valueOf({ type, destination, priority }: CcpRecord, zone: string): string {
    if (type === 'TXT') return destination
    const host = destination === '@' ? zone : destination
    if (type === 'MX') return canonical('MX', `${Number(priority) || 0} ${host}`)
    return canonical(type, host)
  }

  async sets(zone: ZoneRef) {
    return groupRecords(await this.#records(zone), zone.name, this.types)
  }

  async apply(zone: ZoneRef, changes: PlannedSet[]) {
    const input = (draft: RecordDraft, id = '') => {
      const [first = '', ...rest] = draft.value.split(' ')
      const mail = draft.type === 'MX'
      return {
        id,
        hostname: relativeName(draft.name, zone.name) || '@',
        type: draft.type,
        priority: mail ? first : '',
        destination: mail ? rest.join(' ') : draft.type === 'SRV' ? `${draft.value}.` : draft.value,
        deleterecord: false,
        state: '',
      }
    }
    const dnsrecords = operationsFor(await this.#records(zone), changes).map((entry) =>
      entry.kind === 'remove'
        ? { ...(entry.record.raw as CcpRecord), deleterecord: true }
        : input(entry.draft, entry.kind === 'update' ? entry.record.id : ''),
    )
    if (dnsrecords.length === 0) return
    const answer = await this.#ask('updateDnsRecords', { domainname: zone.id, dnsrecordset: { dnsrecords } })
    if (answer.statuscode !== 2000) throw new DnsApiError(m`netcup meldet: ${answer.longmessage || answer.shortmessage}`)
  }
}
