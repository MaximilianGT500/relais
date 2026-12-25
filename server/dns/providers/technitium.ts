import { canonical, fromZoneText, writeTxt, type PlannedSet } from '../../../shared/records.ts'
import { m } from '../../../shared/speech.ts'
import {
  DnsApiError,
  DnsHttp,
  asciiName,
  groupRecords,
  matters,
  operationsFor,
  type DnsClient,
  type NativeRecord,
  type ZoneRef,
} from '../client.ts'

interface Answer<T> {
  status: 'ok' | 'error' | 'invalid-token' | '2fa-required'
  errorMessage?: string
  response?: T
}

type Data = Record<string, string | number | boolean | string[] | undefined>

interface TechnitiumRecord {
  name: string
  type: string
  ttl: number
  disabled: boolean
  comments?: string
  expiryTtl?: number
  rData: Data
}

interface TechnitiumZone {
  name: string
  type: string
  internal?: boolean
  disabled: boolean
}

type Params = Record<string, string>

const SIGNING = new Set(['RRSIG', 'NSEC', 'NSEC3', 'NSEC3PARAM'])
const USAGES = ['PKIX-TA', 'PKIX-EE', 'DANE-TA', 'DANE-EE']
const SELECTORS = ['Cert', 'SPKI']
const MATCHES = ['Full', 'SHA2-256', 'SHA2-512']

const chunksOf = (text: string) => [...writeTxt(text).matchAll(/"((?:\\.|[^"\\])*)"/g)].map((part) => part[1]!.replace(/\\(.)/g, '$1'))
const encode = (text: string) => Buffer.from(text, 'utf8').toString('base64')

function valueOf(type: string, data: Data): string {
  switch (type) {
    case 'A':
    case 'AAAA':
      return canonical(type, String(data.ipAddress))
    case 'CNAME':
      return canonical(type, String(data.cname))
    case 'NS':
      return canonical(type, String(data.nameServer))
    case 'MX':
      return canonical(type, `${data.preference} ${data.exchange}`)
    case 'SRV':
      return canonical(type, `${data.priority} ${data.weight} ${data.port} ${data.target}`)
    case 'CAA':
      return canonical(type, `${data.flags} ${data.tag} "${data.value}"`)
    case 'TLSA':
      return canonical(
        type,
        `${USAGES.indexOf(String(data.certificateUsage))} ${SELECTORS.indexOf(String(data.selector))} ${MATCHES.indexOf(String(data.matchingType))} ${data.certificateAssociationData}`,
      )
    case 'TXT': {
      const parts = data.characterStringsBase64
      return Array.isArray(parts)
        ? Buffer.concat(parts.map((part) => Buffer.from(part, 'base64'))).toString('utf8')
        : data.splitText
          ? String(data.text).replaceAll('\n', '')
          : String(data.text)
    }
    default:
      return fromZoneText(type, Object.values(data).flat().join(' '))
  }
}

function paramsOf(type: string, value: string): Params {
  const [first = '', second = '', third = '', ...rest] = value.split(' ')
  switch (type) {
    case 'A':
    case 'AAAA':
      return { ipAddress: value }
    case 'CNAME':
      return { cname: value }
    case 'NS':
      return { nameServer: value }
    case 'MX':
      return { preference: first, exchange: second }
    case 'SRV':
      return { priority: first, weight: second, port: third, target: rest.join('') }
    case 'CAA':
      return { flags: first, tag: second, value: [third, ...rest].join(' ').replace(/^"|"$/g, '') }
    case 'TLSA':
      return {
        tlsaCertificateUsage: USAGES[Number(first)]!,
        tlsaSelector: SELECTORS[Number(second)]!,
        tlsaMatchingType: MATCHES[Number(third)]!,
        tlsaCertificateAssociationData: rest.join(''),
      }
    default:
      return { characterStringsBase64: chunksOf(value).map(encode).join(','), text: value, splitText: 'false' }
  }
}

