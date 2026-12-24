import { m } from '../../shared/speech.ts'
import type { Context } from '../context.ts'
import { shortHash } from '../lib/crypto.ts'
import { classifyFailure } from '../parsers/failure.ts'
import { detectProvider } from '../parsers/provider.ts'
import type { ParsedReport, ReturnedMail } from '../parsers/reports.ts'
import { domainOf, type DeliveryRow } from './ledger.ts'

export async function storeReport(ctx: Context, parsed: ParsedReport): Promise<boolean> {
  return parsed.kind === 'dmarc' ? storeDmarc(ctx, parsed.report) : storeTls(ctx, parsed.report)
}

async function hostsOf(ctx: Context, ips: string[]): Promise<Map<string, string | null>> {
  const hosts = new Map<string, string | null>()
  const pending = [...ips]
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (let ip = pending.pop(); ip; ip = pending.pop()) {
        hosts.set(
          ip,
          await ctx.network.lookup('PTR', ip).then(
            (names) => names[0]?.toLowerCase().replace(/\.$/, '') ?? null,
            () => null,
          ),
        )
      }
    }),
  )
  return hosts
}

const NAMED = 'reports.named'

export async function nameSenders(ctx: Context): Promise<void> {
  if (ctx.cursors.get<boolean>(NAMED)) return
  const rows = await ctx.db.all<{ ip: string }>('SELECT ip FROM dmarc_rows WHERE host IS NULL GROUP BY ip ORDER BY max(id) DESC LIMIT 2000')
  const hosts = await hostsOf(
    ctx,
    rows.map((row) => row.ip),
  )
  for (const [ip, host] of hosts) if (host) await ctx.db.run('UPDATE dmarc_rows SET host = ? WHERE ip = ? AND host IS NULL', [host, ip])
  if (rows.length === 0 || [...hosts.values()].some(Boolean)) await ctx.cursors.set(NAMED, true)
}

async function storeDmarc(ctx: Context, report: Extract<ParsedReport, { kind: 'dmarc' }>['report']): Promise<boolean> {
  const hash = shortHash([report.org, report.reportId, report.domain, report.begin, report.end].join('|'))
  if (await ctx.db.get('SELECT 1 FROM dmarc_reports WHERE hash = ?', [hash])) return false
  const hosts = await hostsOf(ctx, [...new Set(report.rows.map((row) => row.ip))].slice(0, 400))
  await ctx.db.tx(async () => {
    const id = await ctx.db.insert('dmarc_reports', {
      hash,
      org: report.org,
      report_id: report.reportId,
      domain: report.domain,
      begin_at: report.begin,
      end_at: report.end,
      policy: JSON.stringify(report.policy),
      received_at: Date.now(),
    })
    await ctx.db.insertMany(
      'dmarc_rows',
      [
        'report',
        'ip',
        'n',
        'disposition',
        'dkim',
        'spf',
        'header_from',
        'envelope_from',
        'dkim_domain',
        'dkim_selector',
        'spf_domain',
        'host',
      ],
      report.rows.map((row) => [
        id,
        row.ip,
        row.count,
        row.disposition,
        row.dkim,
        row.spf,
        row.headerFrom,
        row.envelopeFrom,
        row.dkimDomain,
        row.dkimSelector,
        row.spfDomain,
        hosts.get(row.ip) ?? null,
      ]),
    )
  })
  return true
}

async function storeTls(ctx: Context, report: Extract<ParsedReport, { kind: 'tls' }>['report']): Promise<boolean> {
  let added = false
  await ctx.db.tx(async () => {
    for (const policy of report.policies) {
      const hash = shortHash([report.org, report.reportId, policy.domain, policy.type].join('|'))
      const stored = await ctx.db.run(
        `INSERT INTO tls_reports (hash, org, report_id, domain, begin_at, end_at, policy_type, success, failure, failures, received_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (hash) DO NOTHING`,
        [
          hash,
          report.org,
          report.reportId,
          policy.domain,
          report.begin,
          report.end,
          policy.type,
          policy.success,
          policy.failure,
          JSON.stringify(policy.failures),
          Date.now(),
        ],
      )
      if (stored > 0) added = true
    }
  })
  return added
}

export async function applyReturned(ctx: Context, mail: ReturnedMail): Promise<boolean> {
  const { ledger, db } = ctx
  if (!mail.messageId || !mail.rcpt) return false
  return ledger.batch(async () => {
    const row = await db.get<DeliveryRow>(
      `SELECT d.* FROM deliveries d JOIN messages m ON m.id = d.message
       WHERE m.message_id = ? AND (d.rcpt = ? OR d.orig_to = ?) AND d.direction IN ('out', 'forward') ORDER BY d.id DESC LIMIT 1`,
      [mail.messageId, mail.rcpt, mail.rcpt],
    )
    if (!row) return false
    const at = Math.min(Math.max(mail.at ?? Date.now(), row.first_at), Date.now())
    if (mail.kind === 'complaint') {
      if (row.complaint_at !== null) return false
      await ledger.patchDelivery(row, { complaint_at: at })
      await ledger.addEvent(row.message, row.id, at, 'complaint', mail.diagnostic, { via: 'mailbox', remote: mail.remote })
      return true
    }
    if (mail.kind === 'delay' || row.status === 'bounced' || row.status === 'expired') return false
    const text = mail.diagnostic ?? mail.status ?? m`Unzustellbar`
    const failure = classifyFailure({ text, dsn: mail.status })
    await ledger.patchDelivery(row, {
      status: 'bounced',
      dsn: failure.dsn,
      code: failure.code,
      response: text,
      category: failure.category,
      kind: failure.kind,
      provider: mail.remote ? detectProvider(mail.remote, domainOf(row.rcpt)) : row.provider,
      last_at: at,
    })
    await ledger.addEvent(row.message, row.id, at, 'bounced', text, { via: 'mailbox', remote: mail.remote, category: failure.category })
    await ledger.settle(row.message, at)
    return true
  })
}
