import assert from 'node:assert/strict'
import { createHmac, generateKeyPairSync, sign } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { SERVICES, type ServiceType } from '../shared/services.ts'
import type { SendingDetail } from '../shared/views.ts'
import type { ServiceConfig } from '../server/services/driver.ts'
import { quoteLong } from '../server/services/hook.ts'
import {
  at,
  brevoRoutes,
  fakeService,
  mailersendRoutes,
  mailgunRoutes,
  mailjetRoutes,
  postmarkRoutes,
  resendRoutes,
  scalewayRoutes,
  sendgridRoutes,
  smtp2goRoutes,
  sparkpostRoutes,
} from './fakes/sending.ts'
import { Browser, german, openRelais, PASSWORD, type TestRelais } from './helpers.ts'

type Routes = Parameters<typeof fakeService>[0]

async function begin(t: TestContext, type: ServiceType, config: ServiceConfig, routes: Routes, base = '') {
  const fake = await fakeService(routes)
  t.after(fake.close)
  const relais = await openRelais()
  t.after(() => relais.close())
  const admin = new Browser(relais)
  await admin.ask('POST', '/api/setup', { code: relais.setupCode, name: 'Emi', password: PASSWORD })
  const id = await relais.ctx.services.save(null, { type, name: '', enabled: true, config }, `${fake.url}${base}`)
  const run = async (part: string) => {
    const status = await relais.ctx.scheduler.trigger(`sending.${id}.${part}`)
    assert.equal(status?.lastError, null, `${part}: ${status?.lastError}`)
    return status!.note
  }
  const detail = async () => (await admin.ask('GET', `/api/sending/${id}?range=24h`)).body as unknown as SendingDetail
  return { fake, relais, admin, id, run, detail }
}

const outcomes = async (relais: TestRelais) =>
  (
    await relais.ctx.db.all<{
      rcpt: string
      status: string
      category: string | null
      kind: string | null
      via: string
      sender: string
      subject: string
    }>(
      `SELECT d.rcpt, d.status, d.category, d.kind, d.via, m.sender, m.subject FROM deliveries d JOIN messages m ON m.id = d.message ORDER BY d.rcpt`,
    )
  ).map((row) => ({ ...row }))

const both = (via: ServiceType, kind = 'hard') => [
  { rcpt: 'mia@gmail.com', status: 'delivered', category: null, kind: null, via, sender: 'emi@example.com', subject: 'Hallo' },
  { rcpt: 'weg@example.net', status: 'bounced', category: 'mailbox_unknown', kind, via, sender: 'emi@example.com', subject: 'Hallo' },
]

const PULLED: {
  type: ServiceType
  config: ServiceConfig
  routes: Routes
  base?: string
  quota: number[] | null
  records: string[]
  remove: string
}[] = [
  {
    type: 'brevo',
    config: { apiKey: 'xkeysib-geheim' },
    routes: brevoRoutes,
    quota: [40, 300],
    records: ['dkim TXT mail._domainkey.example.com', 'verify TXT example.com', 'dmarc TXT _dmarc.example.com'],
    remove: 'DELETE /smtp/blockedContacts/weg@example.net',
  },
  {
    type: 'scaleway',
    config: { projectId: 'p1', secretKey: 'geheim' },
    routes: scalewayRoutes,
    quota: [1200, 10_000],
    records: ['dkim TXT 1111._domainkey.example.com', 'spf TXT example.com', 'mx MX example.com'],
    remove: 'DELETE /transactional-email/v1alpha1/regions/fr-par/blocklists/b1',
  },
  {
    type: 'mailgun',
    config: { region: 'eu', apiKey: 'geheim' },
    routes: mailgunRoutes,
    quota: [1200, 50_000],
    records: ['spf TXT example.com', 'dkim TXT mta._domainkey.example.com', 'tracking CNAME email.example.com'],
    remove: 'DELETE /v3/example.com/bounces/weg@example.net',
  },
  {
    type: 'postmark',
    config: { serverToken: 'geheim', accountToken: 'geheim' },
    routes: postmarkRoutes,
    quota: null,
    records: ['dkim TXT 2026pm._domainkey.example.com', 'return_path CNAME pm-bounces.example.com'],
    remove: 'POST /message-streams/outbound/suppressions/delete',
  },
  {
    type: 'smtp2go',
    config: { region: 'eu', apiKey: 'api-geheim' },
    routes: smtp2goRoutes,
    quota: [420, 1000],
    records: ['dkim CNAME s2608._domainkey.example.com', 'return_path CNAME em2608.example.com'],
    remove: 'POST /suppression/remove',
  },
  {
    type: 'mailersend',
    config: { apiKey: 'mlsn.geheim' },
    routes: mailersendRoutes,
    quota: null,
    records: ['spf TXT example.com', 'dkim CNAME mlsend2._domainkey.example.com', 'return_path CNAME mta.example.com'],
    remove: 'DELETE /suppressions/hard-bounces',
  },
  {
    type: 'sparkpost',
    config: { region: 'eu', apiKey: 'geheim' },
    routes: sparkpostRoutes,
    base: '/api/v1',
    quota: [1200, 50_000],
    records: ['dkim TXT scph2608._domainkey.example.com'],
    remove: 'DELETE /api/v1/suppression-list/weg@example.net',
  },
]

