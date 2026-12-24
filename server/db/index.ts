import { AsyncLocalStorage } from 'node:async_hooks'
import type { Dialect } from './schema.ts'

export type Param = string | number | bigint | boolean | null | undefined
export type Params = Record<string, Param> | Param[]

export interface Outcome {
  rows: Record<string, unknown>[]
  changes: number
}

export interface Session {
  query: (sql: string, params: Params) => Outcome | Promise<Outcome>
}

export interface OpenOptions {
  exclusive?: boolean
  patience?: number
}

interface Scope {
  open: boolean
  session: Session
}

const MAX_VALUES = 900

export abstract class Db {
  abstract readonly dialect: Dialect
  readonly #scope = new AsyncLocalStorage<Scope>()
  #last: Promise<unknown> = Promise.resolve()

  protected abstract query(sql: string, params: Params): Promise<Outcome>
  protected abstract transact<T>(work: (session: Session) => Promise<T>): Promise<T>
  abstract script(sql: string): Promise<void>
  abstract version(): Promise<number>
  abstract optimize(): Promise<void>
  abstract size(): Promise<number>
  abstract close(): Promise<void>

  get like() {
    return this.dialect === 'sqlite' ? 'LIKE' : 'ILIKE'
  }

  async #send(sql: string, params: Params): Promise<Outcome> {
    const scope = this.#scope.getStore()
    return scope?.open ? scope.session.query(sql, params) : this.query(sql, params)
  }

  async all<T>(sql: string, params: Params = []): Promise<T[]> {
    return (await this.#send(sql, params)).rows as T[]
  }

  async get<T>(sql: string, params: Params = []): Promise<T | undefined> {
    return (await this.#send(sql, params)).rows[0] as T | undefined
  }

  async value<T extends number | string | null>(sql: string, params: Params = []): Promise<T | undefined> {
    const row = (await this.#send(sql, params)).rows[0]
    return row ? (Object.values(row)[0] as T) : undefined
  }

  async run(sql: string, params: Params = []): Promise<number> {
    return (await this.#send(sql, params)).changes
  }

  async insert(table: string, row: Record<string, Param>): Promise<number> {
    const names = Object.keys(row).filter((name) => row[name] !== undefined)
    const result = await this.#send(
      `INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map((name) => `:${name}`).join(', ')}) RETURNING id`,
      row,
    )
    return result.rows[0]!.id as number
  }

  async insertMany(table: string, names: string[], rows: Param[][]): Promise<void> {
    const size = Math.max(1, Math.floor(MAX_VALUES / names.length))
    for (let start = 0; start < rows.length; start += size) {
      const part = rows.slice(start, start + size)
      const slots = `(${names.map(() => '?').join(', ')})`
      await this.#send(`INSERT INTO ${table} (${names.join(', ')}) VALUES ${part.map(() => slots).join(', ')}`, part.flat())
    }
  }

  tx<T>(work: () => Promise<T>): Promise<T> {
    if (this.#scope.getStore()?.open) return work()
    const turn = this.#last.then(() =>
      this.transact(async (session) => {
        const scope: Scope = { open: true, session }
        try {
          return await this.#scope.run(scope, work)
        } finally {
          scope.open = false
        }
      }),
    )
    this.#last = turn.catch(() => undefined)
    return turn
  }
}
