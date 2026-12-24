import { createHash } from 'node:crypto'
import { reverseName } from '../lib/net.ts'
import type { NetworkTools, ProbeOutcome, ProbeTarget, RecordMap, RecordType } from '../sources/network.ts'
import type { ZoneStore } from './dns.ts'
import type { DemoMailcow } from './mailcow.ts'
import { Dice } from './random.ts'
import { ADDRESSES, DOMAINS, HOSTNAME } from './world.ts'

const DAY = 86_400_000

export class DemoNetwork implements NetworkTools {
  readonly #static = new Map<string, unknown[]>()
  readonly #dice = new Dice(77)
  readonly #spki: string
  readonly #stores: ZoneStore[]
  readonly #mailcow: DemoMailcow

  constructor(stores: ZoneStore[], mailcow: DemoMailcow, spki: string, senderKey: string) {
    this.#stores = stores
    this.#mailcow = mailcow
    this.#spki = spki
    const [four, six] = ADDRESSES as [string, string]
    const add = (type: RecordType, name: string, ...records: unknown[]) => this.#static.set(`${type} ${name.toLowerCase()}`, records)
    add('PTR', four, HOSTNAME)
    add('PTR', six, HOSTNAME)
    add('TXT', 'amazonses.com', 'v=spf1 ip4:192.0.2.192/27 ip4:198.51.100.128/27 -all')
    add('TXT', '_spf.tem.scaleway.com', 'v=spf1 ip4:192.0.2.224/28 -all')
    add('TXT', '_spf.shopdienst.example', 'v=spf1 ip4:192.0.2.80/28 -all')
    add('A', 'feedback-smtp.eu-central-1.amazonses.com', '192.0.2.201')
    add('TXT', '*.dkim.amazonses.com', `p=${senderKey}`)
    for (let host = 196; host <= 199; host++) add('PTR', `192.0.2.${host}`, `b224-${host - 190}.smtp-out.eu-central-1.amazonses.com`)
    add('PTR', '192.0.2.85', 'versand.shopdienst.example')
    const nameservers = stores.flatMap((store) => store.zones.flatMap((zone) => zone.nameservers))
    nameservers.forEach((host, index) => add('A', host, `198.51.100.${53 + index}`))
    const listed = reverseName(four)
    for (const zone of [
      'zen.spamhaus.org',
      'bl.spamcop.net',
      'b.barracudacentral.org',
      'dnsbl-1.uceprotect.net',
      'psbl.surriel.com',
      'bl.mailspike.net',
      'dnsbl.dronebl.org',
      'bl.blocklist.de',
      'ips.backscatterer.org',
    ]) {
      add('A', `2.0.0.127.${zone}`, '127.0.0.2')
    }
    add('A', `${listed}.dnsbl-1.uceprotect.net`, '127.0.0.2')
    add('A', 'dbltest.com.dbl.spamhaus.org', '127.0.1.2')
    add('A', '2.0.0.127.multi.surbl.org', '127.0.0.126')
    add('A', '2.0.0.127.multi.uribl.com', '127.0.0.14')
  }

  async lookup<T extends RecordType>(type: T, host: string): Promise<RecordMap[T][]> {
    return this.resolve(type, host.toLowerCase().replace(/\.$/, ''))
  }

  resolve<T extends RecordType>(type: T, name: string, depth = 0): RecordMap[T][] {
    if (depth > 8) return []
    for (const store of this.#stores) {
      const found = store.answers(type, name, (target) => this.resolve(type, target, depth + 1))
      if (found) return found
    }
    return this.#fixed(type, name)
  }

  ask<T extends RecordType>(_server: string, type: T, name: string): Promise<RecordMap[T][]> {
    return this.lookup(type, name)
  }

  #fixed<T extends RecordType>(type: T, name: string): RecordMap[T][] {
    const exact = this.#static.get(`${type} ${name}`)
    return (exact ?? this.#static.get(`${type} *.${name.split('.').slice(1).join('.')}`) ?? []) as RecordMap[T][]
  }

  async probe(target: ProbeTarget): Promise<ProbeOutcome> {
    const now = Date.now()
    const banners: Record<string, string> = {
      smtp: `220 ${HOSTNAME} ESMTP Postcow`,
      imap: '* OK [CAPABILITY IMAP4rev1 SASL-IR LOGIN-REFERRALS ID ENABLE IDLE LITERAL+ STARTTLS] Dovecot ready.',
      pop3: '+OK Dovecot ready.',
      sieve: 'OK "Dovecot ready."',
    }
    return {
      ok: true,
      reached: true,
      latency: Math.round(this.#dice.between(9, 24) * 10) / 10,
      banner: banners[target.greeting] ?? null,
      error: null,
      tls: {
        protocol: 'TLSv1.3',
        cipher: 'TLS_AES_256_GCM_SHA384',
        spki: this.#spki,
        certificate: {
          subject: HOSTNAME,
          issuer: "Let's Encrypt",
          names: [HOSTNAME, ...DOMAINS.flatMap((domain) => [`autoconfig.${domain}`, `autodiscover.${domain}`, `mta-sts.${domain}`])],
          validFrom: Math.floor((now - 52 * DAY) / DAY) * DAY,
          validTo: Math.floor((now + 38 * DAY) / DAY) * DAY,
          fingerprint: createHash('sha256')
            .update(this.#spki)
            .digest('hex')
            .toUpperCase()
            .replace(/(..)(?=.)/g, '$1:'),
          trusted: true,
          problem: null,
        },
      },
    }
  }

  async fetchText(url: string): Promise<string> {
    const { hostname } = new URL(url)
    const policy = this.#mailcow.mtaSts.get(hostname.replace(/^mta-sts\./, ''))
    const reachable = (await this.lookup('A', hostname)).length > 0
    if (!policy || !reachable) throw new Error('HTTP 404')
    return `version: STSv1\nmode: ${policy.mode}\nmx: ${policy.mx}\nmax_age: ${policy.max_age}\n`
  }
}
