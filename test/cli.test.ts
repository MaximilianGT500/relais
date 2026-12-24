import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { createRelais, VERSION } from '../server/app.ts'
import { loadConfig } from '../server/config.ts'
import { SQLITE_UPGRADES } from '../server/db/schema.ts'
import { FakeNetwork } from './helpers.ts'

const CLI = new URL('../server/cli.ts', import.meta.url).pathname

function folder(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'relais-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function relais(dataDir: string, args: string[], input: Buffer | null = null, env: NodeJS.ProcessEnv = {}) {
  return new Promise<{ code: number; stdout: Buffer; text: string; stderr: string }>((done) => {
    const child = spawn(process.execPath, [CLI, ...args], { env: { ...process.env, ...env, DATA_DIR: dataDir } })
    const chunks: Buffer[] = []
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk))
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()))
    child.on('close', (code) => {
      const stdout = Buffer.concat(chunks)
      done({ code: code ?? 1, stdout, text: stdout.toString(), stderr })
    })
    child.stdin.end(input ?? '')
  })
}

function start(dataDir: string, env: NodeJS.ProcessEnv = {}) {
  return createRelais(loadConfig({ LOG_LEVEL: 'error', ...env, DATA_DIR: dataDir }), { network: new FakeNetwork() })
}

test('der Einrichtungscode lässt sich abrufen, bis es einen Zugang gibt', async (t) => {
  const dir = folder(t)
  const server = await start(dir)
  const code = await relais(dir, ['code'])
  assert.equal(code.code, 0, code.stderr)
  assert.equal(code.text.trim(), server.accounts.setupCode)
  assert.ok('session' in (await server.accounts.setup(code.text, 'Emi', 'ein-langes-passwort')))
  await server.stop()

  const later = await relais(dir, ['code'], null, { RELAIS_LANGUAGE: 'en' })
  assert.equal(later.code, 1)
  assert.match(later.stderr, /already set up/)
  assert.deepEqual(
    readdirSync(dir).filter((name) => name.startsWith('setup')),
    [],
  )
})

test('ein vergessenes Passwort lässt sich zurücksetzen', async (t) => {
  const dir = folder(t)
  const server = await start(dir)
  const id = await server.accounts.create('Emi', 'altes-passwort', 'admin')
  await server.accounts.create('Mia', 'anderes-passwort', 'viewer')
  const session = await server.accounts.open(id, null, null)
  await server.ctx.db.run('UPDATE users SET totp = ? WHERE id = ?', ['v1.irgendwas', id])

  const users = await relais(dir, ['users'])
  assert.match(
    users.text,
    /^Emi {2}Admin {2}mit Zwei-Faktor-Schutz {2}noch nie angemeldet\nMia {2}Lesen {2}ohne Zwei-Faktor-Schutz {2}noch nie angemeldet\n$/,
  )

  const reset = await relais(dir, ['password', 'emi'])
  assert.equal(reset.code, 0, reset.stderr)
  const next = /^Neues Passwort für Emi: (\S+)$/m.exec(reset.text)![1]!
  assert.ok(next.length >= 20)
  assert.equal(await server.accounts.resolve(session), null)
  assert.ok('error' in (await server.accounts.login('Emi', 'altes-passwort', '', null, null)))
  assert.ok('session' in (await server.accounts.login('Emi', next, '', null, null)))
  assert.equal(await server.ctx.db.value('SELECT actor FROM audit ORDER BY id DESC LIMIT 1'), 'relais password')
  await server.stop()

  const unknown = await relais(dir, ['password', 'Lea'])
  assert.equal(unknown.code, 1)
  assert.match(unknown.stderr, /„Lea“ gibt es nicht/)
})

test('eine Sicherung bringt Daten und gespeicherte Zugangsdaten auf einen neuen Server', async (t) => {
  const [from, to] = [folder(t), folder(t)]
  const server = await start(from, { MAILCOW_URL: 'https://mail.example.com', MAILCOW_API_KEY: 'geheim-123' })
  await server.accounts.create('Emi', 'ein-langes-passwort', 'admin')
  const saved = await relais(from, ['backup'])
  assert.equal(saved.code, 0, saved.stderr)
  assert.deepEqual(
    readdirSync(from).filter((name) => name.startsWith('.sicherung')),
    [],
  )

  const busy = await relais(from, ['restore'], saved.stdout)
  assert.equal(busy.code, 1)
  assert.match(busy.stderr, /läuft noch/)
  await server.stop()

  const target = await start(to)
  await target.stop()
  const restored = await relais(to, ['restore'], saved.stdout)
  assert.equal(restored.code, 0, restored.stderr)
  assert.ok(existsSync(join(to, 'relais.db.vorher')))
  const copy = await start(to)
  assert.equal(copy.ctx.settings.get('mailcow').apiKey, 'geheim-123')
  assert.deepEqual(
    (await copy.accounts.list()).map((user) => user.name),
    ['Emi'],
  )
  await copy.stop()
})

