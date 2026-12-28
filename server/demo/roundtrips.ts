import type { RoundtripRun } from '../../shared/types.ts'
import type { Context } from '../context.ts'
import { refreshDirectory, routesSnapshot } from '../mail/directory.ts'
import { DEFAULTS, type RoundtripRunner } from '../roundtrips/manager.ts'
import { Dice } from './random.ts'
import { HOSTNAME, PROBE_BOX } from './world.ts'

const MINUTE = 60_000
const TARGET = 'lea@bergpost.example'

const arrived = (dice: Dice, at: number, ref: string): RoundtripRun => {
  const sendMs = Math.round(dice.between(420, 980))
  return {
    at,
    ok: true,
    sendMs,
    deliverMs: sendMs + Math.round(dice.between(2200, 5200)),
    spf: 'pass',
    dkim: 'pass',
    dmarc: 'pass',
    error: null,
    ref,
    fault: null,
    spam: false,
    lateMs: null,
    control: null,
  }
}

export function demoRunner(seed = 5151): RoundtripRunner {
  const dice = new Dice(seed)
  return async () => ({ run: arrived(dice, Date.now(), dice.hex(16)), late: {} })
}

export async function fillRoundtrips(ctx: Context, now: number) {
  await refreshDirectory(ctx)
  const dice = new Dice(5150)
  const add = async (name: string, from: string, change: (run: RoundtripRun, index: number) => RoundtripRun) => {
    const id = await ctx.roundtrips.save(null, {
      name,
      enabled: true,
      config: {
        ...DEFAULTS,
        smtpHost: HOSTNAME,
        smtpUser: from,
        smtpPassword: 'demo',
        from,
        to: TARGET,
        imapHost: 'imap.bergpost.example',
        imapUser: TARGET,
        imapPassword: 'demo',
      },
    })
    const runs = Array.from({ length: 48 }, (_, index) =>
      change(arrived(dice, now - 4 * MINUTE - index * 30 * MINUTE, dice.hex(16)), index),
    )
    await ctx.snapshots.put(`roundtrip.${id}`, runs)
    return id
  }
  const own = await add('Eigener Server', 'emi@emi.example', (run, index) => (index === 17 ? { ...run, deliverMs: 48_200 } : run))
  const brevo = await add('Über Brevo', PROBE_BOX.address, (run, index) =>
    index === 29
      ? {
          ...run,
          ok: false,
          deliverMs: null,
          spf: null,
          dkim: null,
          dmarc: null,
          error: 'Nach 4 Minuten noch nicht angekommen',
          fault: 'missing',
          lateMs: 11 * MINUTE,
          control: true,
        }
      : index === 28
        ? { ...run, deliverMs: 71_400 }
        : run,
  )
  const route = routesSnapshot(ctx).find((entry) => entry.host.includes('brevo'))!
  const target = routesSnapshot(ctx).find((entry) => entry.host.includes('amazonaws'))!
  await ctx.fallbacks.save(route, {
    target: target.id,
    auto: true,
    roundtrip: brevo,
    control: own,
    fails: 3,
    slow: true,
    back: 'auto',
    goods: 3,
    minutes: 60,
  })
  await ctx.db.run('UPDATE fallbacks SET since = ? WHERE route = ?', [now - 30 * 24 * 60 * MINUTE, route.id])
  await ctx.fallbacks.load()
}
