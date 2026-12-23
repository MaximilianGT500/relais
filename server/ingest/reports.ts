import type { Context } from '../context.ts'
import { shortHash } from '../lib/crypto.ts'
import { classifyFailure } from '../parsers/failure.ts'
import { detectProvider } from '../parsers/provider.ts'
import type { ParsedReport, ReturnedMail } from '../parsers/reports.ts'
import { domainOf, type DeliveryRow } from './ledger.ts'

export async function storeReport(ctx: Context, parsed: ParsedReport): Promise<boolean> {
  return parsed.kind === 'dmarc' ? storeDmarc(ctx, parsed.report) : storeTls(ctx, parsed.report)
}

async function storeDmarc(ctx: Context, report: Extract<ParsedReport, { kind: 'dmarc' }>['report']): Promise<boolean> {
  const hash = shortHash([report.org, report.reportId, report.domain, report.begin, report.end].join('|'))
  if (ctx.db.get('SELECT 1 FROM dmarc_reports WHERE hash = ?', [hash])) return false
  const hosts = new Map<string, string | null>()
  const pending = [...new Set(report.rows.map((row) => row.ip))].slice(0, 400)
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
  ctx.db.tx(() => {
    const { id } = ctx.db.run(
      'INSERT INTO dmarc_reports (hash, org, report_id, domain, begin_at, end_at, policy, received_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [hash, report.org, report.reportId, report.domain, report.begin, report.end, JSON.stringify(report.policy), Date.now()],
    )
    for (const row of report.rows) {
      ctx.db.run(
        `INSERT INTO dmarc_rows (report, ip, n, disposition, dkim, spf, header_from, envelope_from, dkim_domain, dkim_selector, spf_domain, host)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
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
        ],
      )
    }
  })
  return true
}

function storeTls(ctx: Context, report: Extract<ParsedReport, { kind: 'tls' }>['report']): boolean {
  let added = false
  ctx.db.tx(() => {
    for (const policy of report.policies) {
      const hash = shortHash([report.org, report.reportId, policy.domain, policy.type].join('|'))
      const result = ctx.db.run(
        `INSERT OR IGNORE INTO tls_reports (hash, org, report_id, domain, begin_at, end_at, policy_type, success, failure, failures, received_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      added ||= result.changes > 0
    }
  })
  return added
}

export function applyReturned(ctx: Context, mail: ReturnedMail): boolean {
  const { ledger, db } = ctx
  if (!mail.messageId || !mail.rcpt) return false
  return ledger.batch(() => {
    const row = db.get<DeliveryRow>(
      `SELECT d.* FROM deliveries d JOIN messages m ON m.id = d.message
       WHERE m.message_id = ? AND (d.rcpt = ? OR d.orig_to = ?) AND d.direction IN ('out', 'forward') ORDER BY d.id DESC LIMIT 1`,
      [mail.messageId, mail.rcpt, mail.rcpt],
    )
    if (!row) return false
    const at = Math.min(Math.max(mail.at ?? Date.now(), row.first_at), Date.now())
    if (mail.kind === 'complaint') {
      if (row.complaint_at !== null) return false
      ledger.patchDelivery(row, { complaint_at: at })
      ledger.addEvent(row.message, row.id, at, 'complaint', mail.diagnostic, { via: 'mailbox', remote: mail.remote })
      return true
    }
    if (mail.kind === 'delay' || row.status === 'bounced' || row.status === 'expired') return false
    const text = mail.diagnostic ?? mail.status ?? 'Unzustellbar'
    const failure = classifyFailure({ text, dsn: mail.status })
    ledger.patchDelivery(row, {
      status: 'bounced',
      dsn: failure.dsn,
      code: failure.code,
      response: text,
      category: failure.category,
      kind: failure.kind,
      provider: mail.remote ? detectProvider(mail.remote, domainOf(row.rcpt)) : row.provider,
      last_at: at,
    })
    ledger.addEvent(row.message, row.id, at, 'bounced', text, { via: 'mailbox', remote: mail.remote, category: failure.category })
    ledger.settle(row.message, at)
    return true
  })
}
