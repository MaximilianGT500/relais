import type { ProbeResult, QueueItem, SesAccount } from '../../shared/types.ts'
import type { Context } from '../context.ts'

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

export function prometheus(ctx: Context): string {
  const { db, snapshots } = ctx
  const since = Date.now() - 86_400_000
  const deliveries = db.all<{ direction: string; status: string; provider: string; n: number }>(
    "SELECT direction, status, provider, sum(n) AS n FROM stats WHERE ts >= ? AND direction <> 'system' GROUP BY 1, 2, 3 HAVING n > 0",
    [since],
  )
  const scans = db.all<{ action: string; n: number }>('SELECT action, sum(n) AS n FROM scan_stats WHERE ts >= ? GROUP BY action', [since])
  const queue = snapshots.data<QueueItem[]>('queue')
  const probes = snapshots.data<ProbeResult[]>('probes') ?? []
  const account = snapshots.data<SesAccount>('ses.account')
  const incidents = db.all<{ severity: string; n: number }>(
    'SELECT severity, count(*) AS n FROM incidents WHERE resolved_at IS NULL GROUP BY severity',
  )
  const open = (severity: string) => incidents.find((row) => row.severity === severity)?.n ?? 0
  return [
    family(
      'relais_deliveries_24h',
      'Zustellungen der letzten 24 Stunden',
      deliveries.map((row) => [{ direction: row.direction, status: row.status, provider: row.provider }, row.n]),
    ),
    family(
      'relais_scans_24h',
      'Rspamd-Pruefungen der letzten 24 Stunden',
      scans.map((row) => [{ action: row.action }, row.n]),
    ),
    family('relais_queue_messages', 'Nachrichten in der Warteschlange', queue ? [[{}, queue.length]] : []),
    family(
      'relais_queue_oldest_seconds',
      'Alter der aeltesten Nachricht',
      queue ? [[{}, queue[0] ? Math.round((Date.now() - queue[0].at) / 1000) : 0]] : [],
    ),
    family(
      'relais_service_up',
      'Dienst antwortet',
      probes.map((probe) => [{ service: probe.id, port: String(probe.port) }, probe.ok ? 1 : 0]),
    ),
    family(
      'relais_certificate_expiry_seconds',
      'Restlaufzeit des Zertifikats',
      probes.flatMap((probe): Sample[] =>
        probe.tls ? [[{ service: probe.id }, Math.round((probe.tls.certificate.validTo - Date.now()) / 1000)]] : [],
      ),
    ),
    family('relais_ses_sent_24h', 'Ueber SES gesendet', account ? [[{}, account.sent24h]] : []),
    family('relais_ses_quota_24h', 'SES-Kontingent', account ? [[{}, account.max24h]] : []),
    family('relais_ses_bounce_ratio', 'SES-Bounce-Rate', account?.bounceRate != null ? [[{}, account.bounceRate]] : []),
    family('relais_ses_complaint_ratio', 'SES-Beschwerderate', account?.complaintRate != null ? [[{}, account.complaintRate]] : []),
    family(
      'relais_incidents_open',
      'Offene Vorfaelle',
      (['critical', 'warning', 'info'] as const).map((severity) => [{ severity }, open(severity)]),
    ),
    family(
      'relais_source_up',
      'Datenquelle liefert Daten',
      ctx.scheduler
        .status()
        .filter((source) => source.enabled)
        .map((source) => [{ source: source.id }, source.ok ? 1 : 0]),
    ),
  ]
    .filter(Boolean)
    .join('\n')
}
