import { m, type Text } from '../../shared/speech.ts'
import type {
  BanInfo,
  ContainerInfo,
  DkimKey,
  HostInfo,
  MailAlias,
  Mailbox,
  MailDomain,
  MailFeature,
  MailProtocol,
  MailRoute,
  QuarantineItem,
  QueueItem,
} from '../../shared/types.ts'
import { InputError, http, parseJson, type HttpOptions } from '../lib/http.ts'
import { classifyFailure } from '../parsers/failure.ts'
import { detectProvider } from '../parsers/provider.ts'
import { domainOf } from '../ingest/ledger.ts'
import { Problem } from '../../shared/problem.ts'
import type { Settings } from '../settings.ts'
import { Gate } from '../sources/gate.ts'
import type { AliasDraft, MailboxDraft, MailServer, PasswordPolicy, QuarantineAction, QueueAction, RouteDraft, RouteTest } from './types.ts'

export type LogService =
  'postfix' | 'dovecot' | 'netfilter' | 'watchdog' | 'acme' | 'sogo' | 'ratelimited' | 'rspamd-history' | 'rspamd-stats' | 'sasl'

type Json = Record<string, unknown>

type Said = string | ((...values: string[]) => Text)

const about =
  (named: (name: string) => Text, plain: Text) =>
  (name = ''): Text =>
    name ? named(name) : plain

const QUOTA_CLASH = m`Die Speichergrenzen dieser Domain widersprechen sich in Mailcow. Prüfe sie dort zuerst.`

const MESSAGES: Record<string, Said> = {
  'authentication failed': m`Mailcow akzeptiert den API-Key nicht`,
  'API read/write access denied': m`Der API-Key darf nur lesen. Für diese Aktion braucht er Lese-Schreib-Zugriff.`,
  access_denied: m`Mailcow verweigert den Zugriff`,
  mailbox_invalid: m`Mailcow hält diese Adresse für ungültig`,
  username_invalid: m`Mailcow hält diese Adresse für ungültig`,
  object_exists: about((name) => m`${name} gibt es schon`, m`Das gibt es schon`),
  is_alias: about((name) => m`${name} ist schon ein Alias`, m`Diese Adresse ist schon ein Alias`),
  is_alias_or_mailbox: about((name) => m`${name} ist schon vergeben`, m`Diese Adresse ist schon vergeben`),
  is_spam_alias: about((name) => m`${name} ist schon ein temporärer Alias`, m`Diese Adresse ist schon ein temporärer Alias`),
  domain_not_found: (name = '') => m`Die Domain ${name} gibt es in Mailcow nicht`,
  domain_invalid: m`Diese Domain gibt es in Mailcow nicht`,
  password_complexity: m`Das Passwort erfüllt die Vorgaben von Mailcow nicht`,
  password_mismatch: m`Die beiden Passwörter sind verschieden`,
  max_mailbox_exceeded: (now = '', most = '') => m`Die Domain hat schon ${now} von ${most} erlaubten Postfächern`,
  mailbox_quota_exceeded: (most = '') => m`In dieser Domain sind je Postfach höchstens ${most} MB erlaubt`,
  mailbox_quota_left_exceeded: (left = '') => m`In dieser Domain sind nur noch ${left} MB frei`,
  unlimited_quota_acl: m`Unbegrenzter Speicher ist hier nicht erlaubt`,
  max_alias_exceeded: m`Die Domain hat schon alle erlaubten Aliasse`,
  alias_empty: m`Die Adresse fehlt`,
  alias_invalid: about((name) => m`${name} ist kein gültiger Alias`, m`Das ist kein gültiger Alias`),
  alias_goto_identical: m`Alias und Ziel sind dieselbe Adresse`,
  alias_group_managed: m`Diesen Alias verwaltet eine Gruppe in Mailcow`,
  goto_empty: m`Das Ziel fehlt`,
  goto_invalid: about((name) => m`${name} ist kein gültiges Ziel`, m`Das ist kein gültiges Ziel`),
  external_goto_denied: about(
    (name) => m`Mailcow erlaubt keine Weiterleitung nach außen: ${name}`,
    m`Mailcow erlaubt keine Weiterleitung nach außen`,
  ),
  comment_too_long: m`Der Kommentar darf höchstens 160 Zeichen haben`,
  relayhost_invalid: m`Diesen Versandweg gibt es nicht mehr`,
  invalid_host: m`Mailcow hält den Server für ungültig`,
  dkim_domain_or_sel_invalid: m`Mailcow hat für diese Domain schon einen Schlüssel oder lehnt den Selektor ab`,
  dkim_domain_or_sel_exists: m`Mailcow hat für diese Domain schon einen Schlüssel`,
  rl_timeframe: m`Der Zeitraum für das Sendelimit ist ungültig`,
  mailbox_defquota_exceeds_mailbox_maxquota: QUOTA_CLASH,
  mailbox_quota_exceeds_domain_quota: QUOTA_CLASH,
  defquota_empty: QUOTA_CLASH,
  maxquota_empty: QUOTA_CLASH,
  max_quota_in_use: QUOTA_CLASH,
  domain_quota_m_in_use: QUOTA_CLASH,
  'Cannot add item': m`Mailcow konnte den Eintrag nicht anlegen`,
  'Cannot edit item': m`Mailcow konnte die Änderung nicht speichern`,
  'Cannot delete item': m`Mailcow konnte den Eintrag nicht löschen`,
}

