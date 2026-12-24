import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { HistoryRow } from '../server/ingest/rspamd.ts'
import { normalizeActions, normalizeStat } from '../server/sources/rspamd.ts'
import { openRelais, readFixture, readPostfixFixture } from './helpers.ts'

const history = () => (JSON.parse(readFixture('rspamd-history.json')) as { rows: HistoryRow[] }).rows

test('Prüfungen werden der Nachricht zugeordnet, egal was zuerst eintrifft', async () => {
  for (const order of ['postfix', 'rspamd'] as const) {
    const relais = await openRelais()
    const { ctx } = relais
    if (order === 'postfix') await ctx.postfix.ingest(readPostfixFixture())
    await ctx.rspamd.ingest(history())
    if (order === 'rspamd') await ctx.postfix.ingest(readPostfixFixture())
    const linked = await ctx.db.value<number>('SELECT count(*) FROM scans WHERE message IS NOT NULL')
    const named = await ctx.db.value<number>(
      'SELECT count(*) FROM messages WHERE scan IS NOT NULL AND subject IS NOT NULL AND score IS NOT NULL',
    )
    assert.ok(linked! >= 13, `${order}: nur ${linked} zugeordnet`)
    assert.equal(named, linked)
    await relais.close()
  }
})

test('derselbe Verlauf zählt nur einmal', async () => {
  const relais = await openRelais()
  const rows = history()
  assert.equal(await relais.ctx.rspamd.ingest(rows), rows.length)
  assert.equal(await relais.ctx.rspamd.ingest(rows), 0)
  assert.equal(await relais.ctx.db.value('SELECT sum(n) FROM scan_stats'), rows.length)
  await relais.close()
})

test('ohne Betreffzeilen bleibt der Betreff leer', async () => {
  const relais = await openRelais()
  await relais.ctx.settings.update('privacy', { keepSubjects: false })
  await relais.ctx.rspamd.ingest(history())
  assert.equal(await relais.ctx.db.value('SELECT count(*) FROM scans WHERE subject IS NOT NULL'), 0)
  await relais.close()
})

test('Zähler und Grenzwerte werden aus der echten Antwort gelesen', () => {
  const stat = normalizeStat(
    JSON.parse(readFixture('rspamd-stat.json')) as Record<string, unknown>,
    normalizeActions([
      { action: 'add_header', value: 8 },
      { action: 'reject', value: 15 },
      { action: 'soft reject', value: null },
    ]),
  )
  assert.equal(stat.version, '3.8.1')
  assert.equal(stat.scanned, 15)
  assert.deepEqual(stat.thresholds, [
    { action: 'add header', value: 8 },
    { action: 'reject', value: 15 },
  ])
})
