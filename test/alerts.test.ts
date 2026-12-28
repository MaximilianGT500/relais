import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test, type TestContext } from 'node:test'
import type { QueueItem } from '../shared/types.ts'
import type { Status } from '../shared/status.ts'
import { unpackText } from '../shared/speech.ts'
import { isQuiet } from '../server/alerts/engine.ts'
import { german, openRelais } from './helpers.ts'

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
  const relais = await openRelais()
  t.after(() => relais.close())
  const { received, url } = await receiver(t)
  const { ctx, alerts } = relais
  await alerts.saveChannel(null, {
    type: 'webhook',
    name: 'Test',
    enabled: true,
    digest: false,
    config: { url: `${url}/hook`, secret: 'geheim' },
  })
  await ctx.settings.update('general', { publicUrl: 'https://relais.example.com' })
  const now = Date.now()
  const open = () => ctx.db.value<number>("SELECT count(*) FROM incidents WHERE rule = 'queue_size' AND resolved_at IS NULL")

  await ctx.snapshots.put('queue', queueOf(80, now))
  await alerts.evaluate(now)
  await alerts.evaluate(now + MINUTE)
  await until(() => received.length > 0)
  assert.equal(await open(), 1)
  assert.equal(received.length, 1)
  assert.equal(received[0]!.body.title, '80 Nachrichten warten')
  assert.equal(received[0]!.body.link, 'https://relais.example.com/warteschlange')
  assert.equal(received[0]!.signature, `sha256=${createHmac('sha256', 'geheim').update(received[0]!.raw).digest('hex')}`)

  await ctx.snapshots.put('queue', [])
  await alerts.evaluate(now + 2 * MINUTE)
  assert.equal(await open(), 1)
  await alerts.evaluate(now + 8 * MINUTE)
  await until(() => received.length > 1)
  assert.equal(await open(), 0)
  assert.equal(received[1]!.body.event, 'resolved')
})

test('kurze Aussetzer lösen einen Alarm nicht auf', async (t) => {
  const relais = await openRelais()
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
    await ctx.snapshots.put('queue', queueOf(length, now))
    await alerts.evaluate(now + minute * MINUTE)
  }
  assert.equal(await open(), 1)
  assert.equal(await ctx.db.value('SELECT count(*) FROM incidents'), 1)
})

test('stumme Regeln melden nichts, zeigen den Alarm aber an', async (t) => {
  const relais = await openRelais()
  t.after(() => relais.close())
  const { received, url } = await receiver(t)
  const { ctx, alerts } = relais
  await alerts.saveChannel(null, { type: 'discord', name: 'Test', enabled: true, digest: false, config: { url } })
  await alerts.updateRule('queue_size', { mutedUntil: Date.now() + 60 * MINUTE, params: { count: 10 } })
  await ctx.snapshots.put('queue', queueOf(12, Date.now()))
  await alerts.evaluate()
  await new Promise((resolve) => setTimeout(resolve, 80))
  assert.equal(await ctx.db.value("SELECT count(*) FROM incidents WHERE rule = 'queue_size'"), 1)
  assert.equal(received.length, 0)
  await alerts.updateRule('queue_size', { enabled: false })
  assert.equal(await ctx.db.value("SELECT count(*) FROM incidents WHERE rule = 'queue_size' AND resolved_at IS NULL"), 0)
})

test('neue Bounces kommen gebündelt und ohne Erwähnungen in Discord an', async (t) => {
  const relais = await openRelais()
  t.after(() => relais.close())
  const { received, url } = await receiver(t)
  const { ctx, alerts } = relais
  await alerts.saveChannel(null, { type: 'discord', name: 'Test', enabled: true, digest: false, config: { url } })
  await ctx.ledger.batch(async () => {
    for (const name of ['mia', 'lea', '@everyone']) {
      const message = await ctx.ledger.createMessage({ source: 'server', direction: 'out', status: 'bounced', first_at: Date.now() })
      await ctx.ledger.createDelivery({
        message,
        rcpt: `${name}@gmail.com`,
        source: 'server',
        direction: 'out',
        status: 'bounced',
        provider: 'google',
        category: 'mailbox_unknown',
        first_at: Date.now(),
      })
    }
  })
  await alerts.flushBounces()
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
  const relais = await openRelais()
  t.after(() => relais.close())
  const { received, url } = await receiver(t)
  const { alerts } = relais
  await assert.rejects(
    () => alerts.saveChannel(null, { type: 'telegram', name: 'Handy', enabled: true, digest: false, config: { chat: '1' } }),
    /Bot-Token fehlt/,
  )
  await assert.rejects(
    () =>
      alerts.saveChannel(null, { type: 'discord', name: 'Server', enabled: true, digest: false, config: { url: 'javascript:alert(1)' } }),
    /https/,
  )
  const id = await alerts.saveChannel(null, { type: 'slack', name: 'Team', enabled: true, digest: false, config: { url: `${url}/geheim` } })
  await alerts.saveChannel(id, { type: 'slack', name: 'Team neu', enabled: true, digest: false, config: {} })
  assert.deepEqual((await alerts.channels())[0]!.config, { url: { set: true } })
  assert.equal(await alerts.test(id), null)
  assert.equal(received[0]!.path, '/geheim')
})

