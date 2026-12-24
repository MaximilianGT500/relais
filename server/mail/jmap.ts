import { m, type Text } from '../../shared/speech.ts'
import type { Settings } from '../settings.ts'
import { InputError, http, parseJson } from '../lib/http.ts'
import { Problem } from '../../shared/problem.ts'
import { basic } from '../services/driver.ts'
import { quoteLong } from '../services/hook.ts'
import { Gate } from '../sources/gate.ts'

const USING = ['urn:ietf:params:jmap:core', 'urn:stalwart:jmap']
const PAGE = 500
const CALLS = 16

export type JmapObject = Record<string, unknown> & { id: string }

interface SetError {
  type: string
  description?: string
  properties?: string[]
  objectId?: { object: string }
  validationErrors?: { type: string; property?: string; value?: string }[]
}

export interface SetResult {
  created?: Record<string, JmapObject> | null
  updated?: Record<string, unknown> | null
  destroyed?: string[] | null
  notCreated?: Record<string, SetError> | null
  notUpdated?: Record<string, SetError> | null
  notDestroyed?: Record<string, SetError> | null
}

export interface SetRequest {
  create?: Record<string, object>
  update?: Record<string, object>
  destroy?: string[]
}

type Call = [name: string, args: object]

const MISSING = m`Unter dieser Adresse antwortet kein Stalwart`

const KINDS: Record<string, Text> = {
  forbidden: m`Dem Zugang fehlt dafür eine Berechtigung in Stalwart`,
  notFound: m`Diesen Eintrag gibt es in Stalwart nicht mehr`,
  objectIsLinked: m`Stalwart verwendet diesen Eintrag noch an anderer Stelle`,
  overQuota: m`Das Limit in Stalwart ist erreicht`,
  rateLimit: m`Stalwart bremst gerade die Abfragen`,
  unknownMethod: m`Diese Stalwart-Version ist zu alt. Relais braucht mindestens Version 0.16.`,
}

function explain(error: SetError): Text {
  if (error.type === 'primaryKeyViolation') return m`Diesen Eintrag gibt es in Stalwart schon`
  const detail = error.validationErrors?.map((entry) => entry.value).filter(Boolean)
  const known = KINDS[error.type]
  if (known) return known
  const text = error.description || detail?.join(', ') || error.properties?.join(', ')
  return text ? m`Stalwart lehnt die Eingabe ab: ${text}` : m`Stalwart meldet: ${error.type}`
}

export class Jmap {
  readonly #settings: Settings['stalwart']
  readonly #gate = new Gate()
  #account: string | null = null

  constructor(settings: Settings['stalwart']) {
    this.#settings = settings
  }

  get configured() {
    return Boolean(this.#settings.url && this.#settings.password)
  }

  retry() {
    this.#gate.retry()
    this.#account = null
  }

  async #request(path: string, payload?: object): Promise<Record<string, unknown>> {
    if (!this.configured) throw new Problem(m`Stalwart ist noch nicht eingerichtet`)
    const { url, user, password, insecure } = this.#settings
    const response = await this.#gate.pass(
      () =>
        http(`${url}${path}`, {
          insecure,
          timeout: 30_000,
          headers: {
            authorization: user ? basic(user, password) : `Bearer ${password}`,
            ...(payload ? { 'content-type': 'application/json' } : {}),
          },
          ...(payload ? { method: 'POST' as const, body: JSON.stringify(payload) } : {}),
        }),
      ({ status }) => (status === 401 ? (user ? m`Benutzer oder Passwort stimmt nicht` : m`Der API-Schlüssel stimmt nicht`) : null),
    )
    if (response.status === 403) throw new InputError(KINDS.forbidden!)
    if (response.status === 404) throw new Problem(MISSING)
    const body = parseJson<Record<string, unknown>>(quoteLong(response.text))
    if (/unknownCapability/.test(String(body?.type))) throw new Problem(KINDS.unknownMethod!)
    if (response.status >= 400)
      throw new Problem(body?.detail || body?.title ? String(body.detail ?? body.title) : m`Stalwart antwortet mit HTTP ${response.status}`)
    if (!body) throw new Problem(MISSING)
    return body
  }

  async session(): Promise<Record<string, unknown>> {
    const session = await this.#request('/jmap/session')
    const accounts = session.primaryAccounts as Record<string, string> | undefined
    this.#account = accounts?.['urn:ietf:params:jmap:core'] ?? Object.values(accounts ?? {})[0] ?? null
    if (!this.#account) throw new Problem(MISSING)
    return session
  }

  async calls(list: Call[]): Promise<Record<string, unknown>[]> {
    if (!this.#account) await this.session()
    const answers: Record<string, unknown>[] = []
    for (let start = 0; start < list.length; start += CALLS) {
      const part = list.slice(start, start + CALLS)
      const body = await this.#request('/jmap/', {
        using: USING,
        methodCalls: part.map(([name, args], index) => [name, { accountId: this.#account, ...args }, String(index)]),
      })
      for (const [name, args] of (body.methodResponses ?? []) as [string, Record<string, unknown>][]) {
        if (name === 'error') {
          const text = explain(args as unknown as SetError)
          throw args.type === 'forbidden' ? new InputError(text) : new Problem(text)
        }
        answers.push(args)
      }
    }
    return answers
  }

  async all(object: string, limit = 20_000): Promise<JmapObject[]> {
    const found: JmapObject[] = []
    let anchor: string | null = null
    while (found.length < limit) {
      const query: object = { limit: PAGE, ...(anchor ? { anchor, anchorOffset: 1 } : {}) }
      const [page] = await this.calls([[`x:${object}/query`, query]])
      const ids = (page?.ids ?? []) as string[]
      if (ids.length === 0) break
      const [result] = await this.calls([[`x:${object}/get`, { ids }]])
      found.push(...((result?.list ?? []) as JmapObject[]))
      if (ids.length < PAGE) break
      anchor = ids.at(-1)!
    }
    return found
  }

  async single(object: string): Promise<JmapObject> {
    const [result] = await this.calls([[`x:${object}/get`, { ids: ['singleton'] }]])
    const [entry] = (result?.list ?? []) as JmapObject[]
    if (!entry) throw new Problem(m`Stalwart liefert keine Angaben zu ${object}`)
    return entry
  }

  async set(object: string, request: SetRequest): Promise<SetResult> {
    const [result] = (await this.calls([[`x:${object}/set`, request]])) as SetResult[]
    const [failed] = [result?.notCreated, result?.notUpdated, result?.notDestroyed].flatMap((entries) => Object.values(entries ?? {}))
    if (failed) throw new InputError(explain(failed))
    return result ?? {}
  }

  async act(kind: string): Promise<void> {
    await this.set('Action', { create: { a: { '@type': kind } } })
  }
}

export const listOf = <T>(value: unknown): T[] => (value && typeof value === 'object' ? (Object.values(value) as T[]) : [])
export const keysOf = (value: unknown): string[] => (value && typeof value === 'object' ? Object.keys(value) : [])
export const indexed = <T>(items: T[]): Record<string, T> => Object.fromEntries(items.map((item, index) => [String(index), item]))
export const members = (items: string[]): Record<string, true> => Object.fromEntries(items.map((item) => [item, true]))
export const escaped = (key: string) => key.replaceAll('~', '~0').replaceAll('/', '~1')

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz792013'

export function stalwartId(value: string | number | bigint): string {
  let rest = BigInt(value)
  if (rest === 0n) return 'a'
  let text = ''
  while (rest > 0n) {
    text = ALPHABET[Number(rest & 31n)] + text
    rest >>= 5n
  }
  return text
}