function currentOf({ type, value, raw }: NativeRecord): Params {
  const { rData } = raw as TechnitiumRecord
  if (type !== 'TXT') return paramsOf(type, value)
  const parts = rData.characterStringsBase64
  return {
    ...(Array.isArray(parts) ? { characterStringsBase64: parts.join(',') } : {}),
    text: String(rData.text),
    splitText: String(rData.splitText ?? false),
  }
}

const renamed = (params: Params): Params =>
  Object.fromEntries(Object.entries(params).map(([key, value]) => [`new${key[0]!.toUpperCase()}${key.slice(1)}`, value]))

export class TechnitiumClient extends DnsHttp implements DnsClient {
  readonly #base: string
  readonly #token: string

  constructor(url: string, token: string) {
    super('technitium')
    this.#base = `${url.replace(/\/+$/, '').replace(/\/api$/, '')}/api`
    this.#token = token
  }

  protected explain(_status: number, body: unknown): string | null {
    return (body as Answer<unknown> | null)?.errorMessage ?? null
  }

  async #ask<T>(path: string, params: Params = {}): Promise<T> {
    const { body } = await this.call<Answer<T>>(`${this.#base}${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.#token}`, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params).toString(),
    })
    if (!body?.status) throw new DnsApiError(m`Unter dieser Adresse antwortet kein Technitium DNS Server`)
    if (body.status === 'invalid-token') throw this.fail(401, body)
    if (body.status !== 'ok') {
      if (/access was denied/i.test(body.errorMessage ?? '')) throw this.fail(403, body)
      throw this.fail(400, body)
    }
    return body.response as T
  }

  async zones(candidates: string[]): Promise<ZoneRef[]> {
    const { zones } = await this.#ask<{ zones: TechnitiumZone[] }>('/zones/list')
    const writable = zones.filter((zone) => zone.type === 'Primary' && !zone.internal && !zone.disabled)
    return Promise.all(
      writable.map(async (zone) => {
        const name = asciiName(zone.name)
        const records = matters(name, candidates) ? await this.#records({ id: zone.name, name, nameservers: [] }) : []
        return {
          id: zone.name,
          name,
          nameservers: records.filter((record) => record.type === 'NS' && record.name === name).map((record) => record.value),
        }
      }),
    )
  }

  async #records(zone: ZoneRef): Promise<NativeRecord[]> {
    const { records } = await this.#ask<{ records: TechnitiumRecord[] }>('/zones/records/get', {
      domain: zone.id,
      zone: zone.id,
      listZone: 'true',
    })
    return records
      .filter((record) => !record.disabled && !SIGNING.has(record.type))
      .map((record, index) => ({
        id: String(index),
        name: asciiName(record.name),
        type: record.type,
        value: valueOf(record.type, record.rData),
        ttl: record.ttl,
        proxied: null,
        raw: record,
      }))
  }

  async sets(zone: ZoneRef) {
    return groupRecords(await this.#records(zone), zone.name, this.types)
  }

  async apply(zone: ZoneRef, changes: PlannedSet[]) {
    for (const operation of operationsFor(await this.#records(zone), changes)) {
      if (operation.kind === 'create') {
        const { name, type, value, ttl } = operation.draft
        await this.#ask('/zones/records/add', {
          domain: name,
          zone: zone.id,
          type,
          ttl: String(ttl ?? 3600),
          ...paramsOf(type, value),
        })
        continue
      }
      const { record } = operation
      const place = { domain: record.name, zone: zone.id, type: record.type }
      if (operation.kind === 'remove') {
        await this.#ask('/zones/records/delete', { ...place, ...currentOf(record) })
        continue
      }
      const { comments, expiryTtl } = record.raw as TechnitiumRecord
      const next = paramsOf(record.type, operation.draft.value)
      await this.#ask('/zones/records/update', {
        ...place,
        ttl: String(operation.draft.ttl ?? record.ttl ?? 3600),
        ...(comments ? { comments } : {}),
        ...(expiryTtl ? { expiryTtl: String(expiryTtl) } : {}),
        ...(record.type === 'CNAME' ? next : { ...currentOf(record), ...renamed(next) }),
      })
    }
  }
}
