import { Hono } from 'hono'
import { serveFake } from './dns.ts'

type Entry = Record<string, any>
type Failure = { type: string; description?: string; properties?: string[] }

const clone = <T>(value: T): T => structuredClone(value)

function assign(target: Entry, patch: Entry) {
  for (const [path, value] of Object.entries(patch)) {
    const keys = path.split('/').map((key) => key.replaceAll('~1', '/').replaceAll('~0', '~'))
    const last = keys.pop()!
    let place = target
    for (const key of keys) place = place[key] ??= {}
    if (value === null && keys.length > 0) delete place[last]
    else place[last] = value
  }
}

export class FakeStalwart {
  readonly calls: [string, Entry][] = []
  readonly objects: Record<string, Entry[]> = {
    Domain: [{ id: 'b', name: 'example.com', enable: true, catchAllAddress: null, dkimManagement: { '@type': 'Manual' } }],
    Account: [
      {
        id: 'c',
        '@type': 'User',
        name: 'emi',
        domainId: 'b',
        emailAddress: 'emi@example.com',
        description: 'Emi',
        quotas: { maxDiskQuota: 1_073_741_824 },
        usedDiskQuota: 4096,
        credentials: { '0': { '@type': 'Password', secret: '****' } },
        aliases: { '0': { name: 'hallo', domainId: 'b', enable: true, description: null } },
        createdAt: '2026-11-02T09:00:00Z',
      },
      { id: 'd', '@type': 'Group', name: 'team', domainId: 'b', emailAddress: 'team@example.com', aliases: {} },
    ],
    MailingList: [],
    DkimSignature: [
      { id: 'k1', '@type': 'Dkim1Ed25519Sha256', domainId: 'b', selector: 'v1-ed25519', stage: 'active', publicKey: 'aqWr' },
      { id: 'k2', '@type': 'Dkim1RsaSha256', domainId: 'b', selector: 'v1-rsa', stage: 'active', publicKey: 'MIIB' },
      { id: 'k3', '@type': 'Dkim1RsaSha256', domainId: 'b', selector: 'v0-rsa', stage: 'retired', publicKey: 'MIIA' },
    ],
    MtaRoute: [
      { id: 'r1', '@type': 'Mx', name: 'mx' },
      { id: 'r2', '@type': 'Local', name: 'local' },
    ],
    MtaOutboundStrategy: [
      { id: 'singleton', route: { match: { '0': { if: 'is_local_domain(rcpt_domain)', then: "'local'" } }, else: "'mx'" } },
    ],
    SystemSettings: [{ id: 'singleton', defaultHostname: 'mail.example.com' }],
    QueuedMessage: [],
    BlockedIp: [
      { id: 'i1', address: '203.0.113.7', reason: 'manual', expiresAt: null },
      { id: 'i2', address: '198.51.100.4', reason: 'authFailure', expiresAt: new Date(Date.now() + 3_600_000).toISOString() },
    ],
    WebHook: [],
    DmarcExternalReport: [],
    TlsExternalReport: [],
    Action: [],
  }
  readOnly = false
  password = 'geheim'
  #next = 1

  async listen() {
    const app = new Hono()
    app.use(async (c, next) => {
      const wanted = `Basic ${Buffer.from(`admin:${this.password}`).toString('base64')}`
      if (c.req.header('authorization') !== wanted) return c.json({ status: 401, detail: 'You have to authenticate first.' }, 401)
      await next()
    })
    app.get('/jmap/session', (c) => c.json({ primaryAccounts: { 'urn:ietf:params:jmap:core': 'd333333' } }))
    app.post('/jmap/', async (c) => {
      const { methodCalls } = (await c.req.json()) as { methodCalls: [string, Entry, string][] }
      return c.json({ methodResponses: methodCalls.map(([name, args, id]) => [...this.#answer(name, args), id]) })
    })
    return serveFake(app)
  }

  #answer(method: string, args: Entry): [string, object] {
    this.calls.push([method, clone(args)])
    const [, name = '', verb] = /^x:(\w+)\/(\w+)$/.exec(method) ?? []
    const list = this.objects[name]
    if (!list) return ['error', { type: 'unknownMethod', description: method }]
    if (verb === 'query') {
      const start = args.anchor ? list.findIndex((entry) => entry.id === args.anchor) + 1 : 0
      return [method, { ids: list.slice(start, start + args.limit).map((entry) => entry.id) }]
    }
    if (verb === 'get') return [method, { list: clone(list.filter((entry) => args.ids.includes(entry.id))), notFound: [] }]
    if (this.readOnly) return ['error', { type: 'forbidden' }]
    return [method, this.#set(name, list, args)]
  }

  #problem(name: string, entry: Entry): Failure | null {
    if (name === 'Account' && String(entry.credentials?.['0']?.secret ?? '').length < 8 && entry.credentials?.['0']?.secret !== '****')
      return { type: 'invalidProperties', description: 'Password must be at least 8 characters long.', properties: ['secret'] }
    const address = (part: Entry) => `${part.name}@${part.domainId}`
    const own = [address(entry), ...Object.values((entry.aliases ?? {}) as Record<string, Entry>).map(address)]
    const taken = ['Account', 'MailingList']
      .flatMap((kind) => this.objects[kind]!)
      .filter((other) => other.id !== entry.id)
      .flatMap((other) => [address(other), ...Object.values((other.aliases ?? {}) as Record<string, Entry>).map(address)])
    if (['Account', 'MailingList'].includes(name) && own.some((value) => taken.includes(value)))
      return { type: 'primaryKeyViolation', properties: ['email'] }
    return null
  }

  #set(name: string, list: Entry[], { create = {}, update = {}, destroy = [] }: Entry) {
    const result: Entry = { created: {}, updated: {}, destroyed: [], notCreated: {}, notUpdated: {}, notDestroyed: {} }
    for (const [key, draft] of Object.entries(create as Record<string, Entry>)) {
      const entry: Entry = { ...clone(draft), id: `n${this.#next++}` }
      if (['Account', 'MailingList'].includes(name))
        entry.emailAddress = `${entry.name}@${this.objects.Domain!.find((domain) => domain.id === entry.domainId)!.name}`
      const problem = this.#problem(name, entry)
      if (problem) result.notCreated[key] = problem
      else {
        if (name !== 'Action') list.push(entry)
        result.created[key] = { id: entry.id }
      }
    }
    for (const [id, patch] of Object.entries(update as Record<string, Entry>)) {
      const index = list.findIndex((entry) => entry.id === id)
      if (index < 0) {
        result.notUpdated[id] = { type: 'notFound' }
        continue
      }
      const next = clone(list[index]!)
      assign(next, patch)
      const problem = this.#problem(name, next)
      if (problem) result.notUpdated[id] = problem
      else list[index] = next
    }
    for (const id of destroy as string[]) {
      const index = list.findIndex((entry) => entry.id === id)
      if (index < 0) result.notDestroyed[id] = { type: 'notFound' }
      else result.destroyed.push(list.splice(index, 1)[0]!.id)
    }
    return result
  }
}
