import { m } from '../../shared/speech.ts'
import type { Context } from '../context.ts'
import { plural } from '../lib/format.ts'
import type { RawLog } from '../parsers/postfix.ts'
import { readFresh } from '../sources/cursor.ts'
import { MailcowClient, type LogService } from './mailcow.ts'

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
      message: `${text(row.service)}: ${text(row.lvl)} % (${text(row.hpnow)}/${text(row.hptotal)})`,
    }
  },
  ratelimited: (row) => ({
    program: 'ratelimit',
    priority: 'warn',
    message: `${text(row.rl_name)}: ${text(row.user) || text(row.from)} > ${text(row.rcpt)}`,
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

const mailcow = (ctx: Context) => {
  const { mail } = ctx.clients()
  return mail instanceof MailcowClient ? mail : null
}

async function pullLog(
  ctx: Context,
  service: LogService,
  store: (lines: RawLog[]) => Promise<void>,
): Promise<{ count: number; gap: boolean }> {
  const key = `log.${service}`
  const cursor = ctx.cursors.get<LogCursor>(key)
  const client = mailcow(ctx)!
  const fresh = await readFresh(
    (count) => client.logs(service, count),
    cursor?.anchor ?? null,
    (row) => JSON.stringify(row),
    PAGES,
  )
  const { lines, last } = stampLines(fresh.rows, service, cursor?.last ?? 0)
  await ctx.db.tx(async () => {
    await store(lines)
    await ctx.cursors.set(key, { anchor: fresh.anchor, last } satisfies LogCursor)
  })
  return { count: lines.length, gap: fresh.gap }
}

async function storeLog(ctx: Context, service: LogService, lines: RawLog[]) {
  for (const line of lines) {
    await ctx.db.run('INSERT INTO logs (at, service, program, priority, qid, message) VALUES (?, ?, ?, ?, NULL, ?)', [
      line.time,
      service,
      line.program,
      line.priority,
      line.message,
    ])
  }
}

export function registerMailcowLogs(ctx: Context) {
  const { scheduler } = ctx
  const offered = () => mailcow(ctx) !== null
  const configured = () => mailcow(ctx)?.configured ?? false

  scheduler.add({
    id: 'server.log',
    title: m`Postfix-Protokoll`,
    group: 'server',
    offered,
    every: () => (configured() ? ctx.settings.get('mailcow').logInterval * 1000 : null),
    run: async () => {
      const { count, gap } = await pullLog(ctx, 'postfix', (lines) => ctx.postfix.ingest(lines))
      const note = plural(count, m`neue Zeile`, m`neue Zeilen`)
      return gap ? m`${note}, ältere Zeilen waren schon überschrieben` : note
    },
  })

  scheduler.add({
    id: 'server.logs',
    title: m`Weitere Protokolle`,
    group: 'server',
    offered,
    every: () => (configured() && ctx.settings.get('privacy').keepLogs ? MINUTE : null),
    run: async () => {
      const services: LogService[] = ['dovecot', 'netfilter', 'watchdog', 'acme', 'sogo', 'ratelimited']
      const results = await Promise.allSettled(services.map((service) => pullLog(ctx, service, (lines) => storeLog(ctx, service, lines))))
      const failed = results.find((result) => result.status === 'rejected')
      if (failed && results.every((result) => result.status === 'rejected')) throw failed.reason
      const total = results.reduce((sum, result) => sum + (result.status === 'fulfilled' ? result.value.count : 0), 0)
      return plural(total, m`neue Zeile`, m`neue Zeilen`)
    },
  })
}
