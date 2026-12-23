import type { Context as Http } from 'hono'
import { HTTPException } from 'hono/http-exception'
import type { z } from 'zod'
import type { Principal } from './auth.ts'

export type Env = { Variables: { user: Principal } }
export type Request = Http<Env>
export type Audit = (c: Request, action: string, detail: string) => void

export async function body<T extends z.ZodType>(c: Request, schema: T): Promise<z.output<T>> {
  const raw = await c.req.json().catch(() => {
    throw new HTTPException(400, { message: 'Ungültige Anfrage' })
  })
  return schema.parse(raw)
}

export function idOf(c: Request, name = 'id'): number {
  const id = Number(c.req.param(name))
  if (!Number.isInteger(id) || id < 1) throw new HTTPException(404, { message: 'Nicht gefunden' })
  return id
}
