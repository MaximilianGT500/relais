import { createHash } from 'node:crypto'
import { presetFor } from '../../shared/routes.ts'
import type {
  DomainCheck,
  DomainReport,
  ListingReport,
  Mailbox,
  MailDomain,
  ProbeResult,
  ServerReport,
  SesIdentity,
} from '../../shared/types.ts'
import { BlocklistChecker } from '../checks/blocklists.ts'
import { DomainChecker, type DkimExpectation, type SenderService } from '../checks/domain.ts'
import type { Context } from '../context.ts'
import { AuthorityNetwork } from '../dns/authority.ts'
import { plural } from '../lib/format.ts'
import { aliasesSnapshot, ownDomains, routesOf } from './jobs-mailcow.ts'
import type { ProbeTarget } from './network.ts'

const MINUTE = 60_000
const HOUR = 60 * MINUTE

interface NamedTarget extends ProbeTarget {
  id: string
  title: string
}

export function mailHostname(ctx: Context): string {
  const { hostname } = ctx.settings.get('checks')
  if (hostname) return hostname.toLowerCase()
  const { url } = ctx.settings.get('mailcow')
  try {
    const host = new URL(url).hostname
    return /[a-z]/i.test(host) && host.includes('.') ? host : ''
  } catch {
    return ''
  }
}

export async function mailAddresses(ctx: Context): Promise<string[]> {
  const { addresses } = ctx.settings.get('checks')
  if (addresses.length > 0) return addresses
  const hostname = mailHostname(ctx)
  if (!hostname) return []
  const [four, six] = await Promise.all([
    ctx.network.lookup('A', hostname).catch(() => [] as string[]),
    ctx.network.lookup('AAAA', hostname).catch(() => [] as string[]),
  ])
  return [...four, ...six]
}

function selectorsFor(ctx: Context, domain: string): DkimExpectation[] {
  const found = new Map<string, DkimExpectation>()
  const fromMailcow = (ctx.snapshots.data<MailDomain[]>('domains') ?? []).find((entry) => entry.name === domain)?.dkim
  if (fromMailcow) found.set(fromMailcow.selector, { selector: fromMailcow.selector, record: fromMailcow.record, origin: 'mailcow' })
  const identity = (ctx.snapshots.data<SesIdentity[]>('ses.identities') ?? []).find((entry) => entry.name === domain)
  if (identity && identity.dkim.origin.startsWith('AWS_SES')) {
    for (const token of identity.dkim.tokens)
      if (!found.has(token)) found.set(token, { selector: token, record: null, origin: 'ses', target: `${token}.${identity.dkim.zone}` })
  }
  for (const selector of ctx.settings.get('checks').selectors[domain] ?? []) {
    if (!found.has(selector)) found.set(selector, { selector, record: null, origin: 'settings' })
  }
  return [...found.values()]
}

function reportAddress(ctx: Context, domain: string): string | null {
  const { enabled, user } = ctx.settings.get('reports')
  if (enabled && user.includes('@')) return user.toLowerCase()
  const known = new Set([
    ...(ctx.snapshots.data<Mailbox[]>('mailboxes') ?? []).filter((box) => box.active).map((box) => box.address),
    ...aliasesSnapshot(ctx)
      .filter((alias) => alias.active && alias.target === 'forward')
      .map((alias) => alias.address),
  ])
  const own = ownDomains(ctx).map((entry) => `dmarc@${entry}`)
  return [`dmarc@${domain}`, ...own, `postmaster@${domain}`].find((address) => known.has(address)) ?? null
}

function sendersFor(ctx: Context, domain: string): SenderService[] {
  const found = new Map<string, SenderService>()
  for (const route of routesOf(ctx, domain)) {
    const preset = presetFor(route.host)
    if (preset?.include) found.set(preset.include, { title: preset.title, include: preset.include })
  }
  return [...found.values()]
}

function mailFromFor(ctx: Context, domain: string) {
  const identity = (ctx.snapshots.data<SesIdentity[]>('ses.identities') ?? []).find((entry) => entry.name === domain)
  return identity?.mailFrom ? { domain: identity.mailFrom.domain, region: ctx.settings.get('ses').region } : null
}

const authority = (ctx: Context, domains: string[]) => new AuthorityNetwork(ctx.network, domains.filter(Boolean))

