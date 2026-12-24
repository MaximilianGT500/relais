import assert from 'node:assert/strict'
import { createSocket } from 'node:dgram'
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

function questionOf(packet: Buffer): { name: string; end: number } {
  const labels: string[] = []
  let at = 12
  while (packet[at]! > 0) {
    labels.push(packet.toString('ascii', at + 1, at + 1 + packet[at]!))
    at += packet[at]! + 1
  }
  return { name: labels.join('.').toLowerCase(), end: at + 5 }
}

const encoded = (name: string) =>
  Buffer.concat([...name.split('.').map((label) => Buffer.from([label.length, ...Buffer.from(label)])), Buffer.from([0])])

async function nameserver(t: TestContext, pointers: Record<string, string>) {
  const asked: string[] = []
  const server = createSocket('udp4')
  server.on('message', (packet, sender) => {
    const { name, end } = questionOf(packet)
    asked.push(name)
    const target = pointers[name]
    const header = Buffer.from([packet[0]!, packet[1]!, 0x81, target ? 0x80 : 0x83, 0, 1, 0, target ? 1 : 0, 0, 0, 0, 0])
    const data = target ? encoded(target) : Buffer.alloc(0)
    const answer = target ? Buffer.concat([Buffer.from([0xc0, 12, 0, 12, 0, 1, 0, 0, 0, 60, 0, data.length]), data]) : data
    server.send(Buffer.concat([header, packet.subarray(12, end), answer]), sender.port, sender.address)
  })
  await new Promise<void>((resolve) => server.bind(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  return { asked, address: `127.0.0.1:${server.address().port}` }
}

test('Reverse DNS fragt den Namen in der Reverse-Zone, nicht die nackte IP', async (t) => {
  const six = `${'0.'.repeat(22)}`
  const { asked, address } = await nameserver(t, {
    '25.113.0.203.in-addr.arpa': 'mail.example.com',
    [`5.2.${six}8.b.d.0.1.0.0.2.ip6.arpa`]: 'mail.example.com',
  })
  const network = new LiveNetwork([address])
  assert.deepEqual(await network.lookup('PTR', '203.0.113.25'), ['mail.example.com'])
  assert.deepEqual(await network.ask(address, 'PTR', '2001:db8::25'), ['mail.example.com'])
  assert.deepEqual(await network.lookup('PTR', '203.0.113.26'), [])
  assert.equal(asked[0], '25.113.0.203.in-addr.arpa')
})

test('ein geschlossener Port ist etwas anderes als ein Dienst, der falsch antwortet', async (t) => {
  const port = await listen(t, (say) => {
    say('554 heute nicht\r\n')
    return () => {}
  })
  const wrong = await probe(port, 'smtp')
  assert.deepEqual([wrong.ok, wrong.reached], [false, true])
  const closed = await new Promise<number>((resolve) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const free = (server.address() as AddressInfo).port
      server.close(() => resolve(free))
    })
  })
  const refused = await probe(closed, 'smtp')
  assert.deepEqual([refused.ok, refused.reached, refused.error], [false, false, 'Verbindung abgelehnt'])
})
