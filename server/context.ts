import type { Config } from './config.ts'
import type { Db } from './db/index.ts'
import type { Cursors, Gauges, Snapshots } from './db/store.ts'
import type { DnsService } from './dns/service.ts'
import type { Ledger } from './ingest/ledger.ts'
import type { PostfixIngest } from './ingest/postfix.ts'
import type { RspamdIngest } from './ingest/rspamd.ts'
import type { SesIngest } from './ingest/ses.ts'
import type { Bus } from './lib/bus.ts'
import type { Vault } from './lib/crypto.ts'
import type { SettingsStore } from './settings.ts'
import type { MailcowClient } from './sources/mailcow.ts'
import type { NetworkTools } from './sources/network.ts'
import type { RspamdClient } from './sources/rspamd.ts'
import type { Scheduler } from './sources/scheduler.ts'
import type { SesClients } from './sources/ses.ts'

export interface Clients {
  mailcow: MailcowClient
  rspamd: RspamdClient
  ses: SesClients
}

export interface Context {
  config: Config
  db: Db
  vault: Vault
  bus: Bus
  settings: SettingsStore
  snapshots: Snapshots
  gauges: Gauges
  cursors: Cursors
  ledger: Ledger
  postfix: PostfixIngest
  rspamd: RspamdIngest
  ses: SesIngest
  scheduler: Scheduler
  network: NetworkTools
  dns: DnsService
  clients: () => Clients
}
