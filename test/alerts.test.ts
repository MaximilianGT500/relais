import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test, type TestContext } from 'node:test'
import type { QueueItem } from '../shared/types.ts'
import { openRelais } from './helpers.ts'

const MINUTE = 60_000

interface Received {
  path: string
  body: Record<string, any>
  raw: string
  signature: string | undefined
}

async function receiver(t: TestContext) {
  const received: Received[] = []
  const server = createServer((request, response) => {
    let raw = ''
    request.on('data', (chunk) => (raw += chunk))
    request.on('end', () => {
      received.push({
        path: request.url!,
        raw,
        body: JSON.parse(raw),
        signature: request.headers['x-relais-signature'] as string | undefined,
      })
      response.end('ok')
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => (server.closeAllConnections(), server.close()))
  return { received, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }
}

const until = async (done: () => boolean) => {
  for (let round = 0; round < 200 && !done(); round++) await new Promise((resolve) => setTimeout(resolve, 10))
}

const queueOf = (length: number, now: number): QueueItem[] =>
  Array.from({ length }, (_, index) => ({
    id: `4XyZ${index}`,
    queue: 'deferred',
    at: now - MINUTE,
    size: 900,
    sender: 'emi@example.com',
    recipients: [{ address: 'mia@gmail.com', reason: 'timeout', category: 'connection', provider: 'google' }],
    message: null,
  }))

test('ein Alarm öffnet einmal, bleibt stehen und meldet sich nach fünf ruhigen Minuten ab', async (t) => {
  const relais = openRelais()
  t.after(() => relais.close())
  const { received, url } = await receiver(t)
  const { ctx, alerts } = relais
  alerts.saveChannel(null, {
    type: 'webhook',
    name: 'Test',
    enabled: true,
    digest: false,
    config: { url: `${url}/hook`, secret: 'geheim' },
  })
  ctx.settings.update('general', { publicUrl: 'https://relais.example.com' })
  const now = Date.now()
  const open = () => ctx.db.value<number>("SELECT count(*) FROM incidents WHERE rule = 'queue_size' AND resolved_at IS NULL")

  ctx.snapshots.put('queue', queueOf(80, now))
  alerts.evaluate(now)
  alerts.evaluate(now + MINUTE)
  await until(() => received.length > 0)
  assert.equal(open(), 1)
  assert.equal(received.length, 1)
  assert.equal(received[0]!.body.title, '80 Nachrichten warten')
  assert.equal(received[0]!.body.link, 'https://relais.example.com/warteschlange')
  assert.equal(received[0]!.signature, `sha256=${createHmac('sha256', 'geheim').update(received[0]!.raw).digest('hex')}`)

  ctx.snapshots.put('queue', [])
  alerts.evaluate(now + 2 * MINUTE)
  assert.equal(open(), 1)
  alerts.evaluate(now + 8 * MINUTE)
  await until(() => received.length > 1)
  assert.equal(open(), 0)
  assert.equal(received[1]!.body.event, 'resolved')
})

test('kurze Aussetzer lösen einen Alarm nicht auf', async (t) => {
  const relais = openRelais()
  t.after(() => relais.close())
  const { ctx, alerts } = relais
  const now = Date.now()
  const open = () => ctx.db.value<number>("SELECT count(*) FROM incidents WHERE rule = 'queue_size' AND resolved_at IS NULL")
  for (const [minute, length] of [
    [0, 80],
    [1, 0],
    [4, 80],
    [5, 0],
    [9, 0],
  ] as const) {
    ctx.snapshots.put('queue', queueOf(length, now))
    alerts.evaluate(now + minute * MINUTE)
  }
  assert.equal(open(), 1)
  assert.equal(ctx.db.value('SELECT count(*) FROM incidents'), 1)
})

test('stumme Regeln melden nichts, zeigen den Alarm aber an', async (t) => {
  const relais = openRelais()
  t.after(() => relais.close())
  const { received, url } = await receiver(t)
  const { ctx, alerts } = relais
  alerts.saveChannel(null, { type: 'discord', name: 'Test', enabled: true, digest: false, config: { url } })
  alerts.updateRule('queue_size', { mutedUntil: Date.now() + 60 * MINUTE, params: { count: 10 } })
  ctx.snapshots.put('queue', queueOf(12, Date.now()))
  alerts.evaluate()
  await new Promise((resolve) => setTimeout(resolve, 80))
  assert.equal(ctx.db.value("SELECT count(*) FROM incidents WHERE rule = 'queue_size'"), 1)
  assert.equal(received.length, 0)
  alerts.updateRule('queue_size', { enabled: false })
  assert.equal(ctx.db.value("SELECT count(*) FROM incidents WHERE rule = 'queue_size' AND resolved_at IS NULL"), 0)
})

test('neue Bounces kommen gebündelt und ohne Erwähnungen in Discord an', async (t) => {
  const relais = openRelais()
  t.after(() => relais.close())
  const { received, url } = await receiver(t)
  const { ctx, alerts } = relais
  alerts.saveChannel(null, { type: 'discord', name: 'Test', enabled: true, digest: false, config: { url } })
  ctx.ledger.batch(() => {
    for (const name of ['mia', 'lea', '@everyone']) {
      const message = ctx.ledger.createMessage({ source: 'mailcow', direction: 'out', status: 'bounced', first_at: Date.now() })
      ctx.ledger.createDelivery({
        message,
        rcpt: `${name}@gmail.com`,
        source: 'mailcow',
        direction: 'out',
        status: 'bounced',
        provider: 'google',
        category: 'mailbox_unknown',
        first_at: Date.now(),
      })
    }
  })
  alerts.flushBounces()
  await until(() => received.length > 0)
  const [embed] = received[0]!.body.embeds
  assert.equal(embed.title, '3 neue Bounces')
  assert.deepEqual(
    embed.fields.map((field: { name: string }) => field.name),
    ['mia@gmail.com', 'lea@gmail.com', '@everyone@gmail.com'],
  )
  assert.deepEqual(received[0]!.body.allowed_mentions, { parse: [] })
})

test('beim Bearbeiten eines Kanals bleibt das Geheimnis erhalten, Pflichtfelder werden geprüft', async (t) => {
  const relais = openRelais()
  t.after(() => relais.close())
  const { received, url } = await receiver(t)
  const { alerts } = relais
  assert.throws(
    () => alerts.saveChannel(null, { type: 'telegram', name: 'Handy', enabled: true, digest: false, config: { chat: '1' } }),
    /Bot-Token fehlt/,
  )
  assert.throws(
    () =>
      alerts.saveChannel(null, { type: 'discord', name: 'Server', enabled: true, digest: false, config: { url: 'javascript:alert(1)' } }),
    /https/,
  )
  const id = alerts.saveChannel(null, { type: 'slack', name: 'Team', enabled: true, digest: false, config: { url: `${url}/geheim` } })
  alerts.saveChannel(id, { type: 'slack', name: 'Team neu', enabled: true, digest: false, config: {} })
  assert.deepEqual(alerts.channels()[0]!.config, { url: { set: true } })
  assert.equal(await alerts.test(id), null)
  assert.equal(received[0]!.path, '/geheim')
})

test('DNS: fremde Änderungen werden gemeldet, eigene und schon eingetragene nicht', async (t) => {
  const relais = openRelais()
  t.after(() => relais.close())
  const { ctx, alerts } = relais
  const now = Date.now()
  const changed = (domain: string, at: number) =>
    ctx.db.run('INSERT INTO domain_changes (domain, at, record, before, after) VALUES (?, ?, ?, ?, ?)', [
      domain,
      at,
      'SPF',
      'v=spf1 mx -all',
      'v=spf1 +all',
    ])
  changed('example.com', now - MINUTE)
  changed('example.org', now - MINUTE)
  changed('example.net', now - 7 * 60 * MINUTE)
  ctx.db.run(
    "INSERT INTO dns_edits (at, actor, zone, name, type, before, after) VALUES (?, 'Emi', 'example.org', '_dmarc.example.org', 'TXT', '[]', '[]')",
    [now - 5 * MINUTE],
  )
  ctx.settings.update('checks', { domains: ['example.com'], hostname: 'mail.example.com' })
  const record = (pending: number | null) => ({
    type: 'TXT',
    name: 'example.com',
    state: 'missing',
    live: [],
    want: 'v=spf1 mx -all',
    edits: [],
    pending,
  })
  const report = (pending: number | null) => ({
    domain: 'example.com',
    at: now,
    checks: [
      {
        id: 'spf',
        title: 'SPF',
        state: 'fail',
        summary: 'Kein SPF-Eintrag gefunden',
        notes: [],
        setup: null,
        record: null,
        records: [record(pending)],
      },
    ],
  })
  const subjects = (rule: string) =>
    ctx.db
      .all<{ subject: string }>('SELECT subject FROM incidents WHERE rule = ? AND resolved_at IS NULL', [rule])
      .map((row) => row.subject)

  ctx.snapshots.put('domain.example.com', report(now))
  alerts.evaluate(now)
  assert.deepEqual(subjects('dns_change'), ['change:1'])
  assert.deepEqual(subjects('dns'), [])
  ctx.snapshots.put('domain.example.com', report(null))
  alerts.evaluate(now + MINUTE)
  assert.deepEqual(subjects('dns'), ['example.com:spf'])
})
