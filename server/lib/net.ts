import { isIPv4, isIPv6 } from 'node:net'

export function isPrivateAddress(ip: string): boolean {
  const value = ip.startsWith('::ffff:') ? ip.slice(7) : ip
  if (isIPv4(value)) {
    const [a = 0, b = 0] = value.split('.').map(Number)
    return (
      a === 10 ||
      a === 127 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127)
    )
  }
  if (isIPv6(value)) return value === '::1' || /^f[cd]/i.test(value) || /^fe[89ab]/i.test(value)
  return false
}

export function expandIPv6(ip: string): string[] {
  const [head = '', tail] = ip.toLowerCase().split('::')
  const left = head ? head.split(':') : []
  const right = tail ? tail.split(':') : []
  const middle = tail === undefined ? [] : Array<string>(8 - left.length - right.length).fill('0')
  return [...left, ...middle, ...right].map((part) => part.padStart(4, '0'))
}

export function reverseName(ip: string): string {
  if (isIPv4(ip)) return ip.split('.').reverse().join('.')
  return expandIPv6(ip).join('').split('').reverse().join('.')
}

export function pointerName(ip: string): string {
  if (isIPv4(ip)) return `${reverseName(ip)}.in-addr.arpa`
  return isIPv6(ip) ? `${reverseName(ip)}.ip6.arpa` : ip
}

function toBits(ip: string): { bits: bigint; width: number } | null {
  if (isIPv4(ip)) return { bits: ip.split('.').reduce((sum, part) => (sum << 8n) | BigInt(Number(part)), 0n), width: 32 }
  if (isIPv6(ip)) return { bits: BigInt(`0x${expandIPv6(ip).join('')}`), width: 128 }
  return null
}

export function inNetwork(ip: string, network: string): boolean {
  const [base = '', prefix] = network.split('/')
  const left = toBits(ip)
  const right = toBits(base)
  if (!left || !right || left.width !== right.width) return false
  const length = prefix === undefined ? left.width : Number(prefix)
  if (!Number.isInteger(length) || length < 0 || length > left.width) return false
  const shift = BigInt(left.width - length)
  return left.bits >> shift === right.bits >> shift
}
