import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import type { RoundtripRun } from '../shared/types.ts'
import { judge, streak } from '../shared/roundtrips.ts'
import { prometheus } from '../server/api/metrics.ts'
import { DEFAULTS, type RoundtripConfig, type RoundtripOutcome } from '../server/roundtrips/manager.ts'
import { readVerdict, runRoundtrip } from '../server/sources/roundtrip.ts'
import { FakePost, fakePost } from './fakes/post.ts'
import { Browser, german, openRelais, PASSWORD } from './helpers.ts'

const MINUTE = 60_000
const PACE = { wait: 250, step: 20 }

const accessOf = (post: FakePost): RoundtripConfig => ({
  ...DEFAULTS,
  smtpHost: '127.0.0.1',
  smtpPort: post.smtpPort,
  smtpSecure: true,
  smtpUser: 'test@example.com',
  smtpPassword: 'geheim',
  from: 'test@example.com',
  to: 'lea@example.net',
  imapHost: '127.0.0.1',
  imapPort: post.imapPort,
  imapUser: 'lea@example.net',
  imapPassword: 'geheim',
  insecure: true,
})

const send = (post: FakePost, missing: string[] = []) => runRoundtrip(accessOf(post), AbortSignal.timeout(20_000), missing, PACE)

const runOf = (patch: Partial<RoundtripRun> = {}): RoundtripRun => ({
  at: Date.now(),
  ok: true,
  sendMs: 500,
  deliverMs: 3000,
  spf: 'pass',
  dkim: 'pass',
  dmarc: 'pass',
  error: null,
  ref: Math.random().toString(36).slice(2),
  fault: null,
  spam: false,
  lateMs: null,
  control: null,
  ...patch,
})

test('eine Testnachricht kommt an, wird bewertet und gelöscht', async (t) => {
  const post = await fakePost(t)
  const { run, late } = await send(post)
  assert.deepEqual(
    [run.error, run.ok, run.fault, run.spam, run.spf, run.dkim, run.dmarc],
    [null, true, null, false, 'pass', 'pass', 'pass'],
  )
  assert.ok(run.deliverMs !== null && run.sendMs !== null && run.deliverMs >= run.sendMs)
  assert.deepEqual([late, post.folders.INBOX], [{}, []])
  assert.equal(readVerdict('mx; spf=softfail (x); dkim=none', 'spf'), 'softfail')
})

test('im Spam-Ordner gilt sie als angekommen, aber als Spam', async (t) => {
  const post = await fakePost(t)
  post.route = 'Unsicher/Junk'
  const { run } = await send(post)
  assert.deepEqual([run.ok, run.spam, post.folders['Unsicher/Junk']], [true, true, []])
})

test('was fehlt, unterscheidet sich nach Versand, Weg und Ziel, und Verspätetes wird nachgetragen', async (t) => {
  const post = await fakePost(t)
  post.route = 'held'
  const lost = (await send(post)).run
  assert.deepEqual([lost.ok, lost.fault, german(lost.error)], [false, 'missing', 'Nach 4 Minuten noch nicht angekommen'])

  const arrival = new Date(Math.floor((lost.at + 9 * MINUTE) / 1000) * 1000)
  post.release(arrival)
  post.route = 'INBOX'
  post.put('INBOX', 'Subject: Hallo\r\nX-Relais-Probe: fremd\r\n\r\n')
  const next = await send(post, [lost.ref, 'nie-gesehen'])
  assert.equal(next.run.ok, true)
  assert.deepEqual(next.late, { [lost.ref]: arrival.getTime() })
  assert.equal(post.folders.INBOX!.length, 1)

  post.locked = true
  const shut = (await send(post)).run
  assert.equal(shut.fault, 'receive')
  assert.match(german(shut.error), /^Empfang fehlgeschlagen/)

  post.refuse = '451 4.3.0 gerade nicht'
  const refused = (await send(post)).run
  assert.equal(refused.fault, 'send')
  assert.match(german(refused.error), /^Versand fehlgeschlagen.*gerade nicht/)
})

test('nur ein Fehler auf dem Weg zählt gegen den Versandweg', () => {
  const bar = { seconds: 60 }
  assert.equal(judge(runOf(), bar), 'good')
  assert.equal(judge(runOf({ deliverMs: 61_000 }), bar), 'bad')
  assert.equal(judge(runOf({ deliverMs: 61_000 }), { ...bar, slow: false }), 'good')
  const missing = runOf({ ok: false, fault: 'missing', deliverMs: null })
  assert.equal(judge(missing, bar), 'bad')
  assert.equal(judge({ ...missing, control: true }, bar), 'bad')
  assert.equal(judge({ ...missing, control: false }, bar), 'open')
  assert.equal(judge({ ...missing, fault: 'receive' }, bar), 'open')
  assert.equal(judge({ ...missing, fault: 'send' }, bar), 'open')
  assert.equal(judge({ ...missing, fault: 'send' }, { ...bar, direct: true }), 'bad')
  const target = runOf({ ok: false, fault: 'receive' })
  assert.deepEqual(streak([missing, target, missing, runOf(), missing], bar), { good: 0, bad: 2 })
  assert.deepEqual(streak([target, runOf(), runOf(), missing], bar), { good: 2, bad: 0 })
  assert.deepEqual(streak([target], bar), { good: 0, bad: 0 })
})

