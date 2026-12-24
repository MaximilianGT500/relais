import { createHmac, createPublicKey, timingSafeEqual, verify } from 'node:crypto'
import { m } from '../../shared/speech.ts'
import { parseJson } from '../lib/http.ts'
import { HookRefused, type HookAnswer, type ServiceEvent } from './driver.ts'

const TOLERANCE = 15 * 60_000

export const answerTo = (events: (ServiceEvent | null)[]): HookAnswer => ({ events: events.filter((event) => event !== null) })

export const quoteLong = (json: string) =>
  json.replace(/"(?:[^"\\]|\\.)*"|(?<![\w.])-?\d{16,}(?![\w.])/g, (part) => (part.startsWith('"') ? part : `"${part}"`))

export function parseEvents<T>(raw: string): T[] {
  const body = quoteLong(raw)
  const parsed = parseJson<T | T[]>(body)
  if (parsed !== null) return (Array.isArray(parsed) ? parsed : [parsed]).filter((entry) => typeof entry === 'object' && entry !== null)
  const lines = body
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => parseJson<T>(line))
  if (lines.length === 0 || lines.includes(null)) throw new HookRefused(m`Das ist keine gültige Nachricht`)
  return lines as T[]
}

export function checkAge(at: number | null, now: number) {
  if (at === null || Math.abs(now - at) > TOLERANCE) throw new HookRefused(m`Die Nachricht ist zu alt`)
}

export function sameBytes(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b)
}

export function checkHmac(secret: string | Buffer, text: string, given: string | undefined, encoding: 'hex' | 'base64') {
  const wanted = createHmac('sha256', secret).update(text, 'utf8').digest()
  if (!given || !sameBytes(wanted, Buffer.from(given, encoding))) throw new HookRefused(m`Die Signatur stimmt nicht`)
}

export function checkEcdsa(publicKey: string, text: string, given: string | undefined) {
  const key = createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' })
  if (!given || !verify('sha256', Buffer.from(text, 'utf8'), key, Buffer.from(given, 'base64')))
    throw new HookRefused(m`Die Signatur stimmt nicht`)
}
