import { generateKeyPairSync, type KeyObject } from 'node:crypto'
import { Hono, type Context as Http } from 'hono'
import { DOMAINS, MAILBOXES, type DemoMailbox } from './world.ts'

export interface DemoKey {
  selector: string
  record: string
  pubkey: string
  length: string
}

type Json = Record<string, unknown>

interface Box {
  username: string
  name: string
  password: string
  active: number
  quota: number
  used: number
  messages: number
  attributes: Record<string, string>
  limit: { value: string; frame: string } | null
  lastImap: number
  lastSmtp: number
  lastSogo: number
  created: string
}

interface Alias {
  id: number
  address: string
  goto: string
  active: number
  sender_allowed: number
  private_comment: string
}

interface Relay {
  id: number
  hostname: string
  username: string
  password: string
  active: number
}

interface Domain {
  name: string
  active: number
  relayhost: number
  mailboxes: number
  aliases: number
  quota: number
  maxquota: number
  defquota: number
}

const MB = 1_048_576
const GB = 1024 * MB
const POLICY = { length: '10', chars: '1', special_chars: '0', lowerupper: '1', numbers: '1' }
const encode = (key: KeyObject) => key.export({ type: 'spki', format: 'der' }).toString('base64')

export function createKey(bits: number, selector = 'dkim'): DemoKey {
  const pubkey = encode(generateKeyPairSync('rsa', { modulusLength: bits }).publicKey)
  return { selector, pubkey, length: String(bits), record: `v=DKIM1;k=rsa;t=s;s=email;p=${pubkey}` }
}

const ATTRIBUTES = {
  force_pw_update: '0',
  force_tfa: '0',
  tls_enforce_in: '0',
  tls_enforce_out: '0',
  sogo_access: '1',
  imap_access: '1',
  pop3_access: '1',
  smtp_access: '1',
  sieve_access: '1',
  eas_access: '1',
  dav_access: '1',
  relayhost: '0',
  shared: '0',
}

export class DemoMailcow {
  readonly #key: string
  readonly keys: Record<string, DemoKey>
  readonly mtaSts = new Map<string, { mode: string; mx: string; max_age: string }>()
  readonly domains: Domain[]
  boxes: Box[]
  aliases: Alias[] = []
  relays: Relay[] = []
  writable = true
  onChange: () => void = () => {}
  #next = 40

  constructor(key: string, keys: Record<string, DemoKey>, domains = DOMAINS, boxes: DemoMailbox[] = MAILBOXES) {
    this.#key = key
    this.keys = keys
    this.domains = domains.map((name) => ({
      name,
      active: 1,
      relayhost: 0,
      mailboxes: 20,
      aliases: 40,
      quota: 64 * GB,
      maxquota: 20 * GB,
      defquota: 5 * GB,
    }))
    const now = Math.floor(Date.now() / 1000)
    this.boxes = boxes.map((box, index) => ({
      username: box.address,
      name: box.name,
      password: 'demo',
      active: 1,
      quota: box.quota,
      used: Math.round(box.quota * box.fill),
      messages: box.messages,
      attributes: { ...ATTRIBUTES },
      limit: box.address.startsWith('newsletter') ? { value: '600', frame: 'h' } : { value: '120', frame: 'h' },
      lastImap: now - (index + 1) * 340,
      lastSmtp: box.sends > 0 ? now - (index + 1) * 1900 : 0,
      lastSogo: index % 3 === 0 ? now - (index + 1) * 7200 : 0,
      created: '2025-03-14 09:12:00',
    }))
  }

