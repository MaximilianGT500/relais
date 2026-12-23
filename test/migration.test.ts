import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Db } from '../server/db/index.ts'
import { MIGRATIONS } from '../server/db/schema.ts'

test('eine Datenbank aus Version 1.0.0 wird übernommen, ohne Daten zu verlieren', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'relais-migration-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'relais.db')
  const old = new DatabaseSync(path)
  old.exec(MIGRATIONS[0]!)
  old.exec('PRAGMA user_version = 1')
  old.exec(`
    INSERT INTO settings (key, value, updated_at) VALUES ('checks', '{"hostname":"mail.example.com"}', 1);
    INSERT INTO domain_changes (domain, at, record, before, after) VALUES ('example.com', 1, 'SPF', 'alt', 'neu');
  `)
  const snapshot = old.prepare('INSERT INTO snapshots (key, data, at) VALUES (?, ?, 1)')
  for (const key of ['domains', 'mailboxes', 'server', 'domain.example.com', 'queue', 'ses.account']) snapshot.run(key, '[]')
  old.close()

  const db = new Db(path)
  t.after(() => db.raw.close())
  assert.equal(db.value('PRAGMA user_version'), MIGRATIONS.length)
  assert.equal(db.value('SELECT value FROM settings'), '{"hostname":"mail.example.com"}')
  assert.equal(db.value('SELECT count(*) FROM domain_changes'), 1)
  assert.deepEqual(
    db.all<{ key: string }>('SELECT key FROM snapshots ORDER BY key').map((row) => row.key),
    ['queue', 'ses.account'],
  )
  assert.equal(db.value('SELECT count(*) FROM dns_accounts'), 0)
  assert.equal(db.value('SELECT count(*) FROM dns_edits'), 0)
})
