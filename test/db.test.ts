import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { createRelais } from '../server/app.ts'
import { loadConfig } from '../server/config.ts'
import type { Db, Params } from '../server/db/index.ts'
import { openDb } from '../server/db/open.ts'
import { numbered } from '../server/db/sql.ts'
import { FakeNetwork, testDatabase } from './helpers.ts'

const CLI = new URL('../server/cli.ts', import.meta.url).pathname
const skip = process.env.TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL fehlt'

function folder(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'relais-db-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

async function open(t: TestContext): Promise<Db> {
  const dir = folder(t)
  const database = await testDatabase()
  const db = await openDb({ databaseUrl: database.env.DATABASE_URL ?? null, databasePath: join(dir, 'relais.db') })
  t.after(async () => {
    await db.close()
    await database.drop()
  })
  return db
}

const names = async (db: Db) => (await db.all<{ name: string }>('SELECT name FROM tokens ORDER BY id')).map((row) => row.name)
const token = (name: string) => ({ name, hash: name, hint: 'xxxx', created_at: 1 })

test('eine abgebrochene Änderung hinterlässt nichts', async (t) => {
  const db = await open(t)
  await assert.rejects(
    db.tx(async () => {
      await db.insert('tokens', token('Emi'))
      await db.tx(async () => {
        await db.insert('tokens', token('Mia'))
      })
      throw new Error('Abbruch')
    }),
    /Abbruch/,
  )
  assert.deepEqual(await names(db), [])
  await db.insert('tokens', token('Lea'))
  assert.deepEqual(await names(db), ['Lea'])
})

test('gleichzeitige Änderungen laufen nacheinander und sehen sich nicht halb fertig', async (t) => {
  const db = await open(t)
  const seen: number[] = []
  const work = (name: string) =>
    db.tx(async () => {
      await db.insert('tokens', token(`${name} 1`))
      await new Promise((resolve) => setTimeout(resolve, 20))
      await db.insert('tokens', token(`${name} 2`))
    })
  const watch = async () => {
    for (let round = 0; round < 12; round++) {
      seen.push((await db.value<number>('SELECT count(*) FROM tokens')) ?? 0)
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
  }
  await Promise.all([work('Emi'), work('Mia'), work('Lea'), watch()])
  assert.deepEqual(await names(db), ['Emi 1', 'Emi 2', 'Mia 1', 'Mia 2', 'Lea 1', 'Lea 2'])
  assert.deepEqual(
    seen.filter((count) => count % 2 !== 0),
    [],
  )
})

test('viele Zeilen gehen in einem Rutsch hinein und kommen unverändert zurück', async (t) => {
  const db = await open(t)
  const text = `Grüße: 'Emi' "Mia" \\ % _ ? :name $1 🙂`
  await db.insertMany(
    'logs',
    ['at', 'service', 'program', 'priority', 'qid', 'message'],
    Array.from({ length: 1234 }, (_, index) => [index, 'postfix', 'smtpd', 'info', null, `${text} ${index}`]),
  )
  assert.equal(await db.value('SELECT count(*) FROM logs'), 1234)
  assert.equal(await db.value('SELECT message FROM logs WHERE at = ?', [1233]), `${text} 1233`)
  assert.equal(
    await db.value(`SELECT count(*) FROM logs WHERE message ${db.like} ? ESCAPE '\\'`, ['%GRÜSSE%'.replace('GRÜSSE', 'emi')]),
    1234,
  )
})

test('Platzhalter werden für PostgreSQL nummeriert, Text bleibt unberührt', () => {
  const plain = (sql: string, params: Params) => {
    const { text, values } = numbered(sql, params)
    return { text, values }
  }
  assert.deepEqual(plain('SELECT \':a\', "?", x::text FROM t WHERE a = :a AND b = :b AND c = :a', { a: 1, b: true }), {
    text: 'SELECT \':a\', "?", x::text FROM t WHERE a = $1 AND b = $2 AND c = $1',
    values: [1, 1],
  })
  assert.deepEqual(plain("a = ? AND b = '?''?' AND c = ?", ['x\0y', undefined]), {
    text: "a = $1 AND b = '?''?' AND c = $2",
    values: ['xy', null],
  })
  assert.equal(numbered('INSERT INTO t (a) VALUES (?), (?)', [1, 2]).name, undefined)
  assert.equal(numbered('SELECT a FROM t WHERE a = ?', [1]).name, numbered('SELECT a FROM t WHERE a = ?', [2]).name)
})

function relais(dataDir: string, args: string[], env: NodeJS.ProcessEnv, input: Buffer | null = null) {
  return new Promise<{ code: number; stdout: Buffer; stderr: string }>((done) => {
    const child = spawn(process.execPath, [CLI, ...args], { env: { ...process.env, ...env, DATA_DIR: dataDir } })
    const chunks: Buffer[] = []
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk))
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()))
    child.on('close', (code) => done({ code: code ?? 1, stdout: Buffer.concat(chunks), stderr }))
    child.stdin.end(input ?? '')
  })
}

