import { toZoneText, type PlannedSet } from '../../../shared/records.ts'
import { m } from '../../../shared/speech.ts'
import { DnsApiError, DnsHttp, asciiName, type DnsClient, type ZoneRef } from '../client.ts'
import { absoluteValue, labelOf, nameOf, pathLabel, zoneSet } from './rrsets.ts'

interface Paged {
  meta?: { pagination?: { next_page?: number | null } }
}

interface HetznerSet {
  name: string
  type: string
  ttl: number | null
  protection?: { change?: boolean }
  records: { value: string; comment?: string | null }[]
}

interface Action {
  id: number
  status: 'running' | 'success' | 'error'
  error?: { code: string; message: string } | null
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export class HetznerClient extends DnsHttp implements DnsClient {
  readonly #base: string
  readonly #token: string

  constructor(token: string, base = 'https://api.hetzner.cloud/v1') {
    super('hetzner')
    this.#token = token
    this.#base = base
  }

  protected explain(_status: number, body: unknown): string | null {
    return (body as { error?: { message?: string } } | null)?.error?.message ?? null
  }

  async #ask<T>(path: string, method: 'GET' | 'POST' | 'DELETE' = 'GET', json?: unknown): Promise<T> {
    const { body } = await this.call<T>(`${this.#base}${path}`, {
      method,
      headers: { authorization: `Bearer ${this.#token}` },
      ...(json === undefined ? {} : { json }),
    })
    return body
  }

  async #pages<T>(path: string, key: string, size: number): Promise<T[]> {
    const found: T[] = []
    for (let page: number | null = 1; page;) {
      const body: Paged & Record<string, unknown> = await this.#ask(`${path}?page=${page}&per_page=${size}`)
      found.push(...((body[key] as T[] | undefined) ?? []))
      page = body.meta?.pagination?.next_page ?? null
    }
    return found
  }

  async #settle(work: Promise<{ action?: Action } | null>) {
    let action = (await work)?.action
    for (let round = 0; action?.status === 'running' && round < 40; round++) {
      await pause(Math.min(250 * (round + 1), 1500))
      action = (await this.#ask<{ action: Action }>(`/actions/${action.id}`)).action
    }
    if (action?.status === 'error') throw new DnsApiError(m`Hetzner meldet: ${action.error?.message ?? m`Die Änderung ist fehlgeschlagen`}`)
    if (action?.status === 'running')
      throw new DnsApiError(m`Hetzner hat die Änderung noch nicht bestätigt. Sieh in einer Minute noch einmal nach.`)
  }

  async zones(): Promise<ZoneRef[]> {
    const zones = await this.#pages<{
      id: number
      name: string
      ttl: number
      mode?: 'primary' | 'secondary'
      authoritative_nameservers?: { assigned?: string[] }
    }>('/zones', 'zones', 50)
    const writable = zones.filter((zone) => zone.mode !== 'secondary')
    return writable.map((zone) => ({
      id: String(zone.id),
      name: asciiName(zone.name),
      nameservers: (zone.authoritative_nameservers?.assigned ?? []).map(asciiName),
      ttl: zone.ttl,
    }))
  }

  async sets(zone: ZoneRef) {
    const sets = await this.#pages<HetznerSet>(`/zones/${zone.id}/rrsets`, 'rrsets', 50)
    return sets.map((set) =>
      zoneSet(zone.name, this.types, {
        name: nameOf(set.name, zone.name),
        type: set.type,
        ttl: set.ttl ?? zone.ttl ?? null,
        values: set.records.map((record) => absoluteValue(set.type, record.value, zone.name)),
        locked: set.protection?.change ? m`Dieser Eintrag ist bei Hetzner gegen Änderungen geschützt` : null,
      }),
    )
  }

  async apply(zone: ZoneRef, changes: PlannedSet[]) {
    const ordered = [...changes.filter((change) => change.after.length === 0), ...changes.filter((change) => change.after.length > 0)]
    for (const change of ordered) {
      const path = `/zones/${zone.id}/rrsets/${pathLabel(labelOf(change.name, zone.name))}/${change.type}`
      if (change.after.length === 0) {
        await this.#settle(this.#ask(path, 'DELETE'))
        continue
      }
      const value = (entry: string) => toZoneText(change.type, entry)
      if (change.before.length === 0) {
        await this.#settle(
          this.#ask(`/zones/${zone.id}/rrsets`, 'POST', {
            name: labelOf(change.name, zone.name),
            type: change.type,
            ...(change.ttl === null ? {} : { ttl: change.ttl }),
            records: change.after.map((entry) => ({ value: value(entry) })),
          }),
        )
        continue
      }
      const { rrset } = await this.#ask<{ rrset: HetznerSet }>(path)
      const comments = new Map(rrset.records.map((record) => [absoluteValue(change.type, record.value, zone.name), record.comment]))
      await this.#settle(
        this.#ask(`${path}/actions/set_records`, 'POST', {
          records: change.after.map((entry) => ({ value: value(entry), ...(comments.get(entry) ? { comment: comments.get(entry) } : {}) })),
        }),
      )
      if (change.ttl !== null && change.ttl !== change.ttlBefore)
        await this.#settle(this.#ask(`${path}/actions/change_ttl`, 'POST', { ttl: change.ttl }))
    }
  }
}
