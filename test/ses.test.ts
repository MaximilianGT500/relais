import assert from 'node:assert/strict'
import { test } from 'node:test'
import { eventsOf, type SesEvent } from '../server/services/ses.ts'
import { eventFromQueue } from '../server/services/sns.ts'
import { deliveriesOf, openRelais, type TestRelais } from './helpers.ts'

const ID = '0107019a1b2c3d4e-11111111-2222-3333-4444-555555555555-000000'
const START = Date.UTC(2026, 11, 23, 10)
const stamp = (seconds: number) => new Date(START + seconds * 1000).toISOString()

const mail = (rcpt: string[]) => ({
  timestamp: stamp(0),
  messageId: ID,
  source: 'emi@example.com',
  destination: rcpt,
  commonHeaders: { from: ['Emi <emi@example.com>'], to: rcpt, subject: 'Neuigkeiten' },
})

const bounce = (
  rcpt: string,
  type = 'Permanent',
  subtype = 'General',
  code = 'smtp; 550 5.1.1 The email account that you tried to reach does not exist. - gsmtp',
): SesEvent => ({
  eventType: 'Bounce',
  mail: mail([rcpt]),
  bounce: {
    bounceType: type,
    bounceSubType: subtype,
    timestamp: stamp(3),
    bouncedRecipients: [{ emailAddress: rcpt, status: '5.1.1', action: 'failed', diagnosticCode: code }],
  },
})

async function viaPostfix(relais: TestRelais, rcpt: string) {
  const say = (program: string, message: string, seconds: number) => ({ time: START + seconds * 1000, program, priority: 'info', message })
  await relais.ctx.postfix.ingest([
    say('postfix/submission/smtpd', '4XyZ1234567890a: client=unknown[203.0.113.9], sasl_method=PLAIN, sasl_username=emi@example.com', 0),
    say('postfix/cleanup', '4XyZ1234567890a: message-id=<eins@example.com>', 0),
    say('postfix/qmgr', '4XyZ1234567890a: from=<emi@example.com>, size=900, nrcpt=1 (queue active)', 0),
    say(
      'postfix/smtp',
      `4XyZ1234567890a: to=<${rcpt}>, relay=email-smtp.eu-central-1.amazonaws.com[3.120.0.1]:587, delay=0.4, delays=0.1/0/0.2/0.1, dsn=2.0.0, status=sent (250 Ok ${ID})`,
      1,
    ),
    say('postfix/qmgr', '4XyZ1234567890a: removed', 1),
  ])
}

async function withEvents(): Promise<TestRelais> {
  const relais = await openRelais()
  await relais.ctx.services.add({
    type: 'ses',
    name: 'Amazon SES',
    enabled: true,
    config: {
      region: 'eu-central-1',
      accessKeyId: 'AKIAEXAMPLE',
      secretAccessKey: 'geheim',
      events: 'webhook',
      topics: 'arn:aws:sns:eu-central-1:123456789012:relais',
    },
  })
  return relais
}

const feed = (relais: TestRelais, events: SesEvent[]) =>
  relais.ctx.sending.ingest(relais.ctx.services.active('ses')[0]!, events.flatMap(eventsOf))

test('ein Bounce von SES landet bei der Nachricht aus Mailcow, egal was zuerst eintrifft', async () => {
  for (const order of ['postfix', 'ses'] as const) {
    const relais = await withEvents()
    if (order === 'ses') await feed(relais, [bounce('mia@gmail.com')])
    await viaPostfix(relais, 'mia@gmail.com')
    if (order === 'postfix') {
      assert.equal((await deliveriesOf(relais))[0]?.status, 'relayed')
      await feed(relais, [bounce('mia@gmail.com')])
    }
    assert.deepEqual(
      (await deliveriesOf(relais)).map((row) => ({ ...row })),
      [{ rcpt: 'mia@gmail.com', status: 'bounced', direction: 'out', category: 'mailbox_unknown', kind: 'hard', attempts: 1 }],
    )
    const { db } = relais.ctx
    assert.equal(await db.value('SELECT count(*) FROM messages'), 1, order)
    assert.equal(await db.value('SELECT provider FROM deliveries'), 'google')
    assert.deepEqual(
      (await db.all('SELECT status, sum(n) AS n FROM stats GROUP BY 1 HAVING sum(n) <> 0')).map((row) => ({ ...(row as object) })),
      [{ status: 'bounced', n: 1 }],
    )
    await relais.close()
  }
})

