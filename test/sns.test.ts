import assert from 'node:assert/strict'
import { createSign } from 'node:crypto'
import { test } from 'node:test'
import { canonical, isSnsUrl, readEnvelope, type SnsEnvelope } from '../server/services/sns.ts'
import { issueCertificate } from './certificate.ts'

const NOW = Date.UTC(2026, 11, 23)
const DAY = 86_400_000
const { pem, key } = issueCertificate('sns.amazonaws.com', NOW - DAY, NOW + 30 * DAY)
const load = async () => pem

function signed(patch: Partial<SnsEnvelope> = {}): SnsEnvelope {
  const envelope = {
    Type: 'Notification',
    MessageId: '1',
    TopicArn: 'arn:aws:sns:eu-central-1:123456789012:relais',
    Message: '{"eventType":"Bounce"}',
    Timestamp: '2026-12-23T00:00:00.000Z',
    SignatureVersion: '2',
    Signature: '',
    SigningCertURL: 'https://sns.eu-central-1.amazonaws.com/SimpleNotificationService-1.pem',
    ...patch,
  } as SnsEnvelope
  envelope.Signature = createSign(envelope.SignatureVersion === '1' ? 'RSA-SHA1' : 'RSA-SHA256')
    .update(canonical(envelope))
    .sign(key, 'base64')
  return envelope
}

test('echte Signaturen beider Versionen werden angenommen', async () => {
  for (const SignatureVersion of ['1', '2'] as const) {
    const envelope = await readEnvelope(JSON.stringify(signed({ SignatureVersion })), load, NOW)
    assert.equal(envelope.MessageId, '1')
  }
  await readEnvelope(
    JSON.stringify(
      signed({
        Type: 'SubscriptionConfirmation',
        Token: 'abc',
        SubscribeURL: 'https://sns.eu-central-1.amazonaws.com/?Action=ConfirmSubscription',
      }),
    ),
    load,
    NOW,
  )
})

test('veränderte Nachrichten fallen durch', async () => {
  const envelope = { ...signed(), Message: '{"eventType":"Delivery"}' }
  await assert.rejects(readEnvelope(JSON.stringify(envelope), load, NOW), /Signatur/)
})

test('Zertifikate von fremden Adressen werden nie geladen', async () => {
  const loaded: string[] = []
  for (const SigningCertURL of [
    'https://sns.eu-central-1.amazonaws.com.example.net/a.pem',
    'http://sns.eu-central-1.amazonaws.com/a.pem',
    'https://emi:x@sns.eu-central-1.amazonaws.com/a.pem',
    'https://example.net/sns.eu-central-1.amazonaws.com/a.pem',
  ]) {
    await assert.rejects(
      readEnvelope(JSON.stringify(signed({ SigningCertURL })), async (url) => (loaded.push(url), pem), NOW),
      /Amazon SNS/,
    )
  }
  assert.deepEqual(loaded, [])
})

test('abgelaufene Zertifikate und Unsinn werden abgelehnt', async () => {
  await assert.rejects(readEnvelope(JSON.stringify(signed()), load, NOW + 60 * DAY), /abgelaufen/)
  await assert.rejects(readEnvelope('{}', load, NOW), /keine SNS-Nachricht/)
  await assert.rejects(readEnvelope('kaputt', load, NOW), /keine SNS-Nachricht/)
})

test('nur Adressen von Amazon SNS gelten als Bestätigungslink', () => {
  assert.equal(isSnsUrl('https://sns.eu-central-1.amazonaws.com/?Action=ConfirmSubscription'), true)
  assert.equal(isSnsUrl('https://sns.cn-north-1.amazonaws.com.cn/x'), true)
  assert.equal(isSnsUrl('https://evil.example/?u=sns.eu-central-1.amazonaws.com'), false)
  assert.equal(isSnsUrl('https://sns.eu-central-1.amazonaws.com:8443/x'), false)
})
