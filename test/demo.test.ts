import assert from 'node:assert/strict'
import { before, after, test } from 'node:test'
import { RULES } from '../server/alerts/rules.ts'
import { createDemo, type Demo } from '../server/demo/index.ts'
import { clean } from '../server/housekeeping.ts'
import { RANGES } from '../server/stats.ts'
import { Browser, openRelais, type TestRelais } from './helpers.ts'

const DAY = 24 * 3_600_000
const RANGED = ['overview', 'providers', 'recipients', 'bounces/summary', 'rspamd', 'logins', 'reports', 'sending']
const PLAIN = [
  'session',
  'badges',
  'queue',
  'quarantine',
  'domains',
  'blocklists',
  'mailboxes',
  'services',
  'incidents',
  'settings',
  'routes',
  'roundtrips',
  'dns/accounts',
  'dns/zone?domain=emi.example',
  'dns/spread?type=TXT&name=emi.example',
  'logs',
  'logs?service=postfix&priority=problem&q=emi',
]
const LISTS = [
  'deliveries',
  'deliveries?direction=out&status=bounced,expired&category=mailbox_unknown&provider=google',
  'deliveries?direction=in&source=server&domain=emi.example&q=emi',
  'deliveries?open=1&sender=emi@emi.example',
  'scans',
  'scans?action=reject&q=example',
]

let demo: Demo
let relais: TestRelais
let visitor: Browser

const ask = async (path: string) => {
  const reply = await visitor.ask('GET', `/api/${path}`)
  assert.equal(reply.status, 200, `${path}: ${JSON.stringify(reply.body).slice(0, 200)}`)
  return reply.body
}

before(async () => {
  demo = createDemo(1)
  relais = await openRelais({ DEMO: 'true' }, demo.network, demo.roundtrip)
  visitor = new Browser(relais)
  await demo.begin(relais.ctx)
  for (const { id, enabled } of relais.ctx.scheduler.status()) if (enabled) await relais.ctx.scheduler.trigger(id)
})

after(async () => {
  demo.close()
  await relais.close()
})

test('in der Demo liefert jede Datenquelle', () => {
  const failing = relais.ctx.scheduler.status().filter((source) => source.enabled && source.lastError)
  assert.deepEqual(
    failing.map((source) => [source.id, source.lastError]),
    [],
  )
})

test('jede Seite antwortet in jedem Zeitraum', async () => {
  for (const path of PLAIN) await ask(path)
  for (const path of RANGED) for (const range of Object.keys(RANGES)) await ask(`${path}?range=${range}`)
  const { items } = await ask('sending?range=24h')
  assert.equal(items.length, 3)
  for (const { item } of items) for (const range of ['24h', '1y']) await ask(`sending/${item.id}?range=${range}`)
  const { summary } = await ask('reports?range=30d')
  assert.ok(summary.length > 0)
  await ask(`reports?range=30d&domain=${summary[0].domain}`)
})

test('Listen lassen sich filtern, blättern und einzeln öffnen', async () => {
  for (const path of LISTS) {
    const page = await ask(`${path}${path.includes('?') ? '&' : '?'}range=7d&limit=5`)
    if (page.next)
      assert.ok((await ask(`${path}${path.includes('?') ? '&' : '?'}range=7d&limit=5&cursor=${page.next}`)).items.length > 0, path)
  }
  const { items } = await ask('deliveries?range=7d&limit=100')
  for (const { message, rcpt } of items.slice(0, 30)) {
    assert.equal((await ask(`messages/${message}`)).id, message)
    assert.equal((await ask(`recipients/${encodeURIComponent(rcpt)}`)).address, rcpt.toLowerCase())
  }
  const scans = (await ask('scans?range=7d&limit=5')).items
  for (const { id } of scans) assert.equal((await ask(`scans/${id}`)).id, id)
  for (const file of ['deliveries.csv?range=7d', 'recipients.csv?range=7d']) assert.ok((await ask(file)).text.split('\n').length > 5, file)
})

test('jede Regel lässt sich mit ihren Vorgaben auswerten', async () => {
  const now = Date.now()
  for (const rule of RULES) {
    const findings = await rule.evaluate?.(relais.ctx, rule.defaults, now)
    for (const finding of findings ?? []) assert.ok(finding.title && finding.detail, rule.type)
  }
  await relais.alerts.evaluate(now)
  assert.ok((await ask('incidents')).open.length > 0)
})

test('nach der Aufbewahrungsfrist sind Nachrichten, Protokolle und Prüfungen gelöscht', async () => {
  const { ctx } = relais
  const amount = async (table: string) => (await ctx.db.value<number>(`SELECT count(*) FROM ${table}`)) ?? 0
  assert.ok((await amount('messages')) > 100)
  const months = Date.now() + 200 * DAY
  await clean(ctx, months)
  for (const table of ['messages', 'deliveries', 'events', 'scans', 'logs', 'auth_failures', 'symbol_stats'])
    assert.equal(await amount(table), 0, table)
  assert.ok((await amount('stats')) > 0)
  assert.ok((await amount('gauges')) > 0)
  await clean(ctx, Date.now() + 800 * DAY)
  assert.equal(await amount('stats'), 0)
})
