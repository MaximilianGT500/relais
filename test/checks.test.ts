import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { test } from 'node:test'
import type { DomainCheck } from '../shared/types.ts'
import { BlocklistChecker } from '../server/checks/blocklists.ts'
import { DomainChecker, type DomainInput } from '../server/checks/domain.ts'
import { amendSpf, SpfChecker } from '../server/checks/spf.ts'
import { DnsProblem } from '../server/sources/network.ts'
import { FakeNetwork, german } from './helpers.ts'

const HOST = 'mail.example.com'
const IP = '203.0.113.25'
const newKey = (bits: number) =>
  generateKeyPairSync('rsa', { modulusLength: bits }).publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
const spf = (zone: Record<string, unknown[] | Error>, ip: string | null = IP) =>
  new SpfChecker(new FakeNetwork(zone)).inspect('example.com', ip)

async function inspect(
  zone: Record<string, unknown[] | Error>,
  patch: Partial<DomainInput> = {},
  pages: Record<string, string> = {},
): Promise<Record<string, DomainCheck>> {
  const report = await new DomainChecker(new FakeNetwork(zone, pages)).run({
    domain: 'example.com',
    hostname: HOST,
    addresses: [IP],
    selectors: [],
    fingerprints: null,
    ...patch,
  })
  return Object.fromEntries(report.checks.map((check) => [check.id, check]))
}

test('SPF folgt Verweisen, Netzen und Weiterleitungen', async () => {
  const direct = await spf({
    'TXT example.com': ['v=spf1 mx -all'],
    'MX example.com': [{ priority: 10, exchange: HOST }],
    [`A ${HOST}`]: [IP],
  })
  assert.equal(direct.result, 'pass')
  const nested = await spf({
    'TXT example.com': ['v=spf1 include:_spf.example.net ~all'],
    'TXT _spf.example.net': ['v=spf1 ip4:203.0.113.0/24 -all'],
  })
  assert.deepEqual([nested.result, nested.lookups, nested.includes], ['pass', 1, ['_spf.example.net']])
  const redirected = await spf({
    'TXT example.com': ['v=spf1 redirect=_spf.example.net'],
    'TXT _spf.example.net': ['v=spf1 ip4:198.51.100.0/24 -all'],
  })
  assert.deepEqual([redirected.result, redirected.all], ['fail', 'fail'])
  const six = await spf({ 'TXT example.com': ['v=spf1 ip6:2001:db8::/32 -all'] }, '2001:db8::25')
  assert.equal(six.result, 'pass')
})

test('SPF erkennt zu viele Abfragen, doppelte Einträge und tote Verweise', async () => {
  const many = Object.fromEntries(Array.from({ length: 11 }, (_, index) => [`TXT s${index}.example.net`, ['v=spf1 -all']]))
  const crowded = await spf({
    'TXT example.com': [`v=spf1 ${Array.from({ length: 11 }, (_, index) => `include:s${index}.example.net`).join(' ')} -all`],
    ...many,
  })
  assert.deepEqual([crowded.result, crowded.lookups], ['permerror', 11])
  const twice = await spf({ 'TXT example.com': ['v=spf1 -all', 'v=spf1 mx -all'] })
  assert.equal(twice.result, 'permerror')
  const loose = await spf({ 'TXT example.com': ['v=spf1 include:weg.example.net -all'] })
  assert.equal(loose.result, 'permerror')
  assert.match(loose.problems.map(german).join(), /weg\.example\.net/)
  const looped = await spf({ 'TXT example.com': ['v=spf1 include:example.com -all'] })
  assert.equal(looped.result, 'permerror')
})

test('der SPF-Vorschlag behält, was schon eingetragen ist', () => {
  assert.equal(amendSpf('v=spf1 include:amazonses.com -all', `a:${HOST}`), `v=spf1 a:${HOST} include:amazonses.com -all`)
  assert.equal(amendSpf('v=spf1 mx +all', null), 'v=spf1 mx ~all')
  assert.equal(amendSpf('v=spf1 mx', null), 'v=spf1 mx ~all')
  assert.equal(amendSpf(`v=spf1 a:${HOST} redirect=_spf.example.net`, `a:${HOST}`), `v=spf1 a:${HOST} redirect=_spf.example.net`)
})

