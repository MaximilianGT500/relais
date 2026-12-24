import type { Bus } from '../lib/bus.ts'
import type { Db } from './index.ts'

interface Entry {
  at: number
  data: unknown
}

export class Snapshots {
  readonly #db: Db
  readonly #bus: Bus
  readonly #entries = new Map<string, Entry>()

  constructor(db: Db, bus: Bus) {
    this.#db = db
    this.#bus = bus
  }

  async load() {
    const rows = await this.#db.all<{ key: string; at: number; data: string }>('SELECT key, at, data FROM snapshots')
    for (const row of rows) this.#entries.set(row.key, { at: row.at, data: JSON.parse(row.data) })
  }

  async put(key: string, data: unknown, at = Date.now()) {
    this.#entries.set(key, { at, data })
    await this.#db.run(
      'INSERT INTO snapshots (key, at, data) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET at = excluded.at, data = excluded.data',
      [key, at, JSON.stringify(data)],
    )
    this.#bus.emit('snapshot', { key })
  }

  get<T>(key: string): { at: number; data: T } | null {
    return (this.#entries.get(key) as { at: number; data: T } | undefined) ?? null
  }

  data<T>(key: string): T | null {
    return this.get<T>(key)?.data ?? null
  }

  keys(prefix: string): string[] {
    return [...this.#entries.keys()].filter((key) => key.startsWith(prefix))
  }

  async remove(key: string) {
    this.#entries.delete(key)
    await this.#db.run('DELETE FROM snapshots WHERE key = ?', [key])
  }
}

export class Gauges {
  readonly #db: Db

  constructor(db: Db) {
    this.#db = db
  }

  async record(metric: string, value: number, dim = '', at = Date.now(), step = 60_000) {
    if (!Number.isFinite(value)) return
    await this.#db.run(
      'INSERT INTO gauges (metric, dim, ts, value) VALUES (?, ?, ?, ?) ON CONFLICT (metric, dim, ts) DO UPDATE SET value = excluded.value',
      [metric, dim, Math.floor(at / step) * step, value],
    )
  }

  series(metric: string, dim: string, from: number, to: number, step: number): Promise<{ ts: number; value: number }[]> {
    return this.#db.all(
      'SELECT ts - ts % :step AS ts, avg(value) AS value FROM gauges WHERE metric = :metric AND dim = :dim AND ts BETWEEN :from AND :to GROUP BY 1 ORDER BY 1',
      { metric, dim, from, to, step },
    )
  }

  latest(metric: string, dim = ''): Promise<{ ts: number; value: number } | undefined> {
    return this.#db.get('SELECT ts, value FROM gauges WHERE metric = ? AND dim = ? ORDER BY ts DESC LIMIT 1', [metric, dim])
  }
}

export class Cursors {
  readonly #db: Db
  readonly #values = new Map<string, unknown>()

  constructor(db: Db) {
    this.#db = db
  }

  async load() {
    const rows = await this.#db.all<{ key: string; value: string }>('SELECT key, value FROM cursors')
    for (const row of rows) this.#values.set(row.key, JSON.parse(row.value))
  }

  get<T>(key: string): T | null {
    return (this.#values.get(key) as T | undefined) ?? null
  }

  async set(key: string, value: unknown) {
    await this.#db.run(
      'INSERT INTO cursors (key, value, at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, at = excluded.at',
      [key, JSON.stringify(value), Date.now()],
    )
    this.#values.set(key, value)
  }

  async remove(key: string) {
    this.#values.delete(key)
    await this.#db.run('DELETE FROM cursors WHERE key = ?', [key])
  }
}
