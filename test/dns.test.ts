import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { Hono } from 'hono'
import { DNS_PROVIDERS, detectHoster, type DnsProviderId } from '../shared/dns.ts'
import {
  canonical,
  checkRecord,
  fromZoneText,
  planEdits,
  readTxt,
  readZone,
  toZoneText,
  writeTxt,
  type RecordEdit,
  type ZoneSet,
} from '../shared/records.ts'
import { ZoneStore } from '../server/demo/dns.ts'
import { openDnsClient } from '../server/dns/providers/index.ts'
import { FAKES, serveFake } from './fakes/dns.ts'
import { german } from './helpers.ts'

const HOST = 'mail.example.com'
const dkim = (bits: number) =>
  `v=DKIM1;k=rsa;t=s;s=email;p=${generateKeyPairSync('rsa', { modulusLength: bits }).publicKey.export({ type: 'spki', format: 'der' }).toString('base64')}`

const set = (type: string, name: string, values: string[], rest: Partial<ZoneSet> = {}): ZoneSet => ({
  type,
  name,
  values,
  ttl: 3600,
  proxied: null,
  locked: null,
  ...rest,
})

test('Werte werden unabhängig von der Schreibweise des Anbieters verglichen', () => {
  assert.equal(canonical('MX', '10  Mail.Example.COM.'), '10 mail.example.com')
  assert.equal(canonical('AAAA', '2001:0DB8:0025:0:0:0:0:0025'), '2001:db8:25::25')
  assert.equal(canonical('CAA', '0 ISSUE letsencrypt.org'), '0 issue "letsencrypt.org"')
  assert.equal(canonical('TLSA', '3 1 1 ABCD EF01'), '3 1 1 abcdef01')
  assert.equal(canonical('SRV', '0 1 443 mail.example.com.'), '0 1 443 mail.example.com')
  assert.equal(toZoneText('MX', '10 mail.example.com'), '10 mail.example.com.')
  assert.equal(fromZoneText('TXT', '"v=DMARC1; " "p=reject"'), 'v=DMARC1; p=reject')
})

test('lange Texte werden bei 255 Byte geteilt und wieder zusammengesetzt', () => {
  const long = dkim(4096)
  const parts = writeTxt(long).match(/"(?:[^"\\]|\\.)*"/g)!
  assert.ok(parts.length >= 3)
  assert.ok(parts.every((part) => Buffer.byteLength(part) <= 257))
  assert.equal(readTxt(writeTxt(long)), long)
  for (const text of ['mit "Anführungszeichen" und \\ Schrägstrich', 'Grüße 🐮'.repeat(60), '']) assert.equal(readTxt(writeTxt(text)), text)
  assert.equal(readTxt('"semi\\;kolon \\195\\164"'), 'semi;kolon ä')
})

test('ungültige Einträge werden mit einem Hinweis abgelehnt', () => {
  const zone = 'example.com'
  assert.equal(checkRecord('A', 'mail.example.com', '203.0.113.25', zone), null)
  assert.match(german(checkRecord('A', 'mail.example.com', '203.0.113.300', zone)), /IPv4/)
  assert.match(german(checkRecord('MX', zone, '10 203.0.113.25', zone)), /Hostname/)
  assert.match(german(checkRecord('CNAME', zone, HOST, zone)), /Hauptdomain/)
  assert.match(german(checkRecord('TXT', 'example.net', 'x', zone)), /gehört nicht/)
  assert.match(german(checkRecord('SOA', zone, 'x', zone)), /nicht ändern/)
  assert.equal(checkRecord('A', '*.dev.example.com', '203.0.113.25', zone), null)
  assert.equal(checkRecord('CAA', zone, '0 issue "letsencrypt.org"', zone), null)
  assert.match(german(checkRecord('CNAME', 'a b.example.com', HOST, zone)), /unerlaubte Zeichen/)
})

test('ein Plan ersetzt nur, was gemeint ist', () => {
  const sets = [
    set('TXT', 'example.com', ['v=spf1 mx -all', 'google-site-verification=abc']),
    set('A', 'autodiscover.example.com', ['198.51.100.9']),
    set('NS', 'example.com', ['ns1.example.net'], { locked: 'gesperrt' }),
  ]
  const spf: RecordEdit = { type: 'TXT', name: 'example.com', remove: { prefix: 'v=spf1' }, add: ['v=spf1 mx a:mail.example.com -all'] }
  const [plan] = planEdits(sets, [spf])
  assert.deepEqual(plan!.after, ['v=spf1 mx a:mail.example.com -all', 'google-site-verification=abc'])
  assert.equal(planEdits(sets, [{ ...spf, add: ['v=spf1 mx -all'] }]).length, 0)
  const cname: RecordEdit = { type: 'CNAME', name: 'autodiscover.example.com', remove: { prefix: '' }, add: [HOST] }
  assert.throws(() => planEdits(sets, [cname]), /CNAME darf nicht daneben/)
  assert.equal(planEdits(sets, [{ type: 'A', name: cname.name, remove: { prefix: '' }, add: [] }, cname]).length, 2)
  assert.throws(() => planEdits(sets, [{ type: 'NS', name: 'example.com', remove: [], add: ['ns3.example.net'] }]), /gesperrt/)
  assert.throws(
    () => planEdits(sets, [{ type: 'A', name: 'autodiscover.example.com', remove: ['192.0.2.1'], add: [] }]),
    /gibt es so nicht mehr/,
  )
  assert.throws(() => planEdits(sets, [{ type: 'TXT', name: 'example.com', remove: [], add: ['v=spf1 -all'] }]), /zwei SPF/)
})

