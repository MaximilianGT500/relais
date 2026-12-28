import { createHash } from 'node:crypto'
import { ZoneStore } from './dns.ts'
import { createKey, DemoMailcow } from './mailcow.ts'
import type { Dice } from './random.ts'
import { ADDRESSES, DEMO_KEY, DOMAINS, HOSTNAME, MAILBOXES, PROBE_BOX } from './world.ts'

export const SCALEWAY_SELECTOR = 'b7d1f2c0-4e5a-4c1b-9f27-2a6f0c9d8e31'

export interface DemoIdentity {
  name: string
  tokens: string[]
  mailFrom: string
  set: string
}

export function createMailcow(): DemoMailcow {
  const keys = {
    'emi.example': createKey(2048),
    'mia-studio.example': createKey(2048),
    'lea-shop.example': createKey(1024),
  }
  const mailcow = new DemoMailcow(DEMO_KEY, keys, DOMAINS, [...MAILBOXES, PROBE_BOX])
  mailcow.alias('dmarc@emi.example', 'emi@emi.example', 'DMARC-Berichte')
  mailcow.alias('tlsrpt@emi.example', 'emi@emi.example', 'TLS-Berichte')
  mailcow.alias('postmaster@emi.example', 'emi@emi.example,emily@emi.example')
  mailcow.alias('presse@emi.example', 'kontakt@emi.example')
  mailcow.alias('hallo@mia-studio.example', 'mia@mia-studio.example')
  mailcow.alias('buchhaltung@mia-studio.example', 'rechnung@mia-studio.example')
  mailcow.alias('alt@mia-studio.example', 'null@localhost', 'Adresse der alten Website')
  mailcow.alias('hilfe@lea-shop.example', 'support@lea-shop.example')
  mailcow.alias('retoure@lea-shop.example', 'support@lea-shop.example,lea@lea-shop.example', 'Rücksendungen')
  mailcow.alias('@lea-shop.example', 'support@lea-shop.example', 'Fängt Tippfehler ab')
  mailcow.relay('[email-smtp.eu-central-1.amazonaws.com]:587', 'AKIADEMO7EXAMPLE', 'demo-smtp-passwort')
  mailcow.relay('[smtp-relay.brevo.com]:587', 'emi@emi.example', 'demo-smtp-schluessel')
  mailcow.box('newsletter@lea-shop.example')!.attributes.relayhost = '1'
  mailcow.box('rechnung@mia-studio.example')!.attributes.relayhost = '2'
  mailcow.box(PROBE_BOX.address)!.attributes.relayhost = '2'
  mailcow.mtaSts.set('emi.example', { mode: 'enforce', mx: HOSTNAME, max_age: '604800' })
  mailcow.mtaSts.set('mia-studio.example', { mode: 'testing', mx: HOSTNAME, max_age: '86400' })
  return mailcow
}

