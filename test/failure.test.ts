import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { FailureCategory, FailureKind } from '../shared/failures.ts'
import type { RejectReason } from '../shared/rejects.ts'
import { classifyFailure, classifyReject, splitReply } from '../server/parsers/failure.ts'
import { detectProvider } from '../server/parsers/provider.ts'

const REPLIES: [FailureCategory, FailureKind, string | null, string][] = [
  [
    'mailbox_unknown',
    'hard',
    '5.1.1',
    "host gmail-smtp-in.l.google.com[142.250.27.26] said: 550-5.1.1 The email account that you tried to reach does not exist. Please try 550-5.1.1 double-checking the recipient's email address for typos or 550-5.1.1 unnecessary spaces. 550 5.1.1 https://support.google.com/mail/?p=NoSuchUser - gsmtp (in reply to RCPT TO command)",
  ],
  [
    'mailbox_disabled',
    'hard',
    '5.2.1',
    'host gmail-smtp-in.l.google.com[142.250.27.26] said: 550-5.2.1 The email account that you tried to reach is inactive. - gsmtp (in reply to RCPT TO command)',
  ],
  [
    'mailbox_full',
    'soft',
    '4.2.2',
    'host gmail-smtp-in.l.google.com[142.250.27.26] said: 452-4.2.2 The email account that you tried to reach is over quota. - gsmtp (in reply to RCPT TO command)',
  ],
  [
    'authentication',
    'block',
    '5.7.26',
    'host gmail-smtp-in.l.google.com[142.250.27.26] said: 550-5.7.26 This mail has been blocked because the sender is unauthenticated. (in reply to end of DATA command)',
  ],
  [
    'reverse_dns',
    'block',
    '5.7.25',
    'host gmail-smtp-in.l.google.com[142.250.27.26] said: 550-5.7.25 [203.0.113.25] The IP address sending this message does not have a PTR record setup (in reply to end of DATA command)',
  ],
  [
    'rate_limited',
    'soft',
    '4.7.28',
    'host gmail-smtp-in.l.google.com[142.250.27.26] said: 421-4.7.28 Gmail has detected an unusual rate of unsolicited email originating from your IP address. (in reply to end of DATA command)',
  ],
  [
    'spam_content',
    'block',
    '5.7.1',
    'host gmail-smtp-in.l.google.com[142.250.27.26] said: 550-5.7.1 [203.0.113.25] Our system has detected that this message is likely unsolicited mail. (in reply to end of DATA command)',
  ],
  [
    'reputation',
    'block',
    '4.7.0',
    'host gmail-smtp-in.l.google.com[142.250.27.26] said: 421-4.7.0 Our system has detected that this message is suspicious due to the very low reputation of the sending IP address. (in reply to end of DATA command)',
  ],
  [
    'rate_limited',
    'soft',
    '4.2.1',
    'host gmail-smtp-in.l.google.com[142.250.27.26] said: 450-4.2.1 The user you are trying to contact is receiving mail at a rate that prevents additional messages from being delivered. (in reply to RCPT TO command)',
  ],
  [
    'spam_content',
    'block',
    '5.7.0',
    'host gmail-smtp-in.l.google.com[142.250.27.26] said: 552-5.7.0 This message was blocked because its content presents a potential security issue. (in reply to end of DATA command)',
  ],
  [
    'mailbox_unknown',
    'hard',
    '5.4.1',
    'host example-com.mail.protection.outlook.com[52.101.68.0] said: 550 5.4.1 Recipient address rejected: Access denied. For more information see https://aka.ms/EXOSmtpErrors (in reply to RCPT TO command)',
  ],
  [
    'reputation',
    'block',
    '5.7.606',
    'host example-com.mail.protection.outlook.com[52.101.68.0] said: 550 5.7.606 Access denied, banned sending IP [203.0.113.25]. (in reply to RCPT TO command)',
  ],
  [
    'reputation',
    'block',
    '5.7.1',
    "host outlook-com.olc.protection.outlook.com[52.101.8.1] said: 550 5.7.1 Unfortunately, messages from [203.0.113.25] weren't sent. Please contact your Internet service provider since part of their network is on our block list (S3150). (in reply to MAIL FROM command)",
  ],
  [
    'rate_limited',
    'soft',
    '4.7.650',
    'host outlook-com.olc.protection.outlook.com[52.101.8.1] said: 451 4.7.650 The mail server [203.0.113.25] has been temporarily rate limited due to IP reputation. (S775) (in reply to MAIL FROM command)',
  ],
  [
    'mailbox_unknown',
    'hard',
    '5.5.0',
    'host outlook-com.olc.protection.outlook.com[52.101.8.1] said: 550 5.5.0 Requested action not taken: mailbox unavailable (S2017062302). (in reply to RCPT TO command)',
  ],
  [
    'authentication',
    'block',
    '5.7.515',
    "host outlook-com.olc.protection.outlook.com[52.101.8.1] said: 550 5.7.515 Access denied, sending domain example.com doesn't meet the required authentication level. (in reply to end of DATA command)",
  ],
  [
    'authentication',
    'block',
    '5.7.509',
    'host outlook-com.olc.protection.outlook.com[52.101.8.1] said: 550 5.7.509 Access denied, sending domain example.com does not pass DMARC verification and has a DMARC policy of reject. (in reply to end of DATA command)',
  ],
  [
    'mailbox_unknown',
    'hard',
    '5.1.10',
    'host example-com.mail.protection.outlook.com[52.101.68.0] said: 550 5.1.10 RESOLVER.ADR.RecipientNotFound; Recipient mia@example.com not found by SMTP address lookup (in reply to end of DATA command)',
  ],
  [
    'server_busy',
    'soft',
    '4.7.500',
    'host example-com.mail.protection.outlook.com[52.101.68.0] said: 451 4.7.500 Server busy. Please try again later from [203.0.113.25]. (in reply to end of DATA command)',
  ],
  [
    'authentication',
    'block',
    '5.7.23',
    'host example-com.mail.protection.outlook.com[52.101.68.0] said: 550 5.7.23 The message was rejected because of Sender Policy Framework violation (in reply to RCPT TO command)',
  ],
  [
    'mailbox_unknown',
    'hard',
    null,
    'host mx00.gmx.net[212.227.15.9] said: 550 Requested action not taken: mailbox unavailable For explanation visit https://postmaster.gmx.net/en/error-messages (in reply to RCPT TO command)',
  ],
  [
    'blocklisted',
    'block',
    null,
    'host mx00.gmx.net[212.227.15.9] refused to talk to me: 554-gmx.net (mxgmx016) Nemesis ESMTP Service not available 554-No SMTP service 554-IP address is black listed. 554 For explanation visit https://postmaster.gmx.net',
  ],
  [
    'reverse_dns',
    'block',
    null,
    'host mx-ha03.web.de[212.227.15.17] refused to talk to me: 554-web.de (mxweb104) Nemesis ESMTP Service not available 554-No SMTP service 554-Bad DNS PTR resource record.',
  ],
  [
    'policy',
    'block',
    null,
    'host mx00.gmx.net[212.227.15.9] said: 550-Reject due to policy restrictions. 550 For explanation visit https://postmaster.gmx.net (in reply to end of DATA command)',
  ],
  [
    'reputation',
    'block',
    null,
    'host mx00.t-online.de[194.25.134.8] refused to talk to me: 554 IP=203.0.113.25 - A problem occurred. (Ask your postmaster for help or to contact tosa@rx.t-online.de to clarify.)',
  ],
  [
    'reputation',
    'block',
    '4.7.0',
    'host mta5.am0.yahoodns.net[98.136.96.74] refused to talk to me: 421 4.7.0 [TSS04] Messages from 203.0.113.25 temporarily deferred due to unexpected volume or user complaints',
  ],
  [
    'policy',
    'block',
    '5.7.9',
    'host mta5.am0.yahoodns.net[98.136.96.74] said: 554 5.7.9 Message not accepted for policy reasons. (in reply to end of DATA command)',
  ],
  [
    'mailbox_unknown',
    'hard',
    null,
    "host mta5.am0.yahoodns.net[98.136.96.74] said: 554 delivery error: dd This user doesn't have a yahoo.com account (lea@example.org) [0] (in reply to end of DATA command)",
  ],
  [
    'reputation',
    'block',
    '5.7.1',
    'host mx01.mail.icloud.com[17.57.152.5] said: 554 5.7.1 [HM08] Message rejected due to local policy. (in reply to end of DATA command)',
  ],
  [
    'authentication',
    'block',
    '5.7.1',
    "host mx01.mail.icloud.com[17.57.152.5] said: 554 5.7.1 Your message was rejected due to example.com's DMARC policy. (in reply to end of DATA command)",
  ],
  [
    'blocklisted',
    'block',
    '5.7.1',
    'host mx.example.net[192.0.2.10] said: 554 5.7.1 Service unavailable; Client host [203.0.113.25] blocked using zen.spamhaus.org; https://www.spamhaus.org/query/ip/203.0.113.25 (in reply to RCPT TO command)',
  ],
  [
    'relay_denied',
    'hard',
    '5.7.1',
    'host mx.example.net[192.0.2.10] said: 554 5.7.1 <mia@example.net>: Relay access denied (in reply to RCPT TO command)',
  ],
  [
    'mailbox_unknown',
    'hard',
    '5.1.1',
    'host mx.example.net[192.0.2.10] said: 550 5.1.1 <mia@example.net>: Recipient address rejected: User unknown in virtual mailbox table (in reply to RCPT TO command)',
  ],
  [
    'policy',
    'block',
    '4.1.8',
    'host mx.example.net[192.0.2.10] said: 450 4.1.8 <emi@example.com>: Sender address rejected: Domain not found (in reply to RCPT TO command)',
  ],
  [
    'reverse_dns',
    'block',
    '4.7.1',
    'host mx.example.net[192.0.2.10] said: 450 4.7.1 <mail.example.com>: Helo command rejected: Host not found (in reply to RCPT TO command)',
  ],
  [
    'server_busy',
    'soft',
    '4.3.0',
    'host mx.example.net[192.0.2.10] said: 451 4.3.0 <mia@example.net>: Temporary lookup failure (in reply to RCPT TO command)',
  ],
  [
    'server_busy',
    'soft',
    '4.3.1',
    'host mx.example.net[192.0.2.10] said: 452 4.3.1 Insufficient system storage (in reply to MAIL FROM command)',
  ],
  ['connection', 'soft', '4.4.1', 'connect to mx.example.net[192.0.2.10]:25: Connection timed out'],
  [
    'connection',
    'soft',
    '4.4.2',
    'lost connection with mx.example.net[192.0.2.10] while sending end of data -- message may be sent more than once',
  ],
  ['connection', 'soft', '4.4.2', 'conversation with mx.example.net[192.0.2.10] timed out while sending RCPT TO'],
  [
    'domain_unknown',
    'hard',
    '5.4.4',
    'Host or domain name not found. Name service error for name=example.invalid type=AAAA: Host not found',
  ],
  ['dns', 'soft', '4.4.3', 'Host or domain name not found. Name service error for name=mx.example.net type=A: Host not found, try again'],
  ['domain_no_mail', 'hard', '5.1.0', 'Domain example.com does not accept mail (nullMX)'],
  ['loop', 'hard', '5.4.6', 'mail for example.org loops back to myself'],
  ['tls', 'soft', '4.7.5', 'Server certificate not trusted'],
  ['tls', 'soft', '4.7.4', 'TLS is required, but was not offered by host mx.example.net[192.0.2.10]'],
  ['too_large', 'hard', '5.3.4', 'message size 52428800 exceeds size limit 26214400 of server mx.example.net[192.0.2.10]'],
  [
    'spam_content',
    'block',
    '5.7.1',
    'host mx.example.net[192.0.2.10] said: 554 5.7.1 Message contains spam or virus (in reply to end of DATA command)',
  ],
  [
    'login_failed',
    'soft',
    '4.7.8',
    'SASL authentication failed; server email-smtp.eu-central-1.amazonaws.com[3.120.0.1] said: 535 Authentication Credentials Invalid',
  ],
  [
    'rate_limited',
    'soft',
    null,
    'host email-smtp.eu-central-1.amazonaws.com[3.120.0.1] said: 454 Throttling failure: Maximum sending rate exceeded. (in reply to end of DATA command)',
  ],
  [
    'greylisted',
    'soft',
    '4.2.0',
    'host mx.example.net[192.0.2.10] said: 450 4.2.0 <mia@example.net>: Recipient address rejected: Greylisted, see http://postgrey.schweikert.ch/help/example.net.html (in reply to RCPT TO command)',
  ],
  ['greylisted', 'soft', '4.7.1', 'host mx.example.net[192.0.2.10] said: 451 4.7.1 Try again later (in reply to end of DATA command)'],
  ['mailbox_unknown', 'hard', '5.1.0', 'host mx.example.net[192.0.2.10] said: 550 #5.1.0 Address rejected. (in reply to RCPT TO command)'],
  ['mailbox_unknown', 'hard', null, 'host mx.example.net[192.0.2.10] said: 550 No Such User Here (in reply to RCPT TO command)'],
  [
    'policy',
    'block',
    null,
    'host mx.example.net[192.0.2.10] said: 550 Administrative prohibition - envelope blocked (in reply to RCPT TO command)',
  ],
  [
    'suppressed',
    'block',
    null,
    'Amazon SES did not send the message to this address because it is on the suppression list for your account.',
  ],
]