async function open(t: TestContext, outcomes: () => RoundtripOutcome) {
  const asked: { to: string; missing: string[] }[] = []
  const relais = await openRelais({}, undefined, async (config, _, missing) => {
    asked.push({ to: config.to, missing })
    return outcomes()
  })
  t.after(() => relais.close())
  const admin = new Browser(relais)
  await admin.ask('POST', '/api/setup', { code: relais.setupCode, name: 'Emi', password: PASSWORD })
  return { relais, ctx: relais.ctx, admin, asked }
}

const INPUT = {
  name: 'Direkt',
  enabled: true,
  config: {
    minutes: 30,
    seconds: 60,
    smtpHost: 'mail.example.com',
    smtpUser: 'test@example.com',
    smtpPassword: 'eins',
    to: 'lea@example.net',
    imapHost: 'imap.example.net',
    imapUser: 'lea@example.net',
    imapPassword: 'zwei',
  },
}

test('mehrere Testnachrichten haben eigene Zugänge, Abstände, Verläufe und Alarme', async (t) => {
  let next = runOf()
  let late: Record<string, number> = {}
  const { relais, ctx, admin, asked } = await open(t, () => ({ run: { ...next, at: Date.now(), ref: crypto.randomUUID() }, late }))
  const first = (await admin.ask('POST', '/api/roundtrips', INPUT)).body.id as number
  const copied = {
    ...INPUT,
    name: '',
    copy: first,
    config: { ...INPUT.config, minutes: 5, to: 'mia@example.org', smtpPassword: '', imapPassword: '' },
  }
  const second = (await admin.ask('POST', '/api/roundtrips', copied)).body.id as number
  assert.deepEqual(
    [ctx.roundtrips.find(second).config.smtpPassword, ctx.roundtrips.find(second).config.from, ctx.roundtrips.find(second).name],
    ['eins', 'test@example.com', 'mia@example.org'],
  )
  assert.doesNotMatch((await ctx.db.value<string>('SELECT config FROM roundtrips WHERE id = 1'))!, /eins|zwei/)
  const listed = (await admin.ask('GET', '/api/roundtrips')).body.items
  assert.deepEqual(listed[0].config.smtpPassword, { set: true })

  assert.match(german((await admin.ask('POST', `/api/roundtrips/${first}/run`)).body.message), /Angekommen nach 3/)
  const kept = { ...INPUT, config: { smtpPassword: '', to: 'lea@example.net' } }
  await admin.ask('PUT', `/api/roundtrips/${first}`, kept)
  assert.equal(ctx.roundtrips.find(first).config.smtpPassword, 'eins')
  assert.match((await admin.ask('POST', '/api/roundtrips', { ...INPUT, config: { ...INPUT.config, to: 'lea' } })).body.error, /Zieladresse/)

  next = runOf({ ok: false, fault: 'missing', deliverMs: null, error: 'Nach 4 Minuten noch nicht angekommen' })
  assert.match((await admin.ask('POST', `/api/roundtrips/${second}/run`)).body.error, /noch nicht angekommen/)
  assert.deepEqual([ctx.roundtrips.runs(first).length, ctx.roundtrips.runs(second).length], [1, 1])
  const subjects = async () =>
    (await ctx.db.all<{ subject: string }>("SELECT subject FROM incidents WHERE rule = 'roundtrip' AND resolved_at IS NULL")).map(
      (row) => row.subject,
    )
  await relais.alerts.evaluate()
  assert.deepEqual(await subjects(), [String(second)])

  const lost = ctx.roundtrips.runs(second)[0]!
  next = runOf()
  late = { [lost.ref]: lost.at + 7 * MINUTE }
  await admin.ask('POST', `/api/roundtrips/${second}/run`)
  assert.deepEqual(asked.at(-1), { to: 'mia@example.org', missing: [lost.ref] })
  assert.equal(ctx.roundtrips.runs(second)[1]!.lateMs, 7 * MINUTE)

  const services = (await admin.ask('GET', '/api/services')).body
  assert.deepEqual(
    services.roundtrips.map((entry: { name: string; runs: unknown[] }) => [entry.name, entry.runs.length]),
    [
      ['Direkt', 1],
      ['mia@example.org', 2],
    ],
  )
  const metrics = await prometheus(ctx)
  assert.match(metrics, /relais_roundtrip_up\{id="1",name="Direkt"\} 1/)
  assert.match(metrics, /relais_roundtrip_seconds\{id="2",name="mia@example.org"\} 3/)
  assert.equal((await admin.ask('DELETE', `/api/roundtrips/${second}`)).status, 200)
  assert.deepEqual(ctx.roundtrips.runs(second), [])
  assert.equal(
    ctx.scheduler.status().some((job) => job.id === `services.roundtrip.${second}`),
    false,
  )
  assert.equal((await admin.ask('DELETE', `/api/roundtrips/${second}`)).status, 400)
})

