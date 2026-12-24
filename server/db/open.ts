import type { Config } from '../config.ts'
import type { Db, OpenOptions } from './index.ts'

export async function openDb(config: Pick<Config, 'databaseUrl' | 'databasePath'>, options: OpenOptions = {}): Promise<Db> {
  if (config.databaseUrl) {
    const { PostgresDb } = await import('./postgres.ts')
    return PostgresDb.open(config.databaseUrl, options)
  }
  const { SqliteDb } = await import('./sqlite.ts')
  return new SqliteDb(config.databasePath)
}
