import { Hono, type Context as Http } from 'hono'
import { canonical, cleanHost, isUnder, readTxt, relativeName, toZoneText, writeTxt } from '../../shared/records.ts'
import type { RecordMap, RecordType } from '../sources/network.ts'

export interface StoredRecord {
  id: string
  name: string
  type: string
  value: string
  ttl: number
  proxied: boolean
}

export interface StoredZone {
  id: string
  name: string
  nameservers: string[]
  records: StoredRecord[]
}

type Seed = [type: string, name: string, value: string, ttl?: number]

const PROXYABLE = new Set(['A', 'AAAA', 'CNAME'])
const PROXY_ADDRESSES: Record<string, string> = { A: '192.0.2.222', AAAA: '2001:db8:cf::222' }

export class ZoneStore {
  readonly zones: StoredZone[] = []
  #next = 1000

  id(): string {
    return String(this.#next++)
  }

  add(name: string, nameservers: string[], seeds: Seed[]): StoredZone {
    const zone: StoredZone = { id: this.id(), name, nameservers, records: [] }
    for (const [type, label, value, ttl = 3600] of seeds)
      zone.records.push({ id: this.id(), type, name: label === '@' ? name : `${label}.${name}`, value, ttl, proxied: false })
    this.zones.push(zone)
    return zone
  }

  zoneOf(name: string): StoredZone | undefined {
    return this.zones.filter((zone) => isUnder(name, zone.name)).sort((a, b) => b.name.length - a.name.length)[0]
  }

  answers<T extends RecordType>(
    type: T,
    host: string,
    elsewhere: (name: string) => RecordMap[T][] = () => [],
    depth = 0,
  ): RecordMap[T][] | null {
    const name = cleanHost(host)
    const zone = this.zoneOf(name)
    if (!zone) return null
    if (type === 'NS' && name === zone.name) return zone.nameservers as RecordMap[T][]
    const here = zone.records.filter((record) => record.name === name)
    const alias = here.find((record) => record.type === 'CNAME')
    if (alias && type !== 'CNAME' && !alias.proxied)
      return depth > 8 ? [] : (this.answers(type, alias.value, elsewhere, depth + 1) ?? elsewhere(alias.value))
    const proxied = here.some((record) => record.proxied)
    if (proxied && PROXY_ADDRESSES[type]) return [PROXY_ADDRESSES[type]] as RecordMap[T][]
    return here.filter((record) => record.type === type).map((record) => toAnswer(type, record.value)) as RecordMap[T][]
  }
}

function toAnswer(type: RecordType, value: string): unknown {
  const parts = value.split(' ')
  if (type === 'MX') return { priority: Number(parts[0]), exchange: parts[1] }
  if (type === 'TLSA') return { usage: Number(parts[0]), selector: Number(parts[1]), match: Number(parts[2]), data: parts[3] }
  if (type === 'SRV') return { priority: Number(parts[0]), weight: Number(parts[1]), port: Number(parts[2]), name: parts[3] }
  if (type === 'CAA') return { critical: Number(parts[0]), tag: parts[1], value: parts.slice(2).join(' ').replace(/^"|"$/g, '') }
  return value
}

const HEX = (id: string) => id.padStart(32, '0')

interface CloudflareInput {
  id?: string
  type?: string
  name?: string
  ttl?: number
  proxied?: boolean
  content?: string
  priority?: number
  data?: Record<string, unknown>
}

function cloudflareValue(input: CloudflareInput, type: string): string {
  const { content, data, priority } = input
  if (type === 'SRV' || type === 'CAA' || type === 'TLSA') {
    if (!data) throw new Error('DNS Validation Error: data is required')
    if (type === 'SRV') return canonical('SRV', `${data.priority} ${data.weight} ${data.port} ${data.target}`)
    if (type === 'CAA') return canonical('CAA', `${data.flags} ${data.tag} ${data.value}`)
    return canonical('TLSA', `${data.usage} ${data.selector} ${data.matching_type} ${data.certificate}`)
  }
  if (typeof content !== 'string' || content === '') throw new Error('Content for record is invalid')
  if (type === 'MX') return canonical('MX', `${priority} ${content}`)
  if (type === 'TXT') return readTxt(content)
  return canonical(type, content)
}

export function cloudflareApi(store: ZoneStore, token: string): Hono {
  const app = new Hono()
  const ok = (c: Http, result: unknown, info?: Record<string, number>) =>
    c.json({ success: true, errors: [], messages: [], result, ...(info ? { result_info: info } : {}) })
  const fail = (c: Http, status: 400 | 403 | 404, code: number, message: string) =>
    c.json({ success: false, errors: [{ code, message }], messages: [], result: null }, status)
  app.use(async (c, next) => {
    if (c.req.header('authorization') !== `Bearer ${token}`) return fail(c, 403, 9109, 'Invalid access token')
    await next()
  })
  const page = <T>(c: Http, items: T[], view: (item: T) => unknown) => {
    const size = Number(c.req.query('per_page')) || 20
    const current = Number(c.req.query('page')) || 1
    const shown = items.slice((current - 1) * size, current * size)
    return ok(c, shown.map(view), {
      page: current,
      per_page: size,
      count: shown.length,
      total_count: items.length,
      total_pages: Math.ceil(items.length / size),
    })
  }
  app.get('/zones', (c) =>
    page(c, store.zones, (zone) => ({ id: HEX(zone.id), name: zone.name, status: 'active', type: 'full', name_servers: zone.nameservers })),
  )
  const zoneFor = (c: Http) => store.zones.find((zone) => HEX(zone.id) === c.req.param('zone'))
  app.get('/zones/:zone/dns_records', (c) => {
    const zone = zoneFor(c)
    if (!zone) return fail(c, 404, 7003, 'Could not route to the requested zone')
    return page(c, zone.records, (record) => {
      const parts = record.value.split(' ')
      const data: Record<string, unknown> = {}
      let content = record.value
      if (record.type === 'TXT') content = writeTxt(record.value)
      if (record.type === 'MX') content = parts[1]!
      if (record.type === 'SRV') {
        content = parts.slice(1).join(' ')
        data.data = { priority: Number(parts[0]), weight: Number(parts[1]), port: Number(parts[2]), target: parts[3] }
      }
      if (record.type === 'CAA')
        data.data = { flags: Number(parts[0]), tag: parts[1], value: parts.slice(2).join(' ').replace(/^"|"$/g, '') }
      return {
        id: HEX(record.id),
        type: record.type,
        name: record.name,
        content,
        ttl: record.ttl,
        proxied: record.proxied,
        proxiable: PROXYABLE.has(record.type),
        meta: {},
        settings: {},
        ...(record.type === 'MX' || record.type === 'SRV' ? { priority: Number(parts[0]) } : {}),
        ...data,
      }
    })
  })
  app.post('/zones/:zone/dns_records/batch', async (c) => {
    const zone = zoneFor(c)
    if (!zone) return fail(c, 404, 7003, 'Could not route to the requested zone')
    const input = (await c.req.json()) as { deletes?: { id: string }[]; patches?: CloudflareInput[]; posts?: CloudflareInput[] }
    let records = zone.records.map((record) => ({ ...record }))
    try {
      for (const { id } of input.deletes ?? []) {
        if (!records.some((record) => HEX(record.id) === id)) throw new Error('Record does not exist.')
        records = records.filter((record) => HEX(record.id) !== id)
      }
      for (const patch of input.patches ?? []) {
        const record = records.find((entry) => HEX(entry.id) === patch.id)
        if (!record) throw new Error('Record does not exist.')
        record.value = cloudflareValue(patch, record.type)
        record.ttl = patch.ttl ?? record.ttl
        record.proxied = patch.proxied ?? record.proxied
      }
      for (const post of input.posts ?? []) {
        if (!post.type || !post.name || !isUnder(post.name, zone.name)) throw new Error('DNS name is invalid.')
        const rivals = records.filter((record) => record.name === post.name)
        const clash =
          post.type === 'CNAME' ? rivals.length > 0 : ['A', 'AAAA'].includes(post.type) && rivals.some((record) => record.type === 'CNAME')
        if (clash) throw new Error('An A, AAAA, or CNAME record with that host already exists.')
        const value = cloudflareValue(post, post.type)
        if (rivals.some((record) => record.type === post.type && record.value === value))
          throw new Error('An identical record already exists.')
        records.push({ id: store.id(), type: post.type, name: post.name, value, ttl: post.ttl ?? 1, proxied: post.proxied ?? false })
      }
    } catch (error) {
      return fail(c, 400, 81053, (error as Error).message)
    }
    zone.records = records
    return ok(c, { deletes: [], patches: [], puts: [], posts: [] })
  })
  return app
}

export function hetznerApi(store: ZoneStore, token: string): Hono {
  const app = new Hono()
  const actions = new Map<number, number>()
  const fail = (c: Http, status: 401 | 404 | 409 | 422, code: string, message: string) => c.json({ error: { code, message } }, status)
  app.use(async (c, next) => {
    if (c.req.header('authorization') !== `Bearer ${token}`) return fail(c, 401, 'unauthorized', 'unable to authenticate')
    if (/%40/i.test(new URL(c.req.url).pathname)) return fail(c, 404, 'not_found', 'rrset not found')
    await next()
  })
  const start = () => {
    const id = Number(store.id())
    actions.set(id, 1)
    return { id, command: 'change', status: 'running', progress: 0, error: null }
  }
  app.get('/actions/:id', (c) => {
    const id = Number(c.req.param('id'))
    const left = actions.get(id) ?? 0
    actions.set(id, left - 1)
    return c.json({ action: { id, status: left > 1 ? 'running' : 'success', error: null } })
  })
  const page = <T>(c: Http, key: string, items: T[]) => {
    const size = Math.min(Number(c.req.query('per_page')) || 25, 50)
    const current = Number(c.req.query('page')) || 1
    const last = Math.max(1, Math.ceil(items.length / size))
    return c.json({
      [key]: items.slice((current - 1) * size, current * size),
      meta: { pagination: { page: current, per_page: size, next_page: current < last ? current + 1 : null, last_page: last } },
    })
  }
  app.get('/zones', (c) =>
    page(
      c,
      'zones',
      store.zones.map((zone) => ({
        id: Number(zone.id),
        name: zone.name,
        mode: 'primary',
        ttl: 3600,
        authoritative_nameservers: { assigned: zone.nameservers.map((server) => `${server}.`), delegation_status: 'valid' },
      })),
    ),
  )
  const zoneFor = (c: Http) => store.zones.find((zone) => zone.id === c.req.param('zone'))
  const setsOf = (zone: StoredZone) =>
    [...Map.groupBy(zone.records, (record) => `${record.name} ${record.type}`).values()].map((records) => ({
      id: `${relativeName(records[0]!.name, zone.name) || '@'}/${records[0]!.type}`,
      name: relativeName(records[0]!.name, zone.name) || '@',
      type: records[0]!.type,
      ttl: records[0]!.ttl,
      protection: { change: false },
      records: records.map((record) => ({ value: toZoneText(record.type, record.value), comment: null })),
    }))
  const nameFor = (c: Http, zone: StoredZone) => {
    const label = c.req.param('name')!
    return label === '@' ? zone.name : `${label}.${zone.name}`
  }
  const readValue = (type: string, text: string) => {
    if (type === 'TXT' && !/^"/.test(text)) throw new Error('invalid value: TXT must be quoted')
    if (['MX', 'CNAME', 'SRV', 'NS'].includes(type) && !text.endsWith('.')) throw new Error('invalid value: missing trailing dot')
    return type === 'TXT' ? readTxt(text) : canonical(type, text)
  }
  app.get('/zones/:zone/rrsets', (c) => {
    const zone = zoneFor(c)
    return zone ? page(c, 'rrsets', setsOf(zone)) : fail(c, 404, 'not_found', 'zone not found')
  })
  app.get('/zones/:zone/rrsets/:name/:type', (c) => {
    const zone = zoneFor(c)
    const rrset = zone && setsOf(zone).find((set) => set.name === c.req.param('name') && set.type === c.req.param('type'))
    return rrset ? c.json({ rrset }) : fail(c, 404, 'not_found', 'rrset not found')
  })
  app.post('/zones/:zone/rrsets', async (c) => {
    const zone = zoneFor(c)
    if (!zone) return fail(c, 404, 'not_found', 'zone not found')
    const input = (await c.req.json()) as { name: string; type: string; ttl?: number; records: { value: string }[] }
    const name = input.name === '@' ? zone.name : `${input.name}.${zone.name}`
    const rivals = zone.records.filter((record) => record.name === name)
    if (rivals.some((record) => record.type === input.type)) return fail(c, 409, 'uniqueness_error', 'RRSet already exists')
    if (rivals.length > 0 && (input.type === 'CNAME' || rivals.some((record) => record.type === 'CNAME')))
      return fail(c, 422, 'invalid_input', 'CNAME can not coexist with other records')
    try {
      for (const { value } of input.records)
        zone.records.push({
          id: store.id(),
          type: input.type,
          name,
          value: readValue(input.type, value),
          ttl: input.ttl ?? 3600,
          proxied: false,
        })
    } catch (error) {
      return fail(c, 422, 'invalid_input', (error as Error).message)
    }
    return c.json({ rrset: null, action: start() }, 201)
  })
  app.post('/zones/:zone/rrsets/:name/:type/actions/:action', async (c) => {
    const zone = zoneFor(c)
    if (!zone) return fail(c, 404, 'not_found', 'zone not found')
    const name = nameFor(c, zone)
    const type = c.req.param('type')
    const current = zone.records.filter((record) => record.name === name && record.type === type)
    if (current.length === 0) return fail(c, 404, 'not_found', 'rrset not found')
    const input = (await c.req.json()) as { ttl?: number; records?: { value: string }[] }
    if (c.req.param('action') === 'change_ttl') for (const record of current) record.ttl = input.ttl ?? record.ttl
    else if (c.req.param('action') === 'set_records') {
      let values: string[]
      try {
        values = (input.records ?? []).map(({ value }) => readValue(type, value))
      } catch (error) {
        return fail(c, 422, 'invalid_input', (error as Error).message)
      }
      const { ttl } = current[0]!
      zone.records = [
        ...zone.records.filter((record) => !current.includes(record)),
        ...values.map((value) => ({ id: store.id(), type, name, value, ttl, proxied: false })),
      ]
    } else return fail(c, 404, 'not_found', 'action not found')
    return c.json({ action: start() }, 201)
  })
  app.delete('/zones/:zone/rrsets/:name/:type', (c) => {
    const zone = zoneFor(c)
    if (!zone) return fail(c, 404, 'not_found', 'zone not found')
    const name = nameFor(c, zone)
    const before = zone.records.length
    zone.records = zone.records.filter((record) => !(record.name === name && record.type === c.req.param('type')))
    return before === zone.records.length ? fail(c, 404, 'not_found', 'rrset not found') : c.json({ action: start() })
  })
  return app
}
