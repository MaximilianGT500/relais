import type { Language } from './speech.ts'
import type { MailServerKind } from './types.ts'

export interface SecretState {
  set: boolean
}

export interface PublicSettings {
  general: { publicUrl: string; server: MailServerKind; language: Language }
  mailcow: { url: string; apiKey: SecretState; insecure: boolean; logInterval: number }
  stalwart: { url: string; user: string; password: SecretState; insecure: boolean; callback: string; key: SecretState }
  rspamd: { url: string; password: SecretState; insecure: boolean }
  checks: {
    hostname: string
    addresses: string[]
    domains: string[]
    resolvers: string[]
    selectors: Record<string, string[]>
    spamhausKey: SecretState
    blocklists: boolean
    probes: boolean
  }
  reports: {
    enabled: boolean
    host: string
    port: number
    secure: boolean
    user: string
    password: SecretState
    folder: string
    archive: string
    insecure: boolean
  }
  privacy: { keepSubjects: boolean; keepLogs: boolean; messageDays: number; rejectDays: number; logDays: number; statDays: number }
  digest: { enabled: boolean; hour: number }
  quiet: { enabled: boolean; from: number; to: number }
}

export type SettingsGroup = keyof PublicSettings
