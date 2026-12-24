export const LANGUAGES = {
  de: { title: 'Deutsch', locale: 'de-DE' },
  en: { title: 'English', locale: 'en-GB' },
  fr: { title: 'Français', locale: 'fr-FR' },
  es: { title: 'Español', locale: 'es-ES' },
  it: { title: 'Italiano', locale: 'it-IT' },
  nl: { title: 'Nederlands', locale: 'nl-NL' },
} as const

export type Language = keyof typeof LANGUAGES
export type Catalog = Record<string, string>

export const LANGUAGE_IDS = Object.keys(LANGUAGES) as Language[]
export const isLanguage = (value: unknown): value is Language => typeof value === 'string' && Object.hasOwn(LANGUAGES, value)

export type Phrase =
  | { key: string; values: Value[] }
  | { n: number; one: string; many: string }
  | { share: number; digits: number }
  | { ms: number; form?: 'ago' | 'ahead' }
  | { at: number; form: 'date' | 'time' | 'moment' }
  | { bytes: number | null }
  | { list: Value[]; by?: string; and?: boolean }
export type Text = string | Phrase
export type Value = Text | number | null | undefined

export const keyOf = (parts: readonly string[]) => parts.reduce((key, part, index) => `${key}{${index - 1}}${part}`)

export function m(parts: TemplateStringsArray): string
export function m(parts: TemplateStringsArray, ...values: [Value, ...Value[]]): Phrase
export function m(parts: TemplateStringsArray, ...values: Value[]): Text {
  return values.length === 0 ? parts[0]! : { key: keyOf(parts), values }
}

const SHAPES = ['key', 'n', 'share', 'ms', 'at', 'bytes', 'list']

export const packText = <T extends Text | null>(text: T) =>
  (text === null || typeof text === 'string' ? text : JSON.stringify(text)) as T extends null ? null : string

export function unpackText(stored: string): Text
export function unpackText(stored: string | null): Text | null
export function unpackText(stored: string | null): Text | null {
  if (!stored?.startsWith('{"')) return stored
  try {
    const value = JSON.parse(stored) as object
    return SHAPES.some((shape) => Object.hasOwn(value, shape)) ? (value as Phrase) : stored
  } catch {
    return stored
  }
}

const HINT = /\|\p{L}+$/u
const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const BYTES = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte'] as const

type Unit = 'millisecond' | 'second' | 'minute' | 'hour' | 'day'
type Width = 'long' | 'short'

const SYMBOLS: Partial<Record<Unit, string>> = { millisecond: 'ms', second: 's' }

function measure(ms: number): [value: number, unit: Unit] {
  const seconds = Math.max(0, ms) / SECOND
  if (seconds < 1) return [Math.round(ms), 'millisecond']
  if (seconds < 90) return [seconds < 10 ? Math.round(seconds * 10) / 10 : Math.round(seconds), 'second']
  if (seconds / 60 < 90) return [Math.round(seconds / 60), 'minute']
  if (seconds / 3600 < 36) return [Math.round(seconds / 3600), 'hour']
  return [Math.round(seconds / 86_400), 'day']
}

const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString()

export type Speech = ReturnType<typeof createSpeech>

