import type { MailAlias, Mailbox, MailDomain, MailRoute, QueueItem } from '../../shared/types.ts'
import type { Context } from '../context.ts'
import { plural } from '../lib/format.ts'
import type { RawLog } from '../parsers/postfix.ts'
import { readFresh } from './cursor.ts'
import type { LogService } from './mailcow.ts'

type Json = Record<string, unknown>

interface LogCursor {
  anchor: string[]
  last: number
}

const MINUTE = 60_000
const PAGES = [500, 3000, 9999]

const text = (value: unknown) => (value === null || value === undefined ? '' : String(value))

const FORMATS: Partial<Record<LogService, (row: Json) => Omit<RawLog, 'time'> | null>> = {
  postfix: (row) => ({ program: text(row.program) || 'postfix', priority: text(row.priority) || 'info', message: text(row.message) }),
  dovecot: (row) => ({ program: text(row.program) || 'dovecot', priority: text(row.priority) || 'info', message: text(row.message) }),
  sogo: (row) => ({ program: text(row.program) || 'sogo', priority: text(row.priority) || 'info', message: text(row.message) }),
  netfilter: (row) => ({ program: 'netfilter', priority: text(row.priority) || 'info', message: text(row.message) }),
  acme: (row) => ({ program: 'acme', priority: 'info', message: text(row.message) }),
  watchdog: (row) => {
    if (row.message) return { program: 'watchdog', priority: 'warn', message: text(row.message) }
    if (Number(row.lvl) >= 100 && Number(row.hpdiff) === 0) return null
    return {
      program: 'watchdog',
      priority: Number(row.lvl) < 50 ? 'crit' : 'warn',
      message: `${text(row.service)}: Zustand ${text(row.lvl)} % (${text(row.hpnow)} von ${text(row.hptotal)})`,
    }
  },
  ratelimited: (row) => ({
    program: 'ratelimit',
    priority: 'warn',
    message: `Rate-Limit ${text(row.rl_name)} erreicht: ${text(row.user) || text(row.from)} an ${text(row.rcpt)}`,
  }),
}

export function stampLines(rows: Json[], service: LogService, last: number): { lines: RawLog[]; last: number } {
  const format = FORMATS[service]
  if (!format) return { lines: [], last }
  let previous = last
  const lines: RawLog[] = []
  for (const row of rows) {
    const second = (Number(row.time) || 0) * 1000
    const at = previous >= second && previous < second + 999 ? previous + 1 : second
    previous = at
    const line = format(row)
    if (line && line.message) lines.push({ ...line, time: at })
  }
  return { lines, last: previous }
}

async function pullLog(ctx: Context, service: LogService, store: (lines: RawLog[]) => void): Promise<{ count: number; gap: boolean }> {
  const key = `log.${service}`
  const cursor = ctx.cursors.get<LogCursor>(key)
  const client = ctx.clients().mailcow
  const fresh = await readFresh(
    (count) => client.logs(service, count),
    cursor?.anchor ?? null,
    (row) => JSON.stringify(row),
    PAGES,
  )
  const { lines, last } = stampLines(fresh.rows, service, cursor?.last ?? 0)
  ctx.db.tx(() => {
    store(lines)
    ctx.cursors.set(key, { anchor: fresh.anchor, last } satisfies LogCursor)
  })
  return { count: lines.length, gap: fresh.gap }
}

function storeLog(ctx: Context, service: LogService, lines: RawLog[]) {
  for (const line of lines) {
    ctx.db.run('INSERT INTO logs (at, service, program, priority, qid, message) VALUES (?, ?, ?, ?, NULL, ?)', [
      line.time,
      service,
      line.program,
      line.priority,
      line.message,
    ])
  }
}

export async function refreshQueue(ctx: Context): Promise<string> {
  const items = await ctx.clients().mailcow.queue()
  for (const item of items) {
    item.message =
      ctx.db.value<number>('SELECT id FROM messages WHERE qid = ? AND closed_at IS NULL ORDER BY first_at DESC LIMIT 1', [item.id]) ?? null
  }
  items.sort((a, b) => a.at - b.at)
  ctx.snapshots.put('queue', items)
  const count = (name: string) => items.filter((item) => item.queue === name).length
  ctx.gauges.record('queue.total', items.length)
  ctx.gauges.record('queue.deferred', count('deferred'))
  ctx.gauges.record('queue.oldest', items[0] ? Math.max(0, Date.now() - items[0].at) / 1000 : 0)
  ctx.bus.emit('queue', { total: items.length })
  return items.length === 1 ? '1 Nachricht' : `${items.length} Nachrichten`
}

export async function refreshQuarantine(ctx: Context): Promise<string> {
  const items = await ctx.clients().mailcow.quarantine()
  items.sort((a, b) => b.at - a.at)
  ctx.snapshots.put('quarantine', items)
  ctx.gauges.record('quarantine.total', items.length)
  return plural(items.length, 'Nachricht', 'Nachrichten')
}

