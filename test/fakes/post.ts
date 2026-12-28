import { createServer, type TLSSocket } from 'node:tls'
import type { AddressInfo } from 'node:net'
import type { TestContext } from 'node:test'
import { issueCertificate } from '../certificate.ts'

interface Stored {
  uid: number
  at: Date
  headers: string
}

const DAY = 86_400_000
const VERDICT = 'Authentication-Results: mx.example.net; spf=pass smtp.mailfrom=example.com; dkim=pass header.d=example.com; dmarc=pass\r\n'

export class FakePost {
  readonly folders: Record<string, Stored[]> = { INBOX: [], Archiv: [], 'Unsicher/Junk': [] }
  readonly held: string[] = []
  route: 'INBOX' | 'Unsicher/Junk' | 'held' = 'INBOX'
  refuse: string | null = null
  locked = false
  smtpPort = 0
  imapPort = 0
  #uid = 10

  put(folder: string, headers: string, at = new Date()) {
    this.folders[folder]!.push({ uid: ++this.#uid, at, headers })
  }

  release(at: Date) {
    for (const headers of this.held.splice(0)) this.put('INBOX', headers, at)
  }

  smtp(socket: TLSSocket) {
    let data: string[] | null = null
    socket.write('220 mail.example.com ESMTP\r\n')
    eachLine(socket, (line) => {
      if (data) {
        if (line !== '.') return void data.push(line)
        const headers = `${VERDICT}${data.slice(0, data.indexOf('')).join('\r\n')}\r\n\r\n`
        data = null
        if (this.route === 'held') this.held.push(headers)
        else this.put(this.route, headers)
        return void socket.write('250 2.0.0 Ok: queued\r\n')
      }
      const verb = line.split(' ')[0]!.toUpperCase()
      if (verb === 'EHLO') socket.write('250-mail.example.com\r\n250 AUTH PLAIN\r\n')
      else if (verb === 'AUTH') socket.write('235 2.7.0 Ok\r\n')
      else if (verb === 'MAIL' && this.refuse) socket.write(`${this.refuse}\r\n`)
      else if (verb === 'DATA') {
        data = []
        socket.write('354 End data with <CR><LF>.<CR><LF>\r\n')
      } else if (verb === 'QUIT') socket.end('221 2.0.0 Bye\r\n')
      else socket.write('250 2.0.0 Ok\r\n')
    })
  }

  imap(socket: TLSSocket) {
    let open = this.folders.INBOX!
    socket.write('* OK [CAPABILITY IMAP4rev1 UIDPLUS SPECIAL-USE] bereit\r\n')
    eachLine(socket, (line) => {
      const [, tag, verb, rest = ''] = /^(\S+) (UID \S+|\S+) ?(.*)$/.exec(line) ?? []
      if (!tag) return
      const say = (...lines: string[]) => socket.write(lines.map((entry) => `${entry}\r\n`).join(''))
      const ok = (note = 'erledigt') => say(`${tag} OK ${note}`)
      const uid = Number(/^(\d+)/.exec(rest)?.[1])
      switch (verb!.toUpperCase()) {
        case 'CAPABILITY':
          say('* CAPABILITY IMAP4rev1 UIDPLUS SPECIAL-USE')
          return ok()
        case 'LOGIN':
          return this.locked ? say(`${tag} NO [AUTHENTICATIONFAILED] falsches Passwort`) : ok()
        case 'LIST':
          if (!rest.endsWith('""'))
            for (const name of Object.keys(this.folders)) say(`* LIST (${name.includes('Junk') ? '\\Junk' : ''}) "/" "${name}"`)
          else say('* LIST (\\Noselect) "/" ""')
          return ok()
        case 'SELECT': {
          const name = rest.replace(/^"?([^"]*)"?.*$/, '$1')
          open = this.folders[name] ?? open
          say(
            `* ${open.length} EXISTS`,
            '* 0 RECENT',
            '* FLAGS (\\Seen \\Deleted)',
            '* OK [UIDVALIDITY 1]',
            `* OK [UIDNEXT ${this.#uid + 1}]`,
          )
          return ok('[READ-WRITE]')
        }
        case 'UID SEARCH': {
          const wanted = /HEADER x-relais-probe "?([\w-]+)"?/i.exec(rest)?.[1] ?? 'nichts'
          say(
            `* SEARCH ${open
              .filter((entry) => entry.headers.includes(wanted))
              .map((entry) => entry.uid)
              .join(' ')}`.trimEnd(),
          )
          return ok()
        }
        case 'UID FETCH': {
          const index = open.findIndex((entry) => entry.uid === uid)
          const found = open[index]
          if (found) {
            const stamp = found.at.toUTCString().replace(/^\w+, (\d+) (\w+) (\d+) (\S+) GMT$/, '$1-$2-$3 $4 +0000')
            say(`* ${index + 1} FETCH (UID ${uid} INTERNALDATE "${stamp}" BODY[HEADER] {${Buffer.byteLength(found.headers)}}`)
            socket.write(`${found.headers})\r\n`)
          }
          return ok()
        }
        case 'UID EXPUNGE': {
          const index = open.findIndex((entry) => entry.uid === uid)
          open.splice(index, 1)
          say(`* ${index + 1} EXPUNGE`)
          return ok()
        }
        case 'LOGOUT':
          say('* BYE bis bald')
          ok()
          return void socket.end()
        default:
          return ok()
      }
    })
  }
}

function eachLine(socket: TLSSocket, handle: (line: string) => void) {
  let rest = ''
  socket.on('error', () => {})
  socket.on('data', (chunk) => {
    const lines = `${rest}${chunk.toString('utf8')}`.split('\r\n')
    rest = lines.pop()!
    for (const line of lines) handle(line)
  })
}

export async function fakePost(t: TestContext): Promise<FakePost> {
  const post = new FakePost()
  const { pem, key } = issueCertificate('mail.example.com', Date.now() - DAY, Date.now() + DAY)
  const open = async (attach: (socket: TLSSocket) => void) => {
    const sockets = new Set<TLSSocket>()
    const server = createServer({ key: key.export({ type: 'pkcs8', format: 'pem' }), cert: pem }, (socket) => {
      sockets.add(socket)
      attach(socket)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    t.after(() => {
      for (const socket of sockets) socket.destroy()
      server.close()
    })
    return (server.address() as AddressInfo).port
  }
  post.smtpPort = await open((socket) => post.smtp(socket))
  post.imapPort = await open((socket) => post.imap(socket))
  return post
}
