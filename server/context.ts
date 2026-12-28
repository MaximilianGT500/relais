import type { Config } from './config.ts'
import type { Db } from './db/index.ts'
import type { Cursors, Gauges, Snapshots } from './db/store.ts'
import type { DnsService } from './dns/service.ts'
import type { Ledger } from './ingest/ledger.ts'
import type { PostfixIngest } from './ingest/postfix.ts'
import type { RspamdIngest } from './ingest/rspamd.ts'
import type { ServiceIngest } from './ingest/services.ts'
import type { StalwartIngest } from './ingest/stalwart.ts'
import type { Bus } from './lib/bus.ts'
import type { Vault } from './lib/crypto.ts'
import type { MailServer } from './mail/types.ts'
import type { Fallbacks } from './roundtrips/fallbacks.ts'
import type { Roundtrips } from './roundtrips/manager.ts'
import type { SendingServices } from './services/manager.ts'
import type { SettingsStore } from './settings.ts'
import type { NetworkTools } from './sources/network.ts'
import type { RspamdClient } from './sources/rspamd.ts'
import type { Scheduler } from './sources/scheduler.ts'

export interface Clients {
  mail: MailServer
  rspamd: RspamdClient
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
  stalwart: StalwartIngest
  sending: ServiceIngest
  services: SendingServices
  roundtrips: Roundtrips
  fallbacks: Fallbacks
  scheduler: Scheduler
  network: NetworkTools
  dns: DnsService
  clients: () => Clients
}
