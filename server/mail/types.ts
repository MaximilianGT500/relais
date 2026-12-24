import type {
  BanInfo,
  ContainerInfo,
  HostInfo,
  MailAlias,
  Mailbox,
  MailDomain,
  MailFeature,
  MailProtocol,
  MailRoute,
  MailServerKind,
  QuarantineItem,
  QueueItem,
} from '../../shared/types.ts'

export type QueueAction = 'deliver' | 'hold' | 'unhold' | 'delete' | 'flush'
export type QuarantineAction = 'release' | 'learnham' | 'learnspam' | 'delete'

export interface MailboxDraft {
  name: string
  active: boolean
  quota: number
  password: string
  protocols: MailProtocol[]
  webmail: boolean
  forceTlsIn: boolean
  forceTlsOut: boolean
  forcePassword: boolean
  route: number
  limit: { value: number; frame: string } | null
}

export interface AliasDraft {
  address: string
  goto: string[]
  target: MailAlias['target']
  active: boolean
  senderAllowed: boolean
  comment: string
}

export interface RouteDraft {
  host: string
  port: number
  user: string
  password: string
}

export interface PasswordPolicy {
  length: number
  letters: boolean
  numbers: boolean
  mixedCase: boolean
  special: boolean
}

export interface RouteTest {
  ok: boolean
  cause: string | null
  answer: string
  dialog: string[]
}

export interface MailServer {
  readonly kind: MailServerKind
  readonly title: string
  readonly features: readonly MailFeature[]
  readonly configured: boolean
  retry: () => void
  version: () => Promise<string | null>
  writable: () => Promise<boolean>
  passwordPolicy: () => Promise<PasswordPolicy | null>
  domains: () => Promise<MailDomain[]>
  mailboxes: () => Promise<Mailbox[]>
  aliases: () => Promise<MailAlias[]>
  routes: () => Promise<MailRoute[]>
  queue: () => Promise<QueueItem[]>
  queueAction: (action: QueueAction, ids: string[]) => Promise<void>
  bans: () => Promise<BanInfo>
  unban: (network: string) => Promise<void>
  addMailbox: (address: string, draft: MailboxDraft) => Promise<void>
  editMailbox: (address: string, draft: Partial<MailboxDraft>) => Promise<void>
  deleteMailbox: (address: string) => Promise<void>
  addAlias: (draft: AliasDraft) => Promise<void>
  editAlias: (id: number, draft: AliasDraft) => Promise<void>
  deleteAlias: (id: number) => Promise<void>
  addRoute: (draft: RouteDraft) => Promise<number | null>
  editRoute: (id: number, draft: Partial<RouteDraft> & { active?: boolean }) => Promise<void>
  deleteRoute: (id: number) => Promise<void>
  assignDomain: (domain: string, route: number) => Promise<void>
  assignMailboxes: (addresses: string[], route: number) => Promise<void>
  createDkim: (domain: string, before: string | null) => Promise<string>
  quarantine?: () => Promise<QuarantineItem[]>
  quarantineAction?: (action: QuarantineAction, ids: number[]) => Promise<void>
  testRoute?: (id: number, from: string, to: string) => Promise<RouteTest>
  setMtaSts?: (domain: string, host: string, mode: 'testing' | 'enforce') => Promise<void>
  host?: () => Promise<HostInfo>
  containers?: () => Promise<ContainerInfo[]>
}
