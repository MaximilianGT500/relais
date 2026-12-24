import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { Hono } from 'hono'
import type { RecordEdit } from '../shared/records.ts'
import type { DomainCheck, MailAlias, Mailbox, MailRoute } from '../shared/types.ts'
import { cloudflareApi, hetznerApi, ZoneStore } from '../server/demo/dns.ts'
import { createKey, DemoMailcow } from '../server/demo/mailcow.ts'
import type { DemoMailbox } from '../server/demo/world.ts'
import { checkDomains, waitingDomains } from '../server/sources/jobs-checks.ts'
import { refreshDirectory } from '../server/mail/directory.ts'
import { DnsProblem, type NetworkTools, type RecordMap, type RecordType } from '../server/sources/network.ts'
import { serveFake } from './fakes/dns.ts'
import { Browser, FakeNetwork, openRelais, PASSWORD } from './helpers.ts'

const HOSTNAME = 'mail.example.com'
const GB = 1024 ** 3

class ZoneNetwork extends FakeNetwork implements NetworkTools {
  readonly #stores: ZoneStore[]
  cached: Record<string, unknown[]> = {}

  constructor(stores: ZoneStore[]) {
    super()
    this.#stores = stores
  }

  override async lookup<T extends RecordType>(type: T, name: string): Promise<RecordMap[T][]> {
    const old = this.cached[`${type} ${name}`]
    if (old) return old as RecordMap[T][]
    if (/^ns\d\./.test(name)) return (type === 'A' ? ['192.0.2.53'] : []) as RecordMap[T][]
    for (const store of this.#stores) {
      const found = store.answers(type, name)
      if (found) return found
    }
    return super.lookup(type, name)
  }

  override async ask<T extends RecordType>(server: string, type: T, name: string): Promise<RecordMap[T][]> {
    if (server === '192.0.2.99') return Promise.reject(new DnsProblem('ETIMEOUT'))
    for (const store of this.#stores) {
      const found = store.answers(type, name)
      if (found) return Promise.resolve(found)
    }
    return Promise.resolve([])
  }
}

const box = (address: string, name: string): DemoMailbox => ({
  address,
  name,
  quota: 5 * GB,
  fill: 0.2,
  messages: 10,
  sends: 1,
  receives: 1,
})

async function start(t: TestContext) {
  const cloudflare = new ZoneStore()
  cloudflare.add(
    'example.com',
    ['ns1.cloud.example', 'ns2.cloud.example'],
    [
      ['A', 'mail', '203.0.113.25', 1],
      ['MX', '@', `10 ${HOSTNAME}`, 1],
      ['TXT', '@', 'v=spf1 mx -all', 1],
      ['TXT', '@', 'andere-pruefung=1', 1],
    ],
  )
  const hetzner = new ZoneStore()
  hetzner.add(
    'example.org',
    ['ns1.hz.example', 'ns2.hz.example'],
    [
      ['MX', '@', `10 ${HOSTNAME}`],
      ['TXT', '@', 'v=spf1 mx -all'],
    ],
  )
  const moved = new ZoneStore()
  moved.add('example.net', ['ns1.neu.example'], [['MX', '@', `10 ${HOSTNAME}`]])
  const mailcow = new DemoMailcow(
    'schluessel',
    { 'example.com': createKey(1024) },
    ['example.com', 'example.org', 'example.net'],
    [box('emi@example.com', 'Emi'), box('mia@example.com', 'Mia'), box('lea@example.org', 'Lea')],
  )
  const root = new Hono()
  let failNext = 0
  root.use('/hz/*', async (c, next) => {
    if (c.req.method !== 'GET' && failNext > 0 && --failNext === 0)
      return c.json({ error: { code: 'service_error', message: 'kaputt' } }, 500)
    await next()
  })
  root.route('/api/v1', mailcow.api())
  root.get('/inc/ajax/transport_check.php', (c) =>
    c.html(mailcow.testPage(Number(c.req.query('transport_id')), c.req.query('mail_from')!, c.req.query('mail_rcpt')!)),
  )
  root.route('/cf', cloudflareApi(cloudflare, 'cf'))
  root.route('/hz', hetznerApi(hetzner, 'hz'))
  const { url, close } = await serveFake(root)
  t.after(close)
  const network = new ZoneNetwork([moved, cloudflare, hetzner])
  const relais = await openRelais({}, network)
  t.after(() => relais.close())
  const { ctx } = relais
  await ctx.settings.update('mailcow', { url, apiKey: 'schluessel' })
  await ctx.settings.update('checks', { hostname: HOSTNAME })
  const admin = new Browser(relais)
  await admin.ask('POST', '/api/setup', { code: relais.setupCode, name: 'Emi', password: PASSWORD })
  await refreshDirectory(ctx)
  const connect = async () => {
    await ctx.dns.save(null, { provider: 'cloudflare', name: '', config: { token: 'cf' } }, `${url}/cf`)
    await ctx.dns.save(null, { provider: 'hetzner', name: 'Mein Hetzner', config: { token: 'hz' } }, `${url}/hz`)
    await checkDomains(ctx)
  }
  const failWrite = (count: number) => {
    failNext = count
  }
  return { relais, ctx, admin, mailcow, cloudflare, hetzner, moved, network, url, connect, failWrite }
}