test('Relais zieht mit einer Sicherung von SQLite nach PostgreSQL und zurück', { skip }, async (t) => {
  const [from, to, back] = [folder(t), folder(t), folder(t)]
  const database = await testDatabase()
  t.after(() => database.drop())
  const start = (dir: string, env: NodeJS.ProcessEnv = {}) =>
    createRelais(loadConfig({ LOG_LEVEL: 'error', ...env, DATA_DIR: dir }), { network: new FakeNetwork() })

  const first = await start(from, { MAILCOW_URL: 'https://mail.example.com', MAILCOW_API_KEY: 'geheim-123' })
  await first.accounts.create('Emi', 'ein-langes-passwort', 'admin')
  await first.ctx.ledger.createMessage({ source: 'server', direction: 'out', status: 'queued', sender: 'emi@example.com', first_at: 1000 })
  await first.ctx.gauges.record('queue.total', 1.5)
  await first.stop()
  const saved = await relais(from, ['backup'], {})
  assert.equal(saved.code, 0, saved.stderr)

  const moved = await relais(to, ['restore'], database.env, saved.stdout)
  assert.equal(moved.code, 0, moved.stderr)
  assert.ok(!existsSync(join(to, 'relais.db')))
  const second = await start(to, database.env)
  assert.equal(second.ctx.db.dialect, 'postgres')
  assert.equal(second.ctx.settings.get('mailcow').apiKey, 'geheim-123')
  assert.ok('session' in (await second.accounts.login('emi', 'ein-langes-passwort', '', null, null)))
  assert.equal(
    await second.ctx.ledger.createMessage({
      source: 'server',
      direction: 'in',
      status: 'queued',
      sender: 'mia@example.com',
      first_at: 2000,
    }),
    2,
  )

  const busy = await relais(to, ['restore'], database.env, saved.stdout)
  assert.equal(busy.code, 1)
  assert.match(busy.stderr, /schon ein anderes Relais/)
  const users = await relais(to, ['users'], database.env)
  assert.match(users.stdout.toString(), /^Emi/)
  const running = await relais(to, ['backup'], database.env)
  assert.equal(running.code, 0, running.stderr)
  await second.stop()

  const home = await relais(back, ['restore'], {}, running.stdout)
  assert.equal(home.code, 0, home.stderr)
  const third = await start(back)
  assert.deepEqual(
    (await third.ctx.db.all<{ sender: string }>('SELECT sender FROM messages ORDER BY id')).map((row) => row.sender),
    ['emi@example.com', 'mia@example.com'],
  )
  assert.equal((await third.ctx.gauges.latest('queue.total'))?.value, 1.5)
  await third.stop()

  const again = await relais(to, ['restore'], database.env, saved.stdout)
  assert.equal(again.code, 0, again.stderr)
  assert.ok(existsSync(join(to, 'relais.vorher.tar.gz')))
})

test('ein falscher Zugang zu PostgreSQL wird verständlich gemeldet', { skip }, async () => {
  const url = new URL(process.env.TEST_DATABASE_URL!)
  url.pathname = '/gibt_es_nicht'
  await assert.rejects(openDb({ databaseUrl: url.toString(), databasePath: '' }), /Die Datenbank gibt es auf diesem Server nicht/)
})
