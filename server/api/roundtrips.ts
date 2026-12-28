import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import { m } from '../../shared/speech.ts'
import type { Context } from '../context.ts'
import { InputError } from '../lib/http.ts'
import { body, idOf, Refused, type Audit, type Env } from './common.ts'

const text = z.string().trim().max(500)
const secret = z.string().max(2000)
const port = z.number().int().min(1).max(65535)

const shape = z.object({
  name: z.string().trim().max(80).default(''),
  enabled: z.boolean().default(true),
  copy: z.number().int().nullable().default(null),
  config: z
    .object({
      minutes: z.number().int().min(5).max(1440),
      seconds: z.number().int().min(5).max(240),
      smtpHost: text,
      smtpPort: port,
      smtpSecure: z.boolean(),
      smtpUser: text,
      smtpPassword: secret,
      from: text,
      to: text,
      imapHost: text,
      imapPort: port,
      imapSecure: z.boolean(),
      imapUser: text,
      imapPassword: secret,
      insecure: z.boolean(),
    })
    .partial()
    .default({}),
})

export function roundtripApi(ctx: Context, audit: Audit) {
  const api = new Hono<Env>()

  api.get('/roundtrips', (c) => {
    if (c.get('user').role !== 'admin') throw new HTTPException(403, { message: m`Dafür brauchst du Admin-Rechte` })
    return c.json({ items: ctx.roundtrips.items() })
  })

  api.post('/roundtrips', async (c) => {
    const id = await ctx.roundtrips.save(null, await body(c, shape))
    await audit(c, m`Testnachricht angelegt`, ctx.roundtrips.find(id).name)
    return c.json({ id })
  })

  api.put('/roundtrips/:id', async (c) => {
    const id = await ctx.roundtrips.save(idOf(c), await body(c, shape))
    await audit(c, m`Testnachricht geändert`, ctx.roundtrips.find(id).name)
    return c.json({ id })
  })

  api.delete('/roundtrips/:id', async (c) => {
    const id = idOf(c)
    const { name } = ctx.roundtrips.find(id)
    const guarded = ctx.fallbacks.guardOf(id)
    if (guarded) throw new InputError(m`${name} wacht über den Versandweg ${guarded}. Entferne zuerst dort den Ausweichweg.`)
    await ctx.roundtrips.remove(id)
    await audit(c, m`Testnachricht gelöscht`, name)
    return c.json({ ok: true })
  })

  api.post('/roundtrips/:id/run', async (c) => {
    const status = await ctx.roundtrips.test(idOf(c))
    if (status.lastError) throw new Refused(502, status.lastError)
    return c.json({ message: status.note ?? m`Die Testnachricht ist angekommen` })
  })

  return api
}