for (const { type, config, routes, base, quota, records, remove } of PULLED) {
  test(`${SERVICES[type].title}: Kontingent, Domains, Sperrliste und Ergebnisse kommen an`, async (t) => {
    const { relais, admin, id, run, detail, fake } = await begin(t, type, config, routes, base)
    for (const part of ['account', 'domains', 'suppressed']) await run(part)
    const first = await run('events')
    assert.match(german(first), /^\d+ neue Ereignisse$/)
    assert.deepEqual(await outcomes(relais), both(type))
    assert.equal(german(await run('events')), '0 neue Ereignisse', 'Doppelte Ereignisse')
    assert.equal(await relais.ctx.db.value('SELECT sum(n) FROM stats'), 2)

    const view = await detail()
    assert.deepEqual(view.account?.data.quota && [view.account.data.quota.used, view.account.data.quota.limit], quota)
    assert.deepEqual(
      view.domains!.data[0]!.records.map((record) => `${record.role} ${record.type} ${record.name}`),
      records,
    )
    assert.equal(view.item.lastError, null)
    assert.equal(view.item.intake, 'pull')
    assert.deepEqual(
      view.suppressed!.data.map((entry) => [entry.address, entry.reason]),
      [['weg@example.net', 'bounce']],
    )

    const removed = await admin.ask('POST', `/api/sending/${id}/suppressed/remove`, { entry: view.suppressed!.data[0]!.id })
    assert.equal(removed.status, 200, removed.body.error)
    assert.ok(fake.calls.some((call) => `${call.method} ${call.path}` === remove))
    const secret = Object.values(config).find((value) => value.includes('geheim'))!
    assert.ok(!JSON.stringify(view).includes(secret))
  })
}