type Setup = Awaited<ReturnType<typeof start>>

const checksOf = async ({ admin }: Setup, domain: string): Promise<Record<string, DomainCheck>> => {
  const { body } = await admin.ask('GET', '/api/domains')
  const report = body.domains.find((entry: { domain: string }) => entry.domain === domain)
  return Object.fromEntries(report.checks.map((check: DomainCheck) => [check.id, check]))
}

const expectOf = (previews: { changes: { type: string; name: string; before: string[] }[] }[]) =>
  Object.fromEntries(previews.flatMap((preview) => preview.changes).map((change) => [`${change.type} ${change.name}`, change.before]))

test('DNS-Anbieter: Zugangsdaten werden geprüft, verschlüsselt und nie ausgegeben', async (t) => {
  const setup = await start(t)
  const { admin, ctx, url } = setup
  await assert.rejects(ctx.dns.save(null, { provider: 'cloudflare', name: '', config: { token: 'falsch' } }, `${url}/cf`), /Cloudflare/)
  const denied = await admin.ask('POST', '/api/dns/accounts', { provider: 'gibtsnicht', name: '', config: {} })
  assert.equal(denied.status, 400)
  const empty = await admin.ask('POST', '/api/dns/accounts', { provider: 'cloudflare', name: '', config: { token: '' } })
  assert.match(empty.body.error, /fehlt/)
  await setup.connect()
  const { body } = await admin.ask('GET', '/api/dns/accounts')
  assert.deepEqual(
    body.accounts.map((account: Record<string, unknown>) => [account.name, account.config, account.zones]),
    [
      ['Cloudflare', { token: { set: true } }, ['example.com']],
      ['Mein Hetzner', { token: { set: true } }, ['example.org']],
    ],
  )
  const stored = (await ctx.db.value<string>('SELECT config FROM dns_accounts WHERE id = 1'))!
  assert.ok(!stored.includes('cf"'))
  const renamed = await admin.ask('PUT', '/api/dns/accounts/2', { provider: 'hetzner', name: 'Hetzner', config: { token: '' } })
  assert.equal(renamed.status, 200)
  assert.equal(renamed.body.name, 'Hetzner')
  assert.equal((await admin.ask('DELETE', '/api/dns/accounts/2')).status, 200)
  assert.equal((await admin.ask('DELETE', '/api/dns/accounts/2')).status, 404)
})

