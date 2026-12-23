import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite'
import { MIGRATIONS } from './schema.ts'

export type Param = SQLInputValue | boolean | undefined
export type Params = Record<string, Param> | Param[]

function clean(value: Param): SQLInputValue {
  if (value === undefined) return null
  if (typeof value === 'boolean') return value ? 1n : 0n
  if (Number.isSafeInteger(value)) return BigInt(value as number)
  return value
}

export class Db {
  readonly raw: DatabaseSync
  readonly #statements = new Map<string, StatementSync>()
  #depth = 0

  constructor(path: string) {
    this.raw = new DatabaseSync(path)
    this.raw.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
      PRAGMA temp_store = MEMORY;
      PRAGMA cache_size = -65536;
      PRAGMA mmap_size = 268435456;
    `)
    this.#migrate()
  }

  #migrate() {
    const row = this.raw.prepare('PRAGMA user_version').get() as { user_version: number }
    for (let version = row.user_version; version < MIGRATIONS.length; version++) {
      this.raw.exec('BEGIN')
      try {
        this.raw.exec(MIGRATIONS[version]!)
        this.raw.exec(`PRAGMA user_version = ${version + 1}`)
        this.raw.exec('COMMIT')
      } catch (error) {
        this.raw.exec('ROLLBACK')
        throw error
      }
    }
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

  #bind(params: Params): SQLInputValue[] | [Record<string, SQLInputValue>] {
    if (Array.isArray(params)) return params.map(clean)
    return [Object.fromEntries(Object.entries(params).map(([key, value]) => [key, clean(value)]))]
  }

  all<T>(sql: string, params: Params = []): T[] {
    return this.#statement(sql).all(...(this.#bind(params) as SQLInputValue[])) as T[]
  }

  get<T>(sql: string, params: Params = []): T | undefined {
    return this.#statement(sql).get(...(this.#bind(params) as SQLInputValue[])) as T | undefined
  }

  value<T extends number | string | null>(sql: string, params: Params = []): T | undefined {
    const row = this.get<Record<string, T>>(sql, params)
    return row ? Object.values(row)[0] : undefined
  }

  run(sql: string, params: Params = []): { changes: number; id: number } {
    const result = this.#statement(sql).run(...(this.#bind(params) as SQLInputValue[]))
    return { changes: Number(result.changes), id: Number(result.lastInsertRowid) }
  }

  tx<T>(work: () => T): T {
    if (this.#depth > 0) return work()
    this.raw.exec('BEGIN IMMEDIATE')
    this.#depth++
    try {
      const result = work()
      this.raw.exec('COMMIT')
      return result
    } catch (error) {
      this.raw.exec('ROLLBACK')
      throw error
    } finally {
      this.#depth--
    }
  }

  close() {
    this.#statements.clear()
    this.raw.close()
  }
}
