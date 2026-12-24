import type { FailureCategory, FailureKind } from '../../shared/failures.ts'
import { m, type Text } from '../../shared/speech.ts'
import type { ServiceAccount, ServiceDomain, ServicePoint, ServiceSet, ServiceSuppressed } from '../../shared/types.ts'
import { http, parseJson, type HttpOptions } from '../lib/http.ts'
import { Problem } from '../../shared/problem.ts'

export type ServiceConfig = Record<string, string>

export interface ServiceEvent {
  kind: 'sent' | 'delivered' | 'deferred' | 'bounced' | 'complaint' | 'opened' | 'clicked' | 'unsubscribed'
  at: number
  ref: string
  remoteId: string | null
  messageId?: string | null
  rcpt: string | null
  sentAt?: number | null
  sender?: string | null
  from?: string | null
  subject?: string | null
  recipients?: number | null
  stream?: string | null
  reply?: string | null
  dsn?: string | null
  category?: FailureCategory | null
  failure?: FailureKind | null
  relay?: string | null
  ip?: string | null
  delay?: number | null
  rough?: boolean
  note?: string | null
  data?: Record<string, unknown>
}

export interface Intake {
  events: ServiceEvent[]
  cursor: unknown
  done?: () => Promise<void>
}

export interface HookRequest {
  body: string
  headers: Record<string, string>
  now: number
}

export interface HookAnswer {
  events: ServiceEvent[]
  config?: ServiceConfig
}

export class HookRefused extends Problem {}

export interface ServiceDriver {
  account: () => Promise<ServiceAccount>
  domains?: () => Promise<ServiceDomain[]>
  sets?: () => Promise<ServiceSet[]>
  addDomain?: (name: string, returnPath: string | null) => Promise<void>
  setReturnPath?: (name: string, returnPath: string | null) => Promise<void>
  smtpLogin?: (host: string) => { user: string; password: string } | null
  suppressed?: () => Promise<ServiceSuppressed[]>
  suppress?: (address: string, reason: 'bounce' | 'complaint') => Promise<void>
  unsuppress?: (entry: ServiceSuppressed) => Promise<void>
  statistics?: () => Promise<ServicePoint[]>
  pull?: (cursor: unknown, signal: AbortSignal) => Promise<Intake>
  receive?: (request: HookRequest) => Promise<HookAnswer>
  connect?: (url: string) => Promise<ServiceConfig>
  close?: () => void
}

export const EMPTY_ACCOUNT: ServiceAccount = {
  name: null,
  plan: null,
  state: 'active',
  quota: null,
  rate: null,
  bounceRate: null,
  complaintRate: null,
  score: null,
  measuredAt: null,
}

const REFUSALS: Record<number, Text> = {
  401: m`Der Schlüssel stimmt nicht`,
  403: m`Dem Schlüssel fehlt eine Berechtigung`,
  404: m`Diese Adresse gibt es dort nicht`,
  429: m`Der Dienst bremst gerade die Abfragen`,
}

export class ServiceError extends Problem {
  readonly status: number

  constructor(text: Text, status: number) {
    super(text)
    this.status = status
  }
}

function reasonOf(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return null
  const entry = body as Record<string, unknown>
  for (const key of ['message', 'Message', 'error_message', 'ErrorMessage', 'error', 'description']) {
    if (typeof entry[key] === 'string' && entry[key]) return entry[key]
  }
  for (const key of ['errors', 'data', 'error']) {
    const nested = entry[key]
    const found = reasonOf(Array.isArray(nested) ? nested[0] : nested)
    if (found) return found
  }
  return null
}

export interface AskOptions extends Pick<HttpOptions, 'method' | 'timeout'> {
  query?: Record<string, string | number | undefined>
  json?: unknown
  form?: Record<string, string>
  body?: string
}

export class ServiceApi {
  readonly #base: string
  readonly #headers: Record<string, string>

  constructor(base: string, headers: Record<string, string>) {
    this.#base = base.replace(/\/+$/, '')
    this.#headers = headers
  }

  async ask<T>(path: string, options: AskOptions = {}): Promise<T> {
    const url = new URL(path.startsWith('http') ? path : `${this.#base}${path}`)
    if (url.origin !== new URL(this.#base).origin) throw new Problem(m`Der Dienst verweist auf eine fremde Adresse`)
    for (const [key, value] of Object.entries(options.query ?? {})) if (value !== undefined) url.searchParams.set(key, String(value))
    const encoded = options.form ? new URLSearchParams(options.form).toString() : options.body
    const body = options.json !== undefined ? JSON.stringify(options.json) : encoded
    const response = await http(url.toString(), {
      method: options.method ?? (body === undefined ? 'GET' : 'POST'),
      timeout: options.timeout ?? 30_000,
      headers: {
        ...this.#headers,
        ...(options.json !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(encoded !== undefined ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
      },
      ...(body === undefined ? {} : { body }),
    })
    const parsed = parseJson<T>(response.text)
    if (response.status >= 400) {
      const known = REFUSALS[response.status]
      const reason = reasonOf(parsed)?.slice(0, 300)
      throw new ServiceError(
        known && response.status !== 404 ? (reason ? m`${known}: ${reason}` : known) : (reason ?? known ?? `HTTP ${response.status}`),
        response.status,
      )
    }
    return (parsed ?? {}) as T
  }
}

export const basic = (user: string, password: string) => `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`

export const trimId = (value: string | null | undefined) => value?.trim().replace(/^<|>$/g, '') || null

export const seconds = (value: number | string | null | undefined): number | null => {
  const number = Number(value)
  return value !== null && value !== undefined && value !== '' && Number.isFinite(number) ? Math.round(number * 1000) : null
}

export const moment = (value: string | null | undefined): number | null => {
  if (!value) return null
  const zoned = /(?:Z|[+-]\d\d:?\d\d|\b[A-Z]{3,4})$/.test(value.trim()) ? value.trim() : `${value.trim()}Z`
  const time = Date.parse(zoned.replace(/([+-]\d\d)$/, '$1:00'))
  return Number.isNaN(time) ? null : time
}

const ONCE = new Set<ServiceEvent['kind']>(['sent', 'delivered', 'bounced', 'complaint', 'unsubscribed'])

export const refOf = (id: string | null, kind: ServiceEvent['kind'], rcpt: string | null, at: number) =>
  [id ?? '', kind, rcpt?.toLowerCase() ?? '', ONCE.has(kind) && id ? '' : Math.floor(at / 60_000)].join('|')

export const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10)

export const HOUR = 3_600_000
export const DAY = 24 * HOUR