test('DKIM vergleicht den Schlüssel im DNS mit dem auf dem Mailserver', async () => {
  const [strong, other, weak] = [newKey(2048), newKey(2048), newKey(1024)]
  const run = async (published: string[], expected: string | null) =>
    (
      await inspect(
        { 'TXT dkim._domainkey.example.com': published },
        { selectors: [{ selector: 'dkim', record: expected && `v=DKIM1;k=rsa;p=${expected}`, origin: 'server' }] },
      )
    ).dkim!
  assert.equal((await run([`v=DKIM1; k=rsa; p=${strong}`], strong)).state, 'ok')
  assert.match(german((await run([`v=DKIM1; k=rsa; p=${other}`], strong)).summary), /passt nicht/)
  assert.equal((await run([`v=DKIM1; k=rsa; p=${weak}`], weak)).state, 'warn')
  assert.match(german((await run(['v=DKIM1; p='], strong)).summary), /widerrufen/)
  const missing = await run([], strong)
  assert.equal(missing.state, 'fail')
  assert.deepEqual(missing.records[0]!.edits, [
    { type: 'TXT', name: 'dkim._domainkey.example.com', remove: { prefix: '' }, add: [`v=DKIM1;k=rsa;p=${strong}`] },
  ])
  assert.equal((await run([`v=DKIM1; k=rsa; p=${weak}`], weak)).setup, 'dkim_replace')
  assert.equal((await inspect({})).dkim!.setup, 'dkim')
})

test('die Länge eines Schlüssels, den der Versanddienst vorgibt, ist kein Mangel', async () => {
  const record = `v=DKIM1;k=rsa;p=${newKey(1024)}`
  const { dkim } = await inspect(
    { 'TXT mail._domainkey.example.com': [record] },
    { selectors: [{ selector: 'mail', record, origin: 'service', service: 'Brevo' }] },
  )
  assert.equal(dkim!.state, 'ok')
})

test('für Amazon SES wird ein vorhandener TXT-Eintrag durch den CNAME ersetzt', async () => {
  const name = 'abc._domainkey.example.com'
  const selectors = [{ selector: 'abc', record: null, origin: 'service' as const, service: 'Amazon SES', target: 'abc.dkim.amazonses.com' }]
  const { dkim } = await inspect({ [`TXT ${name}`]: ['v=DKIM1; p='] }, { selectors })
  assert.deepEqual(
    dkim!.records[0]!.edits.map((edit) => [edit.type, edit.add]),
    [
      ['TXT', []],
      ['CNAME', ['abc.dkim.amazonses.com']],
    ],
  )
  const wrong = await inspect({ [`CNAME ${name}`]: ['xyz.dkim.amazonses.com'] }, { selectors })
  assert.equal(wrong.dkim!.records[0]!.state, 'wrong')
})

test('DMARC wird geerbt und bewertet', async () => {
  const at = (policy: string) => inspect({ 'TXT _dmarc.example.com': [policy] })
  assert.equal((await at('v=DMARC1; p=reject; rua=mailto:dmarc@example.com')).dmarc!.state, 'ok')
  assert.equal((await at('v=DMARC1; p=none; rua=mailto:dmarc@example.com')).dmarc!.state, 'warn')
  assert.match((await at('v=DMARC1; p=reject')).dmarc!.records[0]!.want!, /p=reject; rua=mailto:dmarc@example\.com$/)
  assert.equal((await inspect({})).dmarc!.state, 'fail')
  const child = await inspect(
    { 'TXT _dmarc.example.com': ['v=DMARC1; p=reject; sp=none; rua=mailto:dmarc@example.com'] },
    { domain: 'post.example.com' },
  )
  assert.equal(child.dmarc!.state, 'warn')
  assert.ok(child.dmarc!.notes.map(german).includes('Geerbt von example.com'))
})

