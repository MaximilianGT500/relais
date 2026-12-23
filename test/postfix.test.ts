import assert from 'node:assert/strict'
import { test } from 'node:test'
import { deliveriesOf, openRelais, readPostfixFixture, type DeliveryView } from './helpers.ts'

const EXPECTED: [string, string, string, string | null, string | null, number][] = [
  ['ok1@gmail.test', 'delivered', 'out', null, null, 1],
  ['ok3@gmail.test', 'delivered', 'out', null, null, 1],
  ['ok4@outlook.test', 'delivered', 'out', null, null, 1],
  ['ok2@ses.test', 'delivered', 'out', null, null, 1],
  ['grey1@outlook.test', 'delivered', 'out', null, null, 2],
  ['unknown1@gmail.test', 'bounced', 'out', 'mailbox_unknown', 'hard', 1],
  ['unknown3@gmail.test', 'bounced', 'out', 'mailbox_unknown', 'hard', 1],
  ['block1@outlook.test', 'bounced', 'out', 'reputation', 'block', 1],
  ['auth1@gmail.test', 'bounced', 'out', 'authentication', 'block', 1],
  ['voll1@gmail.test', 'expired', 'out', 'mailbox_full', 'soft', 5],
  ['rate1@gmail.test', 'expired', 'out', 'rate_limited', 'soft', 4],
  ['lea1@down.test', 'deleted', 'out', 'connection', 'soft', 2],
]

function check(rows: DeliveryView[]) {
  for (const [rcpt, status, direction, category, kind, attempts] of EXPECTED) {
    const found = rows.find((row) => row.rcpt === rcpt)
    assert.ok(found, `${rcpt} fehlt`)
    assert.deepEqual({ ...found }, { rcpt, status, direction, category, kind, attempts })
  }
}

test('ein echter Postfix-Mitschnitt ergibt für jeden Empfänger das richtige Ende', async () => {
  const relais = openRelais()
  relais.ctx.postfix.ingest(readPostfixFixture())
  check(deliveriesOf(relais))
  await relais.close()
})

test('das Ergebnis hängt nicht davon ab, in welchen Häppchen die Zeilen ankommen', async () => {
  const relais = openRelais()
  for (const line of readPostfixFixture()) relais.ctx.postfix.ingest([line])
  check(deliveriesOf(relais))
  await relais.close()
})

test('Nachrichten überstehen einen Neustart mitten in der Zustellung', async () => {
  const first = openRelais()
  const lines = readPostfixFixture()
  const { PostfixIngest } = await import('../server/ingest/postfix.ts')
  for (let index = 0; index < lines.length; index += 10) {
    const fresh = new PostfixIngest(first.ctx.ledger, { expectSesEvents: () => false, keepLogs: () => false })
    fresh.ingest(lines.slice(index, index + 10))
  }
  check(deliveriesOf(first))
  await first.close()
})

test('Fehlerberichte gehören zur ursprünglichen Nachricht und zählen nicht als Versand', async () => {
  const relais = openRelais()
  relais.ctx.postfix.ingest(readPostfixFixture())
  const { db } = relais.ctx
  const reports = db.all<{ parent: number | null; direction: string }>("SELECT parent, direction FROM messages WHERE service = 'dsn'")
  assert.ok(reports.length >= 6)
  assert.ok(reports.every((row) => row.direction === 'system' && row.parent !== null))
  assert.equal(db.value("SELECT count(*) FROM stats WHERE direction = 'system' AND domain <> ''"), 0)
  await relais.close()
})

test('Abweisungen am Eingang nennen Grund und Empfänger', async () => {
  const relais = openRelais()
  relais.ctx.postfix.ingest(readPostfixFixture())
  const rows = deliveriesOf(relais)
  const reasons = (rcpt: string) =>
    rows.filter((row) => row.rcpt === rcpt && ['rejected', 'postponed'].includes(row.status)).map((row) => `${row.status} ${row.category}`)
  assert.deepEqual(reasons('niemand@example.com'), ['postponed sender_domain', 'rejected recipient_unknown'])
  assert.deepEqual(reasons('fremd@example.net'), ['postponed sender_domain', 'postponed relay_denied'])
  assert.deepEqual(reasons('mia@example.com'), ['postponed sender_domain', 'postponed sender_domain', 'rejected spam'])
  await relais.close()
})

test('die Statistik stimmt immer mit den gespeicherten Zustellungen überein', async () => {
  const relais = openRelais()
  relais.ctx.postfix.ingest(readPostfixFixture())
  const { db } = relais.ctx
  const counted = db.all(
    "SELECT direction, status, coalesce(category, '') AS category, count(*) AS n FROM deliveries GROUP BY 1, 2, 3 ORDER BY 1, 2, 3",
  )
  const stats = db.all('SELECT direction, status, category, sum(n) AS n FROM stats GROUP BY 1, 2, 3 HAVING sum(n) <> 0 ORDER BY 1, 2, 3')
  assert.deepEqual(stats, counted)
  await relais.close()
})

test('falsche Anmeldungen landen mit Adresse und Benutzer in der Liste', async () => {
  const relais = openRelais()
  relais.ctx.postfix.ingest(readPostfixFixture())
  const rows = relais.ctx.db.all<{ user: string; ip: string }>('SELECT user, ip FROM auth_failures')
  assert.deepEqual(
    rows.map((row) => ({ ...row })),
    [{ user: 'emi@example.com', ip: '127.0.0.1' }],
  )
  await relais.close()
})

test('fremde und kaputte Zeilen werden übergangen', async () => {
  const relais = openRelais()
  const messages = [
    '',
    ':',
    'ABC',
    '0123456789: ',
    '4XyZ12345678: to=<',
    'warning: ',
    '4988FD0D3B: to=<mia@example.net>, relay=',
    '😀',
    'NOQUEUE: reject: ',
    'NOQUEUE: reject: RCPT from [',
    'statistics: max connection rate 1/60s',
  ]
  relais.ctx.postfix.ingest(
    messages.map((message, index) => ({ time: 1_798_000_000_000 + index, program: 'postfix/smtp', priority: 'info', message })),
  )
  assert.equal(deliveriesOf(relais).length, 0)
  await relais.close()
})
