import { canonical, fromZoneText, relativeName, type ZoneSet } from '../../../shared/records.ts'
import type { Text } from '../../../shared/speech.ts'
import { lockOf } from '../client.ts'

const WITH_HOST: Record<string, number> = { CNAME: 0, NS: 0, PTR: 0, ALIAS: 0, MX: 1, SRV: 3 }

export function absoluteValue(type: string, text: string, zone: string): string {
  const position = WITH_HOST[type]
  if (position === undefined) return fromZoneText(type, text)
  const parts = text.trim().split(/\s+/)
  const host = parts[position] ?? ''
  if (host === '@') parts[position] = zone
  else if (host && !host.endsWith('.')) parts[position] = `${host}.${zone}`
  return canonical(type, parts.join(' '))
}

export const labelOf = (name: string, zone: string) => relativeName(name, zone) || '@'

export const pathLabel = (label: string) => encodeURIComponent(label).replaceAll('%40', '@')

export const nameOf = (label: string, zone: string) => (label === '' || label === '@' ? zone : `${label.toLowerCase()}.${zone}`)

export function zoneSet(
  zone: string,
  editable: string[],
  entry: { name: string; type: string; ttl: number | null; values: string[]; locked?: Text | null },
): ZoneSet {
  return {
    name: entry.name,
    type: entry.type,
    ttl: entry.ttl,
    values: [...new Set(entry.values)],
    proxied: null,
    locked: entry.locked ?? lockOf(entry.type, entry.name, zone, editable),
  }
}
