import { createReadStream, createWriteStream, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { once } from 'node:events'
import { finished } from 'node:stream/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { Problem } from '../../shared/problem.ts'
import { m } from '../../shared/speech.ts'
import type { Db, Param } from './index.ts'
import { SCHEMA_VERSION, TABLES, type Table } from './schema.ts'

const PAGE = 2000
const MANIFEST = 'sicherung.json'

export interface Manifest {
  format: number
  schema: number
  version: string
  at: number
  tables: Record<string, number>
}

const fileOf = (dir: string, table: string) => join(dir, 'tabellen', `${table}.ndjson`)

async function* pages(db: Db, { name, key }: Table): AsyncGenerator<Record<string, Param>[]> {
  const order = key.join(', ')
  let last: Param[] | null = null
  for (;;) {
    const after: string = last ? ` WHERE (${order}) > (${key.map(() => '?').join(', ')})` : ''
    const rows: Record<string, Param>[] = await db.all(`SELECT * FROM ${name}${after} ORDER BY ${order} LIMIT ${PAGE}`, last ?? [])
    if (rows.length > 0) yield rows
    if (rows.length < PAGE) return
    const end = rows.at(-1)!
    last = key.map((column) => end[column])
  }
}

export async function exportDb(db: Db, dir: string, version: string): Promise<Manifest> {
  await mkdir(join(dir, 'tabellen'), { recursive: true })
  const manifest: Manifest = { format: 2, schema: SCHEMA_VERSION, version, at: Date.now(), tables: {} }
  await db.tx(async () => {
    if (db.dialect === 'postgres') await db.run('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY')
    for (const table of TABLES) {
      const file = createWriteStream(fileOf(dir, table.name))
      let count = 0
      for await (const rows of pages(db, table)) {
        count += rows.length
        if (!file.write(rows.map((row) => `${JSON.stringify(row)}\n`).join(''))) await once(file, 'drain')
      }
      file.end()
      await finished(file)
      manifest.tables[table.name] = count
    }
  })
  writeFileSync(join(dir, MANIFEST), JSON.stringify(manifest))
  return manifest
}

export function readManifest(dir: string): Manifest | null {
  const path = join(dir, MANIFEST)
  if (!existsSync(path)) return null
  const manifest = JSON.parse(readFileSync(path, 'utf8')) as Manifest
  return manifest.format === 2 && typeof manifest.schema === 'number' ? manifest : null
}

async function* batches(path: string): AsyncGenerator<Record<string, Param>[]> {
  let rows: Record<string, Param>[] = []
  for await (const line of createInterface({ input: createReadStream(path), crlfDelay: Infinity })) {
    if (!line) continue
    rows.push(JSON.parse(line) as Record<string, Param>)
    if (rows.length === PAGE) {
      yield rows
      rows = []
    }
  }
  if (rows.length > 0) yield rows
}

export async function importDb(db: Db, dir: string, manifest: Manifest): Promise<number> {
  let total = 0
  await db.tx(async () => {
    for (const { name } of TABLES.toReversed()) await db.run(`DELETE FROM ${name}`)
    for (const { name, key } of TABLES) {
      const path = fileOf(dir, name)
      if (!existsSync(path)) continue
      let count = 0
      for await (const rows of batches(path)) {
        const columns = Object.keys(rows[0]!)
        await db.insertMany(
          name,
          columns,
          rows.map((row) => columns.map((column) => row[column])),
        )
        count += rows.length
      }
      if (count !== (manifest.tables[name] ?? count)) throw new Problem(m`Die Tabelle ${name} ist unvollständig`)
      if (db.dialect === 'postgres' && key[0] === 'id' && name !== 'sessions')
        await db.run(`SELECT setval(pg_get_serial_sequence('${name}', 'id'), coalesce((SELECT max(id) FROM ${name}), 0) + 1, false)`)
      total += count
    }
  })
  return total
}