const number = (value: unknown) => (value === null || value === undefined || value === '' ? 0 : Number(value) || 0)
const string = (value: unknown) => (value === null || value === undefined ? '' : String(value))
const truthy = (value: unknown) => value === 1 || value === '1' || value === true
const seconds = (value: unknown) => (number(value) > 0 ? number(value) * 1000 : null)

const bytesOf = (size: string): number | null => {
  const match = /^([\d.,]+)\s*([KMGTP]?)/i.exec(size)
  return match ? Number(match[1]!.replace(',', '.')) * 1024 ** ' KMGTP'.indexOf(match[2]!.toUpperCase() || ' ') : null
}

function explain(body: unknown, status: number): Text {
  const first = (Array.isArray(body) ? body.find((entry) => entry?.type !== 'success') : body) as { msg?: unknown } | undefined
  const raw = Array.isArray(first?.msg) ? first.msg.join(' ') : string(first?.msg)
  if (raw.startsWith('api access denied for ip'))
    return m`Mailcow lässt die IP ${raw.split(' ').at(-1)} nicht zu. Trage sie beim API-Key ein.`
  const [key = raw, ...values] = Array.isArray(first?.msg) ? first.msg.map(string) : [raw]
  const said = MESSAGES[key]
  if (said) return typeof said === 'string' ? said : said(...values)
  return raw || m`Mailcow antwortet mit HTTP ${status}`
}

const PROTOCOLS: MailProtocol[] = ['imap', 'pop3', 'smtp', 'sieve', 'eas', 'dav']
const flag = (value: boolean) => (value ? '1' : '0')
const TARGETS: Record<string, MailAlias['target']> = { 'null@localhost': 'discard', 'spam@localhost': 'spam', 'ham@localhost': 'ham' }

export function parseRelay(hostname: string): { host: string; port: number } {
  const match = /^\[([^\]]+)\](?::(\d+))?$|^([^:]+)(?::(\d+))?$/.exec(hostname.trim())
  return { host: (match?.[1] ?? match?.[3] ?? hostname).toLowerCase(), port: Number(match?.[2] ?? match?.[4]) || 25 }
}

export function nextSelector(before: string | null): string {
  if (!before) return 'dkim'
  const [, stem = before, digits] = /^(.*?)(\d+)$/.exec(before) ?? []
  return `${stem}${digits ? Number(digits) + 1 : 2}`
}

