import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

type Json = any
type Query = Record<string, string | number | undefined>

const project = resolve(import.meta.dirname, '..')
const target = join(import.meta.dirname, 'public/data')
const RANGES = ['1h', '6h', '24h', '7d', '30d', '90d', '1y']
const RANGED = ['overview', 'providers', 'recipients', 'bounces/summary', 'rspamd', 'sending', 'logins', 'reports']
const SCAN_KEYS = [
  'id',
  'message',
  'at',
  'action',
  'score',
  'required',
  'sender',
  'rcpt',
  'ip',
  'user',
  'subject',
  'size',
  'duration',
  'messageId',
]
const MINUTE = 60_000
const CHUNK = 100
const OPEN_FOR: Record<string, number> = {
  provider_block: 131,
  blocklist: 372,
  login_attack: 41,
  mailbox_quota: 1500,
  queue_age: 214,
  bounce_rate: 78,
}

function lastWorkday(): string {
  const day = new Date(Date.now() - 24 * 60 * MINUTE)
  while (day.getDay() < 2 || day.getDay() > 5) day.setDate(day.getDate() - 1)
  day.setHours(15, 15, 0, 0)
  return day.toISOString()
}

function freePort(): Promise<number> {
  return new Promise((done) => {
    const probe = createServer()
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo
      probe.close(() => done(port))
    })
  })
}

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))

async function openServer() {
  const port = await freePort()
  const dataDir = mkdtempSync(join(tmpdir(), 'relais-demo-'))
  const child = spawn(process.execPath, ['--import', join(import.meta.dirname, 'fixed-clock.ts'), 'server/index.ts', '--demo'], {
    cwd: project,
    env: {
      ...process.env,
      DEMO_CLOCK: process.env.DEMO_CLOCK ?? lastWorkday(),
      DATA_DIR: dataDir,
      HOST: '127.0.0.1',
      PORT: String(port),
      TZ: 'Europe/Berlin',
      LOG_LEVEL: 'warn',
    },
    stdio: ['ignore', 'inherit', 'inherit'],
  })
  const get = async (path: string, query: Query = {}): Promise<Json> => {
    const params = new URLSearchParams(Object.entries(query).flatMap(([key, value]) => (value === undefined ? [] : [[key, String(value)]])))
    const reply = await fetch(`http://127.0.0.1:${port}/api/${path}?${params}`)
    if (!reply.ok) throw new Error(`${path}: HTTP ${reply.status}`)
    return reply.json()
  }
  const close = async () => {
    const ended = new Promise((done) => child.once('exit', done))
    child.kill()
    await ended
    rmSync(dataDir, { recursive: true, force: true })
  }
  return { get, close }
}

async function untilReady(get: (path: string, query?: Query) => Promise<Json>) {
  for (let attempt = 0; attempt < 180; attempt++) {
    await pause(1000)
    try {
      const [{ sources }, { domains }, blocklists] = await Promise.all([get('badges'), get('domains'), get('blocklists')])
      const waiting = sources.filter((source: Json) => source.enabled && !source.lastOkAt)
      if (waiting.length === 0 && domains.every((report: Json) => report.checks.length > 0) && blocklists.report) return
    } catch {
      continue
    }
  }
  throw new Error('Der Demo-Server wurde nicht rechtzeitig fertig')
}

function shift(value: Json, delta: number): Json {
  if (Array.isArray(value)) return value.map((entry) => shift(entry, delta))
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, shift(entry, delta)]))
  return typeof value === 'number' && value > 1_600_000_000_000 ? value + delta : value
}

const newest = (a: Json, b: Json) => b.at - a.at || b.id - a.id
const unique = (items: Json[]) => [...new Map(items.map((item) => [item.id, item])).values()]
const childrenOf = (detail: Json): number[] => detail.events.flatMap((event: Json) => event.data?.child ?? [])

const { get, close } = await openServer()

async function pages(path: string, limit: number, amount: number, query: Query = {}): Promise<Json[]> {
  const items: Json[] = []
  let cursor: string | undefined
  while (items.length < amount) {
    const page = await get(path, { ...query, limit, cursor })
    items.push(...page.items)
    cursor = page.next ?? undefined
    if (!cursor) break
  }
  return items.slice(0, amount)
}

async function perRange(read: (range: string) => Promise<Json>): Promise<Record<string, Json>> {
  return Object.fromEntries(await Promise.all(RANGES.map(async (range) => [range, await read(range)])))
}

