import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { totpCode } from '../server/lib/crypto.ts'
import { Browser, HOST, openRelais, PASSWORD, readPostfixFixture } from './helpers.ts'

async function start(t: TestContext, env: NodeJS.ProcessEnv = {}) {
  const relais = await openRelais(env)
  t.after(() => relais.close())
  const admin = new Browser(relais)
  await admin.ask('POST', '/api/setup', { code: relais.setupCode, name: 'Emi', password: PASSWORD })
  return { relais, admin }
}

test('die Einrichtung braucht den Code aus dem Protokoll und geht nur einmal', async (t) => {
  const relais = await openRelais()
  t.after(() => relais.close())
  const browser = new Browser(relais)
  assert.equal((await browser.ask('GET', '/api/session')).body.state, 'setup')
  assert.equal((await browser.ask('POST', '/api/setup', { code: 'FALSCH12', name: 'Emi', password: PASSWORD })).status, 400)
  assert.equal((await browser.ask('POST', '/api/setup', { code: relais.setupCode, name: 'Emi', password: 'kurz' })).status, 400)
  const done = await browser.ask('POST', '/api/setup', { code: relais.setupCode.toLowerCase(), name: 'Emi', password: PASSWORD })
  assert.equal(done.status, 200)
  assert.match(done.header!, /HttpOnly/)
  assert.match(done.header!, /SameSite=Strict/)
  assert.equal((await browser.ask('GET', '/api/session')).body.user.role, 'admin')
  assert.equal(
    (await new Browser(relais).ask('POST', '/api/setup', { code: relais.setupCode, name: 'Mia', password: PASSWORD })).status,
    400,
  )
})

test('ohne Anmeldung gibt es keine Daten', async (t) => {
  const { relais } = await start(t)
  const stranger = new Browser(relais)
  for (const path of ['overview', 'deliveries', 'deliveries.csv', 'messages/1', 'queue', 'settings', 'logs', 'stream', 'incidents']) {
    assert.equal((await stranger.ask('GET', `/api/${path}`)).status, 401, path)
  }
  assert.equal((await stranger.ask('GET', '/metrics')).status, 401)
  assert.equal((await stranger.ask('GET', '/healthz')).status, 200)
})

test('nach fünf falschen Passwörtern ist Pause', async (t) => {
  const { relais } = await start(t)
  const stranger = new Browser(relais)
  for (let attempt = 0; attempt < 5; attempt++) assert.match((await stranger.login('Emi', 'falsch')).body.error, /stimmt nicht/)
  assert.match((await stranger.login('Emi')).body.error, /Zu viele Versuche/)
})

test('Lesezugänge sehen alles, ändern aber nur ihr eigenes Konto', async (t) => {
  const { relais, admin } = await start(t)
  assert.equal((await admin.ask('POST', '/api/users', { name: 'Mia', password: PASSWORD, role: 'viewer' })).status, 200)
  assert.equal((await admin.ask('POST', '/api/users', { name: 'mia', password: PASSWORD, role: 'viewer' })).status, 400)
  const viewer = new Browser(relais)
  assert.equal((await viewer.login('Mia')).status, 200)
  assert.equal((await viewer.ask('GET', '/api/overview')).status, 200)
  assert.equal((await viewer.ask('GET', '/api/settings')).status, 403)
  for (const [method, path, body] of [
    ['POST', 'queue/action', { action: 'flush' }],
    ['POST', 'bounces/ack', { all: true }],
    ['PUT', 'settings/mailcow', { url: 'https://example.net' }],
    ['POST', 'users', { name: 'Lea', password: PASSWORD, role: 'admin' }],
    ['PUT', 'users/2', { role: 'admin' }],
    ['POST', 'tokens', { name: 'x' }],
    ['POST', 'test/server', {}],
  ] as const) {
    assert.equal((await viewer.ask(method, `/api/${path}`, body)).status, 403, path)
  }
  assert.equal((await viewer.ask('POST', '/api/account/password', { current: PASSWORD, next: 'ein-neues-passwort' })).status, 200)
  assert.equal((await viewer.ask('POST', '/api/logout')).status, 200)
  assert.equal((await viewer.ask('GET', '/api/overview')).status, 401)
})

test('der letzte Admin lässt sich weder löschen noch herabstufen', async (t) => {
  const { admin } = await start(t)
  assert.equal((await admin.ask('PUT', '/api/users/1', { role: 'viewer' })).status, 400)
  assert.equal((await admin.ask('DELETE', '/api/users/1')).status, 400)
  await admin.ask('POST', '/api/users', { name: 'Lea', password: PASSWORD, role: 'admin' })
  assert.equal((await admin.ask('DELETE', '/api/users/1')).status, 200)
  assert.equal((await admin.ask('GET', '/api/overview')).status, 401)
})