export async function refreshDirectory(ctx: Context): Promise<string> {
  const client = ctx.clients().mailcow
  const [domains, mailboxes, aliases, routes, writable, policy] = await Promise.all([
    client.domains(),
    client.mailboxes(),
    client.aliases().catch(() => null),
    client.routes().catch(() => null),
    client.writable().catch(() => null),
    client.passwordPolicy().catch(() => null),
  ])
  const queue = [...domains]
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      for (let domain = queue.pop(); domain; domain = queue.pop()) domain.dkim = await client.dkim(domain.name).catch(() => null)
    }),
  )
  ctx.snapshots.put('domains', domains)
  ctx.snapshots.put('mailboxes', mailboxes)
  if (aliases) ctx.snapshots.put('aliases', aliases)
  if (routes) ctx.snapshots.put('routes', routes)
  if (writable !== null) ctx.snapshots.put('mailcow.writable', writable)
  if (policy) ctx.snapshots.put('mailcow.policy', policy)
  return `${plural(domains.length, 'Domain', 'Domains')}, ${plural(mailboxes.length, 'Postfach', 'Postfächer')}`
}

async function refreshHost(ctx: Context): Promise<string> {
  const client = ctx.clients().mailcow
  const [host, containers] = await Promise.all([client.host(), client.containers()])
  ctx.snapshots.put('host', host)
  ctx.snapshots.put('containers', containers)
  if (host.disk) ctx.gauges.record('host.disk', host.disk.percent)
  if (host.cpu !== null) ctx.gauges.record('host.cpu', host.cpu)
  if (host.memory !== null) ctx.gauges.record('host.memory', host.memory)
  const down = containers.filter((container) => container.state !== 'running').length
  return down > 0 ? `${down} von ${containers.length} Containern laufen nicht` : `${containers.length} Container laufen`
}

export function registerMailcow(ctx: Context) {
  const configured = () => ctx.clients().mailcow.configured
  const when = (interval: () => number) => () => (configured() ? interval() : null)
  const { scheduler } = ctx

  scheduler.add({
    id: 'mailcow.postfix',
    title: 'Postfix-Protokoll',
    group: 'mailcow',
    every: when(() => ctx.settings.get('mailcow').logInterval * 1000),
    run: async () => {
      const { count, gap } = await pullLog(ctx, 'postfix', (lines) => ctx.postfix.ingest(lines))
      const note = count === 1 ? '1 neue Zeile' : `${count} neue Zeilen`
      return gap ? `${note}, ältere Zeilen waren schon überschrieben` : note
    },
  })

  scheduler.add({
    id: 'mailcow.queue',
    title: 'Warteschlange',
    group: 'mailcow',
    every: when(() => 30_000),
    run: () => refreshQueue(ctx),
  })

  scheduler.add({
    id: 'mailcow.host',
    title: 'Container und Auslastung',
    group: 'mailcow',
    every: when(() => MINUTE),
    run: () => refreshHost(ctx),
  })

  scheduler.add({
    id: 'mailcow.directory',
    title: 'Domains und Postfächer',
    group: 'mailcow',
    every: when(() => 5 * MINUTE),
    run: () => refreshDirectory(ctx),
  })

  scheduler.add({
    id: 'mailcow.quarantine',
    title: 'Quarantäne',
    group: 'mailcow',
    every: when(() => MINUTE),
    run: () => refreshQuarantine(ctx),
  })

  scheduler.add({
    id: 'mailcow.bans',
    title: 'Gesperrte Adressen',
    group: 'mailcow',
    every: when(() => MINUTE),
    run: async () => {
      const bans = await ctx.clients().mailcow.bans()
      ctx.snapshots.put('bans', bans)
      ctx.gauges.record('bans.active', bans.active.length)
      return plural(bans.active.length, 'aktive Sperre', 'aktive Sperren')
    },
  })

  scheduler.add({
    id: 'mailcow.logs',
    title: 'Weitere Protokolle',
    group: 'mailcow',
    every: () => (configured() && ctx.settings.get('privacy').keepLogs ? MINUTE : null),
    run: async () => {
      const services: LogService[] = ['dovecot', 'netfilter', 'watchdog', 'acme', 'sogo', 'ratelimited']
      const results = await Promise.allSettled(services.map((service) => pullLog(ctx, service, (lines) => storeLog(ctx, service, lines))))
      const failed = results.find((result) => result.status === 'rejected')
      if (failed && results.every((result) => result.status === 'rejected')) throw failed.reason
      const total = results.reduce((sum, result) => sum + (result.status === 'fulfilled' ? result.value.count : 0), 0)
      return plural(total, 'neue Zeile', 'neue Zeilen')
    },
  })
}

export function ownDomains(ctx: Context): string[] {
  const fromMailcow = ctx.snapshots.data<MailDomain[]>('domains') ?? []
  const names = fromMailcow.filter((domain) => domain.active).map((domain) => domain.name)
  return [...new Set([...names, ...ctx.settings.get('checks').domains.map((domain) => domain.toLowerCase())])].sort()
}

export const routesSnapshot = (ctx: Context): MailRoute[] => ctx.snapshots.data<MailRoute[]>('routes') ?? []
export const aliasesSnapshot = (ctx: Context): MailAlias[] => ctx.snapshots.data<MailAlias[]>('aliases') ?? []

export function routesOf(ctx: Context, domain: string): MailRoute[] {
  const assigned = (ctx.snapshots.data<MailDomain[]>('domains') ?? []).find((entry) => entry.name === domain)?.route
  const boxes = (ctx.snapshots.data<Mailbox[]>('mailboxes') ?? []).filter((box) => box.domain === domain).map((box) => box.route)
  const ids = new Set([assigned, ...boxes])
  return routesSnapshot(ctx).filter((route) => ids.has(route.id))
}

export function queueSnapshot(ctx: Context): QueueItem[] {
  return ctx.snapshots.data<QueueItem[]>('queue') ?? []
}