test('fehlende Einträge werden vorgeschlagen, angezeigt, eingetragen und danach als richtig erkannt', async (t) => {
  const setup = await start(t)
  await setup.connect()
  const { admin, cloudflare } = setup
  const before = await checksOf(setup, 'example.com')
  assert.equal(before.dkim!.state, 'fail')
  assert.equal(before.dmarc!.state, 'fail')
  const edits = [before.dkim!, before.dmarc!].flatMap((check) => check.records.flatMap((record) => record.edits))
  const { body } = await admin.ask('POST', '/api/dns/preview', { edits })
  assert.equal(body.previews.length, 1)
  assert.deepEqual(
    body.previews[0].changes.map((change: { name: string; before: string[] }) => [change.name, change.before]),
    [
      ['dkim._domainkey.example.com', []],
      ['_dmarc.example.com', []],
    ],
  )
  const done = await admin.ask('POST', '/api/dns/apply', { edits, expect: expectOf(body.previews) })
  assert.deepEqual([done.status, done.body.changes], [200, 2])
  const after = await checksOf(setup, 'example.com')
  assert.equal(after.dkim!.setup, 'dkim_replace')
  assert.equal(after.dkim!.records[0]!.state, 'ok')
  assert.equal(after.dmarc!.state, 'ok')
  assert.equal(cloudflare.zones[0]!.records.filter((record) => record.type === 'TXT').length, 4)
  const { edits: history } = (await admin.ask('GET', '/api/domains')).body
  assert.deepEqual([history[0].actor, history[0].name, history[0].before], ['Emi', '_dmarc.example.com', []])
  assert.match(JSON.stringify((await admin.ask('GET', '/api/settings')).body), /DNS-Eintrag angelegt/)
})

test('hat sich die Zone inzwischen geändert, wird nichts geschrieben', async (t) => {
  const setup = await start(t)
  await setup.connect()
  const { admin, cloudflare } = setup
  const edits: RecordEdit[] = [
    { type: 'TXT', name: 'example.com', remove: { prefix: 'v=spf1' }, add: ['v=spf1 mx a:mail.example.com -all'] },
  ]
  const { body } = await admin.ask('POST', '/api/dns/preview', { edits })
  cloudflare.zones[0]!.records.push({ id: '9', type: 'TXT', name: 'example.com', value: 'neu=1', ttl: 1, proxied: false })
  const refused = await admin.ask('POST', '/api/dns/apply', { edits, expect: expectOf(body.previews) })
  assert.equal(refused.status, 409)
  assert.deepEqual(refused.body.previews[0].changes[0].before.toSorted(), ['andere-pruefung=1', 'neu=1', 'v=spf1 mx -all'])
  assert.ok(cloudflare.zones[0]!.records.some((record) => record.value === 'v=spf1 mx -all'))
  const again = await admin.ask('POST', '/api/dns/apply', { edits, expect: expectOf(refused.body.previews) })
  assert.equal(again.status, 200)
  assert.deepEqual(
    cloudflare.zones[0]!.records.filter((record) => record.name === 'example.com' && record.type === 'TXT')
      .map((record) => record.value)
      .toSorted(),
    ['andere-pruefung=1', 'neu=1', 'v=spf1 mx a:mail.example.com -all'],
  )
})

test('bricht der Anbieter mittendrin ab, steht danach der alte Stand', async (t) => {
  const setup = await start(t)
  await setup.connect()
  const { admin, hetzner } = setup
  const edits: RecordEdit[] = [
    { type: 'TXT', name: 'example.org', remove: { prefix: 'v=spf1' }, add: ['v=spf1 a:mail.example.com -all'] },
    { type: 'TXT', name: '_dmarc.example.org', remove: { prefix: '' }, add: ['v=DMARC1; p=reject'] },
  ]
  const before = hetzner.zones[0]!.records.map((record) => `${record.name} ${record.type} ${record.value}`).toSorted()
  const { body } = await admin.ask('POST', '/api/dns/preview', { edits })
  setup.failWrite(2)
  const broken = await admin.ask('POST', '/api/dns/apply', { edits, expect: expectOf(body.previews) })
  assert.ok(broken.status >= 400)
  assert.match(broken.body.error, /alte Stand ist wiederhergestellt/)
  assert.deepEqual(hetzner.zones[0]!.records.map((record) => `${record.name} ${record.type} ${record.value}`).toSorted(), before)
  assert.equal((await admin.ask('GET', '/api/domains')).body.edits.length, 0)
})

