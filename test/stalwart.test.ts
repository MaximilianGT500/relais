import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import type { DomainOverview, MailboxOverview, RouteOverview } from '../shared/views.ts'
import { stalwartId } from '../server/mail/jmap.ts'
import { stalwartHook } from '../server/mail/jobs-stalwart.ts'
import { FakeStalwart } from './fakes/stalwart.ts'
import { Browser, german, openRelais, PASSWORD, readFixture, type TestRelais } from './helpers.ts'

const CALLBACK = 'http://relais.test'

async function begin(t: TestContext) {
  const server = new FakeStalwart()
  const { url, close } = await server.listen()
  t.after(close)
  const relais = await openRelais({
    STALWART_URL: url,
    STALWART_USER: 'admin',
    STALWART_PASSWORD: server.password,
    STALWART_CALLBACK_URL: CALLBACK,
  })
  t.after(() => relais.close())
  const admin = new Browser(relais)
  await admin.ask('POST', '/api/setup', { code: relais.setupCode, name: 'Emi', password: PASSWORD })
  const run = async (id: string) => {
    const status = await relais.ctx.scheduler.trigger(`server.${id}`)
    assert.equal(status?.lastError, null, `${id}: ${status?.lastError}`)
    return status!.note
  }
  return { server, relais, admin, run }
}

async function push(relais: TestRelais, body: string, signed = body) {
  const { key } = relais.ctx.settings.get('stalwart')
  return relais.app.request(stalwartHook(relais.ctx)!, {
    method: 'POST',
    body,
    headers: { 'content-type': 'application/json', 'x-signature': createHmac('sha256', key).update(signed).digest('base64') },
  })
}

const batches = () => readFixture('stalwart.ndjson').split('\n').filter(Boolean)

const event = (id: number, type: string, data: Record<string, unknown>) => ({
  id: String(id),
  createdAt: '2026-12-23T16:00:00Z',
  type,
  data,
})

async function rows(relais: TestRelais) {
  const found = await relais.ctx.db.all<Record<string, string | number | null>>(
    `SELECT m.sender, d.rcpt, d.direction, d.status, d.category, m.login, m.service
     FROM deliveries d JOIN messages m ON m.id = d.message ORDER BY d.id`,
  )
  return found.map((row) => Object.values(row))
}

test('Kennungen von Stalwart stimmen mit der Warteschlange überein', () => {
  assert.equal(stalwartId('347618997629355520'), 'jux0ul9oabqa')
  assert.equal(stalwartId(0), 'a')
})

