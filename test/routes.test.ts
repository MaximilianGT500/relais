import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Hono } from 'hono'
import { presetFor, presetIdFor, ROUTE_PRESETS, routeTitle, serviceOfHost, sesHost, sesRegionOf } from '../shared/routes.ts'
import type { ServiceDomain } from '../shared/types.ts'
import { nextSelector, parseRelay, readRelayTest } from '../server/mail/mailcow.ts'
import { smtpPassword } from '../server/services/aws.ts'
import { serveFake } from './fakes/dns.ts'
import { Browser, openRelais, PASSWORD } from './helpers.ts'

test('das SMTP-Passwort für Amazon SES entsteht aus dem geheimen Schlüssel', () => {
  assert.equal(smtpPassword('some+secret+key', 'eu-central-1'), 'BMXhUYlu5Z3gSXVQORxlVa7XPaz91aGWdfHxvkOZdWZ2')
  assert.notEqual(smtpPassword('some+secret+key', 'eu-west-1'), smtpPassword('some+secret+key', 'eu-central-1'))
})

test('Versandwege werden am Server erkannt', () => {
  assert.equal(presetIdFor('email-smtp.eu-central-1.amazonaws.com'), 'ses')
  assert.equal(sesRegionOf(sesHost('eu-west-3')), 'eu-west-3')
  assert.equal(sesRegionOf('smtp.example.com'), null)
  assert.equal(presetFor('smtp.eu.mailgun.org')?.title, ROUTE_PRESETS.mailgun.title)
  assert.equal(routeTitle('smtp.example.com'), 'smtp.example.com')
  assert.deepEqual(parseRelay('[smtp.example.com]:2587'), { host: 'smtp.example.com', port: 2587 })
  assert.deepEqual(parseRelay('smtp.example.com'), { host: 'smtp.example.com', port: 25 })
  assert.deepEqual(parseRelay('[2001:db8::1]:587'), { host: '2001:db8::1', port: 587 })
})

test('jeder angebotene Server gehört zu seinem Versanddienst', () => {
  for (const [id, { hosts }] of Object.entries(ROUTE_PRESETS)) for (const { host } of hosts) assert.equal(serviceOfHost(host), id, host)
  const others = {
    'email-smtp.eu-central-1.amazonaws.com': 'ses',
    'email-smtp-fips.us-east-1.amazonaws.com': 'ses',
    'vpce-0a1b.email-smtp.eu-central-1.vpce.amazonaws.com': 'ses',
    'SMTP.EU.MAILGUN.ORG': 'mailgun',
    'in.mailjet.com': 'mailjet',
    'smtp-relay.sendinblue.com': 'brevo',
    'smtp.eu.sendgrid.net': 'sendgrid',
    'smtp-broadcasts.postmarkapp.com': 'postmark',
    'mail-eu.smtp2go.com': 'smtp2go',
    'smtp.tem.scw.cloud': 'scaleway',
  }
  for (const [host, service] of Object.entries(others)) assert.equal(serviceOfHost(host), service, host)
})

test('Server, die nur E-Mails annehmen, zählen nicht als Versanddienst', () => {
  const inbound = [
    'inbound-smtp.eu-west-1.amazonaws.com',
    'ec2-192-0-2-1.eu-central-1.compute.amazonaws.com',
    'feedback-smtp.eu-central-1.amazonses.com',
    'mxa.mailgun.org',
    'mxb.eu.mailgun.org',
    'parse.mailjet.com',
    'inbound1.sendinblue.com',
    'mx.sendgrid.net',
    'inbound.postmarkapp.com',
    'inbound.mailersend.net',
    'rx1.sparkpostmail.com',
    'rx1.eu.sparkpostmail.com',
    'blackhole.tem.scaleway.com',
  ]
  assert.deepEqual(
    inbound.filter((host) => serviceOfHost(host) !== null),
    [],
  )
})

test('der neue DKIM-Selektor zählt hoch', () => {
  assert.deepEqual([null, 'dkim', 'dkim2', 'dkim9', '2024'].map(nextSelector), ['dkim', 'dkim2', 'dkim3', 'dkim10', '2025'])
})