const unescape = (text: string) =>
  text
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replaceAll('&nbsp;', ' ')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#039;', "'")
    .replaceAll('&amp;', '&')

const CAUSES: [RegExp, string][] = [
  [/^535\b|^530\b|Authentication (credentials invalid|failed)/i, m`Benutzer oder Passwort stimmen nicht`],
  [/not verified/i, m`Der Dienst hat diesen Absender noch nicht bestätigt`],
  [/sending (is )?paused|account is suspended/i, m`Der Dienst hat dein Konto für den Versand gesperrt`],
  [/getaddrinfo|Name or service not known|No address associated/i, m`Den Namen des Servers gibt es im DNS nicht`],
  [/Connection refused/i, m`Der Server nimmt auf diesem Port keine Verbindung an`],
  [/timed? ?out/i, m`Der Server antwortet nicht. Vielleicht sperrt eine Firewall diesen Port.`],
  [/unreachable|No route to host/i, m`Der Server ist von Mailcow aus nicht erreichbar`],
]

const FROM_SERVER = 'SERVER -> CLIENT: '
const FROM_CLIENT = 'CLIENT -> SERVER: '

function tidyDialog(page: string): string[] {
  const lines = unescape(page)
    .split('\n')
    .map((line) => line.replace(/ \[[^\]]*\.php line \d+\]$/, '').trimEnd())
    .filter((line) => line.trim() !== '')
  const kept: string[] = []
  let options = false
  for (const line of lines) {
    if (options) {
      options = line !== ')'
      continue
    }
    const opening = /^(Connection: opening to .+?), timeout=.*\($/.exec(line)?.[1]
    if (opening) options = true
    if (line.startsWith(`${FROM_SERVER}334`) || /SMTP connect\(\) failed\. https/.test(line)) continue
    const secret = /credentials hidden|^CLIENT -> SERVER: AUTH/i.test(line)
      ? `${FROM_CLIENT}(Zugangsdaten)`
      : line.replace(/^\s*↪\s*/, '↪ ')
    if (secret !== kept.at(-1) || secret === line) kept.push(opening ?? secret)
  }
  return kept
}

function refusalIn(dialog: string[]): string | null {
  const at = dialog.findLastIndex((line) => /^SERVER -> CLIENT: [45]\d\d/.test(line))
  if (at === -1) return null
  const more: string[] = []
  for (const line of dialog.slice(at + 1)) {
    const rest = /^↪ [45]\d\d[ -](.*)$/.exec(line)
    if (!rest) break
    more.push(rest[1]!)
  }
  return [dialog[at]!.slice(FROM_SERVER.length).replace(/^(\d\d\d)-/, '$1 '), ...more].join(' ')
}

export function readRelayTest(page: string): RouteTest {
  const dialog = tidyDialog(page)
  if (dialog.length === 0)
    return { ok: false, cause: m`Mailcow hat den Test nicht ausgeführt. Der API-Key braucht Lese-Schreib-Zugriff.`, answer: '', dialog }
  const failed = dialog.findLast((line) => /SMTP ERROR|Connection failed|Unknown transport|Permission denied/i.test(line))
  const body = dialog.findIndex((line) => /^CLIENT -> SERVER: DATA/i.test(line))
  const accepted = body === -1 ? undefined : dialog.slice(body).findLast((line) => line.startsWith(`${FROM_SERVER}250`))
  const refusal = refusalIn(dialog)
  if (accepted && !failed && !refusal) return { ok: true, cause: null, answer: accepted.slice(FROM_SERVER.length), dialog }
  const reason = dialog.findLast((line) => /SMTP ERROR: Failed to connect|Connection failed/i.test(line)) ?? failed ?? dialog.at(-1)!
  const answer = refusal ?? reason.replace(/^↪ /, '').replace(/^SMTP ERROR: Failed to connect to server: /i, '')
  return { ok: false, cause: CAUSES.find(([pattern]) => pattern.test(answer))?.[1] ?? null, answer, dialog }
}

