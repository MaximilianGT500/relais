import type { Context as Http } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import { Problem } from '../../shared/problem.ts'
import { m, type Text } from '../../shared/speech.ts'
import type { Range } from '../../shared/types.ts'
import { speechOf } from '../lib/speech.ts'
import { isRange } from '../stats.ts'
import type { Principal } from './auth.ts'

export type Env = { Variables: { user: Principal } }
export type Request = Http<Env>
export type Audit = (c: Request, action: Text, detail: Text) => Promise<void>

export class Refused extends Problem {
  readonly status: 400 | 403 | 404 | 502

  constructor(status: Refused['status'], text: Text) {
    super(text)
    this.status = status
  }
}

export const failure = (text: Text) => (typeof text === 'string' ? { error: text } : { error: speechOf('de').say(text), text })

const RANGE = z.string().refine(isRange).catch('24h')

export const range = (c: Request): Range => RANGE.parse(c.req.query('range')) as Range

export async function body<T extends z.ZodType>(c: Request, schema: T): Promise<z.output<T>> {
  const raw = await c.req.json().catch(() => {
    throw new HTTPException(400, { message: m`Ungültige Anfrage` })
  })
  return schema.parse(raw)
}

export function idOf(c: Request, name = 'id'): number {
  const id = Number(c.req.param(name))
  if (!Number.isInteger(id) || id < 1) throw new HTTPException(404, { message: m`Nicht gefunden` })
  return id
}