test('eine Zone lässt sich vor dem Umzug vorbereiten, gilt aber nicht als unterwegs', async (t) => {
  const setup = await start(t)
  const { admin, hetzner } = setup
  const next = hetzner.add('example.net', ['ns1.hz.example', 'ns2.hz.example'], [['MX', '@', `10 ${HOSTNAME}`]])
  await setup.connect()
  const hosting = (await admin.ask('GET', '/api/domains')).body.hosting.find((entry: { domain: string }) => entry.domain === 'example.net')
  assert.deepEqual([hosting.account.name, hosting.delegated, hosting.nameservers], ['Mein Hetzner', false, ['ns1.neu.example']])
  const edits: RecordEdit[] = [{ type: 'TXT', name: '_dmarc.example.net', remove: [], add: ['v=DMARC1; p=reject'] }]
  const { body } = await admin.ask('POST', '/api/dns/preview', { edits })
  assert.equal(body.previews[0].delegated, false)
  assert.equal((await admin.ask('POST', '/api/dns/apply', { edits, expect: expectOf(body.previews) })).status, 200)
  assert.ok(next.records.some((record) => record.name === '_dmarc.example.net'))
  const { dmarc } = await checksOf(setup, 'example.net')
  assert.deepEqual([dmarc!.state, dmarc!.records[0]!.pending], ['fail', null])
})

test('gespeicherte, aber noch nicht sichtbare Änderungen gelten als unterwegs', async (t) => {
  const setup = await start(t)
  await setup.connect()
  const { admin, ctx, moved, hetzner } = setup
  const edits: RecordEdit[] = [
    { type: 'TXT', name: '_dmarc.example.org', remove: { prefix: 'v=DMARC1' }, add: ['v=DMARC1; p=reject; rua=mailto:dmarc@example.org'] },
  ]
  const { body } = await admin.ask('POST', '/api/dns/preview', { edits })
  await admin.ask('POST', '/api/dns/apply', { edits, expect: expectOf(body.previews) })
  assert.equal((await checksOf(setup, 'example.org')).dmarc!.state, 'ok')
  const zone = hetzner.zones[0]!
  const kept = zone.records
  zone.records = kept.filter((record) => record.name !== '_dmarc.example.org')
  await checkDomains(ctx)
  const waiting = (await checksOf(setup, 'example.org')).dmarc!
  assert.equal(waiting.state, 'fail')
  assert.ok(waiting.records[0]!.pending! > Date.now() - 60_000)
  zone.records = kept
  await checkDomains(ctx)
  assert.equal((await checksOf(setup, 'example.org')).dmarc!.records[0]!.pending, null)
  assert.equal(moved.zones.length, 1)
})