test('DNS: fremde Änderungen werden gemeldet, eigene und schon eingetragene nicht', async (t) => {
  const relais = await openRelais()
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
  await changed('example.com', now - MINUTE)
  await changed('example.org', now - MINUTE)
  await changed('example.net', now - 7 * 60 * MINUTE)
  await ctx.db.run(
    "INSERT INTO dns_edits (at, actor, zone, name, type, before, after) VALUES (?, 'Emi', 'example.org', '_dmarc.example.org', 'TXT', '[]', '[]')",
    [now - 5 * MINUTE],
  )
  await ctx.settings.update('checks', { domains: ['example.com'], hostname: 'mail.example.com' })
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
  const subjects = async (rule: string) =>
    (await ctx.db.all<{ subject: string }>('SELECT subject FROM incidents WHERE rule = ? AND resolved_at IS NULL', [rule])).map(
      (row) => row.subject,
    )

  await ctx.snapshots.put('domain.example.com', report(now))
  await alerts.evaluate(now)
  assert.deepEqual(await subjects('dns_change'), ['change:1'])
  assert.deepEqual(await subjects('dns'), [])
  await ctx.snapshots.put('domain.example.com', report(null))
  await alerts.evaluate(now + MINUTE)
  assert.deepEqual(await subjects('dns'), ['example.com:spf'])
})

test('DNS: lange Schlüssel stehen gekürzt in der Meldung', async (t) => {
  const relais = await openRelais()
  t.after(() => relais.close())
  const { ctx, alerts } = relais
  const now = Date.now()
  await ctx.db.run("INSERT INTO domain_changes (domain, at, record, before, after) VALUES ('example.com', ?, 'DKIM', NULL, ?)", [
    now - MINUTE,
    `v=DKIM1; k=rsa; p=MIIB${'A'.repeat(300)}0123456789abcdef`,
  ])
  await alerts.evaluate(now)
  const { detail } = (await ctx.db.get<{ detail: string }>("SELECT detail FROM incidents WHERE rule = 'dns_change'"))!
  assert.equal(german(unpackText(detail)), 'Vorher: kein Eintrag. Jetzt: v=DKIM1; k=rsa; p=MIIB…0123456789abcdef')
})

test('der Tagesbericht kommt in der eingestellten Sprache und nur an die gewählten Kanäle', async (t) => {
  const relais = await openRelais()
  t.after(() => relais.close())
  const { received, url } = await receiver(t)
  const { ctx, alerts } = relais
  const channel = (name: string, digest: boolean) =>
    alerts.saveChannel(null, { type: 'webhook', name, enabled: true, digest, config: { url: `${url}/${name}` } })
  await channel('mit', true)
  await channel('ohne', false)
  await ctx.snapshots.put('queue', queueOf(80, Date.now()))
  await alerts.evaluate()
  await until(() => received.length > 1)
  received.length = 0
  await ctx.settings.update('general', { language: 'fr' })
  await ctx.settings.update('digest', { enabled: true, hour: new Date().getHours() })
  await ctx.scheduler.trigger('system.digest')
  await ctx.scheduler.trigger('system.digest')
  await until(() => received.length > 0)
  assert.deepEqual(
    received.map(({ path }) => path),
    ['/mit'],
  )
  const { title, detail, fields } = received[0]!.body
  assert.equal(title, 'Rapport quotidien')
  assert.equal(detail, '1 alerte encore ouverte.')
  assert.equal(fields.at(-1).value, '80 messages en attente')
})

