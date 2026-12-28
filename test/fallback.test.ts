import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { Hono } from 'hono'
import type { FallbackItem, MailDomain, Mailbox, RoundtripRun } from '../shared/types.ts'
import type { RouteEntry } from '../shared/views.ts'
import { prometheus } from '../server/api/metrics.ts'
import { createKey, DemoMailcow } from '../server/demo/mailcow.ts'
import type { DemoMailbox } from '../server/demo/world.ts'
import { refreshDirectory, routesOf } from '../server/mail/directory.ts'
import { DEFAULTS } from '../server/roundtrips/manager.ts'
import { serveFake } from './fakes/dns.ts'
import { Browser, german, openRelais, PASSWORD } from './helpers.ts'

const MINUTE = 60_000
const [SCALEWAY, BREVO] = [1, 2]

const box = (address: string): DemoMailbox => ({ address, name: '', quota: 1024 ** 3, fill: 0.1, messages: 1, sends: 1, receives: 1 })

type Outcome = 'good' | 'slow' | 'missing' | 'receive' | 'send'

const runOf = (outcome: Outcome): RoundtripRun => {
  const ok = outcome === 'good' || outcome === 'slow'
  return {
    at: Date.now(),
    ok,
    sendMs: 400,
    deliverMs: ok ? (outcome === 'slow' ? 200_000 : 3000) : null,
    spf: null,
    dkim: null,
    dmarc: null,
    error: ok ? null : 'Nach 4 Minuten noch nicht angekommen',
    ref: crypto.randomUUID(),
    fault: outcome === 'good' || outcome === 'slow' ? null : outcome,
    spam: false,
    lateMs: null,
    control: null,
  }
}

async function start(t: TestContext) {
  const mailcow = new DemoMailcow(
    'schluessel',
    { 'example.com': createKey(1024) },
    ['example.com', 'example.org', 'example.net'],
    ['emi@example.com', 'mia@example.org', 'lea@example.net', 'test@example.net', 'gegen@example.net'].map(box),
  )
  mailcow.relay('[smtp.tem.scaleway.com]:587', 'projekt', 'a')
  mailcow.relay('[smtp-relay.brevo.com]:587', 'emi', 'b')
  for (const name of ['example.com', 'example.org']) mailcow.domains.find((domain) => domain.name === name)!.relayhost = SCALEWAY
  mailcow.box('lea@example.net')!.attributes.relayhost = String(SCALEWAY)
  const delivered: string[][] = []
  const root = new Hono()
  root.get('/api/v1/get/mailq/all', (c) =>
    c.json(
      [
        ['A1', 'emi@example.com', 'deferred'],
        ['A2', 'mia@example.org', 'deferred'],
        ['A3', 'emi@example.com', 'hold'],
      ].map(([queue_id, sender, queue_name]) => ({
        queue_id,
        sender,
        queue_name,
        arrival_time: 1_700_000_000,
        message_size: 100,
        recipients: ['x@example.edu (connection refused)'],
      })),
    ),
  )
  root.post('/api/v1/edit/mailq', async (c) => {
    delivered.push(((await c.req.json()) as { items: string[] }).items)
    return c.json([{ type: 'success', msg: 'ok' }])
  })
  root.route('/api/v1', mailcow.api())
  const { url, close } = await serveFake(root)
  t.after(close)
  const outcomes: Record<string, Outcome> = {}
  const sent: string[] = []
  const relais = await openRelais({}, undefined, async (config) => {
    sent.push(config.from)
    await new Promise((resolve) => setTimeout(resolve, 2))
    return { run: runOf(outcomes[config.from] ?? 'good'), late: {} }
  })
  t.after(() => relais.close())
  const { ctx } = relais
  await ctx.settings.update('mailcow', { url, apiKey: 'schluessel' })
  const admin = new Browser(relais)
  await admin.ask('POST', '/api/setup', { code: relais.setupCode, name: 'Emi', password: PASSWORD })
  await refreshDirectory(ctx)
  const service = await ctx.services.add({ type: 'brevo', name: 'Brevo', enabled: true, config: { apiKey: 'x' } })
  const verify = (...names: string[]) =>
    ctx.snapshots.put(
      ctx.services.key(service.id, 'domains'),
      names
        .map((name) => ({ name, state: name.startsWith('?') ? 'pending' : 'verified' }))
        .map((entry) => ({ ...entry, name: entry.name.replace('?', '') })),
    )
  await verify('example.com', 'example.net')
  const addTest = async (from: string, to = 'lea@anderswo.example', smtpHost = 'mail.example.com') =>
    ctx.roundtrips.save(null, {
      name: from.split('@')[0]!,
      enabled: true,
      config: { ...DEFAULTS, smtpHost, from, to, imapHost: 'imap.anderswo.example' },
    })
  const run = async (id: number, from: string, ...list: Outcome[]) => {
    for (const outcome of list) {
      outcomes[from] = outcome
      await ctx.scheduler.trigger(`services.roundtrip.${id}`)
    }
  }
  const routes = () => ({
    ...Object.fromEntries(ctx.snapshots.data<MailDomain[]>('domains')!.map((entry) => [entry.name, entry.route ?? 0])),
    ...Object.fromEntries(ctx.snapshots.data<Mailbox[]>('mailboxes')!.map((entry) => [entry.address, entry.route ?? 0])),
  })
  const fallback = async (route = SCALEWAY): Promise<FallbackItem> =>
    ((await admin.ask('GET', '/api/routes')).body.routes as RouteEntry[]).find((entry) => entry.id === route)!.fallback!
  const save = (patch: Record<string, unknown> = {}, route = SCALEWAY) =>
    admin.ask('PUT', `/api/routes/${route}/fallback`, { target: BREVO, auto: false, ...patch })
  const turn = (away: boolean, route = SCALEWAY) => admin.ask('POST', `/api/routes/${route}/fallback/switch`, { away })
  const history = async () =>
    (await admin.ask('GET', '/api/settings')).body.audit.map((entry: { actor: string; action: string; detail: string }) =>
      [entry.actor, german(entry.action), german(entry.detail)].join(' | '),
    ) as string[]
  const alarms = async () => {
    await relais.alerts.evaluate()
    return ((await admin.ask('GET', '/api/incidents')).body.open as { rule: string; title: string; detail: string; severity: string }[])
      .filter((entry) => entry.rule === 'route_fallback')
      .map((entry) => [german(entry.title), german(entry.detail), entry.severity])
  }
  return { relais, ctx, admin, mailcow, delivered, sent, outcomes, verify, addTest, run, routes, fallback, save, turn, history, alarms }
}