test('beobachtete Änderungen: neu geprüfte Einträge zählen nicht, geänderte und gelöschte schon', async (t) => {
  const setup = await start(t)
  const { ctx, cloudflare } = setup
  const changes = async () => {
    const rows = await ctx.db.all<{ record: string; before: string | null; after: string | null }>(
      "SELECT record, before, after FROM domain_changes WHERE domain = 'example.com' ORDER BY id",
    )
    await ctx.db.run('DELETE FROM domain_changes')
    return rows.map((row) => ({ ...row }))
  }
  const { records } = cloudflare.zones[0]!
  const put = (name: string, value: string) => {
    const place = records.find((record) => record.name === name && record.type === 'TXT' && record.value.startsWith(value.slice(0, 6)))
    if (place) place.value = value
    else records.push({ ...records[2]!, id: `neu-${records.length}`, name, type: 'TXT', value })
  }
  const old = createKey(2048).record
  put('eins._domainkey.example.com', old)
  await ctx.settings.update('checks', { selectors: { 'example.com': ['eins'] } })
  await setup.connect()
  assert.deepEqual(await changes(), [])

  put('zwei._domainkey.example.com', createKey(2048).record)
  await ctx.settings.update('checks', { selectors: { 'example.com': ['eins', 'zwei'] } })
  await checkDomains(ctx)
  assert.deepEqual(await changes(), [])

  const next = createKey(2048).record
  put('eins._domainkey.example.com', next)
  put('example.com', 'v=spf1 mx a -all')
  put('_dmarc.example.com', 'v=DMARC1; p=reject')
  await checkDomains(ctx)
  assert.deepEqual(await changes(), [
    { record: 'SPF', before: 'v=spf1 mx -all', after: 'v=spf1 mx a -all' },
    { record: 'DKIM', before: `eins._domainkey.example.com TXT ${old}`, after: `eins._domainkey.example.com TXT ${next}` },
    { record: 'DMARC', before: null, after: 'v=DMARC1; p=reject' },
  ])

  records.splice(
    records.findIndex((record) => record.name === '_dmarc.example.com'),
    1,
  )
  await checkDomains(ctx)
  assert.deepEqual(await changes(), [{ record: 'DMARC', before: 'v=DMARC1; p=reject', after: null }])
})

test('kommt ein Schlüssel dazu, wird die Domain gleich neu geprüft', async (t) => {
  const setup = await start(t)
  const { ctx } = setup
  await setup.connect()
  assert.deepEqual(waitingDomains(ctx), [])
  await ctx.settings.update('checks', { selectors: { 'example.org': ['neu'] } })
  assert.deepEqual(waitingDomains(ctx), ['example.org'])
  await checkDomains(ctx)
  assert.deepEqual(waitingDomains(ctx), [])
})

test('die Prüfung fragt die zuständigen Nameserver, nicht den Zwischenspeicher', async (t) => {
  const setup = await start(t)
  setup.network.cached = { 'TXT example.com': ['v=spf1 -all'] }
  await setup.connect()
  assert.deepEqual((await checksOf(setup, 'example.com')).spf!.records[0]!.live, ['v=spf1 mx -all'])
  const { body } = await setup.admin.ask('GET', '/api/dns/spread?type=TXT&name=example.com')
  const kinds = body.answers.map((answer: { kind: string }) => answer.kind)
  assert.deepEqual(
    [kinds.filter((kind: string) => kind === 'authority').length, kinds.filter((kind: string) => kind === 'public').length],
    [2, 3],
  )
  assert.deepEqual(body.answers[0].values, ['andere-pruefung=1', 'v=spf1 mx -all'])
})

test('Leserechte reichen nicht für Änderungen', async (t) => {
  const { admin, relais } = await start(t)
  await admin.ask('POST', '/api/users', { name: 'Mia', password: PASSWORD, role: 'viewer' })
  const viewer = new Browser(relais)
  await viewer.login('Mia')
  assert.equal((await viewer.ask('GET', '/api/mailboxes')).status, 200)
  assert.equal((await viewer.ask('GET', '/api/dns/accounts')).status, 403)
  for (const [method, path, payload] of [
    ['POST', '/api/dns/preview', { edits: [] }],
    ['POST', '/api/dns/apply', { edits: [], expect: {} }],
    ['POST', '/api/mailboxes', {}],
    ['PUT', '/api/mailboxes/emi@example.com', { active: false }],
    ['DELETE', '/api/mailboxes/emi@example.com', undefined],
    ['POST', '/api/routes', {}],
    ['PUT', '/api/assignments', { mailboxes: ['emi@example.com'], route: 0 }],
  ] as const)
    assert.equal((await viewer.ask(method, path, payload)).status, 403, `${method} ${path}`)
})

const draft = {
  name: 'Emily',
  active: true,
  quota: 2 * GB,
  password: 'Sicher-genug-42',
  protocols: ['imap', 'smtp', 'sieve'],
  webmail: true,
  forceTlsIn: true,
  forceTlsOut: false,
  forcePassword: false,
  route: 0,
  limit: { value: 50, frame: 'h' },
}

