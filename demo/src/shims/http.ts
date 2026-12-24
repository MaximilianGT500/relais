import type { Hono } from 'hono'
import { Problem } from '@shared/problem.ts'
import { m, type Text } from '@shared/speech.ts'
import type { HttpOptions, HttpResult } from '../../../server/lib/http.ts'

export type { HttpOptions, HttpResult }

export const OFFLINE = m`Das ist nur eine Demo ohne Verbindung nach außen. In deiner Installation prüft Relais an dieser Stelle die Zugangsdaten.`

export class InputError extends Problem {}

const servers: [string, Hono][] = []

export function serve(address: string, app: Hono) {
  servers.push([address, app])
}

export async function http(url: string, options: HttpOptions = {}): Promise<HttpResult> {
  const found = servers.find(([address]) => url.startsWith(address))
  if (!found) throw new InputError(OFFLINE)
  const init: RequestInit = { method: options.method ?? 'GET', headers: options.headers ?? {} }
  if (options.body !== undefined) init.body = options.body
  const response = await found[1].request(url.slice(found[0].length) || '/', init)
  return { status: response.status, text: await response.text(), headers: Object.fromEntries(response.headers) }
}

export function parseJson<T>(text: string): T | null {
  try {
    return JSON.parse(text) as T
  } catch {
    return null
  }
}

export const describeError = (error: unknown): Text =>
  error instanceof Problem ? error.text : error instanceof Error ? error.message : String(error)
