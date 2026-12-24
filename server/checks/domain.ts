import { createPublicKey } from 'node:crypto'
import { canonical, cleanHost, type RecordEdit } from '../../shared/records.ts'
import { m, type Text } from '../../shared/speech.ts'
import type {
  CheckState,
  DomainCheck,
  DomainReport,
  RecordCheck,
  RecordState,
  ServerAddress,
  ServerReport,
  ServiceRecord,
} from '../../shared/types.ts'
import { describeError } from '../lib/http.ts'
import type { NetworkTools } from '../sources/network.ts'
import { amendSpf, SpfChecker } from './spf.ts'

export interface DkimExpectation {
  selector: string
  record: string | null
  origin: 'server' | 'service' | 'settings'
  service?: string
  target?: string
}

export interface SenderService {
  title: Text
  include: string
  formerly?: string[]
}

export interface ServiceDemand {
  title: string
  records: ServiceRecord[]
}

export interface DomainInput {
  domain: string
  hostname: string
  addresses: string[]
  selectors: DkimExpectation[]
  fingerprints: { spki: string; certificate: string } | null
  senders?: SenderService[]
  services?: ServiceDemand[]
  reportAddress?: string | null
  ownDomains?: string[]
}

export interface ServerInput {
  hostname: string
  addresses: string[]
  fixed: boolean
  issuer: string | null
}

const POLICIES: Record<string, string> = { none: m`nur beobachten`, quarantine: m`in den Spam-Ordner`, reject: m`ablehnen` }
const ORDER: CheckState[] = ['fail', 'warn', 'unknown', 'info', 'ok']

export function parseTags(record: string): Record<string, string> {
  const tags: Record<string, string> = {}
  for (const part of record.split(';')) {
    const index = part.indexOf('=')
    if (index > 0) tags[part.slice(0, index).trim().toLowerCase()] = part.slice(index + 1).trim()
  }
  return tags
}

export function changeBetween(before: DomainCheck, after: DomainCheck): { before: string | null; after: string | null } | null {
  const several = after.records.length > 1
  const lines = ({ records }: DomainCheck, name: string | null) =>
    records
      .filter((record) => name === null || record.name === name)
      .flatMap(({ name, type, live }) => live.map((value) => (several ? `${name} ${type} ${value}` : value)))
      .join('\n')
  const names =
    after.id === 'dmarc'
      ? [null]
      : [...new Set(after.records.map(({ name }) => name))].filter((name) => before.records.some((record) => record.name === name))
  const changed = names.filter((name) => lines(before, name) !== lines(after, name))
  if (changed.length === 0) return null
  const text = (check: DomainCheck) =>
    changed
      .map((name) => lines(check, name))
      .filter(Boolean)
      .join('\n') || null
  return { before: text(before), after: text(after) }
}

function check(id: DomainCheck['id'], title: Text, state: CheckState, summary: Text, rest: Partial<DomainCheck> = {}): DomainCheck {
  const records = rest.records ?? []
  return { id, title, state, summary, notes: [], setup: null, ...rest, records }
}

const DIRECT = new Set(['A', 'AAAA', 'CNAME'])

const replacement = (type: string, name: string, add: string[]): RecordEdit => ({
  type,
  name,
  remove: { prefix: '' },
  add,
  ...(DIRECT.has(type) && add.length > 0 ? { proxied: false } : {}),
})

function entry(type: string, name: string, live: string[], rest: { state?: RecordState; want?: string | null; edits?: RecordEdit[] } = {}) {
  const { want = null, state = 'ok', edits } = rest
  const fallback: RecordEdit[] = want === null ? [] : [replacement(type, name, [want])]
  const sorted = live.toSorted((a, b) => a.localeCompare(b, 'en', { numeric: true }))
  return { type, name, state, live: sorted, want, edits: edits ?? fallback, pending: null } satisfies RecordCheck
}

async function guarded(id: DomainCheck['id'], title: string, work: () => Promise<DomainCheck>): Promise<DomainCheck> {
  try {
    return await work()
  } catch (error) {
    return check(id, title, 'unknown', m`Konnte nicht geprüft werden: ${describeError(error)}`)
  }
}

function keyBits(value: string): number | null {
  try {
    const key = createPublicKey({ key: value, encoding: 'base64', format: 'der', type: 'spki' })
    return key.asymmetricKeyDetails?.modulusLength ?? null
  } catch {
    return null
  }
}

const keyOf = (record: string) => (parseTags(record).p ?? '').replace(/\s/g, '')
const family = (domain: string) => domain.split('.').slice(-2).join('.')

export class DomainChecker {
  readonly #net: NetworkTools

  constructor(net: NetworkTools) {
    this.#net = net
  }