test('Postfächer anlegen, ändern und löschen', async (t) => {
  const { admin, mailcow, ctx } = await start(t)
  const boxes = () => ctx.snapshots.data<Mailbox[]>('mailboxes')!
  const created = await admin.ask('POST', '/api/mailboxes', { ...draft, address: 'Emily@example.com' })
  assert.equal(created.status, 200, JSON.stringify(created.body))
  const emily = boxes().find((entry) => entry.address === 'emily@example.com')!
  assert.deepEqual(
    [emily.name, emily.quota, emily.protocols, emily.webmail, emily.forceTlsIn, emily.limit],
    ['Emily', 2 * GB, ['imap', 'smtp', 'sieve'], true, true, { value: 50, frame: 'h' }],
  )
  assert.match((await admin.ask('POST', '/api/mailboxes', { ...draft, address: 'emily@example.com' })).body.error, /gibt es schon/)
  assert.match(
    (await admin.ask('POST', '/api/mailboxes', { ...draft, address: 'neu@example.com', password: 'kurz' })).body.error,
    /Vorgaben/,
  )
  assert.equal((await admin.ask('POST', '/api/mailboxes', { ...draft, address: 'x@fremd.example' })).status, 404)

  const changed = await admin.ask('PUT', '/api/mailboxes/emily@example.com', { quota: 3 * GB, protocols: ['imap'], limit: null })
  assert.equal(changed.status, 200, JSON.stringify(changed.body))
  const later = boxes().find((entry) => entry.address === 'emily@example.com')!
  assert.deepEqual([later.quota, later.protocols, later.limit, later.name, later.forceTlsIn], [3 * GB, ['imap'], null, 'Emily', true])
  assert.equal(mailcow.box('emily@example.com')!.password, 'Sicher-genug-42')
  const small = await admin.ask('PUT', '/api/mailboxes/emi@example.com', { quota: 1024 * 1024 })
  assert.match(small.body.error, /belegt schon/)

  assert.equal((await admin.ask('DELETE', '/api/mailboxes/emily@example.com')).status, 200)
  assert.equal(
    boxes().some((entry) => entry.address === 'emily@example.com'),
    false,
  )
  assert.equal((await admin.ask('DELETE', '/api/mailboxes/emily@example.com')).status, 404)
})

test('mit einem Leseschlüssel bleibt Mailcow unverändert und der Hinweis ist klar', async (t) => {
  const { admin, mailcow, ctx } = await start(t)
  mailcow.writable = false
  await ctx.settings.update('mailcow', { logInterval: 11 })
  await refreshDirectory(ctx)
  assert.equal((await admin.ask('GET', '/api/mailboxes')).body.writable, false)
  const refused = await admin.ask('PUT', '/api/mailboxes/emi@example.com', { name: 'Neu' })
  assert.equal(refused.status, 400)
  assert.match(refused.body.error, /nur lesen/)
})

test('Aliasse anlegen, umstellen und löschen', async (t) => {
  const { admin, ctx } = await start(t)
  const alias = {
    address: 'info@example.com',
    goto: ['emi@example.com', 'mia@example.com'],
    target: 'forward',
    active: true,
    senderAllowed: true,
    comment: '',
  }
  const aliases = () => ctx.snapshots.data<MailAlias[]>('aliases')!
  assert.equal((await admin.ask('POST', '/api/aliases', alias)).status, 200)
  const [first] = aliases()
  assert.deepEqual([first!.address, first!.goto, first!.target], ['info@example.com', ['emi@example.com', 'mia@example.com'], 'forward'])
  const muted = await admin.ask('PUT', `/api/aliases/${first!.id}`, {
    ...alias,
    goto: [],
    target: 'discard',
    comment: 'Adresse ist verbrannt',
  })
  assert.equal(muted.status, 200, JSON.stringify(muted.body))
  assert.deepEqual([aliases()[0]!.target, aliases()[0]!.goto, aliases()[0]!.comment], ['discard', [], 'Adresse ist verbrannt'])
  assert.match(
    (await admin.ask('POST', '/api/aliases', { ...alias, address: 'emi@example.com', goto: ['mia@example.com'] })).body.error,
    /vergeben/,
  )
  assert.match((await admin.ask('POST', '/api/aliases', { ...alias, goto: ['info@example.com'] })).body.error, /dieselbe Adresse|vergeben/)
  assert.equal((await admin.ask('DELETE', `/api/aliases/${first!.id}`)).status, 200)
  assert.equal(aliases().length, 0)
})

