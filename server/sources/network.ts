import { Resolver } from 'node:dns/promises'
import { connect, isIP, type Socket } from 'node:net'
import { connect as connectTls, type TLSSocket } from 'node:tls'
import { m, type Text } from '../../shared/speech.ts'
import type { Certificate } from '../../shared/types.ts'
import { describeError, http } from '../lib/http.ts'
import { pointerName } from '../lib/net.ts'
import { Problem } from '../../shared/problem.ts'

export type RecordType = 'A' | 'AAAA' | 'MX' | 'TXT' | 'CNAME' | 'PTR' | 'TLSA' | 'NS' | 'SRV' | 'CAA'

export interface TlsaRecord {
  usage: number
  selector: number
  match: number
  data: string
}

export interface MxRecord {
  priority: number
  exchange: string
}

export interface SrvRecord {
  priority: number
  weight: number
  port: number
  name: string
}

export interface CaaRecord {
  critical: number
  tag: string
  value: string
}

export interface RecordMap {
  A: string
  AAAA: string
  MX: MxRecord
  TXT: string
  CNAME: string
  PTR: string
  TLSA: TlsaRecord
  NS: string
  SRV: SrvRecord
  CAA: CaaRecord
}

export type Greeting = 'smtp' | 'imap' | 'pop3' | 'sieve' | 'none'

export interface ProbeTarget {
  host: string
  port: number
  greeting: Greeting
  security: 'tls' | 'starttls' | 'plain'
  servername?: string
}

export interface ProbeOutcome {
  ok: boolean
  reached: boolean
  latency: number | null
  banner: string | null
  error: Text | null
  tls: { protocol: string; cipher: string; certificate: Certificate; spki: string } | null
}

export interface NetworkTools {
  lookup<T extends RecordType>(type: T, name: string): Promise<RecordMap[T][]>
  ask<T extends RecordType>(server: string, type: T, name: string): Promise<RecordMap[T][]>
  probe(target: ProbeTarget): Promise<ProbeOutcome>
  fetchText(url: string): Promise<string>
}

const EMPTY = new Set(['ENOTFOUND', 'ENODATA'])

export class DnsProblem extends Problem {
  readonly code: string

  constructor(code: string) {
    super(code === 'ETIMEOUT' ? m`DNS antwortet nicht` : m`DNS-Fehler ${code}`)
    this.code = code
  }
}

function describeCertificate(socket: TLSSocket): Certificate & { spki: string } {
  const raw = socket.getPeerX509Certificate()
  if (!raw) throw new Problem(m`Kein Zertifikat erhalten`)
  const pick = (text: string, key: string) => new RegExp(`(?:^|\\n)${key}=([^\\n]+)`).exec(text)?.[1]
  return {
    subject: pick(raw.subject ?? '', 'CN') ?? raw.subject ?? '',
    issuer: pick(raw.issuer, 'O') ?? pick(raw.issuer, 'CN') ?? raw.issuer,
    names: (raw.subjectAltName ?? '')
      .split(', ')
      .filter((name) => name.startsWith('DNS:'))
      .map((name) => name.slice(4)),
    validFrom: Date.parse(raw.validFrom),
    validTo: Date.parse(raw.validTo),
    fingerprint: raw.fingerprint256,
    trusted: socket.authorized,
    problem: socket.authorized
      ? null
      : describeError(Object.assign(new Error(String(socket.authorizationError)), { code: String(socket.authorizationError) })),
    spki: raw.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
  }
}

class LineReader {
  readonly #socket: Socket
  #buffer = ''
  #waiting: { test: RegExp; resolve: (line: string) => void; reject: (error: Error) => void } | null = null
  #failure: Error | null = null