test('der Anbieter wird an den Nameservern erkannt', () => {
  assert.equal(detectHoster(['aron.ns.cloudflare.com'])?.provider, 'cloudflare')
  assert.equal(detectHoster(['hydrogen.ns.hetzner.com'])?.provider, 'hetzner')
  assert.equal(detectHoster(['ns1045.ui-dns.de'])?.provider, 'ionos')
  assert.equal(detectHoster(['root-dns.netcup.net'])?.title, 'netcup')
  assert.equal(detectHoster(['ns-1044.awsdns-02.org'])?.provider, 'route53')
  assert.equal(detectHoster(['docks01.rzone.de'])?.title, 'STRATO')
  assert.equal(detectHoster(['ns1.example.net']), null)
})

async function open(t: TestContext, provider: DnsProviderId, seeds: Parameters<ZoneStore['add']>[2]) {
  const fake = FAKES[provider]
  const store = new ZoneStore()
  store.add('example.com', ['ns1.example.net', 'ns2.example.net'], seeds)
  const { url, close } = await serveFake(fake.build(store))
  t.after(close)
  const endpoint = `${url}${fake.path}`
  const connect = (config: Record<string, string>) => {
    const client = openDnsClient(provider, provider === 'powerdns' || provider === 'technitium' ? { ...config, url } : config, endpoint)
    t.after(() => client.close?.())
    return client
  }
  return { store, client: connect(fake.config), stranger: connect(fake.wrong) }
}

for (const provider of Object.keys(FAKES) as DnsProviderId[]) {
  await test(`${DNS_PROVIDERS[provider].title}: Zone lesen, ändern und wieder lesen`, async (t) => {
    const long = dkim(2048)
    const longer = dkim(4096)
    const { store, client, stranger } = await open(t, provider, [
      ['NS', '@', 'ns1.example.net'],
      ['A', '@', '203.0.113.80'],
      ['MX', '@', `10 ${HOST}`],
      ['TXT', '@', 'v=spf1 mx -all'],
      ['TXT', '@', 'google-site-verification=abc'],
      ['CAA', '@', '0 issue "letsencrypt.org"'],
      ['CNAME', 'autoconfig', HOST],
      ['A', 'autodiscover', '198.51.100.9'],
      ['SRV', '_autodiscover._tcp', `0 1 443 ${HOST}`],
      ['TXT', 'dkim._domainkey', long],
      ['A', '*.dev', '203.0.113.81'],
    ])
    await assert.rejects(stranger.zones(['example.com']), /akzeptiert|lehnt|verweigert|kennt/)
    const zone = (await client.zones(['example.com', HOST])).find((entry) => entry.name === 'example.com')
    assert.ok(zone, 'Zone gefunden')
    const before = await client.sets(zone)
    assert.deepEqual(readZone(before, 'example.com', 'MX'), [`10 ${HOST}`])
    assert.deepEqual(readZone(before, 'example.com', 'TXT').toSorted(), ['google-site-verification=abc', 'v=spf1 mx -all'])
    assert.deepEqual(readZone(before, 'example.com', 'CAA'), ['0 issue "letsencrypt.org"'])
    assert.deepEqual(readZone(before, 'autoconfig.example.com', 'CNAME'), [HOST])
    assert.deepEqual(readZone(before, '_autodiscover._tcp.example.com', 'SRV'), [`0 1 443 ${HOST}`])
    assert.deepEqual(readZone(before, 'dkim._domainkey.example.com', 'TXT'), [long])
    assert.deepEqual(readZone(before, '*.dev.example.com', 'A'), ['203.0.113.81'])
    const apex = before.find((entry) => entry.type === 'NS' && entry.name === 'example.com')
    if (apex) assert.ok(apex.locked)

    const edits: RecordEdit[] = [
      { type: 'TXT', name: 'example.com', remove: { prefix: 'v=spf1' }, add: [`v=spf1 mx a:${HOST} include:amazonses.com ~all`] },
      { type: 'TXT', name: '_dmarc.example.com', remove: { prefix: '' }, add: ['v=DMARC1; p=quarantine; rua=mailto:dmarc@example.com'] },
      { type: 'A', name: 'autodiscover.example.com', remove: { prefix: '' }, add: [] },
      { type: 'CNAME', name: 'autodiscover.example.com', remove: { prefix: '' }, add: [HOST] },
      { type: 'MX', name: 'example.com', remove: { prefix: '' }, add: ['5 mx.example.com', `20 ${HOST}`] },
      { type: 'SRV', name: '_autodiscover._tcp.example.com', remove: { prefix: '' }, add: [] },
      { type: 'TXT', name: 'dkim._domainkey.example.com', remove: { prefix: '' }, add: [longer] },
      { type: 'CAA', name: 'example.com', remove: [], add: ['0 iodef "mailto:emi@example.com"'] },
    ]
    const plan = planEdits(before, edits, DNS_PROVIDERS[provider].ttl ? 3600 : null)
    await client.apply(zone, plan)
    const after = await client.sets(zone)
    const expected: [string, string, string[]][] = [
      ['TXT', 'example.com', ['google-site-verification=abc', `v=spf1 mx a:${HOST} include:amazonses.com ~all`]],
      ['TXT', '_dmarc.example.com', ['v=DMARC1; p=quarantine; rua=mailto:dmarc@example.com']],
      ['A', 'autodiscover.example.com', []],
      ['CNAME', 'autodiscover.example.com', [HOST]],
      ['MX', 'example.com', [`20 ${HOST}`, '5 mx.example.com']],
      ['SRV', '_autodiscover._tcp.example.com', []],
      ['TXT', 'dkim._domainkey.example.com', [longer]],
      ['CAA', 'example.com', ['0 iodef "mailto:emi@example.com"', '0 issue "letsencrypt.org"']],
      ['A', 'example.com', ['203.0.113.80']],
      ['A', '*.dev.example.com', ['203.0.113.81']],
      ['CNAME', 'autoconfig.example.com', [HOST]],
    ]
    for (const [type, name, values] of expected) {
      assert.deepEqual(readZone(after, name, type).toSorted(), values, `${type} ${name} laut API`)
      const stored = store.zones[0]!.records.filter((record) => record.name === name && record.type === type)
      assert.deepEqual(stored.map((record) => record.value).toSorted(), values, `${type} ${name} beim Anbieter`)
    }
    assert.equal(planEdits(after, edits, null).filter((change) => change.before.join() !== change.after.join()).length, 0)
  })
}

