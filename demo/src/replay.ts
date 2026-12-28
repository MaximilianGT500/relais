import { Problem, textOf } from '@shared/problem.ts'
import { m, type Text } from '@shared/speech.ts'
import type { DeliveryItem, IncidentItem, QueueItem, RuleItem, ServiceSuppressed, SessionInfo } from '@shared/types.ts'
import type {
  Badges,
  IncidentOverview,
  QuarantineOverview,
  QueueOverview,
  RecipientBlock,
  RecipientDetail,
  RecipientItem,
  RecipientOverview,
  ServiceOverview,
  SettingsOverview,
} from '@shared/views.ts'
import { failure } from '../../server/api/common.ts'
import { boundsOf, isRange } from '../../server/stats.ts'
import { backend, isLive } from './backend.ts'
import * as data from './data.ts'

const NOTE = m`Das ist nur eine Demo, hier wird nichts gespeichert.`
const ME = 'Demo'

const acked = new Map<number, number | null>()
const settled = new Map<number, number | null>()
const rules = new Map<string, Partial<RuleItem>>()
const gone = new Set<string>()
const held = new Map<string, string>()
const dropped = new Set<number>()

class Refusal extends Problem {
  readonly status: number

  constructor(status: number, text: Text) {
    super(text)
    this.status = status
  }
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const contains = (needle: string, ...fields: (string | null | undefined)[]) => fields.some((field) => field?.toLowerCase().includes(needle))
const isFailure = (item: DeliveryItem) => item.status === 'bounced' || item.status === 'expired'
const isOutbound = (item: DeliveryItem) => item.direction === 'out' || item.direction === 'forward'

const mark = (item: DeliveryItem): DeliveryItem => {
  const at = acked.get(item.id)
  return at === undefined ? item : { ...item, ackAt: at, ackBy: at === null ? null : ME }
}

function cut<T extends { at: number; id: number }>(rows: T[], query: URLSearchParams, fallback: number) {
  const limit = Number(query.get('limit')) || fallback
  const cursor = query.get('cursor')
  const [at = 0, id = 0] = cursor ? cursor.split('-').map(Number) : []
  const rest = cursor ? rows.filter((row) => row.at < at || (row.at === at && row.id < id)) : rows
  const items = rest.slice(0, limit)
  const last = items.at(-1)
  return { items, next: rest.length > limit && last ? `${last.at}-${last.id}` : null, paged: cursor !== null }
}

const since = (query: URLSearchParams) => {
  const range = query.get('range') ?? undefined
  return boundsOf(isRange(range) ? range : '24h').from
}

export async function visible(): Promise<DeliveryItem[]> {
  const now = Date.now()
  return (await data.deliveries()).filter((item) => item.at <= now).map(mark)
}

async function listDeliveries(query: URLSearchParams) {
  const [rows, { totals }] = await Promise.all([visible(), data.snapshot()])
  const from = since(query)
  const q = query.get('q')?.trim().toLowerCase()
  const among = (key: string) => query.get(key)?.split(',').filter(Boolean)
  const status = among('status')
  const direction = among('direction')
  const found = rows.filter(
    (item) =>
      item.at >= from &&
      (!status?.length || status.includes(item.status)) &&
      (!direction?.length || direction.includes(item.direction)) &&
      (!query.get('provider') || item.provider === query.get('provider')) &&
      (!query.get('category') || item.category === query.get('category')) &&
      (!query.get('kind') || item.kind === query.get('kind')) &&
      (!query.get('via') || (item.via ?? 'direct') === query.get('via')) &&
      (!query.get('rcpt') || item.rcpt.toLowerCase() === query.get('rcpt')) &&
      (query.get('open') !== '1' || item.ackAt === null) &&
      (query.get('complaint') !== '1' || item.complaintAt !== null) &&
      (!q || contains(q, item.rcpt, item.origTo, item.sender, item.user, item.subject, item.response)),
  )
  const plain =
    !status?.length &&
    !q &&
    ['provider', 'category', 'kind', 'via', 'rcpt', 'open', 'complaint'].every((key) => !query.get(key)) &&
    (direction?.length ?? 4) === 4
  const { items, next, paged } = cut(found, query, 100)
  const recorded = totals[query.get('range') ?? '24h'] ?? 0
  return { items, next, total: paged ? null : plain ? Math.max(found.length, recorded) : found.length }
}

async function blocks(): Promise<Map<string, RecipientBlock[]>> {
  const { services, snapshots } = (await backend()).ctx
  const found = new Map<string, RecipientBlock[]>()
  for (const { id, type, name, driver } of services.active())
    for (const entry of snapshots.data<ServiceSuppressed[]>(services.key(id, 'suppressed')) ?? [])
      found.set(entry.address, [
        ...(found.get(entry.address) ?? []),
        { service: id, type, name, entry, removable: driver.unsuppress !== undefined },
      ])
  return found
}

function summarize(address: string, items: DeliveryItem[], own: RecipientBlock[] = []): RecipientItem {
  const [last] = items
  return {
    address,
    provider: last?.provider ?? null,
    status: last?.status ?? null,
    category: (last?.category ?? null) as RecipientItem['category'],
    kind: last?.kind ?? null,
    delivered: items.filter((item) => item.status === 'delivered' || item.status === 'relayed').length,
    failed: items.filter(isFailure).length,
    at: last?.at ?? null,
    blocks: own,
  }
}

async function listRecipients(query: URLSearchParams): Promise<RecipientOverview> {
  const [reply, blocked] = await Promise.all([recorded('recipients', query) as Promise<RecipientOverview>, blocks()])
  const totals = { ...reply.totals, blocked: blocked.size }
  const q = query.get('q')?.trim().toLowerCase()
  if (!q) return { ...reply, totals, items: reply.items.map((item) => ({ ...item, blocks: blocked.get(item.address) ?? [] })) }
  const from = since(query)
  const rows = (await visible()).filter((item) => item.at >= from && isOutbound(item) && item.rcpt.includes(q))
  const items = [...Map.groupBy(rows, (item) => item.rcpt)].map(([address, own]) => summarize(address, own, blocked.get(address)))
  const known = new Set(items.map((item) => item.address))
  for (const [address, own] of blocked) if (!known.has(address) && address.includes(q)) items.push(summarize(address, [], own))
  items.sort((a, b) => b.failed - a.failed || (b.at ?? 0) - (a.at ?? 0))
  return { ...reply, totals, items: items.slice(0, 200), more: items.length > 200 }
}

async function recipient(address: string): Promise<RecipientDetail> {
  const [rows, blocked] = await Promise.all([visible(), blocks()])
  const items = rows.filter((item) => isOutbound(item) && item.rcpt === address)
  return {
    address,
    provider: items[0]?.provider ?? null,
    firstAt: items.length > 0 ? Math.min(...items.map((item) => item.firstAt)) : null,
    deliveredAt: items.find((item) => item.status === 'delivered')?.at ?? null,
    counts: Object.fromEntries([...Map.groupBy(items, (item) => item.status)].map(([status, own]) => [status, own.length])),
    items: items.slice(0, 30),
    blocks: blocked.get(address) ?? [],
  }
}

async function listScans(query: URLSearchParams) {
  const [rows, { scanTotals }] = await Promise.all([data.scans(), data.snapshot()])
  const from = since(query)
  const now = Date.now()
  const q = query.get('q')?.trim().toLowerCase()
  const outbound = query.get('outbound')
  const symbol = query.get('symbol')
  const found = rows.filter(
    (scan) =>
      scan.at >= from &&
      scan.at <= now &&
      (!query.get('action') || scan.action === query.get('action')) &&
      (!outbound || (scan.user !== null) === (outbound === '1')) &&
      (!symbol || scan.symbols.some((entry) => entry.name === symbol)) &&
      (!q || contains(q, scan.sender, scan.rcpt, scan.subject, scan.user, scan.ip)),
  )
  const plain = !q && !query.get('action') && !outbound && !symbol
  const { items, next, paged } = cut(found, query, 100)
  const total = plain ? Math.max(found.length, scanTotals[query.get('range') ?? '24h'] ?? 0) : found.length
  return { items: items.map(({ symbols: _, messageId: __, ...scan }) => scan), next, total: paged ? null : total }
}

async function listLogs(query: URLSearchParams) {
  const [rows, { logServices }] = await Promise.all([data.logs(), data.snapshot()])
  const now = Date.now()
  const q = query.get('q')?.trim().toLowerCase()
  const calm = ['info', 'notice', 'debug', '5', '6', '7']
  const found = rows.filter(
    (line) =>
      line.at <= now &&
      (!query.get('service') || line.service === query.get('service')) &&
      (query.get('priority') !== 'problem' || !calm.includes(line.priority)) &&
      (!q || contains(q, line.message, line.program)),
  )
  const { items, next } = cut(found, query, 300)
  return { items, next, services: logServices }
}

async function recorded(path: string, query: URLSearchParams): Promise<unknown> {
  const { replies, shared } = await data.snapshot()
  const range = query.get('range')
  const domain = query.get('domain')
  const params = [domain && `domain=${domain}`, range && `range=${range}`].filter(Boolean).join('&')
  const reply = replies[params ? `${path}?${params}` : path]
  if (reply === undefined) throw new Refusal(404, m`Diese Auswahl ist in der Demo nicht enthalten.`)
  return shared[path] ? { ...shared[path], ...(reply as object) } : reply
}

async function young<T extends { lastRunAt?: number | null; lastOkAt: number | null; nextAt?: number | null }>(sources: T[]): Promise<T[]> {
  const { at } = await data.snapshot()
  const shift = Date.now() - at
  return sources.map((source) => ({
    ...source,
    lastOkAt: source.lastOkAt && source.lastOkAt + shift,
    ...(source.lastRunAt === undefined
      ? {}
      : { lastRunAt: source.lastRunAt && source.lastRunAt + shift, nextAt: source.nextAt && source.nextAt + shift }),
  }))
}

const settle = (incident: IncidentItem): IncidentItem => {
  const at = settled.get(incident.id)
  return at === undefined ? incident : { ...incident, ackAt: at, ackBy: at === null ? null : ME }
}

async function queue(): Promise<QueueOverview> {
  const reply = (await recorded('queue', new URLSearchParams())) as QueueOverview
  const items = (reply.data ?? [])
    .filter((item: QueueItem) => !gone.has(item.id))
    .map((item: QueueItem) => ({ ...item, queue: held.get(item.id) ?? item.queue }))
  return { ...reply, data: items }
}

async function quarantine(): Promise<QuarantineOverview> {
  const reply = (await recorded('quarantine', new URLSearchParams())) as QuarantineOverview
  return { ...reply, data: (reply.data ?? []).filter((item) => !dropped.has(item.id)) }
}

async function badges(): Promise<Badges> {
  const reply = (await recorded('badges', new URLSearchParams())) as Badges
  const [rows, waiting, stored, alerts] = await Promise.all([visible(), queue(), quarantine(), incidents()])
  return {
    ...reply,
    bounces: rows.filter((item) => isFailure(item) && isOutbound(item) && item.ackAt === null).length,
    incidents: alerts.open.filter((incident) => incident.ackAt === null && incident.severity !== 'info').length,
    queue: waiting.data?.length ?? 0,
    quarantine: stored.data?.length ?? 0,
    sources: await young(reply.sources),
  }
}

async function incidents(): Promise<IncidentOverview> {
  const reply = (await recorded('incidents', new URLSearchParams())) as IncidentOverview
  return { ...reply, open: reply.open.map(settle), rules: reply.rules.map((rule) => ({ ...rule, ...rules.get(rule.type) })) }
}

async function read(path: string, query: URLSearchParams): Promise<unknown> {
  const [head, id] = path.split('/')
  if (head === 'messages' && id) {
    const found = await data.message(Number(id))
    if (!found) throw new Refusal(404, m`Die Demo enthält Einzelheiten nur zu neueren Nachrichten und zu allen Bounces.`)
    return { ...found, deliveries: found.deliveries.map((delivery) => ({ ...delivery, ...mark(delivery) })) }
  }
  if (head === 'scans' && id) {
    const found = (await data.scans()).find((scan) => scan.id === Number(id))
    if (!found) throw new Refusal(404, 'Diese Prüfung ist in der Demo nicht enthalten.')
    return found
  }
  switch (path) {
    case 'deliveries':
      return listDeliveries(query)
    case 'deliveries.csv':
    case 'recipients.csv':
      throw new Refusal(400, m`Downloads gibt es erst in deiner eigenen Installation.`)
    case 'recipients':
      return id ? recipient(id) : listRecipients(query)
    case 'scans':
      return listScans(query)
    case 'logs':
      return listLogs(query)
    case 'session':
      return { ...((await recorded(path, query)) as SessionInfo), home: '../' }
    case 'badges':
      return badges()
    case 'queue':
      return queue()
    case 'quarantine':
      return quarantine()
    case 'incidents':
      return incidents()
    case 'overview': {
      const reply = (await recorded(path, query)) as { incidents: IncidentItem[] }
      return { ...reply, incidents: reply.incidents.map(settle) }
    }
    case 'settings': {
      const [reply, { history }] = await Promise.all([recorded(path, query) as Promise<SettingsOverview>, backend()])
      return { ...reply, sources: await young(reply.sources), audit: [...(await history()), ...reply.audit] }
    }
    case 'services': {
      const [reply, { watched }] = await Promise.all([recorded(path, query) as Promise<ServiceOverview>, backend()])
      return { ...reply, roundtrips: watched() }
    }
    default:
      return recorded(path, query)
  }
}

async function write(method: string, path: string, input: Record<string, any>): Promise<unknown> {
  await pause(280)
  const now = Date.now()
  if (path === 'queue/action') {
    for (const id of input.ids as string[]) {
      if (input.action === 'delete') gone.add(id)
      if (input.action === 'hold') held.set(id, 'hold')
      if (input.action === 'unhold') held.set(id, 'deferred')
    }
    return { ok: true }
  }
  if (path === 'quarantine/action') {
    for (const id of input.ids as number[]) dropped.add(id)
    return { ok: true }
  }
  if (path === 'bounces/ack') {
    const ids = input.all
      ? (await visible()).filter((item) => isFailure(item) && item.ackAt === null).map((item) => item.id)
      : (input.ids as number[])
    for (const id of ids) acked.set(id, input.done === false ? null : now)
    return { changes: ids.length }
  }
  const incident = /^incidents\/(\d+)\/ack$/.exec(path)
  if (incident) {
    settled.set(Number(incident[1]), input.done === false ? null : now)
    return { ok: true }
  }
  const rule = /^rules\/(\w+)$/.exec(path)
  if (rule && method === 'PUT') {
    const type = rule[1]!
    const before = (await incidents()).rules.find((entry) => entry.type === type)!
    const next = { ...rules.get(type), ...input, params: { ...before.params, ...input.params } } as Partial<RuleItem>
    rules.set(type, next)
    return { ...before, ...next }
  }
  if (/^(services|blocklists)\/check$/.test(path)) {
    await pause(700)
    return { ok: true }
  }
  throw new Refusal(
    400,
    path.startsWith('test/') || path.endsWith('/test') ? m`Das ist nur eine Demo ohne Verbindung zu einem Server.` : NOTE,
  )
}

export async function replay(address: string, init?: RequestInit): Promise<Response> {
  const url = new URL(address, 'https://relais.emi.example')
  const path = decodeURIComponent(url.pathname.replace(/^\/api\//, ''))
  const method = init?.method ?? 'GET'
  const respond = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  try {
    if (isLive(path)) {
      const { api } = await backend()
      if (method !== 'GET') await pause(320)
      return await api.request(`${url.pathname.replace(/^\/api/, '')}${url.search}`, {
        method,
        headers: { 'content-type': 'application/json' },
        ...(init?.body ? { body: init.body } : {}),
      })
    }
    if (method === 'GET') return respond(200, await read(path, url.searchParams))
    const input = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {}
    return respond(200, await write(method, path, input))
  } catch (error) {
    if (error instanceof Refusal) return respond(error.status, failure(error.text))
    return respond(502, failure(error instanceof Error ? textOf(error) : m`Unbekannter Fehler`))
  }
}
