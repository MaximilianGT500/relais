import { createHash } from 'node:crypto'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { serve } from '@hono/node-server'
import { XMLParser } from 'fast-xml-parser'
import { Hono, type Context } from 'hono'
import type { DnsProviderId } from '../../shared/dns.ts'
import { canonical, readTxt, relativeName, writeTxt } from '../../shared/records.ts'
import { cloudflareApi, hetznerApi, type StoredRecord, type StoredZone, type ZoneStore } from '../../server/demo/dns.ts'
import type { DnsConfig } from '../../server/dns/providers/index.ts'
import { totpCode } from '../../server/lib/crypto.ts'

export interface FakeProvider {
  config: DnsConfig
  wrong: DnsConfig
  path: string
  build: (store: ZoneStore) => Hono
}

const RANKED = new Set(['MX', 'SRV'])
const HOSTS = new Set(['MX', 'SRV', 'CNAME', 'NS'])
const rank = (record: StoredRecord) => Number(record.value.split(' ')[0])
const rest = (record: StoredRecord) => record.value.split(' ').slice(1).join(' ')
const plain = (record: StoredRecord) => (RANKED.has(record.type) ? rest(record) : record.value)
const label = (record: StoredRecord, zone: StoredZone) => relativeName(record.name, zone.name)
const full = (name: string, zone: StoredZone) => (name === '' || name === '@' ? zone.name : `${name}.${zone.name}`)
const dotted = (record: StoredRecord) =>
  HOSTS.has(record.type) ? `${record.value}.` : record.type === 'TXT' ? writeTxt(record.value) : record.value
const neutral = (type: string, content: string, prio?: unknown) =>
  type === 'TXT' ? content : canonical(type, RANKED.has(type) ? `${Number(prio)} ${content}` : content)

function strictText(type: string, text: string): string {
  if (type === 'TXT') {
    if (!/^"(?:[^"\\]|\\.){0,255}"(?: "(?:[^"\\]|\\.){0,255}")*$/.test(text)) throw new Error(`TXT nicht richtig geteilt: ${text}`)
    return readTxt(text)
  }
  if (HOSTS.has(type) && !text.endsWith('.')) throw new Error(`Punkt am Ende fehlt: ${text}`)
  return canonical(type, text)
}

function addRecord(store: ZoneStore, zone: StoredZone, name: string, type: string, value: string, ttl: number) {
  const rivals = zone.records.filter((record) => record.name === name)
  if (rivals.some((record) => (record.type === 'CNAME') !== (type === 'CNAME') || (type === 'CNAME' && record.type === 'CNAME')))
    throw new Error(`CNAME-Konflikt an ${name}`)
  zone.records.push({ id: store.id(), name, type, value, ttl, proxied: false })
}

const replaceSet = (store: ZoneStore, zone: StoredZone, name: string, type: string, values: string[], ttl: number) => {
  zone.records = zone.records.filter((record) => !(record.name === name && record.type === type))
  for (const value of values) zone.records.push({ id: store.id(), name, type, value, ttl, proxied: false })
}

const sets = (zone: StoredZone) => [...Map.groupBy(zone.records, (record) => `${record.name} ${record.type}`).values()]

function ionos(store: ZoneStore): Hono {
  const app = new Hono()
  const problem = (c: Context, status: 400 | 401 | 404, code: string) => c.json([{ code, message: `Fehler ${code}` }], status)
  app.use(async (c, next) => {
    if (c.req.header('x-api-key') !== 'praefix.geheim') return problem(c, 401, 'UNAUTHORIZED')
    await next()
  })
  const zoneFor = (c: Context) => store.zones.find((zone) => zone.id === c.req.param('zone'))
  app.get('/zones', (c) => c.json(store.zones.map((zone) => ({ id: zone.id, name: zone.name, type: 'NATIVE' }))))
  app.get('/zones/:zone', (c) => {
    const zone = zoneFor(c)
    if (!zone) return problem(c, 404, 'ZONE_NOT_FOUND')
    return c.json({
      id: zone.id,
      name: zone.name,
      type: 'NATIVE',
      records: [
        ...zone.records.map((record) => ({
          id: record.id,
          name: record.name,
          rootName: zone.name,
          type: record.type,
          content: record.type === 'TXT' ? writeTxt(record.value) : plain(record),
          ttl: record.ttl,
          prio: RANKED.has(record.type) ? rank(record) : 0,
          disabled: false,
        })),
        { id: 'aus', name: `alt.${zone.name}`, rootName: zone.name, type: 'A', content: '192.0.2.1', ttl: 3600, prio: 0, disabled: true },
      ],
    })
  })
  interface Input {
    name?: string
    type?: string
    content: string
    ttl: number
    prio: number
  }
  app.post('/zones/:zone/records', async (c) => {
    const zone = zoneFor(c)!
    for (const input of (await c.req.json()) as Input[]) {
      if (input.ttl < 60 || input.content.endsWith('.')) return problem(c, 400, 'INVALID_DATA')
      addRecord(store, zone, input.name!, input.type!, neutral(input.type!, input.content, input.prio), input.ttl)
    }
    return c.json([], 201)
  })
  app.put('/zones/:zone/records/:record', async (c) => {
    const record = zoneFor(c)!.records.find((entry) => entry.id === c.req.param('record'))
    if (!record) return problem(c, 404, 'RECORD_NOT_FOUND')
    const input = (await c.req.json()) as Input
    if (input.name || input.type) return problem(c, 400, 'INVALID_DATA')
    Object.assign(record, { value: neutral(record.type, input.content, input.prio), ttl: input.ttl })
    return c.json({})
  })
  app.delete('/zones/:zone/records/:record', (c) => {
    const zone = zoneFor(c)!
    zone.records = zone.records.filter((record) => record.id !== c.req.param('record'))
    return c.body(null, 200)
  })
  return app
}

