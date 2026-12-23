import assert from 'node:assert/strict'
import { createServer, type AddressInfo, type Socket } from 'node:net'
import { test, type TestContext } from 'node:test'
import { TLSSocket } from 'node:tls'
import { LiveNetwork, type Greeting } from '../server/sources/network.ts'
import { issueCertificate } from './certificate.ts'

const DAY = 86_400_000
const { pem, key } = issueCertificate('mail.example.com', Date.now() - DAY, Date.now() + 30 * DAY)
const private_ = key.export({ type: 'pkcs8', format: 'pem' })

type Behaviour = (say: (text: string) => void, socket: Socket, secured: boolean) => (line: string) => void

async function listen(t: TestContext, behave: Behaviour) {
  const open = new Set<Socket>()
  const attach = (socket: Socket, secured: boolean) => {
    open.add(socket)
    socket.on('error', () => {})
    const react = behave((text) => socket.write(text), socket, secured)
    socket.on('data', (chunk) => {
      for (const line of chunk.toString().split('\r\n').filter(Boolean)) {
        react(line)
        if (!secured && /STARTTLS/.test(line)) {
          socket.removeAllListeners('data')
          attach(new TLSSocket(socket, { isServer: true, key: private_, cert: pem }), true)
        }
      }
    })
  }
  const server = createServer((socket) => attach(socket, false))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    for (const socket of [...open].toReversed()) socket.destroy()
    server.close()
  })
  return (server.address() as AddressInfo).port
}

const probe = (port: number, greeting: Greeting, timeout = 4000) =>
  new LiveNetwork([], timeout).probe({ host: '127.0.0.1', port, greeting, security: 'starttls', servername: 'mail.example.com' })

test('STARTTLS über SMTP liefert Begrüßung und Zertifikat und verabschiedet sich', async (t) => {
  const heard: string[] = []
  const port = await listen(t, (say, socket, secured) => {
    if (!secured) say('220 mail.example.com ESMTP\r\n')
    return (line) => {
      heard.push(line)
      if (line.startsWith('EHLO')) say(secured ? '250 mail.example.com\r\n' : '250-mail.example.com\r\n250 STARTTLS\r\n')
      if (line === 'STARTTLS') say('220 bereit\r\n')
      if (line === 'QUIT') socket.end('221 Tschüss\r\n')
    }
  })
  const result = await probe(port, 'smtp')
  assert.deepEqual([result.ok, result.error, result.banner], [true, null, '220 mail.example.com ESMTP'])
  assert.equal(result.tls?.certificate.subject, 'mail.example.com')
  assert.equal(result.tls?.certificate.trusted, false)
  assert.equal(result.tls?.certificate.problem, 'Zertifikat ist selbst signiert')
  assert.equal(heard.at(-1), 'QUIT')
})

test('Server, die vor, während oder nach dem TLS-Aufbau verstummen, blockieren nichts', async (t) => {
  const port = await listen(t, (say, _, secured) => {
    if (!secured) say('* OK bereit\r\n')
    return () => void (secured || say('a1 OK los\r\n'))
  })
  assert.ok((await Promise.all(Array.from({ length: 5 }, () => probe(port, 'imap')))).every((result) => result.ok))
  const silent = await listen(t, (say, _, secured) => {
    if (!secured) say('220 mail.example.com ESMTP\r\n')
    return (line) => {
      if (secured) return
      say(line === 'STARTTLS' ? '220 bereit\r\n' : '250 STARTTLS\r\n')
    }
  })
  const mute = await listen(t, () => () => {})
  const results = await Promise.all([silent, silent, mute, mute].map((target) => probe(target, 'smtp', 300)))
  assert.ok(results.every((result) => !result.ok && result.error === 'Zeitüberschreitung'))
})

test('Ablehnungen und fehlende Verschlüsselung werden benannt', async (t) => {
  const refusing = await listen(t, (say) => (say('554 Kein Dienst\r\n'), () => {}))
  assert.equal((await probe(refusing, 'smtp')).error, '554 Kein Dienst')
  const plain = await listen(t, (say) => (say('220 mail.example.com ESMTP\r\n'), () => say('250 mail.example.com\r\n')))
  assert.equal((await probe(plain, 'smtp')).error, 'Der Server bietet keine Verschlüsselung an')
  const closed = await listen(t, (_, socket) => (socket.end(), () => {}))
  assert.equal((await probe(closed, 'smtp')).error, 'Verbindung geschlossen')
  assert.equal((await probe(1, 'smtp')).error, 'Verbindung abgelehnt')
})
