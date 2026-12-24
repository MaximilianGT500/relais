import { gunzipSync } from 'node:zlib'
import { XMLParser } from 'fast-xml-parser'
import { unzipSync } from 'fflate'
import { m } from '../../shared/speech.ts'
import { Problem } from '../../shared/problem.ts'

export interface DmarcReport {
  org: string
  reportId: string
  domain: string
  begin: number
  end: number
  policy: { p: string; sp: string; adkim: string; aspf: string; pct: string }
  rows: {
    ip: string
    count: number
    disposition: string
    dkim: string
    spf: string
    headerFrom: string
    envelopeFrom: string
    dkimDomain: string | null
    dkimSelector: string | null
    spfDomain: string | null
  }[]
}

export interface TlsReport {
  org: string
  reportId: string
  begin: number
  end: number
  policies: {
    domain: string
    type: string
    success: number
    failure: number
    failures: { type: string; count: number; host: string | null }[]
  }[]
}

export type ParsedReport = { kind: 'dmarc'; report: DmarcReport } | { kind: 'tls'; report: TlsReport }

type Node = Record<string, unknown>

const MAX_EXPANDED = 40 * 1024 * 1024
const xml = new XMLParser({ ignoreAttributes: true, parseTagValue: false, trimValues: true, removeNSPrefix: true, processEntities: true })

const list = (value: unknown): Node[] =>
  (Array.isArray(value) ? value : value === undefined || value === null || value === '' ? [] : [value]) as Node[]
const node = (value: unknown): Node => ((Array.isArray(value) ? value[0] : value) as Node) ?? {}
const text = (value: unknown) => (value === undefined || value === null || typeof value === 'object' ? '' : String(value))
const lower = (value: unknown) => text(value).toLowerCase().replace(/\.$/, '')

export function parseDmarc(source: string): DmarcReport {
  const root = (xml.parse(source) as Node).feedback
  if (!root) throw new Problem(m`Kein DMARC-Bericht`)
  const feedback = node(root)
  const meta = node(feedback.report_metadata)
  const range = node(meta.date_range)
  const policy = node(feedback.policy_published)
  const domain = lower(policy.domain)
  if (!domain) throw new Problem(m`DMARC-Bericht ohne Domain`)
  return {
    org: text(meta.org_name) || m`Unbekannt`,
    reportId: text(meta.report_id),
    domain,
    begin: Number(range.begin) * 1000 || 0,
    end: Number(range.end) * 1000 || 0,
    policy: { p: lower(policy.p), sp: lower(policy.sp), adkim: lower(policy.adkim), aspf: lower(policy.aspf), pct: text(policy.pct) },
    rows: list(feedback.record).map((record) => {
      const row = node(record.row)
      const evaluated = node(row.policy_evaluated)
      const ids = node(record.identifiers)
      const auth = node(record.auth_results)
      const signatures = list(auth.dkim)
      const signature = signatures.find((entry) => lower(entry.result) === 'pass') ?? signatures[0]
      const spf = list(auth.spf)[0]
      return {
        ip: text(row.source_ip),
        count: Math.max(0, Math.trunc(Number(row.count) || 0)),
        disposition: lower(evaluated.disposition) || 'none',
        dkim: lower(evaluated.dkim) || 'fail',
        spf: lower(evaluated.spf) || 'fail',
        headerFrom: lower(ids.header_from),
        envelopeFrom: lower(ids.envelope_from),
        dkimDomain: signature ? lower(signature.domain) || null : null,
        dkimSelector: signature ? lower(signature.selector) || null : null,
        spfDomain: spf ? lower(spf.domain) || null : null,
      }
    }),
  }
}

export function parseTlsReport(source: string): TlsReport {
  const body = JSON.parse(source) as Node
  const range = node(body['date-range'])
  const policies = list(body.policies)
  if (!body['report-id'] || policies.length === 0) throw new Problem(m`Kein TLS-Bericht`)
  return {
    org: text(body['organization-name']) || m`Unbekannt`,
    reportId: text(body['report-id']),
    begin: Date.parse(text(range['start-datetime'])) || 0,
    end: Date.parse(text(range['end-datetime'])) || 0,
    policies: policies.map((entry) => {
      const policy = node(entry.policy)
      const summary = node(entry.summary)
      return {
        domain: lower(policy['policy-domain']),
        type: lower(policy['policy-type']) || 'no-policy-found',
        success: Number(summary['total-successful-session-count']) || 0,
        failure: Number(summary['total-failure-session-count']) || 0,
        failures: list(entry['failure-details']).map((detail) => ({
          type: lower(detail['result-type']),
          count: Number(detail['failed-session-count']) || 0,
          host: text(detail['receiving-mx-hostname']) || null,
        })),
      }
    }),
  }
}