  constructor(socket: Socket) {
    this.#socket = socket
    socket.setEncoding('utf8')
    socket.on('data', this.#onData)
    socket.on('error', this.#onError)
    socket.on('close', this.#onClose)
  }

  #onData = (chunk: string | Buffer) => {
    this.#buffer += chunk.toString()
    this.#check()
  }

  #onError = (error: Error) => {
    this.#failure = error
    this.#waiting?.reject(error)
    this.#waiting = null
  }

  #onClose = () => this.#onError(new Problem(m`Verbindung geschlossen`))

  #check() {
    if (!this.#waiting) return
    const match = this.#waiting.test.exec(this.#buffer)
    if (!match) return
    const end = match.index + match[0].length
    const text = this.#buffer.slice(0, end)
    this.#buffer = this.#buffer.slice(end)
    this.#waiting.resolve(text)
    this.#waiting = null
  }

  until(test: RegExp): Promise<string> {
    if (this.#failure) return Promise.reject(this.#failure)
    return new Promise((resolve, reject) => {
      this.#waiting = { test, resolve, reject }
      this.#check()
    })
  }

  release() {
    this.#socket.off('data', this.#onData)
    this.#socket.off('error', this.#onError)
    this.#socket.off('close', this.#onClose)
  }
}

const DIALOG: Record<
  Exclude<Greeting, 'none'>,
  { hello: RegExp; ask?: string; offers?: RegExp; start: string; ready: RegExp; bye: string }
> = {
  smtp: {
    hello: /^\d{3} [^\n]*\n/m,
    ask: 'EHLO relais.local\r\n',
    offers: /^\d{3} [^\n]*\n/m,
    start: 'STARTTLS\r\n',
    ready: /^\d{3} [^\n]*\n/m,
    bye: 'QUIT\r\n',
  },
  imap: { hello: /^\* OK[^\n]*\n/m, start: 'a1 STARTTLS\r\n', ready: /^a1 [^\n]*\n/m, bye: 'a2 LOGOUT\r\n' },
  pop3: { hello: /^\+OK[^\n]*\n/m, start: 'STLS\r\n', ready: /^[+-][^\n]*\n/m, bye: 'QUIT\r\n' },
  sieve: { hello: /^OK[^\n]*\n/m, start: 'STARTTLS\r\n', ready: /^(OK|NO|BYE)[^\n]*\n/m, bye: 'LOGOUT\r\n' },
}

function firstLine(text: string): string {
  return (text.trim().split(/\r?\n/).at(-1) ?? '').slice(0, 200)
}

function upgrade(socket: Socket, target: ProbeTarget, sockets: Socket[]): Promise<TLSSocket> {
  return new Promise((resolve, reject) => {
    const servername = target.servername ?? target.host
    const secure = connectTls({ socket, rejectUnauthorized: false, ...(isIP(servername) ? {} : { servername }) })
    sockets.push(secure)
    secure.once('secureConnect', () => resolve(secure))
    secure.once('error', reject)
  })
}

function part(socket: Socket, farewell: string): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 1500)
    const done = () => {
      clearTimeout(timer)
      resolve()
    }
    socket.once('close', done)
    socket.once('error', done)
    socket.resume()
    if (farewell) socket.write(farewell)
    else socket.end()
  })
}

async function runProbe(target: ProbeTarget, sockets: Socket[], onReached: () => void): Promise<ProbeOutcome> {
  const started = performance.now()
  const socket = connect({ host: target.host, port: target.port })
  sockets.push(socket)
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve)
    socket.once('error', reject)
  })
  onReached()
  const latency = Math.round((performance.now() - started) * 10) / 10
  let active: Socket = socket
  let secure: TLSSocket | null = null
  let banner: string | null = null
  let farewell = ''
  if (target.security === 'tls') {
    secure = await upgrade(socket, target, sockets)
    active = secure
  }
  if (target.greeting !== 'none') {
    const dialog = DIALOG[target.greeting]
    let reader = new LineReader(active)
    const hello = await reader.until(dialog.hello)
    banner = firstLine(hello)
    if (target.greeting === 'smtp' && !hello.trimStart().startsWith('2')) throw new Error(banner)
    if (target.security === 'starttls') {
      if (dialog.ask) {
        active.write(dialog.ask)
        const offers = await reader.until(dialog.offers!)
        if (!/STARTTLS/i.test(offers)) throw new Problem(m`Der Server bietet keine Verschlüsselung an`)
      }
      active.write(dialog.start)
      const answer = await reader.until(dialog.ready)
      if (!/^(2\d\d|a1 OK|\+OK|OK)/m.test(answer)) throw new Problem(m`STARTTLS abgelehnt: ${firstLine(answer)}`)
      reader.release()
      secure = await upgrade(socket, target, sockets)
      active = secure
      reader = new LineReader(active)
      if (target.greeting === 'smtp') {
        active.write(dialog.ask!)
        await reader.until(dialog.offers!)
      }
    }
    reader.release()
    farewell = dialog.bye
  }
  const tls = secure ? describeSession(secure) : null
  await part(active, farewell)
  return { ok: true, reached: true, latency, banner, error: null, tls }
}

