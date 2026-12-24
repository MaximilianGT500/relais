import { createHash, timingSafeEqual } from 'node:crypto'
import { m, type Text } from '../../shared/speech.ts'
import type { Context } from '../context.ts'
import { storeReport } from '../ingest/reports.ts'
import type { StalwartEvent } from '../ingest/stalwart.ts'
import { plural } from '../lib/format.ts'
import { parseJson } from '../lib/http.ts'
import { Problem } from '../../shared/problem.ts'
import type { ParsedReport } from '../parsers/reports.ts'
import { HookRefused, type HookRequest } from '../services/driver.ts'
import { checkHmac, quoteLong } from '../services/hook.ts'
import { listOf, type JmapObject } from './jmap.ts'
import { StalwartClient } from './stalwart.ts'

const MINUTE = 60_000

interface HookState {
  id: string
  url: string
  key: string
}

interface Arrival {
  at: number
  total: number
}

const stalwart = (ctx: Context) => {
  const { mail } = ctx.clients()
  return mail instanceof StalwartClient ? mail : null
}

const digest = (value: string) => createHash('sha256').update(value).digest('base64url')
const tokenOf = (key: string) => digest(`stalwart-hook:${key}`).slice(0, 32)
const text = (value: unknown) => (value === null || value === undefined ? '' : String(value))
const lower = (value: unknown) => text(value).toLowerCase().replace(/\.$/, '')
const time = (value: unknown) => Date.parse(text(value)) || 0

export function stalwartHook(ctx: Context): string | null {
  const { callback, key } = ctx.settings.get('stalwart')
  const base = callback || ctx.settings.get('general').publicUrl
  return base && key ? `${base}/hooks/stalwart/${tokenOf(key)}` : null
}

export async function receiveStalwart(ctx: Context, token: string, request: HookRequest): Promise<boolean> {
  const { key } = ctx.settings.get('stalwart')
  const [given, wanted] = [token, tokenOf(key)].map((value) => Buffer.from(value))
  if (!stalwart(ctx) || !key || given!.length !== wanted!.length || !timingSafeEqual(given!, wanted!)) return false
  checkHmac(key, request.body, request.headers['x-signature'], 'base64')
  const events = parseJson<{ events?: StalwartEvent[] }>(quoteLong(request.body))?.events
  if (!Array.isArray(events)) throw new HookRefused(m`Das ist keine gültige Nachricht`)
  const valid = events.filter((event) => typeof event?.type === 'string' && typeof event.data === 'object' && event.data !== null)
  const added = await ctx.stalwart.ingest(valid)
  const before = ctx.cursors.get<Arrival>('stalwart.events')
  await ctx.cursors.set('stalwart.events', { at: Date.now(), total: (before?.total ?? 0) + added } satisfies Arrival)
  if (valid.some((event) => event.type.startsWith('incoming-report.'))) void ctx.scheduler.trigger('server.reports')
  if (valid.some((event) => event.type.startsWith('security.'))) void ctx.scheduler.trigger('server.bans')
  return true
}

async function watchHook(ctx: Context): Promise<Text> {
  const client = stalwart(ctx)!
  const url = stalwartHook(ctx)
  if (!url) throw new Problem(m`Trage zuerst die Adresse von Relais ein, damit Stalwart seine Ereignisse schicken kann`)
  const hostname = await client.hostname().catch(() => '')
  if (hostname.includes('.')) await ctx.snapshots.put('server.hostname', hostname)
  const key = ctx.settings.get('stalwart').key
  const state = ctx.cursors.get<HookState>('stalwart.hook')
  const same = state !== null && state.url === url && state.key === digest(key)
  const present = same ? await client.hook(state.id) : null
  if (!present || present.url !== url || !present.active) {
    const id = await client.connectHook(url, key)
    await ctx.cursors.set('stalwart.hook', { id, url, key: digest(key) } satisfies HookState)
  }
  const arrival = ctx.cursors.get<Arrival>('stalwart.events')
  return arrival ? plural(arrival.total, m`Ereignis empfangen`, m`Ereignisse empfangen`) : m`Webhook steht, noch kein Ereignis empfangen`
}

const plain = (value: unknown) => (lower(value) === 'unspecified' ? '' : lower(value))

