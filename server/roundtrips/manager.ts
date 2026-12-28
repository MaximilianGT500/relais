import { addressOf, isSlow, streak } from '../../shared/roundtrips.ts'
import { Problem } from '../../shared/problem.ts'
import { m } from '../../shared/speech.ts'
import type { RoundtripAccess, RoundtripFault, RoundtripItem, RoundtripRun, SourceStatus } from '../../shared/types.ts'
import type { Context } from '../context.ts'
import { duration } from '../lib/format.ts'
import { InputError, describeError } from '../lib/http.ts'
import { logger } from '../lib/log.ts'

const log = logger(m`testnachricht`)
const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const KEPT = 200
const EAGER = { minutes: 5, runs: 6 }
const LATE = { runs: 10, age: 3 * DAY }

export type RoundtripConfig = RoundtripAccess & { smtpPassword: string; imapPassword: string }

export interface RoundtripOutcome {
  run: RoundtripRun
  late: Record<string, number>
}

export type RoundtripRunner = (config: RoundtripConfig, signal: AbortSignal, missing: string[]) => Promise<RoundtripOutcome>

export interface Roundtrip {
  id: number
  name: string
  enabled: boolean
  config: RoundtripConfig
}

export interface RoundtripInput {
  name: string
  enabled: boolean
  config: Partial<RoundtripConfig>
  copy?: number | null
}

interface Row {
  id: number
  name: string
  config: string
  enabled: number
}

export const DEFAULTS: RoundtripConfig = {
  minutes: 30,
  seconds: 120,
  smtpHost: '',
  smtpPort: 587,
  smtpSecure: false,
  smtpUser: '',
  smtpPassword: '',
  from: '',
  to: '',
  imapHost: '',
  imapPort: 993,
  imapSecure: true,
  imapUser: '',
  imapPassword: '',
  insecure: false,
}

const keyOf = (id: number) => `roundtrip.${id}`
const jobOf = (id: number) => `services.roundtrip.${id}`

function faultOf(run: Partial<RoundtripRun>): RoundtripFault | null {
  if (run.ok) return null
  if (run.sendMs === null || run.sendMs === undefined) return 'send'
  return run.error === m`Nach 4 Minuten noch nicht angekommen` ? 'missing' : 'receive'
}

export class Roundtrips {
  readonly #ctx: Context
  readonly #run: RoundtripRunner
  readonly #running = new Map<number, Promise<RoundtripRun>>()
  #items: Roundtrip[] = []

  constructor(ctx: Context, run: RoundtripRunner) {
    this.#ctx = ctx
    this.#run = run
  }

  async load() {
    await this.#inherit()
    await this.#read()
    for (const item of this.#items) this.#register(item)
  }

  async #read() {
    const rows = await this.#ctx.db.all<Row & Record<string, string | number>>('SELECT * FROM roundtrips ORDER BY id')
    this.#items = rows.map((row) => ({
      id: row.id,
      name: row.name,
      enabled: row.enabled === 1,
      config: { ...DEFAULTS, ...(JSON.parse(this.#ctx.vault.open(row.config) ?? '{}') as Partial<RoundtripConfig>) },
    }))
  }

