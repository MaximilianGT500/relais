import type { RspamdStat } from '../../shared/types.ts'
import type { Context } from '../context.ts'
import { plural } from '../lib/format.ts'

const MINUTE = 60_000

export function registerRspamd(ctx: Context) {
  const { scheduler } = ctx
  const configured = () => ctx.clients().rspamd.configured
  const direct = () => ctx.clients().rspamd.direct

  scheduler.add({
    id: 'rspamd.history',
    title: 'Prüfverlauf',
    group: 'rspamd',
    every: () => (configured() ? 15_000 : null),
    run: async () => {
      const client = ctx.clients().rspamd
      const first = ctx.db.value<number>('SELECT 1 FROM scans LIMIT 1') === undefined
      const rows = await client.history(first ? 1000 : 150)
      let added = ctx.rspamd.ingest(rows)
      if (!first && added >= 150) added += ctx.rspamd.ingest(await client.history(1000))
      return added === 1 ? '1 neue Prüfung' : `${added} neue Prüfungen`
    },
  })

  scheduler.add({
    id: 'rspamd.stat',
    title: 'Zähler und Grenzwerte',
    group: 'rspamd',
    every: () => (configured() ? MINUTE : null),
    run: async () => {
      const stat = await ctx.clients().rspamd.stat()
      ctx.snapshots.put('rspamd.stat', stat satisfies RspamdStat)
      const times = stat.scanTimes
      if (times.length > 0) ctx.gauges.record('rspamd.scan_time', times.reduce((sum, value) => sum + value, 0) / times.length)
      return `Version ${stat.version}`
    },
  })

  scheduler.add({
    id: 'rspamd.symbols',
    title: 'Regeln und Gewichte',
    group: 'rspamd',
    every: () => (direct() ? 15 * MINUTE : null),
    run: async () => {
      const symbols = await ctx.clients().rspamd.symbols()
      ctx.snapshots.put('rspamd.symbols', symbols)
      return plural(symbols.length, 'Regel', 'Regeln')
    },
  })

  scheduler.add({
    id: 'rspamd.errors',
    title: 'Fehlerspeicher',
    group: 'rspamd',
    every: () => (direct() ? 2 * MINUTE : null),
    run: async () => {
      const errors = await ctx.clients().rspamd.errors()
      ctx.snapshots.put('rspamd.errors', errors.slice(0, 300))
      return errors.length === 0 ? 'Keine Fehler' : `${errors.length} Einträge`
    },
  })
}