function netcup(store: ZoneStore): Hono {
  const app = new Hono()
  const ok = (c: Context, result: unknown, lastPage = 1) =>
    c.json({ success: true, errors: [], messages: [], meta: { pagination: { page: 1, perPage: 50, lastPage } }, result })
  const problem = (c: Context, status: 400 | 401, message: string) =>
    c.json({ success: false, errors: [{ code: 'error', message }], messages: [], meta: null, result: null }, status)
  app.use(async (c, next) => {
    if (c.req.header('authorization') !== 'Bearer netcup-schluessel') return problem(c, 401, 'Invalid token')
    await next()
  })
  const zoneFor = (c: Context) => store.zones.find((zone) => zone.id === c.req.param('zone'))!
  app.get('/domain', (c) =>
    ok(c, [
      ...store.zones.map((zone) => ({ id: Number(zone.id), fqdn: zone.name, isDnsManaged: true })),
      { id: 7, fqdn: 'ohne-dns.example', isDnsManaged: false },
    ]),
  )
  app.get('/domain/:zone/dns/revision', (c) =>
    ok(c, [
      { identifier: 'alt', state: 'archived', serial: 1 },
      { identifier: 'neu', state: 'active', serial: 2 },
    ]),
  )
  app.get('/domain/:zone/dns/revision/neu/record', (c) => {
    const zone = zoneFor(c)
    return ok(c, [
      {
        identifier: 'soa',
        name: '@',
        type: 'SOA',
        rdata: 'netcup.firstns.cc. dnsadmin.netcup.net. 1 28800 7200 1209600 86400',
        ttl: null,
        immutable: true,
      },
      ...zone.records.map((record) => ({
        identifier: record.id,
        name: label(record, zone) || '@',
        type: record.type,
        rdata: dotted(record),
        ttl: record.ttl,
        immutable: record.type === 'NS',
      })),
    ])
  })
  app.post('/domain/:zone/changeset', async (c) => {
    const zone = zoneFor(c)
    interface Input {
      name: string
      type: string
      rdata: string
      ttl: number
    }
    const input = (await c.req.json()) as { autoCommit: boolean; strict: boolean; create?: Input[]; delete?: Input[] }
    if (!input.autoCommit) return problem(c, 400, 'nicht gespeichert')
    for (const entry of input.delete ?? []) {
      const index = zone.records.findIndex(
        (record) =>
          (label(record, zone) || '@') === entry.name &&
          record.type === entry.type &&
          dotted(record) === entry.rdata &&
          record.ttl === entry.ttl,
      )
      if (index === -1) return problem(c, 400, `record not found: ${entry.name} ${entry.type}`)
      zone.records.splice(index, 1)
    }
    for (const entry of input.create ?? [])
      addRecord(store, zone, full(entry.name, zone), entry.type, strictText(entry.type, entry.rdata), entry.ttl)
    return ok(c, { identifier: 'neu', state: 'active' })
  })
  return app
}

function netcupCcp(store: ZoneStore): Hono {
  const app = new Hono()
  app.post('/', async (c) => {
    const { action, param } = (await c.req.json()) as { action: string; param: Record<string, any> }
    const answer = (statuscode: number, longmessage: string, responsedata: unknown = '') =>
      c.json({
        serverrequestid: '1',
        action,
        status: statuscode === 2000 ? 'success' : 'error',
        statuscode,
        shortmessage: '',
        longmessage,
        responsedata,
      })
    if (action === 'login')
      return param.customernumber === '4711' && param.apikey === 'key' && param.apipassword === 'passwort'
        ? answer(2000, 'Session has been created', { apisessionid: 'sitzung' })
        : answer(4011, 'The login to the API failed. Wrong credentials.')
    if (param.apisessionid !== 'sitzung' || param.customernumber !== '4711') return answer(4001, 'Session is invalid')
    if (action === 'logout') return answer(2000, 'Bye')
    const zone = store.zones.find((entry) => entry.name === param.domainname)
    if (!zone) return answer(5028, 'Domain not found')
    if (action === 'infoDnsZone') return answer(2000, 'ok', { name: zone.name, ttl: '86400' })
    const visible = () => zone.records.filter((record) => record.type !== 'NS')
    if (action === 'infoDnsRecords') {
      if (visible().length === 0) return answer(5029, 'Can not get DNS records for zone. DNS zone is empty.')
      return answer(2000, 'ok', {
        dnsrecords: visible().map((record) => ({
          id: record.id,
          hostname: label(record, zone) || '@',
          type: record.type,
          priority: record.type === 'MX' ? String(rank(record)) : '0',
          destination: record.type === 'MX' ? rest(record) : record.type === 'SRV' ? `${record.value}.` : record.value,
          deleterecord: false,
          state: 'yes',
        })),
      })
    }
    for (const input of param.dnsrecordset.dnsrecords as Record<string, any>[]) {
      const current = zone.records.find((record) => record.id === input.id)
      if (input.id && !current) return answer(4013, 'unknown id')
      if (input.deleterecord) {
        zone.records = zone.records.filter((record) => record !== current)
        continue
      }
      const value =
        input.type === 'TXT'
          ? input.destination
          : canonical(input.type, input.type === 'MX' ? `${input.priority} ${input.destination}` : input.destination)
      if (current) current.value = value
      else addRecord(store, zone, full(input.hostname, zone), input.type, value, 0)
    }
    return answer(2000, 'ok', {})
  })
  return app
}