async function record() {
  await untilReady(get)

  const replies: Record<string, Json> = {}
  for (const path of [
    'session',
    'badges',
    'queue',
    'quarantine',
    'domains',
    'blocklists',
    'mailboxes',
    'services',
    'incidents',
    'settings',
    'routes',
  ])
    replies[path] = await get(path)
  const ranged = [...RANGED, ...(await get('sending', { range: '24h' })).items.map(({ item }: Json) => `sending/${item.id}`)]
  for (const path of ranged) for (const range of RANGES) replies[`${path}?range=${range}`] = await get(path, { range })
  for (const { domain } of replies['reports?range=1y'].summary)
    for (const range of RANGES) replies[`reports?domain=${domain}&range=${range}`] = await get('reports', { range, domain })

  const recent = await pages('deliveries', 1000, 5000, { range: '30d' })
  const failed = await pages('deliveries', 1000, 2000, { range: '30d', status: 'bounced,expired' })
  const waiting = await pages('deliveries', 1000, 500, { range: '30d', status: 'deferred,queued,held' })
  let deliveries = unique([...recent, ...failed, ...waiting])
  const totals = await perRange(async (range) => (await get('deliveries', { range, limit: 1 })).total)

  const wanted = new Set<number>([
    ...[...recent.slice(0, 700), ...failed, ...waiting].map((item) => item.message),
    ...[...replies.queue.data, ...replies.quarantine.data].flatMap((item: Json) => item.message ?? []),
  ])
  let details: Json[] = []
  for (const message of wanted) {
    const detail = await get(`messages/${message}`)
    details.push(detail)
    for (const child of childrenOf(detail)) wanted.add(child)
  }

  const scanIds = new Set<number>((await pages('scans', 500, 1500, { range: '30d' })).map((scan) => scan.id))
  for (const { scan } of details) if (scan) scanIds.add(scan.id)
  let scans: Json[] = []
  for (const id of scanIds) scans.push(await get(`scans/${id}`))
  const scanTotals = await perRange(async (range) => (await get('scans', { range })).total)

  const logs = unique([
    ...(await pages('logs', 1000, 3000)),
    ...(await pages('logs', 1000, 400, { priority: 'problem' })),
    ...(await pages('logs', 500, 500, { service: 'dovecot' })),
    ...(await pages('logs', 500, 500, { service: 'netfilter' })),
  ]).toSorted(newest)
  const { services: logServices } = await get('logs', { limit: 1 })

  const at = Math.max(...replies.badges.sources.map((source: Json) => source.lastOkAt ?? 0))
  const start = at - 4 * MINUTE

  const { settings } = replies.settings
  Object.assign(settings.general, { publicUrl: 'https://relais.emi.example' })
  Object.assign(settings.mailcow, { url: 'https://mail.emi.example', logInterval: 10 })
  Object.assign(settings.rspamd, { url: '' })
  for (const list of [replies.incidents.open, ...RANGES.map((range) => replies[`overview?range=${range}`].incidents)])
    for (const incident of list) if (incident.resolvedAt === null) incident.openedAt = start - (OPEN_FOR[incident.rule] ?? 95) * MINUTE

  const live = deliveries
    .toSorted(newest)
    .find((item) => item.status === 'bounced' && item.direction === 'out' && item.ackAt === null && !item.via)
  const delta = start + 25_000 - live.at
  const family = new Set<number>([live.message, ...childrenOf(details.find((detail) => detail.id === live.message))])
  const later = (items: Json[], message: (item: Json) => number) =>
    items.map((item) => (family.has(message(item)) ? shift(item, delta) : item))
  deliveries = later(deliveries, (item) => item.message).toSorted(newest)
  details = later(details, (detail) => detail.id)
  scans = later(scans, (scan) => scan.message).toSorted(newest)

  const symbols: [string, string | null][] = []
  const symbolIds = new Map<string, number>()
  const symbolId = ({ name, description }: Json) => {
    if (!symbolIds.has(name)) symbolIds.set(name, symbols.push([name, description]) - 1)
    return symbolIds.get(name)!
  }
  const scanRows = scans.map((scan) => [
    ...SCAN_KEYS.map((key) => scan[key]),
    scan.symbols.map((symbol: Json) => [symbolId(symbol), symbol.score, ...(symbol.options.length > 0 ? [symbol.options] : [])]),
  ])

  const shared: Record<string, Json> = {}
  for (const path of ranged) {
    const keys = RANGES.map((range) => `${path}?range=${range}`)
    const [first] = keys.map((key) => replies[key])
    const same = Object.keys(first).filter((name) =>
      keys.every((key) => JSON.stringify(replies[key][name]) === JSON.stringify(first[name])),
    )
    shared[path] = Object.fromEntries(same.map((name) => [name, first[name]]))
    for (const key of keys) replies[key] = Object.fromEntries(Object.entries(replies[key]).filter(([name]) => !same.includes(name)))
  }

  const chunks = Object.fromEntries(details.map((detail, index) => [detail.id, Math.floor(index / CHUNK)]))
  const stored = details.map((detail) => ({ ...detail, scan: detail.scan?.id ?? null }))
  const table = (items: Json[]) => [Object.keys(items[0]), ...items.map((item) => Object.values(item))]

  rmSync(target, { recursive: true, force: true })
  mkdirSync(target, { recursive: true })
  const save = (name: string, rows: Json[]) =>
    writeFileSync(join(target, name), `[\n${rows.map((row) => JSON.stringify(row)).join(',\n')}\n]\n`)
  writeFileSync(
    join(target, 'snapshot.json'),
    JSON.stringify({ start, at, shared, chunks, totals, scanTotals, symbols, logServices, replies }),
  )
  save('deliveries.json', table(deliveries))
  save('scans.json', [[...SCAN_KEYS, 'symbols'], ...scanRows])
  save('logs.json', table(logs))
  for (let index = 0; index * CHUNK < stored.length; index++)
    save(`messages-${index}.json`, stored.slice(index * CHUNK, (index + 1) * CHUNK))
  console.log(`Demo aufgezeichnet: ${deliveries.length} Zustellungen, ${details.length} Nachrichten, ${scans.length} Prüfungen`)
}

try {
  await record()
} finally {
  await close()
}