test('ein neues Passwort beendet alle anderen Sitzungen', async (t) => {
  const { relais, admin } = await start(t)
  const phone = new Browser(relais)
  await phone.login('Emi')
  assert.equal((await phone.ask('GET', '/api/overview')).status, 200)
  await admin.ask('POST', '/api/account/password', { current: PASSWORD, next: 'ein-neues-passwort' })
  assert.equal((await phone.ask('GET', '/api/overview')).status, 401)
  assert.equal((await admin.ask('GET', '/api/overview')).status, 200)
})

test('mit Zwei-Faktor-Schutz reicht das Passwort nicht', async (t) => {
  const { relais, admin } = await start(t)
  const { secret } = (await admin.ask('POST', '/api/account/totp')).body
  const step = Math.floor(Date.now() / 30_000)
  assert.equal((await admin.ask('PUT', '/api/account/totp', { code: '000000' })).status, 400)
  assert.equal((await admin.ask('PUT', '/api/account/totp', { code: totpCode(secret, step) })).status, 200)
  const phone = new Browser(relais)
  const first = await phone.login('Emi')
  assert.deepEqual([first.status, first.body.needsCode, first.cookie], [200, true, null])
  assert.equal((await phone.login('Emi', PASSWORD, totpCode(secret, step))).status, 401)
  assert.equal((await phone.login('Emi', PASSWORD, totpCode(secret, step + 1))).status, 200)
})