const OPENING = [
  'Connection: opening to 127.0.0.1:2587, timeout=15, options=array (',
  "&nbsp;&nbsp;&nbsp;&nbsp;↪  'ssl' =&gt;",
  '&nbsp;&nbsp;&nbsp;&nbsp;↪  ),',
  ')',
]
const LOGIN = [
  'Connection: opened',
  'SERVER -&gt; CLIENT: 220 email-smtp.eu-central-1.amazonaws.com ESMTP',
  'CLIENT -&gt; SERVER: [credentials hidden]',
  'SERVER -&gt; CLIENT: 334 VXNlcm5hbWU6',
  'CLIENT -&gt; SERVER: [credentials hidden]',
]
const pageOf = (...lines: string[]) => lines.map((line) => `<span style="x">${line}</span><br>`).join('')

test('die Testausgabe von Mailcow wird gelesen, ohne Zugangsdaten zu zeigen', () => {
  const sent = ['CLIENT -&gt; SERVER: DATA', 'SERVER -&gt; CLIENT: 354 los', 'CLIENT -&gt; SERVER: .']
  const good = readRelayTest(
    pageOf(
      ...OPENING,
      ...LOGIN,
      'CLIENT -&gt; SERVER: AUTH PLAIN AGdlaGVpbQ==',
      'SERVER -&gt; CLIENT: 235 ok',
      ...sent,
      'SERVER -&gt; CLIENT: 250 Ok 0107',
      'SERVER -&gt; CLIENT: 221 Bye',
    ),
  )
  assert.deepEqual([good.ok, good.answer], [true, '250 Ok 0107'])
  assert.deepEqual(good.dialog.slice(0, 4), [
    'Connection: opening to 127.0.0.1:2587',
    'Connection: opened',
    'SERVER -> CLIENT: 220 email-smtp.eu-central-1.amazonaws.com ESMTP',
    'CLIENT -> SERVER: (Zugangsdaten)',
  ])
  assert.equal(good.dialog.filter((line) => line.includes('Zugangsdaten')).length, 1)
  assert.ok(!good.dialog.join().includes('AGdlaGVpbQ'))

  const unverified = readRelayTest(
    pageOf(
      ...LOGIN,
      'SERVER -&gt; CLIENT: 235 ok',
      ...sent,
      'SERVER -&gt; CLIENT: 554 Message rejected: Email address is not verified.',
      '↪ SMTP ERROR: DATA END command failed: 554 Message rejected: Email address is not verified.',
      '↪ SMTP Error: data not accepted.',
      'SERVER -&gt; CLIENT: 221 Bye',
    ),
  )
  assert.deepEqual([unverified.ok, unverified.answer], [false, '554 Message rejected: Email address is not verified.'])
  assert.match(unverified.cause!, /nicht bestätigt/)
})

test('ein gescheiterter Verbindungstest nennt die Ursache', () => {
  const refused = readRelayTest(
    pageOf(
      ...LOGIN,
      'SERVER -&gt; CLIENT: 535-5.7.8 Falsch',
      '&nbsp;&nbsp;↪ 535 5.7.8 https://support.example.com',
      '↪ SMTP ERROR: Password command failed: 535-5.7.8 Falsch',
      '↪ SMTP connect() failed. https://github.com/PHPMailer/PHPMailer/wiki/Troubleshooting',
    ),
  )
  assert.deepEqual(
    [refused.cause, refused.answer],
    ['Benutzer oder Passwort stimmen nicht', '535 5.7.8 Falsch 5.7.8 https://support.example.com'],
  )
  const closed = readRelayTest(
    pageOf(
      ...OPENING,
      '↪ Connection failed. Error #2: stream_socket_client(): Unable to connect to 127.0.0.1:25 (Connection refused) [/web/inc/lib/vendor/SMTP.php line 421]',
      '↪ SMTP ERROR: Failed to connect to server: Connection refused (111)',
      '↪ SMTP connect() failed. https://github.com/PHPMailer/PHPMailer/wiki/Troubleshooting',
    ),
  )
  assert.deepEqual(
    [closed.ok, closed.cause, closed.answer],
    [false, 'Der Server nimmt auf diesem Port keine Verbindung an', 'Connection refused (111)'],
  )
  assert.ok(!closed.dialog.join().includes('.php line'))
  assert.match(readRelayTest('').cause!, /Lese-Schreib-Zugriff/)
})

