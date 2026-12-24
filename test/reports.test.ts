import assert from 'node:assert/strict'
import { test } from 'node:test'
import { gzipSync } from 'node:zlib'
import { strToU8, zipSync } from 'fflate'
import { applyReturned, nameSenders, storeReport } from '../server/ingest/reports.ts'
import { readReports } from '../server/parsers/reports.ts'
import { readIntake } from '../server/sources/imap.ts'
import { deliveriesOf, FakeNetwork, openRelais, readPostfixFixture } from './helpers.ts'

const DMARC = `<?xml version="1.0"?>
<feedback>
  <report_metadata><org_name>google.com</org_name><report_id>77</report_id><date_range><begin>1797897600</begin><end>1797983999</end></date_range></report_metadata>
  <policy_published><domain>example.com</domain><p>quarantine</p><pct>100</pct></policy_published>
  <record>
    <row><source_ip>203.0.113.25</source_ip><count>41</count><policy_evaluated><disposition>none</disposition><dkim>pass</dkim><spf>pass</spf></policy_evaluated></row>
    <identifiers><header_from>example.com</header_from></identifiers>
    <auth_results><dkim><domain>example.net</domain><result>fail</result></dkim><dkim><domain>example.com</domain><result>pass</result><selector>dkim</selector></dkim><spf><domain>example.com</domain><result>pass</result></spf></auth_results>
  </record>
  <record>
    <row><source_ip>198.51.100.7</source_ip><count>3</count><policy_evaluated><disposition>quarantine</disposition><dkim>fail</dkim><spf>fail</spf></policy_evaluated></row>
    <identifiers><header_from>example.com</header_from></identifiers>
    <auth_results><spf><domain>example.org</domain><result>fail</result></spf></auth_results>
  </record>
</feedback>`

const TLS = JSON.stringify({
  'organization-name': 'Google Inc.',
  'report-id': 'tls-1',
  'date-range': { 'start-datetime': '2026-12-22T00:00:00Z', 'end-datetime': '2026-12-22T23:59:59Z' },
  policies: [
    {
      policy: { 'policy-type': 'sts', 'policy-domain': 'example.com' },
      summary: { 'total-successful-session-count': 120, 'total-failure-session-count': 2 },
      'failure-details': [{ 'result-type': 'certificate-expired', 'failed-session-count': 2, 'receiving-mx-hostname': 'mail.example.com' }],
    },
  ],
})

test('DMARC-Berichte werden als XML, GZIP und ZIP gelesen', () => {
  const variants = [
    strToU8(DMARC),
    new Uint8Array(gzipSync(DMARC)),
    zipSync({ 'bericht.xml': strToU8(DMARC), 'liesmich.txt': strToU8('x') }),
  ]
  for (const bytes of variants) {
    const [parsed] = readReports('bericht', bytes)
    assert.ok(parsed?.kind === 'dmarc')
    assert.equal(parsed.report.domain, 'example.com')
    assert.equal(parsed.report.rows.length, 2)
    assert.equal(parsed.report.rows[0]!.dkimDomain, 'example.com')
    assert.equal(parsed.report.rows[1]!.count, 3)
  }
})

test('TLS-Berichte werden gelesen, Unsinn wird abgelehnt', () => {
  const [parsed] = readReports('bericht.json.gz', new Uint8Array(gzipSync(TLS)))
  assert.ok(parsed?.kind === 'tls')
  assert.deepEqual(parsed.report.policies[0], {
    domain: 'example.com',
    type: 'sts',
    success: 120,
    failure: 2,
    failures: [{ type: 'certificate-expired', count: 2, host: 'mail.example.com' }],
  })
  assert.throws(() => readReports('x.xml', strToU8('<html></html>')), /Kein DMARC-Bericht/)
  assert.throws(() => readReports('x.txt', strToU8('Hallo')), /Unbekanntes Format/)
})

test('ein aufgeblähtes Archiv wird nicht entpackt', () => {
  const huge = new Uint8Array(60 * 1024 * 1024)
  assert.throws(() => readReports('bombe.gz', new Uint8Array(gzipSync(huge))))
  assert.throws(() => readReports('bombe.zip', zipSync({ 'a.xml': huge })), /zu groß/)
})

test('derselbe Bericht wird nur einmal gespeichert', async () => {
  const relais = await openRelais({}, new FakeNetwork({ 'PTR 203.0.113.25': ['mail.example.com'] }))
  const reports = [...readReports('a.xml', strToU8(DMARC)), ...readReports('b.json', strToU8(TLS))]
  for (const report of reports) assert.equal(await storeReport(relais.ctx, report), true)
  for (const report of reports) assert.equal(await storeReport(relais.ctx, report), false)
  assert.equal(await relais.ctx.db.value('SELECT sum(n) FROM dmarc_rows'), 44)
  assert.equal(await relais.ctx.db.value("SELECT host FROM dmarc_rows WHERE ip = '203.0.113.25'"), 'mail.example.com')
  await relais.close()
})

