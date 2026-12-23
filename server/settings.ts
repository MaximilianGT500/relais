import { EventEmitter } from 'node:events'
import { z } from 'zod'
import type { PublicSettings, SettingsGroup } from '../shared/settings.ts'
import type { Config } from './config.ts'
import type { Db } from './db/index.ts'
import { randomToken, type Vault } from './lib/crypto.ts'

const url = z
  .string()
  .trim()
  .transform((value) => value.replace(/\/+$/, ''))
  .refine((value) => value === '' || /^https?:\/\/[^\s/]+/i.test(value), 'Muss mit http:// oder https:// beginnen')

const list = z.array(z.string().trim().min(1)).max(200)
const port = z.number().int().min(1).max(65535)
const text = z.string().trim().max(500)
const secret = z.string().max(2000)

const SHAPES = {
  general: z.object({ publicUrl: url.default('') }),
  mailcow: z.object({
    url: url.default(''),
    apiKey: secret.default(''),
    insecure: z.boolean().default(false),
    logInterval: z.number().int().min(5).max(120).default(10),
  }),
  rspamd: z.object({ url: url.default(''), password: secret.default(''), insecure: z.boolean().default(false) }),
  ses: z.object({
    enabled: z.boolean().default(false),
    region: text.default('eu-central-1'),
    accessKeyId: text.default(''),
    secretAccessKey: secret.default(''),
    endpoint: url.default(''),
    events: z.enum(['none', 'webhook', 'queue']).default('none'),
    topics: list.default([]),
    queueUrl: url.default(''),
    hookPath: z.string().default(''),
  }),
  checks: z.object({
    hostname: text.default(''),
    addresses: list.default([]),
    domains: list.default([]),
    resolvers: list.default([]),
    selectors: z.record(z.string(), list).default({}),
    spamhausKey: secret.default(''),
    blocklists: z.boolean().default(true),
    probes: z.boolean().default(true),
  }),
  reports: z.object({
    enabled: z.boolean().default(false),
    host: text.default(''),
    port: port.default(993),
    secure: z.boolean().default(true),
    user: text.default(''),
    password: secret.default(''),
    folder: text.default('INBOX'),
    archive: text.default(''),
    insecure: z.boolean().default(false),
  }),
  roundtrip: z.object({
    enabled: z.boolean().default(false),
    minutes: z.number().int().min(5).max(1440).default(30),
    smtpHost: text.default(''),
    smtpPort: port.default(587),
    smtpSecure: z.boolean().default(false),
    smtpUser: text.default(''),
    smtpPassword: secret.default(''),
    from: text.default(''),
    to: text.default(''),
    imapHost: text.default(''),
    imapPort: port.default(993),
    imapSecure: z.boolean().default(true),
    imapUser: text.default(''),
    imapPassword: secret.default(''),
    insecure: z.boolean().default(false),
  }),
  privacy: z.object({
    keepSubjects: z.boolean().default(true),
    keepLogs: z.boolean().default(true),
    messageDays: z.number().int().min(1).max(365).default(30),
    rejectDays: z.number().int().min(1).max(365).default(14),
    logDays: z.number().int().min(1).max(90).default(7),
    statDays: z.number().int().min(30).max(1825).default(400),
  }),
  digest: z.object({ enabled: z.boolean().default(false), hour: z.number().int().min(0).max(23).default(8) }),
} satisfies Record<SettingsGroup, z.ZodObject>

export type Settings = { [K in SettingsGroup]: z.output<(typeof SHAPES)[K]> }

const SECRETS: { [K in SettingsGroup]?: string[] } = {
  mailcow: ['apiKey'],
  rspamd: ['password'],
  ses: ['secretAccessKey'],
  checks: ['spamhausKey'],
  reports: ['password'],
  roundtrip: ['smtpPassword', 'imapPassword'],
}

export class SettingsStore {
  readonly #db: Db
  readonly #vault: Vault
  readonly #emitter = new EventEmitter()
  #values: Settings

