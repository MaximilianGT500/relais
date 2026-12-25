import { domainToASCII } from 'node:url'
import { DNS_PROVIDERS, type DnsProviderId } from '../../shared/dns.ts'
import { Problem } from '../../shared/problem.ts'
import { cleanHost, isUnder, type PlannedSet, type ZoneSet } from '../../shared/records.ts'
import { m, type Text } from '../../shared/speech.ts'
import { http, parseJson, type HttpOptions, type HttpResult } from '../lib/http.ts'

export interface ZoneRef {
  id: string
  name: string
  nameservers: string[]
  ttl?: number | null
}

export interface DnsClient {
  zones(candidates: string[]): Promise<ZoneRef[]>
  sets(zone: ZoneRef): Promise<ZoneSet[]>
  apply(zone: ZoneRef, changes: PlannedSet[]): Promise<void>
  close?(): Promise<void> | void
}

export interface NativeRecord {
  id: string
  name: string
  type: string
  value: string
  ttl: number | null
  proxied: boolean | null
  raw: unknown
  locked?: Text | null
}

export interface RecordDraft {
  name: string
  type: string
  value: string
  ttl: number | null
  proxied: boolean | null
}

export type Operation =
  | { kind: 'remove'; record: NativeRecord }
  | { kind: 'update'; record: NativeRecord; draft: RecordDraft }
  | { kind: 'create'; draft: RecordDraft }

const MANAGED: Record<string, string> = {
  SOA: m`Der SOA-Eintrag wird vom Anbieter verwaltet`,
  DNSKEY: m`DNSSEC-Einträge werden vom Anbieter verwaltet`,
  CDS: m`DNSSEC-Einträge werden vom Anbieter verwaltet`,
  CDNSKEY: m`DNSSEC-Einträge werden vom Anbieter verwaltet`,
}

export function lockOf(type: string, name: string, zone: string, editable: string[]): Text | null {
  if (MANAGED[type]) return MANAGED[type]
  if (type === 'NS' && name === zone) return m`Die Nameserver der Hauptdomain änderst du beim Registrar`
  if (!editable.includes(type)) return m`Einträge vom Typ ${type} änderst du direkt beim Anbieter`
  return null
}

export function asciiName(name: string): string {
  const clean = cleanHost(name)
  return /[^\u0000-\u007f]/.test(clean) ? domainToASCII(clean) || clean : clean
}

export const matters = (zone: string, candidates: string[]) => candidates.some((name) => isUnder(name, zone))

export function groupRecords(records: NativeRecord[], zone: string, editable: string[]): ZoneSet[] {
  const sets = new Map<string, ZoneSet>()
  for (const record of records) {
    const key = `${record.type} ${record.name}`
    const set = sets.get(key)
    if (set) {
      if (!set.values.includes(record.value)) set.values.push(record.value)
      set.locked ??= record.locked ?? null
      continue
    }
    sets.set(key, {
      name: record.name,
      type: record.type,
      ttl: record.ttl,
      values: [record.value],
      proxied: record.proxied,
      locked: record.locked ?? lockOf(record.type, record.name, zone, editable),
    })
  }
  return [...sets.values()]
}

export function operationsFor(records: NativeRecord[], changes: PlannedSet[]): Operation[] {
  const removes: Operation[] = []
  const updates: Operation[] = []
  const creates: Operation[] = []
  for (const change of changes) {
    const current = records.filter((record) => record.name === change.name && record.type === change.type)
    const draft = (value: string): RecordDraft => ({
      name: change.name,
      type: change.type,
      value,
      ttl: change.ttl,
      proxied: change.proxied,
    })
    const seen = new Set<string>()
    const spare: NativeRecord[] = []
    for (const record of current) {
      if (!change.after.includes(record.value) || seen.has(record.value)) {
        spare.push(record)
        continue
      }
      seen.add(record.value)
      if (record.ttl !== change.ttl || (record.proxied ?? false) !== (change.proxied ?? false))
        updates.push({ kind: 'update', record, draft: draft(record.value) })
    }
    for (const value of change.after.filter((entry) => !seen.has(entry))) {
      const reuse = spare.shift()
      if (reuse) updates.push({ kind: 'update', record: reuse, draft: draft(value) })
      else creates.push({ kind: 'create', draft: draft(value) })
    }
    for (const record of spare) removes.push({ kind: 'remove', record })
  }
  return [...removes, ...updates, ...creates]
}

export class DnsApiError extends Problem {
  readonly status: number

  constructor(text: Text, status = 0) {
    super(text)
    this.status = status
  }
}

export interface Reply<T> {
  status: number
  body: T
  headers: HttpResult['headers']
  text: string
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function waitFor(headers: HttpResult['headers'], attempt: number): number {
  const seconds = Number(headers['retry-after'])
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 1500 * 2 ** attempt
}

export abstract class DnsHttp {
  protected readonly provider: DnsProviderId

  constructor(provider: DnsProviderId) {
    this.provider = provider
  }

  protected get title() {
    return DNS_PROVIDERS[this.provider].title
  }

  protected get types() {
    return DNS_PROVIDERS[this.provider].types
  }

  protected abstract explain(status: number, body: unknown, text: string): string | null

  protected async call<T>(url: string, options: HttpOptions & { json?: unknown } = {}): Promise<Reply<T>> {
    const { json, ...rest } = options
    for (let attempt = 0; ; attempt++) {
      const response = await http(url, {
        timeout: 25_000,
        ...rest,
        ...(json === undefined ? {} : { body: JSON.stringify(json) }),
        headers: { ...(json === undefined ? {} : { 'content-type': 'application/json' }), ...rest.headers },
      })
      const wait = waitFor(response.headers, attempt)
      if (response.status === 429 && attempt < 4 && wait <= 15_000) {
        await pause(wait)
        continue
      }
      const body = parseJson<T>(response.text)
      if (response.status >= 400) throw this.fail(response.status, body, response.text)
      return { status: response.status, body: body as T, headers: response.headers, text: response.text }
    }
  }

  protected fail(status: number, body: unknown, text = ''): DnsApiError {
    const said = this.explain(status, body, text)
    if (status === 401) return new DnsApiError(m`${this.title} akzeptiert die Zugangsdaten nicht`, status)
    if (status === 403)
      return new DnsApiError(
        said
          ? m`${this.title} verweigert den Zugriff. Dem Zugang fehlt vermutlich ein Recht: ${said}`
          : m`${this.title} verweigert den Zugriff. Dem Zugang fehlt vermutlich ein Recht.`,
        status,
      )
    if (status === 429)
      return new DnsApiError(m`${this.title} bremst gerade die Abfragen. Versuche es in ein paar Minuten noch einmal.`, status)
    if (status >= 500) return new DnsApiError(m`${this.title} hat gerade eine Störung (HTTP ${status})`, status)
    return new DnsApiError(said ? m`${this.title} meldet: ${said}` : m`${this.title} antwortet mit HTTP ${status}`, status)
  }
}
