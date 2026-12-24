import { m, type Text } from '../../shared/speech.ts'
import type { Context } from '../context.ts'
import { plural } from '../lib/format.ts'
import { refreshDirectory } from './directory.ts'
import { registerMailcowLogs } from './jobs-mailcow.ts'
import { registerStalwart } from './jobs-stalwart.ts'

const MINUTE = 60_000

export async function refreshQueue(ctx: Context): Promise<Text> {
  const { mail } = ctx.clients()
  const items = await mail.queue()
  if (mail.kind === 'stalwart') await ctx.stalwart.compare(items)
  for (const item of items) {
    item.message =
      (await ctx.db.value<number>('SELECT id FROM messages WHERE qid = ? AND closed_at IS NULL ORDER BY first_at DESC LIMIT 1', [
        item.id,
      ])) ?? null
  }
  items.sort((a, b) => a.at - b.at)
  await ctx.snapshots.put('queue', items)
  const count = (name: string) => items.filter((item) => item.queue === name).length
  await ctx.gauges.record('queue.total', items.length)
  await ctx.gauges.record('queue.deferred', count('deferred'))
  await ctx.gauges.record('queue.oldest', items[0] ? Math.max(0, Date.now() - items[0].at) / 1000 : 0)
  ctx.bus.emit('queue', { total: items.length })
  return plural(items.length, m`Nachricht`, m`Nachrichten`)
}

export async function refreshQuarantine(ctx: Context): Promise<Text> {
  const { mail } = ctx.clients()
  if (!mail.quarantine) return m`Keine Quarantäne`
  const items = await mail.quarantine()
  items.sort((a, b) => b.at - a.at)
  await ctx.snapshots.put('quarantine', items)
  await ctx.gauges.record('quarantine.total', items.length)
  return plural(items.length, m`Nachricht`, m`Nachrichten`)
}

async function refreshHost(ctx: Context): Promise<Text> {
  const { mail } = ctx.clients()
  const [host, containers] = await Promise.all([mail.host!(), mail.containers!()])
  await ctx.snapshots.put('host', host)
  await ctx.snapshots.put('containers', containers)
  if (host.disk) await ctx.gauges.record('host.disk', host.disk.percent)
  if (host.cpu !== null) await ctx.gauges.record('host.cpu', host.cpu)
  if (host.memory !== null) await ctx.gauges.record('host.memory', host.memory)
  const down = containers.filter((container) => container.state !== 'running').length
  return down > 0 ? m`${down} von ${containers.length} Containern laufen nicht` : m`${containers.length} Container laufen`
}

export async function refreshBans(ctx: Context): Promise<Text> {
  const bans = await ctx.clients().mail.bans()
  await ctx.snapshots.put('bans', bans)
  await ctx.gauges.record('bans.active', bans.active.length)
  return plural(bans.active.length, m`aktive Sperre`, m`aktive Sperren`)
}

export function registerMailServer(ctx: Context) {
  const { scheduler } = ctx
  const configured = () => ctx.clients().mail.configured
  const every = (interval: number) => () => (configured() ? interval : null)
  const offers = (feature: 'host' | 'quarantine') => () => ctx.clients().mail.features.includes(feature)

  registerMailcowLogs(ctx)
  registerStalwart(ctx)

  scheduler.add({
    id: 'server.queue',
    title: m`Warteschlange`,
    group: 'server',
    every: every(30_000),
    run: () => refreshQueue(ctx),
  })

  scheduler.add({
    id: 'server.host',
    title: m`Container und Auslastung`,
    group: 'server',
    offered: offers('host'),
    every: every(MINUTE),
    run: () => refreshHost(ctx),
  })

  scheduler.add({
    id: 'server.directory',
    title: m`Domains und Postfächer`,
    group: 'server',
    every: every(5 * MINUTE),
    run: () => refreshDirectory(ctx),
  })

  scheduler.add({
    id: 'server.quarantine',
    title: m`Quarantäne`,
    group: 'server',
    offered: offers('quarantine'),
    every: every(MINUTE),
    run: () => refreshQuarantine(ctx),
  })

  scheduler.add({
    id: 'server.bans',
    title: m`Gesperrte Adressen`,
    group: 'server',
    every: every(MINUTE),
    run: () => refreshBans(ctx),
  })
}
