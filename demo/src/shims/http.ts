import type { Hono } from 'hono'

export interface HttpOptions {
  method?: string
  headers?: Record<string, string>
  body?: string
  timeout?: number
  insecure?: boolean
  maxBytes?: number
}

export class InputError extends Error {}

const servers: [string, Hono][] = []

export function serve(address: string, app: Hono) {
  servers.push([address, app])
}

export async function http(url: string, options: HttpOptions = {}) {
  const found = servers.find(([address]) => url.startsWith(address))
  if (!found) throw new InputError('Das ist nur eine Demo ohne Verbindung nach außen.')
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

export const describeError = (error: unknown) => (error instanceof Error ? error.message : String(error))