test('Resend: Zustände kommen auch ohne Rückmeldungen an, Gründe mit ihnen', async (t) => {
  const { relais, admin, id, run, fake, detail } = await begin(t, 'resend', { apiKey: 're_geheim' }, resendRoutes)
  await run('domains')
  await run('events')
  assert.deepEqual(
    (await outcomes(relais)).map((row) => `${row.rcpt} ${row.status}`),
    ['mia@gmail.com delivered', 'weg@example.net bounced'],
  )
  assert.equal(await relais.ctx.db.value("SELECT delay FROM deliveries WHERE rcpt = 'mia@gmail.com'"), null)
  assert.notEqual(await relais.ctx.db.value("SELECT opened_at FROM deliveries WHERE rcpt = 'mia@gmail.com'"), null)
  assert.equal(german(await run('events')), '0 neue Ereignisse')

  assert.match((await admin.ask('POST', `/api/sending/${id}/connect`)).body.error, /öffentliche Adresse/)
  await admin.ask('PUT', '/api/settings/general', { publicUrl: 'https://relais.example.com' })
  assert.equal((await admin.ask('POST', `/api/sending/${id}/connect`)).status, 200)
  const { hook, live } = (await detail()).item
  assert.equal(live, true)
  assert.equal((fake.calls.find((call) => call.method === 'POST')!.body as { endpoint: string }).endpoint, hook)

  const body = JSON.stringify({
    type: 'email.bounced',
    created_at: new Date(at(30)).toISOString(),
    data: {
      email_id: '33333333-0000-4000-8000-000000000003',
      from: 'Emi <emi@example.com>',
      to: ['voll@example.net'],
      subject: 'Hallo',
      created_at: new Date(at(20)).toISOString(),
      bounce: { type: 'Transient', subType: 'MailboxFull', message: 'Voll', diagnosticCode: ['smtp; 452 4.2.2 mailbox full'] },
    },
  })
  const stamp = String(Math.floor(Date.now() / 1000))
  const signature = createHmac('sha256', Buffer.from('Z2VoZWltZXMtc2lnbmllcndvcnQ=', 'base64'))
    .update(`m1.${stamp}.${body}`)
    .digest('base64')
  const send = (given: string) =>
    relais.app.request(new URL(hook!).pathname, {
      method: 'POST',
      body,
      headers: { 'content-type': 'application/json', 'svix-id': 'm1', 'svix-timestamp': stamp, 'svix-signature': `v1,${given}` },
    })
  assert.equal((await send('ZmFsc2No')).status, 403)
  assert.equal((await send(signature)).status, 200)
  const [full] = (await outcomes(relais)).filter((row) => row.rcpt === 'voll@example.net')
  assert.deepEqual([full!.status, full!.category, full!.kind], ['bounced', 'mailbox_full', 'soft'])
})

test('SendGrid: Rückmeldungen werden eingerichtet und ihre Signatur geprüft', async (t) => {
  const keys = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const publicKey = keys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
  const { relais, admin, id, run, detail } = await begin(
    t,
    'sendgrid',
    { region: 'us', apiKey: 'SG.geheim' },
    { ...sendgridRoutes, 'PATCH /user/webhooks/event/settings/signed/hook1': { id: 'hook1', public_key: publicKey } },
  )
  for (const part of ['account', 'domains', 'suppressed', 'statistics']) await run(part)
  const before = await detail()
  assert.deepEqual([before.item.intake, before.item.live], ['push', false])
  assert.equal(relais.ctx.services.expects('sendgrid'), false)
  assert.deepEqual([before.account!.data.quota!.used, before.account!.data.bounceRate], [1200, 0.012])
  await admin.ask('PUT', '/api/settings/general', { publicUrl: 'https://relais.example.com' })
  assert.equal((await admin.ask('POST', `/api/sending/${id}/connect`)).status, 200)
  assert.equal(relais.ctx.services.expects('sendgrid'), true)

  const common = { sg_message_id: 'D3Q9wzQGS3aLKbQKTSXYZA.recvd-1', 'smtp-id': '<eins@example.com>' }
  const body = JSON.stringify([
    { ...common, sg_event_id: 'a', event: 'processed', email: 'mia@gmail.com', timestamp: at(1) / 1000 },
    { ...common, sg_event_id: 'b', event: 'delivered', email: 'mia@gmail.com', timestamp: at(3) / 1000, response: '250 2.0.0 OK gsmtp' },
    {
      ...common,
      sg_event_id: 'c',
      event: 'bounce',
      type: 'bounce',
      email: 'weg@example.net',
      timestamp: at(4) / 1000,
      status: '5.1.1',
      reason: '550 5.1.1 unknown user',
    },
  ])
  const stamp = String(Math.floor(Date.now() / 1000))
  const path = new URL((await detail()).item.hook!).pathname
  const send = (signed: string) =>
    relais.app.request(path, {
      method: 'POST',
      body,
      headers: {
        'x-twilio-email-event-webhook-signature': sign('sha256', Buffer.from(stamp + signed), keys.privateKey).toString('base64'),
        'x-twilio-email-event-webhook-timestamp': stamp,
      },
    })
  assert.equal((await send(`${body} `)).status, 403)
  assert.equal((await send(body)).status, 200)
  assert.deepEqual(
    (await outcomes(relais)).map((row) => `${row.rcpt} ${row.status} ${row.category}`),
    ['mia@gmail.com delivered null', 'weg@example.net bounced mailbox_unknown'],
  )
  assert.equal(await relais.ctx.db.value('SELECT count(*) FROM messages'), 1)
})