test('fällt ein Versandweg aus, weicht Relais aus und kehrt von selbst zurück', async (t) => {
  const setup = await start(t)
  const { ctx, admin, run, routes, fallback, save, history, alarms, delivered } = setup
  const id = await setup.addTest('test@example.net')
  const saved = await save({ auto: true, roundtrip: id, minutes: 0 })
  assert.equal(saved.status, 200, JSON.stringify(saved.body))
  assert.equal(saved.body.bound, 'test@example.net')
  assert.equal(routes()['test@example.net'], SCALEWAY)

  await run(id, 'test@example.net', 'missing', 'slow')
  assert.deepEqual([(await fallback()).bad, (await fallback()).move], [2, null])
  await run(id, 'test@example.net', 'receive', 'send')
  assert.equal((await fallback()).move, null)
  await run(id, 'test@example.net', 'missing')
  const away = await fallback()
  assert.deepEqual([away.move?.domains, away.move?.mailboxes, away.move?.by], [['example.com'], ['lea@example.net'], 'auto'])
  assert.deepEqual(
    away.stays.map((stay) => [stay.name, german(stay.reason)]),
    [['example.org', 'Brevo kennt die Domain nicht']],
  )
  assert.deepEqual(routes(), {
    'example.com': BREVO,
    'example.org': SCALEWAY,
    'example.net': 0,
    'emi@example.com': 0,
    'mia@example.org': 0,
    'lea@example.net': BREVO,
    'test@example.net': SCALEWAY,
    'gegen@example.net': 0,
  })
  assert.deepEqual(delivered, [['A1']])
  assert.deepEqual(await alarms(), [
    [
      'Scaleway TEM weicht auf Brevo aus',
      'example.com, lea@example.net. Grund: Die Testnachricht test: Nach 4 Minuten noch nicht angekommen',
      'warning',
    ],
    ['1 Absender bleibt auf Scaleway TEM', 'example.org: Brevo kennt die Domain nicht', 'warning'],
  ])
  assert.match(await prometheus(ctx), /relais_route_fallback\{route="smtp.tem.scaleway.com",target="smtp-relay.brevo.com"\} 1/)

  await setup.verify('example.com', 'example.net', 'example.org')
  await run(id, 'test@example.net', 'missing', 'missing', 'missing')
  assert.equal(routes()['example.org'], BREVO)
  assert.deepEqual((await fallback()).stays, [])

  await run(id, 'test@example.net', 'good', 'good')
  assert.equal(routes()['example.com'], BREVO)
  assert.equal((await fallback()).good, 2)
  await run(id, 'test@example.net', 'good')
  assert.deepEqual([(await fallback()).move, (await fallback()).bad], [null, 0])
  assert.deepEqual(
    [routes()['example.com'], routes()['example.org'], routes()['lea@example.net'], routes()['test@example.net']],
    [SCALEWAY, SCALEWAY, SCALEWAY, SCALEWAY],
  )
  const log = await history()
  assert.equal(log[0], 'Relais | Ausweichweg beendet | Zurück zu Scaleway TEM: example.com, example.org, lea@example.net')
  assert.ok(log.includes('Relais | Ausweichweg genommen | Scaleway TEM zu Brevo: example.com, lea@example.net'))
  assert.ok(log.includes('Emi | Versandweg zugeordnet | test@example.net: Scaleway TEM'))
  assert.equal((await admin.ask('DELETE', `/api/roundtrips/${id}`)).status, 400)
})