export function expand(name: string, bytes: Uint8Array): { name: string; text: string }[] {
  const decoder = new TextDecoder()
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    return [{ name: name.replace(/\.gz$/i, ''), text: gunzipSync(bytes, { maxOutputLength: MAX_EXPANDED }).toString('utf8') }]
  }
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    let total = 0
    const files = unzipSync(bytes, {
      filter: (file) => {
        total += file.originalSize
        if (total > MAX_EXPANDED) throw new Problem(m`Archiv ist entpackt zu groß`)
        return /\.(xml|json)$/i.test(file.name)
      },
    })
    return Object.entries(files).map(([entry, content]) => ({ name: entry, text: decoder.decode(content) }))
  }
  return [{ name, text: decoder.decode(bytes) }]
}

export function readReports(name: string, bytes: Uint8Array): ParsedReport[] {
  return expand(name, bytes).map(({ text: content }) => {
    const start = content.trimStart()
    if (start.startsWith('{')) return { kind: 'tls', report: parseTlsReport(content) }
    if (start.startsWith('<')) return { kind: 'dmarc', report: parseDmarc(content) }
    throw new Problem(m`Unbekanntes Format, erwartet wird ein DMARC- oder TLS-Bericht`)
  })
}

export interface ReturnedMail {
  kind: 'bounce' | 'delay' | 'complaint'
  rcpt: string
  messageId: string | null
  status: string | null
  diagnostic: string | null
  remote: string | null
  at: number | null
}

export function parseFields(block: string): Record<string, string>[] {
  return block
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map((group) => {
      const fields: Record<string, string> = {}
      for (const line of group.replace(/\n[ \t]+/g, ' ').split('\n')) {
        const index = line.indexOf(':')
        if (index > 0) fields[line.slice(0, index).trim().toLowerCase()] ??= line.slice(index + 1).trim()
      }
      return fields
    })
    .filter((fields) => Object.keys(fields).length > 0)
}

const address = (value: string | undefined) =>
  (value ?? '')
    .replace(/^[a-z0-9-]+;\s*/i, '')
    .replace(/^<|>$/g, '')
    .trim()
    .toLowerCase()

export function parseDeliveryStatus(status: string, original: string): ReturnedMail[] {
  const messageId = /^message-id:\s*(?:\n\s+)?<?([^>\s]+)>?/im.exec(original.replace(/\r\n/g, '\n'))?.[1] ?? null
  return parseFields(status)
    .filter((fields) => fields['final-recipient'] ?? fields['original-recipient'])
    .flatMap((fields): ReturnedMail[] => {
      const action = (fields.action ?? '').toLowerCase()
      if (action !== 'failed' && action !== 'delayed') return []
      return [
        {
          kind: action === 'failed' ? 'bounce' : 'delay',
          rcpt: address(fields['original-recipient'] ?? fields['final-recipient']),
          messageId,
          status: /\d\.\d{1,3}\.\d{1,3}/.exec(fields.status ?? '')?.[0] ?? null,
          diagnostic: fields['diagnostic-code']?.replace(/^[a-z0-9-]+;\s*/i, '') ?? null,
          remote: address(fields['remote-mta']) || null,
          at: Date.parse(fields['last-attempt-date'] ?? '') || null,
        },
      ]
    })
}

export function parseFeedback(report: string, original: string): ReturnedMail[] {
  const fields = parseFields(report)[0] ?? {}
  if (!fields['feedback-type']) return []
  const headers = parseFields(original)[0] ?? {}
  const rcpt = address(fields['original-rcpt-to'] ?? fields['removal-recipient'] ?? headers.to?.replace(/^.*</, ''))
  return [
    {
      kind: 'complaint',
      rcpt,
      messageId: headers['message-id']?.replace(/^<|>$/g, '') ?? null,
      status: null,
      diagnostic: fields['feedback-type'],
      remote: fields['reporting-mta'] ? address(fields['reporting-mta']) : (fields['user-agent'] ?? null),
      at: Date.parse(fields['arrival-date'] ?? '') || null,
    },
  ]
}
