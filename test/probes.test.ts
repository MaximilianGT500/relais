import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runProbes } from '../server/sources/jobs-checks.ts'
import type { ProbeOutcome, ProbeTarget } from '../server/sources/network.ts'
import type { ProbeResult } from '../shared/types.ts'
import { Browser, FakeNetwork, german, HOST, openRelais, PASSWORD } from './helpers.ts'

const MINUTE = 60_000

class Ports extends FakeNetwork {
  readonly closed: Set<number>

  constructor(closed: number[]) {
    super()
    this.closed = new Set(closed)
  }

  override async probe(target?: ProbeTarget): Promise<ProbeOutcome> {
    if (!target || !this.closed.has(target.port)) return super.probe()
    return { ok: false, reached: false, latency: null, banner: null, error: 'Verbindung abgelehnt', tls: null }
  }
}

async function start(closed: number[]) {
  const network = new Ports(closed)
  const relais = await openRelais({}, network)
  const { ctx, alerts } = relais
  await ctx.settings.update('checks', { hostname: 'mail.example.com', probes: false })
  let clock = Date.now() - 20 * MINUTE
  const down = async () => {
    for (let round = 0; round < 7; round++) {
      clock += MINUTE
      await runProbes(ctx, clock)
      await alerts.evaluate(clock)
    }
    const rows = await ctx.db.all<{ subject: string }>(
      "SELECT subject FROM incidents WHERE rule = 'service_down' AND resolved_at IS NULL ORDER BY subject",
    )
    return rows.map((row) => row.subject)
  }
  const idle = () =>
    ctx.snapshots
      .data<ProbeResult[]>('probes')!
      .filter((probe) => !probe.offered)
      .map((probe) => probe.port)
  return { network, relais, down, idle }
}

test('Dienste, die noch nie geantwortet haben, lösen keinen Alarm aus', async (t) => {
  const { network, relais, down, idle } = await start([143, 995])
  t.after(() => relais.close())
  assert.deepEqual(await down(), [])
  assert.deepEqual(idle(), [143, 995])
  assert.equal(german(await runProbes(relais.ctx)), 'Alle Dienste antworten')

  network.closed.delete(143)
  assert.deepEqual(await down(), [])
  network.closed.add(143)
  assert.deepEqual(await down(), ['imap'])
  assert.deepEqual(idle(), [995])
})

test('ein Ausfall bleibt ein Alarm, und Port 25 zählt von Anfang an', async (t) => {
  const { network, relais, down } = await start([25])
  t.after(() => relais.close())
  assert.deepEqual(await down(), ['smtp'])
  network.closed.add(993)
  assert.deepEqual(await down(), ['imaps', 'smtp'])
})

test('nach dem Update zählt, was früher schon geantwortet hat', async (t) => {
  const { relais, down } = await start([143, 993])
  t.after(() => relais.close())
  const before = Date.now() - 24 * 60 * MINUTE
  await relais.ctx.gauges.record('probe.ok', 0, 'imap', before)
  await relais.ctx.gauges.record('probe.ok', 1, 'imaps', before)
  assert.deepEqual(await down(), ['imaps'])
})

test('ein abgeschalteter Dienst lässt sich herausnehmen und meldet sich von selbst zurück', async (t) => {
  const { network, relais, down, idle } = await start([])
  t.after(() => relais.close())
  const admin = new Browser(relais)
  await admin.ask('POST', '/api/setup', { code: relais.setupCode, name: 'Emi', password: PASSWORD })
  await down()
  network.closed.add(995)
  assert.deepEqual(await down(), ['pop3s'])
  assert.equal((await admin.ask('POST', '/api/services/drop', { id: 'gibt-es-nicht' })).status, 404)
  assert.equal((await admin.ask('POST', '/api/services/drop', { id: 'pop3s' })).status, 200)
  assert.deepEqual(idle(), [995])
  assert.deepEqual(await down(), [])
  network.closed.delete(995)
  await down()
  assert.deepEqual(idle(), [])
})

test('auf einem anderen Mailserver fängt die Liste neu an', async (t) => {
  const { network, relais, down, idle } = await start([])
  t.after(() => relais.close())
  await down()
  await relais.ctx.settings.update('checks', { hostname: HOST })
  network.closed.add(143)
  assert.deepEqual(await down(), [])
  assert.deepEqual(idle(), [143])
})