test('zurück geht es erst nach der Mindestzeit, oder nur von Hand', async (t) => {
  const { ctx, run, routes, fallback, save, turn, addTest } = await start(t)
  const id = await addTest('test@example.net')
  await save({ auto: true, roundtrip: id, fails: 1, goods: 1, minutes: 60 })
  await run(id, 'test@example.net', 'missing', 'good')
  assert.notEqual((await fallback()).move, null)
  await ctx.db.run('UPDATE fallbacks SET move = ?', [JSON.stringify({ ...(await fallback()).move, at: Date.now() - 61 * MINUTE })])
  await ctx.fallbacks.load()
  await run(id, 'test@example.net', 'good')
  assert.equal((await fallback()).move, null)

  await save({ auto: true, roundtrip: id, fails: 1, goods: 1, minutes: 0, back: 'hand' })
  await run(id, 'test@example.net', 'missing', 'good', 'good')
  assert.notEqual((await fallback()).move, null)
  assert.equal((await turn(false)).status, 200)
  assert.deepEqual([(await fallback()).move, routes()['example.com']], [null, SCALEWAY])
  await run(id, 'test@example.net', 'missing')
  assert.notEqual((await fallback()).move, null)
})

test('liegt es am Ziel, stellt Relais nichts um', async (t) => {
  const { ctx, run, routes, fallback, save, addTest, outcomes, sent, history } = await start(t)
  const id = await addTest('test@example.net')
  const control = await addTest('gegen@example.net')
  assert.match((await save({ auto: true, roundtrip: id, control: id })).body.error, /andere Testnachricht/)
  assert.match(
    (await save({ auto: true, roundtrip: id, control: await addTest('gegen@example.net', 'mia@example.edu') })).body.error,
    /anderes Ziel/,
  )
  assert.equal((await save({ auto: true, roundtrip: id, control, fails: 2 })).status, 200)

  await run(id, 'test@example.net', 'receive', 'receive', 'receive')
  assert.equal((await fallback()).move, null)
  sent.length = 0
  outcomes['gegen@example.net'] = 'missing'
  await run(id, 'test@example.net', 'missing', 'missing', 'missing')
  assert.deepEqual([(await fallback()).move, (await fallback()).bad], [null, 0])
  assert.equal(sent.filter((from) => from === 'gegen@example.net').length, 3)
  assert.deepEqual(
    ctx.roundtrips.runs(id).map((entry) => entry.control),
    [false, false, false, null, null, null],
  )
  outcomes['gegen@example.net'] = 'good'
  await run(id, 'test@example.net', 'missing', 'missing')
  assert.deepEqual([routes()['example.com'], routes()['gegen@example.net']], [BREVO, 0])
  assert.ok((await history()).some((line) => line.startsWith('Relais | Ausweichweg genommen')))
})