const INWX_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'

function inwx(store: ZoneStore): Hono {
  const app = new Hono()
  let unlocked = false
  app.post('/', async (c) => {
    const { method, params } = (await c.req.json()) as { method: string; params: Record<string, any> }
    const answer = (code: number, msg: string, resData?: unknown) => c.json({ code, msg, ...(resData ? { resData } : {}) })
    if (method === 'account.login') {
      if (params.user !== 'emi' || params.pass !== 'passwort') return answer(2200, 'Authentication error')
      unlocked = false
      c.header('set-cookie', 'domrobot=abc; path=/; HttpOnly')
      return answer(1000, 'ok', { customerId: 1, tfa: 'GOOGLE-AUTH' })
    }
    if (c.req.header('cookie') !== 'domrobot=abc') return answer(2200, 'Authentication error')
    if (method === 'account.unlock') {
      const now = Math.floor(Date.now() / 30_000)
      unlocked = [now, now - 1].some((step) => totpCode(INWX_SECRET, step) === params.tan)
      return unlocked ? answer(1000, 'ok') : answer(2200, 'Wrong tan')
    }
    if (!unlocked) return answer(2200, 'Account is locked')
    if (method === 'account.logout') return answer(1500, 'bye')
    if (method === 'nameserver.list')
      return answer(1000, 'ok', {
        count: store.zones.length,
        domains: store.zones.map((zone) => ({ roId: 1, domain: zone.name, type: 'MASTER' })),
      })
    if (method === 'nameserver.info') {
      const zone = store.zones.find((entry) => entry.name === params.domain)
      if (!zone) return answer(2303, 'Object does not exist')
      return answer(1000, 'ok', {
        roId: 1,
        domain: zone.name,
        count: zone.records.length + 1,
        record: [
          { id: 1, name: zone.name, type: 'SOA', content: 'ns.inwx.de hostmaster.inwx.de 1 10800 3600 604800 3600', ttl: 86400, prio: 0 },
          ...zone.records.map((record) => ({
            id: Number(record.id),
            name: record.name,
            type: record.type,
            content: plain(record),
            ttl: record.ttl,
            prio: RANKED.has(record.type) ? rank(record) : 0,
          })),
        ],
      })
    }
    if (typeof params.content === 'string' && (/^"/.test(params.content) || (HOSTS.has(params.type) && params.content.endsWith('.'))))
      return answer(2005, 'Parameter value syntax error')
    if (method === 'nameserver.createRecord') {
      const zone = store.zones.find((entry) => entry.name === params.domain)!
      addRecord(store, zone, params.name, params.type, neutral(params.type, params.content, params.prio), params.ttl)
      return answer(1000, 'ok', { id: 5 })
    }
    for (const zone of store.zones) {
      const record = zone.records.find((entry) => entry.id === String(params.id))
      if (!record) continue
      if (method === 'nameserver.deleteRecord') zone.records = zone.records.filter((entry) => entry !== record)
      else Object.assign(record, { value: neutral(record.type, params.content, params.prio), ttl: params.ttl })
      return answer(1000, 'ok')
    }
    return answer(2303, 'Object does not exist')
  })
  return app
}

function desec(store: ZoneStore): Hono {
  const app = new Hono()
  app.use(async (c, next) => {
    if (c.req.header('authorization') !== 'Token desec-token') return c.json({ detail: 'Invalid token.' }, 401)
    await next()
  })
  app.get('/domains/', (c) => c.json(store.zones.map((zone) => ({ name: zone.name, minimum_ttl: 3600 }))))
  app.get('/domains/:zone/rrsets/', (c) => {
    const zone = store.zones.find((entry) => entry.name === c.req.param('zone'))!
    const all = sets(zone).map((records) => ({
      subname: label(records[0]!, zone),
      type: records[0]!.type,
      ttl: records[0]!.ttl,
      records: records.map(dotted),
    }))
    const start = Number(c.req.query('cursor')) || 0
    const url = new URL(c.req.url)
    if (start + 4 < all.length) {
      url.searchParams.set('cursor', String(start + 4))
      c.header('link', `<${url.origin}${url.pathname}?cursor=>; rel="first", <${url}>; rel="next"`)
    }
    return c.json(all.slice(start, start + 4))
  })
  app.patch('/domains/:zone/rrsets/', async (c) => {
    const zone = store.zones.find((entry) => entry.name === c.req.param('zone'))!
    for (const input of (await c.req.json()) as { subname: string; type: string; ttl: number; records: string[] }[]) {
      if (input.ttl < 3600) return c.json([{ ttl: ['Ensure this value is greater than or equal to 3600.'] }], 400)
      replaceSet(
        store,
        zone,
        full(input.subname, zone),
        input.type,
        input.records.map((text) => strictText(input.type, text)),
        input.ttl,
      )
    }
    return c.json([])
  })
  return app
}

function digitalocean(store: ZoneStore): Hono {
  const app = new Hono()
  app.use(async (c, next) => {
    if (c.req.header('authorization') !== 'Bearer ocean') return c.json({ id: 'unauthorized', message: 'Unable to authenticate you' }, 401)
    await next()
  })
  app.get('/domains', (c) =>
    c.json({ domains: store.zones.map((zone) => ({ name: zone.name, ttl: 1800 })), links: {}, meta: { total: 1 } }),
  )
  const zoneFor = (c: Context) => store.zones.find((zone) => zone.name === c.req.param('zone'))!
  const view = (record: StoredRecord, zone: StoredZone) => {
    const parts = record.value.split(' ')
    const blank = { priority: null, port: null, weight: null, flags: null, tag: null }
    const own = (host: string) => (host === zone.name ? '@' : host)
    const base = { id: Number(record.id), type: record.type, name: label(record, zone) || '@', ttl: record.ttl, ...blank }
    if (record.type === 'MX') return { ...base, priority: Number(parts[0]), data: own(parts[1]!) }
    if (record.type === 'SRV')
      return { ...base, priority: Number(parts[0]), weight: Number(parts[1]), port: Number(parts[2]), data: own(parts[3]!) }
    if (record.type === 'CAA') return { ...base, flags: Number(parts[0]), tag: parts[1], data: parts[2]!.replaceAll('"', '') }
    return { ...base, data: record.type === 'CNAME' ? own(record.value) : record.value }
  }
  app.get('/domains/:zone/records', (c) => {
    const zone = zoneFor(c)
    const page = Number(c.req.query('page')) || 1
    const shown = zone.records.slice((page - 1) * 5, page * 5)
    const more = page * 5 < zone.records.length
    return c.json({
      domain_records: shown.map((record) => view(record, zone)),
      links: more ? { pages: { next: `https://api.digitalocean.com/v2/domains/x/records?page=${page + 1}` } } : {},
      meta: { total: zone.records.length },
    })
  })
  const read = (input: Record<string, any>) => {
    if (['CNAME', 'MX', 'SRV', 'CAA', 'NS'].includes(input.type) && !input.data.endsWith('.'))
      throw new Error(`Data needs to end with a dot (.)`)
    if (input.type === 'MX') return canonical('MX', `${input.priority} ${input.data}`)
    if (input.type === 'SRV') return canonical('SRV', `${input.priority} ${input.weight} ${input.port} ${input.data}`)
    if (input.type === 'CAA') return canonical('CAA', `${input.flags} ${input.tag} ${input.data.replace(/\.$/, '')}`)
    return input.type === 'TXT' ? input.data : canonical(input.type, input.data)
  }
  app.post('/domains/:zone/records', async (c) => {
    const zone = zoneFor(c)
    const input = (await c.req.json()) as Record<string, any>
    addRecord(store, zone, full(input.name, zone), input.type, read(input), input.ttl)
    return c.json({ domain_record: {} }, 201)
  })
  app.put('/domains/:zone/records/:id', async (c) => {
    const input = (await c.req.json()) as Record<string, any>
    const record = zoneFor(c).records.find((entry) => entry.id === c.req.param('id'))!
    Object.assign(record, { value: read(input), ttl: input.ttl })
    return c.json({ domain_record: {} })
  })
  app.delete('/domains/:zone/records/:id', (c) => {
    const zone = zoneFor(c)
    zone.records = zone.records.filter((record) => record.id !== c.req.param('id'))
    return c.body(null, 204)
  })
  return app
}

function gandi(store: ZoneStore): Hono {
  const app = new Hono()
  app.use(async (c, next) => {
    if (c.req.header('authorization') !== 'Bearer gandi-token')
      return c.json({ code: 401, message: 'Access was denied', object: 'HTTPUnauthorized' }, 401)
    if (/%40/i.test(new URL(c.req.url).pathname)) return c.json({ code: 404, message: 'Unknown rrset', object: 'HTTPNotFound' }, 404)
    await next()
  })
  app.get('/domains', (c) => c.json(store.zones.map((zone) => ({ fqdn: zone.name }))))
  const zoneFor = (c: Context) => store.zones.find((zone) => zone.name === c.req.param('zone'))!
  app.get('/domains/:zone/nameservers', (c) => c.json(zoneFor(c).nameservers))
  app.get('/domains/:zone/records', (c) => {
    const zone = zoneFor(c)
    return c.json(
      sets(zone).map((records) => ({
        rrset_name: label(records[0]!, zone) || '@',
        rrset_type: records[0]!.type,
        rrset_ttl: records[0]!.ttl,
        rrset_values: records.map((record) =>
          record.type === 'MX' && record.value.endsWith(`.${zone.name}`) ? record.value.slice(0, -zone.name.length - 1) : dotted(record),
        ),
      })),
    )
  })
  app.put('/domains/:zone/records/:name/:type', async (c) => {
    const zone = zoneFor(c)
    const input = (await c.req.json()) as { rrset_ttl: number; rrset_values: string[] }
    if (input.rrset_ttl < 300) return c.json({ code: 400, message: 'ttl' }, 400)
    const type = c.req.param('type')
    replaceSet(
      store,
      zone,
      full(c.req.param('name'), zone),
      type,
      input.rrset_values.map((text) => strictText(type, text)),
      input.rrset_ttl,
    )
    return c.json({ message: 'DNS Record Created' }, 201)
  })
  app.delete('/domains/:zone/records/:name/:type', (c) => {
    replaceSet(store, zoneFor(c), full(c.req.param('name'), zoneFor(c)), c.req.param('type'), [], 0)
    return c.body(null, 204)
  })
  return app
}

function ovh(store: ZoneStore): Hono {
  const app = new Hono()
  const drift = 90
  let refreshed = 0
  const native = new Map<string, string>()
  app.get('/auth/time', (c) => c.json(Math.floor(Date.now() / 1000) + drift))
  app.use(async (c, next) => {
    const at = c.req.header('x-ovh-timestamp') ?? ''
    const text = await c.req.raw.clone().text()
    const wanted = `$1$${createHash('sha1').update(['geheim', 'verbraucher', c.req.method, c.req.url, text, at].join('+')).digest('hex')}`
    const fresh = Math.abs(Number(at) - drift - Date.now() / 1000) < 20
    if (c.req.header('x-ovh-application') !== 'app' || c.req.header('x-ovh-signature') !== wanted || !fresh)
      return c.json({ errorCode: 'INVALID_SIGNATURE', message: 'Invalid signature' }, 401)
    await next()
  })
  const zoneFor = (c: Context) => store.zones.find((zone) => zone.name === c.req.param('zone'))!
  app.get('/domain/zone', (c) => c.json(store.zones.map((zone) => zone.name)))
  app.get('/domain/zone/:zone', (c) => c.json({ nameServers: zoneFor(c).nameservers, dnssecSupported: true }))
  app.get('/domain/zone/:zone/record', (c) => c.json(zoneFor(c).records.map((record) => Number(record.id))))
  app.get('/domain/zone/:zone/record/:id', (c) => {
    const zone = zoneFor(c)
    const record = zone.records.find((entry) => entry.id === c.req.param('id'))!
    const special =
      record.type === 'TXT' && record.name.includes('._domainkey.')
        ? 'DKIM'
        : record.type === 'TXT' && /^v=spf1/.test(record.value)
          ? 'SPF'
          : null
    if (special) native.set(record.id, special)
    return c.json({
      id: Number(record.id),
      zone: zone.name,
      subDomain: label(record, zone),
      fieldType: special ?? record.type,
      target: special === 'DKIM' ? record.value : dotted(record),
      ttl: record.ttl,
    })
  })
  app.post('/domain/zone/:zone/record', async (c) => {
    const input = (await c.req.json()) as { fieldType: string; subDomain: string; target: string; ttl: number }
    const zone = zoneFor(c)
    if (input.fieldType === 'TXT' && /^"/.test(input.target) && input.target.length > 257) return c.json({ message: 'Invalid TXT' }, 400)
    const value = input.fieldType === 'TXT' ? readTxt(input.target) : strictText(input.fieldType, input.target)
    addRecord(store, zone, full(input.subDomain, zone), input.fieldType, value, input.ttl)
    return c.json({})
  })
  app.put('/domain/zone/:zone/record/:id', async (c) => {
    const input = (await c.req.json()) as Record<string, any>
    const id = c.req.param('id')
    if (input.fieldType) return c.json({ message: 'Try to alter read-only properties: fieldType' }, 400)
    const record = zoneFor(c).records.find((entry) => entry.id === id)!
    if (native.get(id) === 'DKIM' && /^"/.test(input.target)) return c.json({ message: 'Invalid DKIM' }, 400)
    if (record.type === 'TXT' && /^"/.test(input.target) && input.target.length > 257) return c.json({ message: 'Invalid TXT' }, 400)
    const value = record.type === 'TXT' ? readTxt(input.target) : strictText(record.type, input.target)
    Object.assign(record, { value, ttl: input.ttl })
    return c.body(null, 200)
  })
  app.delete('/domain/zone/:zone/record/:id', (c) => {
    const zone = zoneFor(c)
    zone.records = zone.records.filter((record) => record.id !== c.req.param('id'))
    return c.body(null, 200)
  })
  app.post('/domain/zone/:zone/refresh', (c) => {
    refreshed++
    c.header('x-refreshed', String(refreshed))
    return c.body(null, 200)
  })
  return app
}

function porkbun(store: ZoneStore): Hono {
  const app = new Hono()
  const fail = (c: Context, message: string) => c.json({ status: 'ERROR', message }, 400)
  app.post('*', async (c) => {
    const input = (await c.req.json()) as Record<string, any>
    if (input.apikey !== 'pk1_x' || input.secretapikey !== 'sk1_x')
      return c.json({ status: 'ERROR', message: 'Invalid API key. (001)' }, 403)
    const [group, action, domain, id] = c.req.path
      .split('/')
      .filter(Boolean)
      .slice(-4)
      .join('/')
      .replace(/^.*?(domain|dns)\//, '$1/')
      .split('/')
    if (action === 'listAll')
      return c.json({ status: 'SUCCESS', domains: store.zones.map((zone) => ({ domain: zone.name, status: 'ACTIVE' })) })
    const zone = store.zones.find((entry) => entry.name === domain)
    if (!zone) return fail(c, 'Domain is not opted in to API access.')
    if (group === 'domain') return c.json({ status: 'SUCCESS', ns: zone.nameservers })
    const record = zone.records.find((entry) => entry.id === id)
    if (action === 'retrieve')
      return c.json({
        status: 'SUCCESS',
        records: zone.records.map((entry) => ({
          id: entry.id,
          name: entry.name,
          type: entry.type,
          content: plain(entry),
          ttl: String(entry.ttl),
          prio: RANKED.has(entry.type) ? String(rank(entry)) : '0',
          notes: '',
        })),
      })
    if (action === 'create' && Number(input.ttl) >= 600)
      addRecord(store, zone, full(input.name, zone), input.type, neutral(input.type, input.content, input.prio), Number(input.ttl))
    else if (action === 'edit' && record && record.type === input.type)
      Object.assign(record, { value: neutral(input.type, input.content, input.prio), ttl: Number(input.ttl) })
    else if (action === 'delete' && record) zone.records = zone.records.filter((entry) => entry !== record)
    else return fail(c, 'Edit error: We were unable to edit the DNS record.')
    return c.json({ status: 'SUCCESS' })
  })
  return app
}

function powerdns(store: ZoneStore): Hono {
  const app = new Hono()
  app.use(async (c, next) => {
    if (c.req.header('x-api-key') !== 'pdns') return c.text('Unauthorized', 401)
    await next()
  })
  const base = '/api/v1/servers/localhost/zones'
  const zoneFor = (c: Context) => store.zones.find((zone) => `${zone.name}.` === c.req.param('zone'))!
  app.get(base, (c) =>
    c.json([
      ...store.zones.map((zone) => ({ id: `${zone.name}.`, name: `${zone.name}.`, kind: 'Native' })),
      { id: 'kopie.example.', name: 'kopie.example.', kind: 'Slave' },
    ]),
  )
  app.get(`${base}/:zone`, (c) => {
    const zone = zoneFor(c)
    return c.json({
      id: `${zone.name}.`,
      name: `${zone.name}.`,
      kind: 'Native',
      rrsets: sets(zone).map((records) => ({
        name: `${records[0]!.name}.`,
        type: records[0]!.type,
        ttl: records[0]!.ttl,
        comments: [],
        records: records.map((record) => ({ content: dotted(record), disabled: false })),
      })),
    })
  })
  app.patch(`${base}/:zone`, async (c) => {
    const zone = zoneFor(c)
    interface Input {
      name: string
      type: string
      ttl?: number
      changetype: string
      records?: { content: string; disabled: boolean }[]
    }
    for (const set of ((await c.req.json()) as { rrsets: Input[] }).rrsets) {
      if (!set.name.endsWith('.')) return c.json({ error: `RRset ${set.name} IN ${set.type}: Name is out of zone` }, 422)
      const values = set.changetype === 'DELETE' ? [] : set.records!.map((record) => strictText(set.type, record.content))
      replaceSet(store, zone, set.name.slice(0, -1), set.type, values, set.ttl ?? 0)
    }
    return c.body(null, 204)
  })
  app.put(`${base}/:zone/notify`, (c) => c.json({ error: 'not a master' }, 422))
  return app
}

function technitium(store: ZoneStore): Hono {
  const app = new Hono()
  const pieces = new Map<string, string[]>()
  const comments = new Map<string, string>()
  const split = (text: string) => writeTxt(text).slice(1, -1).replaceAll('\\"', '"').split('" "')
  const chunks = (record: StoredRecord) => pieces.get(record.id) ?? split(record.value)
  const encode = (text: string) => Buffer.from(text).toString('base64')
  const refuse = (c: Context, errorMessage: string) => c.json({ status: 'error', errorMessage, stackTrace: 'at DnsServerCore' })
  const data = (record: StoredRecord): object => {
    const [a = '', b = '', x = '', ...more] = record.value.split(' ')
    switch (record.type) {
      case 'TXT': {
        const parts = chunks(record)
        const splitText = parts.slice(0, -1).some((part) => Buffer.byteLength(part) !== 255)
        return {
          text: parts.join(splitText ? '\n' : ''),
          splitText,
          characterStrings: parts,
          characterStringsBase64: parts.map(encode),
        }
      }
      case 'MX':
        return { preference: Number(a), exchange: b }
      case 'SRV':
        return { priority: Number(a), weight: Number(b), port: Number(x), target: more[0] }
      case 'CAA':
        return { flags: Number(a), tag: b, value: [x, ...more].join(' ').slice(1, -1) }
      case 'CNAME':
        return { cname: record.value }
      case 'NS':
        return { nameServer: record.value }
      default:
        return { ipAddress: record.value }
    }
  }
  const need = (form: URLSearchParams, key: string) => {
    const value = form.get(key)
    if (value === null) throw new Error(`Parameter '${key}' missing.`)
    return value
  }
  const read = (form: URLSearchParams, type: string, fresh = false): { value: string; parts: string[] | null } => {
    const get = (key: string) => {
      const next = fresh ? form.get(`new${key[0]!.toUpperCase()}${key.slice(1)}`) : null
      return next ?? need(form, key)
    }
    const one = (value: string) => ({ value, parts: null })
    switch (type) {
      case 'TXT': {
        const parts = get('characterStringsBase64')
          .split(',')
          .map((part) => Buffer.from(part, 'base64').toString())
        if (parts.some((part) => Buffer.byteLength(part) > 255)) throw new Error('Character string too long.')
        return { value: parts.join(''), parts }
      }
      case 'MX':
        return one(`${Number(get('preference'))} ${get('exchange')}`)
      case 'SRV':
        return one(`${get('priority')} ${get('weight')} ${get('port')} ${get('target')}`)
      case 'CAA':
        return one(`${get('flags')} ${get('tag')} "${get('value')}"`)
      case 'CNAME':
        return one(get('cname'))
      case 'NS':
        return one(get('nameServer'))
      default:
        return one(get('ipAddress'))
    }
  }
  app.use(async (c, next) => {
    if (c.req.header('authorization') !== 'Bearer technitium-token')
      return c.json({ status: 'invalid-token', errorMessage: 'Invalid token or session expired.' })
    await next()
  })
  app.post('/api/zones/list', (c) =>
    c.json({
      status: 'ok',
      response: {
        zones: [
          { name: 'localhost', type: 'Primary', internal: true, disabled: false },
          { name: 'kopie.example', type: 'Secondary', internal: false, disabled: false },
          ...store.zones.map((zone) => ({ name: zone.name, type: 'Primary', internal: false, disabled: false })),
        ],
      },
    }),
  )
  app.post('/api/zones/records/:action', async (c) => {
    const form = new URLSearchParams(await c.req.text())
    const zone = store.zones.find((entry) => entry.name === need(form, 'zone'))
    if (!zone) return refuse(c, 'No such zone was found')
    const action = c.req.param('action')
    if (action === 'get')
      return c.json({
        status: 'ok',
        response: {
          records: [
            ...zone.records.map((record) => ({
              disabled: false,
              name: record.name,
              type: record.type,
              ttl: record.ttl,
              rData: data(record),
              ...(comments.has(record.id) ? { comments: comments.get(record.id) } : {}),
            })),
            { disabled: true, name: zone.name, type: 'A', ttl: 60, rData: { ipAddress: '192.0.2.250' } },
            { disabled: false, name: zone.name, type: 'RRSIG', ttl: 60, rData: { typeCovered: 'A' } },
          ],
        },
      })
    const name = need(form, 'domain')
    const type = need(form, 'type')
    const matches = (record: StoredRecord) => {
      if (record.name !== name || record.type !== type) return false
      if (type === 'CNAME' && action === 'update') return true
      const { value, parts } = read(form, type)
      return record.value === value && (parts === null || parts.join('|') === chunks(record).join('|'))
    }
    if (action === 'add') {
      const { value, parts } = read(form, type)
      addRecord(store, zone, name, type, value, Number(need(form, 'ttl')))
      if (parts) pieces.set(zone.records.at(-1)!.id, parts)
      return c.json({ status: 'ok', response: {} })
    }
    const found = zone.records.find(matches)
    if (!found) return refuse(c, `Cannot ${action} record: no such record exists.`)
    if (action === 'delete') zone.records = zone.records.filter((record) => record !== found)
    else {
      const { value, parts } = read(form, type, true)
      Object.assign(found, { value, ttl: Number(form.get('ttl') ?? 3600) })
      if (parts) pieces.set(found.id, parts)
      if (form.has('comments')) comments.set(found.id, form.get('comments')!)
      else comments.delete(found.id)
    }
    return c.json({ status: 'ok', response: {} })
  })
  return app
}

function route53(store: ZoneStore): Hono {
  const app = new Hono()
  const xml = (c: Context, text: string, status: 200 | 400 | 403 = 200) =>
    c.body(`<?xml version="1.0" encoding="UTF-8"?>\n${text}`, status, { 'content-type': 'text/xml' })
  const space = 'xmlns="https://route53.amazonaws.com/doc/2013-04-01/"'
  const problem = (c: Context, code: string, message: string, status: 400 | 403) =>
    xml(
      c,
      `<ErrorResponse ${space}><Error><Type>Sender</Type><Code>${code}</Code><Message>${message}</Message></Error><RequestId>1</RequestId></ErrorResponse>`,
      status,
    )
  const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;')
  app.use(async (c, next) => {
    if (!c.req.header('authorization')?.includes('Credential=AKIAROUTE/'))
      return problem(c, 'InvalidClientTokenId', 'The security token included in the request is invalid.', 403)
    await next()
  })
  app.get('/2013-04-01/hostedzone', (c) =>
    xml(
      c,
      `<ListHostedZonesResponse ${space}><HostedZones>${store.zones.map((zone) => `<HostedZone><Id>/hostedzone/Z${zone.id}</Id><Name>${zone.name}.</Name><CallerReference>x</CallerReference><Config><PrivateZone>false</PrivateZone></Config><ResourceRecordSetCount>9</ResourceRecordSetCount></HostedZone>`).join('')}<HostedZone><Id>/hostedzone/ZPRIV</Id><Name>intern.example.</Name><CallerReference>y</CallerReference><Config><PrivateZone>true</PrivateZone></Config></HostedZone></HostedZones><IsTruncated>false</IsTruncated><MaxItems>100</MaxItems></ListHostedZonesResponse>`,
    ),
  )
  const zoneFor = (c: Context) => store.zones.find((zone) => `Z${zone.id}` === c.req.param('zone'))!
  const setXml = (records: StoredRecord[]) =>
    `<ResourceRecordSet><Name>${records[0]!.name.replace('*', '\\052')}.</Name><Type>${records[0]!.type}</Type><TTL>${records[0]!.ttl}</TTL><ResourceRecords>${records.map((record) => `<ResourceRecord><Value>${escape(dotted(record))}</Value></ResourceRecord>`).join('')}</ResourceRecords></ResourceRecordSet>`
  app.get('/2013-04-01/hostedzone/:zone/rrset', (c) => {
    const zone = zoneFor(c)
    const all = sets(zone)
    const name = c.req.query('name')?.replace(/\.$/, '')
    const start = name
      ? Math.max(
          0,
          all.findIndex((records) => records[0]!.name === name && records[0]!.type === c.req.query('type')),
        )
      : 0
    const size = Math.min(Number(c.req.query('maxitems')) || 100, 5)
    const next = all[start + size]
    const alias = `<ResourceRecordSet><Name>alias.${zone.name}.</Name><Type>A</Type><AliasTarget><HostedZoneId>Z2</HostedZoneId><DNSName>lb.example.net.</DNSName><EvaluateTargetHealth>false</EvaluateTargetHealth></AliasTarget></ResourceRecordSet>`
    return xml(
      c,
      `<ListResourceRecordSetsResponse ${space}><ResourceRecordSets>${all
        .slice(start, start + size)
        .map(setXml)
        .join(
          '',
        )}${next ? '' : alias}</ResourceRecordSets><IsTruncated>${next ? 'true' : 'false'}</IsTruncated>${next ? `<NextRecordName>${next[0]!.name}.</NextRecordName><NextRecordType>${next[0]!.type}</NextRecordType>` : ''}<MaxItems>${size}</MaxItems></ListResourceRecordSetsResponse>`,
    )
  })
  const reader = new XMLParser({ isArray: (name) => name === 'Change' || name === 'ResourceRecord', parseTagValue: false })
  app.post('/2013-04-01/hostedzone/:zone/rrset', async (c) => {
    const zone = zoneFor(c)
    const input = reader.parse(await c.req.text()).ChangeResourceRecordSetsRequest.ChangeBatch.Changes.Change as Record<string, any>[]
    for (const change of input) {
      const set = change.ResourceRecordSet
      const name = String(set.Name).replace(/\.$/, '')
      const values = (set.ResourceRecords.ResourceRecord as { Value: string }[]).map((record) => strictText(set.Type, record.Value))
      if (change.Action === 'DELETE') {
        const current = zone.records.filter((record) => record.name === name && record.type === set.Type)
        if (current.length !== values.length || current.some((record) => !values.includes(record.value) || record.ttl !== Number(set.TTL)))
          return problem(c, 'InvalidChangeBatch', 'the values provided do not match the current values', 400)
        replaceSet(store, zone, name, set.Type, [], 0)
      } else replaceSet(store, zone, name, set.Type, values, Number(set.TTL))
    }
    return xml(
      c,
      `<ChangeResourceRecordSetsResponse ${space}><ChangeInfo><Id>/change/C1</Id><Status>PENDING</Status><SubmittedAt>2026-12-23T00:00:00Z</SubmittedAt></ChangeInfo></ChangeResourceRecordSetsResponse>`,
    )
  })
  return app
}

export const FAKES: Record<DnsProviderId, FakeProvider> = {
  cloudflare: { config: { token: 'cf' }, wrong: { token: 'x' }, path: '', build: (store) => cloudflareApi(store, 'cf') },
  hetzner: { config: { token: 'hz' }, wrong: { token: 'x' }, path: '', build: (store) => hetznerApi(store, 'hz') },
  ionos: { config: { key: 'praefix.geheim' }, wrong: { key: 'x' }, path: '', build: ionos },
  united_domains: { config: { key: 'praefix.geheim' }, wrong: { key: 'x' }, path: '', build: ionos },
  netcup: { config: { key: 'netcup-schluessel' }, wrong: { key: 'x' }, path: '', build: netcup },
  netcup_ccp: {
    config: { customer: '4711', key: 'key', password: 'passwort' },
    wrong: { customer: '4711', key: 'key', password: 'x' },
    path: '/',
    build: netcupCcp,
  },
  inwx: { config: { user: 'emi', password: 'passwort', totp: INWX_SECRET }, wrong: { user: 'emi', password: 'x' }, path: '/', build: inwx },
  route53: { config: { id: 'AKIAROUTE', secret: 'geheim' }, wrong: { id: 'AKIAX', secret: 'x' }, path: '', build: route53 },
  desec: { config: { token: 'desec-token' }, wrong: { token: 'x' }, path: '', build: desec },
  digitalocean: { config: { token: 'ocean' }, wrong: { token: 'x' }, path: '', build: digitalocean },
  gandi: { config: { token: 'gandi-token' }, wrong: { token: 'x' }, path: '', build: gandi },
  ovh: {
    config: { app: 'app', secret: 'geheim', consumer: 'verbraucher' },
    wrong: { app: 'app', secret: 'x', consumer: 'verbraucher' },
    path: '',
    build: ovh,
  },
  porkbun: { config: { key: 'pk1_x', secret: 'sk1_x' }, wrong: { key: 'pk1_x', secret: 'x' }, path: '', build: porkbun },
  powerdns: { config: { key: 'pdns' }, wrong: { key: 'x' }, path: '', build: powerdns },
  technitium: { config: { token: 'technitium-token' }, wrong: { token: 'x' }, path: '', build: technitium },
}

export async function serveFake(app: Hono): Promise<{ url: string; close: () => void }> {
  const root = new Hono()
  root.onError((error, c) => c.json({ message: error.message, error: error.message, errors: [{ message: error.message }] }, 422))
  root.route('/', app)
  return new Promise((resolve) => {
    const server = serve({ fetch: root.fetch, hostname: '127.0.0.1', port: 0 }, (info: AddressInfo) =>
      resolve({
        url: `http://127.0.0.1:${info.port}`,
        close: () => {
          ;(server as Server).closeAllConnections()
          server.close()
        },
      }),
    )
  })
}