test('Mailjet: Rückmeldungen mit langen Kennungen finden Absender und Betreff', async (t) => {
  const { relais, admin, id, run, detail, fake } = await begin(t, 'mailjet', { apiKey: 'key', secretKey: 'geheim' }, mailjetRoutes)
  for (const part of ['account', 'domains', 'statistics']) await run(part)
  await admin.ask('PUT', '/api/settings/general', { publicUrl: 'https://relais.example.com' })
  assert.equal((await admin.ask('POST', `/api/sending/${id}/connect`)).status, 200)
  assert.equal(fake.calls.filter((call) => call.method !== 'GET').length, 7)
  const view = await detail()
  assert.equal(view.domains!.data[0]!.state, 'failed')
  const body = `[{"event":"sent","time":${at(9) / 1000},"MessageID":576460752303423488,"email":"mia@gmail.com","smtp_reply":"sent (250 2.0.0 OK gsmtp)"},
    {"event":"bounce","time":${at(4) / 1000},"MessageID":576460752303423489,"email":"weg@example.net","hard_bounce":true,"error":"user unknown","comment":"550 5.1.1 weg"}]`
  const answer = await relais.app.request(new URL(view.item.hook!).pathname, { method: 'POST', body })
  assert.equal(answer.status, 200)
  assert.deepEqual(await outcomes(relais), both('mailjet'))
})

test('lange Zahlen bleiben genau, Text bleibt unberührt', () => {
  assert.equal(
    quoteLong('{"a":576460752303423489,"b":"x: 576460752303423489,","c":12}'),
    '{"a":"576460752303423489","b":"x: 576460752303423489,","c":12}',
  )
})

test('eine Nachricht vom Mailserver über Brevo und die Meldung von Brevo werden eine', async (t) => {
  for (const order of ['zuerst das Protokoll', 'zuerst Brevo']) {
    const { relais, run } = await begin(t, 'brevo', { apiKey: 'geheim' }, brevoRoutes)
    const say = (program: string, message: string, seconds: number) => ({ time: at(seconds), program, priority: 'info', message })
    const log = [
      say('postfix/submission/smtpd', '4XyZ1234567890a: client=unknown[203.0.113.9], sasl_method=PLAIN, sasl_username=emi@example.com', 0),
      say('postfix/cleanup', '4XyZ1234567890a: message-id=<a1@example.com>', 0),
      say('postfix/qmgr', '4XyZ1234567890a: from=<emi@example.com>, size=900, nrcpt=1 (queue active)', 0),
      say(
        'postfix/smtp',
        '4XyZ1234567890a: to=<mia@gmail.com>, relay=smtp-relay.brevo.com[1.179.112.1]:587, delay=0.4, delays=0.1/0/0.2/0.1, dsn=2.0.0, status=sent (250 2.0.0 OK)',
        1,
      ),
      say('postfix/qmgr', '4XyZ1234567890a: removed', 1),
    ]
    if (order === 'zuerst Brevo') await run('events')
    await relais.ctx.postfix.ingest(log)
    if (order === 'zuerst das Protokoll') {
      assert.equal(await relais.ctx.db.value("SELECT status FROM deliveries WHERE rcpt = 'mia@gmail.com'"), 'relayed')
      await run('events')
    }
    const rows = await relais.ctx.db.all<{ source: string; status: string; via: string; login: string }>(
      "SELECT d.source, d.status, d.via, m.login FROM deliveries d JOIN messages m ON m.id = d.message WHERE d.rcpt = 'mia@gmail.com'",
    )
    assert.deepEqual(
      rows.map((row) => ({ ...row })),
      [{ source: 'server', status: 'delivered', via: 'brevo', login: 'emi@example.com' }],
      order,
    )
    assert.equal(await relais.ctx.db.value("SELECT sum(n) FROM stats WHERE status = 'delivered' AND source = 'brevo'"), 1)
  }
})

