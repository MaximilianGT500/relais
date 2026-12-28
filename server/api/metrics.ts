import type { ProbeResult, QueueItem, ServiceAccount } from '../../shared/types.ts'
import { isSlow } from '../../shared/roundtrips.ts'
import type { Context } from '../context.ts'
import { routesSnapshot } from '../mail/directory.ts'

type Sample = [labels: Record<string, string>, value: number]

const quote = (value: string) => value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', '\\n')

function family(name: string, help: string, samples: Sample[], type = 'gauge'): string {
  if (samples.length === 0) return ''
  const lines = samples.map(([labels, value]) => {
    const pairs = Object.entries(labels).map(([key, label]) => `${key}="${quote(label)}"`)
    return `${name}${pairs.length > 0 ? `{${pairs.join(',')}}` : ''} ${value}`
  })
  return [`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`, ...lines, ''].join('\n')
}

export async function prometheus(ctx: Context): Promise<string> {
  const { db, snapshots } = ctx
  const since = Date.now() - 86_400_000
  const deliveries = await db.all<{ direction: string; status: string; provider: string; n: number }>(
    "SELECT direction, status, provider, sum(n) AS n FROM stats WHERE ts >= ? AND direction <> 'system' GROUP BY 1, 2, 3 HAVING sum(n) > 0",
    [since],
  )
  const scans = await db.all<{ action: string; n: number }>('SELECT action, sum(n) AS n FROM scan_stats WHERE ts >= ? GROUP BY action', [
    since,
  ])
  const queue = snapshots.data<QueueItem[]>('queue')
  const probes = (snapshots.data<ProbeResult[]>('probes') ?? []).filter((probe) => probe.offered !== false)
  const accounts = ctx.services.active().flatMap((service) => {
    const account = snapshots.data<ServiceAccount>(ctx.services.key(service.id, 'account'))
    return account ? [{ labels: { service: service.name, type: service.type }, account }] : []
  })
  const sending = (value: (account: ServiceAccount) => number | null | undefined): Sample[] =>
    accounts.flatMap(({ labels, account }): Sample[] => {
      const found = value(account)
      return found === null || found === undefined ? [] : [[labels, found]]
    })
  const incidents = await db.all<{ severity: string; n: number }>(
    'SELECT severity, count(*) AS n FROM incidents WHERE resolved_at IS NULL GROUP BY severity',
  )
  const hostOf = (id: number) => routesSnapshot(ctx).find((route) => route.id === id)?.host ?? 'direct'
  const tests = ctx.roundtrips.all().flatMap(({ id, name, enabled, config }) => {
    const last = ctx.roundtrips.runs(id)[0]
    return enabled && last ? [{ labels: { id: String(id), name }, last, slow: isSlow(last, config.seconds) }] : []
  })
  const open = (severity: string) => incidents.find((row) => row.severity === severity)?.n ?? 0
  return [
    family(
      'relais_deliveries_24h',
      'Deliveries in the last 24 hours',
      deliveries.map((row) => [{ direction: row.direction, status: row.status, provider: row.provider }, row.n]),
    ),
    family(
      'relais_scans_24h',
      'Messages scanned by Rspamd in the last 24 hours',
      scans.map((row) => [{ action: row.action }, row.n]),
    ),
    family('relais_queue_messages', 'Messages in the mail queue', queue ? [[{}, queue.length]] : []),
    family(
      'relais_queue_oldest_seconds',
      'Age of the oldest queued message in seconds',
      queue ? [[{}, queue[0] ? Math.round((Date.now() - queue[0].at) / 1000) : 0]] : [],
    ),
    family(
      'relais_service_up',
      'Service answers on its port, 1 or 0',
      probes.map((probe) => [{ service: probe.id, port: String(probe.port) }, probe.ok ? 1 : 0]),
    ),
    family(
      'relais_certificate_expiry_seconds',
      'Seconds until the TLS certificate expires',
      probes.flatMap((probe): Sample[] =>
        probe.tls ? [[{ service: probe.id }, Math.round((probe.tls.certificate.validTo - Date.now()) / 1000)]] : [],
      ),
    ),
    family(
      'relais_sending_used',
      'Quota used per sending service',
      sending((account) => account.quota?.used),
    ),
    family(
      'relais_sending_quota',
      'Quota per sending service',
      sending((account) => account.quota?.limit),
    ),
    family(
      'relais_sending_bounce_ratio',
      'Bounce rate reported by the sending service',
      sending((account) => account.bounceRate),
    ),
    family(
      'relais_sending_complaint_ratio',
      'Complaint rate reported by the sending service',
      sending((account) => account.complaintRate),
    ),
    family(
      'relais_roundtrip_up',
      'Last test message arrived in time, 1 or 0',
      tests.map(({ labels, last, slow }) => [labels, last.ok && !slow ? 1 : 0]),
    ),
    family(
      'relais_roundtrip_seconds',
      'Time the last test message took to arrive in seconds',
      tests.flatMap(({ labels, last }): Sample[] => (last.deliverMs === null ? [] : [[labels, last.deliverMs / 1000]])),
    ),
    family(
      'relais_roundtrip_spam',
      'Last test message landed in the spam folder, 1 or 0',
      tests.map(({ labels, last }) => [labels, last.spam ? 1 : 0]),
    ),
    family(
      'relais_route_fallback',
      'Sending route is replaced by its fallback, 1 or 0',
      ctx.fallbacks.known().map(({ route, item }) => [{ route: route.host, target: hostOf(item.target) }, item.move ? 1 : 0]),
    ),
    family(
      'relais_incidents_open',
      'Open incidents',
      (['critical', 'warning', 'info'] as const).map((severity) => [{ severity }, open(severity)]),
    ),
    family(
      'relais_source_up',
      'Data source delivers data, 1 or 0',
      ctx.scheduler
        .status()
        .filter((source) => source.enabled)
        .map((source) => [{ source: source.id }, source.ok ? 1 : 0]),
    ),
  ]
    .filter(Boolean)
    .join('\n')
}