test('echte Ereignisse von Stalwart ergeben Nachrichten mit Ergebnis je Empfänger', async (t) => {
  const { server, relais } = await begin(t)
  server.objects.Domain![0]!.name = 'emi.example'
  await relais.ctx.scheduler.trigger('server.directory')
  for (const batch of batches()) assert.equal((await push(relais, batch)).status, 200)
  assert.deepEqual(await rows(relais), [
    ['emi@emi.example', 'lea@ziel.example', 'out', 'delivered', null, 'emi@emi.example', 'submissions'],
    ['emi@emi.example', 'mia@emi.example', 'internal', 'delivered', null, 'emi@emi.example', 'submissions'],
    ['emi@emi.example', 'lea@ziel.example', 'out', 'delivered', null, 'emi@emi.example', 'submissions'],
    ['emi@emi.example', 'weg@ziel.example', 'out', 'bounced', 'mailbox_unknown', 'emi@emi.example', 'submissions'],
    ['', 'emi@emi.example', 'system', 'delivered', null, null, 'dsn'],
    ['emi@emi.example', 'grau@ziel.example', 'out', 'deferred', 'greylisted', 'emi@emi.example', 'submissions'],
    ['emi@emi.example', 'spam@ziel.example', 'out', 'bounced', 'reputation', 'emi@emi.example', 'submissions'],
    ['', 'emi@emi.example', 'system', 'delivered', null, null, 'dsn'],
    ['lea@lea-shop.example', 'emi@emi.example', 'in', 'delivered', null, null, 'smtp'],
    ['lea@lea-shop.example', 'niemand@emi.example', 'in', 'rejected', 'recipient_unknown', null, 'smtp'],
    ['lea@lea-shop.example', 'fremd@woanders.example', 'in', 'rejected', 'relay_denied', null, 'smtp'],
    ['mia@emi.example', 'emily@gibtesnicht.example', 'out', 'bounced', 'domain_unknown', 'mia@emi.example', 'submissions'],
    ['', 'mia@emi.example', 'system', 'delivered', null, null, 'dsn'],
  ])
  const { db } = relais.ctx
  const bounce = await db.get<{ response: string; relay_port: number; code: number; dsn: string }>(
    "SELECT response, relay_port, code, dsn FROM deliveries WHERE rcpt = 'weg@ziel.example'",
  )
  assert.deepEqual(
    { ...bounce },
    {
      response:
        'host 127.0.0.1[127.0.0.1] said: 550 5.1.1 <weg@ziel.example>: Recipient address rejected: User unknown in virtual mailbox table (in reply to RCPT TO command)',
      relay_port: 2525,
      code: 550,
      dsn: '5.1.1',
    },
  )
  const notices = await db.all<{ parent: string }>(
    "SELECT p.sender AS parent FROM messages m JOIN messages p ON p.id = m.parent WHERE m.direction = 'system' ORDER BY m.id",
  )
  assert.deepEqual(
    notices.map((row) => row.parent),
    ['emi@emi.example', 'emi@emi.example', 'mia@emi.example'],
  )
  assert.equal(await db.value('SELECT count(*) FROM messages WHERE closed_at IS NULL'), 1)
  assert.equal(await db.value("SELECT action FROM messages WHERE sender = 'lea@lea-shop.example' ORDER BY id LIMIT 1"), 'add header')
  assert.ok((await db.value<number>('SELECT count(*) FROM auth_failures'))! > 0)
  const before = await db.value('SELECT count(*) FROM events')
  for (const batch of batches()) await push(relais, batch)
  assert.equal(await db.value('SELECT count(*) FROM events'), before)
})

test('ohne gültige Signatur und mit falscher Adresse kommt nichts an', async (t) => {
  const { relais } = await begin(t)
  const [batch] = batches()
  assert.equal((await push(relais, batch!, 'etwas anderes')).status, 403)
  const wrong = await relais.app.request(`${CALLBACK}/hooks/stalwart/falsch`, { method: 'POST', body: batch! })
  assert.equal(wrong.status, 404)
  assert.equal(await relais.ctx.db.value('SELECT count(*) FROM messages'), 0)
})

test('Ereignisse in falscher Reihenfolge ergeben trotzdem eine vollständige Nachricht', async (t) => {
  const { relais } = await begin(t)
  const queue = { queueId: '347627013804133376', from: 'emi@example.com', size: 300 }
  await relais.ctx.stalwart.ingest([
    event(1, 'delivery.connect', { spanId: '9', hostname: 'mx.ziel.example', remoteIp: '192.0.2.5', remotePort: 25 }),
    event(2, 'delivery.start-tls', { spanId: '9', hostname: 'mx.ziel.example', version: 'TLSv1_3', cipher: 'TLS13_AES_256_GCM_SHA384' }),
    event(3, 'delivery.delivered', {
      ...queue,
      spanId: '9',
      hostname: 'mx.ziel.example',
      to: 'lea@ziel.example',
      code: 250,
      details: 'Ok',
    }),
  ])
  await relais.ctx.stalwart.ingest([
    event(4, 'auth.success', { spanId: '8', accountName: 'emi@example.com', listenerId: 'submission', remoteIp: '198.51.100.7' }),
    event(5, 'queue.authenticated-message-queued', { ...queue, spanId: '8', to: ['lea@ziel.example', 'mia@ziel.example'] }),
  ])
  const message = await relais.ctx.db.get<Record<string, unknown>>('SELECT login, client_ip, nrcpt, status FROM messages')
  assert.deepEqual({ ...message }, { login: 'emi@example.com', client_ip: '198.51.100.7', nrcpt: 2, status: 'queued' })
  const deliveries = await relais.ctx.db.all<Record<string, unknown>>(
    'SELECT rcpt, status, relay_host, relay_ip, tls_protocol, tls_cipher FROM deliveries ORDER BY id',
  )
  assert.deepEqual(
    deliveries.map((row) => Object.values(row)),
    [
      ['lea@ziel.example', 'delivered', 'mx.ziel.example', '192.0.2.5', 'TLSv1.3', 'TLS_AES_256_GCM_SHA384'],
      ['mia@ziel.example', 'queued', null, null, null, null],
    ],
  )
})

