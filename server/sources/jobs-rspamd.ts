import { m } from '../../shared/speech.ts'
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
    title: m`Prüfverlauf`,
    group: 'rspamd',
    every: () => (configured() ? 15_000 : null),
    run: async () => {
      const client = ctx.clients().rspamd
      const first = (await ctx.db.value<number>('SELECT 1 FROM scans LIMIT 1')) === undefined
      const rows = await client.history(first ? 1000 : 150)
      let added = await ctx.rspamd.ingest(rows)
      if (!first && added >= 150) added += await ctx.rspamd.ingest(await client.history(1000))
      return added === 1 ? m`1 neue Prüfung` : m`${added} neue Prüfungen`
    },
  })

  scheduler.add({
    id: 'rspamd.stat',
    title: m`Zähler und Grenzwerte`,
    group: 'rspamd',
    every: () => (configured() ? MINUTE : null),
    run: async () => {
      const stat = await ctx.clients().rspamd.stat()
      await ctx.snapshots.put('rspamd.stat', stat satisfies RspamdStat)
      const times = stat.scanTimes
      if (times.length > 0) await ctx.gauges.record('rspamd.scan_time', times.reduce((sum, value) => sum + value, 0) / times.length)
      return m`Version ${stat.version}`
    },
  })

  scheduler.add({
    id: 'rspamd.symbols',
    title: m`Regeln und Gewichte`,
    group: 'rspamd',
    every: () => (direct() ? 15 * MINUTE : null),
    run: async () => {
      const symbols = await ctx.clients().rspamd.symbols()
      await ctx.snapshots.put('rspamd.symbols', symbols)
      return plural(symbols.length, m`Regel`, m`Regeln`)
    },
  })

  scheduler.add({
    id: 'rspamd.errors',
    title: m`Fehlerspeicher`,
    group: 'rspamd',
    every: () => (direct() ? 2 * MINUTE : null),
    run: async () => {
      const errors = await ctx.clients().rspamd.errors()
      await ctx.snapshots.put('rspamd.errors', errors.slice(0, 300))
      return errors.length === 0 ? m`Keine Fehler` : m`${errors.length} Einträge`
    },
  })
}
