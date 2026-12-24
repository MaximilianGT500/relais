import { randomUUID } from 'node:crypto'
import { createTransport } from 'nodemailer'
import { Problem } from '../../shared/problem.ts'
import { m } from '../../shared/speech.ts'
import type { RoundtripRun } from '../../shared/types.ts'
import type { Context } from '../context.ts'
import { duration } from '../lib/format.ts'
import { describeError } from '../lib/http.ts'
import type { Settings } from '../settings.ts'
import { openImap, parseMail } from './imap.ts'

const MARKER = 'x-relais-probe'
const WAIT = 4 * 60_000
const STEP = 3000

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => (clearTimeout(timer), reject(signal.reason)), { once: true })
  })

export function readVerdict(header: string, method: 'spf' | 'dkim' | 'dmarc'): string | null {
  return new RegExp(`\\b${method}=(\\w+)`, 'i').exec(header)?.[1]?.toLowerCase() ?? null
}

export async function runRoundtrip(settings: Settings['roundtrip'], signal: AbortSignal): Promise<RoundtripRun> {
  const at = Date.now()
  const id = randomUUID()
  const empty: RoundtripRun = { at, ok: false, sendMs: null, deliverMs: null, spf: null, dkim: null, dmarc: null, error: null }
  const transport = createTransport({
    host: settings.smtpHost,
    port: settings.smtpPort,
    secure: settings.smtpSecure,
    requireTLS: !settings.smtpSecure,
    auth: settings.smtpUser ? { user: settings.smtpUser, pass: settings.smtpPassword } : undefined,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
    tls: { rejectUnauthorized: !settings.insecure },
  })
  const started = performance.now()
  let sendMs: number
  try {
    await transport.sendMail({
      from: settings.from,
      to: settings.to,
      subject: m`Relais Testnachricht`,
      text: m`Diese Nachricht prüft, ob Versand und Empfang funktionieren. Sie wird automatisch gelöscht.`,
      headers: { 'X-Relais-Probe': id, 'Auto-Submitted': 'auto-generated' },
    })
    sendMs = Math.round(performance.now() - started)
  } catch (error) {
    return { ...empty, error: m`Versand fehlgeschlagen: ${describeError(error)}` }
  } finally {
    transport.close()
  }
  const client = openImap({
    host: settings.imapHost,
    port: settings.imapPort,
    secure: settings.imapSecure,
    user: settings.imapUser,
    password: settings.imapPassword,
    insecure: settings.insecure,
  })
  try {
    await client.connect()
    const lock = await client.getMailboxLock('INBOX')
    try {
      while (performance.now() - started < WAIT) {
        const found = (await client.search({ header: { [MARKER]: id } }, { uid: true })) || []
        const uid = found[0]
        if (uid !== undefined) {
          const deliverMs = Math.round(performance.now() - started)
          const message = await client.fetchOne(String(uid), { headers: true }, { uid: true })
          const mail = message && message.headers ? await parseMail(message.headers) : null
          const verdicts =
            mail?.headers
              .filter((header) => header.key === 'authentication-results')
              .map((header) => header.value)
              .join(' ') ?? ''
          await client.messageDelete([uid], { uid: true })
          return {
            ...empty,
            ok: true,
            sendMs,
            deliverMs,
            spf: readVerdict(verdicts, 'spf'),
            dkim: readVerdict(verdicts, 'dkim'),
            dmarc: readVerdict(verdicts, 'dmarc'),
          }
        }
        await pause(STEP, signal)
        await client.noop()
      }
    } finally {
      lock.release()
    }
    return { ...empty, sendMs, error: m`Nach 4 Minuten noch nicht angekommen` }
  } catch (error) {
    return { ...empty, sendMs, error: m`Empfang fehlgeschlagen: ${describeError(error)}` }
  } finally {
    await client.logout().catch(() => client.close())
  }
}

export function registerRoundtrip(ctx: Context) {
  ctx.scheduler.add({
    id: 'services.roundtrip',
    title: m`Testnachricht`,
    group: 'services',
    every: () => {
      const { enabled, minutes, smtpHost, imapHost, from, to } = ctx.settings.get('roundtrip')
      return enabled && smtpHost && imapHost && from && to ? minutes * 60_000 : null
    },
    timeout: 6 * 60_000,
    run: async (signal) => {
      const run = await runRoundtrip(ctx.settings.get('roundtrip'), signal)
      const history = ctx.snapshots.data<RoundtripRun[]>('roundtrip') ?? []
      await ctx.snapshots.put('roundtrip', [run, ...history].slice(0, 200))
      if (run.deliverMs !== null) await ctx.gauges.record('roundtrip.deliver', run.deliverMs / 1000)
      if (!run.ok) throw new Problem(run.error ?? m`Die Testnachricht kam nicht an`)
      return m`Angekommen nach ${duration(run.deliverMs!)}`
    },
  })
}
