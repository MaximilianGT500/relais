import { Problem } from './problem.ts'
import { m, type Text } from './speech.ts'
export const EDITABLE = ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'SRV', 'CAA', 'TLSA', 'NS'] as const
export type EditableType = (typeof EDITABLE)[number]

export interface ZoneSet {
  name: string
  type: string
  ttl: number | null
  values: string[]
  proxied: boolean | null
  locked: Text | null
}

export interface RecordEdit {
  name: string
  type: string
  add: string[]
  remove: string[] | { prefix: string }
  ttl?: number | null | undefined
  proxied?: boolean | undefined
}

export interface PlannedSet {
  name: string
  type: string
  before: string[]
  after: string[]
  ttl: number | null
  ttlBefore: number | null
  proxied: boolean | null
  proxiedBefore: boolean | null
}

const HOSTS = new Set(['CNAME', 'NS', 'PTR', 'ALIAS'])
const LABEL = /^(?!-)[a-z0-9_-]{1,63}(?<!-)$/i
const encoder = new TextEncoder()
const decoder = new TextDecoder()

export const isEditable = (type: string): type is EditableType => (EDITABLE as readonly string[]).includes(type)

export function cleanHost(value: string): string {
  const text = value.trim().toLowerCase()
  return text === '.' ? '.' : text.replace(/\.$/, '')
}

export function isHost(value: string): boolean {
  const labels = cleanHost(value).split('.')
  return value.length <= 253 && labels.length >= 2 && labels.every((label) => LABEL.test(label)) && !/^\d+$/.test(labels.at(-1)!)
}

export function isIp4(value: string): boolean {
  const parts = value.split('.')
  return parts.length === 4 && parts.every((part) => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255)
}

export function shortIp6(value: string): string | null {
  if (!value.includes(':') || !/^[0-9a-f:.]+$/i.test(value)) return null
  try {
    return new URL(`http://[${value}]/`).hostname.slice(1, -1)
  } catch {
    return null
  }
}

export const isUnder = (name: string, zone: string) => name === zone || name.endsWith(`.${zone}`)

export const relativeName = (name: string, zone: string) => (name === zone ? '' : name.slice(0, -zone.length - 1))

export function absoluteName(label: string, zone: string): string {
  const name = cleanHost(label)
  return name === '' || name === '@' ? zone : `${name}.${zone}`
}

export function readTxt(text: string): string {
  if (!text.trimStart().startsWith('"')) return text
  const bytes: number[] = []
  let quoted = false
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!
    if (char === '"') {
      quoted = !quoted
      continue
    }
    if (!quoted) continue
    if (char === '\\') {
      const code = /^\d{3}/.exec(text.slice(index + 1))?.[0]
      if (code && Number(code) <= 255) {
        bytes.push(Number(code))
        index += 3
      } else if (index + 1 < text.length) {
        bytes.push(...encoder.encode(text[index + 1]!))
        index += 1
      }
      continue
    }
    const point = String.fromCodePoint(text.codePointAt(index)!)
    bytes.push(...encoder.encode(point))
    index += point.length - 1
  }
  return decoder.decode(new Uint8Array(bytes))
}

export function writeTxt(text: string): string {
  const parts: string[] = []
  let part = ''
  let size = 0
  for (const char of text) {
    const length = encoder.encode(char).length
    if (size + length > 255) {
      parts.push(part)
      part = ''
      size = 0
    }
    part += char === '"' || char === '\\' ? `\\${char}` : char
    size += length
  }
  parts.push(part)
  return parts.map((entry) => `"${entry}"`).join(' ')
}

export function canonical(type: string, value: string): string {
  if (type === 'TXT') return value
  const text = value.trim().replace(/\s+/g, ' ')
  if (type === 'A') return text
  if (type === 'AAAA') return shortIp6(text) ?? text.toLowerCase()
  if (HOSTS.has(type)) return cleanHost(text)
  const parts = text.split(' ')
  if (type === 'MX') return parts.length === 2 ? `${Number(parts[0])} ${cleanHost(parts[1]!)}` : text
  if (type === 'SRV') return parts.length === 4 ? `${parts.slice(0, 3).map(Number).join(' ')} ${cleanHost(parts[3]!)}` : text
  if (type === 'CAA') {
    const [flags = '', tag = '', ...rest] = parts
    return `${Number(flags)} ${tag.toLowerCase()} "${rest.join(' ').replace(/^"|"$/g, '')}"`
  }
  if (type === 'TLSA')
    return parts.length >= 4 ? `${parts.slice(0, 3).map(Number).join(' ')} ${parts.slice(3).join('').toLowerCase()}` : text
  return text
}

export const fromZoneText = (type: string, text: string) => canonical(type, type === 'TXT' ? readTxt(text) : text)

export function toZoneText(type: string, value: string): string {
  if (type === 'TXT') return writeTxt(value)
  if (HOSTS.has(type) || type === 'MX' || type === 'SRV') return value.endsWith('.') ? value : `${value}.`
  return value
}

