import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test, type TestContext } from 'node:test'
import type { QueueItem } from '../shared/types.ts'
import { deliveriesOf, openRelais, readPostfixFixture } from './helpers.ts'

const KEY = 'AAAAAA-BBBBBB-CCCCCC-DDDDDD-EEEEEE'

async function mailcow(t: TestContext) {
  const lines = readPostfixFixture().map((line) => ({
    time: String(line.time / 1000),
    program: line.program,
    priority: line.priority,
    message: line.message,
  }))
  const state = { shown: 0, asked: [] as string[], posted: [] as unknown[], lines }
  const server = createServer((request, response) => {
    const path = request.url!.replace('/api/v1/', '')
    state.asked.push(path)
    const reply = (status: number, body: unknown) =>
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    if (request.headers['x-api-key'] !== KEY) return reply(401, { type: 'error', msg: 'authentication failed' })
    const logs = /^get\/logs\/postfix\/(\d+)$/.exec(path)
    if (logs) return reply(200, lines.slice(0, state.shown).toReversed().slice(0, Number(logs[1])))
    if (path === 'get/mailq/all') {
      return reply(200, [
        {
          queue_name: 'deferred',
          queue_id: '67244D0D2D',
          arrival_time: 1798000000,
          message_size: 517,
          sender: 'emi@example.com',
          recipients: ['voll1@gmail.test (host 127.0.0.2[127.0.0.2] said: 452 4.2.2 over quota)'],
        },
      ])
    }
    if (request.method === 'POST') {
      let raw = ''
      request.on('data', (chunk) => (raw += chunk))
      return void request.on(
        'end',
        () => (state.posted.push({ path, body: JSON.parse(raw) }), reply(200, [{ type: 'success', msg: 'queue_command_success' }])),
      )
    }
    return reply(200, {})
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => (server.closeAllConnections(), server.close()))
  return { state, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }
}

test('von der Mailcow-API bis zur fertigen Zustellung, ohne Zeilen doppelt zu lesen', async (t) => {
  const { state, url } = await mailcow(t)
  const relais = openRelais({ MAILCOW_URL: url, MAILCOW_API_KEY: KEY })
  t.after(() => relais.close())
  for (const shown of [60, 60, 61, 150, state.lines.length, state.lines.length]) {
    state.shown = shown
    const status = await relais.ctx.scheduler.trigger('mailcow.postfix')
    assert.equal(status?.lastError, null)
  }
  assert.equal(relais.ctx.db.value("SELECT count(*) FROM logs WHERE service = 'postfix'"), state.lines.length)
  const rows = deliveriesOf(relais)
  assert.equal(rows.find((row) => row.rcpt === 'voll1@gmail.test')?.status, 'expired')
  assert.equal(rows.find((row) => row.rcpt === 'grey1@outlook.test')?.attempts, 2)
})

test('die Warteschlange zeigt Anbieter und Grund, Aktionen gehen an Mailcow', async (t) => {
  const { state, url } = await mailcow(t)
  const relais = openRelais({ MAILCOW_URL: url, MAILCOW_API_KEY: KEY })
  t.after(() => relais.close())
  await relais.ctx.scheduler.trigger('mailcow.queue')
  const [item] = relais.ctx.snapshots.data<QueueItem[]>('queue')!
  assert.deepEqual(
    [item!.id, item!.recipients[0]!.category, item!.recipients[0]!.address],
    ['67244D0D2D', 'mailbox_full', 'voll1@gmail.test'],
  )
  await relais.ctx.clients().mailcow.queueAction('delete', ['67244D0D2D'])
  await relais.ctx.clients().mailcow.queueAction('flush', [])
  assert.equal(state.posted.length, 2)
})

test('mit falschem Schlüssel fragt Relais nur einmal', async (t) => {
  const { state, url } = await mailcow(t)
  const relais = openRelais({ MAILCOW_URL: url, MAILCOW_API_KEY: 'FALSCH' })
  t.after(() => relais.close())
  const jobs = [
    'mailcow.postfix',
    'mailcow.queue',
    'mailcow.host',
    'mailcow.directory',
    'mailcow.quarantine',
    'mailcow.bans',
    'mailcow.logs',
  ]
  const results = await Promise.all(jobs.map((id) => relais.ctx.scheduler.trigger(id)))
  assert.ok(
    results.every((result) => result?.lastError === 'Mailcow akzeptiert den API-Key nicht'),
    JSON.stringify(results.map((result) => result?.lastError)),
  )
  assert.equal(state.asked.length, 1)
})