test('ordnet echte Antworten der richtigen Ursache zu', () => {
  for (const [category, kind, dsn, text] of REPLIES) {
    const result = classifyFailure({ text, dsn })
    assert.equal(result.category, category, text)
    assert.equal(result.kind, kind, text)
    assert.equal(result.dsn, dsn, text)
  }
})

test('zerlegt eine mehrzeilige Antwort in Code, Phase und Text', () => {
  const reply = splitReply(REPLIES[0]![3])
  assert.equal(reply.code, 550)
  assert.equal(reply.dsn, '5.1.1')
  assert.equal(reply.host, 'gmail-smtp-in.l.google.com')
  assert.equal(reply.phase, 'RCPT TO')
  assert.ok(!/550/.test(reply.text), reply.text)
  assert.ok(reply.text.startsWith('The email account that you tried to reach does not exist.'))
})

test('ordnet Abweisungen am eigenen Server zu', () => {
  const cases: [RejectReason, string][] = [
    ['spam', 'Spam message rejected'],
    ['relay_denied', '<lea@example.net>: Relay access denied'],
    ['recipient_unknown', '<niemand@example.com>: Recipient address rejected: User unknown in virtual mailbox table'],
    ['sender_domain', '<a@example.invalid>: Sender address rejected: Domain not found'],
    ['client_listed', 'Service unavailable; client [198.51.100.7] blocked using zen.spamhaus.org'],
    ['sender_forbidden', '<lea@example.com>: Sender address rejected: not owned by user mia@example.com'],
    ['greylisted', 'Greylisted, please try again later'],
    ['rate_limited', 'Rate limit exceeded'],
    ['virus', 'ClamAV FOUND VIRUS "Eicar-Signature"'],
    ['temporary', 'Service unavailable - try again later'],
  ]
  for (const [reason, text] of cases) assert.equal(classifyReject(text), reason, text)
})

test('erkennt Anbieter am Zielserver, auch bei eigener Domain', () => {
  assert.equal(detectProvider('aspmx.l.google.com', 'example.org'), 'google')
  assert.equal(detectProvider('example-org.mail.protection.outlook.com', 'example.org'), 'microsoft')
  assert.equal(detectProvider('mx00.kundenserver.de', 'example.org'), 'ionos')
  assert.equal(detectProvider('email-smtp.eu-central-1.amazonaws.com', 'web.de'), 'gmx')
  assert.equal(detectProvider('mx.example.net', 'example.net'), 'other')
  assert.equal(detectProvider('smtp-relay.brevo.com', 'example.org'), 'ionos', 'gelernter Anbieter')
})