test('von Hand umstellen geht ohne Testnachricht und achtet auf eigene Änderungen', async (t) => {
  const { admin, routes, fallback, save, turn, alarms, verify, ctx } = await start(t)
  assert.match((await turn(true)).body.error, /kein Ausweichweg/)
  assert.match((await save({ target: SCALEWAY })).body.error, /auf sich selbst/)
  assert.match((await save({ target: 9 })).body.error, /gibt es nicht mehr/)
  await verify('?example.com')
  await save()
  assert.match((await turn(true)).body.error, /Niemand kann ausweichen. example.com: Brevo hat die Domain noch nicht bestätigt/)
  assert.deepEqual([(await fallback()).move, routes()['example.com']], [null, SCALEWAY])

  await verify('example.com', 'example.org', 'example.net')
  assert.equal((await turn(true)).status, 200)
  assert.match((await turn(true)).body.error, /weicht schon aus/)
  assert.deepEqual((await alarms())[0]!.slice(0, 2), [
    'Scaleway TEM weicht auf Brevo aus',
    'example.com, example.org, lea@example.net. Umgestellt von Emi.',
  ])
  assert.match((await save({ target: 0 })).body.error, /zuerst zurück/)
  assert.match((await admin.ask('DELETE', `/api/routes/${SCALEWAY}/fallback`)).body.error, /zuerst zurück/)
  assert.match((await admin.ask('DELETE', `/api/routes/${SCALEWAY}`)).body.error, /zuerst zurück/)
  assert.match((await admin.ask('DELETE', `/api/routes/${BREVO}`)).body.error, /weicht Scaleway TEM aus/)
  await admin.ask('PUT', '/api/assignments', { domain: 'example.org', route: 0 })
  assert.equal((await turn(false)).status, 200)
  assert.deepEqual([routes()['example.com'], routes()['example.org'], routes()['lea@example.net']], [SCALEWAY, 0, SCALEWAY])
  assert.match((await turn(false)).body.error, /weicht gerade nicht aus/)
})

test('direkt vom eigenen Server ausweichen nimmt Postfächer nur mit, wenn ihre Domain mitkommt', async (t) => {
  const { admin, routes, fallback, save, turn, mailcow, ctx } = await start(t)
  mailcow.box('emi@example.com')!.attributes.relayhost = String(SCALEWAY)
  await refreshDirectory(ctx)
  await save({ target: 0 })
  assert.equal((await turn(true)).status, 200)
  assert.deepEqual([routes()['example.com'], routes()['emi@example.com'], routes()['lea@example.net']], [0, 0, 0])
  assert.equal((await turn(false)).status, 200)
  assert.deepEqual([routes()['example.com'], routes()['emi@example.com'], routes()['lea@example.net']], [SCALEWAY, SCALEWAY, SCALEWAY])
  assert.equal((await fallback()).move, null)
  assert.equal((await admin.ask('DELETE', `/api/routes/${SCALEWAY}/fallback`)).status, 200)
  assert.equal(await fallback(), null)
})

test('bricht die Verbindung nach dem Umstellen ab, vergisst Relais nicht, was schon umgestellt ist', async (t) => {
  const { ctx, save, turn, fallback, routes } = await start(t)
  await save()
  const { mail } = ctx.clients()
  const assign = mail.assignDomain.bind(mail)
  mail.assignDomain = async (domain, route) => {
    await assign(domain, route)
    throw new Error('Zeitüberschreitung')
  }
  assert.match((await turn(true)).body.error, /ließ sich umstellen/)
  assert.deepEqual([(await fallback()).move?.domains, routes()['example.com']], [['example.com'], BREVO])
  mail.assignDomain = assign
  assert.equal((await turn(false)).status, 200)
  assert.deepEqual([(await fallback()).move, routes()['example.com']], [null, SCALEWAY])
})

test('die DNS-Prüfung rechnet mit beiden Wegen, solange der Ausweichweg die Domain kennt', async (t) => {
  const { ctx, save, turn } = await start(t)
  const hosts = (domain: string) => routesOf(ctx, domain).map((route) => route.host)
  assert.deepEqual(hosts('example.com'), ['smtp.tem.scaleway.com'])
  await save()
  assert.deepEqual(hosts('example.com'), ['smtp.tem.scaleway.com', 'smtp-relay.brevo.com'])
  assert.deepEqual(hosts('example.org'), ['smtp.tem.scaleway.com'])
  await turn(true)
  assert.deepEqual(hosts('example.com'), ['smtp.tem.scaleway.com', 'smtp-relay.brevo.com'])
})