test('langsam, im Spam oder am Ziel gescheitert meldet Relais jeweils anders', async (t) => {
  let next = runOf({ deliverMs: 90_000 })
  const { relais, ctx, admin } = await open(t, () => ({ run: { ...next, at: Date.now() }, late: {} }))
  const { id } = (await admin.ask('POST', '/api/roundtrips', INPUT)).body
  const titles = async () => {
    await admin.ask('POST', `/api/roundtrips/${id}/run`)
    await relais.alerts.evaluate()
    const { open: found } = (await admin.ask('GET', '/api/incidents')).body
    return found
      .filter((entry: { rule: string }) => entry.rule === 'roundtrip')
      .map((entry: { title: string; severity: string }) => [german(entry.title), entry.severity])
  }
  assert.deepEqual(await titles(), [['Testnachricht Direkt ist langsam', 'warning']])
  next = runOf({ spam: true })
  assert.deepEqual(await titles(), [['Testnachricht Direkt landet im Spam-Ordner', 'warning']])
  next = runOf({ ok: false, fault: 'receive', deliverMs: null, error: 'Empfang fehlgeschlagen: Anmeldung abgelehnt' })
  assert.deepEqual(await titles(), [['Ziel der Testnachricht Direkt ist nicht erreichbar', 'warning']])
  next = runOf({ ok: false, fault: 'missing', deliverMs: null, error: 'Nach 4 Minuten noch nicht angekommen' })
  assert.deepEqual(await titles(), [['Testnachricht Direkt kam nicht an', 'critical']])
  await relais.alerts.updateRule('roundtrip', { params: { runs: 5 } })
  await ctx.db.run('DELETE FROM incidents')
  assert.deepEqual(await titles(), [])
  const { fields } = await relais.alerts.digest()
  assert.ok(fields.some(([name]) => name === 'Testnachrichten'))
})

test('nach einem Fehlschlag testet Relais dichter und kehrt danach zum Abstand zurück', async (t) => {
  let next = runOf({ ok: false, fault: 'missing', deliverMs: null })
  const { relais, ctx, admin } = await open(t, () => ({ run: { ...next, at: Date.now() }, late: {} }))
  const { id } = (await admin.ask('POST', '/api/roundtrips', INPUT)).body
  relais.start()
  const wait = async () => {
    await ctx.scheduler.trigger(`services.roundtrip.${id}`)
    return Math.round((ctx.roundtrips.nextAt(id)! - Date.now()) / MINUTE)
  }
  assert.equal(await wait(), 5)
  next = runOf()
  assert.equal(await wait(), 30)
})

test('die Testnachricht aus einer älteren Version zieht mit Zugang, Grenze und Verlauf um', async (t) => {
  const { ctx } = await open(t, () => ({ run: runOf(), late: {} }))
  const { enabled: _, ...old } = {
    enabled: true,
    ...DEFAULTS,
    smtpHost: 'mail.example.com',
    smtpUser: 'test@example.com',
    to: 'lea@example.net',
  }
  const stored = {
    ...old,
    enabled: true,
    imapHost: 'imap.example.net',
    smtpPassword: ctx.vault.seal('eins'),
    imapPassword: ctx.vault.seal('zwei'),
  }
  await ctx.db.run('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)', ['roundtrip', JSON.stringify(stored), 1])
  await ctx.db.run("UPDATE rules SET params = ? WHERE type = 'roundtrip'", [JSON.stringify({ seconds: 45 })])
  await ctx.gauges.record('roundtrip.deliver', 3)
  const past = { at: 1, ok: false, sendMs: 400, deliverMs: null, spf: null, dkim: null, dmarc: null }
  await ctx.snapshots.put('roundtrip', [
    { ...past, ok: true, deliverMs: 900, error: null },
    { ...past, error: 'Nach 4 Minuten noch nicht angekommen' },
    { ...past, sendMs: null, error: 'Versand fehlgeschlagen: x' },
    { ...past, error: 'Empfang fehlgeschlagen: x' },
  ])
  await ctx.roundtrips.load()
  const [item] = ctx.roundtrips.all()
  assert.deepEqual(
    [item!.name, item!.enabled, item!.config.seconds, item!.config.from, item!.config.smtpPassword, item!.config.imapPassword],
    ['lea@example.net', true, 45, 'test@example.com', 'eins', 'zwei'],
  )
  assert.deepEqual(
    ctx.roundtrips.runs(item!.id).map((run) => run.fault),
    [null, 'missing', 'send', 'receive'],
  )
  assert.equal(await ctx.db.value("SELECT count(*) FROM settings WHERE key = 'roundtrip'"), 0)
  assert.equal(await ctx.db.value("SELECT dim FROM gauges WHERE metric = 'roundtrip.deliver'"), String(item!.id))
  assert.equal(ctx.snapshots.data('roundtrip'), null)
  await ctx.roundtrips.load()
  assert.equal(ctx.roundtrips.all().length, 1)
})
