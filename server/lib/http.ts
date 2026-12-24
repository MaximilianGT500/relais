import { Agent, request } from 'undici'
import { m, type Text } from '../../shared/speech.ts'
import { Problem } from '../../shared/problem.ts'

export interface HttpOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  headers?: Record<string, string>
  body?: string
  timeout?: number
  insecure?: boolean
  maxBytes?: number
}

export interface HttpResult {
  status: number
  text: string
  headers: Record<string, string | string[] | undefined>
}

const strict = new Agent({ connect: { timeout: 8000 }, keepAliveTimeout: 20_000, connections: 8 })
const lenient = new Agent({ connect: { timeout: 8000, rejectUnauthorized: false }, keepAliveTimeout: 20_000, connections: 8 })

const REASONS: Record<string, string> = {
  ECONNREFUSED: m`Verbindung abgelehnt`,
  ENOTFOUND: m`Hostname nicht gefunden`,
  EAI_AGAIN: m`DNS antwortet nicht`,
  ETIMEDOUT: m`Zeitüberschreitung`,
  ECONNRESET: m`Verbindung abgebrochen`,
  EHOSTUNREACH: m`Host nicht erreichbar`,
  ENETUNREACH: m`Netzwerk nicht erreichbar`,
  UND_ERR_CONNECT_TIMEOUT: m`Zeitüberschreitung beim Verbinden`,
  UND_ERR_HEADERS_TIMEOUT: m`Zeitüberschreitung beim Warten auf Antwort`,
  UND_ERR_BODY_TIMEOUT: m`Zeitüberschreitung beim Lesen`,
  UND_ERR_SOCKET: m`Verbindung abgebrochen`,
  CERT_HAS_EXPIRED: m`Zertifikat abgelaufen`,
  DEPTH_ZERO_SELF_SIGNED_CERT: m`Zertifikat ist selbst signiert`,
  SELF_SIGNED_CERT_IN_CHAIN: m`Zertifikat ist selbst signiert`,
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: m`Zertifikat lässt sich nicht prüfen`,
  UNABLE_TO_GET_ISSUER_CERT_LOCALLY: m`Zertifikat lässt sich nicht prüfen`,
  ERR_TLS_CERT_ALTNAME_INVALID: m`Zertifikat gilt nicht für diesen Hostnamen`,
}

const PATTERNS: [RegExp, string][] = [
  [/self.signed certificate/i, REASONS.DEPTH_ZERO_SELF_SIGNED_CERT!],
  [/certificate has expired/i, REASONS.CERT_HAS_EXPIRED!],
  [/does not match certificate|altnames/i, REASONS.ERR_TLS_CERT_ALTNAME_INVALID!],
  [/unable to (verify|get local issuer)/i, REASONS.UNABLE_TO_VERIFY_LEAF_SIGNATURE!],
  [/(does not support|connection with) STARTTLS/i, m`Der Server bietet keine Verschlüsselung an`],
  [/mailbox (doesn't|does not) exist|unknown mailbox/i, m`Diesen Ordner gibt es nicht`],
  [/greeting never received|connection timeout|socket timeout|timed out/i, m`Zeitüberschreitung`],
  [/wrong version number|packet length too long/i, m`An diesem Port läuft keine TLS-Verbindung`],
]

interface ErrorDetails {
  code?: string
  authenticationFailed?: boolean
  response?: unknown
  responseText?: string
}

export class InputError extends Problem {}

export function describeError(error: unknown): Text {
  if (!(error instanceof Error)) return String(error)
  if (error.name === 'AbortError' || error.name === 'TimeoutError') return m`Zeitüberschreitung`
  const nested = error instanceof AggregateError ? (error.errors[0] as NodeJS.ErrnoException | undefined) : undefined
  const { authenticationFailed, response, responseText, ...own } = error as ErrorDetails
  const code = own.code ?? nested?.code ?? (error.cause as NodeJS.ErrnoException | undefined)?.code
  if (authenticationFailed || code === 'EAUTH') return m`Benutzer oder Passwort stimmt nicht`
  if (code && REASONS[code]) return REASONS[code]
  const said = responseText || (code === 'EENVELOPE' && typeof response === 'string' ? response : '')
  const text = `${error.message} ${said}`
  const word = /\bE[A-Z_]{4,}\b/.exec(text)?.[0]
  if (word && REASONS[word]) return REASONS[word]
  if (error instanceof Problem) return error.text
  const known = PATTERNS.find(([pattern]) => pattern.test(text))?.[1]
  return known ?? (said || error.message || nested?.message || code || m`Unbekannter Fehler`)
}

export async function http(url: string, options: HttpOptions = {}): Promise<HttpResult> {
  const timeout = options.timeout ?? 15_000
  const response = await request(url, {
    method: options.method ?? 'GET',
    headers: { 'user-agent': 'Relais/1.0', accept: 'application/json, text/plain;q=0.9, */*;q=0.5', ...options.headers },
    body: options.body ?? null,
    dispatcher: options.insecure ? lenient : strict,
    headersTimeout: timeout,
    bodyTimeout: timeout,
    signal: AbortSignal.timeout(timeout + 5000),
  })
  const limit = options.maxBytes ?? 32 * 1024 * 1024
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of response.body) {
    size += (chunk as Buffer).length
    if (size > limit) {
      response.body.destroy()
      throw new Problem(m`Antwort ist zu groß`)
    }
    chunks.push(chunk as Buffer)
  }
  return { status: response.statusCode, text: Buffer.concat(chunks).toString('utf8'), headers: response.headers }
}

export function parseJson<T>(text: string): T | null {
  try {
    return JSON.parse(text) as T
  } catch {
    return null
  }
}
