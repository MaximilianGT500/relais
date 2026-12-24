import { Problem } from '@shared/problem.ts'
import { m } from '@shared/speech.ts'
import { KEYS } from '../keys.ts'

const CONSTANTS = (() => {
  const primes: number[] = []
  for (let value = 2; primes.length < 64; value++) if (primes.every((prime) => value % prime !== 0)) primes.push(value)
  const part = (value: number) => ((value - Math.floor(value)) * 2 ** 32) >>> 0
  return { start: primes.slice(0, 8).map((prime) => part(Math.sqrt(prime))), rounds: primes.map((prime) => part(Math.cbrt(prime))) }
})()

const turn = (value: number, by: number) => (value >>> by) | (value << (32 - by))

function sha256(bytes: Uint8Array): string {
  const length = ((bytes.length + 8) >> 6) * 64 + 64
  const padded = new Uint8Array(length)
  padded.set(bytes)
  padded[bytes.length] = 0x80
  const view = new DataView(padded.buffer)
  view.setUint32(length - 8, Math.floor((bytes.length * 8) / 2 ** 32))
  view.setUint32(length - 4, (bytes.length * 8) >>> 0)
  const state = [...CONSTANTS.start]
  const words = new Uint32Array(64)
  for (let offset = 0; offset < length; offset += 64) {
    for (let index = 0; index < 16; index++) words[index] = view.getUint32(offset + index * 4)
    for (let index = 16; index < 64; index++) {
      const early = words[index - 15]!
      const late = words[index - 2]!
      words[index] =
        words[index - 16]! +
        (turn(early, 7) ^ turn(early, 18) ^ (early >>> 3)) +
        words[index - 7]! +
        (turn(late, 17) ^ turn(late, 19) ^ (late >>> 10))
    }
    let [a, b, c, d, e, f, g, h] = state as [number, number, number, number, number, number, number, number]
    for (let index = 0; index < 64; index++) {
      const first = (h + (turn(e, 6) ^ turn(e, 11) ^ turn(e, 25)) + ((e & f) ^ (~e & g)) + CONSTANTS.rounds[index]! + words[index]!) | 0
      const second = ((turn(a, 2) ^ turn(a, 13) ^ turn(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0
      ;[h, g, f, e, d, c, b, a] = [g, f, e, (d + first) | 0, c, b, a, (first + second) | 0]
    }
    ;[a, b, c, d, e, f, g, h].forEach((value, index) => (state[index] = (state[index]! + value) | 0))
  }
  return state.map((value) => (value >>> 0).toString(16).padStart(8, '0')).join('')
}

const decode = (text: string) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0))

export function createHash(_: 'sha256') {
  let content = new Uint8Array()
  const hash = {
    update(data: string, encoding?: string) {
      content = encoding === 'base64' ? decode(data) : new TextEncoder().encode(data)
      return hash
    },
    digest: (_format: 'hex') => sha256(content),
  }
  return hash
}

function enter(bytes: Uint8Array, at: number, tag: number) {
  if (bytes[at] !== tag) throw new Error('Kein gültiger Schlüssel')
  let length = bytes[at + 1]!
  let start = at + 2
  if (length & 0x80) {
    const size = length & 0x7f
    length = 0
    for (let index = 0; index < size; index++) length = length * 256 + bytes[start + index]!
    start += size
  }
  return { start, end: start + length }
}

export function createPublicKey({ key }: { key: string }) {
  const bytes = decode(key.replace(/\s/g, ''))
  const outer = enter(bytes, 0, 0x30)
  const algorithm = enter(bytes, outer.start, 0x30)
  const holder = enter(bytes, algorithm.end, 0x03)
  const pair = enter(bytes, holder.start + 1, 0x30)
  const modulus = enter(bytes, pair.start, 0x02)
  if (modulus.end > bytes.length) throw new Error('Kein gültiger Schlüssel')
  const lead = bytes[modulus.start] === 0 ? 1 : 0
  return { asymmetricKeyDetails: { modulusLength: (modulus.end - modulus.start - lead) * 8 } }
}

const used: Record<number, number> = {}

export function generateKeyPairSync(_: 'rsa', { modulusLength }: { modulusLength: 1024 | 2048 }) {
  const pool = KEYS[modulusLength]
  const index = used[modulusLength] ?? 0
  used[modulusLength] = index + 1
  const text = pool[index % pool.length]!
  return { publicKey: { export: () => ({ toString: () => text }) } }
}

export const randomBytes = (length: number) => ({
  toString: (_encoding: 'base64url') =>
    btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(length))))
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replaceAll('=', ''),
})

const missing = () => {
  throw new Problem(m`In der Demo nicht enthalten`)
}
export const createHmac = missing
export const createCipheriv = missing
export const createDecipheriv = missing
export const createVerify = missing
export const hkdfSync = missing
export const scrypt = missing
export const timingSafeEqual = missing
export const verify = missing
export const X509Certificate = missing
