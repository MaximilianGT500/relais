import { spawn } from 'node:child_process'
import { randomInt } from 'node:crypto'
import { copyFileSync, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { backup, DatabaseSync } from 'node:sqlite'
import { Problem, textOf } from '../shared/problem.ts'
import { m, type Text } from '../shared/speech.ts'
import { setupCodePath } from './config.ts'
import type { Db, OpenOptions } from './db/index.ts'
import { openDb } from './db/open.ts'
import { exportDb, importDb, readManifest, type Manifest } from './db/portable.ts'
import { SCHEMA_VERSION } from './db/schema.ts'
import { hashPassword } from './lib/crypto.ts'
import { joined } from './lib/format.ts'
import { setLevel } from './lib/log.ts'
import { tell } from './lib/speech.ts'

process.umask(0o077)
setLevel('error')

const dataDir = resolve(process.env.DATA_DIR || './data')
const databasePath = join(dataDir, 'relais.db')
const databaseUrl = process.env.DATABASE_URL?.trim() || null
const secretPath = join(dataDir, 'secret.key')
const version = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version
const LETTERS = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789'

interface UserRow {
  id: number
  name: string
  role: string
  totp: string | null
  last_login_at: number | null
}

const out = (text: Text) => process.stdout.write(`${tell(text)}\n`)
const note = (text: Text) => process.stderr.write(`${tell(text)}\n`)
const reasonOf = (error: unknown): Text => (error instanceof Error ? textOf(error) : String(error))

async function withDb<T>(work: (db: Db) => Promise<T>, options: OpenOptions = { exclusive: false }): Promise<T> {
  if (!databaseUrl && !existsSync(databasePath)) throw new Problem(m`In ${dataDir} liegt noch keine Datenbank. Starte Relais zuerst.`)
  let db: Db
  try {
    db = await openDb({ databaseUrl, databasePath }, options)
  } catch (error) {
    throw new Problem(reasonOf(error))
  }
  try {
    return await work(db)
  } finally {
    await db.close()
  }
}

function tar(args: string[], output: NodeJS.WritableStream | null = null): Promise<void> {
  return new Promise((done, failed) => {
    const child = spawn('tar', args, { stdio: ['inherit', output ? 'pipe' : 'inherit', 'inherit'] })
    const written = output && child.stdout ? pipeline(child.stdout, output) : Promise.resolve()
    child.on('error', () => failed(new Problem(m`Das Programm „tar“ fehlt auf diesem System.`)))
    child.on('close', (code) => {
      if (code === 0) written.then(done, failed)
      else failed(new Problem(m`Das Archiv ließ sich nicht lesen oder schreiben.`))
    })
  })
}

async function inWorkDir<T>(work: (dir: string) => Promise<T>): Promise<T> {
  mkdirSync(dataDir, { recursive: true })
  const dir = mkdtempSync(join(dataDir, '.sicherung-'))
  try {
    return await work(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

async function listUsers() {
  const rows = await withDb((db) => db.all<UserRow>('SELECT id, name, role, totp, last_login_at FROM users ORDER BY id'))
  if (rows.length === 0)
    return out(m`Es gibt noch keinen Zugang. Öffne Relais im Browser und gib den Einrichtungscode aus dem Protokoll ein.`)
  const width = Math.max(...rows.map((row) => row.name.length))
  for (const row of rows) {
    const cells: Text[] = [
      row.name.padEnd(width),
      row.role === 'admin' ? m`Admin` : m`Lesen`,
      row.totp ? m`mit Zwei-Faktor-Schutz` : m`ohne Zwei-Faktor-Schutz`,
      row.last_login_at ? m`zuletzt ${{ at: row.last_login_at, form: 'moment' }}` : m`noch nie angemeldet`,
    ]
    out(joined(cells, '  '))
  }
}

async function showCode() {
  const taken = (await withDb((db) => db.value<number>('SELECT count(*) FROM users'))) ?? 0
  if (taken > 0) throw new Problem(m`Relais ist schon eingerichtet. Ein vergessenes Passwort setzt du zurück mit: relais password <name>`)
  const path = setupCodePath(dataDir)
  if (!existsSync(path)) throw new Problem(m`Es gibt noch keinen Einrichtungscode. Starte Relais zuerst.`)
  process.stdout.write(readFileSync(path, 'utf8'))
}

async function resetPassword(name: string | undefined) {
  if (!name) throw new Problem(m`Nenne den Zugang, zum Beispiel: relais password emi`)
  const next = Array.from({ length: 4 }, () => Array.from({ length: 5 }, () => LETTERS[randomInt(LETTERS.length)]).join('')).join('-')
  const found = await withDb(async (db) => {
    const row = await db.get<Pick<UserRow, 'id' | 'name'>>('SELECT id, name FROM users WHERE lower(name) = lower(?)', [name])
    if (!row) throw new Problem(m`Den Zugang „${name}“ gibt es nicht. Alle Zugänge zeigt: relais users`)
    await db.run('UPDATE users SET password = ?, totp = NULL, totp_step = 0 WHERE id = ?', [await hashPassword(next), row.id])
    await db.run('DELETE FROM sessions WHERE account = ?', [row.id])
    await db.insert('audit', { at: Date.now(), actor: 'relais password', action: m`Passwort zurückgesetzt`, detail: row.name, ip: null })
    return row.name
  })
  out(m`Neues Passwort für ${found}: ${next}`)
  out(m`Alle Sitzungen dieses Zugangs sind beendet, der Zwei-Faktor-Schutz ist aus. Setz unter „Mein Konto“ gleich ein eigenes Passwort.`)
}

async function dump(dir: string) {
  if (databaseUrl) return withDb((db) => exportDb(db, dir, version))
  if (!existsSync(databasePath)) throw new Problem(m`In ${dataDir} liegt noch keine Datenbank. Starte Relais zuerst.`)
  const copy = join(dir, 'kopie.db')
  const source = new DatabaseSync(databasePath)
  source.exec('PRAGMA busy_timeout = 5000')
  await backup(source, copy)
  source.close()
  return exportCopy(copy, dir)
}

async function exportCopy(path: string, dir: string): Promise<Manifest> {
  const db = await openDb({ databaseUrl: null, databasePath: path })
  try {
    return await exportDb(db, dir, version)
  } finally {
    await db.close()
  }
}

async function pack(dir: string, target: NodeJS.WritableStream) {
  const files = ['sicherung.json', 'tabellen']
  if (existsSync(secretPath)) {
    copyFileSync(secretPath, join(dir, 'secret.key'))
    files.push('secret.key')
  }
  await tar(['-czf', '-', '-C', dir, ...files], target)
}

async function save() {
  if (process.stdout.isTTY) throw new Problem(m`Leite die Ausgabe in eine Datei um, zum Beispiel: relais backup > relais.tar.gz`)
  await inWorkDir(async (dir) => {
    await dump(dir)
    await pack(dir, process.stdout)
  })
  if (process.env.APP_SECRET)
    note(
      m`APP_SECRET steht in deiner .env und nicht in der Sicherung. Heb ihn mit auf, sonst sind die gespeicherten Zugangsdaten verloren.`,
    )
}

function inspect(path: string) {
  let found: number
  try {
    const db = new DatabaseSync(path, { readOnly: true })
    const sound = (db.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check === 'ok'
    found = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version
    db.close()
    if (!sound || found === 0) throw new Problem(m`beschädigt`)
  } catch {
    throw new Problem(m`Die Datenbank in der Sicherung ist beschädigt. Es wurde nichts verändert.`)
  }
  checkVersion(found)
}

function checkVersion(schema: number) {
  if (schema > SCHEMA_VERSION)
    throw new Problem(m`Die Sicherung stammt von einer neueren Version. Aktualisiere Relais zuerst. Es wurde nichts verändert.`)
}

async function unpack(dir: string): Promise<Manifest> {
  await tar(['-xzf', '-', '--no-same-owner', '-C', dir])
  const old = join(dir, 'relais.db')
  if (existsSync(old)) {
    inspect(old)
    return exportCopy(old, dir)
  }
  const manifest = readManifest(dir)
  if (!manifest) throw new Problem(m`In dem Archiv steckt keine Sicherung von Relais. Es wurde nichts verändert.`)
  checkVersion(manifest.schema)
  return manifest
}

async function fill(db: Db, dir: string, manifest: Manifest) {
  try {
    return await importDb(db, dir, manifest)
  } catch (error) {
    throw new Problem(m`${reasonOf(error)}. Es wurde nichts verändert.`)
  }
}

async function restoreFile(dir: string, manifest: Manifest) {
  const fresh = join(dir, 'neu.db')
  const db = await openDb({ databaseUrl: null, databasePath: fresh })
  try {
    await fill(db, dir, manifest)
  } finally {
    await db.close()
  }
  for (const suffix of ['', '-wal', '-shm']) {
    rmSync(`${databasePath}.vorher${suffix}`, { force: true })
    if (existsSync(`${databasePath}${suffix}`)) renameSync(`${databasePath}${suffix}`, `${databasePath}.vorher${suffix}`)
  }
  renameSync(fresh, databasePath)
}

async function restoreServer(dir: string, manifest: Manifest) {
  await withDb(
    async (db) => {
      if (((await db.value<number>('SELECT count(*) FROM users')) ?? 0) > 0) {
        const before = join(dir, 'vorher')
        await exportDb(db, before, version)
        await pack(before, createWriteStream(join(dataDir, 'relais.vorher.tar.gz'), { mode: 0o600 }))
      }
      await fill(db, dir, manifest)
    },
    { patience: 0 },
  )
}

async function restore(force: boolean) {
  if (process.stdin.isTTY) throw new Problem(m`Gib die Sicherung als Eingabe mit, zum Beispiel: relais restore < relais.tar.gz`)
  if (!databaseUrl && existsSync(`${databasePath}-shm`) && !force)
    throw new Problem(m`Relais läuft noch. Halte es zuerst an. Ist es abgestürzt, hilft: relais restore --force < relais.tar.gz`)
  await inWorkDir(async (dir) => {
    const manifest = await unpack(dir)
    if (databaseUrl) await restoreServer(dir, manifest)
    else await restoreFile(dir, manifest)
    const key = join(dir, 'secret.key')
    if (existsSync(key)) {
      if (existsSync(secretPath)) renameSync(secretPath, `${secretPath}.vorher`)
      renameSync(key, secretPath)
    }
  })
  const kept = databaseUrl ? 'relais.vorher.tar.gz' : 'relais.db.vorher'
  out(
    existsSync(join(dataDir, kept))
      ? m`Die Sicherung ist eingespielt. Der Stand davor bleibt als ${kept} erhalten.`
      : m`Die Sicherung ist eingespielt.`,
  )
}

function help() {
  out(m`Relais auf der Kommandozeile

  relais code                       Einrichtungscode für den ersten Zugang
  relais users                      Alle Zugänge anzeigen
  relais password <name>            Neues Passwort setzen und den Zwei-Faktor-Schutz ausschalten
  relais backup > datei.tar.gz      Datenbank und Schlüssel sichern, Relais läuft dabei weiter
  relais restore < datei.tar.gz     Sicherung einspielen, Relais muss dafür angehalten sein
  relais version                    Version anzeigen
  relais help                       Diese Hilfe`)
}

const [command = 'help', ...rest] = process.argv.slice(2)

try {
  switch (command) {
    case 'code':
      await showCode()
      break
    case 'users':
      await listUsers()
      break
    case 'password':
      await resetPassword(rest[0])
      break
    case 'backup':
      await save()
      break
    case 'restore':
      await restore(rest.includes('--force'))
      break
    case 'version':
      out(version)
      break
    case 'help':
    case '--help':
    case '-h':
      help()
      break
    default:
      throw new Problem(m`Den Befehl „${command}“ gibt es nicht. Alle Befehle zeigt: relais help`)
  }
} catch (error) {
  note(error instanceof Problem ? error.text : m`Unerwarteter Fehler: ${reasonOf(error)}`)
  process.exitCode = 1
}
