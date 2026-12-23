import type { Context } from '../context.ts'
import type { SesEvent } from '../ingest/ses.ts'
import { count, plural } from '../lib/format.ts'
import { eventFromQueue } from './sns.ts'

const MINUTE = 60_000

export function expectsSesEvents(ctx: Pick<Context, 'settings'>): boolean {
  const { enabled, events, topics, queueUrl } = ctx.settings.get('ses')
  return enabled && ((events === 'webhook' && topics.length > 0) || (events === 'queue' && queueUrl !== ''))
}

export async function refreshSuppression(ctx: Context): Promise<string> {
  const entries = await ctx.clients().ses.suppressed()
  ctx.snapshots.put('ses.suppressed', entries)
  return entries.length === 1 ? '1 gesperrte Adresse' : `${entries.length} gesperrte Adressen`
}

export async function refreshIdentities(ctx: Context): Promise<string> {
  const client = ctx.clients().ses
  const identities = await client.identities()
  ctx.snapshots.put('ses.identities', identities)
  ctx.snapshots.put('ses.sets', await client.configurationSets())
  return plural(identities.length, 'Identität', 'Identitäten')
}

export function registerSes(ctx: Context) {
  const { scheduler } = ctx
  const configured = () => ctx.clients().ses.configured
  const when = (interval: number) => () => (configured() ? interval : null)

  scheduler.add({
    id: 'ses.account',
    title: 'Konto und Kontingent',
    group: 'ses',
    every: when(5 * MINUTE),
    run: async () => {
      const account = await ctx.clients().ses.account()
      ctx.snapshots.put('ses.account', account)
      ctx.gauges.record('ses.sent24h', account.sent24h, '', Date.now(), 5 * MINUTE)
      if (account.bounceRate !== null) ctx.gauges.record('ses.bounce_rate', account.bounceRate, '', Date.now(), 5 * MINUTE)
      if (account.complaintRate !== null) ctx.gauges.record('ses.complaint_rate', account.complaintRate, '', Date.now(), 5 * MINUTE)
      return `${count(account.sent24h)} von ${account.max24h > 0 ? count(account.max24h) : 'unbegrenzt'} in 24 Stunden`
    },
  })

  scheduler.add({
    id: 'ses.statistics',
    title: 'Versandstatistik',
    group: 'ses',
    every: when(10 * MINUTE),
    run: async () => {
      const points = await ctx.clients().ses.statistics()
      ctx.snapshots.put('ses.statistics', points)
      return plural(points.length, 'Messpunkt', 'Messpunkte')
    },
  })

  scheduler.add({
    id: 'ses.identities',
    title: 'Identitäten und Konfigurationssätze',
    group: 'ses',
    every: when(30 * MINUTE),
    timeout: 5 * MINUTE,
    run: () => refreshIdentities(ctx),
  })

  scheduler.add({
    id: 'ses.suppressed',
    title: 'Sperrliste',
    group: 'ses',
    every: when(15 * MINUTE),
    timeout: 5 * MINUTE,
    run: () => refreshSuppression(ctx),
  })

  scheduler.add({
    id: 'ses.queue',
    title: 'Ereignisse aus SQS',
    group: 'ses',
    every: () => (configured() && ctx.settings.get('ses').events === 'queue' && ctx.settings.get('ses').queueUrl ? 1000 : null),
    run: async (signal) => {
      const client = ctx.clients().ses
      let total = 0
      for (let round = 0; round < 20; round++) {
        const messages = await client.receive(signal, round === 0 ? 20 : 0)
        if (messages.length === 0) break
        const events = messages.map((message) => eventFromQueue(message.body)).filter((event): event is SesEvent => event !== null)
        ctx.ses.ingest(events)
        ctx.cursors.set('ses.last_event', Date.now())
        await client.acknowledge(messages.map((message) => message.done))
        total += events.length
      }
      return plural(total, 'Ereignis', 'Ereignisse')
    },
  })
}
