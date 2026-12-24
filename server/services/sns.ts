import { X509Certificate, createVerify } from 'node:crypto'
import { z } from 'zod'
import { m } from '../../shared/speech.ts'
import { http, parseJson } from '../lib/http.ts'
import { Problem } from '../../shared/problem.ts'
import { HookRefused } from './driver.ts'
import type { SesEvent } from './ses.ts'

const Envelope = z.object({
  Type: z.enum(['Notification', 'SubscriptionConfirmation', 'UnsubscribeConfirmation']),
  MessageId: z.string(),
  TopicArn: z.string().startsWith('arn:aws'),
  Subject: z.string().nullish(),
  Message: z.string(),
  Timestamp: z.string(),
  Token: z.string().optional(),
  SubscribeURL: z.string().optional(),
  SignatureVersion: z.enum(['1', '2']),
  Signature: z.string(),
  SigningCertURL: z.string(),
})

export type SnsEnvelope = z.output<typeof Envelope>
export type CertificateLoader = (url: string) => Promise<string>

const SNS_HOST = /^sns\.[a-z0-9-]{3,}\.amazonaws\.com(\.cn)?$/
const SIGNED = {
  Notification: ['Message', 'MessageId', 'Subject', 'Timestamp', 'TopicArn', 'Type'],
  SubscriptionConfirmation: ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type'],
  UnsubscribeConfirmation: ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type'],
} as const

const certificates = new Map<string, string>()

export function isSnsUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && SNS_HOST.test(url.hostname) && url.port === '' && url.username === ''
  } catch {
    return false
  }
}

async function loadCertificate(url: string): Promise<string> {
  const cached = certificates.get(url)
  if (cached) return cached
  const response = await http(url, { timeout: 10_000, maxBytes: 64 * 1024 })
  if (response.status !== 200) throw new Problem(m`Zertifikat von Amazon SNS ist nicht abrufbar`)
  if (certificates.size > 20) certificates.clear()
  certificates.set(url, response.text)
  return response.text
}

export function canonical(envelope: SnsEnvelope): string {
  return SIGNED[envelope.Type]
    .filter((field) => envelope[field] !== undefined && envelope[field] !== null)
    .map((field) => `${field}\n${envelope[field]}\n`)
    .join('')
}

export async function readEnvelope(body: string, load: CertificateLoader = loadCertificate, now = Date.now()): Promise<SnsEnvelope> {
  const parsed = Envelope.safeParse(parseJson(body))
  if (!parsed.success) throw new HookRefused(m`Das ist keine SNS-Nachricht`)
  const envelope = parsed.data
  if (!isSnsUrl(envelope.SigningCertURL) || !new URL(envelope.SigningCertURL).pathname.endsWith('.pem'))
    throw new HookRefused(m`Zertifikat stammt nicht von Amazon SNS`)
  const pem = await load(envelope.SigningCertURL)
  const certificate = new X509Certificate(pem)
  if (now < Date.parse(certificate.validFrom) || now > Date.parse(certificate.validTo))
    throw new HookRefused(m`Zertifikat von Amazon SNS ist abgelaufen`)
  const verifier = createVerify(envelope.SignatureVersion === '1' ? 'RSA-SHA1' : 'RSA-SHA256')
  verifier.update(canonical(envelope), 'utf8')
  if (!verifier.verify(certificate.publicKey, envelope.Signature, 'base64'))
    throw new HookRefused(m`Signatur der SNS-Nachricht ist ungültig`)
  return envelope
}

export async function confirmSubscription(envelope: SnsEnvelope): Promise<void> {
  if (!envelope.SubscribeURL || !isSnsUrl(envelope.SubscribeURL)) throw new HookRefused(m`Bestätigungslink stammt nicht von Amazon SNS`)
  const response = await http(envelope.SubscribeURL, { timeout: 15_000, maxBytes: 256 * 1024 })
  if (response.status >= 400) throw new HookRefused(m`Amazon SNS lehnt die Bestätigung ab (HTTP ${response.status})`)
}

export function eventFromMessage(message: string): SesEvent | null {
  const event = parseJson<SesEvent>(message)
  if (!event?.mail?.messageId || !(event.eventType ?? event.notificationType)) return null
  return Number.isNaN(Date.parse(event.mail.timestamp)) ? null : event
}

export function eventFromQueue(body: string): SesEvent | null {
  const outer = parseJson<{ Type?: string; Message?: string; detail?: unknown }>(body)
  if (outer?.Type === 'Notification' && typeof outer.Message === 'string') return eventFromMessage(outer.Message)
  return eventFromMessage(body)
}