function rows(body: unknown): Json[] {
  if (Array.isArray(body)) return body.filter((entry): entry is Json => typeof entry === 'object' && entry !== null)
  return []
}

const FEATURES: MailFeature[] = [
  'aliases',
  'bans',
  'catch_all',
  'comments',
  'containers',
  'dkim_replace',
  'hold',
  'host',
  'limits',
  'mailbox_details',
  'mta_sts',
  'protocols',
  'quarantine',
  'route_switch',
  'route_test',
  'rspamd',
  'tls_policy',
]

export class MailcowClient implements MailServer {
  readonly kind = 'mailcow'
  readonly title = 'Mailcow'
  readonly features = FEATURES
  readonly #settings: Settings['mailcow']
  readonly #gate = new Gate()
  #writable: boolean | null = null

  constructor(settings: Settings['mailcow']) {
    this.#settings = settings
  }

  get configured() {
    return Boolean(this.#settings.url && this.#settings.apiKey)
  }

  retry() {
    this.#gate.retry()
  }

  async #call(path: string, options: HttpOptions = {}): Promise<unknown> {
    if (!this.configured) throw new Problem(m`Mailcow ist noch nicht eingerichtet`)
    const response = await this.#gate.pass(
      () =>
        http(`${this.#settings.url}/api/v1/${path}`, {
          insecure: this.#settings.insecure,
          timeout: 30_000,
          ...options,
          headers: { 'x-api-key': this.#settings.apiKey, ...options.headers },
        }),
      ({ status, text }) => (status === 401 ? explain(parseJson(text), status) : null),
    )
    const body = parseJson<unknown>(response.text)
    if (response.status === 403) throw new InputError(explain(body, response.status))
    if (response.status >= 400) throw new Problem(explain(body, response.status))
    if (body === null)
      throw new Problem(
        response.text.trimStart().startsWith('<') ? m`Unter dieser Adresse antwortet keine Mailcow-API` : m`Antwort ist kein gültiges JSON`,
      )
    if (!Array.isArray(body) && (body as Json).type === 'error') throw new Problem(explain(body, response.status))
    return body
  }