export function createZones(mailcow: DemoMailcow, dice: Dice) {
  const [four, six] = ADDRESSES as [string, string]
  const spki = createHash('sha256').update(mailcow.keys['emi.example']!.pubkey, 'base64').digest('hex')
  const tokens = () => Array.from({ length: 3 }, () => dice.hex(32))
  const identities: DemoIdentity[] = [
    { name: 'lea-shop.example', tokens: tokens(), mailFrom: 'bounce.lea-shop.example', set: 'lea-shop' },
    { name: 'mia-studio.example', tokens: tokens(), mailFrom: '', set: '' },
    { name: 'emi@emi.example', tokens: [], mailFrom: '', set: '' },
  ]
  const serviceKeys = {
    brevo: `k=rsa;p=${createKey(1024).pubkey}`,
    brevoCode: `brevo-code:${dice.hex(32)}`,
    scaleway: `v=DKIM1; h=sha256; k=rsa; p=${createKey(2048).pubkey}`,
  }
  const easyDkim = (name: string) =>
    identities
      .find((identity) => identity.name === name)!
      .tokens.map((token): [string, string, string] => ['CNAME', `${token}._domainkey`, `${token}.dkim.amazonses.com`])
  const cloudflare = new ZoneStore()
  const own = cloudflare.add(
    'emi.example',
    ['aron.ns.cloudflare.com', 'lina.ns.cloudflare.com'],
    [
      ['A', '@', '203.0.113.80', 1],
      ['CNAME', 'www', 'emi.example', 1],
      ['A', 'mail', four, 1],
      ['AAAA', 'mail', six, 1],
      ['A', 'relais', '203.0.113.26', 1],
      ['MX', '@', `10 ${HOSTNAME}`, 1],
      ['TXT', '@', 'v=spf1 mx include:_spf.tem.scaleway.com -all', 1],
      ['TXT', '@', 'google-site-verification=Zk3bqDemoEintrag7Fh2', 1],
      ['TXT', 'dkim._domainkey', mailcow.keys['emi.example']!.record, 1],
      ['TXT', `${SCALEWAY_SELECTOR}._domainkey`, serviceKeys.scaleway, 1],
      ['TXT', '_dmarc', 'v=DMARC1; p=reject; rua=mailto:dmarc@emi.example; adkim=s; aspf=s', 1],
      ['TXT', 'mia-studio.example._report._dmarc', 'v=DMARC1', 1],
      ['TXT', '_mta-sts', 'v=STSv1; id=20261102', 1],
      ['CNAME', 'mta-sts', HOSTNAME, 1],
      ['TXT', '_smtp._tls', 'v=TLSRPTv1; rua=mailto:tlsrpt@emi.example', 1],
      ['TXT', 'default._bimi', 'v=BIMI1; l=https://emi.example/logo.svg', 1],
      ['CNAME', 'autoconfig', HOSTNAME, 1],
      ['CNAME', 'autodiscover', HOSTNAME, 1],
      ['SRV', '_autodiscover._tcp', `0 1 443 ${HOSTNAME}`, 1],
      ['TLSA', '_25._tcp.mail', `3 1 1 ${spki}`, 1],
      ['CAA', '@', '0 issue "letsencrypt.org"', 1],
    ],
  )
  for (const record of own.records)
    if (['emi.example', 'www.emi.example'].includes(record.name) && record.type !== 'MX')
      record.proxied = record.type !== 'TXT' && record.type !== 'CAA'
  const hetzner = new ZoneStore()
  hetzner.add(
    'lea-shop.example',
    ['helium.ns.hetzner.de', 'hydrogen.ns.hetzner.com', 'oxygen.ns.hetzner.com'],
    [
      ['NS', '@', 'helium.ns.hetzner.de'],
      ['NS', '@', 'hydrogen.ns.hetzner.com'],
      ['NS', '@', 'oxygen.ns.hetzner.com'],
      ['A', '@', '203.0.113.90'],
      ['CNAME', 'www', 'lea-shop.example'],
      ['CNAME', 'kasse', 'shops.shopdienst.example'],
      ['MX', '@', `10 ${HOSTNAME}`],
      ['TXT', '@', 'v=spf1 mx include:amazonses.com include:_spf.shopdienst.example ~all'],
      ['TXT', '@', 'shopdienst-verification=demo-91fe3c'],
      ['TXT', 'dkim._domainkey', mailcow.keys['lea-shop.example']!.record],
      ['TXT', '_dmarc', 'v=DMARC1; p=none; rua=mailto:dmarc@emi.example'],
      ['A', 'autodiscover', four],
      ['MX', 'bounce', '10 feedback-smtp.eu-central-1.amazonses.com'],
      ...easyDkim('lea-shop.example'),
    ],
  )
  const elsewhere = new ZoneStore()
  elsewhere.add(
    'mia-studio.example',
    ['ns1045.ui-dns.com', 'ns1077.ui-dns.de', 'ns1099.ui-dns.org', 'ns1012.ui-dns.biz'],
    [
      ['A', '@', '203.0.113.85'],
      ['MX', '@', `10 ${HOSTNAME}`],
      ['TXT', '@', `v=spf1 mx a:${HOSTNAME} include:amazonses.com ~all`],
      ['TXT', '@', serviceKeys.brevoCode],
      ['TXT', 'dkim._domainkey', mailcow.keys['mia-studio.example']!.record],
      ['TXT', 'mail._domainkey', serviceKeys.brevo],
      ['TXT', '_dmarc', 'v=DMARC1; p=quarantine; rua=mailto:dmarc@emi.example'],
      ['TXT', '_mta-sts', 'v=STSv1; id=20261102'],
      ['A', 'mta-sts', four],
      ['TXT', '_smtp._tls', 'v=TLSRPTv1; rua=mailto:tlsrpt@emi.example'],
      ['A', 'autoconfig', four],
      ['A', 'autodiscover', four],
      ...easyDkim('mia-studio.example'),
    ],
  )
  return { cloudflare, hetzner, elsewhere, identities, serviceKeys }
}