export async function checkDomain(ctx: Context, domain: string): Promise<DomainReport> {
  const hostname = mailHostname(ctx)
  const own = ownDomains(ctx)
  const checker = new DomainChecker(authority(ctx, [domain, ...own, hostname]))
  const report = await checker.run({
    domain,
    hostname,
    addresses: await mailAddresses(ctx),
    selectors: selectorsFor(ctx, domain),
    fingerprints: ctx.snapshots.data<{ spki: string; certificate: string }>('smtp.fingerprints'),
    senders: sendersFor(ctx, domain),
    mailFrom: mailFromFor(ctx, domain),
    reportAddress: reportAddress(ctx, domain),
    ownDomains: own,
  })
  const key = `domain.${domain}`
  const before = ctx.snapshots.data<DomainReport>(key)
  for (const check of report.checks) {
    for (const record of check.records) record.pending = ctx.dns.pendingSince(record)
    const previous = before?.checks.find((entry) => entry.id === check.id)
    if (!previous || previous.state === 'unknown' || check.state === 'unknown' || previous.record === check.record) continue
    ctx.db.run('INSERT INTO domain_changes (domain, at, record, before, after) VALUES (?, ?, ?, ?, ?)', [
      domain,
      report.at,
      check.title,
      previous.record,
      check.record,
    ])
  }
  ctx.snapshots.put(key, report)
  return report
}

export async function checkServer(ctx: Context): Promise<void> {
  const hostname = mailHostname(ctx)
  if (!hostname) return
  const probe = (ctx.snapshots.data<ProbeResult[]>('probes') ?? []).find((entry) => entry.tls)
  const report = await new DomainChecker(authority(ctx, [hostname])).server({
    hostname,
    addresses: await mailAddresses(ctx),
    fixed: ctx.settings.get('checks').addresses.length > 0,
    issuer: probe?.tls?.certificate.issuer ?? null,
  })
  for (const check of report.checks) for (const record of check.records) record.pending = ctx.dns.pendingSince(record)
  ctx.snapshots.put('server', report)
}

export async function checkDomains(ctx: Context): Promise<string> {
  const domains = ownDomains(ctx)
  await ctx.dns.learnDelegations([...new Set([...domains, mailHostname(ctx)].filter(Boolean))])
  await checkServer(ctx)
  for (const domain of domains) await checkDomain(ctx, domain)
  return `${plural(domains.length, 'Domain', 'Domains')} geprüft`
}

export function waitingDomains(ctx: Context): string[] {
  const waits = (checks: DomainCheck[] | undefined) =>
    checks?.some((check) => check.records.some((record) => record.pending !== null)) ?? false
  const domains = ownDomains(ctx).filter((domain) => waits(ctx.snapshots.data<DomainReport>(`domain.${domain}`)?.checks))
  return waits(ctx.snapshots.data<ServerReport>('server')?.checks) ? [...domains, ''] : domains
}

export async function checkBlocklists(ctx: Context): Promise<string> {
  const checker = new BlocklistChecker(ctx.network, ctx.settings.get('checks').spamhausKey)
  const targets = await checker.run(await mailAddresses(ctx), ownDomains(ctx))
  const at = Date.now()
  ctx.db.tx(() => {
    for (const { target, results } of targets) {
      for (const result of results) {
        const open = ctx.db.get<{ id: number }>('SELECT id FROM listings WHERE target = ? AND list = ? AND cleared_at IS NULL', [
          target,
          result.list,
        ])
        if (result.state === 'listed') {
          if (open)
            ctx.db.run('UPDATE listings SET last_at = ?, code = ?, reason = ? WHERE id = ?', [at, result.code, result.reason, open.id])
          else
            ctx.db.run('INSERT INTO listings (target, list, code, reason, first_at, last_at) VALUES (?, ?, ?, ?, ?, ?)', [
              target,
              result.list,
              result.code ?? '',
              result.reason,
              at,
              at,
            ])
        } else if (result.state === 'clean' && open) {
          ctx.db.run('UPDATE listings SET cleared_at = ? WHERE id = ?', [at, open.id])
        }
      }
    }
  })
  ctx.snapshots.put('blocklists', { at, targets } satisfies ListingReport)
  const results = targets.flatMap((target) => target.results)
  const listed = results.filter((result) => result.state === 'listed').length
  if (listed > 0) return `${plural(listed, 'Eintrag', 'Einträge')} auf Blocklisten`
  if (results.length === 0) return 'Noch keine Adresse bekannt'
  return results.some((result) => result.state === 'clean') ? 'Keine Einträge' : 'Keine Liste hat geantwortet'
}