const lines = (...parts: string[]) => parts.join('\r\n')

function returned(messageId: string, rcpt: string) {
  return lines(
    'From: MAILER-DAEMON@example.net',
    'To: emi@example.com',
    'Subject: Undelivered Mail Returned to Sender',
    'MIME-Version: 1.0',
    'Content-Type: multipart/report; report-type=delivery-status; boundary="grenze"',
    '',
    '--grenze',
    'Content-Type: text/plain',
    '',
    'Leider unzustellbar.',
    '--grenze',
    'Content-Type: message/delivery-status',
    '',
    'Reporting-MTA: dns; mx.example.net',
    '',
    `Final-Recipient: rfc822; ${rcpt}`,
    'Action: failed',
    'Status: 5.1.1',
    'Remote-MTA: dns; mx.example.net',
    'Diagnostic-Code: smtp; 550 5.1.1 User unknown',
    '',
    '--grenze',
    'Content-Type: text/rfc822-headers',
    '',
    `Message-ID: <${messageId}>`,
    'Subject: Angebot',
    '',
    '--grenze--',
    '',
  )
}

test('eine spätere Fehlermail macht aus „zugestellt“ einen Bounce', async () => {
  const relais = await openRelais()
  await relais.ctx.postfix.ingest(readPostfixFixture())
  const id = (await relais.ctx.db.value<string>(
    "SELECT m.message_id FROM messages m JOIN deliveries d ON d.message = m.id WHERE d.rcpt = 'ok1@gmail.test'",
  ))!
  const intake = await readIntake(returned(id, 'ok1@gmail.test'))
  assert.equal(intake.returned.length, 1)
  assert.equal(await applyReturned(relais.ctx, intake.returned[0]!), true)
  assert.equal(await applyReturned(relais.ctx, intake.returned[0]!), false)
  const row = (await deliveriesOf(relais)).find((entry) => entry.rcpt === 'ok1@gmail.test')!
  assert.deepEqual([row.status, row.category], ['bounced', 'mailbox_unknown'])
  await relais.close()
})

test('Spam-Meldungen der Empfänger werden der Nachricht zugeordnet', async () => {
  const relais = await openRelais()
  await relais.ctx.postfix.ingest(readPostfixFixture())
  const id = (await relais.ctx.db.value<string>(
    "SELECT m.message_id FROM messages m JOIN deliveries d ON d.message = m.id WHERE d.rcpt = 'ok1@gmail.test'",
  ))!
  const intake = await readIntake(
    lines(
      'From: feedback@example.net',
      'MIME-Version: 1.0',
      'Content-Type: multipart/report; report-type=feedback-report; boundary="grenze"',
      '',
      '--grenze',
      'Content-Type: text/plain',
      '',
      'Beschwerde',
      '--grenze',
      'Content-Type: message/feedback-report',
      '',
      'Feedback-Type: abuse',
      'User-Agent: Test/1.0',
      'Original-Rcpt-To: ok1@gmail.test',
      '',
      '--grenze',
      'Content-Type: message/rfc822',
      '',
      `Message-ID: <${id}>`,
      'To: ok1@gmail.test',
      '',
      'Hallo',
      '--grenze--',
      '',
    ),
  )
  assert.equal(intake.returned[0]?.kind, 'complaint')
  assert.equal(await applyReturned(relais.ctx, intake.returned[0]!), true)
  assert.equal(await relais.ctx.db.value('SELECT count(*) FROM deliveries WHERE complaint_at IS NOT NULL'), 1)
  await relais.close()
})

test('Berichte ohne Servernamen bekommen ihn einmal nachgetragen', async (t) => {
  const network = new FakeNetwork({ 'PTR 203.0.113.25': ['Mail.Example.com.'] })
  const relais = await openRelais({}, network)
  t.after(() => relais.close())
  const { ctx } = relais
  const report = await ctx.db.insert('dmarc_reports', {
    hash: 'alt',
    org: 'Google',
    report_id: '1',
    domain: 'example.com',
    begin_at: 1,
    end_at: 2,
    policy: '{}',
    received_at: 3,
  })
  const row = { report, n: 1, disposition: 'none', dkim: 'pass', spf: 'pass' }
  await ctx.db.insert('dmarc_rows', { ...row, ip: '203.0.113.25' })
  await ctx.db.insert('dmarc_rows', { ...row, ip: '203.0.113.99' })
  await nameSenders(ctx)
  const hosts = await ctx.db.all<{ host: string | null }>('SELECT host FROM dmarc_rows ORDER BY ip')
  assert.deepEqual(
    hosts.map(({ host }) => host),
    ['mail.example.com', null],
  )
  const before = network.asked.length
  await nameSenders(ctx)
  assert.equal(network.asked.length, before)
})