function dmarcOf(entry: JmapObject): ParsedReport | null {
  const report = entry.report as Record<string, unknown> | undefined
  const domain = lower(report?.policyDomain)
  if (!report || !domain) return null
  return {
    kind: 'dmarc',
    report: {
      org: text(report.orgName) || m`Unbekannt`,
      reportId: text(report.reportId),
      domain,
      begin: time(report.dateRangeStart),
      end: time(report.dateRangeEnd),
      policy: {
        p: plain(report.policyDisposition),
        sp: plain(report.policySubdomainDisposition),
        adkim: lower(report.policyAdkim).startsWith('s') ? 's' : 'r',
        aspf: lower(report.policyAspf).startsWith('s') ? 's' : 'r',
        pct: report.policyTestingMode === true ? '0' : '100',
      },
      rows: listOf<Record<string, unknown>>(report.records).map((row) => {
        const signatures = listOf<Record<string, unknown>>(row.dkimResults)
        const signature = signatures.find((entry) => lower(entry.result) === 'pass') ?? signatures[0]
        return {
          ip: text(row.sourceIp),
          count: Number(row.count) || 0,
          disposition: plain(row.evaluatedDisposition) || 'none',
          dkim: plain(row.evaluatedDkim) || 'fail',
          spf: plain(row.evaluatedSpf) || 'fail',
          headerFrom: lower(row.headerFrom),
          envelopeFrom: lower(row.envelopeFrom),
          dkimDomain: lower(signature?.domain) || null,
          dkimSelector: text(signature?.selector) || null,
          spfDomain: lower(listOf<Record<string, unknown>>(row.spfResults)[0]?.domain) || null,
        }
      }),
    },
  }
}

const dashed = (value: unknown) => text(value).replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)

function tlsOf(entry: JmapObject): ParsedReport | null {
  const report = entry.report as Record<string, unknown> | undefined
  if (!report) return null
  return {
    kind: 'tls',
    report: {
      org: text(report.organizationName) || m`Unbekannt`,
      reportId: text(report.reportId),
      begin: time(report.dateRangeStart),
      end: time(report.dateRangeEnd),
      policies: listOf<Record<string, unknown>>(report.policies).map((policy) => ({
        domain: lower(policy.policyDomain),
        type: dashed(policy.policyType),
        success: Number(policy.totalSuccessfulSessions) || 0,
        failure: Number(policy.totalFailedSessions) || 0,
        failures: listOf<Record<string, unknown>>(policy.failureDetails).map((detail) => ({
          type: dashed(detail.resultType),
          count: Number(detail.failedSessionCount) || 0,
          host: lower(detail.receivingMxHostname) || null,
        })),
      })),
    },
  }
}

async function readReports(ctx: Context): Promise<Text> {
  const { jmap } = stalwart(ctx)!
  const seen = new Set(ctx.cursors.get<string[]>('stalwart.reports') ?? [])
  const lists = await Promise.all(
    (['DmarcExternalReport', 'TlsExternalReport'] as const).map(async (name) => {
      const read = name === 'DmarcExternalReport' ? dmarcOf : tlsOf
      return (await jmap.all(name)).map((entry) => ({
        id: `${name}/${entry.id}`,
        report: seen.has(`${name}/${entry.id}`) ? null : read(entry),
      }))
    }),
  )
  const entries = lists.flat()
  let added = 0
  for (const { report } of entries) if (report && (await storeReport(ctx, report))) added++
  await ctx.cursors.set(
    'stalwart.reports',
    entries.map((entry) => entry.id),
  )
  return plural(added, m`neuer Bericht`, m`neue Berichte`)
}

export function registerStalwart(ctx: Context) {
  const { scheduler } = ctx
  const offered = () => stalwart(ctx) !== null
  const every = (interval: number) => () => (stalwart(ctx)?.configured ? interval : null)

  scheduler.add({
    id: 'server.events',
    title: m`Ereignisse von Stalwart`,
    group: 'server',
    offered,
    every: every(5 * MINUTE),
    run: () => watchHook(ctx),
  })

  scheduler.add({
    id: 'server.reports',
    title: m`DMARC- und TLS-Berichte`,
    group: 'server',
    offered,
    every: every(15 * MINUTE),
    timeout: 5 * MINUTE,
    run: () => readReports(ctx),
  })
}
