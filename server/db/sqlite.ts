import { statSync } from 'node:fs'
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite'
import { Problem } from '../../shared/problem.ts'
import { m } from '../../shared/speech.ts'
import { Db, type Outcome, type Param, type Params, type Session } from './index.ts'
import { schemaFor, SCHEMA_VERSION, SQLITE_UPGRADES } from './schema.ts'

const PRAGMAS = `
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
  PRAGMA temp_store = MEMORY;
  PRAGMA cache_size = -65536;
  PRAGMA mmap_size = 268435456;
`

function clean(value: Param): SQLInputValue {
  if (value === undefined) return null
  if (typeof value === 'boolean') return value ? 1n : 0n
  if (Number.isSafeInteger(value)) return BigInt(value as number)
  return value
}

const bind = (params: Params) =>
  (Array.isArray(params)
    ? params.map(clean)
    : [Object.fromEntries(Object.entries(params).map(([key, value]) => [key, clean(value)]))]) as SQLInputValue[]

function upgrade(raw: DatabaseSync) {
  const { user_version: version } = raw.prepare('PRAGMA user_version').get() as { user_version: number }
  if (version > SCHEMA_VERSION) throw new Problem(m`Die Datenbank stammt von einer neueren Version von Relais`)
  const steps = version === 0 ? [schemaFor('sqlite')] : SQLITE_UPGRADES.slice(version)
  if (steps.length === 0) return
  raw.exec('BEGIN')
  try {
    for (const step of steps) raw.exec(step)
    raw.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
    raw.exec('COMMIT')
  } catch (error) {
    raw.exec('ROLLBACK')
    throw error
  }
}

export class SqliteDb extends Db {
  readonly dialect = 'sqlite'
  readonly raw: DatabaseSync
  readonly #path: string
  readonly #statements = new Map<string, StatementSync>()
  #busy: Promise<unknown> | null = null

  constructor(path: string) {
    super()
    this.#path = path
    this.raw = new DatabaseSync(path)
    this.raw.exec(PRAGMAS)
    upgrade(this.raw)
  }

  #statement(sql: string): StatementSync {
    const known = this.#statements.get(sql)
    if (known) return known
    const statement = this.raw.prepare(sql)
    statement.setAllowUnknownNamedParameters(true)
    if (this.#statements.size > 600) this.#statements.clear()
    this.#statements.set(sql, statement)
    return statement
  }

  readonly #direct = (sql: string, params: Params): Outcome => {
    const statement = this.#statement(sql)
    if (statement.columns().length > 0) {
      const rows = statement.all(...bind(params)) as Record<string, unknown>[]
      return { rows, changes: rows.length }
    }
    return { rows: [], changes: Number(statement.run(...bind(params)).changes) }
  }

  protected async query(sql: string, params: Params): Promise<Outcome> {
    while (this.#busy) await this.#busy
    return this.#direct(sql, params)
  }

  protected async transact<T>(work: (session: Session) => Promise<T>): Promise<T> {
    while (this.#busy) await this.#busy
    const { promise, resolve } = Promise.withResolvers<void>()
    this.#busy = promise
    try {
      this.raw.exec('BEGIN IMMEDIATE')
      try {
        const result = await work({ query: this.#direct })
        this.raw.exec('COMMIT')
        return result
      } catch (error) {
        this.raw.exec('ROLLBACK')
        throw error
      }
    } finally {
      this.#busy = null
      resolve()
    }
  }

  async script(sql: string) {
    this.raw.exec(sql)
  }

  async version() {
    return (this.raw.prepare('PRAGMA user_version').get() as { user_version: number }).user_version
  }

  async optimize() {
    while (this.#busy) await this.#busy
    this.raw.exec('PRAGMA optimize')
  }

  async size() {
    return ['', '-wal'].reduce((sum, suffix) => sum + (statSync(`${this.#path}${suffix}`, { throwIfNoEntry: false })?.size ?? 0), 0)
  }

  async close() {
    while (this.#busy) await this.#busy
    this.#statements.clear()
    this.raw.close()
  }
}
