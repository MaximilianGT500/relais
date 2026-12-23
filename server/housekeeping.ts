import type { Context } from './context.ts'
import { plural } from './lib/format.ts'
import { compact } from './stats.ts'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const CHUNK = 5000

function purge(ctx: Context, sql: string, params: (number | string)[]): number {
  let total = 0
  for (;;) {
    const { changes } = ctx.db.run(sql, [...params, CHUNK])
    total += changes
    if (changes < CHUNK) return total
  }
}

export function clean(ctx: Context, now = Date.now()): string {
  const { messageDays, rejectDays, logDays, statDays } = ctx.settings.get('privacy')
  let removed = 0
  removed += purge(ctx, 'DELETE FROM messages WHERE id IN (SELECT id FROM messages WHERE first_at < ? AND last_at < ? LIMIT ?)', [
    now - messageDays * DAY,
    now - messageDays * DAY,
  ])
  removed += purge(
    ctx,
    "DELETE FROM messages WHERE id IN (SELECT id FROM messages WHERE status IN ('rejected', 'postponed') AND first_at < ? LIMIT ?)",
    [now - rejectDays * DAY],
  )
  removed += purge(ctx, 'DELETE FROM scans WHERE id IN (SELECT id FROM scans WHERE at < ? LIMIT ?)', [now - messageDays * DAY])
  removed += purge(ctx, 'DELETE FROM logs WHERE id IN (SELECT id FROM logs WHERE at < ? LIMIT ?)', [now - logDays * DAY])
  removed += purge(ctx, 'DELETE FROM auth_failures WHERE id IN (SELECT id FROM auth_failures WHERE at < ? LIMIT ?)', [now - logDays * DAY])
  ctx.db.run('DELETE FROM stats WHERE ts < ?', [now - statDays * DAY])
  ctx.db.run('DELETE FROM scan_stats WHERE ts < ?', [now - statDays * DAY])
  ctx.db.run('DELETE FROM symbol_stats WHERE ts < ?', [now - 90 * DAY])
  ctx.db.run('DELETE FROM gauges WHERE ts < ?', [now - statDays * DAY])
  ctx.db.run(`DELETE FROM gauges WHERE ts < ? AND ts % ${HOUR} <> 0`, [now - 14 * DAY])
  ctx.db.run('DELETE FROM sessions WHERE expires_at < ?', [now])
  ctx.db.run('DELETE FROM notifications WHERE at < ?', [now - 90 * DAY])
  ctx.db.run('DELETE FROM incidents WHERE resolved_at IS NOT NULL AND resolved_at < ?', [now - 180 * DAY])
  ctx.db.run('DELETE FROM audit WHERE at < ?', [now - 365 * DAY])
  compact(ctx.db, now)
  ctx.db.raw.exec('PRAGMA optimize')
  return removed === 0 ? 'Nichts zu löschen' : `${plural(removed, 'alter Eintrag', 'alte Einträge')} gelöscht`
}

export function registerHousekeeping(ctx: Context) {
  ctx.scheduler.add({ id: 'system.clean', title: 'Aufbewahrung', group: 'system', every: () => HOUR, run: async () => clean(ctx) })
}
