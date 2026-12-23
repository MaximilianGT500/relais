import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { z } from 'zod'

const flag = z
  .string()
  .optional()
  .transform((value) => ['1', 'true', 'yes', 'on'].includes((value ?? '').toLowerCase()))

const text = z
  .string()
  .optional()
  .transform((value) => value?.trim() || undefined)

const Env = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(8095),
  HOST: z.string().default('0.0.0.0'),
  DATA_DIR: z.string().default('./data'),
  PUBLIC_URL: text,
  APP_SECRET: text,
  TRUST_PROXY: flag,
  DEMO: flag,
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  MAILCOW_URL: text,
  MAILCOW_API_KEY: text,
  RSPAMD_URL: text,
  RSPAMD_PASSWORD: text,
  SES_REGION: text,
  SES_ACCESS_KEY_ID: text,
  SES_SECRET_ACCESS_KEY: text,
})

export type Config = z.output<typeof Env> & { dataDir: string; databasePath: string; secret: Buffer; webRoot: string }

function loadSecret(dataDir: string, fromEnv: string | undefined): Buffer {
  if (fromEnv) return Buffer.from(fromEnv, 'utf8')
  const path = join(dataDir, 'secret.key')
  if (!existsSync(path)) writeFileSync(path, randomBytes(32).toString('base64'), { mode: 0o600 })
  return Buffer.from(readFileSync(path, 'utf8').trim(), 'base64')
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = Env.safeParse(env)
  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join(', ')
    throw new Error(`Ungültige Umgebungsvariablen: ${problems}`)
  }
  const values = parsed.data
  const dataDir = resolve(values.DATA_DIR)
  mkdirSync(dataDir, { recursive: true })
  return {
    ...values,
    dataDir,
    databasePath: join(dataDir, values.DEMO ? 'demo.db' : 'relais.db'),
    secret: loadSecret(dataDir, values.APP_SECRET),
    webRoot: resolve(import.meta.dirname, '../dist'),
  }
}
