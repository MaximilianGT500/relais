import type { DnsProviderId } from '../../../shared/dns.ts'
import type { DnsClient } from '../client.ts'
import { CloudflareClient } from './cloudflare.ts'
import { DesecClient } from './desec.ts'
import { DigitalOceanClient } from './digitalocean.ts'
import { GandiClient } from './gandi.ts'
import { HetznerClient } from './hetzner.ts'
import { InwxClient } from './inwx.ts'
import { IonosClient } from './ionos.ts'
import { NetcupCcpClient, NetcupClient } from './netcup.ts'
import { OvhClient } from './ovh.ts'
import { PorkbunClient } from './porkbun.ts'
import { PowerDnsClient } from './powerdns.ts'
import { Route53Client } from './route53.ts'
import { TechnitiumClient } from './technitium.ts'

export type DnsConfig = Record<string, string>
type Factory = (config: DnsConfig, endpoint?: string) => DnsClient

const FACTORIES: Record<DnsProviderId, Factory> = {
  cloudflare: ({ token = '' }, endpoint) => new CloudflareClient(token, endpoint),
  hetzner: ({ token = '' }, endpoint) => new HetznerClient(token, endpoint),
  ionos: ({ key = '' }, endpoint) => new IonosClient('ionos', key, endpoint),
  united_domains: ({ key = '' }, endpoint) => new IonosClient('united_domains', key, endpoint),
  netcup: ({ key = '' }, endpoint) => new NetcupClient(key, endpoint),
  netcup_ccp: ({ customer = '', key = '', password = '' }, endpoint) => new NetcupCcpClient(customer, key, password, endpoint),
  inwx: ({ user = '', password = '', totp = '' }, endpoint) => new InwxClient(user, password, totp, endpoint),
  route53: ({ id = '', secret = '' }, endpoint) => new Route53Client(id, secret, endpoint),
  desec: ({ token = '' }, endpoint) => new DesecClient(token, endpoint),
  digitalocean: ({ token = '' }, endpoint) => new DigitalOceanClient(token, endpoint),
  gandi: ({ token = '' }, endpoint) => new GandiClient(token, endpoint),
  ovh: ({ app = '', secret = '', consumer = '', region = '' }, endpoint) => new OvhClient(app, secret, consumer, region || 'eu', endpoint),
  porkbun: ({ key = '', secret = '' }, endpoint) => new PorkbunClient(key, secret, endpoint),
  powerdns: ({ url = '', key = '', server = '' }) => new PowerDnsClient(url, key, server || 'localhost'),
  technitium: ({ url = '', token = '' }) => new TechnitiumClient(url, token),
}

export const openDnsClient = (provider: DnsProviderId, config: DnsConfig, endpoint?: string): DnsClient =>
  FACTORIES[provider](config, endpoint)