  async #write(path: string, payload: unknown): Promise<void> {
    const body = await this.#call(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) })
    const failed = rows(body).find((entry) => entry.type === 'danger' || entry.type === 'error')
    if (failed) throw new InputError(explain([failed], 200))
  }

  async writable(): Promise<boolean> {
    if (this.#writable !== null) return this.#writable
    const response = await this.#gate.pass(
      () =>
        http(`${this.#settings.url}/api/v1/edit/relais-access-check`, {
          method: 'POST',
          insecure: this.#settings.insecure,
          headers: { 'x-api-key': this.#settings.apiKey, 'content-type': 'application/json' },
          body: JSON.stringify({ items: [], attr: {} }),
        }),
      ({ status, text }) => (status === 401 ? explain(parseJson(text), status) : null),
    )
    this.#writable = response.status !== 403
    return this.#writable
  }

  async logs(service: LogService, count: number): Promise<Json[]> {
    return rows(await this.#call(`get/logs/${service}/${count}`))
  }

  async rspamdStat(): Promise<Json> {
    return (await this.#call('get/logs/rspamd-stats')) as Json
  }

  async rspamdActions(): Promise<unknown> {
    return this.#call('get/rspamd/actions')
  }

  async version(): Promise<string | null> {
    const body = (await this.#call('get/status/version')) as Json
    return string(body.version) || null
  }

  async containers(): Promise<ContainerInfo[]> {
    const body = (await this.#call('get/status/containers')) as Record<string, Json>
    return Object.values(body)
      .filter((entry) => entry && typeof entry === 'object' && entry.container)
      .map((entry) => ({
        name: string(entry.container).replace(/-mailcow$/, ''),
        state: string(entry.state),
        startedAt: Date.parse(string(entry.started_at)) || null,
        image: string(entry.image),
      }))
      .sort((a, b) => a.name.localeCompare(b.name))
  }

  async host(): Promise<HostInfo> {
    const [version, vmail, host] = await Promise.allSettled([this.version(), this.#call('get/status/vmail'), this.#call('get/status/host')])
    if (version.status === 'rejected') throw version.reason
    const disk = vmail.status === 'fulfilled' ? (vmail.value as Json) : null
    const stats = host.status === 'fulfilled' ? (host.value as { cpu?: Json; memory?: Json; uptime?: number; architecture?: string }) : null
    return {
      version: version.value,
      cores: stats?.cpu ? number(stats.cpu.cores) : null,
      cpu: stats?.cpu ? number(stats.cpu.usage) : null,
      memoryTotal: stats?.memory ? number(stats.memory.total) : null,
      memory: stats?.memory ? number(stats.memory.usage) : null,
      uptime: stats?.uptime ?? null,
      architecture: stats?.architecture ?? null,
      disk: disk?.used_percent
        ? {
            device: string(disk.disk),
            total: bytesOf(string(disk.total)),
            used: bytesOf(string(disk.used)),
            percent: Number.parseInt(string(disk.used_percent), 10) || 0,
          }
        : null,
    }
  }

  async queue(): Promise<QueueItem[]> {
    return rows(await this.#call('get/mailq/all')).map((entry) => ({
      id: string(entry.queue_id),
      queue: string(entry.queue_name),
      at: number(entry.arrival_time) * 1000,
      size: number(entry.message_size),
      sender: string(entry.sender).toLowerCase(),
      message: null,
      recipients: (Array.isArray(entry.recipients) ? entry.recipients : []).map((value) => {
        const text =
          typeof value === 'object' && value
            ? `${string((value as Json).address)} (${string((value as Json).delay_reason)})`
            : string(value)
        const match = /^(\S+) \((.*)\)$/s.exec(text)
        const address = (match?.[1] ?? text).toLowerCase()
        const reason = match?.[2] || null
        const relay = /(?:host|to|with) ([^\s[]+)\[/.exec(reason ?? '')?.[1] ?? null
        return {
          address,
          reason,
          category: reason ? classifyFailure({ text: reason, dsn: '4.0.0' }).category : null,
          provider: detectProvider(relay, domainOf(address)),
        }
      }),
    }))
  }

  async queueAction(action: QueueAction, ids: string[]): Promise<void> {
    if (action === 'delete') return this.#write('delete/mailq', ids)
    if (action === 'flush') return this.#write('edit/mailq', { items: [], attr: { action: 'flush' } })
    return this.#write('edit/mailq', { items: ids, attr: { action } })
  }

  async quarantine(): Promise<QuarantineItem[]> {
    return rows(await this.#call('get/quarantine/all')).map((entry) => ({
      id: number(entry.id),
      qid: string(entry.qid),
      subject: string(entry.subject),
      virus: number(entry.virus_flag) > 0,
      score: number(entry.score),
      rcpt: string(entry.rcpt).toLowerCase(),
      sender: string(entry.sender).toLowerCase(),
      action: string(entry.action),
      at: number(entry.created) * 1000,
      notified: truthy(entry.notified),
    }))
  }

  async quarantineAction(action: QuarantineAction, ids: number[]): Promise<void> {
    if (action === 'delete') return this.#write('delete/qitem', ids.map(String))
    return this.#write('edit/qitem', { items: ids.map(String), attr: { action } })
  }

  async domains(): Promise<MailDomain[]> {
    const domains = rows(await this.#call('get/domain/all')).map((entry): MailDomain => ({
      name: string(entry.domain_name).toLowerCase(),
      active: truthy(entry.active),
      mailboxes: number(entry.mboxes_in_domain),
      maxMailboxes: number(entry.max_num_mboxes_for_domain),
      aliases: number(entry.aliases_in_domain),
      maxAliases: number(entry.max_num_aliases_for_domain),
      bytes: number(entry.bytes_total),
      quota: number(entry.max_quota_for_domain),
      quotaLeft: number(entry.max_new_mailbox_quota),
      mailboxQuota: number(entry.max_quota_for_mbox),
      defaultQuota: number(entry.def_new_mailbox_quota),
      messages: number(entry.msgs_total),
      route: number(entry.relayhost) || null,
      backup: truthy(entry.backupmx),
      dkim: [],
    }))
    const waiting = [...domains]
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        for (let domain = waiting.pop(); domain; domain = waiting.pop()) domain.dkim = await this.#dkim(domain.name).catch(() => [])
      }),
    )
    return domains
  }

  async routes(): Promise<MailRoute[]> {
    return rows(await this.#call('get/relayhost/all')).map((entry) => ({
      id: number(entry.id),
      ...parseRelay(string(entry.hostname)),
      user: string(entry.username).replaceAll('\\:', ':'),
      active: truthy(entry.active),
    }))
  }

  async aliases(): Promise<MailAlias[]> {
    return rows(await this.#call('get/alias/all')).map((entry) => {
      const goto = string(entry.goto)
      return {
        id: number(entry.id),
        address: string(entry.address).toLowerCase(),
        domain: string(entry.domain).toLowerCase(),
        goto: TARGETS[goto] ? [] : goto.split(',').filter(Boolean),
        target: TARGETS[goto] ?? 'forward',
        active: truthy(entry.active),
        catchAll: truthy(entry.is_catch_all) || string(entry.address).startsWith('@'),
        senderAllowed: entry.sender_allowed === undefined || truthy(entry.sender_allowed),
        comment: string(entry.private_comment) || string(entry.public_comment),
        group: entry.group_id ? string(entry.group_name) || 'Gruppe' : null,
      }
    })
  }

  async #dkim(domain: string): Promise<DkimKey[]> {
    const body = (await this.#call(`get/dkim/${encodeURIComponent(domain)}`)) as Json
    if (!body.pubkey) return []
    const record = string(body.dkim_txt).replace(/"\s*"/g, '').replace(/^"|"$/g, '')
    return [{ selector: string(body.dkim_selector) || 'dkim', length: string(body.length), record }]
  }

  async mailboxes(): Promise<Mailbox[]> {
    return rows(await this.#call('get/mailbox/all')).map((entry) => {
      const limit = entry.rl as { value?: unknown; frame?: unknown } | false | null
      const attributes = (entry.attributes ?? {}) as Json
      const on = (key: string) => attributes[key] === undefined || truthy(attributes[key])
      return {
        address: string(entry.username).toLowerCase(),
        name: string(entry.name),
        domain: string(entry.domain).toLowerCase(),
        active: truthy(entry.active),
        quota: number(entry.quota),
        quotaMax: number(entry.max_new_quota),
        used: number(entry.quota_used),
        messages: number(entry.messages),
        protocols: PROTOCOLS.filter((protocol) => on(`${protocol}_access`)),
        webmail: on('sogo_access'),
        forceTlsIn: truthy(attributes.tls_enforce_in),
        forceTlsOut: truthy(attributes.tls_enforce_out),
        forcePassword: truthy(attributes.force_pw_update),
        shared: truthy(attributes.shared),
        login: string(entry.authsource) || 'mailcow',
        route: number(attributes.relayhost) || null,
        lastImap: seconds(entry.last_imap_login),
        lastSmtp: seconds(entry.last_smtp_login),
        lastPop3: seconds(entry.last_pop3_login),
        lastSogo: seconds(entry.last_sogo_login),
        limit: limit && limit.value ? { value: number(limit.value), frame: string(limit.frame) } : null,
        limitInherited: entry.rl_scope === 'domain',
        created: string(entry.created) || null,
      }
    })
  }

  async passwordPolicy(): Promise<PasswordPolicy> {
    const body = (await this.#call('get/passwordpolicy')) as Json
    return {
      length: number(body.length) || 6,
      letters: truthy(body.chars),
      numbers: truthy(body.numbers),
      mixedCase: truthy(body.lowerupper),
      special: truthy(body.special_chars),
    }
  }

  #mailboxAttributes(draft: Partial<MailboxDraft>): Json {
    const attributes: Json = {}
    if (draft.name !== undefined) attributes.name = draft.name
    if (draft.active !== undefined) attributes.active = flag(draft.active)
    if (draft.quota !== undefined) attributes.quota = String(Math.round(draft.quota / 1_048_576))
    if (draft.password) Object.assign(attributes, { password: draft.password, password2: draft.password })
    if (draft.protocols) for (const protocol of PROTOCOLS) attributes[`${protocol}_access`] = flag(draft.protocols.includes(protocol))
    if (draft.webmail !== undefined) attributes.sogo_access = flag(draft.webmail)
    if (draft.forcePassword !== undefined) attributes.force_pw_update = flag(draft.forcePassword)
    if (draft.route !== undefined) attributes.relayhost = String(draft.route)
    return attributes
  }

  async addMailbox(address: string, draft: MailboxDraft): Promise<void> {
    const [local_part, domain] = address.split('@')
    await this.#write('add/mailbox', {
      local_part,
      domain,
      authsource: 'mailcow',
      ...this.#mailboxAttributes(draft),
      tls_enforce_in: flag(draft.forceTlsIn),
      tls_enforce_out: flag(draft.forceTlsOut),
      ...(draft.limit ? { rl_value: String(draft.limit.value), rl_frame: draft.limit.frame } : {}),
    })
  }

  async editMailbox(address: string, draft: Partial<MailboxDraft>): Promise<void> {
    const attr = this.#mailboxAttributes(draft)
    if (Object.keys(attr).length > 0) await this.#write('edit/mailbox', { items: [address], attr })
    if (draft.forceTlsIn !== undefined || draft.forceTlsOut !== undefined)
      await this.#write('edit/tls_policy', {
        items: [address],
        attr: {
          ...(draft.forceTlsIn === undefined ? {} : { tls_enforce_in: flag(draft.forceTlsIn) }),
          ...(draft.forceTlsOut === undefined ? {} : { tls_enforce_out: flag(draft.forceTlsOut) }),
        },
      })
    if (draft.limit !== undefined)
      await this.#write('edit/rl-mbox', {
        items: [address],
        attr: { rl_value: draft.limit ? String(draft.limit.value) : '', rl_frame: draft.limit?.frame ?? 'h' },
      })
  }

  deleteMailbox(address: string): Promise<void> {
    return this.#write('delete/mailbox', [address])
  }

  #aliasAttributes(draft: AliasDraft): Json {
    return {
      address: draft.address,
      ...(draft.target === 'forward' ? { goto: draft.goto.join(',') } : {}),
      goto_null: flag(draft.target === 'discard'),
      goto_spam: flag(draft.target === 'spam'),
      goto_ham: flag(draft.target === 'ham'),
      active: flag(draft.active),
      sender_allowed: flag(draft.senderAllowed),
      private_comment: draft.comment,
    }
  }

  addAlias(draft: AliasDraft): Promise<void> {
    if (draft.target === 'forward' && draft.goto.includes(draft.address)) throw new InputError(m`Alias und Ziel sind dieselbe Adresse`)
    return this.#write('add/alias', { ...this.#aliasAttributes(draft), sogo_visible: '0', internal: '0', public_comment: '' })
  }

  editAlias(id: number, draft: AliasDraft): Promise<void> {
    return this.#write('edit/alias', { items: [String(id)], attr: this.#aliasAttributes(draft) })
  }

  deleteAlias(id: number): Promise<void> {
    return this.#write('delete/alias', [String(id)])
  }

  async addRoute({ host, port, user, password }: RouteDraft): Promise<number | null> {
    const before = new Set((await this.routes()).map((route) => route.id))
    await this.#write('add/relayhost', { hostname: `[${host}]:${port}`, username: user, password })
    const added = (await this.routes()).find((route) => !before.has(route.id) && route.host === host && route.port === port)
    if (added && /:/.test(user + password))
      await this.#write('edit/relayhost', { items: [String(added.id)], attr: { username: user, password } })
    return added?.id ?? null
  }

  editRoute(id: number, draft: Partial<RouteDraft> & { active?: boolean }): Promise<void> {
    return this.#write('edit/relayhost', {
      items: [String(id)],
      attr: {
        ...(draft.host && draft.port ? { hostname: `[${draft.host}]:${draft.port}` } : {}),
        ...(draft.user === undefined ? {} : { username: draft.user }),
        ...(draft.password ? { password: draft.password } : {}),
        ...(draft.active === undefined ? {} : { active: flag(draft.active) }),
      },
    })
  }

  deleteRoute(id: number): Promise<void> {
    return this.#write('delete/relayhost', [String(id)])
  }

  assignDomain(domain: string, route: number): Promise<void> {
    return this.#write('edit/domain', { items: [domain], attr: { relayhost: String(route) } })
  }

  assignMailboxes(addresses: string[], route: number): Promise<void> {
    return this.#write('edit/mailbox', { items: addresses, attr: { relayhost: String(route) } })
  }

  async testRoute(id: number, from: string, to: string): Promise<RouteTest> {
    const query = new URLSearchParams({
      transport_id: String(id),
      transport_type: 'sender-dependent',
      mail_from: from,
      mail_rcpt: to,
    })
    const response = await http(`${this.#settings.url}/inc/ajax/transport_check.php?${query}`, {
      insecure: this.#settings.insecure,
      timeout: 60_000,
      headers: { 'x-api-key': this.#settings.apiKey, accept: 'text/html' },
    })
    if (response.status >= 400) throw new Problem(m`Mailcow antwortet auf den Test mit HTTP ${response.status}`)
    if (/<html|<!doctype/i.test(response.text))
      throw new Problem(m`Mailcow hat den Test nicht ausgeführt. Der API-Key braucht Lese-Schreib-Zugriff.`)
    return readRelayTest(response.text)
  }

  async createDkim(domain: string, before: string | null): Promise<string> {
    const selector = nextSelector(before)
    if (before) await this.#write('delete/dkim', [domain])
    try {
      await this.#write('add/dkim', { dkim_selector: selector, domains: domain, key_size: '2048' })
    } catch (error) {
      if (!before) throw error
      throw new InputError(m`Der alte Schlüssel ist gelöscht, der neue fehlt noch: ${(error as Error).message}. Versuche es noch einmal.`)
    }
    return selector
  }

  async setMtaSts(domain: string, host: string, mode: 'testing' | 'enforce'): Promise<void> {
    const attr = { version: 'stsv1', mode, mx: host, max_age: mode === 'enforce' ? '604800' : '86400', active: '1' }
    try {
      await this.#write('add/mta-sts', { domain, ...attr })
    } catch (error) {
      if (!(error instanceof InputError) || !/duplicate|1062/i.test(error.message)) throw error
      await this.#write('edit/mta-sts', { items: [domain], attr })
    }
  }

  async bans(): Promise<BanInfo> {
    const body = (await this.#call('get/fail2ban')) as Json
    return {
      banTime: body.ban_time === undefined ? null : number(body.ban_time),
      maxAttempts: body.max_attempts === undefined ? null : number(body.max_attempts),
      active: rows(body.active_bans).map((entry) => ({
        network: string(entry.network),
        until: string(entry.banned_until),
        leaving: truthy(entry.queued_for_unban),
      })),
      permanent: rows(body.perm_bans).map((entry) => string(entry.network)),
    }
  }

  async unban(network: string): Promise<void> {
    return this.#write('edit/fail2ban', { items: [network], attr: { action: 'unban' } })
  }
}