test('DMARC-Berichte an eine andere Domain brauchen dort eine Freigabe', async () => {
  const zone = { 'TXT _dmarc.example.com': ['v=DMARC1; p=reject; rua=mailto:dmarc@example.org,mailto:x@example.net'] }
  const permit = 'example.com._report._dmarc.example.org'
  const { dmarc } = await inspect(zone, { ownDomains: ['example.com', 'example.org'] })
  assert.equal(dmarc!.state, 'warn')
  assert.deepEqual(
    dmarc!.records.map((record) => [record.name, record.state]),
    [
      ['_dmarc.example.com', 'ok'],
      [permit, 'missing'],
    ],
  )
  const allowed = await inspect({ ...zone, [`TXT ${permit}`]: ['v=DMARC1'] }, { ownDomains: ['example.com', 'example.org'] })
  assert.equal(allowed.dmarc!.state, 'ok')
})

test('SPF nennt den Versanddienst, der fehlt, und behält den Rest', async () => {
  const zone = {
    'TXT example.com': ['v=spf1 mx ~all', 'andere=1'],
    'MX example.com': [{ priority: 10, exchange: HOST }],
    [`A ${HOST}`]: [IP],
  }
  const senders = [{ title: 'Amazon SES', include: 'amazonses.com' }]
  const { spf: lacking } = await inspect(zone, { senders })
  assert.equal(lacking!.state, 'warn')
  assert.deepEqual(lacking!.records[0]!.edits, [
    { type: 'TXT', name: 'example.com', remove: { prefix: 'v=spf1' }, add: ['v=spf1 include:amazonses.com mx ~all'] },
  ])
  const fine = await inspect(
    { ...zone, 'TXT example.com': ['v=spf1 mx include:amazonses.com ~all'], 'TXT amazonses.com': ['v=spf1 -all'] },
    { senders },
  )
  assert.equal(fine.spf!.state, 'ok')
  const none = await inspect({}, { senders })
  assert.equal(none.spf!.records[0]!.want, `v=spf1 mx a:${HOST} include:amazonses.com -all`)
})

test('ein kaputter MX-Eintrag führt nicht zu einer unnötigen SPF-Änderung', async () => {
  const zone = {
    'TXT example.com': ['v=spf1 mx ~all'],
    'MX example.com': [{ priority: 10, exchange: 'weg.example.com' }],
    [`A ${HOST}`]: [IP],
  }
  const { mx, spf: waiting } = await inspect(zone)
  assert.equal(mx!.state, 'fail')
  assert.equal(waiting!.state, 'fail')
  assert.match(german(waiting!.summary), /sobald der MX-Eintrag stimmt/)
  assert.deepEqual(waiting!.records[0]!.edits, [])
  const senders = [{ title: 'Amazon SES', include: 'amazonses.com' }]
  const { spf: both } = await inspect(zone, { senders })
  assert.equal(both!.records[0]!.want, 'v=spf1 include:amazonses.com mx ~all')
  const { spf: plain } = await inspect({ ...zone, 'TXT example.com': ['v=spf1 ip4:198.51.100.9 ~all'] })
  assert.equal(plain!.records[0]!.want, `v=spf1 a:${HOST} ip4:198.51.100.9 ~all`)
  const elsewhere = await inspect({
    ...zone,
    'MX example.com': [{ priority: 10, exchange: 'filter.example.net' }],
    'A filter.example.net': ['198.51.100.7'],
  })
  assert.equal(elsewhere.spf!.records[0]!.want, `v=spf1 a:${HOST} mx ~all`)
})

test('ein DNS-Ausfall bei einem Verweis führt nicht zum Vorschlag, ihn zu löschen', async () => {
  const { spf: shaky } = await inspect({
    'TXT example.com': ['v=spf1 include:_spf.example.net -all'],
    'TXT _spf.example.net': new DnsProblem('ETIMEOUT'),
  })
  assert.ok(!shaky!.records.some((record) => record.edits.length > 0 && !record.want!.includes('include:_spf.example.net')))
})