test('in der Ruhezeit kommt nur Kritisches durch, der Rest gebündelt danach', async (t) => {
  const relais = await openRelais()
  t.after(() => relais.close())
  const { received, url } = await receiver(t)
  const { ctx, alerts } = relais
  await alerts.saveChannel(null, { type: 'webhook', name: 'Test', enabled: true, digest: false, config: { url } })
  await ctx.settings.update('quiet', { enabled: true, from: 22, to: 7 })
  await alerts.updateRule('source_down', { enabled: false })
  const night = new Date()
  night.setHours(23, 0, 0, 0)
  const at = (minutes: number) => night.getTime() + minutes * MINUTE
  const evaluate = async (minutes: number, length: number) => {
    await ctx.snapshots.put('queue', queueOf(length, at(minutes)), at(minutes))
    await alerts.evaluate(at(minutes))
  }
  await evaluate(0, 80)
  await evaluate(1, 0)
  await evaluate(10, 0)
  await evaluate(60, 90)
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.equal(received.length, 0)

  await alerts.updateRule('queue_size', { severity: 'critical' })
  await evaluate(120, 95)
  await until(() => received.length > 0)
  assert.deepEqual([received.length, received[0]!.body.title, received[0]!.body.severity], [1, '95 Nachrichten warten', 'critical'])

  await evaluate(8 * 60, 95)
  await until(() => received.length > 1)
  const { body } = received[1]!
  assert.deepEqual([body.event, body.title, body.severity], ['quiet', 'Ruhezeit: 2 Meldungen', 'warning'])
  assert.deepEqual(body.fields, [
    { name: '80 Nachrichten warten', value: 'Von 23:00 bis 23:10 Uhr, behoben' },
    { name: '90 Nachrichten warten', value: 'Seit 00:00 Uhr' },
  ])
  await evaluate(8 * 60 + 1, 95)
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.equal(received.length, 2)
})

test('die Ruhezeit gilt über Mitternacht und auch innerhalb eines Tages', () => {
  const hour = (value: number) => new Date(2026, 11, 28, value, 30).getTime()
  const quiet = (from: number, to: number, at: number) => isQuiet({ enabled: true, from, to }, hour(at))
  assert.deepEqual([quiet(22, 7, 23), quiet(22, 7, 3), quiet(22, 7, 7), quiet(22, 7, 12)], [true, true, false, false])
  assert.deepEqual([quiet(12, 14, 13), quiet(12, 14, 14), quiet(8, 8, 8)], [true, false, false])
  assert.equal(isQuiet({ enabled: false, from: 0, to: 23 }, hour(3)), false)
})

test('nimmt ein Versandweg nichts mehr an, meldet Relais das auch ohne Testnachricht', async (t) => {
  const relais = await openRelais()
  t.after(() => relais.close())
  const { ctx, alerts } = relais
  await ctx.snapshots.put('routes', [{ id: 1, host: 'smtp.tem.scaleway.com', port: 587, user: '', active: true }])
  const add = async (status: Status, category: string | null, relay: string | null, response: string) => {
    const message = await ctx.ledger.createMessage({ source: 'server', direction: 'out', status, first_at: Date.now() })
    await ctx.ledger.createDelivery({
      message,
      rcpt: 'lea@example.net',
      source: 'server',
      direction: 'out',
      status,
      provider: 'other',
      relay_host: relay,
      category,
      kind: null,
      response,
      first_at: Date.now(),
      last_at: Date.now(),
    })
  }
  const found = async () => {
    await alerts.evaluate()
    return (
      await ctx.db.all<{ title: string; detail: string }>(
        "SELECT title, detail FROM incidents WHERE rule = 'route_down' AND calm_since IS NULL",
      )
    ).map((row) => [german(unpackText(row.title)), german(unpackText(row.detail))])
  }
  await add('bounced', 'mailbox_unknown', 'smtp.tem.scaleway.com', '550 5.1.1 unbekannt')
  await add('deferred', 'connection', null, 'connect to smtp.tem.scaleway.com[192.0.2.4]:587: Connection refused')
  await add('deferred', 'connection', null, 'connect to mx.example.net[192.0.2.9]:25: Connection refused')
  await add('deferred', 'login_failed', 'smtp.tem.scaleway.com', '535 5.7.8 abgelehnt')
  assert.deepEqual(await found(), [])
  await add('deferred', 'connection', null, 'connect to smtp.tem.scaleway.com[192.0.2.4]:587: Connection refused')
  const [[title, detail] = []] = await found()
  assert.equal(title, 'Scaleway TEM nimmt keine Nachrichten an')
  assert.match(detail!, /^3 Nachrichten in 30 Minuten, keine kam durch. Grund: /)
  await add('delivered', null, 'smtp.tem.scaleway.com', '250 ok')
  assert.deepEqual(await found(), [])
})
