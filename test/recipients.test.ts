import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import type { ServiceSuppressed } from '../shared/types.ts'
import type { RecipientItem } from '../shared/views.ts'
import { Browser, openRelais, PASSWORD, readPostfixFixture } from './helpers.ts'

const blocked = (address: string): ServiceSuppressed => ({
  id: address,
  address,
  reason: 'bounce',
  at: 1_700_000_000_000,
  detail: null,
  scope: null,
})

async function start(t: TestContext) {
  const relais = await openRelais()
  t.after(() => relais.close())
  const admin = new Browser(relais)
  await admin.ask('POST', '/api/setup', { code: relais.setupCode, name: 'Emi', password: PASSWORD })
  const lines = readPostfixFixture()
  const shift = Date.now() - 60_000 - Math.max(...lines.map((line) => line.time))
  await relais.ctx.postfix.ingest(lines.map((line) => ({ ...line, time: line.time + shift })))
  const service = await relais.ctx.services.add({ type: 'brevo', name: 'Brevo', enabled: true, config: { apiKey: 'geheim' } })
  await relais.ctx.snapshots.put(relais.ctx.services.key(service.id, 'suppressed'), [
    blocked('Unknown1@Gmail.test'),
    blocked('mia@example.net'),
  ])
  const search = async (q = '') => (await admin.ask('GET', `/api/recipients?range=24h&q=${encodeURIComponent(q)}`)).body
  return { admin, service, search }
}

test('ohne Suche erscheinen die Adressen mit Fehlern', async (t) => {
  const { search } = await start(t)
  const { items, totals } = await search()
  const addresses = items.map((item: RecipientItem) => item.address)
  assert.ok(addresses.includes('unknown1@gmail.test'))
  assert.ok(!addresses.includes('ok1@gmail.test'))
  assert.equal(totals.failing, items.length)
  assert.equal(totals.blocked, 2)
  const found = items.find((item: RecipientItem) => item.address === 'unknown1@gmail.test') as RecipientItem
  assert.deepEqual([found.status, found.failed, found.blocks.map((block) => block.name)], ['bounced', 1, ['Brevo']])
})

test('die Suche findet auch Adressen, die nur auf einer Sperrliste stehen', async (t) => {
  const { search } = await start(t)
  const { items } = await search('MIA@example.net')
  assert.deepEqual(
    items.map((item: RecipientItem) => [item.address, item.status, item.blocks.length]),
    [['mia@example.net', null, 1]],
  )
  assert.equal((await search('ok1@')).items[0].delivered, 1)
  assert.deepEqual((await search('100%')).items, [])
})

test('zu einer Adresse gehören Zahlen, letzte E-Mails und Sperrlisten', async (t) => {
  const { admin, service } = await start(t)
  const { body } = await admin.ask('GET', '/api/recipients/Unknown1%40gmail.test')
  assert.equal(body.address, 'unknown1@gmail.test')
  assert.deepEqual(body.counts, { bounced: 1 })
  assert.equal(body.items[0].rcpt, 'unknown1@gmail.test')
  assert.equal(body.deliveredAt, null)
  assert.deepEqual([body.blocks[0].service, body.blocks[0].removable], [service.id, true])
  const unknown = await admin.ask('GET', '/api/recipients/niemand%40example.net')
  assert.deepEqual([unknown.status, unknown.body.items, unknown.body.firstAt], [200, [], null])
})
