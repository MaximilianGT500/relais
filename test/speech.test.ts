import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createSpeech, m, packText, unpackText, type Catalog } from '../shared/speech.ts'
import { ago, plural } from '../server/lib/format.ts'
import { Browser, openRelais, PASSWORD } from './helpers.ts'

const english: Catalog = {
  'Hallo {0}': 'Hello {0}',
  '{0} von {1}': '{1} has {0}',
  Nachricht: 'message',
  Nachrichten: 'messages',
  'Zuletzt {0}': 'Last {0}',
  Gestern: 'Yesterday',
}
const en = createSpeech('en', english)
const de = createSpeech('de')

test('Texte ohne Übersetzung bleiben deutsch', () => {
  assert.equal(en.say(m`Hallo ${'Mia'}`), 'Hello Mia')
  assert.equal(en.say(m`Tschüss ${'Mia'}`), 'Tschüss Mia')
  assert.equal(de.say(m`Hallo ${'Mia'}`), 'Hallo Mia')
})

test('Platzhalter dürfen in der Übersetzung die Plätze tauschen', () => {
  assert.equal(en.say(m`${plural(1, m`Nachricht`, m`Nachrichten`)} von ${'Lea'}`), 'Lea has 1 message')
  assert.equal(en.say(m`${plural(1200, m`Nachricht`, m`Nachrichten`)} von ${'Lea'}`), 'Lea has 1,200 messages')
  assert.equal(de.say(m`${plural(1200, m`Nachricht`, m`Nachrichten`)} von ${'Lea'}`), '1.200 Nachrichten von Lea')
})

test('Zahlen, Größen und Zeiten folgen der Sprache', () => {
  assert.equal(de.say({ share: 0.1234, digits: 1 }), '12,3\u00a0%')
  assert.equal(en.say({ share: 0.1234, digits: 1 }), '12.3%')
  assert.match(de.bytes(1_572_864), /^1,5\sMB$/)
  assert.equal(en.say(m`Zuletzt ${ago(3 * 3_600_000)}`), 'Last 3 hours ago')
  assert.equal(de.say(m`Zuletzt ${ago(3 * 3_600_000)}`), 'Zuletzt vor 3 Stunden')
  assert.equal(en.say({ list: ['Emi', 'Mia', 'Lea'], and: true }), 'Emi, Mia and Lea')
})

test('gespeicherte Texte lassen sich später in jeder Sprache zeigen', () => {
  const stored = packText(m`Hallo ${'Emi'}`)
  assert.equal(en.say(unpackText(stored)), 'Hello Emi')
  assert.equal(unpackText('Ein alter Eintrag'), 'Ein alter Eintrag')
  assert.equal(unpackText('{"key" kaputt'), '{"key" kaputt')
  assert.equal(unpackText('{"fremd":1}'), '{"fremd":1}')
})

test('die Sprache gehört zum Konto, Fehler und Exporte richten sich danach', async (t) => {
  const relais = await openRelais({ RELAIS_LANGUAGE: 'fr' })
  t.after(() => relais.close())
  const admin = new Browser(relais)
  assert.equal((await admin.ask('GET', '/api/session')).body.language, 'fr')
  await admin.ask('POST', '/api/setup', { code: relais.setupCode, name: 'Emi', password: PASSWORD })
  assert.equal((await admin.ask('GET', '/api/session')).body.user.language, null)
  const refused = await admin.ask('PUT', '/api/account/language', { language: 'xx' })
  assert.equal(refused.status, 400)
  assert.equal(refused.body.error, 'Erlaubt sind nur diese Werte: de, en, fr, es, it, nl')
  assert.equal(refused.body.text.key, 'Erlaubt sind nur diese Werte: {0}')
  assert.equal((await admin.ask('PUT', '/api/account/language', { language: 'de' })).status, 200)
  assert.equal((await admin.ask('GET', '/api/session')).body.user.language, 'de')
  const { text } = (await admin.ask('GET', '/api/deliveries.csv?range=24h', undefined, { 'accept-language': 'en' })).body
  assert.match(text, /Absender/)
})