  async #inherit() {
    const { db, vault, snapshots } = this.#ctx
    const stored = await db.value<string>("SELECT value FROM settings WHERE key = 'roundtrip'")
    if (!stored) return
    const { enabled, ...old } = JSON.parse(stored) as Partial<RoundtripConfig> & { enabled?: boolean }
    if (old.to) {
      const rule = JSON.parse((await db.value<string>("SELECT params FROM rules WHERE type = 'roundtrip'")) ?? '{}') as { seconds?: number }
      const secret = (value: string | undefined) => (value ? (vault.open(value) ?? '') : '')
      const config: RoundtripConfig = {
        ...DEFAULTS,
        ...old,
        from: old.from || old.smtpUser || '',
        smtpPassword: secret(old.smtpPassword),
        imapPassword: secret(old.imapPassword),
        seconds: rule.seconds ?? DEFAULTS.seconds,
      }
      const id = await this.#insert({ name: config.to, enabled: enabled === true, config })
      const runs = snapshots.get<Partial<RoundtripRun>[]>('roundtrip')
      if (runs)
        await snapshots.put(
          keyOf(id),
          runs.data.map((run) => ({ ref: '', spam: false, lateMs: null, control: null, ...run, fault: faultOf(run) })),
          runs.at,
        )
      await db.run("UPDATE gauges SET dim = ? WHERE metric = 'roundtrip.deliver' AND dim = ''", [String(id)])
    }
    await snapshots.remove('roundtrip')
    await db.run("DELETE FROM settings WHERE key = 'roundtrip'")
  }

  #insert(item: Omit<Roundtrip, 'id'>): Promise<number> {
    return this.#ctx.db.insert('roundtrips', {
      name: item.name,
      config: this.#ctx.vault.seal(JSON.stringify(item.config)),
      enabled: item.enabled,
      created_at: Date.now(),
    })
  }

  all(): Roundtrip[] {
    return this.#items
  }

  get(id: number | null): Roundtrip | null {
    return this.#items.find((item) => item.id === id) ?? null
  }

  find(id: number): Roundtrip {
    const found = this.get(id)
    if (!found) throw new InputError(m`Diese Testnachricht gibt es nicht mehr`)
    return found
  }

  runs(id: number): RoundtripRun[] {
    return this.#ctx.snapshots.data<RoundtripRun[]>(keyOf(id)) ?? []
  }

  isRunning(id: number): boolean {
    return this.#running.has(id)
  }

  nextAt(id: number): number | null {
    return this.#ctx.scheduler.status().find((job) => job.id === jobOf(id))?.nextAt ?? null
  }

  items(): RoundtripItem[] {
    return this.#items.map(({ id, name, enabled, config: { smtpPassword, imapPassword, ...config } }) => ({
      id,
      name,
      enabled,
      config: { ...config, smtpPassword: { set: Boolean(smtpPassword) }, imapPassword: { set: Boolean(imapPassword) } },
      last: this.runs(id)[0] ?? null,
    }))
  }

  async save(id: number | null, input: RoundtripInput): Promise<number> {
    const before = id === null ? this.get(input.copy ?? null)?.config : this.find(id).config
    const config: RoundtripConfig = { ...DEFAULTS, ...before, ...input.config }
    for (const key of ['smtpPassword', 'imapPassword'] as const) config[key] = input.config[key] || before?.[key] || ''
    config.from ||= config.smtpUser
    if (!config.smtpHost) throw new InputError(m`Der SMTP-Server fehlt`)
    if (!/^[^\s@]+@[^\s@]+$/.test(addressOf(config.from))) throw new InputError(m`Der Absender ist keine gültige Adresse`)
    if (!/^[^\s@]+@[^\s@]+$/.test(addressOf(config.to))) throw new InputError(m`Die Zieladresse ist keine gültige Adresse`)
    if (!config.imapHost) throw new InputError(m`Der IMAP-Server fehlt`)
    const item = { name: input.name.trim() || addressOf(config.to), enabled: input.enabled, config }
    const saved = id ?? (await this.#insert(item))
    if (id !== null)
      await this.#ctx.db.run('UPDATE roundtrips SET name = ?, config = ?, enabled = ? WHERE id = ?', [
        item.name,
        this.#ctx.vault.seal(JSON.stringify(config)),
        item.enabled,
        id,
      ])
    await this.#read()
    this.#register(this.find(saved))
    return saved
  }

  async remove(id: number): Promise<string> {
    const { name } = this.find(id)
    await this.#ctx.db.run('DELETE FROM roundtrips WHERE id = ?', [id])
    this.#ctx.scheduler.drop(jobOf(id))
    await this.#ctx.snapshots.remove(keyOf(id))
    await this.#read()
    return name
  }

  measure(id: number, signal: AbortSignal = AbortSignal.timeout(6 * MINUTE)): Promise<RoundtripRun> {
    const running = this.#running.get(id)
    if (running) return running
    const work = this.#measure(this.find(id), signal).finally(() => this.#running.delete(id))
    this.#running.set(id, work)
    return work
  }

  async #measure({ id, config }: Roundtrip, signal: AbortSignal): Promise<RoundtripRun> {
    const waiting = this.runs(id)
      .filter((run) => run.ref && run.fault === 'missing' && run.lateMs === null && Date.now() - run.at < LATE.age)
      .slice(0, LATE.runs)
      .map((run) => run.ref)
    const { run, late } = await this.#run(config, signal, waiting)
    if (!this.get(id)) return run
    const history = this.runs(id).map((old) => (late[old.ref] ? { ...old, lateMs: Math.max(0, late[old.ref]! - old.at) } : old))
    await this.#keep(id, [run, ...history])
    if (run.deliverMs !== null) await this.#ctx.gauges.record('roundtrip.deliver', run.deliverMs / 1000, String(id))
    return run
  }

  #keep(id: number, runs: RoundtripRun[]) {
    return this.#ctx.snapshots.put(keyOf(id), runs.slice(0, KEPT))
  }

  async note(id: number, ref: string, control: boolean) {
    await this.#keep(
      id,
      this.runs(id).map((run) => (run.ref === ref ? { ...run, control } : run)),
    )
  }

  async test(id: number): Promise<SourceStatus> {
    this.find(id)
    const status = await this.#ctx.scheduler.trigger(jobOf(id))
    if (!status?.enabled) throw new InputError(m`Diese Testnachricht ist ausgeschaltet`)
    return status
  }

  #every({ id }: Roundtrip): number | null {
    const item = this.get(id)
    if (!item?.enabled) return null
    const { bad } = streak(this.runs(id), { seconds: item.config.seconds, direct: true })
    const minutes = bad > 0 && bad < EAGER.runs ? Math.min(EAGER.minutes, item.config.minutes) : item.config.minutes
    return minutes * MINUTE
  }

  #register(item: Roundtrip) {
    const { scheduler } = this.#ctx
    scheduler.drop(jobOf(item.id))
    scheduler.add({
      id: jobOf(item.id),
      title: m`Testnachricht ${item.name}`,
      group: 'services',
      every: () => this.#every(item),
      timeout: 6 * MINUTE,
      run: async (signal) => {
        const run = await this.measure(item.id, signal)
        await this.#ctx.fallbacks
          .check(item.id)
          .catch((error: unknown) => log.error(m`Ausweichweg nach der Testnachricht ${item.name}: ${describeError(error)}`))
        if (!run.ok) throw new Problem(run.error ?? m`Die Testnachricht kam nicht an`)
        const took = duration(run.deliverMs!)
        if (run.spam) return m`Im Spam-Ordner nach ${took}`
        return isSlow(run, item.config.seconds) ? m`Langsam angekommen nach ${took}` : m`Angekommen nach ${took}`
      },
    })
  }
}
