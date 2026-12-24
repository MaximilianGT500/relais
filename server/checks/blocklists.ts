import { m } from '../../shared/speech.ts'
import type { ListingResult, ListingTarget } from '../../shared/types.ts'
import { describeError } from '../lib/http.ts'
import { reverseName } from '../lib/net.ts'
import type { NetworkTools } from '../sources/network.ts'

interface Blocklist {
  id: string
  title: string
  kind: 'ip' | 'domain'
  zone: string
  probe: string
  six: boolean
  url: (target: string) => string
  refused: string[]
  reasons: Record<string, string>
  mask?: boolean
}

const SPAMHAUS_REFUSED = ['127.255.255.252', '127.255.255.254', '127.255.255.255']

const ZEN_REASONS: Record<string, string> = {
  '127.0.0.2': m`SBL: bekannte Spam-Quelle`,
  '127.0.0.3': m`CSS: auffälliger Versand`,
  '127.0.0.4': m`XBL: gekapertes System`,
  '127.0.0.5': m`XBL: gekapertes System`,
  '127.0.0.6': m`XBL: gekapertes System`,
  '127.0.0.7': m`XBL: gekapertes System`,
  '127.0.0.9': m`DROP: gekapertes Netz`,
  '127.0.0.10': m`PBL: Einwahl-Adresse, laut Hoster kein Mailserver`,
  '127.0.0.11': m`PBL: Einwahl-Adresse, laut Spamhaus kein Mailserver`,
}

const DBL_REASONS: Record<string, string> = {
  '127.0.1.2': m`Spam-Domain`,
  '127.0.1.4': m`Phishing-Domain`,
  '127.0.1.5': m`Schadsoftware-Domain`,
  '127.0.1.6': m`Botnetz-Domain`,
  '127.0.1.102': m`Missbrauchte Domain (Spam)`,
  '127.0.1.103': m`Missbrauchte Weiterleitung`,
  '127.0.1.104': m`Missbrauchte Domain (Phishing)`,
  '127.0.1.105': m`Missbrauchte Domain (Schadsoftware)`,
  '127.0.1.106': m`Missbrauchte Domain (Botnetz)`,
}

export function blocklists(spamhausKey: string): Blocklist[] {
  const key = /^[a-z0-9]{10,60}$/i.test(spamhausKey) ? `${spamhausKey}.` : ''
  const plain = { refused: [] as string[], reasons: {}, six: false, probe: '2.0.0.127' }
  return [
    {
      id: 'spamhaus_zen',
      title: 'Spamhaus ZEN',
      kind: 'ip',
      zone: key ? `${key}zen.dq.spamhaus.net` : 'zen.spamhaus.org',
      probe: '2.0.0.127',
      six: true,
      url: (ip) => `https://check.spamhaus.org/listed/?searchterm=${ip}`,
      refused: SPAMHAUS_REFUSED,
      reasons: ZEN_REASONS,
    },
    {
      id: 'spamcop',
      title: 'SpamCop',
      kind: 'ip',
      zone: 'bl.spamcop.net',
      url: (ip) => `https://www.spamcop.net/w3m?action=checkblock&ip=${ip}`,
      ...plain,
    },
    {
      id: 'barracuda',
      title: 'Barracuda',
      kind: 'ip',
      zone: 'b.barracudacentral.org',
      url: () => 'https://www.barracudacentral.org/lookups',
      ...plain,
    },
    {
      id: 'uceprotect1',
      title: 'UCEPROTECT Level 1',
      kind: 'ip',
      zone: 'dnsbl-1.uceprotect.net',
      url: (ip) => `https://www.uceprotect.net/en/rblcheck.php?ipr=${ip}`,
      ...plain,
    },
    { id: 'psbl', title: 'PSBL', kind: 'ip', zone: 'psbl.surriel.com', url: (ip) => `https://psbl.org/listing?ip=${ip}`, ...plain },
    {
      id: 'mailspike',
      title: 'Mailspike',
      kind: 'ip',
      zone: 'bl.mailspike.net',
      url: (ip) => `https://mailspike.org/iplookup.html?ip=${ip}`,
      ...plain,
    },
    {
      id: 'dronebl',
      title: 'DroneBL',
      kind: 'ip',
      zone: 'dnsbl.dronebl.org',
      url: (ip) => `https://dronebl.org/lookup?ip=${ip}`,
      ...plain,
      six: true,
    },
    {
      id: 'blocklist_de',
      title: 'blocklist.de',
      kind: 'ip',
      zone: 'bl.blocklist.de',
      url: (ip) => `https://www.blocklist.de/de/view.html?ip=${ip}`,
      ...plain,
    },
    {
      id: 'backscatterer',
      title: 'Backscatterer',
      kind: 'ip',
      zone: 'ips.backscatterer.org',
      url: (ip) => `https://www.backscatterer.org/?target=test&ip=${ip}`,
      ...plain,
    },
    {
      id: 'spamhaus_dbl',
      title: 'Spamhaus DBL',
      kind: 'domain',
      zone: key ? `${key}dbl.dq.spamhaus.net` : 'dbl.spamhaus.org',
      probe: 'dbltest.com',
      six: false,
      url: (domain) => `https://check.spamhaus.org/listed/?searchterm=${domain}`,
      refused: [...SPAMHAUS_REFUSED, '127.0.1.255'],
      reasons: DBL_REASONS,
    },
    {
      id: 'surbl',
      title: 'SURBL',
      kind: 'domain',
      zone: 'multi.surbl.org',
      url: (domain) => `https://surbl.org/surbl-analysis?d=${domain}`,
      ...plain,
      refused: ['127.0.0.1'],
      mask: true,
      reasons: { 8: m`Phishing`, 16: m`Schadsoftware`, 64: m`Missbrauch`, 128: m`Gehackte Seite` },
    },
    {
      id: 'uribl',
      title: 'URIBL',
      kind: 'domain',
      zone: 'multi.uribl.com',
      url: (domain) => `https://admin.uribl.com/?section=lookup&query=${domain}`,
      ...plain,
      refused: ['127.0.0.1'],
      mask: true,
      reasons: { 2: m`Schwarze Liste`, 4: m`Graue Liste`, 8: m`Rote Liste` },
    },
  ]
}