test('Versandwege: anlegen, testen, zuordnen, abschalten und löschen', async (t) => {
  const setup = await start(t)
  await setup.connect()
  const { admin, mailcow, ctx } = setup
  const routes = () => ctx.snapshots.data<MailRoute[]>('routes')!
  const base = { preset: 'custom', host: 'smtp.versand.example', port: 587, user: 'emi:konto', password: 'ge:heim' }
  assert.match((await admin.ask('POST', '/api/routes', { ...base, port: 465 })).body.error, /587/)
  const created = await admin.ask('POST', '/api/routes', base)
  assert.equal(created.status, 200, JSON.stringify(created.body))
  assert.deepEqual(
    [mailcow.relays[0]!.hostname, mailcow.relays[0]!.username, mailcow.relays[0]!.password],
    ['[smtp.versand.example]:587', 'emi:konto', 'ge:heim'],
  )
  const id = routes()[0]!.id
  const listing = JSON.stringify((await admin.ask('GET', '/api/routes')).body)
  assert.ok(!listing.includes('ge:heim'))

  const probe = await admin.ask('POST', `/api/routes/${id}/test`, { from: 'emi@example.com', to: 'lea@example.org' })
  assert.equal(probe.body.ok, true)
  assert.ok(!JSON.stringify(probe.body).includes('ge:heim'))

  assert.equal((await admin.ask('PUT', '/api/assignments', { domain: 'example.org', route: id })).status, 200)
  assert.equal((await admin.ask('PUT', '/api/assignments', { mailboxes: ['emi@example.com'], route: id })).status, 200)
  assert.equal(mailcow.routeFor('lea@example.org')!.id, id)
  assert.equal(mailcow.routeFor('emi@example.com')!.id, id)
  assert.equal(mailcow.routeFor('mia@example.com'), null)
  assert.equal((await admin.ask('PUT', '/api/assignments', { mailboxes: ['emi@example.com'], route: 99 })).status, 404)

  assert.equal((await admin.ask('PUT', `/api/routes/${id}`, { active: false })).status, 200)
  assert.equal(mailcow.relays[0]!.password, 'ge:heim')
  assert.equal(mailcow.routeFor('emi@example.com'), null)

  assert.equal((await admin.ask('DELETE', `/api/routes/${id}`)).status, 200)
  assert.equal(mailcow.relays.length, 0)
  assert.equal(mailcow.box('emi@example.com')!.attributes.relayhost, '0')
  assert.equal(mailcow.domains.find((domain) => domain.name === 'example.org')!.relayhost, 0)
})

test('ein Versandweg über Mailgun verlangt den Eintrag im SPF', async (t) => {
  const setup = await start(t)
  await setup.connect()
  const { admin, ctx } = setup
  await admin.ask('POST', '/api/routes', {
    preset: 'mailgun',
    host: 'smtp.eu.mailgun.org',
    port: 587,
    user: 'postmaster@example.org',
    password: 'x',
  })
  await admin.ask('PUT', '/api/assignments', { domain: 'example.org', route: ctx.snapshots.data<MailRoute[]>('routes')![0]!.id })
  await checkDomains(ctx)
  const { spf } = await checksOf(setup, 'example.org')
  assert.equal(spf!.state, 'warn')
  assert.match(spf!.records[0]!.want!, /include:mailgun\.org/)
})

