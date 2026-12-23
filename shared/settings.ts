export interface SecretState {
  set: boolean
}

export interface PublicSettings {
  general: { publicUrl: string }
  mailcow: { url: string; apiKey: SecretState; insecure: boolean; logInterval: number }
  rspamd: { url: string; password: SecretState; insecure: boolean }
  ses: {
    enabled: boolean
    region: string
    accessKeyId: string
    secretAccessKey: SecretState
    endpoint: string
    events: 'none' | 'webhook' | 'queue'
    topics: string[]
    queueUrl: string
    hookPath: string
  }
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
  roundtrip: {
    enabled: boolean
    minutes: number
    smtpHost: string
    smtpPort: number
    smtpSecure: boolean
    smtpUser: string
    smtpPassword: SecretState
    from: string
    to: string
    imapHost: string
    imapPort: number
    imapSecure: boolean
    imapUser: string
    imapPassword: SecretState
    insecure: boolean
  }
  privacy: { keepSubjects: boolean; keepLogs: boolean; messageDays: number; rejectDays: number; logDays: number; statDays: number }
  digest: { enabled: boolean; hour: number }
}

export type SettingsGroup = keyof PublicSettings
