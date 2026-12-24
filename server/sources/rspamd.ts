import { m } from '../../shared/speech.ts'
import type { RspamdError, RspamdStat } from '../../shared/types.ts'
import type { HistoryRow } from '../ingest/rspamd.ts'
import { http, parseJson } from '../lib/http.ts'
import { Problem } from '../../shared/problem.ts'
import type { Settings } from '../settings.ts'
import { MailcowClient } from '../mail/mailcow.ts'
import type { MailServer } from '../mail/types.ts'
import { Gate } from './gate.ts'

type Json = Record<string, unknown>

export interface SymbolInfo {
  name: string
  group: string
  weight: number
  description: string | null
  frequency: number
  time: number
}

const number = (value: unknown) => Number(value) || 0
const FUZZY_HIDDEN = new Set(['', 'undefined'])

export function normalizeStat(body: Json, thresholds: RspamdStat['thresholds']): RspamdStat {
  const statfiles = Array.isArray(body.statfiles) ? (body.statfiles as Json[]) : []
  return {
    version: String(body.version ?? ''),
    uptime: number(body.uptime),
    scanned: number(body.scanned),
    learned: number(body.learned),
    spam: number(body.spam_count),
    ham: number(body.ham_count),
    actions: Object.fromEntries(Object.entries((body.actions as Json) ?? {}).map(([name, value]) => [name, number(value)])),
    connections: number(body.connections),
    scanTimes: (Array.isArray(body.scan_times) ? body.scan_times : []).filter(
      (value): value is number => typeof value === 'number' && Number.isFinite(value),
    ),
    bytes: number(body.bytes_allocated),
    bayes: statfiles.map((entry) => ({
      symbol: String(entry.symbol ?? ''),
      revision: number(entry.revision),
      users: number(entry.users),
      used: number(entry.used),
    })),
    fuzzy: Object.entries((body.fuzzy_hashes as Json) ?? {})
      .filter(([name]) => !FUZZY_HIDDEN.has(name))
      .map(([name, value]) => ({ name, count: number(value) })),
    thresholds,
    readOnly: body.read_only === true,
  }
}

export function normalizeActions(body: unknown): RspamdStat['thresholds'] {
  const entries: [string, unknown][] = Array.isArray(body)
    ? body.map((entry: Json) => [String(entry.action ?? ''), entry.value])
    : Object.entries((body ?? {}) as Json)
  return entries
    .filter(([action, value]) => action && value !== null && value !== undefined && Number.isFinite(Number(value)))
    .map(([action, value]) => ({ action: action.replaceAll('_', ' '), value: Number(value) }))
    .sort((a, b) => a.value - b.value)
}

export class RspamdClient {
  readonly #settings: Settings['rspamd']
  readonly #mailcow: MailcowClient | null
  readonly #base: string
  readonly #insecure: boolean
  readonly #gate = new Gate()

  constructor(settings: Settings['rspamd'], mailcowSettings: Settings['mailcow'], mail: MailServer) {
    this.#settings = settings
    this.#mailcow = mail instanceof MailcowClient ? mail : null
    this.#base = settings.url || (this.#mailcow && mailcowSettings.url ? `${mailcowSettings.url}/rspamd` : '')
    this.#insecure = settings.url ? settings.insecure : mailcowSettings.insecure
  }

  get direct() {
    return Boolean(this.#base && this.#settings.password)
  }

  get configured() {
    return this.direct || (this.#mailcow?.configured ?? false)
  }

  retry() {
    this.#gate.retry()
    if (!this.direct) this.#mailcow?.retry()
  }

  async #call(path: string): Promise<unknown> {
    if (!this.direct) throw new Problem(m`Rspamd-Passwort fehlt`)
    const response = await this.#gate.pass(
      () => http(`${this.#base}/${path}`, { headers: { password: this.#settings.password }, insecure: this.#insecure, timeout: 20_000 }),
      ({ status }) => (status === 401 || status === 403 ? m`Rspamd lehnt das Passwort ab` : null),
    )
    if (response.status >= 400) throw new Problem(m`Rspamd antwortet mit HTTP ${response.status}`)
    const body = parseJson<unknown>(response.text)
    if (body === null) throw new Problem(m`Unter dieser Adresse antwortet kein Rspamd-Controller`)
    return body
  }

  async history(count: number): Promise<HistoryRow[]> {
    if (!this.direct && this.#mailcow) return (await this.#mailcow.logs('rspamd-history', count)) as unknown as HistoryRow[]
    const body = (await this.#call(`history?from=0&to=${count}`)) as { rows?: HistoryRow[] } | HistoryRow[]
    return Array.isArray(body) ? body : (body.rows ?? [])
  }

  async stat(): Promise<RspamdStat> {
    const [stat, actions] =
      this.direct || !this.#mailcow
        ? await Promise.all([this.#call('stat'), this.#call('actions').catch(() => null)])
        : await Promise.all([this.#mailcow.rspamdStat(), this.#mailcow.rspamdActions().catch(() => null)])
    return normalizeStat(stat as Json, normalizeActions(actions))
  }

  async symbols(): Promise<SymbolInfo[]> {
    const groups = (await this.#call('symbols')) as { group: string; rules: Json[] }[]
    const seen = new Map<string, SymbolInfo>()
    for (const group of Array.isArray(groups) ? groups : []) {
      for (const rule of group.rules ?? []) {
        const name = String(rule.symbol ?? '')
        if (!name || seen.has(name)) continue
        seen.set(name, {
          name,
          group: group.group,
          weight: number(rule.weight),
          description: rule.description ? String(rule.description).replace(/[,:\s]+$/, '') : null,
          frequency: number(rule.frequency),
          time: number(rule.time),
        })
      }
    }
    return [...seen.values()]
  }

  async errors(): Promise<RspamdError[]> {
    const rows = (await this.#call('errors')) as Json[]
    return (Array.isArray(rows) ? rows : []).map((row) => ({
      at: Math.round(number(row.ts) * 1000),
      type: String(row.type ?? ''),
      module: String(row.module ?? ''),
      message: String(row.message ?? ''),
      pid: number(row.pid),
    }))
  }
}