test('Scaleway TEM: Nachrichten über den Mailserver und direkt aus einer Anwendung stehen nebeneinander', async (t) => {
  const mails = ((scalewayRoutes[`GET /transactional-email/v1alpha1/regions/fr-par/emails`] as { emails: object[] }).emails ?? []).slice(
    0,
    1,
  )
  const direct = { ...mails[0], id: '11111111-0000-4000-8000-000000000009', message_id: '<app@example.com>', mail_from: 'shop@example.com' }
  const bare = {
    ...direct,
    id: '11111111-0000-4000-8000-000000000010',
    message_id: '<neu@example.com>',
    status: 'new',
    last_tries: null,
    flags: null,
  }
  const fake = await fakeService({
    ...scalewayRoutes,
    'GET /transactional-email/v1alpha1/regions/fr-par/emails': {
      emails: [...mails, { ...direct, mail_rcpt: 'lea@gmail.com' }, { ...bare, mail_rcpt: 'emily@gmail.com' }],
    },
  })
  t.after(fake.close)
  const relais = await openRelais()
  t.after(() => relais.close())
  const admin = new Browser(relais)
  await admin.ask('POST', '/api/setup', { code: relais.setupCode, name: 'Emi', password: PASSWORD })
  const say = (program: string, message: string, seconds: number) => ({ time: at(seconds), program, priority: 'info', message })
  await relais.ctx.postfix.ingest([
    say('postfix/submission/smtpd', '4XyZ1234567890b: client=unknown[203.0.113.9], sasl_method=PLAIN, sasl_username=emi@example.com', 0),
    say('postfix/cleanup', '4XyZ1234567890b: message-id=<eigene-kennung@example.com>', 0),
    say('postfix/qmgr', '4XyZ1234567890b: from=<emi@example.com>, size=900, nrcpt=1 (queue active)', 0),
    say(
      'postfix/smtp',
      '4XyZ1234567890b: to=<mia@gmail.com>, relay=smtp.tem.scaleway.com[51.159.99.81]:587, delay=0.4, delays=0.1/0/0.2/0.1, dsn=2.0.0, status=sent (250 2.0.0 OK)',
      1,
    ),
    say('postfix/qmgr', '4XyZ1234567890b: removed', 1),
  ])
  const badges = async () => (await admin.ask('GET', '/api/badges')).body
  assert.deepEqual((await badges()).unconnected, ['scaleway'])

  const config = { projectId: 'p1', secretKey: 'geheim', scope: 'all' }
  const id = await relais.ctx.services.save(null, { type: 'scaleway', name: '', enabled: true, config }, fake.url)
  assert.equal((await relais.ctx.scheduler.trigger(`sending.${id}.events`))?.lastError, null)
  assert.deepEqual((await badges()).unconnected, [])
  const asked = fake.calls.filter((call) => call.path.endsWith('/emails'))
  assert.ok(asked.length > 0 && asked.every((call) => call.query.project_id === undefined))

  const list = async (via: string) =>
    ((await admin.ask('GET', `/api/deliveries?range=24h&via=${via}`)).body.items as { rcpt: string }[]).map((item) => item.rcpt).toSorted()
  assert.deepEqual(await list('scaleway'), ['emily@gmail.com', 'lea@gmail.com', 'mia@gmail.com'])
  assert.deepEqual(await list('scaleway.app'), ['emily@gmail.com', 'lea@gmail.com'])
  assert.deepEqual(await list('scaleway.server'), ['mia@gmail.com'])
  assert.deepEqual(await list('direct'), [])

  const view = (await admin.ask('GET', `/api/sending/${id}?range=24h`)).body as unknown as SendingDetail
  assert.deepEqual({ ...view.passages }, { app: 2, server: 1 })
  const { flow } = (await admin.ask('GET', '/api/overview?range=24h')).body as { flow: { from: string; to: string; value: number }[] }
  assert.deepEqual(flow.map((link) => `${link.from} ${link.to} ${link.value}`).toSorted(), [
    'scaleway.app delivered 2',
    'scaleway.server delivered 1',
  ])
})

