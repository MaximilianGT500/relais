import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { SCHEMA_VERSION, schemaFor, SQLITE_UPGRADES } from '../server/db/schema.ts'
import { SqliteDb } from '../server/db/sqlite.ts'

const columnsOf = (db: DatabaseSync) => {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[]
  return Object.fromEntries(
    tables.map(({ name }) => [
      name,
      (db.prepare(`PRAGMA table_info(${name})`).all() as { name: string; type: string; notnull: number }[])
        .map((column) => `${column.name} ${column.type} ${column.notnull}`)
        .sort(),
    ]),
  )
}

test('eine Datenbank aus Version 1.0.0 wird übernommen, ohne Daten zu verlieren', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'relais-migration-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'relais.db')
  const old = new DatabaseSync(path)
  old.exec(SQLITE_UPGRADES[0]!)
  old.exec('PRAGMA user_version = 1')
  old.exec(`
    INSERT INTO settings (key, value, updated_at) VALUES ('checks', '{"hostname":"mail.example.com"}', 1);
    INSERT INTO domain_changes (domain, at, record, before, after) VALUES ('example.com', 1, 'SPF', 'alt', 'neu');
    INSERT INTO messages (id, source, ses_id, direction, status, user, first_at, last_at)
      VALUES (1, 'mailcow', 'abc', 'out', 'delivered', 'emi@example.com', 1, 2), (2, 'ses', 'def', 'out', 'relayed', NULL, 1, 2),
             (3, 'mailcow', NULL, 'in', 'delivered', NULL, 1, 2);
    INSERT INTO deliveries (message, source, direction, status, rcpt, provider, ses_id, first_at, last_at)
      VALUES (1, 'mailcow', 'out', 'delivered', 'lea@example.net', 'other', 'abc', 1, 2);
    INSERT INTO stats (ts, direction, source, provider, domain, status, category, n, delay_sum)
      VALUES (0, 'out', 'mailcow', 'other', 'example.com', 'delivered', '', 4, 2), (0, 'out', 'ses', 'other', 'example.com', 'delivered', '', 5, 2);
  `)
  const snapshot = old.prepare('INSERT INTO snapshots (key, data, at) VALUES (?, ?, 1)')
  for (const key of ['domains', 'mailboxes', 'server', 'domain.example.com', 'queue', 'ses.account']) snapshot.run(key, '[]')
  old.close()

  const db = new SqliteDb(path)
  t.after(() => db.close())
  assert.equal(await db.version(), SCHEMA_VERSION)
  assert.equal(await db.value('SELECT value FROM settings'), '{"hostname":"mail.example.com"}')
  assert.equal(await db.value('SELECT count(*) FROM domain_changes'), 1)
  assert.deepEqual(
    (await db.all<{ key: string }>('SELECT key FROM snapshots ORDER BY key')).map((row) => row.key),
    ['queue'],
  )
  assert.equal(await db.value('SELECT count(*) FROM dns_accounts'), 0)
  assert.equal(await db.value('SELECT count(*) FROM services'), 0)
  assert.deepEqual(
    (await db.all('SELECT id, source, via, remote_id, login FROM messages ORDER BY id')).map((row) => ({ ...(row as object) })),
    [
      { id: 1, source: 'server', via: 'ses', remote_id: 'abc', login: 'emi@example.com' },
      { id: 2, source: 'ses', via: 'ses', remote_id: 'def', login: null },
      { id: 3, source: 'server', via: null, remote_id: null, login: null },
    ],
  )
  assert.equal(await db.value("SELECT via FROM deliveries WHERE rcpt = 'lea@example.net'"), 'ses')
  assert.equal(await db.value("SELECT sum(n) FROM stats WHERE source = 'server'"), 4)
})

test('eine übernommene Datenbank hat denselben Aufbau wie eine neue', (t) => {
  const fresh = new DatabaseSync(':memory:')
  const grown = new DatabaseSync(':memory:')
  t.after(() => {
    fresh.close()
    grown.close()
  })
  fresh.exec(schemaFor('sqlite'))
  for (const step of SQLITE_UPGRADES) grown.exec(step)
  assert.deepEqual(columnsOf(grown), columnsOf(fresh))
  const indexes = (db: DatabaseSync) =>
    (
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as {
        name: string
      }[]
    ).map((row) => row.name)
  assert.deepEqual(indexes(grown), indexes(fresh))
})