function reasonOf(list: Blocklist, code: string): string | null {
  if (!list.mask) return list.reasons[code] ?? null
  const bits = Number(code.split('.').at(-1))
  const hits = Object.entries(list.reasons).filter(([bit]) => bits & Number(bit))
  return hits.length > 0 ? hits.map(([, reason]) => reason).join(', ') : null
}

export class BlocklistChecker {
  readonly #net: NetworkTools
  readonly #lists: Blocklist[]
  readonly #alive = new Map<string, Promise<'alive' | 'refused' | 'silent'>>()
  readonly #wild = new Map<string, Promise<boolean>>()

  constructor(net: NetworkTools, spamhausKey: string) {
    this.#net = net
    this.#lists = blocklists(spamhausKey)
  }

  async run(addresses: string[], domains: string[]): Promise<ListingTarget[]> {
    const targets: ListingTarget[] = [
      ...addresses.map((target) => ({ target, kind: 'ip' as const, results: [] as ListingResult[] })),
      ...domains.map((target) => ({ target, kind: 'domain' as const, results: [] as ListingResult[] })),
    ]
    for (const entry of targets) {
      const lists = this.#lists.filter((list) => list.kind === entry.kind && (!entry.target.includes(':') || list.six))
      entry.results = await Promise.all(lists.map((list) => this.#ask(list, entry.target)))
    }
    return targets
  }

  async #ask(list: Blocklist, target: string): Promise<ListingResult> {
    const base = { list: list.id, title: list.title, url: list.url(target), code: null, reason: null }
    try {
      const answers = await this.#net.lookup('A', `${list.kind === 'ip' ? reverseName(target) : target}.${list.zone}`)
      const refused = answers.find((code) => list.refused.includes(code))
      if (refused)
        return { ...base, state: 'refused', code: refused, reason: m`Die Liste beantwortet Abfragen über deinen DNS-Server nicht` }
      const hit = answers.find((code) => code.startsWith('127.'))
      if (hit && (await this.#listsEverything(list)))
        return { ...base, state: 'error', reason: m`Die Liste meldet jede Adresse und ist vermutlich abgeschaltet` }
      if (hit) return { ...base, state: 'listed', code: hit, reason: reasonOf(list, hit) }
      if (answers.length > 0) return { ...base, state: 'error', reason: m`Unerwartete Antwort der Liste` }
      const alive = await this.#probe(list)
      if (alive === 'refused') return { ...base, state: 'refused', reason: m`Die Liste beantwortet Abfragen über deinen DNS-Server nicht` }
      if (alive === 'silent') return { ...base, state: 'error', reason: m`Die Liste antwortet nicht auf ihren Testeintrag` }
      return { ...base, state: 'clean' }
    } catch (error) {
      return { ...base, state: 'error', reason: describeError(error) }
    }
  }

  #listsEverything(list: Blocklist): Promise<boolean> {
    const known = this.#wild.get(list.id)
    if (known) return known
    const name = list.kind === 'ip' ? '1.0.0.127' : 'invalid'
    const probe = this.#net
      .lookup('A', `${name}.${list.zone}`)
      .then((answers) => answers.length > 0 && !answers.some((code) => list.refused.includes(code)))
      .catch(() => false)
    this.#wild.set(list.id, probe)
    return probe
  }

  #probe(list: Blocklist): Promise<'alive' | 'refused' | 'silent'> {
    const known = this.#alive.get(list.id)
    if (known) return known
    const probe = this.#net
      .lookup('A', `${list.probe}.${list.zone}`)
      .then((answers) => (answers.some((code) => list.refused.includes(code)) ? 'refused' : answers.length > 0 ? 'alive' : 'silent'))
      .catch(() => 'silent' as const)
    this.#alive.set(list.id, probe)
    return probe
  }
}