export function createSpeech(language: Language, catalog: Catalog = {}, wanted: readonly string[] = []) {
  const locale = wanted.find((entry) => entry.toLowerCase().startsWith(`${language}-`)) ?? LANGUAGES[language].locale
  const rules = new Intl.PluralRules(locale)
  const decimals = new Map<string, Intl.NumberFormat>()
  const number = (id: string, options: Intl.NumberFormatOptions) => {
    const known = decimals.get(id) ?? new Intl.NumberFormat(locale, options)
    decimals.set(id, known)
    return known
  }
  const moments = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, options)
  const clock = moments({ hour: '2-digit', minute: '2-digit' })
  const clockSeconds = moments({ hour: '2-digit', minute: '2-digit', second: '2-digit' })
  const dayMonth = moments({ day: 'numeric', month: 'short' })
  const fullDate = moments({ day: 'numeric', month: 'long', year: 'numeric' })
  const weekday = moments({ weekday: 'short', day: 'numeric', month: 'short' })
  const relative = Object.fromEntries(
    (['long', 'short'] as const).map((style) => [style, new Intl.RelativeTimeFormat(locale, { style })]),
  ) as Record<Width, Intl.RelativeTimeFormat>

  const look = (text: string) => catalog[text] ?? text.replace(HINT, '')
  const lower = (text: string) =>
    language !== 'de' && /^\p{Lu}(\p{Ll}|-)/u.test(text) ? text.charAt(0).toLocaleLowerCase(locale) + text.slice(1) : text
  const count = (value: number) => number('count', { maximumFractionDigits: 0 }).format(value)
  const decimal = (value: number, digits = 1) =>
    number(`decimal ${digits}`, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value)
  const percent = (share: number | null, digits = 1) => {
    if (share === null || !Number.isFinite(share)) return '–'
    const places = share === 1 || share === 0 ? 0 : digits
    return number(`percent ${places}`, { style: 'percent', minimumFractionDigits: places, maximumFractionDigits: places }).format(share)
  }
  const unit = (value: number, name: string, unitDisplay: Width | 'narrow') =>
    number(`${name} ${unitDisplay}`, { style: 'unit', unit: name, unitDisplay, maximumFractionDigits: 1 }).format(value)
  const bytes = (value: number | null) => {
    if (value === null) return '–'
    let size = value
    let step = 0
    while (size >= 1000 && step < BYTES.length - 1) {
      size /= 1024
      step++
    }
    const rounded = size < 10 && step > 0 ? Math.round(size * 10) / 10 : Math.round(size)
    return step === 0 ? unit(rounded, 'byte', 'narrow').replace(/(?<=\d)(?=\p{L})/u, '\u00a0') : unit(rounded, BYTES[step]!, 'short')
  }
  const span = (ms: number) => {
    const [value, name] = measure(ms)
    const symbol = SYMBOLS[name]
    return symbol ? `${say(value)}\u00a0${symbol}` : unit(value, name, name === 'day' ? 'long' : 'short')
  }
  const duration = (ms: number) => unit(...measure(ms), 'long')
  const between = (ms: number, sign: 1 | -1, width: Width) => {
    const [value, name] = measure(ms)
    if (name === 'millisecond') return sign < 0 ? look('gerade eben') : look('gleich')
    return relative[name === 'day' ? 'long' : width].format(sign * Math.round(value), name)
  }
  const ago = (at: number, now = Date.now()) => (now - at < 10 * SECOND ? look('gerade eben') : between(now - at, -1, 'short'))
  const agoLong = (at: number, now = Date.now()) => (now - at < 10 * SECOND ? look('gerade eben') : between(now - at, -1, 'long'))
  const ahead = (at: number, now = Date.now()) => (at - now < 10 * SECOND ? look('gleich') : between(at - now, 1, 'short'))
  const time = (at: number) => clock.format(at)
  const dateShort = (at: number) => dayMonth.format(at)
  const moment = (at: number) => `${dayMonth.format(at)}, ${clock.format(at)}`
  const plural = (value: number, one: string, many: string) => `${count(value)} ${lower(rules.select(value) === 'one' ? one : many)}`

  function say(value: Value): string {
    if (value === null || value === undefined) return ''
    if (typeof value === 'number') return number('plain', { maximumFractionDigits: 3 }).format(value)
    if (typeof value === 'string') return look(value)
    if ('key' in value) return fill(value.key, value.values)
    if ('n' in value) return plural(value.n, look(value.one), look(value.many))
    if ('share' in value) return percent(value.share, value.digits)
    if ('ms' in value) return value.form ? between(value.ms, value.form === 'ago' ? -1 : 1, 'long') : duration(value.ms)
    if ('at' in value) return value.form === 'date' ? fullDate.format(value.at) : value.form === 'time' ? time(value.at) : moment(value.at)
    if ('bytes' in value) return bytes(value.bytes)
    return value.and ? list(value.list) : value.list.map(say).join(value.by ?? ', ')
  }
  const list = (values: readonly Value[]) => new Intl.ListFormat(locale, { type: 'conjunction' }).format(values.map(say))
  function fill(key: string, values: readonly Value[]): string {
    return values.length === 0 ? look(key) : look(key).replace(/\{(\d+)\}/g, (_, index: string) => say(values[Number(index)]))
  }

  return {
    language,
    locale,
    look,
    say,
    small: (value: Value) => lower(say(value)),
    fill,
    list,
    count,
    decimal,
    percent,
    bytes,
    span,
    duration,
    ago,
    agoLong,
    ahead,
    time,
    dateShort,
    moment,
    plural,
    short: (value: number) =>
      Math.abs(value) < 10_000 ? count(value) : number('compact', { notation: 'compact', maximumFractionDigits: 1 }).format(value),
    timeSeconds: (at: number) => clockSeconds.format(at),
    date: (at: number) => fullDate.format(at),
    stamp: (at: number, now = Date.now()) =>
      sameDay(at, now)
        ? clockSeconds.format(at)
        : sameDay(at, now - DAY)
          ? `${look('Gestern')}, ${clock.format(at)}`
          : `${dayMonth.format(at)}, ${clock.format(at)}`,
    dayTitle: (at: number, now = Date.now()) =>
      sameDay(at, now) ? look('Heute') : sameDay(at, now - DAY) ? look('Gestern') : weekday.format(at),
    signed: (value: number, digits = 1) => (value < 0 ? `−${decimal(Math.abs(value), digits)}` : decimal(value, digits)),
    change: (now: number, before: number) => {
      if (before === 0) return null
      const share = (now - before) / before
      return Math.abs(share) < 0.005 ? look('unverändert') : `${share > 0 ? '+' : '−'}${percent(Math.abs(share), 0)}`
    },
    parts: (at: number, options: Intl.DateTimeFormatOptions) => moments(options).format(at),
  }
}