  async run(input: DomainInput): Promise<DomainReport> {
    const checks = await Promise.all([
      guarded('mx', 'MX', () => this.#mx(input)),
      guarded('spf', 'SPF', () => this.#spf(input)),
      guarded('dkim', 'DKIM', () => this.#dkim(input)),
      guarded('dmarc', 'DMARC', () => this.#dmarc(input)),
      ...(input.services ?? []).map((service) => guarded('service', service.title, () => this.#service(service))),
      guarded('mta_sts', 'MTA-STS', () => this.#mtaSts(input)),
      guarded('dane', 'DANE', () => this.#dane(input)),
      guarded('tls_rpt', m`TLS-Berichte`, () => this.#tlsReporting(input)),
      guarded('autoconfig', m`Autokonfiguration`, () => this.#autoconfig(input)),
      guarded('bimi', 'BIMI', () => this.#bimi(input)),
    ])
    return { domain: input.domain, at: Date.now(), checks }
  }

  async server({ hostname, addresses, fixed, issuer }: ServerInput): Promise<ServerReport> {
    const [results, address, caa] = await Promise.all([
      Promise.all(addresses.map((ip) => this.#reverse(hostname, ip))),
      guarded('address', m`Adresse`, () => this.#address(hostname, addresses, fixed)),
      guarded('caa', 'CAA', () => this.#caa(hostname, issuer)),
    ])
    return { hostname, at: Date.now(), addresses: results, checks: [address, caa] }
  }

  async #reverse(hostname: string, ip: string): Promise<ServerAddress> {
    try {
      const names = (await this.#net.lookup('PTR', ip)).map((name) => name.toLowerCase().replace(/\.$/, ''))
      if (names.length === 0) return { ip, state: 'fail', names, summary: m`Kein Reverse DNS. Viele Anbieter lehnen dich deshalb ab.` }
      const type = ip.includes(':') ? 'AAAA' : 'A'
      const forward = await Promise.all(names.map((name) => this.#net.lookup(type, name)))
      if (!forward.some((entries) => entries.map((value) => canonical(type, value)).includes(canonical(type, ip))))
        return { ip, state: 'fail', names, summary: m`${names[0]} zeigt nicht zurück auf ${ip}` }
      if (hostname && !names.includes(hostname.toLowerCase()))
        return { ip, state: 'warn', names, summary: m`Reverse DNS nennt ${names[0]} statt ${hostname}` }
      return { ip, state: 'ok', names, summary: m`Reverse DNS stimmt in beide Richtungen` }
    } catch (error) {
      return { ip, state: 'unknown', names: [], summary: m`Konnte nicht geprüft werden: ${describeError(error)}` }
    }
  }

  async #address(hostname: string, addresses: string[], fixed: boolean): Promise<DomainCheck> {
    const [four, six] = await Promise.all([this.#net.lookup('A', hostname), this.#net.lookup('AAAA', hostname)])
    const wanted = {
      A: addresses.filter((ip) => !ip.includes(':')),
      AAAA: addresses.filter((ip) => ip.includes(':')).map((ip) => canonical('AAAA', ip)),
    }
    const live = { A: four, AAAA: six.map((ip) => canonical('AAAA', ip)) }
    const records = (['A', 'AAAA'] as const)
      .filter((type) => live[type].length > 0 || (fixed && wanted[type].length > 0))
      .map((type) => {
        const right = !fixed || wanted[type].length === 0 || wanted[type].every((ip) => live[type].includes(ip))
        if (right) return entry(type, hostname, live[type])
        return entry(type, hostname, live[type], {
          state: live[type].length === 0 ? 'missing' : 'wrong',
          want: wanted[type].join(', '),
          edits: [replacement(type, hostname, wanted[type])],
        })
      })
    if (records.length === 0) return check('address', m`Adresse`, 'fail', m`${hostname} hat keine IP-Adresse`)
    const off = records.filter((record) => record.state !== 'ok')
    if (off.length > 0)
      return check('address', m`Adresse`, 'fail', m`${hostname} zeigt nicht auf deine Versand-IP ${off[0]!.want}`, { records })
    return check('address', m`Adresse`, 'ok', m`${hostname} zeigt auf ${{ list: [...live.A, ...live.AAAA], and: true }}`, { records })
  }

  async #caa(hostname: string, issuer: string | null): Promise<DomainCheck> {
    const labels = hostname.split('.')
    let name = hostname
    let found: string[] = []
    for (let index = 0; index <= labels.length - 2 && found.length === 0; index++) {
      name = labels.slice(index).join('.')
      found = (await this.#net.lookup('CAA', name)).map((record) => canonical('CAA', `${record.critical} ${record.tag} ${record.value}`))
    }
    if (found.length === 0)
      return check('caa', 'CAA', 'info', m`Keine Einschränkung, jede Zertifizierungsstelle darf Zertifikate ausstellen`)
    const issuers = found.filter((value) => /^\d+ issue "/.test(value))
    const allowed = issuers.some((value) => /"letsencrypt\.org/.test(value))
    if (!/let.s encrypt/i.test(issuer ?? '') || issuers.length === 0 || allowed)
      return check('caa', 'CAA', 'ok', m`Deine Zertifizierungsstelle ist erlaubt`, { records: [entry('CAA', name, found)] })
    return check('caa', 'CAA', 'fail', m`Let’s Encrypt ist nicht erlaubt. Das nächste Zertifikat lässt sich so nicht erneuern.`, {
      records: [
        entry('CAA', name, found, {
          state: 'wrong',
          want: '0 issue "letsencrypt.org"',
          edits: [{ type: 'CAA', name, remove: [], add: ['0 issue "letsencrypt.org"'] }],
        }),
      ],
    })
  }

  async #mailServers({ domain, hostname }: DomainInput) {
    const found = (await this.#net.lookup('MX', domain)).map((record) => ({ ...record, exchange: cleanHost(record.exchange) }))
    const addresses = await Promise.all(
      found.map(async ({ exchange }) => [...(await this.#net.lookup('A', exchange)), ...(await this.#net.lookup('AAAA', exchange))]),
    )
    const own = hostname !== '' && found.some((record) => record.exchange === hostname.toLowerCase())
    const dead = found.filter((_, index) => addresses[index]!.length === 0)
    const alive = found.filter((record) => !dead.includes(record))
    const broken = hostname !== '' && !own && alive.length < Math.max(found.length, 1)
    return { found, own, dead, repaired: broken ? [...alive, { priority: 10, exchange: hostname }] : null }
  }

  async #mx(input: DomainInput): Promise<DomainCheck> {
    const { domain, hostname } = input
    const { found, own, dead } = await this.#mailServers(input)
    const text = (record: { priority: number; exchange: string }) => `${record.priority} ${record.exchange}`
    const want = hostname ? `10 ${hostname}` : null
    const live = found.map(text)
    const line = (state: RecordState, edits?: RecordEdit[]) => [
      entry('MX', domain, live, { state, want: state === 'ok' ? null : want, ...(edits ? { edits } : {}) }),
    ]
    if (found.length === 0)
      return check('mx', 'MX', 'fail', m`Kein MX-Eintrag, die Domain empfängt keine E-Mails`, {
        records: line('missing'),
        notes: want
          ? []
          : [m`Trage in den Einstellungen den Hostnamen des Mailservers ein, dann schlägt Relais den passenden Eintrag vor.`],
      })
    if (dead.length > 0) {
      const edits: RecordEdit[] = [{ type: 'MX', name: domain, remove: dead.map(text), add: own || !want ? [] : [want] }]
      return check('mx', 'MX', 'fail', m`${dead[0]!.exchange} hat keine IP-Adresse`, {
        records: own && dead.some((record) => record.exchange === hostname.toLowerCase()) ? line('ok') : line('wrong', edits),
      })
    }
    const names = found.map((record) => record.exchange)
    if (hostname && !own)
      return check('mx', 'MX', 'info', m`E-Mails gehen an ${names[0]}, nicht direkt an ${hostname}`, { records: line('advice') })
    return check('mx', 'MX', 'ok', names.length === 1 ? m`Zeigt auf ${names[0]}` : m`${names.length} Server eingetragen`, {
      records: line('ok'),
    })
  }

  async #curedByMail(input: DomainInput, refused: string[]): Promise<boolean> {
    const { repaired } = await this.#mailServers(input)
    if (!repaired) return false
    const checker = new SpfChecker(this.#net, new Map([[input.domain, repaired]]))
    const reports = await Promise.all(refused.map((ip) => checker.inspect(input.domain, ip)))
    return reports.every((report) => report.result === 'pass')
  }

  async #spf(input: DomainInput): Promise<DomainCheck> {
    const { domain, hostname, addresses, senders = [] } = input
    const checker = new SpfChecker(this.#net)
    const reports = await Promise.all((addresses.length > 0 ? addresses : [null]).map((ip) => checker.inspect(domain, ip)))
    const report = reports[0]!
    const line = (state: RecordState, want: string | null = null) => ({
      records: [
        entry('TXT', domain, report.records, {
          state,
          want,
          edits: want === null ? [] : [{ type: 'TXT', name: domain, remove: { prefix: 'v=spf1' }, add: [want] }],
        }),
      ],
    })
    const own = hostname ? [`a:${hostname}`] : []
    const missing = senders.filter((sender) => ![sender.include, ...(sender.formerly ?? [])].some((name) => report.includes.includes(name)))
    const includes = missing.map((sender) => `include:${sender.include}`)
    if (!report.record)
      return check(
        'spf',
        'SPF',
        'fail',
        m`Kein SPF-Eintrag gefunden`,
        line('missing', ['v=spf1', 'mx', ...own, ...includes, '-all'].join(' ')),
      )
    const notes = [m`${report.lookups} von höchstens 10 DNS-Abfragen`]
    if (report.includes.length > 0) notes.push(m`Eingebunden: ${report.includes.join(', ')}`)
    const gone = report.dead.map((target) => `include:${target}`)
    const refused = addresses.filter((_, index) => reports[index]!.result !== 'pass')
    const denied = addresses.length > 0 && refused.length > 0
    const amended = (allow: string[]) => amendSpf(report.records, [...allow, ...includes], gone)
    if (report.result === 'permerror') {
      const repairable = report.records.length > 1 || report.dead.length > 0
      return check('spf', 'SPF', 'fail', report.problems[0] ?? m`Der Eintrag ist ungültig`, {
        ...line('wrong', repairable ? amended([]) : null),
        notes: [...report.problems.slice(1), ...notes],
      })
    }
    if (denied) {
      const cured = await this.#curedByMail(input, refused)
      if (cured && missing.length === 0 && gone.length === 0)
        return check('spf', 'SPF', 'fail', m`Dein Server darf laut SPF wieder senden, sobald der MX-Eintrag stimmt`, {
          ...line('ok'),
          notes,
        })
      return check('spf', 'SPF', 'fail', m`Dein Server darf laut SPF nicht senden: ${refused.join(', ')}`, {
        ...line('wrong', amended(cured ? [] : own)),
        notes,
      })
    }
    if (report.all === 'pass')
      return check('spf', 'SPF', 'fail', m`Der Eintrag erlaubt jedem Server den Versand (+all)`, { ...line('wrong', amended([])), notes })
    if (missing.length > 0)
      return check('spf', 'SPF', 'warn', m`${missing[0]!.title} fehlt im Eintrag, obwohl diese Domain darüber sendet`, {
        ...line('wrong', amended([])),
        notes,
      })
    if (report.problems.length > 0)
      return check('spf', 'SPF', 'warn', report.problems[0]!, { ...line('ok'), notes: [...report.problems.slice(1), ...notes] })
    if (report.all === null || report.all === 'neutral')
      return check('spf', 'SPF', 'warn', m`Der Eintrag endet ohne klare Regel für fremde Server`, { ...line('advice', amended([])), notes })
    return check('spf', 'SPF', 'ok', addresses.length > 0 ? m`Dein Server ist zum Versand berechtigt` : m`Eintrag ist gültig`, {
      ...line('ok'),
      notes,
    })
  }

  async #dkim({ domain, selectors }: DomainInput): Promise<DomainCheck> {
    if (selectors.length === 0) return check('dkim', 'DKIM', 'fail', m`Für diese Domain gibt es keinen DKIM-Schlüssel`, { setup: 'dkim' })
    const results = await Promise.all(selectors.map((selector) => this.#dkimKey(domain, selector)))
    const local = results[selectors.findIndex((selector) => selector.origin === 'server')]
    const setup = !local ? 'dkim' : local.weak ? 'dkim_replace' : null
    const worst = results.toSorted((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state))[0]!
    const good = results.filter((result) => result.state === 'ok').length
    const summary = worst.state === 'ok' ? (good === 1 ? worst.summary : m`${good} Schlüssel sind gültig`) : worst.summary
    const notes = results
      .filter((_, index) => selectors[index]!.origin !== 'service')
      .map((result) => m`Selektor ${result.selector}: ${result.summary}`)
    for (const service of new Set(selectors.flatMap((selector) => selector.service ?? []))) {
      const theirs = results.filter((_, index) => selectors[index]!.service === service)
      const right = theirs.filter((result) => result.state === 'ok').length
      notes.push(
        right < theirs.length
          ? m`${service}: ${right} von ${theirs.length} Schlüsseln sind gültig`
          : theirs.length === 1
            ? m`${service}: Schlüssel ist gültig`
            : m`${service}: alle ${theirs.length} Schlüssel sind gültig`,
      )
    }
    return check('dkim', 'DKIM', worst.state, summary, {
      setup,
      records: results.map((result) => result.record),
      notes: results.length > 1 ? notes : [],
    })
  }

  async #dkimKey(domain: string, { selector, record: wanted, target, service }: DkimExpectation) {
    const name = `${selector}._domainkey.${domain}`
    const texts = (await this.#net.lookup('TXT', name)).filter((value) => /(^|;)\s*(p|v)=/i.test(value))
    const alias = target ? ((await this.#net.lookup('CNAME', name))[0] ?? null) : null
    const type = target ? 'CNAME' : 'TXT'
    const live = target ? (alias ? [cleanHost(alias)] : texts) : texts
    const want = target ?? wanted
    const done = (state: CheckState, summary: Text, broken = false, weak = false) => ({
      selector,
      state,
      summary,
      weak,
      record: entry(type, name, live, {
        state: !broken ? 'ok' : live.length === 0 ? 'missing' : 'wrong',
        want: broken ? want : null,
        edits: !broken || !want ? [] : this.#dkimEdits(type, name, want, target !== undefined && texts.length > 0 && !alias),
      }),
    })
    if (target && alias && cleanHost(alias) !== target) return done('fail', m`Der CNAME zeigt nicht auf ${target}`, true)
    const record = texts[0]
    if (!record) {
      if (target && alias) return done('warn', m`Eintrag stimmt, ${service} hat den Schlüssel aber noch nicht veröffentlicht`)
      return done('fail', service ? m`Schlüssel für ${service} fehlt im DNS` : m`Öffentlicher Schlüssel fehlt im DNS`, true)
    }
    const key = keyOf(record)
    if (!key) return done('fail', m`Der Schlüssel im DNS ist widerrufen`, true)
    if (wanted && keyOf(wanted) !== key)
      return done(
        'fail',
        service ? m`Der Schlüssel im DNS passt nicht zu dem von ${service}` : m`Der Schlüssel im DNS passt nicht zu dem auf dem Mailserver`,
        true,
      )
    if ((parseTags(record).k ?? 'rsa').toLowerCase() === 'ed25519') return done('ok', m`Ed25519-Schlüssel ist gültig`)
    const bits = keyBits(key)
    if (bits === null) return done('fail', m`Der Schlüssel im DNS ist beschädigt`, true)
    if (bits < 1024) return done('fail', m`Schlüssel hat nur ${String(bits)} Bit`, false, true)
    if (bits < 2048 && !service) return done('warn', m`Schlüssel hat ${String(bits)} Bit, empfohlen sind 2048`, false, true)
    return done('ok', m`Schlüssel mit ${String(bits)} Bit ist gültig`)
  }

  #dkimEdits(type: string, name: string, want: string, occupied: boolean): RecordEdit[] {
    const place = replacement(type, name, [want])
    return occupied ? [replacement('TXT', name, []), place] : [place]
  }

  async #dmarc({ domain, reportAddress, ownDomains = [] }: DomainInput): Promise<DomainCheck> {
    const address = reportAddress || `dmarc@${domain}`
    const suggestion = `v=DMARC1; p=quarantine; rua=mailto:${address}`
    const hint = reportAddress ? [] : [m`${address} gibt es noch nicht. Lege die Adresse als Postfach oder Alias an.`]
    const labels = domain.split('.')
    let found: string[] = []
    let source = domain
    for (let index = 0; index <= labels.length - 2 && found.length === 0; index++) {
      source = labels.slice(index).join('.')
      found = (await this.#net.lookup('TXT', `_dmarc.${source}`)).filter((value) => /^v=DMARC1\b/i.test(value.trim()))
    }
    const inherited = source !== domain && found.length > 0
    const line = (state: RecordState, want: string | null = null) => {
      const name = `_dmarc.${inherited && want === null ? source : domain}`
      const edits: RecordEdit[] = want === null ? [] : [{ type: 'TXT', name, remove: { prefix: 'v=DMARC1' }, add: [want] }]
      return entry('TXT', name, inherited && want !== null ? [] : found, { state, want, edits })
    }
    if (found.length === 0)
      return check('dmarc', 'DMARC', 'fail', m`Kein DMARC-Eintrag. Große Anbieter verlangen ihn.`, {
        notes: hint,
        records: [line('missing', suggestion)],
      })
    const record = found[0]!
    if (found.length > 1)
      return check('dmarc', 'DMARC', 'fail', m`${found.length} DMARC-Einträge gefunden, erlaubt ist nur einer`, {
        records: [line('wrong', record)],
      })
    const tags = parseTags(record)
    const policy = ((inherited ? tags.sp : undefined) ?? tags.p ?? '').toLowerCase()
    const notes: Text[] = []
    if (inherited) notes.push(m`Geerbt von ${source}`)
    if (tags.rua) notes.push(m`Berichte gehen an ${tags.rua.replace(/mailto:/gi, '')}`)
    else notes.push(m`Ohne rua bekommst du keine Berichte`)
    if (tags.pct && tags.pct !== '100') notes.push(m`Gilt nur für ${tags.pct} % der Nachrichten`)
    if (tags.adkim === 's' || tags.aspf === 's') notes.push(m`Strenge Ausrichtung ist aktiv`)
    const permits = await this.#reportPermits(source, tags.rua ?? '', ownDomains)
    if (!POLICIES[policy])
      return check('dmarc', 'DMARC', 'fail', m`Der Eintrag enthält keine gültige Richtlinie`, {
        notes,
        records: [line('wrong', suggestion), ...permits],
      })
    const summary = m`Richtlinie: ${POLICIES[policy]}`
    if (policy === 'none') {
      const want = inherited ? suggestion : record.replace(/\bp\s*=\s*none\b/i, 'p=quarantine')
      return check('dmarc', 'DMARC', 'warn', m`${summary}. Gefälschte Absender kommen durch.`, {
        notes,
        records: [line('advice', want), ...permits],
      })
    }
    if (!tags.rua)
      return check('dmarc', 'DMARC', 'warn', m`${summary}, aber ohne Berichte`, {
        notes: [...notes, ...hint],
        records: [line('advice', `${record.replace(/;?\s*$/, '')}; rua=mailto:${address}`)],
      })
    const lacking = permits.filter((permit) => permit.state !== 'ok')
    if (lacking.length > 0)
      return check('dmarc', 'DMARC', 'warn', m`${summary}, aber der Empfänger der Berichte hat sie noch nicht erlaubt`, {
        notes,
        records: [line('ok'), ...permits],
      })
    return check('dmarc', 'DMARC', 'ok', summary, { notes, records: [line('ok'), ...permits] })
  }

  async #reportPermits(domain: string, rua: string, ownDomains: string[]): Promise<RecordCheck[]> {
    const targets = new Set(
      rua
        .split(',')
        .map((address) =>
          /@([^!@\s]+)/
            .exec(address)?.[1]
            ?.toLowerCase()
            .replace(/[.>]+$/, ''),
        )
        .filter((target): target is string => Boolean(target) && family(target!) !== family(domain)),
    )
    const own = [...targets].filter((target) => ownDomains.some((entry) => target === entry || target.endsWith(`.${entry}`)))
    return Promise.all(
      own.map(async (target) => {
        const name = `${domain}._report._dmarc.${target}`
        const live = (await this.#net.lookup('TXT', name)).filter((value) => /^v=DMARC1\b/i.test(value))
        return live.length > 0 ? entry('TXT', name, live) : entry('TXT', name, [], { state: 'missing', want: 'v=DMARC1' })
      }),
    )
  }

  async #service({ title, records: wanted }: ServiceDemand): Promise<DomainCheck> {
    const records = await Promise.all(wanted.map((record) => this.#demanded(record)))
    const wrong = records.filter((record) => record.state !== 'ok').length
    if (wrong === 0)
      return check('service', title, 'ok', records.length === 1 ? m`Der Eintrag stimmt` : m`Alle ${records.length} Einträge stimmen`, {
        records,
      })
    const summary =
      records.length === 1 ? m`Der Eintrag fehlt oder stimmt nicht` : m`${wrong} von ${records.length} Einträgen fehlen oder stimmen nicht`
    return check('service', title, 'warn', summary, {
      records,
      notes: [m`${title} verlangt diese Einträge, damit Nachrichten sicher ankommen.`],
    })
  }

  async #demanded({ type, name, value }: ServiceRecord): Promise<RecordCheck> {
    const kind = type === 'CNAME' || type === 'MX' ? type : 'TXT'
    const found =
      kind === 'MX'
        ? (await this.#net.lookup('MX', name)).map((record) => `${record.priority} ${cleanHost(record.exchange)}`)
        : kind === 'CNAME'
          ? (await this.#net.lookup('CNAME', name)).map(cleanHost)
          : await this.#net.lookup('TXT', name)
    const same = (live: string) => canonical(kind, live) === canonical(kind, value)
    const isSpf = kind === 'TXT' && /^v=spf1\b/i.test(value)
    const prefix = isSpf ? 'v=spf1' : kind === 'TXT' ? (/^[\w-]+[:=]/.exec(value)?.[0] ?? null) : null
    const related = prefix
      ? found.filter((live) => live.toLowerCase().startsWith(prefix.toLowerCase()))
      : kind === 'TXT'
        ? found.filter(same)
        : found
    const includes = isSpf ? (value.match(/\binclude:\S+/gi) ?? []) : []
    const right =
      related.some(same) ||
      (kind === 'MX' && related.some((live) => live.split(' ')[1] === cleanHost(value.split(' ').at(-1)!))) ||
      (includes.length > 0 && related.length === 1 && includes.every((part) => related[0]!.toLowerCase().includes(part.toLowerCase())))
    if (right) return entry(kind, name, related)
    return entry(kind, name, related, {
      state: related.length === 0 ? 'missing' : 'wrong',
      want: value,
      edits: [{ type: kind, name, remove: prefix ? { prefix } : related, add: [value] }],
    })
  }

  async #mtaSts({ domain, hostname }: DomainInput): Promise<DomainCheck> {
    const name = `_mta-sts.${domain}`
    const host = `mta-sts.${domain}`
    const setup = 'mta_sts'
    const texts = (await this.#net.lookup('TXT', name)).filter((value) => /^v=STSv1\b/i.test(value))
    if (texts.length === 0)
      return check('mta_sts', 'MTA-STS', 'info', m`Nicht eingerichtet. Damit erzwingst du verschlüsselten Empfang.`, { setup })
    const target = await this.#pointer(host)
    const records = [
      entry('TXT', name, texts),
      target.live.length > 0
        ? entry(target.type, host, target.live)
        : entry('CNAME', host, [], { state: 'missing', want: hostname || null }),
    ]
    let policy: string
    try {
      policy = await this.#net.fetchText(`https://${host}/.well-known/mta-sts.txt`)
    } catch (error) {
      return check('mta_sts', 'MTA-STS', 'fail', m`Richtliniendatei ist nicht abrufbar: ${describeError(error)}`, { setup, records })
    }
    const lines = policy.split(/\r?\n/).map((line) => line.split(/:\s*/))
    const mode = lines.find(([key]) => key === 'mode')?.[1]?.trim() ?? ''
    const hosts = lines.filter(([key]) => key === 'mx').map(([, value]) => (value ?? '').trim().toLowerCase())
    const covered = hosts.some(
      (pattern) => pattern === hostname.toLowerCase() || (pattern.startsWith('*.') && hostname.toLowerCase().endsWith(pattern.slice(1))),
    )
    const notes = [m`Erlaubte Server: ${hosts.join(', ') || m`keine`}`]
    if (hostname && hosts.length > 0 && !covered)
      return check('mta_sts', 'MTA-STS', 'fail', m`${hostname} fehlt in der Richtlinie`, { setup, records, notes })
    if (mode === 'enforce') return check('mta_sts', 'MTA-STS', 'ok', m`Verschlüsselter Empfang ist Pflicht`, { records, notes })
    if (mode === 'testing')
      return check('mta_sts', 'MTA-STS', 'info', m`Läuft im Testmodus, Verstöße werden nur gemeldet`, { setup, records, notes })
    return check('mta_sts', 'MTA-STS', 'info', m`Richtlinie ist abgeschaltet`, { setup, records, notes })
  }

  async #dane({ domain, hostname, fingerprints }: DomainInput): Promise<DomainCheck> {
    const mx = (await this.#net.lookup('MX', domain))[0]
    if (!mx) return check('dane', 'DANE', 'info', m`Ohne MX-Eintrag nicht prüfbar`)
    const host = cleanHost(mx.exchange)
    const name = `_25._tcp.${host}`
    const found = await this.#net.lookup('TLSA', name)
    if (found.length === 0) return check('dane', 'DANE', 'info', m`Nicht eingerichtet. Setzt DNSSEC für die Domain des Mailservers voraus.`)
    const live = found.map((record) => `${record.usage} ${record.selector} ${record.match} ${record.data}`)
    if (!fingerprints || host !== hostname)
      return check('dane', 'DANE', 'info', m`Eintrag vorhanden, Zertifikat noch nicht verglichen`, { records: [entry('TLSA', name, live)] })
    const matches = found.some(
      (record) => record.match === 1 && record.data === (record.selector === 1 ? fingerprints.spki : fingerprints.certificate),
    )
    const usable = found.some((record) => record.match === 1 && record.usage === 3)
    if (matches) return check('dane', 'DANE', 'ok', m`Eintrag passt zum Zertifikat`, { records: [entry('TLSA', name, live)] })
    if (!usable)
      return check('dane', 'DANE', 'info', m`Eintrag vorhanden, Verfahren wird hier nicht verglichen`, {
        records: [entry('TLSA', name, live)],
      })
    return check('dane', 'DANE', 'fail', m`Der Eintrag passt nicht zum Zertifikat. Manche Server stellen dir deshalb nichts mehr zu.`, {
      records: [entry('TLSA', name, live, { state: 'wrong', want: `3 1 1 ${fingerprints.spki}` })],
    })
  }

  async #tlsReporting({ domain, reportAddress }: DomainInput): Promise<DomainCheck> {
    const name = `_smtp._tls.${domain}`
    const texts = (await this.#net.lookup('TXT', name)).filter((value) => /^v=TLSRPTv1\b/i.test(value))
    const address = reportAddress || `tlsrpt@${domain}`
    if (texts.length === 0)
      return check('tls_rpt', m`TLS-Berichte`, 'info', m`Nicht eingerichtet. Andere Server könnten dir Verschlüsselungsprobleme melden.`, {
        notes: reportAddress ? [] : [m`${address} gibt es noch nicht. Lege die Adresse als Postfach oder Alias an.`],
        records: [entry('TXT', name, [], { state: 'advice', want: `v=TLSRPTv1; rua=mailto:${address}` })],
      })
    return check('tls_rpt', m`TLS-Berichte`, 'ok', m`Berichte gehen an ${(parseTags(texts[0]!).rua ?? '').replace(/mailto:/gi, '')}`, {
      records: [entry('TXT', name, texts)],
    })
  }

  async #pointer(name: string): Promise<{ type: string; live: string[] }> {
    const alias = await this.#net.lookup('CNAME', name)
    if (alias.length > 0) return { type: 'CNAME', live: alias.map(cleanHost) }
    const [four, six] = await Promise.all([this.#net.lookup('A', name), this.#net.lookup('AAAA', name)])
    if (four.length > 0) return { type: 'A', live: four }
    return { type: 'AAAA', live: six.map((ip) => canonical('AAAA', ip)) }
  }

  async #autoconfig({ domain, hostname, addresses }: DomainInput): Promise<DomainCheck> {
    const own = new Set(addresses.map((ip) => canonical(ip.includes(':') ? 'AAAA' : 'A', ip)))
    const inspect = async (label: string) => {
      const name = `${label}.${domain}`
      const { type, live } = await this.#pointer(name)
      if (live.length === 0) return { label, off: false, record: entry('CNAME', name, [], { state: 'advice', want: hostname || null }) }
      const right = !hostname || live.includes(hostname) || live.some((value) => own.has(value)) || (type !== 'CNAME' && own.size === 0)
      if (right) return { label, off: false, record: entry(type, name, live) }
      const edits: RecordEdit[] = [
        ...(type === 'CNAME' ? [] : ['A', 'AAAA'].map((kind) => replacement(kind, name, []))),
        replacement('CNAME', name, [hostname]),
      ]
      return { label, off: true, record: entry(type, name, live, { state: 'wrong', want: hostname, edits }) }
    }
    const service = `_autodiscover._tcp.${domain}`
    const [results, found] = await Promise.all([Promise.all(['autodiscover', 'autoconfig'].map(inspect)), this.#net.lookup('SRV', service)])
    const srv = found.map((record) => `${record.priority} ${record.weight} ${record.port} ${cleanHost(record.name)}`)
    const records = [
      ...results.map((result) => result.record),
      srv.length > 0
        ? entry('SRV', service, srv)
        : entry('SRV', service, [], { state: 'advice', want: hostname ? `0 1 443 ${hostname}` : null }),
    ]
    const off = results.filter((result) => result.off)
    if (off.length > 0)
      return check('autoconfig', m`Autokonfiguration`, 'warn', m`${off[0]!.record.name} zeigt nicht auf deinen Server`, {
        records,
        notes: [m`Mailprogramme bekommen dadurch falsche Einstellungen`],
      })
    const missing = results.filter((result) => result.record.live.length === 0).map((result) => result.label)
    if (missing.length === 0)
      return check('autoconfig', m`Autokonfiguration`, 'ok', m`Mailprogramme richten sich von selbst ein`, { records })
    return check('autoconfig', m`Autokonfiguration`, 'info', m`Eintrag für ${{ list: missing, and: true }} fehlt`, {
      records,
      notes: [m`Betrifft nur die Einrichtung von Outlook und Thunderbird`],
    })
  }

  async #bimi({ domain }: DomainInput): Promise<DomainCheck> {
    const name = `default._bimi.${domain}`
    const texts = (await this.#net.lookup('TXT', name)).filter((value) => /^v=BIMI1\b/i.test(value))
    if (texts.length === 0) return check('bimi', 'BIMI', 'info', m`Nicht eingerichtet. Damit zeigen manche Postfächer dein Logo.`)
    return check('bimi', 'BIMI', 'ok', parseTags(texts[0]!).a ? m`Logo mit Zertifikat hinterlegt` : m`Logo hinterlegt, ohne Zertifikat`, {
      records: [entry('TXT', name, texts)],
    })
  }
}