  constructor(db: Db, vault: Vault, config: Config) {
    this.#db = db
    this.#vault = vault
    this.#values = this.#load()
    this.#seed(config)
  }

  #load(): Settings {
    const rows = new Map(this.#db.all<{ key: string; value: string }>('SELECT key, value FROM settings').map((row) => [row.key, row.value]))
    const entries = Object.entries(SHAPES).map(([group, shape]) => {
      const raw = JSON.parse(rows.get(group) ?? '{}') as Record<string, unknown>
      for (const field of SECRETS[group as SettingsGroup] ?? []) {
        if (typeof raw[field] === 'string' && raw[field]) raw[field] = this.#vault.open(raw[field]) ?? ''
      }
      const parsed = shape.safeParse(raw)
      return [group, parsed.success ? parsed.data : shape.parse({})]
    })
    return Object.fromEntries(entries) as Settings
  }

  #seed(config: Config) {
    const { mailcow, rspamd, ses, general } = this.#values
    if (config.PUBLIC_URL && !general.publicUrl) this.update('general', { publicUrl: config.PUBLIC_URL })
    if (config.MAILCOW_URL && !mailcow.url) this.update('mailcow', { url: config.MAILCOW_URL, apiKey: config.MAILCOW_API_KEY ?? '' })
    else if (config.MAILCOW_API_KEY && !mailcow.apiKey && config.MAILCOW_URL === mailcow.url)
      this.update('mailcow', { apiKey: config.MAILCOW_API_KEY })
    if (config.RSPAMD_PASSWORD && !rspamd.password)
      this.update('rspamd', { url: config.RSPAMD_URL ?? '', password: config.RSPAMD_PASSWORD })
    if (config.SES_ACCESS_KEY_ID && config.SES_SECRET_ACCESS_KEY && !ses.accessKeyId) {
      this.update('ses', {
        enabled: true,
        region: config.SES_REGION ?? ses.region,
        accessKeyId: config.SES_ACCESS_KEY_ID,
        secretAccessKey: config.SES_SECRET_ACCESS_KEY,
      })
    }
    if (!this.#values.ses.hookPath) this.update('ses', { hookPath: `/hooks/ses/${randomToken(24)}` })
  }

  get<K extends SettingsGroup>(group: K): Settings[K] {
    return this.#values[group]
  }

  update<K extends SettingsGroup>(group: K, patch: Partial<Settings[K]>) {
    const shape = SHAPES[group]
    const next = shape.parse({ ...this.#values[group], ...patch }) as Settings[K]
    const stored: Record<string, unknown> = { ...next }
    for (const field of SECRETS[group] ?? []) {
      const value = stored[field]
      stored[field] = typeof value === 'string' && value ? this.#vault.seal(value) : ''
    }
    this.#db.run(
      'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
      [group, JSON.stringify(stored), Date.now()],
    )
    this.#values = { ...this.#values, [group]: next }
    this.#emitter.emit('change', group)
  }

  parsePatch<K extends SettingsGroup>(group: K, input: unknown): Partial<Settings[K]> {
    const patch = SHAPES[group].partial().parse(input) as Partial<Settings[K]>
    const given = new Set(Object.keys((input ?? {}) as object))
    return Object.fromEntries(Object.entries(patch).filter(([key]) => given.has(key))) as Partial<Settings[K]>
  }

  onChange(handler: (group: SettingsGroup) => void) {
    this.#emitter.on('change', handler)
  }

  public(): PublicSettings {
    const masked = Object.entries(this.#values).map(([group, values]) => {
      const copy: Record<string, unknown> = { ...values }
      for (const field of SECRETS[group as SettingsGroup] ?? []) copy[field] = { set: Boolean(copy[field]) }
      return [group, copy]
    })
    return Object.fromEntries(masked) as PublicSettings
  }
}

export function isSettingsGroup(value: string): value is SettingsGroup {
  return Object.hasOwn(SHAPES, value)
}
