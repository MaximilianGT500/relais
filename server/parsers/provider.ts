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
  ['ses', /(^|\.)(amazonaws\.com|amazonses\.com)$/],
]

const cache = new Map<string, string | null>()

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
  const byRelay = relayHost ? lookup(relayHost) : null
  if (byRelay && byRelay !== 'ses') return byRelay
  const byDomain = domain ? lookup(domain) : null
  return byDomain ?? byRelay ?? 'other'
}

export function isSesRelay(relayHost: string | null): boolean {
  return relayHost !== null && lookup(relayHost) === 'ses'
}