test('eine abgelaufene Nachricht gilt als aufgegeben, eine verschwundene als unbekannt', async (t) => {
  const { relais } = await begin(t)
  const data = { spanId: '5', queueId: '347627013804133376', from: 'emi@example.com', to: 'lea@ziel.example' }
  await relais.ctx.stalwart.ingest([
    event(1, 'queue.authenticated-message-queued', { ...data, to: [data.to] }),
    event(2, 'delivery.connect-error', {
      ...data,
      to: [data.to],
      hostname: 'mx.ziel.example',
      remoteIp: '192.0.2.5',
      remotePort: 25,
      causedBy: { type: 'smtp.error', data: { reason: 'Connection timed out' } },
    }),
    event(3, 'queue.rescheduled', { ...data, to: [data.to], nextRetry: '2026-12-23T16:05:00Z' }),
  ])
  const waiting = await relais.ctx.db.get<Record<string, unknown>>('SELECT status, category, response FROM deliveries')
  assert.deepEqual(
    { ...waiting },
    {
      status: 'deferred',
      category: 'connection',
      response: 'connect to mx.ziel.example[192.0.2.5]:25: Connection timed out',
    },
  )
  await relais.ctx.stalwart.ingest([
    event(4, 'delivery.failed', { ...data, reason: { type: 'x', data: {} } }),
    event(5, 'delivery.dsn-perm-fail', { ...data, details: 'Connection failed: timed out' }),
    event(6, 'queue.authenticated-message-queued', { ...data, queueId: '347627013804133377', to: ['mia@ziel.example'] }),
  ])
  await relais.ctx.stalwart.compare([], Date.now() + 30 * 86_400_000)
  assert.deepEqual(
    (await relais.ctx.db.all<{ status: string }>('SELECT status FROM deliveries ORDER BY id')).map((row) => row.status),
    ['expired', 'lost'],
  )
})

test('Relais richtet den Webhook ein und hält ihn aktuell', async (t) => {
  const { server, relais, run } = await begin(t)
  await run('events')
  const [hook] = server.objects.WebHook!
  assert.equal(hook!.url, stalwartHook(relais.ctx))
  assert.equal(hook!.eventsPolicy, 'include')
  assert.equal(hook!.events['smtp.raw-input'], undefined)
  assert.equal(relais.ctx.snapshots.data('server.hostname'), 'mail.example.com')
  const count = () => server.calls.filter(([name]) => name === 'x:WebHook/set').length
  assert.equal(count(), 1)
  await run('events')
  assert.equal(count(), 1)
  hook!.enable = false
  server.objects.WebHook![0] = hook!
  await run('events')
  assert.equal(count(), 2)
  assert.equal(server.objects.WebHook![0]!.enable, true)
})

