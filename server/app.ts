import { readFileSync } from 'node:fs'
import { AlertEngine } from './alerts/engine.ts'
import { createApp } from './api/app.ts'
import { Accounts } from './api/auth.ts'
import type { Config } from './config.ts'
import type { Clients, Context } from './context.ts'
import { openDb } from './db/open.ts'
import { Cursors, Gauges, Snapshots } from './db/store.ts'
import { DnsService } from './dns/service.ts'
import { registerHousekeeping } from './housekeeping.ts'
import { Ledger } from './ingest/ledger.ts'
import { PostfixIngest } from './ingest/postfix.ts'
import { RspamdIngest } from './ingest/rspamd.ts'
import { ServiceIngest } from './ingest/services.ts'
import { StalwartIngest } from './ingest/stalwart.ts'
import { Bus } from './lib/bus.ts'
import { Vault } from './lib/crypto.ts'
import { setOwnLanguage } from './lib/speech.ts'
import { ownDomains } from './mail/directory.ts'
import { openMailServer, SERVER_SNAPSHOTS } from './mail/index.ts'
import { registerMailServer } from './mail/jobs.ts'
import { Fallbacks } from './roundtrips/fallbacks.ts'
import { Roundtrips, type RoundtripRunner } from './roundtrips/manager.ts'
import { SendingServices } from './services/manager.ts'
import { SettingsStore } from './settings.ts'
import { registerChecks } from './sources/jobs-checks.ts'
import { registerReports } from './sources/jobs-reports.ts'
import { registerRspamd } from './sources/jobs-rspamd.ts'
import { LiveNetwork, type NetworkTools } from './sources/network.ts'
import { runRoundtrip } from './sources/roundtrip.ts'
import { RspamdClient } from './sources/rspamd.ts'
import { Scheduler } from './sources/scheduler.ts'

export interface Relais {
  ctx: Context
  accounts: Accounts
  alerts: AlertEngine
  app: ReturnType<typeof createApp>
  start: () => void
  stop: () => Promise<void>
}

export const VERSION = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version

export interface Parts {
  network?: NetworkTools
  roundtrip?: RoundtripRunner
}

export async function createRelais(config: Config, options: Parts = {}): Promise<Relais> {
  const db = await openDb(config)
  const vault = new Vault(config.secret)
  const bus = new Bus()
  const settings = await SettingsStore.open(db, vault, config)
  setOwnLanguage(settings.get('general').language)
  const ledger = new Ledger(db, bus)
  const keepSubjects = () => settings.get('privacy').keepSubjects
  let network = options.network ?? new LiveNetwork(settings.get('checks').resolvers)

  const connect = (): Clients => {
    const mail = openMailServer(settings)
    return { mail, rspamd: new RspamdClient(settings.get('rspamd'), settings.get('mailcow'), mail) }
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
      expects: (type) => services.expects(type),
      keepLogs: () => settings.get('privacy').keepLogs,
    }),
    rspamd: new RspamdIngest(ledger, { keepSubjects }),
    stalwart: new StalwartIngest(ledger, {
      expects: (type) => services.expects(type),
      isLocal: (domain) => domain !== null && ownDomains(ctx).includes(domain),
      keepLogs: () => settings.get('privacy').keepLogs,
    }),
    sending: new ServiceIngest(ledger, { keepSubjects }),
    scheduler: new Scheduler(bus),
    get network() {
      return network
    },
    get dns() {
      return dns
    },
    get services() {
      return services
    },
    get roundtrips() {
      return roundtrips
    },
    get fallbacks() {
      return fallbacks
    },
    clients: () => clients,
  }
  const dns: DnsService = new DnsService(ctx)
  const services: SendingServices = new SendingServices(ctx)
  const roundtrips: Roundtrips = new Roundtrips(ctx, options.roundtrip ?? runRoundtrip)
  const fallbacks: Fallbacks = new Fallbacks(ctx)

  registerMailServer(ctx)
  registerRspamd(ctx)
  registerChecks(ctx)
  registerReports(ctx)
  registerHousekeeping(ctx)
  const alerts = new AlertEngine(ctx)
  alerts.register()
  await Promise.all([ctx.snapshots.load(), ctx.cursors.load(), dns.load(), alerts.install()])
  await services.load()
  await roundtrips.load()
  await fallbacks.load()
  const accounts = await Accounts.open(ctx)

  settings.onChange((group) => {
    if (group === 'general') setOwnLanguage(settings.get('general').language)
    if (['general', 'mailcow', 'stalwart', 'rspamd'].includes(group)) {
      const before = clients.mail.kind
      clients = connect()
      if (clients.mail.kind !== before) {
        for (const key of SERVER_SNAPSHOTS) void ctx.snapshots.remove(key)
        void fallbacks.load()
      }
    }
    if (group === 'checks' && !options.network) network = new LiveNetwork(settings.get('checks').resolvers)
    if (['general', 'mailcow', 'stalwart'].includes(group))
      for (const target of ['server', 'rspamd', 'services', 'dns'] as const) ctx.scheduler.refresh(target)
    if (group === 'rspamd') ctx.scheduler.refresh('rspamd')
    if (group === 'checks') for (const target of ['services', 'dns'] as const) ctx.scheduler.refresh(target)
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
      services.close()
      await db.close()
    },
  }
}