test('der MX-Vorschlag entfernt nur tote Server', async () => {
  const { mx } = await inspect({
    'MX example.com': [
      { priority: 10, exchange: HOST },
      { priority: 20, exchange: 'alt.example.net' },
    ],
    [`A ${HOST}`]: [IP],
  })
  assert.equal(mx!.state, 'fail')
  assert.deepEqual(mx!.records[0]!.edits, [{ type: 'MX', name: 'example.com', remove: ['20 alt.example.net'], add: [] }])
  const foreign = await inspect({ 'MX example.com': [{ priority: 5, exchange: 'mx.example.net' }], 'A mx.example.net': ['198.51.100.1'] })
  assert.equal(foreign.mx!.records[0]!.state, 'advice')
})

test('Einträge, die ein Versanddienst verlangt, werden einzeln geprüft', async () => {
  const demand = {
    title: 'Amazon SES',
    records: [
      {
        role: 'return_path' as const,
        type: 'MX',
        name: 'bounce.example.com',
        value: '10 feedback-smtp.eu-central-1.amazonses.com',
        ok: null,
      },
      { role: 'spf' as const, type: 'TXT', name: 'bounce.example.com', value: 'v=spf1 include:amazonses.com ~all', ok: null },
    ],
  }
  const code = { role: 'verify' as const, type: 'TXT', name: 'example.com', value: 'brevo-code:neu', ok: false }
  const { service: empty } = await inspect({}, { services: [demand] })
  assert.equal(empty!.state, 'warn')
  assert.deepEqual(
    empty!.records.map((record) => [record.state, record.want]),
    [
      ['missing', '10 feedback-smtp.eu-central-1.amazonses.com'],
      ['missing', 'v=spf1 include:amazonses.com ~all'],
    ],
  )
  const { service: right } = await inspect(
    {
      'MX bounce.example.com': [{ priority: 10, exchange: 'feedback-smtp.eu-central-1.amazonses.com' }],
      'TXT bounce.example.com': ['v=spf1 include:amazonses.com -all'],
    },
    { services: [demand] },
  )
  assert.equal(right!.state, 'ok')
  const { service: old } = await inspect(
    { 'TXT example.com': ['v=spf1 mx -all', 'brevo-code:alt'] },
    { services: [{ title: 'Brevo', records: [code] }] },
  )
  assert.deepEqual(old!.records[0]!.live, ['brevo-code:alt'])
  assert.deepEqual(old!.records[0]!.edits, [
    { type: 'TXT', name: 'example.com', remove: { prefix: 'brevo-code:' }, add: ['brevo-code:neu'] },
  ])
})

test('falsche Autokonfiguration schlägt den Tausch gegen einen CNAME vor', async () => {
  const { autoconfig } = await inspect({ 'A autodiscover.example.com': ['198.51.100.7'] })
  assert.equal(autoconfig!.state, 'warn')
  assert.deepEqual(
    autoconfig!.records[0]!.edits.map((edit) => [edit.type, edit.add]),
    [
      ['A', []],
      ['AAAA', []],
      ['CNAME', [HOST]],
    ],
  )
})

test('MTA-STS prüft auch die Richtliniendatei', async () => {
  const zone = { 'TXT _mta-sts.example.com': ['v=STSv1; id=1'] }
  const url = 'https://mta-sts.example.com/.well-known/mta-sts.txt'
  assert.equal(
    (await inspect(zone, {}, { [url]: `version: STSv1\r\nmode: enforce\r\nmx: ${HOST}\r\nmax_age: 86400\r\n` })).mta_sts!.state,
    'ok',
  )
  assert.equal((await inspect(zone, {}, { [url]: 'version: STSv1\nmode: enforce\nmx: mx.example.net\n' })).mta_sts!.state, 'fail')
  assert.equal((await inspect(zone)).mta_sts!.state, 'fail')
})