  alias(address: string, goto: string, comment = '') {
    this.aliases.push({ id: this.#next++, address, goto, active: 1, sender_allowed: 1, private_comment: comment })
  }

  relay(hostname: string, username: string, password: string): number {
    const id = this.relays.length + 1
    this.relays.push({ id, hostname, username, password, active: 1 })
    return id
  }

  box(address: string) {
    return this.boxes.find((box) => box.username === address)
  }

  routeFor(address: string): Relay | null {
    const box = this.box(address)
    const domain = this.domains.find((entry) => entry.name === address.split('@')[1])
    const id = Number(box?.attributes.relayhost) || domain?.relayhost || 0
    return this.relays.find((relay) => relay.id === id && relay.active === 1) ?? null
  }

  api(): Hono {
    const app = new Hono()
    const said = (type: 'success' | 'danger', msg: unknown) => [{ type, log: ['demo'], msg }]
    const good = (c: Http, msg: unknown) => {
      this.onChange()
      return c.json(said('success', msg))
    }
    const bad = (c: Http, msg: unknown) => c.json(said('danger', msg))
    app.use(async (c, next) => {
      if (c.req.header('x-api-key') !== this.#key) return c.json({ type: 'error', msg: 'authentication failed' }, 401)
      if (c.req.method === 'POST' && !this.writable) return c.json({ type: 'error', msg: 'API read/write access denied' }, 403)
      await next()
    })
    const boxesOf = (domain: string) => this.boxes.filter((box) => box.username.endsWith(`@${domain}`))
    const sum = (boxes: Box[], key: 'quota' | 'used' | 'messages') => boxes.reduce((total, box) => total + box[key], 0)

    app.get('/get/passwordpolicy', (c) => c.json(POLICY))
    app.get('/get/domain/all', (c) =>
      c.json(
        this.domains.map((domain) => {
          const boxes = boxesOf(domain.name)
          const left = Math.min(domain.quota - sum(boxes, 'quota'), domain.maxquota)
          return {
            domain_name: domain.name,
            active: domain.active,
            mboxes_in_domain: boxes.length,
            mboxes_left: domain.mailboxes - boxes.length,
            max_num_mboxes_for_domain: domain.mailboxes,
            max_num_aliases_for_domain: domain.aliases,
            aliases_in_domain: this.aliases.filter((alias) => alias.address.endsWith(`@${domain.name}`)).length,
            bytes_total: sum(boxes, 'used'),
            max_quota_for_domain: domain.quota,
            max_quota_for_mbox: domain.maxquota,
            def_quota_for_mbox: domain.defquota,
            max_new_mailbox_quota: left,
            def_new_mailbox_quota: Math.min(domain.defquota, left),
            msgs_total: sum(boxes, 'messages'),
            relayhost: String(domain.relayhost),
            backupmx: 0,
          }
        }),
      ),
    )
    app.get('/get/mailbox/all', (c) =>
      c.json(
        this.boxes.map((box) => {
          const [local_part, name] = box.username.split('@')
          const domain = this.domains.find((entry) => entry.name === name)!
          const others = sum(
            boxesOf(domain.name).filter((entry) => entry !== box),
            'quota',
          )
          return {
            username: box.username,
            local_part,
            name: box.name,
            domain: domain.name,
            active: box.active,
            quota: box.quota,
            quota_used: box.used,
            messages: box.messages,
            max_new_quota: Math.min(domain.quota - others, domain.maxquota),
            attributes: box.attributes,
            authsource: 'mailcow',
            last_imap_login: box.lastImap,
            last_smtp_login: box.lastSmtp,
            last_pop3_login: 0,
            last_sogo_login: box.lastSogo,
            rl: box.limit ?? false,
            rl_scope: box.limit ? 'mailbox' : 'domain',
            created: box.created,
          }
        }),
      ),
    )
    app.get('/get/alias/all', (c) =>
      c.json(
        this.aliases.map((alias) => ({
          ...alias,
          domain: alias.address.split('@')[1],
          is_catch_all: alias.address.startsWith('@') ? 1 : 0,
          public_comment: '',
          group_id: null,
          group_name: null,
        })),
      ),
    )
    app.get('/get/relayhost/all', (c) =>
      c.json(
        this.relays.map((relay) => ({
          ...relay,
          password_short: `${relay.password.slice(0, 3)}...`,
          used_by_domains: this.domains
            .filter((domain) => domain.relayhost === relay.id)
            .map((domain) => domain.name)
            .join(', '),
          used_by_mailboxes: this.boxes
            .filter((box) => box.attributes.relayhost === String(relay.id))
            .map((box) => box.username)
            .join(', '),
        })),
      ),
    )
    app.get('/get/dkim/:domain', (c) => {
      const key = this.keys[c.req.param('domain')]
      return c.json(key ? { pubkey: key.pubkey, length: key.length, dkim_txt: key.record, dkim_selector: key.selector, privkey: '' } : {})
    })

    const strong = (password: string) => password.length >= 10 && /[a-z]/.test(password) && /[A-Z]/.test(password) && /\d/.test(password)
    const quotaProblem = (domain: Domain, quota: number, box: Box | null): unknown => {
      const others = sum(
        boxesOf(domain.name).filter((entry) => entry !== box),
        'quota',
      )
      if (quota > domain.maxquota) return ['mailbox_quota_exceeded', domain.maxquota / MB]
      if (others + quota > domain.quota) return ['mailbox_quota_left_exceeded', (domain.quota - others) / MB]
      return null
    }
    const assign = (box: Box, attr: Json) => {
      for (const key of Object.keys(ATTRIBUTES)) if (attr[key] !== undefined) box.attributes[key] = String(attr[key])
      if (attr.active !== undefined) box.active = Number(attr.active)
      if (attr.name) box.name = String(attr.name)
    }

    app.post('/add/mailbox', async (c) => {
      const attr = (await c.req.json()) as Json
      const username = `${attr.local_part}@${attr.domain}`.toLowerCase()
      const domain = this.domains.find((entry) => entry.name === attr.domain)
      if (!/^[a-z0-9._+-]+@/.test(username)) return bad(c, 'mailbox_invalid')
      if (!domain) return bad(c, ['domain_not_found', attr.domain])
      if (this.box(username)) return bad(c, ['object_exists', username])
      if (this.aliases.some((alias) => alias.address === username)) return bad(c, ['is_alias', username])
      if (attr.password !== attr.password2) return bad(c, 'password_mismatch')
      if (!strong(String(attr.password ?? ''))) return bad(c, 'password_complexity')
      if (boxesOf(domain.name).length >= domain.mailboxes)
        return bad(c, ['max_mailbox_exceeded', boxesOf(domain.name).length, domain.mailboxes])
      const quota = Number(attr.quota ?? 5120) * MB
      const problem = quotaProblem(domain, quota, null)
      if (problem) return bad(c, problem)
      const box: Box = {
        username,
        name: String(attr.name ?? ''),
        password: String(attr.password),
        active: 1,
        quota,
        used: 0,
        messages: 0,
        attributes: { ...ATTRIBUTES },
        limit: attr.rl_value ? { value: String(attr.rl_value), frame: String(attr.rl_frame) } : null,
        lastImap: 0,
        lastSmtp: 0,
        lastSogo: 0,
        created: new Date().toISOString().slice(0, 19).replace('T', ' '),
      }
      assign(box, attr)
      this.boxes.push(box)
      return good(c, ['mailbox_added', username])
    })

    const edit =
      <T>(find: (item: string) => T | undefined, change: (item: T, attr: Json) => unknown, done: string) =>
      async (c: Http) => {
        const { items, attr } = (await c.req.json()) as { items: string[]; attr: Json }
        for (const item of [items].flat()) {
          const found = find(item)
          if (!found) return bad(c, 'access_denied')
          const problem = change(found, attr)
          if (problem) return bad(c, problem)
        }
        return good(c, [done, items.join(', ')])
      }
    app.post(
      '/edit/mailbox',
      edit(
        (item) => this.box(item),
        (box, attr) => {
          const domain = this.domains.find((entry) => box.username.endsWith(`@${entry.name}`))!
          if (attr.password && attr.password !== attr.password2) return 'password_mismatch'
          if (attr.password && !strong(String(attr.password))) return 'password_complexity'
          if (attr.quota !== undefined) {
            const quota = Number(attr.quota) * MB
            const problem = quotaProblem(domain, quota, box)
            if (problem) return problem
            box.quota = quota
          }
          if (attr.password) box.password = String(attr.password)
          assign(box, attr)
          return null
        },
        'mailbox_modified',
      ),
    )
    app.post(
      '/edit/tls_policy',
      edit(
        (item) => this.box(item),
        (box, attr) => assign(box, attr),
        'mailbox_modified',
      ),
    )
    app.post(
      '/edit/rl-mbox',
      edit(
        (item) => this.box(item),
        (box, attr) => {
          if (!['s', 'm', 'h', 'd'].includes(String(attr.rl_frame))) return 'rl_timeframe'
          box.limit = Number(attr.rl_value) > 0 ? { value: String(attr.rl_value), frame: String(attr.rl_frame) } : null
          return null
        },
        'rl_saved',
      ),
    )
    app.post(
      '/edit/domain',
      edit(
        (item) => this.domains.find((domain) => domain.name === item),
        (domain, attr) => {
          if (attr.relayhost !== undefined) domain.relayhost = Number(attr.relayhost)
          return null
        },
        'domain_modified',
      ),
    )
    app.post('/delete/mailbox', async (c) => {
      const items = (await c.req.json()) as string[]
      this.boxes = this.boxes.filter((box) => !items.includes(box.username))
      this.aliases = this.aliases
        .map((alias) => ({
          ...alias,
          goto: alias.goto
            .split(',')
            .filter((target) => !items.includes(target))
            .join(','),
        }))
        .filter((alias) => alias.goto !== '')
      return good(c, ['mailbox_removed', items.join(', ')])
    })

    const target = (attr: Json, before = '') =>
      attr.goto_null === '1'
        ? 'null@localhost'
        : attr.goto_spam === '1'
          ? 'spam@localhost'
          : attr.goto_ham === '1'
            ? 'ham@localhost'
            : String(attr.goto || before)
    const aliasProblem = (address: string, goto: string, own: Alias | null): unknown => {
      const domain = this.domains.find((entry) => entry.name === address.split('@')[1])
      if (!domain) return ['domain_not_found', address.split('@')[1]]
      if (goto === '') return 'goto_empty'
      if (this.box(address) || this.aliases.some((alias) => alias !== own && alias.address === address))
        return ['is_alias_or_mailbox', address]
      return null
    }
    app.post('/add/alias', async (c) => {
      const attr = (await c.req.json()) as Json
      const address = String(attr.address).toLowerCase()
      const goto = target(attr)
      const problem = aliasProblem(address, goto, null)
      if (problem) return bad(c, problem)
      this.aliases.push({
        id: this.#next++,
        address,
        goto,
        active: Number(attr.active) || 0,
        sender_allowed: Number(attr.sender_allowed) || 0,
        private_comment: String(attr.private_comment ?? ''),
      })
      return good(c, ['alias_added', address, this.#next - 1])
    })
    app.post(
      '/edit/alias',
      edit(
        (item) => this.aliases.find((alias) => String(alias.id) === item),
        (alias, attr) => {
          const address = String(attr.address || alias.address).toLowerCase()
          const goto = target(attr, alias.goto)
          const problem = aliasProblem(address, goto, alias)
          if (problem) return problem
          Object.assign(alias, { address, goto })
          if (attr.active !== undefined) alias.active = Number(attr.active)
          if (attr.sender_allowed !== undefined) alias.sender_allowed = Number(attr.sender_allowed)
          if (attr.private_comment !== undefined) alias.private_comment = String(attr.private_comment)
          return null
        },
        'alias_modified',
      ),
    )
    app.post('/delete/alias', async (c) => {
      const items = (await c.req.json()) as string[]
      this.aliases = this.aliases.filter((alias) => !items.includes(String(alias.id)))
      return good(c, ['alias_removed', items.join(', ')])
    })

    app.post('/add/relayhost', async (c) => {
      const attr = (await c.req.json()) as Json
      const escape = (value: unknown) =>
        String(value ?? '')
          .trim()
          .replaceAll(':', '\\:')
      if (!attr.hostname) return bad(c, ['invalid_host', ''])
      const id = Math.max(0, ...this.relays.map((relay) => relay.id)) + 1
      this.relays.push({
        id,
        hostname: String(attr.hostname),
        username: escape(attr.username),
        password: escape(escape(attr.password)),
        active: 1,
      })
      return good(c, ['relayhost_added', ''])
    })
    app.post(
      '/edit/relayhost',
      edit(
        (item) => this.relays.find((relay) => String(relay.id) === item),
        (relay, attr) => {
          if (attr.hostname) relay.hostname = String(attr.hostname)
          if (attr.username !== undefined) relay.username = String(attr.username)
          if (attr.password !== undefined) relay.password = String(attr.password)
          if (attr.active !== undefined) relay.active = Number(attr.active)
          return null
        },
        'object_modified',
      ),
    )
    app.post('/delete/relayhost', async (c) => {
      const items = (await c.req.json()) as string[]
      this.relays = this.relays.filter((relay) => !items.includes(String(relay.id)))
      for (const domain of this.domains) if (items.includes(String(domain.relayhost))) domain.relayhost = 0
      return good(c, ['relayhost_removed', items.join(', ')])
    })

    app.post('/add/dkim', async (c) => {
      const attr = (await c.req.json()) as { domains: string; key_size: string; dkim_selector: string }
      if (this.keys[attr.domains]) return bad(c, ['dkim_domain_or_sel_invalid', attr.domains])
      this.keys[attr.domains] = createKey(Number(attr.key_size), attr.dkim_selector)
      return good(c, ['dkim_added', attr.domains])
    })
    app.post('/delete/dkim', async (c) => {
      for (const domain of (await c.req.json()) as string[]) delete this.keys[domain]
      return good(c, ['dkim_removed', ''])
    })
    app.post('/add/mta-sts', async (c) => {
      const attr = (await c.req.json()) as { domain: string; mode: string; mx: string; max_age: string }
      if (this.mtaSts.has(attr.domain))
        return bad(c, "SQLSTATE[23000]: Integrity constraint violation: 1062 Duplicate entry 'x' for key 'PRIMARY'")
      this.mtaSts.set(attr.domain, { mode: attr.mode, mx: attr.mx, max_age: attr.max_age })
      return c.json({ type: 'success', msg: 'Task completed' })
    })
    app.post(
      '/edit/mta-sts',
      edit(
        (item) => this.mtaSts.get(item),
        (policy, attr) => void Object.assign(policy, { mode: attr.mode, mx: attr.mx, max_age: attr.max_age }),
        'object_modified',
      ),
    )
    return app
  }

  testPage(id: number, from: string, to: string): string {
    const relay = this.relays.find((entry) => entry.id === id)
    if (!relay) return 'Unknown transport.'
    const host = relay.hostname.replace(/^\[|\].*$/g, '')
    const known = relay.password.length > 3
    const line = (style: string, text: string) =>
      `<span style="${style}">${text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</span><br>`
    const server = (text: string) => line('color:darkgreen;font-weight:bold', `SERVER -> CLIENT: ${text}`)
    const client = (text: string) => line('color:#999;font-weight:bold', `CLIENT -> SERVER: ${text}`)
    return [
      `Connection: opening to ${host}:587<br>`,
      'Connection: opened<br>',
      server(`220 ${host} ESMTP ready`),
      client('EHLO mail.emi.example'),
      server(`250-${host}`),
      server('250-STARTTLS'),
      client('STARTTLS'),
      server('220 Ready to start TLS'),
      client('AUTH LOGIN'),
      client('[credentials hidden]'),
      ...(known
        ? [
            server('235 Authentication successful.'),
            client(`MAIL FROM:<${from}>`),
            server('250 Ok'),
            client(`RCPT TO:<${to}>`),
            server('250 Ok'),
            client('DATA'),
            server('354 End data with <CR><LF>.<CR><LF>'),
            client('.'),
            server('250 Ok 0107019b4c2e7a11-5f0d9c3e-000000'),
            client('QUIT'),
            server('221 Bye'),
            'Connection: closed<br>',
          ]
        : [
            server('535 Authentication Credentials Invalid'),
            '<span>&nbsp;&nbsp;&nbsp;&nbsp;↪ SMTP ERROR: Password command failed: 535 Authentication Credentials Invalid</span><br>',
          ]),
    ].join('')
  }
}