function describeSession(socket: TLSSocket): ProbeOutcome['tls'] {
  const { spki, ...certificate } = describeCertificate(socket)
  const cipher = socket.getCipher()
  return { protocol: socket.getProtocol() ?? '', cipher: cipher.standardName ?? cipher.name, certificate, spki }
}

async function query<T extends RecordType>(resolver: Resolver, type: T, name: string): Promise<RecordMap[T][]> {
  try {
    return (await resolve(resolver, type, name)) as RecordMap[T][]
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? 'UNKNOWN'
    if (EMPTY.has(code)) return []
    throw new DnsProblem(code)
  }
}

async function resolve(resolver: Resolver, type: RecordType, name: string): Promise<unknown[]> {
  switch (type) {
    case 'A':
      return resolver.resolve4(name)
    case 'AAAA':
      return resolver.resolve6(name)
    case 'MX':
      return (await resolver.resolveMx(name)).sort((a, b) => a.priority - b.priority)
    case 'TXT':
      return (await resolver.resolveTxt(name)).map((parts) => parts.join(''))
    case 'CNAME':
      return resolver.resolveCname(name)
    case 'PTR':
      return resolver.resolvePtr(pointerName(name))
    case 'NS':
      return (await resolver.resolveNs(name)).sort()
    case 'SRV':
      return (await resolver.resolveSrv(name)).sort((a, b) => a.priority - b.priority)
    case 'CAA':
      return (await resolver.resolveCaa(name)).map(({ critical, ...rest }) => {
        const [tag = '', value = ''] = Object.entries(rest).find(([key]) => key !== 'type') ?? []
        return { critical, tag, value: String(value) }
      })
    case 'TLSA':
      return (await resolver.resolveTlsa(name)).map((record) => ({
        usage: record.certUsage,
        selector: record.selector,
        match: record.match,
        data: Buffer.from(record.data as ArrayBuffer).toString('hex'),
      }))
  }
}

export class LiveNetwork implements NetworkTools {
  readonly #resolver = new Resolver({ timeout: 3000, tries: 2 })
  readonly #timeout: number

  constructor(servers: string[] = [], timeout = 20_000) {
    this.#timeout = timeout
    const valid = servers.filter((server) => isIP(server.replace(/^\[(.+)\](:\d+)?$/, '$1').replace(/^([\d.]+):\d+$/, '$1')))
    if (valid.length > 0) this.#resolver.setServers(valid)
  }

  lookup<T extends RecordType>(type: T, name: string): Promise<RecordMap[T][]> {
    return query(this.#resolver, type, name)
  }

  ask<T extends RecordType>(server: string, type: T, name: string): Promise<RecordMap[T][]> {
    const resolver = new Resolver({ timeout: 2500, tries: 2 })
    resolver.setServers([server])
    return query(resolver, type, name)
  }

  async probe(target: ProbeTarget): Promise<ProbeOutcome> {
    const sockets: Socket[] = []
    let timer: NodeJS.Timeout | undefined
    let reached = false
    try {
      return await Promise.race([
        runProbe(target, sockets, () => {
          reached = true
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(Object.assign(new Problem(m`Zeitüberschreitung`), { code: 'ETIMEDOUT' })), this.#timeout)
        }),
      ])
    } catch (error) {
      return { ok: false, reached, latency: null, banner: null, error: describeError(error), tls: null }
    } finally {
      clearTimeout(timer)
      for (const socket of sockets.toReversed()) {
        socket.on('error', () => {})
        socket.destroy()
      }
    }
  }

  async fetchText(url: string): Promise<string> {
    const response = await http(url, { timeout: 8000, maxBytes: 64 * 1024 })
    if (response.status !== 200) throw new Error(`HTTP ${response.status}`)
    return response.text
  }
}