export function probeTargets(host: string): NamedTarget[] {
  return [
    { id: 'smtp', title: 'SMTP-Empfang', host, port: 25, greeting: 'smtp', security: 'starttls' },
    { id: 'submission', title: 'Versand mit STARTTLS', host, port: 587, greeting: 'smtp', security: 'starttls' },
    { id: 'smtps', title: 'Versand mit TLS', host, port: 465, greeting: 'smtp', security: 'tls' },
    { id: 'imaps', title: 'IMAP mit TLS', host, port: 993, greeting: 'imap', security: 'tls' },
    { id: 'imap', title: 'IMAP mit STARTTLS', host, port: 143, greeting: 'imap', security: 'starttls' },
    { id: 'pop3s', title: 'POP3 mit TLS', host, port: 995, greeting: 'pop3', security: 'tls' },
    { id: 'sieve', title: 'Filterregeln (Sieve)', host, port: 4190, greeting: 'sieve', security: 'starttls' },
    { id: 'https', title: 'Weboberfläche', host, port: 443, greeting: 'none', security: 'tls' },
  ]
}

export async function runProbes(ctx: Context): Promise<string> {
  const host = mailHostname(ctx)
  const targets = probeTargets(host)
  const at = Date.now()
  const results = await Promise.all(
    targets.map(async (target): Promise<ProbeResult> => {
      const outcome = await ctx.network.probe(target)
      if (target.id === 'smtp' && outcome.tls) {
        ctx.snapshots.put('smtp.fingerprints', {
          spki: createHash('sha256').update(Buffer.from(outcome.tls.spki, 'base64')).digest('hex'),
          certificate: outcome.tls.certificate.fingerprint.replaceAll(':', '').toLowerCase(),
        })
      }
      ctx.gauges.record('probe.ok', outcome.ok ? 1 : 0, target.id, at)
      if (outcome.latency !== null) ctx.gauges.record('probe.latency', outcome.latency, target.id, at)
      return {
        id: target.id,
        title: target.title,
        host,
        port: target.port,
        at,
        ok: outcome.ok,
        latency: outcome.latency,
        banner: outcome.banner,
        error: outcome.error,
        tls: outcome.tls ? { protocol: outcome.tls.protocol, cipher: outcome.tls.cipher, certificate: outcome.tls.certificate } : null,
      }
    }),
  )
  ctx.snapshots.put('probes', results)
  const down = results.filter((result) => !result.ok).length
  return down === 0 ? 'Alle Dienste antworten' : `${down} von ${results.length} Diensten antworten nicht`
}

export function registerChecks(ctx: Context) {
  const { scheduler } = ctx

  scheduler.add({
    id: 'services.probes',
    title: 'Ports und Zertifikate',
    group: 'services',
    every: () => (ctx.settings.get('checks').probes && mailHostname(ctx) ? 2 * MINUTE : null),
    run: () => runProbes(ctx),
  })

  scheduler.add({
    id: 'dns.domains',
    title: 'DNS-Einträge',
    group: 'dns',
    every: () => (ownDomains(ctx).length > 0 ? 30 * MINUTE : null),
    timeout: 10 * MINUTE,
    run: () => checkDomains(ctx),
  })

  scheduler.add({
    id: 'dns.accounts',
    title: 'DNS-Anbieter',
    group: 'dns',
    every: () => (ctx.dns.connected ? HOUR : null),
    timeout: 5 * MINUTE,
    run: async () => {
      const { zones, failed } = await ctx.dns.refresh()
      if (failed.length > 0) throw new Error(failed.join(', '))
      return `${plural(zones, 'Zone', 'Zonen')} gefunden`
    },
  })

  scheduler.add({
    id: 'dns.follow',
    title: 'Offene DNS-Änderungen',
    group: 'dns',
    every: () => (waitingDomains(ctx).length > 0 ? 20_000 : null),
    timeout: 5 * MINUTE,
    run: async () => {
      const domains = waitingDomains(ctx)
      for (const domain of domains) await (domain ? checkDomain(ctx, domain) : checkServer(ctx))
      const open = waitingDomains(ctx).length
      return open === 0 ? 'Alle Änderungen sind sichtbar' : `${plural(open, 'Domain wartet', 'Domains warten')} auf die Nameserver`
    },
  })

  scheduler.add({
    id: 'dns.blocklists',
    title: 'Blocklisten',
    group: 'dns',
    every: () => (ctx.settings.get('checks').blocklists && (mailHostname(ctx) || ownDomains(ctx).length > 0) ? HOUR : null),
    timeout: 10 * MINUTE,
    run: () => checkBlocklists(ctx),
  })
}
