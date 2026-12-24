import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { hashPassword, newTotpSecret, totpCode, Vault, verifyPassword, verifyTotp } from '../server/lib/crypto.ts'
import { inNetwork, isPrivateAddress, pointerName, reverseName } from '../server/lib/net.ts'

test('Einmalcodes entsprechen den Testwerten aus RFC 6238', () => {
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'
  for (const [seconds, code] of [
    [59, '287082'],
    [1111111109, '081804'],
    [1111111111, '050471'],
    [1234567890, '005924'],
    [2000000000, '279037'],
    [20000000000, '353130'],
  ] as const) {
    assert.equal(totpCode(secret, Math.floor(seconds / 30)), code)
  }
})

test('ein Einmalcode gilt nur einmal und nur kurz', () => {
  const secret = newTotpSecret()
  const now = 1_798_000_000_000
  const step = Math.floor(now / 30_000)
  const code = totpCode(secret, step)
  assert.equal(verifyTotp(secret, code, now), step)
  assert.equal(verifyTotp(secret, `${code.slice(0, 3)} ${code.slice(3)}`, now), step)
  assert.equal(verifyTotp(secret, code, now, step), null)
  assert.equal(verifyTotp(secret, code, now + 90_000), null)
  assert.equal(verifyTotp(secret, '12345', now), null)
})

test('Geheimnisse lassen sich nur mit dem richtigen Schlüssel öffnen', () => {
  const vault = new Vault(randomBytes(32))
  const sealed = vault.seal('api-key')
  assert.equal(vault.open(sealed), 'api-key')
  assert.notEqual(vault.seal('api-key'), sealed)
  assert.equal(new Vault(randomBytes(32)).open(sealed), null)
  assert.equal(vault.open(`${sealed.slice(0, -2)}xx`), null)
  assert.equal(vault.open('api-key'), null)
})

test('Passwörter werden gesalzen gespeichert und richtig geprüft', async () => {
  const [first, second] = await Promise.all([hashPassword('ein langes Passwort'), hashPassword('ein langes Passwort')])
  assert.notEqual(first, second)
  assert.equal(await verifyPassword('ein langes Passwort', first), true)
  assert.equal(await verifyPassword('ein langes passwort', first), false)
  assert.equal(await verifyPassword('ein langes Passwort', 'kaputt'), false)
})

test('Netze und Adressen', () => {
  assert.equal(inNetwork('203.0.113.25', '203.0.113.0/24'), true)
  assert.equal(inNetwork('203.0.114.25', '203.0.113.0/24'), false)
  assert.equal(inNetwork('203.0.113.25', '203.0.113.25'), true)
  assert.equal(inNetwork('2001:db8::1', '2001:db8::/32'), true)
  assert.equal(inNetwork('2001:db8::1', '203.0.113.0/24'), false)
  assert.equal(inNetwork('203.0.113.25', '0.0.0.0/0'), true)
  assert.equal(reverseName('203.0.113.25'), '25.113.0.203')
  assert.equal(pointerName('203.0.113.25'), '25.113.0.203.in-addr.arpa')
  assert.equal(pointerName('2001:db8::1'), `${reverseName('2001:db8::1')}.ip6.arpa`)
  assert.equal(reverseName('2001:db8::1'), '1.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.8.b.d.0.1.0.0.2')
  assert.deepEqual(
    ['10.0.0.1', '172.22.1.5', '192.168.1.1', '127.0.0.1', '::1', 'fd00::1', '::ffff:10.0.0.1'].map(isPrivateAddress),
    Array(7).fill(true),
  )
  assert.deepEqual(['203.0.113.25', '172.32.0.1', '2001:db8::1'].map(isPrivateAddress), Array(3).fill(false))
})
