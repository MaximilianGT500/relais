import type { ServiceType } from '../../shared/services.ts'
import { Recent } from '../lib/recent.ts'

const HOSTS: [string, RegExp][] = [
  ['google', /(^|\.)(google|googlemail|gmail)\.com$/],
  ['microsoft', /(^|\.)(outlook|hotmail|live|msn)\.(com|de)$|(^|\.)mx\.microsoft$/],
  ['yahoo', /(^|\.)(yahoodns\.net|yahoo\.com|yahoo\.de|aol\.com|ymail\.com)$/],
  ['apple', /(^|\.)(icloud|me|mac)\.com$/],
  ['gmx', /(^|\.)(gmx\.(net|de|com|at|ch)|web\.de|mail\.com)$/],
  ['ionos', /(^|\.)(kundenserver\.de|ionos\.(com|de|eu)|1and1\.(com|de)|perfora\.net|schlund\.de)$/],
  ['telekom', /(^|\.)(t-online\.de|magenta\.de|telekom\.de)$/],
  ['strato', /(^|\.)(rzone\.de|strato\.(de|com))$/],
  ['freenet', /(^|\.)freenet\.(de|mail)$/],
  ['vodafone', /(^|\.)(vodafonemail\.de|vodafone\.de|arcor\.de|arcor-online\.net|kabelmail\.de|unitybox\.de)$/],
  ['proton', /(^|\.)(protonmail\.(ch|com)|proton\.(me|ch)|pm\.me)$/],
  ['posteo', /(^|\.)posteo\.(de|net)$/],
  ['mailbox_org', /(^|\.)mailbox\.org$/],
  ['tuta', /(^|\.)(tutanota\.(de|com)|tuta\.(com|io))$/],
  ['hetzner', /(^|\.)(your-server\.de|hetzner\.(com|de))$/],
  ['all_inkl', /(^|\.)(kasserver\.com|all-inkl\.com)$/],
  ['ovh', /(^|\.)(ovh\.(net|com|ca)|mail\.ovh\.net)$/],
  ['fastmail', /(^|\.)(messagingengine\.com|fastmail\.com)$/],
  ['zoho', /(^|\.)zoho(mail)?\.(com|eu|in)$/],
  ['cloudflare', /(^|\.)(mx\.cloudflare\.net|cloudflare\.net)$/],
  ['mimecast', /(^|\.)mimecast\.(com|co\.za|org)$/],
  ['proofpoint', /(^|\.)(pphosted\.com|ppe-hosted\.com|proofpoint\.com)$/],
  ['hornetsecurity', /(^|\.)(hornetsecurity\.com|antispameurope\.com|hornetdrive\.com)$/],
  ['barracuda', /(^|\.)(barracudanetworks\.com|cudaops\.com)$/],
  ['ses', /^(inbound|feedback)-smtp\.[a-z0-9-]+\.amazon(aws|ses)\.com$/],
]
const SMARTHOST = /^(smtps?|smtp-?relay|relay)\./

const cache = new Map<string, string | null>()
const learned = new Recent<string>(5000)

function lookup(name: string): string | null {
  const key = name.toLowerCase().replace(/\.$/, '')
  const known = cache.get(key)
  if (known !== undefined) return known
  const found = HOSTS.find(([, pattern]) => pattern.test(key))?.[0] ?? null
  if (cache.size > 5000) cache.clear()
  cache.set(key, found)
  return found
}

export function detectProvider(relayHost: string | null, domain: string | null): string {
  const byRelay = relayHost && !SMARTHOST.test(relayHost) ? lookup(relayHost) : null
  if (byRelay && domain) learned.set(domain, byRelay)
  return byRelay ?? (domain ? (lookup(domain) ?? learned.get(domain)) : null) ?? 'other'
}

const GUID = /\b([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\b/i
const REPLY_IDS: Partial<Record<ServiceType, RegExp>> = {
  ses: /\bOk ([0-9a-f]{16}-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}-\d{6})/i,
  brevo: /queued as <([^<>\s]+@[^<>\s]+)>/i,
  sendgrid: /queued as ([\w-]{16,})/i,
  smtp2go: /\bid=([\w-]{16,40})/i,
  mailjet: GUID,
  postmark: GUID,
  resend: GUID,
  scaleway: GUID,
}

export function remoteIdIn(type: ServiceType, reply: string): string | null {
  const id = REPLY_IDS[type]?.exec(reply)?.[1]
  return id ? (type === 'ses' || REPLY_IDS[type] === GUID ? id.toLowerCase() : id) : null
}