test('ein DNS-Ausfall ist kein Fehler der Domain', async () => {
  const report = await inspect({ 'TXT example.com': new DnsProblem('ETIMEOUT'), 'MX example.com': new DnsProblem('ETIMEOUT') })
  assert.equal(report.spf!.state, 'unknown')
  assert.equal(report.mx!.state, 'unknown')
})

test('Reverse DNS muss in beide Richtungen stimmen', async () => {
  const server = async (zone: Record<string, unknown[]>) =>
    (await new DomainChecker(new FakeNetwork(zone)).server({ hostname: HOST, addresses: [IP], fixed: false, issuer: null })).addresses[0]!
      .state
  assert.equal(await server({ [`PTR ${IP}`]: [HOST], [`A ${HOST}`]: [IP] }), 'ok')
  assert.equal(await server({ [`PTR ${IP}`]: ['anders.example.net'], 'A anders.example.net': [IP] }), 'warn')
  assert.equal(await server({ [`PTR ${IP}`]: [HOST], [`A ${HOST}`]: ['198.51.100.1'] }), 'fail')
  assert.equal(await server({}), 'fail')
})

test('CAA und Adresse des Mailservers werden geprüft', async () => {
  const server = async (zone: Record<string, unknown[]>, issuer = "Let's Encrypt") => {
    const { checks } = await new DomainChecker(new FakeNetwork(zone)).server({ hostname: HOST, addresses: [IP], fixed: true, issuer })
    return Object.fromEntries(checks.map((check) => [check.id, check]))
  }
  const other = await server({ [`A ${HOST}`]: ['198.51.100.1'], 'CAA example.com': [{ critical: 0, tag: 'issue', value: 'digicert.com' }] })
  assert.equal(other.address!.state, 'fail')
  assert.deepEqual(other.address!.records[0]!.edits[0]!.add, [IP])
  assert.equal(other.caa!.state, 'fail')
  assert.deepEqual(other.caa!.records[0]!.edits, [{ type: 'CAA', name: 'example.com', remove: [], add: ['0 issue "letsencrypt.org"'] }])
  const fine = await server({ [`A ${HOST}`]: [IP], 'CAA example.com': [{ critical: 0, tag: 'issue', value: 'letsencrypt.org' }] })
  assert.deepEqual([fine.address!.state, fine.caa!.state], ['ok', 'ok'])
  assert.equal((await server({ [`A ${HOST}`]: [IP] })).caa!.state, 'info')
})

test('Blocklisten: gelistet, sauber, verweigert, stumm und abgeschaltet sind verschiedene Antworten', async () => {
  const net = new FakeNetwork({
    'A 25.113.0.203.zen.spamhaus.org': ['127.0.0.4'],
    'A 2.0.0.127.bl.spamcop.net': ['127.0.0.2'],
    'A 25.113.0.203.b.barracudacentral.org': new DnsProblem('ETIMEOUT'),
    'A 25.113.0.203.psbl.surriel.com': ['127.0.0.2'],
    'A 1.0.0.127.psbl.surriel.com': ['127.0.0.2'],
    'A example.com.dbl.spamhaus.org': ['127.255.255.254'],
    'A example.com.multi.surbl.org': ['127.0.0.80'],
  })
  const [ip, domain] = await new BlocklistChecker(net, '').run([IP], ['example.com'])
  const states = Object.fromEntries([...ip!.results, ...domain!.results].map((result) => [result.list, result.state]))
  assert.equal(states.spamhaus_zen, 'listed')
  assert.equal(states.spamcop, 'clean')
  assert.equal(states.barracuda, 'error')
  assert.equal(states.psbl, 'error')
  assert.equal(states.mailspike, 'error')
  assert.equal(states.spamhaus_dbl, 'refused')
  assert.equal(states.surbl, 'listed')
  assert.equal(states.uribl, 'error')
  assert.equal(domain!.results.find((result) => result.list === 'surbl')!.reason, 'Schadsoftware, Missbrauch')
})