test('Tokens dürfen lesen und nichts ändern', async (t) => {
  const { relais, admin } = await start(t)
  const { token } = (await admin.ask('POST', '/api/tokens', { name: 'Grafana' })).body
  const script = new Browser(relais)
  const headers = { authorization: `Bearer ${token}` }
  assert.equal((await script.ask('GET', '/api/overview', undefined, headers)).status, 200)
  assert.match((await script.ask('GET', '/metrics', undefined, headers)).body.text, /^# HELP relais_/m)
  for (const path of ['queue/action', 'account/password', 'account/totp', 'logout']) {
    assert.equal((await script.ask('POST', `/api/${path}`, { action: 'flush' }, headers)).status, 403, path)
  }
  assert.equal((await admin.ask('DELETE', '/api/tokens/1')).status, 200)
  assert.equal((await script.ask('GET', '/api/overview', undefined, headers)).status, 401)
  assert.ok(!JSON.stringify((await admin.ask('GET', '/api/settings')).body).includes(token))
})

test('Schreibzugriffe von fremden Seiten werden abgewiesen', async (t) => {
  const { admin } = await start(t)
  const write = (headers: Record<string, string>) => admin.ask('POST', '/api/bounces/ack', { all: true }, headers)
  assert.equal((await write({ 'sec-fetch-site': 'cross-site' })).status, 403)
  assert.equal((await write({ 'sec-fetch-site': 'same-site' })).status, 403)
  assert.equal((await write({ origin: 'https://example.net' })).status, 403)
  assert.equal((await write({ origin: 'null' })).status, 403)
  assert.equal((await write({ origin: `https://${HOST}` })).status, 200)
  assert.equal((await write({ 'sec-fetch-site': 'same-origin' })).status, 200)
})

test('hinter einem Proxy mit HTTPS wird das Cookie als sicher markiert', async (t) => {
  const { relais } = await start(t, { TRUST_PROXY: 'true' })
  const browser = new Browser(relais)
  const reply = await browser.ask('POST', '/api/login', { name: 'Emi', password: PASSWORD }, { 'x-forwarded-proto': 'https' })
  assert.match(reply.header!, /Secure/)
})

test('gespeicherte Geheimnisse verlassen den Server nicht und bleiben beim Bearbeiten erhalten', async (t) => {
  const { relais, admin } = await start(t)
  await admin.ask('PUT', '/api/settings/rspamd', { url: 'http://127.0.0.1:1', password: 'streng-geheim' })
  const seen = await admin.ask('PUT', '/api/settings/rspamd', { url: 'http://127.0.0.1:2' })
  assert.deepEqual(seen.body.rspamd, { url: 'http://127.0.0.1:2', password: { set: true }, insecure: false })
  assert.equal(relais.ctx.settings.get('rspamd').password, 'streng-geheim')
  assert.ok(!(await relais.ctx.db.value<string>("SELECT value FROM settings WHERE key = 'rspamd'"))!.includes('streng-geheim'))
  assert.equal((await admin.ask('PUT', '/api/settings/rspamd', { url: 'ftp://example.net' })).status, 400)
  assert.equal((await admin.ask('PUT', '/api/settings/__proto__', {})).status, 404)
})

test('der SES-Eingang nimmt nur signierte Nachrichten an der geheimen Adresse an', async (t) => {
  const { relais, admin } = await start(t)
  const { services } = relais.ctx
  const config = { region: 'eu-central-1', accessKeyId: 'AKIAEXAMPLE', secretAccessKey: 'geheim' }
  const { id, hook } = await services.add({ type: 'ses', name: 'Amazon SES', enabled: true, config: { ...config, events: 'none' } })
  const stranger = new Browser(relais)
  assert.equal((await stranger.ask('POST', `/hooks/ses/${hook}`, {})).status, 404)
  await services.remove(id)
  const service = await services.add({ type: 'ses', name: 'Amazon SES', enabled: true, config: { ...config, events: 'webhook' } })
  const path = `/hooks/ses/${service.hook}`
  assert.equal((await stranger.ask('POST', '/hooks/ses/geraten', {})).status, 404)
  assert.equal((await stranger.ask('POST', `/hooks/brevo/${service.hook}`, {})).status, 404)
  assert.equal((await stranger.ask('POST', path, { Type: 'Notification' })).status, 403)
  await admin.ask('PUT', '/api/settings/general', { publicUrl: 'https://relais.example.com/' })
  const shown = (await admin.ask('GET', `/api/sending/${service.id}`)).body.item
  assert.equal(shown.hook, `https://relais.example.com${path}`)
  assert.deepEqual(shown.config.secretAccessKey, { set: true })
  await admin.ask('POST', '/api/users', { name: 'Mia', password: PASSWORD, role: 'viewer' })
  await stranger.login('Mia')
  assert.equal((await stranger.ask('GET', `/api/sending/${service.id}`)).body.item.hook, null)
  assert.equal((await stranger.ask('DELETE', `/api/sending/${service.id}`)).status, 403)
})

test('die Liste blättert lückenlos und ohne Doppelte', async (t) => {
  const { relais, admin } = await start(t)
  const newest = Math.max(...readPostfixFixture().map((line) => line.time))
  const shift = Date.now() - newest - 1000
  await relais.ctx.postfix.ingest(readPostfixFixture().map((line) => ({ ...line, time: line.time + shift })))
  const all = (await admin.ask('GET', '/api/deliveries?range=24h&limit=1000')).body.items as { id: number }[]
  const paged: number[] = []
  let cursor = ''
  do {
    const page = (await admin.ask('GET', `/api/deliveries?range=24h&limit=4&cursor=${cursor}`)).body
    paged.push(...(page.items as { id: number }[]).map((item) => item.id))
    cursor = page.next ?? ''
  } while (cursor)
  assert.ok(all.length > 15)
  assert.deepEqual(
    paged,
    all.map((item) => item.id),
  )
})

test('die Suche nimmt Sonderzeichen wörtlich', async (t) => {
  const { relais, admin } = await start(t)
  const now = Date.now()
  const id = await relais.ctx.ledger.createMessage({
    source: 'server',
    direction: 'out',
    status: 'delivered',
    first_at: now,
    sender: 'emi@example.com',
    subject: '=HYPERLINK("https://example.net";"100% sicher")',
  })
  await relais.ctx.ledger.createDelivery({
    message: id,
    rcpt: 'mia_test@example.net',
    source: 'server',
    direction: 'out',
    status: 'delivered',
    provider: 'other',
    first_at: now,
  })
  const find = async (q: string) => (await admin.ask('GET', `/api/deliveries?q=${encodeURIComponent(q)}`)).body.items.length
  assert.deepEqual(
    [await find('100%'), await find('mia_test'), await find('miaxtest'), await find('%'), await find("' OR 1=1 --")],
    [1, 1, 0, 1, 0],
  )
  const table = (await admin.ask('GET', '/api/deliveries.csv')).body.text as string
  assert.ok(!/(^|;|,)"?=HYPERLINK/m.test(table))
})

test('Änderungen stehen mit Namen im Verlauf', async (t) => {
  const { admin } = await start(t)
  await admin.ask('PUT', '/api/settings/checks', { blocklists: false })
  await admin.ask('POST', '/api/users', { name: 'Lea', password: PASSWORD, role: 'viewer' })
  await admin.ask('DELETE', '/api/users/2')
  const { audit } = (await admin.ask('GET', '/api/settings')).body
  assert.deepEqual(
    (audit as { actor: string; action: string; detail: string }[]).slice(0, 3).map((entry) => [entry.actor, entry.action, entry.detail]),
    [
      ['Emi', 'Zugang gelöscht', 'Lea'],
      ['Emi', 'Zugang angelegt', 'Lea'],
      ['Emi', 'Einstellungen geändert', 'DNS und Blocklisten'],
    ],
  )
})
