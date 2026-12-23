import type { DnsProviderId } from '@shared/dns.ts'
import type { DnsClient } from '../../../server/dns/client.ts'
import { CloudflareClient } from '../../../server/dns/providers/cloudflare.ts'
import { HetznerClient } from '../../../server/dns/providers/hetzner.ts'
import { InputError } from './http.ts'

export type DnsConfig = Record<string, string>

export function openDnsClient(provider: DnsProviderId, { token = '' }: DnsConfig, endpoint?: string): DnsClient {
  if (endpoint && provider === 'cloudflare') return new CloudflareClient(token, endpoint)
  if (endpoint && provider === 'hetzner') return new HetznerClient(token, endpoint)
  throw new InputError(
    'Das ist nur eine Demo ohne Verbindung nach außen. In deiner Installation prüft Relais an dieser Stelle die Zugangsdaten.',
  )
}
