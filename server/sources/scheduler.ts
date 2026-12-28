import { m, packText, type Text } from '../../shared/speech.ts'
import type { SourceStatus } from '../../shared/types.ts'
import type { Bus } from '../lib/bus.ts'
import { describeError } from '../lib/http.ts'
import { logger } from '../lib/log.ts'

const log = logger(m`quelle`)

export interface Job {
  id: string
  title: Text
  group: SourceStatus['group']
  offered?: () => boolean
  every: () => number | null
  run: (signal: AbortSignal) => Promise<Text | void>
  timeout?: number
}

interface State {
  job: Job
  running: Promise<void> | null
  timer: NodeJS.Timeout | null
  lastRunAt: number | null
  lastOkAt: number | null
  lastErrorAt: number | null
  lastError: Text | null
  note: Text | null
  durationMs: number | null
  nextAt: number | null
  failures: number
}

export class Scheduler {
  readonly #bus: Bus
  readonly #jobs = new Map<string, State>()
  readonly #abort = new AbortController()
  #active = false

  constructor(bus: Bus) {
    this.#bus = bus
  }

  add(job: Job) {
    this.#jobs.set(job.id, {
      job,
      running: null,
      timer: null,
      lastRunAt: null,
      lastOkAt: null,
      lastErrorAt: null,
      lastError: null,
      note: null,
      durationMs: null,
      nextAt: null,
      failures: 0,
    })
    if (this.#active) this.#schedule(this.#jobs.get(job.id)!, 100)
  }

  remove(prefix: string) {
    for (const id of [...this.#jobs.keys()]) if (id.startsWith(prefix)) this.drop(id)
  }

  drop(id: string) {
    const timer = this.#jobs.get(id)?.timer
    if (timer) clearTimeout(timer)
    this.#jobs.delete(id)
  }

  start() {
    this.#active = true
    let offset = 50
    for (const state of this.#jobs.values()) {
      this.#schedule(state, offset)
      offset += 150
    }
  }

  async stop() {
    this.#active = false
    this.#abort.abort()
    const pending: Promise<void>[] = []
    for (const state of this.#jobs.values()) {
      if (state.timer) clearTimeout(state.timer)
      if (state.running) pending.push(state.running)
    }
    await Promise.race([Promise.allSettled(pending), new Promise((resolve) => setTimeout(resolve, 5000).unref())])
  }

  async trigger(id: string): Promise<SourceStatus | null> {
    const state = this.#jobs.get(id)
    if (!state) return null
    await this.#execute(state)
    return this.#describe(state)
  }

  refresh(group: SourceStatus['group']) {
    for (const state of this.#jobs.values()) {
      if (state.job.group !== group) continue
      state.failures = 0
      state.lastError = null
      this.#schedule(state, 100)
    }
  }

  resume(group: SourceStatus['group']) {
    for (const state of this.#jobs.values()) {
      if (state.job.group === group && state.failures > 0) this.#schedule(state, 100)
    }
  }

  status(): SourceStatus[] {
    return [...this.#jobs.values()].filter(({ job }) => job.offered?.() ?? true).map((state) => this.#describe(state))
  }

  #pause(state: State): number | null {
    return (state.job.offered?.() ?? true) ? state.job.every() : null
  }

  #describe(state: State): SourceStatus {
    return {
      id: state.job.id,
      title: state.job.title,
      group: state.job.group,
      enabled: this.#pause(state) !== null,
      running: state.running !== null,
      ok: state.lastError === null,
      lastRunAt: state.lastRunAt,
      lastOkAt: state.lastOkAt,
      lastError: state.lastError,
      lastErrorAt: state.lastErrorAt,
      note: state.note,
      durationMs: state.durationMs,
      nextAt: state.nextAt,
      failures: state.failures,
    }
  }

  #schedule(state: State, delay: number) {
    if (!this.#active || this.#jobs.get(state.job.id) !== state) return
    if (state.timer) clearTimeout(state.timer)
    state.nextAt = Date.now() + delay
    state.timer = setTimeout(() => {
      state.timer = null
      void this.#execute(state)
    }, delay)
    state.timer.unref()
  }

  #execute(state: State): Promise<void> {
    if (state.running) return state.running
    if (this.#pause(state) === null) {
      state.nextAt = null
      state.lastError = null
      this.#schedule(state, 30_000)
      return Promise.resolve()
    }
    state.running = this.#attempt(state).finally(() => {
      state.running = null
      const every = this.#pause(state)
      const pause = every === null ? 30_000 : Math.min(every * 2 ** Math.min(state.failures, 6), Math.max(every, 300_000))
      this.#schedule(state, pause)
    })
    return state.running
  }

  async #attempt(state: State) {
    const started = performance.now()
    const before = packText(state.lastError)
    state.lastRunAt = Date.now()
    try {
      const signal = AbortSignal.any([this.#abort.signal, AbortSignal.timeout(state.job.timeout ?? 120_000)])
      const note = await state.job.run(signal)
      state.lastOkAt = Date.now()
      state.lastError = null
      state.failures = 0
      state.note = note ?? null
    } catch (error) {
      if (this.#abort.signal.aborted) return
      state.lastError = describeError(error)
      state.lastErrorAt = Date.now()
      state.failures++
      if (before !== packText(state.lastError)) log.warn(m`${state.job.title}: ${state.lastError}`)
    } finally {
      state.durationMs = Math.round(performance.now() - started)
      if ((before === null) !== (state.lastError === null)) this.#bus.emit('source', { id: state.job.id, ok: state.lastError === null })
    }
  }
}