test('Postfächer, Aliasse und Versandwege lassen sich in Stalwart ändern', async (t) => {
  const { server, admin, run } = await begin(t)
  await run('directory')
  const overview = async () => (await admin.ask('GET', '/api/mailboxes')).body as unknown as MailboxOverview
  assert.deepEqual(
    (await overview()).mailboxes.map((box) => [box.address, box.quota]),
    [['emi@example.com', 1_073_741_824]],
  )
  const draft = {
    name: 'Mia',
    active: true,
    quota: 0,
    password: 'Sicher-genug-42',
    protocols: [],
    webmail: false,
    forceTlsIn: false,
    forceTlsOut: false,
    forcePassword: false,
    route: 0,
    limit: null,
  }
  const save = (method: string, path: string, body?: object) => admin.ask(method, `/api${path}`, body)
  assert.equal((await save('POST', '/mailboxes', { ...draft, address: 'mia@example.com' })).status, 200)
  assert.equal((await save('POST', '/mailboxes', { ...draft, address: 'mia@example.com' })).status, 400)
  assert.equal((await save('PUT', '/mailboxes/mia@example.com', { quota: 2048, password: 'Noch-sicherer-43' })).status, 200)
  const mia = server.objects.Account!.find((entry) => entry.name === 'mia')!
  assert.deepEqual([mia.quotas.maxDiskQuota, mia.credentials['0'].secret], [2048, 'Noch-sicherer-43'])

  const alias = { target: 'forward', active: true, senderAllowed: true, comment: '' }
  for (const [address, goto] of [
    ['info@example.com', ['mia@example.com']],
    ['alle@example.com', ['mia@example.com', 'lea@example.net']],
    ['@example.com', ['emi@example.com']],
  ])
    assert.equal((await save('POST', '/aliases', { ...alias, address, goto })).status, 200, String(address))
  const aliases = (await overview()).aliases
  assert.deepEqual(aliases.map((entry) => [entry.address, entry.goto, entry.catchAll]).toSorted(), [
    ['@example.com', ['emi@example.com'], true],
    ['alle@example.com', ['mia@example.com', 'lea@example.net'], false],
    ['hallo@example.com', ['emi@example.com'], false],
    ['info@example.com', ['mia@example.com'], false],
  ])
  const info = aliases.find((entry) => entry.address === 'info@example.com')!
  assert.equal((await save('PUT', `/aliases/${info.id}`, { ...alias, address: 'alle@example.com', goto: ['mia@example.com'] })).status, 400)
  assert.ok((await overview()).aliases.some((entry) => entry.address === 'info@example.com'))
  assert.equal((await save('DELETE', `/aliases/${info.id}`)).status, 200)

  const added = await save('POST', '/routes', { preset: 'custom', host: 'smtp.example.net', port: 465, user: 'emi', password: 'geheim' })
  assert.equal(added.status, 200, JSON.stringify(added.body))
  assert.equal(server.objects.MtaRoute!.at(-1)!.implicitTls, true)
  const route = added.body.id as number
  assert.equal((await save('PUT', '/assignments', { domain: 'example.com', route })).status, 200)
  assert.equal((await save('PUT', '/assignments', { mailboxes: ['mia@example.com'], route })).status, 200)
  const rules = () =>
    Object.values(server.objects.MtaOutboundStrategy![0]!.route.match as Record<string, { if: string; then: string }>).map(
      (rule) => rule.if,
    )
  assert.deepEqual(rules(), ['is_local_domain(rcpt_domain)', "sender == 'mia@example.com'", "sender_domain == 'example.com'"])
  const routes = (await admin.ask('GET', '/api/routes')).body as unknown as RouteOverview
  assert.deepEqual([routes.routes[0]!.domains, routes.routes[0]!.mailboxes], [['example.com'], ['mia@example.com']])

  const other = (await save('POST', '/routes', { preset: 'custom', host: 'smtp.example.org', port: 587, user: 'emi', password: 'geheim' }))
    .body.id
  assert.equal((await save('PUT', `/routes/${route}/fallback`, { target: other, auto: false })).status, 200)
  const users = async () =>
    ((await admin.ask('GET', '/api/routes')).body as unknown as RouteOverview).routes.map((entry) => [
      entry.host,
      entry.domains,
      entry.mailboxes,
    ])
  assert.equal((await save('POST', `/routes/${route}/fallback/switch`, { away: true })).status, 200)
  assert.deepEqual(await users(), [
    ['smtp.example.net', [], []],
    ['smtp.example.org', ['example.com'], ['mia@example.com']],
  ])
  assert.equal((await save('POST', `/routes/${route}/fallback/switch`, { away: false })).status, 200)
  assert.deepEqual(await users(), [
    ['smtp.example.net', ['example.com'], ['mia@example.com']],
    ['smtp.example.org', [], []],
  ])
  assert.equal((await save('DELETE', `/routes/${route}`)).status, 200)
  assert.equal((await save('DELETE', `/routes/${other}`)).status, 200)
  assert.deepEqual(rules(), ['is_local_domain(rcpt_domain)'])
  assert.equal((await save('DELETE', '/mailboxes/mia@example.com')).status, 200)
  assert.equal(server.objects.Account!.length, 2)
})

