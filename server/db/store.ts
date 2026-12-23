import type { Bus } from '../lib/bus.ts'
import type { Db } from './index.ts'

export class Snapshots {
  readonly #db: Db
  readonly #bus: Bus
  readonly #cache = new Map<string, { at: number; data: unknown }>()

  constructor(db: Db, bus: Bus) {
    this.#db = db
    this.#bus = bus
  }

  put(key: string, data: unknown, at = Date.now()) {
    this.#cache.set(key, { at, data })
    this.#db.run(
      'INSERT INTO snapshots (key, at, data) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET at = excluded.at, data = excluded.data',
      [key, at, JSON.stringify(data)],
    )
    this.#bus.emit('snapshot', { key })
  }

  get<T>(key: string): { at: number; data: T } | null {
    const cached = this.#cache.get(key)
    if (cached) return cached as { at: number; data: T }
    const row = this.#db.get<{ at: number; data: string }>('SELECT at, data FROM snapshots WHERE key = ?', [key])
    if (!row) return null
    const value = { at: row.at, data: JSON.parse(row.data) as T }
    this.#cache.set(key, value)
    return value
  }

  data<T>(key: string): T | null {
    return this.get<T>(key)?.data ?? null
  }

  remove(key: string) {
    this.#cache.delete(key)
    this.#db.run('DELETE FROM snapshots WHERE key = ?', [key])
  }
}

export class Gauges {
  readonly #db: Db

  constructor(db: Db) {
    this.#db = db
  }

  record(metric: string, value: number, dim = '', at = Date.now(), step = 60_000) {
    if (!Number.isFinite(value)) return
    this.#db.run('INSERT INTO gauges (metric, dim, ts, value) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET value = excluded.value', [
      metric,
      dim,
      Math.floor(at / step) * step,
      value,
    ])
  }

  series(metric: string, dim: string, from: number, to: number, step: number): { ts: number; value: number }[] {
    return this.#db.all(
      'SELECT ts - ts % :step AS ts, avg(value) AS value FROM gauges WHERE metric = :metric AND dim = :dim AND ts BETWEEN :from AND :to GROUP BY 1 ORDER BY 1',
      { metric, dim, from, to, step },
    )
  }

  latest(metric: string, dim = ''): { ts: number; value: number } | undefined {
    return this.#db.get('SELECT ts, value FROM gauges WHERE metric = ? AND dim = ? ORDER BY ts DESC LIMIT 1', [metric, dim])
  }
}

export class Cursors {
  readonly #db: Db

  constructor(db: Db) {
    this.#db = db
  }

  get<T>(key: string): T | null {
    const value = this.#db.value<string>('SELECT value FROM cursors WHERE key = ?', [key])
    return value === undefined ? null : (JSON.parse(value) as T)
  }

  set(key: string, value: unknown) {
    this.#db.run(
      'INSERT INTO cursors (key, value, at) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET value = excluded.value, at = excluded.at',
      [key, JSON.stringify(value), Date.now()],
    )
  }
}