test('eine Domain, die Amazon SES ablehnen würde, wird nur mit ausdrücklicher Bestätigung umgestellt', async (t) => {
  const { admin, mailcow, ctx } = await start(t)
  const service = await ctx.services.add({
    type: 'ses',
    name: 'Amazon SES',
    enabled: true,
    config: { region: 'eu-central-1', accessKeyId: 'AKIA', secretAccessKey: 'geheim', events: 'none' },
  })
  const identity = (name: string, verified: boolean) => ({ name, state: verified ? 'verified' : 'pending' })
  await ctx.snapshots.put(ctx.services.key(service.id, 'domains'), [
    identity('example.org', true),
    identity('example.net', false),
    identity('mia@example.com', true),
  ])
  const base = { preset: 'ses', port: 587, user: '', password: '', stored: service.id }
  assert.equal((await admin.ask('POST', '/api/routes', { ...base, host: 'email-smtp.eu-central-1.amazonaws.com' })).status, 200)
  assert.equal(mailcow.relays[0]!.username, 'AKIA')
  assert.notEqual(mailcow.relays[0]!.password, 'geheim')
  assert.equal((await admin.ask('PUT', '/api/assignments', { domain: 'example.org', route: 1 })).status, 200)
  const pending = await admin.ask('PUT', '/api/assignments', { domain: 'example.net', route: 1 })
  assert.deepEqual([pending.status, pending.body.risk], [409, { domain: 'example.net', known: true, service: service.id }])
  const unknown = await admin.ask('PUT', '/api/mailboxes/emi@example.com', { route: 1 })
  assert.deepEqual([unknown.status, unknown.body.risk], [409, { domain: 'example.com', known: false, service: service.id }])
  assert.equal(mailcow.routeFor('emi@example.com'), null)
  assert.equal((await admin.ask('PUT', '/api/assignments', { mailboxes: ['mia@example.com'], route: 1 })).status, 200)
  assert.equal((await admin.ask('PUT', '/api/mailboxes/emi@example.com', { route: 1, force: true })).status, 200)
  assert.equal(mailcow.routeFor('emi@example.com')!.id, 1)
})

test('ein schwacher DKIM-Schlüssel wird unter neuem Selektor ersetzt', async (t) => {
  const setup = await start(t)
  await setup.connect()
  const { admin, mailcow, ctx } = setup
  const refused = await admin.ask('POST', '/api/domains/example.com/dkim', {})
  assert.match(refused.body.error, /schon einen Schlüssel/)
  const { body } = await admin.ask('POST', '/api/domains/example.com/dkim', { replace: true })
  assert.equal(body.edits.length, 1)
  assert.equal(body.edits[0].name, 'dkim2._domainkey.example.com')
  assert.equal(mailcow.keys['example.com']!.length, '2048')
  const { previews } = (await admin.ask('POST', '/api/dns/preview', { edits: body.edits })).body
  await admin.ask('POST', '/api/dns/apply', { edits: body.edits, expect: expectOf(previews) })
  await checkDomains(ctx)
  assert.equal((await checksOf(setup, 'example.com')).dkim!.state, 'ok')
})

test('MTA-STS wird in Mailcow angelegt und liefert die passenden Einträge', async (t) => {
  const setup = await start(t)
  await setup.connect()
  const { admin, mailcow } = setup
  const { body } = await admin.ask('POST', '/api/domains/example.com/mta-sts', { mode: 'testing' })
  assert.deepEqual(
    body.edits.map((edit: RecordEdit) => [edit.type, edit.name]),
    [
      ['CNAME', 'mta-sts.example.com'],
      ['TXT', '_mta-sts.example.com'],
    ],
  )
  assert.equal(mailcow.mtaSts.get('example.com')!.mode, 'testing')
  assert.equal((await admin.ask('POST', '/api/domains/example.com/mta-sts', { mode: 'enforce' })).status, 200)
  assert.deepEqual([mailcow.mtaSts.get('example.com')!.mode, mailcow.mtaSts.get('example.com')!.max_age], ['enforce', '604800'])
})
