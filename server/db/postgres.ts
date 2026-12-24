import { setTimeout as sleep } from 'node:timers/promises'
import pg from 'pg'
import { Problem, textOf } from '../../shared/problem.ts'
import { m } from '../../shared/speech.ts'
import { logger } from '../lib/log.ts'
import { Db, type OpenOptions, type Outcome, type Params, type Session } from './index.ts'
import { POSTGRES_UPGRADES, schemaFor, SCHEMA_VERSION } from './schema.ts'
import { numbered } from './sql.ts'

const log = logger(m`datenbank`)

const LOCK = 7_235_641
const PATIENCE = 60_000
const RECLAIM = 5000
const PARSERS: Record<number, (value: string) => unknown> = { 20: Number, 1700: Number }

const types = {
  getTypeParser: ((oid: number, format?: 'text') => PARSERS[oid] ?? pg.types.getTypeParser(oid, format)) as typeof pg.types.getTypeParser,
}

const REASONS: Record<string, string> = {
  '28P01': m`Benutzer oder Passwort stimmt nicht`,
  '28000': m`Der Benutzer darf sich nicht anmelden`,
  '3D000': m`Die Datenbank gibt es auf diesem Server nicht`,
  '42501': m`Dem Benutzer fehlen Rechte in dieser Datenbank`,
  ECONNREFUSED: m`Der Server nimmt keine Verbindung an`,
  ENOTFOUND: m`Der Servername lässt sich nicht auflösen`,
  EAI_AGAIN: m`Der Servername lässt sich nicht auflösen`,
  ETIMEDOUT: m`Der Server antwortet nicht`,
}

const LOST = new Set(['57P01', '57P02', 'ECONNRESET', 'EPIPE'])
const PERMANENT = new Set(['28P01', '28000', '3D000', '42501'])

const codeOf = (error: unknown) => (error as { code?: string } | null)?.code ?? ''

export class PostgresDb extends Db {
  readonly dialect = 'postgres'
  readonly #pool: pg.Pool
  #guard: pg.Client | null = null
  #closed = false

  private constructor(pool: pg.Pool) {
    super()
    this.#pool = pool
    pool.on('error', (error) => log.warn(m`Verbindung zu PostgreSQL verloren`, error))
  }

  static async open(url: string, options: OpenOptions = {}): Promise<PostgresDb> {
    const db = new PostgresDb(
      new pg.Pool({
        connectionString: url,
        max: 10,
        types,
        application_name: 'relais',
        connectionTimeoutMillis: 10_000,
      }),
    )
    try {
      await db.#reach()
      if (options.exclusive !== false) await db.#claim(url, options.patience ?? PATIENCE / 2)
      await db.#prepare()
      return db
    } catch (error) {
      await db.close()
      throw error
    }
  }

  async #reach() {
    const until = Date.now() + PATIENCE
    for (let pause = 500; ; pause = Math.min(pause * 2, 5000)) {
      try {
        await this.#pool.query('SELECT 1')
        return
      } catch (error) {
        const code = codeOf(error)
        const reason = REASONS[code] ?? (error instanceof Error ? textOf(error) : String(error))
        if (PERMANENT.has(code) || Date.now() + pause > until) throw new Problem(m`PostgreSQL: ${reason}`, { cause: error })
        log.info(m`PostgreSQL ist noch nicht bereit: ${reason}`)
        await sleep(pause)
      }
    }
  }

  async #claim(url: string, patience: number) {
    const guard = new pg.Client({ connectionString: url, types, application_name: 'relais', keepAlive: true })
    guard.on('error', (error) => log.warn(m`Verbindung zu PostgreSQL verloren`, error))
    try {
      await guard.connect()
      const until = Date.now() + patience
      for (;;) {
        const { rows } = await guard.query<{ locked: boolean }>('SELECT pg_try_advisory_lock($1) AS locked', [LOCK])
        if (rows[0]!.locked) break
        if (Date.now() >= until) throw new Problem(m`Diese Datenbank benutzt schon ein anderes Relais`)
        await sleep(1000)
      }
    } catch (error) {
      await guard.end().catch(() => undefined)
      throw error
    }
    this.#guard = guard
    guard.once('end', () => {
      if (this.#guard === guard) void this.#reclaim(url)
    })
  }

  async #reclaim(url: string) {
    this.#guard = null
    while (!this.#closed) {
      await sleep(RECLAIM, undefined, { ref: false })
      try {
        if (!this.#closed) await this.#claim(url, 0)
        return
      } catch (error) {
        log.warn(m`PostgreSQL ist noch nicht wieder für Relais reserviert`, error)
      }
    }
  }

  async #prepare() {
    const version = await this.version()
    if (version > SCHEMA_VERSION) throw new Problem(m`Die Datenbank stammt von einer neueren Version von Relais`)
    if (version === SCHEMA_VERSION) return
    await this.tx(async () => {
      if (version === 0) {
        await this.script(schemaFor('postgres'))
        await this.script('CREATE TABLE schema_version (version BIGINT NOT NULL)')
        await this.run('INSERT INTO schema_version (version) VALUES (?)', [SCHEMA_VERSION])
        return
      }
      for (let next = version + 1; next <= SCHEMA_VERSION; next++) await this.script(POSTGRES_UPGRADES[next] ?? '')
      await this.run('UPDATE schema_version SET version = ?', [SCHEMA_VERSION])
    })
  }

  async #ask(client: pg.Pool | pg.PoolClient, sql: string, params: Params): Promise<Outcome> {
    const { name, text, values } = numbered(sql, params)
    const result = await client.query({ name, text, values })
    return { rows: result.rows as Record<string, unknown>[], changes: result.rowCount ?? 0 }
  }

  protected async query(sql: string, params: Params): Promise<Outcome> {
    try {
      return await this.#ask(this.#pool, sql, params)
    } catch (error) {
      if (!LOST.has(codeOf(error)) || !/^\s*SELECT\b/i.test(sql)) throw error
      return this.#ask(this.#pool, sql, params)
    }
  }

  protected async transact<T>(work: (session: Session) => Promise<T>): Promise<T> {
    const client = await this.#pool.connect()
    let broken: Error | undefined
    try {
      await client.query('BEGIN')
      const result = await work({ query: (sql, params) => this.#ask(client, sql, params) })
      await client.query('COMMIT')
      return result
    } catch (error) {
      await client.query('ROLLBACK').catch((failed: Error) => (broken = failed))
      throw error
    } finally {
      client.release(broken)
    }
  }

  async script(sql: string) {
    if (sql.trim()) await this.run(sql)
  }

  async version(): Promise<number> {
    const exists = await this.value<string | null>("SELECT to_regclass('schema_version')::text")
    return exists ? ((await this.value<number>('SELECT version FROM schema_version')) ?? 0) : 0
  }

  async optimize() {}

  async size(): Promise<number> {
    return (await this.value<number>('SELECT pg_database_size(current_database())')) ?? 0
  }

  async close() {
    this.#closed = true
    const guard = this.#guard
    this.#guard = null
    await guard?.end().catch(() => undefined)
    await this.#pool.end()
  }
}