test('Hetzner lässt sekundäre Zonen aus, dort kommen die Einträge vom eigenen Nameserver', async (t) => {
  const app = new Hono()
  app.get('/zones', (c) =>
    c.json({
      zones: [
        { id: 1, name: 'example.com', mode: 'primary', ttl: 3600 },
        { id: 2, name: 'example.net', mode: 'secondary', ttl: 3600 },
      ],
      meta: { pagination: { next_page: null } },
    }),
  )
  const { url, close } = await serveFake(app)
  t.after(close)
  const zones = await openDnsClient('hetzner', { token: 'x' }, url).zones([])
  assert.deepEqual(
    zones.map((zone) => zone.name),
    ['example.com'],
  )
})

test('Technitium behält Kommentare und findet anders geteilte Texte', async (t) => {
  const calls: Record<string, string>[] = []
  const parts = ['v=spf1 mx', ' -all']
  const app = new Hono()
  app.post('/api/zones/records/:action', async (c) => {
    const form = Object.fromEntries(new URLSearchParams(await c.req.text()))
    if (c.req.param('action') !== 'get') {
      calls.push({ action: c.req.param('action'), ...form })
      return c.json({ status: 'ok', response: {} })
    }
    const base64 = parts.map((part) => Buffer.from(part).toString('base64'))
    return c.json({
      status: 'ok',
      response: {
        records: [
          {
            disabled: false,
            name: 'example.com',
            type: 'TXT',
            ttl: 600,
            comments: 'von Lea',
            rData: { text: parts.join('\n'), splitText: true, characterStrings: parts, characterStringsBase64: base64 },
          },
        ],
      },
    })
  })
  const { url, close } = await serveFake(app)
  t.after(close)
  const client = openDnsClient('technitium', { url: `${url}/`, token: 'x' })
  const zone = { id: 'example.com', name: 'example.com', nameservers: [] }
  const sets = await client.sets(zone)
  assert.deepEqual(sets[0]!.values, ['v=spf1 mx -all'])
  await client.apply(zone, planEdits(sets, [{ type: 'TXT', name: 'example.com', remove: { prefix: 'v=spf1' }, add: ['v=spf1 mx ~all'] }]))
  assert.equal(calls.length, 1)
  assert.equal(calls[0]!.action, 'update')
  assert.equal(calls[0]!.comments, 'von Lea')
  assert.equal(calls[0]!.ttl, '600')
  assert.equal(calls[0]!.characterStringsBase64, parts.map((part) => Buffer.from(part).toString('base64')).join(','))
  assert.equal(Buffer.from(calls[0]!.newCharacterStringsBase64!, 'base64').toString(), 'v=spf1 mx ~all')
})