test('eine unbrauchbare Sicherung verändert nichts', async (t) => {
  const dir = folder(t)
  await (await start(dir)).stop()
  const before = readFileSync(join(dir, 'secret.key'), 'utf8')

  const garbage = await relais(dir, ['restore'], Buffer.from('kein Archiv'))
  assert.equal(garbage.code, 1)

  const other = folder(t)
  await (await start(other)).stop()
  const saved = await relais(other, ['backup'])
  const box = folder(t)
  writeFileSync(join(box, 'alt.tar.gz'), saved.stdout)
  execFileSync('tar', ['-xzf', join(box, 'alt.tar.gz'), '-C', box])
  const manifest = JSON.parse(readFileSync(join(box, 'sicherung.json'), 'utf8')) as Record<string, unknown>
  writeFileSync(join(box, 'sicherung.json'), JSON.stringify({ ...manifest, schema: 999 }))
  const newer = await relais(dir, ['restore'], execFileSync('tar', ['-czf', '-', '-C', box, 'sicherung.json', 'tabellen']))
  assert.equal(newer.code, 1)
  assert.match(newer.stderr, /neueren Version/)

  writeFileSync(join(other, 'relais.db'), 'keine Datenbank')
  assert.equal(readFileSync(join(dir, 'secret.key'), 'utf8'), before)
  assert.deepEqual(
    readdirSync(dir).filter((name) => name.includes('vorher') || name.startsWith('.')),
    [],
  )
})

test('Sicherungen aus älteren Versionen lassen sich einspielen', async (t) => {
  const [from, to] = [folder(t), folder(t)]
  const old = new DatabaseSync(join(from, 'relais.db'))
  for (const step of SQLITE_UPGRADES.slice(0, 2)) old.exec(step)
  old.exec("PRAGMA user_version = 2; INSERT INTO users (name, role, password, created_at) VALUES ('Lea', 'admin', 'x', 1)")
  old.close()
  writeFileSync(join(from, 'secret.key'), 'alter-schluessel')
  const archive = execFileSync('tar', ['-czf', '-', '-C', from, 'relais.db', 'secret.key'])
  const restored = await relais(to, ['restore'], archive)
  assert.equal(restored.code, 0, restored.stderr)
  assert.match((await relais(to, ['users'])).text, /^Lea/)
  assert.equal(readFileSync(join(to, 'secret.key'), 'utf8'), 'alter-schluessel')
})

test('ohne Datenbank und bei Tippfehlern sagt die Kommandozeile, was zu tun ist', async (t) => {
  const dir = folder(t)
  assert.match((await relais(dir, ['users'])).stderr, /noch keine Datenbank/)
  assert.match((await relais(dir, ['pasword'])).stderr, /„pasword“ gibt es nicht/)
  assert.match((await relais(dir, ['password'])).stderr, /Nenne den Zugang/)
  assert.equal((await relais(dir, ['version'])).text.trim(), VERSION)
  assert.match((await relais(dir, [])).text, /relais backup/)
  assert.deepEqual(readdirSync(dir), [])
})

test('ein nachgereichter API-Key aus der .env kommt an, solange noch keiner gespeichert ist', async (t) => {
  const dir = folder(t)
  const url = 'https://mail.example.com'
  await (await start(dir, { MAILCOW_URL: url })).stop()
  const second = await start(dir, { MAILCOW_URL: url, MAILCOW_API_KEY: 'erster' })
  assert.equal(second.ctx.settings.get('mailcow').apiKey, 'erster')
  await second.stop()
  const third = await start(dir, { MAILCOW_URL: url, MAILCOW_API_KEY: 'zweiter' })
  assert.equal(third.ctx.settings.get('mailcow').apiKey, 'erster')
  await third.stop()
})