test('ohne SES-Ereignisse gilt die Annahme durch SES als zugestellt', async () => {
  const relais = await openRelais()
  await viaPostfix(relais, 'mia@gmail.com')
  assert.equal((await deliveriesOf(relais))[0]?.status, 'delivered')
  await relais.close()
})

test('Versand direkt über SES erscheint mit Absender und Betreff', async () => {
  const relais = await withEvents()
  await feed(relais, [
    { eventType: 'Send', mail: mail(['mia@gmail.com', 'lea@outlook.com']) },
    {
      eventType: 'Delivery',
      mail: mail(['mia@gmail.com', 'lea@outlook.com']),
      delivery: {
        timestamp: stamp(2),
        recipients: ['mia@gmail.com'],
        smtpResponse: '250 2.0.0 OK abc - gsmtp',
        processingTimeMillis: 1840,
      },
    },
  ])
  assert.deepEqual(
    (await deliveriesOf(relais)).map((row) => `${row.rcpt} ${row.status}`),
    ['lea@outlook.com relayed', 'mia@gmail.com delivered'],
  )
  const message = (await relais.ctx.db.get<{ sender: string; subject: string }>('SELECT sender, subject FROM messages'))!
  assert.deepEqual({ ...message }, { sender: 'emi@example.com', subject: 'Neuigkeiten' })
  await relais.close()
})

test('doppelt zugestellte Ereignisse zählen einmal', async () => {
  const relais = await withEvents()
  await feed(relais, [bounce('mia@gmail.com')])
  await feed(relais, [bounce('mia@gmail.com')])
  assert.equal(await relais.ctx.db.value('SELECT sum(n) FROM stats'), 1)
  await relais.close()
})

test('Untertypen von SES bestimmen den Grund', async () => {
  const cases = [
    ['Permanent', 'Suppressed', 'Amazon SES has suppressed sending to this address', 'suppressed', 'block'],
    ['Transient', 'MailboxFull', 'smtp; 452 4.2.2 over quota', 'mailbox_full', 'soft'],
    ['Transient', 'MessageTooLarge', 'smtp; 552 5.3.4 message too big', 'too_large', 'soft'],
    ['Transient', 'ContentRejected', 'smtp; 554 rejected', 'spam_content', 'block'],
  ] as const
  for (const [type, subtype, code, category, kind] of cases) {
    const relais = await withEvents()
    await feed(relais, [bounce('mia@gmail.com', type, subtype, code)])
    const row = (await deliveriesOf(relais))[0]!
    assert.deepEqual([row.category, row.kind], [category, kind], subtype)
    await relais.close()
  }
})

test('eine Beschwerde ändert den Status nicht, wird aber vermerkt', async () => {
  const relais = await withEvents()
  await viaPostfix(relais, 'mia@gmail.com')
  await feed(relais, [
    {
      eventType: 'Delivery',
      mail: mail(['mia@gmail.com']),
      delivery: { timestamp: stamp(2), recipients: ['mia@gmail.com'], smtpResponse: '250 2.0.0 OK' },
    },
    {
      notificationType: 'Complaint',
      mail: mail(['mia@gmail.com']),
      complaint: { timestamp: stamp(900), complainedRecipients: [{ emailAddress: 'mia@gmail.com' }], complaintFeedbackType: 'abuse' },
    },
  ])
  assert.equal((await deliveriesOf(relais))[0]?.status, 'delivered')
  assert.equal(await relais.ctx.db.value('SELECT complaint_at FROM deliveries'), START + 900_000)
  await relais.close()
})

test('Nachrichten aus SQS werden mit und ohne SNS-Hülle gelesen', () => {
  const event = bounce('mia@gmail.com')
  assert.equal(eventFromQueue(JSON.stringify(event))?.mail.messageId, ID)
  assert.equal(eventFromQueue(JSON.stringify({ Type: 'Notification', Message: JSON.stringify(event) }))?.mail.messageId, ID)
  assert.equal(eventFromQueue('{"hallo":1}'), null)
  assert.equal(eventFromQueue('kein json'), null)
})