test('Domains lassen sich bei Amazon SES anlegen und mit MAIL FROM versehen', async (t) => {
  const identities = new Map<string, { mailFrom: string }>()
  const asked: string[] = []
  const api = new Hono()
  api.use(async (c, next) => {
    asked.push(`${c.req.method} ${c.req.path}`)
    await next()
  })
  api.post('/v2/email/identities', async (c) => {
    const input = (await c.req.json()) as { EmailIdentity: string; DkimSigningAttributes?: { NextSigningKeyLength?: string } }
    if (identities.has(input.EmailIdentity)) return c.json({ message: 'exists' }, 400, { 'x-amzn-errortype': 'AlreadyExistsException' })
    assert.equal(input.DkimSigningAttributes?.NextSigningKeyLength, 'RSA_2048_BIT')
    identities.set(input.EmailIdentity, { mailFrom: '' })
    return c.json({ IdentityType: 'DOMAIN', VerifiedForSendingStatus: false })
  })
  api.put('/v2/email/identities/:name/mail-from', async (c) => {
    const input = (await c.req.json()) as { MailFromDomain?: string }
    identities.get(c.req.param('name'))!.mailFrom = input.MailFromDomain ?? ''
    return c.json({})
  })
  const list = () => ({ EmailIdentities: [...identities.keys()].map((name) => ({ IdentityName: name, IdentityType: 'DOMAIN' })) })
  api.post('/v2/email/list-identities', (c) => c.json(list()))
  api.get('/v2/email/identities/:name', (c) => {
    const { mailFrom } = identities.get(c.req.param('name'))!
    return c.json({
      IdentityType: 'DOMAIN',
      VerifiedForSendingStatus: false,
      VerificationStatus: 'PENDING',
      DkimAttributes: { SigningEnabled: true, Status: 'PENDING', Tokens: ['a', 'b', 'c'], SigningAttributesOrigin: 'AWS_SES' },
      MailFromAttributes: mailFrom
        ? { MailFromDomain: mailFrom, MailFromDomainStatus: 'PENDING', BehaviorOnMxFailure: 'USE_DEFAULT_VALUE' }
        : {},
    })
  })
  api.post('/v2/email/list-configuration-sets', (c) => c.json({ ConfigurationSets: [] }))
  const { url, close } = await serveFake(api)
  t.after(close)
  const relais = await openRelais()
  t.after(() => relais.close())
  const { ctx } = relais
  const admin = new Browser(relais)
  await admin.ask('POST', '/api/setup', { code: relais.setupCode, name: 'Emi', password: PASSWORD })
  const service = await ctx.services.add({
    type: 'ses',
    name: 'Amazon SES',
    enabled: true,
    config: { region: 'eu-central-1', accessKeyId: 'AKIA', secretAccessKey: 'geheim', events: 'none', endpoint: url },
  })
  const path = `/api/sending/${service.id}/domains`
  await ctx.settings.update('checks', { domains: ['example.com'], hostname: 'mail.example.com' })

  const wrong = await admin.ask('POST', path, { domain: 'example.com', returnPath: 'bounce.example.org' })
  assert.match(wrong.body.error, /Subdomain von example\.com/)
  assert.equal(identities.size, 0)
  const created = await admin.ask('POST', path, { domain: 'Example.com', returnPath: 'bounce.example.com' })
  assert.equal(created.status, 200, JSON.stringify(created.body))
  const [found] = ctx.snapshots.data<ServiceDomain[]>(ctx.services.key(service.id, 'domains'))!
  assert.deepEqual(
    [found!.name, found!.state, found!.returnPath, found!.records.length],
    ['example.com', 'pending', 'bounce.example.com', 5],
  )
  assert.match((await admin.ask('POST', path, { domain: 'example.com' })).body.error, /gibt es in Amazon SES schon/)

  const { body } = await admin.ask('GET', '/api/domains')
  const checks = Object.fromEntries(body.domains[0].checks.map((check: { id: string }) => [check.id, check]))
  assert.deepEqual(
    checks.dkim.records.map((record: { type: string; name: string; want: string }) => [record.type, record.name, record.want]),
    ['a', 'b', 'c'].map((token) => ['CNAME', `${token}._domainkey.example.com`, `${token}.dkim.amazonses.com`]),
  )
  assert.deepEqual([checks.service.title, checks.service.state], ['Amazon SES', 'warn'])
  assert.deepEqual(
    checks.service.records.map((record: { type: string; name: string; want: string }) => [record.type, record.name, record.want]),
    [
      ['MX', 'bounce.example.com', '10 feedback-smtp.eu-central-1.amazonses.com'],
      ['TXT', 'bounce.example.com', 'v=spf1 include:amazonses.com ~all'],
    ],
  )

  assert.equal((await admin.ask('PUT', `${path}/example.com`, { returnPath: null })).status, 200)
  assert.equal(identities.get('example.com')!.mailFrom, '')
  assert.ok(asked.includes('PUT /v2/email/identities/example.com/mail-from'))
})