export function checkRecord(type: string, name: string, value: string, zone: string): Text | null {
  if (!isEditable(type)) return m`Einträge vom Typ ${type} lassen sich hier nicht ändern`
  if (!isUnder(name, zone)) return m`${name} gehört nicht zur Zone ${zone}`
  const label = relativeName(name, zone)
  if (label && !label.split('.').every((part, index) => LABEL.test(part) || (index === 0 && part === '*')))
    return m`Der Name enthält unerlaubte Zeichen`
  if (value.trim() === '') return m`Der Wert fehlt`
  const parts = value.split(' ')
  const number = (text: string | undefined, max: number) => /^\d+$/.test(text ?? '') && Number(text) <= max
  switch (type) {
    case 'A':
      return isIp4(value) ? null : m`Das ist keine IPv4-Adresse`
    case 'AAAA':
      return shortIp6(value) ? null : m`Das ist keine IPv6-Adresse`
    case 'CNAME':
      if (!label) return m`An der Hauptdomain selbst ist kein CNAME erlaubt`
      return isHost(value) ? null : m`Das Ziel muss ein vollständiger Hostname sein`
    case 'NS':
      if (!label) return m`Die Nameserver der Hauptdomain änderst du beim Registrar`
      return isHost(value) ? null : m`Das Ziel muss ein vollständiger Hostname sein`
    case 'MX':
      if (parts.length !== 2 || !number(parts[0], 65535)) return m`Erwartet werden Priorität und Server, zum Beispiel „10 mail.example.com“`
      return isHost(parts[1]!) || value === '0 .' ? null : m`Der Server muss ein Hostname sein, keine IP-Adresse`
    case 'SRV':
      if (parts.length !== 4 || !parts.slice(0, 3).every((part) => number(part, 65535)))
        return m`Erwartet werden Priorität, Gewicht, Port und Ziel`
      return isHost(parts[3]!) || parts[3] === '.' ? null : m`Das Ziel muss ein Hostname sein`
    case 'CAA':
      return /^(0|128) (issue|issuewild|issuemail|iodef) "[^"]*"$/.test(value)
        ? null
        : m`Erwartet wird zum Beispiel „0 issue "letsencrypt.org"“`
    case 'TLSA':
      return /^[0-3] [01] [0-2] (?:[0-9a-f]{2})+$/.test(value)
        ? null
        : m`Erwartet wird zum Beispiel „3 1 1“ und ein Prüfwert in Hexadezimal`
    case 'TXT':
      if (/[\u0000-\u001f\u007f]/.test(value)) return m`Der Text enthält Zeilenumbrüche oder Steuerzeichen`
      return value.length <= 4000 ? null : m`Der Text ist zu lang`
  }
}

export class PlanProblem extends Problem {}

const keyOf = (name: string, type: string) => `${type} ${name}`

export function planEdits(sets: ZoneSet[], edits: RecordEdit[], fallbackTtl: number | null = 3600): PlannedSet[] {
  const known = new Map(sets.map((set) => [keyOf(set.name, set.type), set]))
  const planned = new Map<string, PlannedSet>()
  for (const edit of edits) {
    const key = keyOf(edit.name, edit.type)
    const current = known.get(key)
    if (current?.locked) throw new PlanProblem(current.locked)
    const plan = planned.get(key) ?? {
      name: edit.name,
      type: edit.type,
      before: current?.values ?? [],
      after: current?.values ?? [],
      ttl: current ? current.ttl : fallbackTtl,
      ttlBefore: current?.ttl ?? null,
      proxied: current?.proxied ?? null,
      proxiedBefore: current?.proxied ?? null,
    }
    const { remove } = edit
    if (Array.isArray(remove)) {
      const lost = remove.find((value) => !plan.after.includes(value))
      if (lost !== undefined) throw new PlanProblem(m`Den Eintrag „${lost}“ gibt es so nicht mehr. Lade die Zone neu.`)
    }
    const goes = (value: string) =>
      Array.isArray(remove) ? remove.includes(value) : value.toLowerCase().startsWith(remove.prefix.toLowerCase())
    const at = plan.after.findIndex(goes)
    const kept = plan.after.filter((value) => !goes(value))
    const added = edit.add.filter((value, index) => !kept.includes(value) && edit.add.indexOf(value) === index)
    const position = at === -1 ? kept.length : Math.min(at, kept.length)
    planned.set(key, {
      ...plan,
      after: [...kept.slice(0, position), ...added, ...kept.slice(position)],
      ttl: edit.ttl === undefined ? plan.ttl : edit.ttl,
      proxied: edit.proxied ?? plan.proxied,
    })
  }
  const changes = [...planned.values()].filter(
    (plan) =>
      plan.before.length !== plan.after.length ||
      plan.before.some((value, index) => value !== plan.after[index]) ||
      (plan.after.length > 0 && (plan.ttl !== plan.ttlBefore || (plan.proxied ?? false) !== (plan.proxiedBefore ?? false))),
  )
  for (const name of new Set(changes.map((plan) => plan.name))) {
    const present = [...new Set([...sets.filter((set) => set.name === name).map((set) => set.type), ...changes.map((plan) => plan.type)])]
    const left = present.filter((type) => {
      const plan = planned.get(keyOf(name, type))
      return (plan ? plan.after : (known.get(keyOf(name, type))?.values ?? [])).length > 0
    })
    const others = left.filter((type) => type !== 'CNAME' && type !== 'RRSIG' && type !== 'NSEC')
    if (left.includes('CNAME') && others.length > 0)
      throw new PlanProblem(m`${name} hat schon Einträge vom Typ ${others.join(', ')}. Ein CNAME darf nicht daneben stehen.`)
    if ((planned.get(keyOf(name, 'CNAME'))?.after.length ?? 0) > 1) throw new PlanProblem(m`${name} darf nur einen CNAME haben`)
    const texts = planned.get(keyOf(name, 'TXT'))?.after ?? []
    if (texts.filter((value) => /^v=spf1\b/i.test(value)).length > 1)
      throw new PlanProblem(m`${name} hätte dann zwei SPF-Einträge, erlaubt ist nur einer`)
  }
  return changes
}

export function readZone(sets: ZoneSet[], name: string, type: string): string[] {
  return sets.find((set) => set.name === name && set.type === type)?.values ?? []
}
