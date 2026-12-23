const LOCALE = 'de-DE'
const integers = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 0 })
const compact = new Intl.NumberFormat(LOCALE, { notation: 'compact', maximumFractionDigits: 1 })
const clock = new Intl.DateTimeFormat(LOCALE, { hour: '2-digit', minute: '2-digit' })
const clockSeconds = new Intl.DateTimeFormat(LOCALE, { hour: '2-digit', minute: '2-digit', second: '2-digit' })
const dayMonth = new Intl.DateTimeFormat(LOCALE, { day: 'numeric', month: 'short' })
const fullDate = new Intl.DateTimeFormat(LOCALE, { day: 'numeric', month: 'long', year: 'numeric' })
const weekday = new Intl.DateTimeFormat(LOCALE, { weekday: 'short', day: 'numeric', month: 'short' })

export const DAY = 86_400_000
export const HOUR = 3_600_000
export const MINUTE = 60_000

export const count = (value: number) => integers.format(value)
export const short = (value: number) => (Math.abs(value) < 10_000 ? integers.format(value) : compact.format(value))

export function decimal(value: number, digits = 1): string {
  return new Intl.NumberFormat(LOCALE, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value)
}

export function percent(share: number | null, digits = 1): string {
  if (share === null || !Number.isFinite(share)) return '–'
  const value = share * 100
  const places = value === 100 || value === 0 ? 0 : digits
  return `${new Intl.NumberFormat(LOCALE, { minimumFractionDigits: places, maximumFractionDigits: places }).format(value)} %`
}

export function plural(value: number, one: string, many: string): string {
  return `${count(value)} ${value === 1 ? one : many}`
}

export function bytes(value: number | null): string {
  if (value === null) return '–'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let size = value
  let unit = 0
  while (size >= 1000 && unit < units.length - 1) {
    size /= 1024
    unit++
  }
  return `${size < 10 && unit > 0 ? decimal(size) : integers.format(size)} ${units[unit]}`
}

function sameDay(a: number, b: number): boolean {
  return new Date(a).toDateString() === new Date(b).toDateString()
}

export const time = (at: number) => clock.format(at)
export const timeSeconds = (at: number) => clockSeconds.format(at)
export const date = (at: number) => fullDate.format(at)
export const dateShort = (at: number) => dayMonth.format(at)
export const moment = (at: number) => `${dayMonth.format(at)}, ${clock.format(at)}`

export function stamp(at: number, now = Date.now()): string {
  if (sameDay(at, now)) return clockSeconds.format(at)
  if (sameDay(at, now - DAY)) return `Gestern, ${clock.format(at)}`
  return `${dayMonth.format(at)}, ${clock.format(at)}`
}

export function dayTitle(at: number, now = Date.now()): string {
  if (sameDay(at, now)) return 'Heute'
  if (sameDay(at, now - DAY)) return 'Gestern'
  return weekday.format(at)
}

export function span(ms: number): string {
  const seconds = Math.max(0, ms / 1000)
  if (seconds < 1) return `${Math.round(ms)} ms`
  if (seconds < 10) return `${decimal(seconds)} s`
  if (seconds < 90) return `${Math.round(seconds)} s`
  const minutes = seconds / 60
  if (minutes < 90) return `${Math.round(minutes)} Min.`
  const hours = minutes / 60
  if (hours < 36) return `${Math.round(hours)} Std.`
  return `${Math.round(hours / 24)} Tage`
}

const LONG: [RegExp, string, string][] = [
  [/ ms$/, 'Millisekunde', 'Millisekunden'],
  [/ s$/, 'Sekunde', 'Sekunden'],
  [/ Min\.$/, 'Minute', 'Minuten'],
  [/ Std\.$/, 'Stunde', 'Stunden'],
]

export function duration(ms: number): string {
  const text = span(ms)
  const unit = LONG.find(([pattern]) => pattern.test(text))
  return unit ? text.replace(unit[0], ` ${/^1 /.test(text) ? unit[1] : unit[2]}`) : text.replace(/^1 Tage$/, '1 Tag')
}

export function ago(at: number, now = Date.now()): string {
  const gap = now - at
  if (gap < 10_000) return 'gerade eben'
  return `vor ${span(gap).replace(/Tage$/, 'Tagen')}`
}

export function agoLong(at: number, now = Date.now()): string {
  const gap = now - at
  return gap < 10_000 ? 'gerade eben' : `vor ${duration(gap).replace(/Tage$/, 'Tagen')}`
}

export function ahead(at: number, now = Date.now()): string {
  const gap = at - now
  return gap < 10_000 ? 'gleich' : `in ${span(gap).replace(/Tage$/, 'Tagen')}`
}

export function change(now: number, before: number): string | null {
  if (before === 0) return null
  const share = (now - before) / before
  if (Math.abs(share) < 0.005) return 'unverändert'
  return `${share > 0 ? '+' : '−'}${percent(Math.abs(share), 0)}`
}

export function signed(value: number, digits = 1): string {
  const text = decimal(Math.abs(value), digits)
  return value < 0 ? `−${text}` : text
}
