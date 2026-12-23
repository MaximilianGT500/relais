import { spawn } from 'node:child_process'
import { randomInt } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { backup, DatabaseSync } from 'node:sqlite'
import { MIGRATIONS } from './db/schema.ts'
import { hashPassword } from './lib/crypto.ts'

process.umask(0o077)

const dataDir = resolve(process.env.DATA_DIR || './data')
const databasePath = join(dataDir, 'relais.db')
const secretPath = join(dataDir, 'secret.key')
const LETTERS = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789'

interface UserRow {
  id: number
  name: string
  role: string
  totp: string | null
  last_login_at: number | null
}

class Problem extends Error {}

const out = (text = '') => process.stdout.write(`${text}\n`)
const note = (text: string) => process.stderr.write(`${text}\n`)

function open(): DatabaseSync {
  if (!existsSync(databasePath)) throw new Problem(`In ${dataDir} liegt noch keine Datenbank. Starte Relais zuerst.`)
  const db = new DatabaseSync(databasePath)
  db.exec('PRAGMA busy_timeout = 5000')
  return db
}

function tar(args: string[]): Promise<void> {
  return new Promise((done, failed) => {
    const child = spawn('tar', args, { stdio: 'inherit' })
    child.on('error', () => failed(new Problem('Das Programm „tar“ fehlt auf diesem System.')))
    child.on('close', (code) => (code === 0 ? done() : failed(new Problem('Das Archiv ließ sich nicht lesen oder schreiben.'))))
  })
}

async function inWorkDir(work: (dir: string) => Promise<void>) {
  mkdirSync(dataDir, { recursive: true })
  const dir = mkdtempSync(join(dataDir, '.sicherung-'))
  try {
    await work(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function listUsers() {
  const db = open()
  const rows = db.prepare('SELECT id, name, role, totp, last_login_at FROM users ORDER BY id').all() as unknown as UserRow[]
  db.close()
  if (rows.length === 0)
    return out('Es gibt noch keinen Zugang. Öffne Relais im Browser und gib den Einrichtungscode aus dem Protokoll ein.')
  const width = Math.max(...rows.map((row) => row.name.length))
  for (const row of rows) {
    const seen = row.last_login_at
      ? new Date(row.last_login_at).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' })
      : 'nie'
    out([row.name.padEnd(width), row.role === 'admin' ? 'Admin' : 'Lesen', row.totp ? '2FA an ' : '2FA aus', `zuletzt ${seen}`].join('  '))
  }
}

async function resetPassword(name: string | undefined) {
  if (!name) throw new Problem('Nenne den Zugang, zum Beispiel: relais password emi')
  const db = open()
  const row = db.prepare('SELECT id, name FROM users WHERE name = ?').get(name) as unknown as Pick<UserRow, 'id' | 'name'> | undefined
  if (!row) {
    db.close()
    throw new Problem(`Den Zugang „${name}“ gibt es nicht. Alle Zugänge zeigt: relais users`)
  }
  const next = Array.from({ length: 4 }, () => Array.from({ length: 5 }, () => LETTERS[randomInt(LETTERS.length)]).join('')).join('-')
  db.prepare('UPDATE users SET password = ?, totp = NULL, totp_step = 0 WHERE id = ?').run(await hashPassword(next), row.id)
  db.prepare('DELETE FROM sessions WHERE user = ?').run(row.id)
  db.prepare('INSERT INTO audit (at, actor, action, detail, ip) VALUES (?, ?, ?, ?, NULL)').run(
    Date.now(),
    'Kommandozeile',
    'Passwort zurückgesetzt',
    row.name,
  )
  db.close()
  out(`Neues Passwort für ${row.name}: ${next}`)
  out('Alle Sitzungen dieses Zugangs sind beendet, der Zwei-Faktor-Schutz ist aus. Setz unter „Mein Konto“ gleich ein eigenes Passwort.')
}

async function save() {
  if (process.stdout.isTTY) throw new Problem('Leite die Ausgabe in eine Datei um, zum Beispiel: relais backup > relais.tar.gz')
  await inWorkDir(async (dir) => {
    const db = open()
    await backup(db, join(dir, 'relais.db'))
    db.close()
    const files = ['relais.db']
    if (existsSync(secretPath)) {
      copyFileSync(secretPath, join(dir, 'secret.key'))
      files.push('secret.key')
    }
    await tar(['-czf', '-', '-C', dir, ...files])
  })
  if (process.env.APP_SECRET)
    note('APP_SECRET steht in deiner .env und nicht in der Sicherung. Heb ihn mit auf, sonst sind die gespeicherten Zugangsdaten verloren.')
}

function inspect(path: string) {
  let version: number
  try {
    const db = new DatabaseSync(path, { readOnly: true })
    const sound = (db.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check === 'ok'
    version = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version
    db.close()
    if (!sound || version === 0) throw new Error('beschädigt')
  } catch {
    throw new Problem('Die Datenbank in der Sicherung ist beschädigt. Es wurde nichts verändert.')
  }
  if (version > MIGRATIONS.length)
    throw new Problem('Die Sicherung stammt von einer neueren Version. Aktualisiere Relais zuerst. Es wurde nichts verändert.')
}

async function restore(force: boolean) {
  if (process.stdin.isTTY) throw new Problem('Gib die Sicherung als Eingabe mit, zum Beispiel: relais restore < relais.tar.gz')
  if (existsSync(`${databasePath}-shm`) && !force)
    throw new Problem('Relais läuft noch. Halte es zuerst an. Ist es abgestürzt, hilft: relais restore --force < relais.tar.gz')
  await inWorkDir(async (dir) => {
    await tar(['-xzf', '-', '--no-same-owner', '-C', dir])
    const found = join(dir, 'relais.db')
    if (!existsSync(found)) throw new Problem('In dem Archiv steckt keine Sicherung von Relais. Es wurde nichts verändert.')
    inspect(found)
    for (const suffix of ['', '-wal', '-shm']) {
      rmSync(`${databasePath}.vorher${suffix}`, { force: true })
      if (existsSync(`${databasePath}${suffix}`)) renameSync(`${databasePath}${suffix}`, `${databasePath}.vorher${suffix}`)
    }
    if (existsSync(secretPath)) renameSync(secretPath, `${secretPath}.vorher`)
    renameSync(found, databasePath)
    const key = join(dir, 'secret.key')
    if (existsSync(key)) renameSync(key, secretPath)
    else if (existsSync(`${secretPath}.vorher`)) copyFileSync(`${secretPath}.vorher`, secretPath)
  })
  out('Die Sicherung ist eingespielt. Der Stand davor bleibt als relais.db.vorher erhalten.')
}

function help() {
  out(`Relais auf der Kommandozeile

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
    case 'users':
      listUsers()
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
      out((JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version)
      break
    case 'help':
    case '--help':
    case '-h':
      help()
      break
    default:
      throw new Problem(`Den Befehl „${command}“ gibt es nicht. Alle Befehle zeigt: relais help`)
  }
} catch (error) {
  note(error instanceof Problem ? error.message : `Unerwarteter Fehler: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
}