test('eine Zustellung an einen Empfänger bei Mailgun gilt nicht als Versand über Mailgun', async (t) => {
  const relais = await openRelais()
  t.after(() => relais.close())
  const admin = new Browser(relais)
  await admin.ask('POST', '/api/setup', { code: relais.setupCode, name: 'Emi', password: PASSWORD })
  const say = (program: string, message: string) => ({ time: at(0), program, priority: 'info', message })
  await relais.ctx.postfix.ingest([
    say('postfix/qmgr', '4XyZ1234567890c: from=<emi@example.com>, size=900, nrcpt=1 (queue active)'),
    say(
      'postfix/smtp',
      '4XyZ1234567890c: to=<mia@example.net>, relay=mxa.mailgun.org[192.0.2.25]:25, delay=0.4, delays=0.1/0/0.2/0.1, dsn=2.0.0, status=sent (250 2.0.0 OK)',
    ),
  ])
  assert.deepEqual((await admin.ask('GET', '/api/badges')).body.unconnected, [])
  const { items } = (await admin.ask('GET', '/api/deliveries?range=24h&via=direct')).body as { items: { rcpt: string }[] }
  assert.deepEqual(
    items.map((item) => item.rcpt),
    ['mia@example.net'],
  )
})

test('ein falscher Schlüssel wird gar nicht erst gespeichert', async (t) => {
  const fake = await fakeService({ 'GET /account': new Response('{"message":"Key not found","code":"unauthorized"}', { status: 401 }) })
  t.after(fake.close)
  const relais = await openRelais()
  t.after(() => relais.close())
  await assert.rejects(
    relais.ctx.services.save(null, { type: 'brevo', name: 'Brevo', enabled: true, config: { apiKey: 'falsch' } }, fake.url),
    /Der Schlüssel stimmt nicht: Key not found/,
  )
  await assert.rejects(relais.ctx.services.save(null, { type: 'brevo', name: 'Brevo', enabled: true, config: {} }), /API-Schlüssel fehlt/)
  assert.deepEqual(relais.ctx.services.items(true), [])
})

test('die bisherige Einstellung für Amazon SES wird zu einem Versanddienst', async (t) => {
  const relais = await openRelais()
  t.after(() => relais.close())
  const { db, vault, services } = relais.ctx
  const old = {
    enabled: true,
    region: 'eu-west-1',
    accessKeyId: 'AKIAEXAMPLE',
    secretAccessKey: vault.seal('geheim'),
    events: 'webhook',
    topics: ['arn:aws:sns:eu-west-1:123456789012:relais'],
    queueUrl: '',
    hookPath: '/hooks/ses/alter-weg',
  }
  await db.run('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)', ['ses', JSON.stringify(old), 1])
  await services.load()
  const [service] = services.active('ses')
  assert.deepEqual(
    [service!.hook, service!.config.secretAccessKey, service!.config.region, service!.config.topics],
    ['alter-weg', 'geheim', 'eu-west-1', 'arn:aws:sns:eu-west-1:123456789012:relais'],
  )
  assert.equal(services.expects('ses'), true)
  await services.load()
  assert.equal(services.active('ses').length, 1)
  assert.equal(await db.value("SELECT count(*) FROM settings WHERE key = 'ses'"), 0)
})