test('DKIM-Schlüssel, Sperren und nur lesender Zugang', async (t) => {
  const { server, relais, admin, run } = await begin(t)
  await run('directory')
  await run('bans')
  const { hosted } = (await admin.ask('GET', '/api/domains')).body as unknown as DomainOverview
  assert.deepEqual(hosted, ['example.com'])
  const [domain] = relais.ctx.snapshots.data<{ dkim: { selector: string; length: string }[] }[]>('domains')!
  assert.deepEqual(
    domain!.dkim.map((key) => [key.selector, key.length]),
    [
      ['v1-rsa', '2048'],
      ['v1-ed25519', 'ed25519'],
    ],
  )
  assert.equal((await admin.ask('POST', '/api/services/unban', { network: '203.0.113.7' })).status, 200)
  assert.deepEqual(
    server.objects.BlockedIp!.map((entry) => entry.address),
    ['198.51.100.4'],
  )
  server.readOnly = true
  relais.ctx.clients().mail.retry()
  await run('directory')
  assert.equal(relais.ctx.snapshots.data('server.writable'), false)
  assert.equal((await admin.ask('POST', '/api/services/unban', { network: '198.51.100.4' })).status, 400)
  server.password = 'geändert'
  const status = await relais.ctx.scheduler.trigger('server.bans')
  assert.equal(status?.lastError, 'Benutzer oder Passwort stimmt nicht')
})

test('Berichte, die Stalwart empfangen hat, landen in der Auswertung', async (t) => {
  const { server, relais, run } = await begin(t)
  server.objects.DmarcExternalReport!.push({
    id: 'q1',
    report: {
      orgName: 'google.com',
      reportId: '42',
      dateRangeStart: '2026-12-22T00:00:00Z',
      dateRangeEnd: '2026-12-22T23:59:59Z',
      policyDomain: 'example.com',
      policyAdkim: 'relaxed',
      policyAspf: 'strict',
      policyDisposition: 'quarantine',
      policySubdomainDisposition: 'unspecified',
      records: {
        '0': {
          sourceIp: '203.0.113.25',
          count: 12,
          evaluatedDisposition: 'none',
          evaluatedDkim: 'pass',
          evaluatedSpf: 'fail',
          headerFrom: 'example.com',
          envelopeFrom: 'example.com',
          dkimResults: { '0': { domain: 'example.com', selector: 'dkim', result: 'pass' } },
          spfResults: { '0': { domain: 'example.com', result: 'softFail' } },
        },
      },
    },
  })
  server.objects.TlsExternalReport!.push({
    id: 't1',
    report: {
      organizationName: 'Google Inc.',
      reportId: '43',
      dateRangeStart: '2026-12-21T00:00:00Z',
      dateRangeEnd: '2026-12-21T23:59:59Z',
      policies: {
        '0': {
          policyType: 'noPolicyFound',
          policyDomain: 'example.com',
          totalSuccessfulSessions: 44,
          totalFailedSessions: 2,
          failureDetails: { '0': { resultType: 'certificateExpired', receivingMxHostname: 'mail.example.com', failedSessionCount: 2 } },
        },
      },
    },
  })
  assert.equal(german(await run('reports')), '2 neue Berichte')
  assert.equal(german(await run('reports')), '0 neue Berichte')
  const row = await relais.ctx.db.get<Record<string, unknown>>('SELECT ip, n, dkim, spf, dkim_selector FROM dmarc_rows')
  assert.deepEqual({ ...row }, { ip: '203.0.113.25', n: 12, dkim: 'pass', spf: 'fail', dkim_selector: 'dkim' })
  const tls = await relais.ctx.db.get<Record<string, unknown>>('SELECT policy_type, success, failure, failures FROM tls_reports')
  assert.deepEqual(
    { ...tls },
    {
      policy_type: 'no-policy-found',
      success: 44,
      failure: 2,
      failures: '[{"type":"certificate-expired","count":2,"host":"mail.example.com"}]',
    },
  )
})

test('beim Wechsel des Mailservers verschwinden die alten Bestände', async (t) => {
  const { relais, run } = await begin(t)
  await run('directory')
  assert.equal(relais.ctx.clients().mail.kind, 'stalwart')
  assert.ok(relais.ctx.snapshots.data('domains'))
  await relais.ctx.settings.update('general', { server: 'mailcow' })
  assert.equal(relais.ctx.clients().mail.kind, 'mailcow')
  assert.equal(relais.ctx.snapshots.data('domains'), null)
  const ids = relais.ctx.scheduler.status().map((source) => source.id)
  assert.ok(ids.includes('server.log') && !ids.includes('server.events'))
})