test('ohne Gegenprobe zählt ein Fehlschlag nicht, wenn eine verlangt ist', async (t) => {
  const { ctx, run, fallback, save, addTest } = await start(t)
  const id = await addTest('test@example.net')
  const control = await addTest('gegen@example.net')
  await save({ auto: true, roundtrip: id, control, fails: 1 })
  ctx.roundtrips.measure = ((measure) => (which: number, signal?: AbortSignal) =>
    which === control ? Promise.reject(new Error('abgebrochen')) : measure(which, signal))(ctx.roundtrips.measure.bind(ctx.roundtrips))
  await run(id, 'test@example.net', 'missing')
  assert.deepEqual([(await fallback()).move, ctx.roundtrips.runs(id)[0]!.control], [null, false])
})

test('eine Testnachricht, die den Weg nicht prüft, wird abgelehnt oder gemeldet', async (t) => {
  const { ctx, admin, save, addTest, fallback, alarms, run, verify } = await start(t)
  assert.match((await save({ auto: true })).body.error, /fehlt eine Testnachricht/)
  assert.match(
    (await save({ auto: true, roundtrip: await addTest('fremd@example.edu') })).body.error,
    /kein Postfach auf deinem Mailserver/,
  )
  assert.match((await save({ auto: true, roundtrip: await addTest('test@example.net', 'emi@example.com') })).body.error, /eigenen Server/)
  const direct = await addTest('fremd@example.edu', 'lea@anderswo.example', 'smtp.tem.scaleway.com')
  assert.equal((await save({ auto: true, roundtrip: direct, fails: 1 })).status, 200)
  await verify('example.com', 'example.net', 'example.org')
  await run(direct, 'fremd@example.edu', 'send')
  assert.notEqual((await fallback()).move, null)

  const id = await addTest('test@example.net')
  assert.equal((await save({ target: 0, auto: true, roundtrip: id }, BREVO)).body.error, undefined)
  await admin.ask('PUT', '/api/assignments', { mailboxes: ['test@example.net'], route: 0 })
  assert.match(german((await fallback(BREVO)).problem), /nicht fest zugeordnet/)
  assert.ok((await alarms()).some(([title]) => title === 'Ausweichweg für Brevo ist außer Betrieb'))
  assert.equal(ctx.fallbacks.guardOf(id), 'Brevo')
})

test('ist der Ausweichweg selbst gestört, bleibt alles, wie es ist, und Relais meldet es', async (t) => {
  const { ctx, save, addTest, fallback, alarms, run, routes, mailcow } = await start(t)
  const id = await addTest('test@example.net')
  await save({ auto: true, roundtrip: id, fails: 1 })
  mailcow.relays[1]!.active = 0
  await refreshDirectory(ctx)
  await run(id, 'test@example.net', 'missing')
  assert.deepEqual([(await fallback()).move, routes()['example.com']], [null, SCALEWAY])
  assert.deepEqual((await alarms())[0], ['Scaleway TEM kann nicht ausweichen', 'Der Ausweichweg Brevo ist ausgeschaltet', 'critical'])
  mailcow.relays[1]!.active = 1
  await run(id, 'test@example.net', 'missing')
  assert.equal(routes()['example.com'], BREVO)
})

test('lehnt der Mailserver ab, behält Relais nur, was wirklich umgestellt ist', async (t) => {
  const { save, turn, fallback, mailcow, ctx, routes } = await start(t)
  await save()
  mailcow.writable = false
  assert.match((await turn(true)).body.error, /ließ sich umstellen/)
  assert.equal((await fallback()).move, null)
  mailcow.writable = true
  assert.equal((await turn(true)).status, 200)
  mailcow.writable = false
  assert.match((await turn(false)).body.error, /ließ sich umstellen/)
  assert.deepEqual((await fallback()).move?.domains, ['example.com'])
  mailcow.writable = true
  await ctx.fallbacks.load()
  assert.equal((await turn(false)).status, 200)
  assert.deepEqual([(await fallback()).move, routes()['example.com']], [null, SCALEWAY])
})
