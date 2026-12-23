import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRelais, type Relais } from '../server/app.ts'
import { loadConfig } from '../server/config.ts'
import { setLevel } from '../server/lib/log.ts'
import type { RawLog } from '../server/parsers/postfix.ts'
import type { NetworkTools, ProbeOutcome, RecordMap, RecordType } from '../server/sources/network.ts'

setLevel('error')

export function readFixture(name: string): string {
  return readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')
}

export function readPostfixFixture(): RawLog[] {
  return readFixture('postfix.log')
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const match = /^(\w{3}) +(\d+) (\d\d:\d\d:\d\d) \S+ (\S+?)(?:\[\d+\])?: (.*)$/.exec(line)!
      return {
        time: Date.parse(`${match[1]} ${match[2]} 2026 ${match[3]} GMT+0100`),
        program: match[4]!,
        priority: 'info',
        message: match[5]!,
      }
    })
}

export class FakeNetwork implements NetworkTools {
  readonly asked: string[] = []
  readonly #zone: Map<string, unknown[] | Error>
  readonly #pages: Record<string, string>

  constructor(zone: Record<string, unknown[] | Error> = {}, pages: Record<string, string> = {}) {
    this.#zone = new Map(Object.entries(zone))
    this.#pages = pages
  }

  async lookup<T extends RecordType>(type: T, name: string): Promise<RecordMap[T][]> {
    const key = `${type} ${name.toLowerCase()}`
    this.asked.push(key)
    const found = this.#zone.get(key) ?? []
    if (found instanceof Error) throw found
    return found as RecordMap[T][]
  }

  ask<T extends RecordType>(_server: string, type: T, name: string): Promise<RecordMap[T][]> {
    return this.lookup(type, name)
  }

  async probe(): Promise<ProbeOutcome> {
    return { ok: true, latency: 1, banner: null, error: null, tls: null }
  }

  async fetchText(url: string): Promise<string> {
    const page = this.#pages[url]
    if (page === undefined) throw new Error('HTTP 404')
    return page
  }
}

export interface TestRelais extends Relais {
  setupCode: string
  close: () => Promise<void>
}

export function openRelais(env: NodeJS.ProcessEnv = {}, network: NetworkTools = new FakeNetwork()): TestRelais {
  const dir = mkdtempSync(join(tmpdir(), 'relais-test-'))
  const write = process.stdout.write
  let printed = ''
  process.stdout.write = ((chunk: string) => {
    printed += chunk
    return true
  }) as typeof process.stdout.write
  setLevel('info')
  let relais: Relais
  try {
    relais = createRelais(loadConfig({ ...env, DATA_DIR: dir }), { network })
  } finally {
    process.stdout.write = write
    setLevel('error')
  }
  return {
    ...relais,
    setupCode: /Einrichtungscode: (\w+)/.exec(printed)?.[1] ?? '',
    close: async () => {
      await relais.stop()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

export const PASSWORD = 'ein-langes-passwort'
export const HOST = 'relais.example.com'

export interface Reply {
  status: number
  cookie: string | null
  header: string | null
  body: Record<string, any>
}

export class Browser {
  readonly #relais: TestRelais
  cookie = ''

  constructor(relais: TestRelais) {
    this.#relais = relais
  }

  async ask(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> {
    const response = await this.#relais.app.request(`http://${HOST}${path}`, {
      method,
      headers: { host: HOST, 'content-type': 'application/json', ...(this.cookie ? { cookie: this.cookie } : {}), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    const header = response.headers.get('set-cookie')
    const cookie = header?.split(';')[0] ?? null
    if (cookie) this.cookie = cookie
    const text = await response.text()
    return { status: response.status, cookie, header, body: text.startsWith('{') ? JSON.parse(text) : { text } }
  }

  login(name: string, password = PASSWORD, code = '') {
    return this.ask('POST', '/api/login', { name, password, code })
  }
}

export interface DeliveryView {
  rcpt: string
  status: string
  direction: string
  category: string | null
  kind: string | null
  attempts: number
}

export function deliveriesOf(relais: Relais): DeliveryView[] {
  return relais.ctx.db.all<DeliveryView & Record<string, string | number | null>>(
    'SELECT rcpt, status, direction, category, kind, attempts FROM deliveries ORDER BY rcpt, id',
  )
}
