import assert from 'node:assert/strict'
import { test } from 'node:test'
import { describeError } from '../server/lib/http.ts'

const failure = (message: string, details: object = {}) => Object.assign(new Error(message), details)

const CASES: [string, Error][] = [
  ['Verbindung abgelehnt', failure('connect ECONNREFUSED 127.0.0.1:1', { code: 'ESOCKET' })],
  ['Hostname nicht gefunden', failure('getaddrinfo ENOTFOUND mail.example.com', { code: 'EDNS' })],
  ['Benutzer oder Passwort stimmt nicht', failure('Invalid login: 535 5.7.8', { code: 'EAUTH' })],
  [
    'Benutzer oder Passwort stimmt nicht',
    failure('Command failed', { authenticationFailed: true, responseText: 'Authentication failed.' }),
  ],
  ['Diesen Ordner gibt es nicht', failure('Command failed', { responseText: "Mailbox doesn't exist: Berichte (0.001 secs)." })],
  ['Zertifikat ist selbst signiert', failure('self-signed certificate; if the root CA is installed locally, try …', { code: 'ESOCKET' })],
  ['Der Server bietet keine Verschlüsselung an', failure('Server does not support STARTTLS')],
  [
    '550 5.1.1 User unknown',
    failure("Can't send mail - all recipients were rejected", { code: 'EENVELOPE', response: '550 5.1.1 User unknown' }),
  ],
  ['Zeitüberschreitung', Object.assign(new Error('abgebrochen'), { name: 'TimeoutError' })],
  ['Verbindung abgelehnt', new AggregateError([failure('connect ECONNREFUSED ::1:25', { code: 'ECONNREFUSED' })])],
  ['Etwas ganz Eigenes', failure('Etwas ganz Eigenes')],
]

test('technische Fehler werden zu verständlichen Sätzen', () => {
  for (const [expected, error] of CASES) assert.equal(describeError(error), expected)
})
