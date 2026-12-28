import { randomUUID } from 'node:crypto'
import type { ImapFlow } from 'imapflow'
import { createTransport } from 'nodemailer'
import { m } from '../../shared/speech.ts'
import type { RoundtripFault, RoundtripRun } from '../../shared/types.ts'
import { describeError } from '../lib/http.ts'
import type { RoundtripConfig, RoundtripOutcome } from '../roundtrips/manager.ts'
import { openImap, parseMail } from './imap.ts'

const MARKER = 'x-relais-probe'
const WAIT = 4 * 60_000
const STEP = 3000
const SPAM_EVERY = 5
const SPAM_NAMES = /^(spam|junk|junk-?e-?mail|spamverdacht|unerwünscht)$/i

export interface Pace {
  wait: number
  step: number
}

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => (clearTimeout(timer), reject(signal.reason)), { once: true })
  })

export function readVerdict(header: string, method: 'spf' | 'dkim' | 'dmarc'): string | null {
  return new RegExp(`\\b${method}=(\\w+)`, 'i').exec(header)?.[1]?.toLowerCase() ?? null
}

async function spamFolder(client: ImapFlow): Promise<string | null> {
  const folders = await client.list().catch(() => [])
  const found = folders.find((folder) => folder.specialUse === '\\Junk') ?? folders.find((folder) => SPAM_NAMES.test(folder.name))
  return found?.path ?? null
}

async function within<T>(client: ImapFlow, folder: string, work: () => Promise<T>): Promise<T> {
  const lock = await client.getMailboxLock(folder)
  try {
    return await work()
  } finally {
    lock.release()
  }
}

const find = async (client: ImapFlow, ref: string): Promise<number | undefined> => {
  await client.noop()
  return ((await client.search({ header: { [MARKER]: ref } }, { uid: true })) || [])[0]
}

const take = (client: ImapFlow, folder: string, ref: string) =>
  within(client, folder, async () => {
    const uid = await find(client, ref)
    if (uid === undefined) return null
    const message = await client.fetchOne(String(uid), { headers: true, internalDate: true }, { uid: true })
    const mail = message && message.headers ? await parseMail(message.headers) : null
    const arrived = message && message.internalDate ? new Date(message.internalDate).getTime() : Date.now()
    await client.messageDelete([uid], { uid: true })
    const verdicts =
      mail?.headers
        .filter((header) => header.key === 'authentication-results')
        .map((header) => header.value)
        .join(' ') ?? ''
    return { arrived, verdicts }
  })

export async function runRoundtrip(
  config: RoundtripConfig,
  signal: AbortSignal,
  missing: string[] = [],
  { wait, step }: Pace = { wait: WAIT, step: STEP },
): Promise<RoundtripOutcome> {
  const ref = randomUUID()
  const run: RoundtripRun = {
    at: Date.now(),
    ok: false,
    sendMs: null,
    deliverMs: null,
    spf: null,
    dkim: null,
    dmarc: null,
    error: null,
    ref,
    fault: null,
    spam: false,
    lateMs: null,
    control: null,
  }
  const failed = (fault: RoundtripFault, error: RoundtripRun['error']) => {
    signal.throwIfAborted()
    return { ...run, fault, error }
  }
  const transport = createTransport({
    host: config.smtpHost,
    port: config.smtpPort,
    secure: config.smtpSecure,
    requireTLS: !config.smtpSecure,
    auth: config.smtpUser ? { user: config.smtpUser, pass: config.smtpPassword } : undefined,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
    tls: { rejectUnauthorized: !config.insecure },
  })
  const started = performance.now()
  try {
    await transport.sendMail({
      from: config.from,
      to: config.to,
      subject: m`Relais Testnachricht`,
      text: m`Diese Nachricht prüft, ob Versand und Empfang funktionieren. Sie wird automatisch gelöscht.`,
      headers: { 'X-Relais-Probe': ref, 'Auto-Submitted': 'auto-generated' },
    })
    run.sendMs = Math.round(performance.now() - started)
  } catch (error) {
    return { run: failed('send', m`Versand fehlgeschlagen: ${describeError(error)}`), late: {} }
  } finally {
    transport.close()
  }
  const client = openImap({
    host: config.imapHost,
    port: config.imapPort,
    secure: config.imapSecure,
    user: config.imapUser,
    password: config.imapPassword,
    insecure: config.insecure,
  })
  const late: Record<string, number> = {}
  const collect = async (folders: string[]) => {
    for (const folder of folders)
      for (const old of missing) {
        const found = old in late ? null : await take(client, folder, old).catch(() => null)
        if (found) late[old] = found.arrived
      }
  }
  try {
    await client.connect()
    const spam = await spamFolder(client)
    const folders = ['INBOX', ...(spam ? [spam] : [])]
    for (let round = 1; ; round++) {
      const last = performance.now() - started >= wait
      for (const folder of last || round % SPAM_EVERY === 0 ? folders : folders.slice(0, 1)) {
        const found = await take(client, folder, ref)
        if (!found) continue
        await collect(folders)
        return {
          run: {
            ...run,
            ok: true,
            deliverMs: Math.round(performance.now() - started),
            spf: readVerdict(found.verdicts, 'spf'),
            dkim: readVerdict(found.verdicts, 'dkim'),
            dmarc: readVerdict(found.verdicts, 'dmarc'),
            spam: folder === spam,
          },
          late,
        }
      }
      if (last) break
      await pause(step, signal)
    }
    await collect(folders)
    return { run: failed('missing', m`Nach 4 Minuten noch nicht angekommen`), late }
  } catch (error) {
    return { run: failed('receive', m`Empfang fehlgeschlagen: ${describeError(error)}`), late }
  } finally {
    await client.logout().catch(() => client.close())
  }
}
