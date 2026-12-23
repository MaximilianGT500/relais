import { readFileSync } from 'node:fs'
import { AlertEngine } from './alerts/engine.ts'
import { createApp } from './api/app.ts'
import { Accounts } from './api/auth.ts'
import type { Config } from './config.ts'
import type { Clients, Context } from './context.ts'
import { Db } from './db/index.ts'
import { Cursors, Gauges, Snapshots } from './db/store.ts'
import { DnsService } from './dns/service.ts'
import { registerHousekeeping } from './housekeeping.ts'
import { Ledger } from './ingest/ledger.ts'
import { PostfixIngest } from './ingest/postfix.ts'
import { RspamdIngest } from './ingest/rspamd.ts'
import { SesIngest } from './ingest/ses.ts'
import { Bus } from './lib/bus.ts'
import { Vault } from './lib/crypto.ts'
import { SettingsStore } from './settings.ts'
import { registerChecks } from './sources/jobs-checks.ts'
import { registerMailcow } from './sources/jobs-mailcow.ts'
import { registerReports } from './sources/jobs-reports.ts'
import { registerRspamd } from './sources/jobs-rspamd.ts'
import { expectsSesEvents, registerSes } from './sources/jobs-ses.ts'
import { MailcowClient } from './sources/mailcow.ts'
import { LiveNetwork, type NetworkTools } from './sources/network.ts'
import { registerRoundtrip } from './sources/roundtrip.ts'
import { RspamdClient } from './sources/rspamd.ts'
import { Scheduler } from './sources/scheduler.ts'
import { SesClients } from './sources/ses.ts'

export interface Relais {
  ctx: Context
  accounts: Accounts
  alerts: AlertEngine
  app: ReturnType<typeof createApp>
  start: () => void
  stop: () => Promise<void>
}

export const VERSION = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version

export function createRelais(config: Config, options: { network?: NetworkTools } = {}): Relais {
  const db = new Db(config.databasePath)
  const vault = new Vault(config.secret)
  const bus = new Bus()
  const settings = new SettingsStore(db, vault, config)
  const ledger = new Ledger(db, bus)
  const keepSubjects = () => settings.get('privacy').keepSubjects
  let network = options.network ?? new LiveNetwork(settings.get('checks').resolvers)

  const connect = (): Clients => {
    const mailcow = new MailcowClient(settings.get('mailcow'))
    return {
      mailcow,
      rspamd: new RspamdClient(settings.get('rspamd'), settings.get('mailcow'), mailcow),
      ses: new SesClients(settings.get('ses')),
    }
  }
  let clients = connect()

  const ctx: Context = {
    config,
    db,
    vault,
    bus,
    settings,
    snapshots: new Snapshots(db, bus),
    gauges: new Gauges(db),
    cursors: new Cursors(db),
    ledger,
    postfix: new PostfixIngest(ledger, {
      expectSesEvents: () => expectsSesEvents({ settings }),
      keepLogs: () => settings.get('privacy').keepLogs,
    }),
    rspamd: new RspamdIngest(ledger, { keepSubjects }),
    ses: new SesIngest(ledger, { keepSubjects }),
    scheduler: new Scheduler(bus),
    get network() {
      return network
    },
    get dns() {
      return dns
    },
    clients: () => clients,
  }
  const dns: DnsService = new DnsService(ctx)

  registerMailcow(ctx)
  registerRspamd(ctx)
  registerSes(ctx)
  registerChecks(ctx)
  registerRoundtrip(ctx)
  registerReports(ctx)
  registerHousekeeping(ctx)
  const alerts = new AlertEngine(ctx)
  alerts.register()
  const accounts = new Accounts(ctx)

  settings.onChange((group) => {
    if (group === 'mailcow' || group === 'rspamd' || group === 'ses') {
      const before = clients
      clients = connect()
      before.ses.close()
    }
    if (group === 'checks' && !options.network) network = new LiveNetwork(settings.get('checks').resolvers)
    if (group === 'mailcow') for (const target of ['mailcow', 'rspamd', 'services', 'dns'] as const) ctx.scheduler.refresh(target)
    if (group === 'rspamd') ctx.scheduler.refresh('rspamd')
    if (group === 'ses') ctx.scheduler.refresh('ses')
    if (group === 'checks') for (const target of ['services', 'dns'] as const) ctx.scheduler.refresh(target)
    if (group === 'roundtrip') ctx.scheduler.refresh('services')
    if (group === 'reports') ctx.scheduler.refresh('reports')
  })

  return {
    ctx,
    accounts,
    alerts,
    app: createApp(ctx, accounts, alerts, VERSION),
    start: () => ctx.scheduler.start(),
    stop: async () => {
      await ctx.scheduler.stop()
      clients.ses.close()
      db.close()
    },
  }
}
