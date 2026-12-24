import { createHash } from 'node:crypto'
import { Problem } from '../../shared/problem.ts'
import { cleanHost } from '../../shared/records.ts'
import { presetFor } from '../../shared/routes.ts'
import { m, packText, type Text } from '../../shared/speech.ts'
import type { DomainCheck, DomainReport, ListingReport, Mailbox, MailDomain, ProbeResult, ServerReport } from '../../shared/types.ts'
import { BlocklistChecker } from '../checks/blocklists.ts'
import { changeBetween, DomainChecker, type DkimExpectation, type SenderService, type ServiceDemand } from '../checks/domain.ts'
import type { Context } from '../context.ts'
import { AuthorityNetwork } from '../dns/authority.ts'
import { joined, plural } from '../lib/format.ts'
import { aliasesSnapshot, ownDomains, routesOf } from '../mail/directory.ts'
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
  const named = ctx.snapshots.data<string>('server.hostname')
  if (named) return named
  const { url } = ctx.settings.get(ctx.settings.get('general').server)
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
  const local = (ctx.snapshots.data<MailDomain[]>('domains') ?? []).find((entry) => entry.name === domain)?.dkim ?? []
  for (const { selector, record } of local) found.set(selector, { selector, record, origin: 'server' })
  for (const { service, domain: entry } of ctx.services.domains()) {
    if (entry.name !== domain) continue
    for (const { role, type, name, value } of entry.records) {
      const selector = new RegExp(`^(.+)\\._domainkey\\.${RegExp.escape(domain)}$`, 'i').exec(name)?.[1]
      if (role !== 'dkim' || !selector || found.has(selector)) continue
      const target = type === 'CNAME' ? { target: cleanHost(value) } : {}
      found.set(selector, { selector, record: type === 'CNAME' ? null : value, origin: 'service', service: service.name, ...target })
    }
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
    if (preset?.include) found.set(preset.include, { title: preset.title, include: preset.include, formerly: preset.formerly ?? [] })
  }
  for (const { service, domain: entry } of ctx.services.domains()) {
    const spf = entry.name === domain ? entry.records.find((record) => record.role === 'spf' && record.name === domain) : undefined
    for (const [, include] of spf?.value.matchAll(/\binclude:(\S+)/gi) ?? []) {
      const known = [...found.values()].some((sender) => sender.include === include || sender.formerly?.includes(include!))
      if (!known) found.set(include!, { title: service.name, include: include! })
    }
  }
  return [...found.values()]
}

function demandsFor(ctx: Context, domain: string): ServiceDemand[] {
  return ctx.services.domains().flatMap(({ service, domain: entry }) => {
    if (entry.name !== domain) return []
    const records = entry.records.filter(
      ({ role, name }) => ['return_path', 'verify'].includes(role) || (['spf', 'mx'].includes(role) && name !== domain),
    )
    return records.length > 0 ? [{ title: service.name, records }] : []
  })
}

function basisOf(ctx: Context, domain: string): string {
  const basis = [mailHostname(ctx), selectorsFor(ctx, domain), sendersFor(ctx, domain), demandsFor(ctx, domain)]
  return createHash('sha256').update(JSON.stringify(basis)).digest('base64url').slice(0, 12)
}

const authority = (ctx: Context, domains: string[]) => new AuthorityNetwork(ctx.network, domains.filter(Boolean))

export async function checkDomain(ctx: Context, domain: string): Promise<DomainReport> {
  const hostname = mailHostname(ctx)
  const own = ownDomains(ctx)
  const checker = new DomainChecker(authority(ctx, [domain, ...own, hostname]))
  const basis = basisOf(ctx, domain)
  const report = await checker.run({
    domain,
    hostname,
    addresses: await mailAddresses(ctx),
    selectors: selectorsFor(ctx, domain),
    fingerprints: ctx.snapshots.data<{ spki: string; certificate: string }>('smtp.fingerprints'),
    senders: sendersFor(ctx, domain),
    services: demandsFor(ctx, domain),
    reportAddress: reportAddress(ctx, domain),
    ownDomains: own,
  })
  const key = `domain.${domain}`
  const before = ctx.snapshots.data<DomainReport>(key)
  for (const check of report.checks) {
    for (const record of check.records) record.pending = await ctx.dns.pendingSince(record)
    const previous = before?.checks.find((entry) => entry.id === check.id)
    if (!previous || previous.state === 'unknown' || check.state === 'unknown') continue
    const change = changeBetween(previous, check)
    if (!change) continue
    await ctx.db.run('INSERT INTO domain_changes (domain, at, record, before, after) VALUES (?, ?, ?, ?, ?)', [
      domain,
      report.at,
      packText(check.title),
      change.before,
      change.after,
    ])
  }
  await ctx.snapshots.put(key, { ...report, basis } satisfies DomainReport)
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
  for (const check of report.checks) for (const record of check.records) record.pending = await ctx.dns.pendingSince(record)
  await ctx.snapshots.put('server', report)
}

export async function checkDomains(ctx: Context): Promise<Text> {
  const domains = ownDomains(ctx)
  await ctx.dns.learnDelegations([...new Set([...domains, mailHostname(ctx)].filter(Boolean))])
  await checkServer(ctx)
  for (const domain of domains) await checkDomain(ctx, domain)
  return plural(domains.length, m`Domain geprüft`, m`Domains geprüft`)
}

export function waitingDomains(ctx: Context): string[] {
  const waits = (checks: DomainCheck[] | undefined) =>
    checks?.some((check) => check.records.some((record) => record.pending !== null)) ?? false
  const domains = ownDomains(ctx).filter((domain) => {
    const report = ctx.snapshots.data<DomainReport>(`domain.${domain}`)
    return report?.basis !== basisOf(ctx, domain) || waits(report.checks)
  })
  return waits(ctx.snapshots.data<ServerReport>('server')?.checks) ? [...domains, ''] : domains
}

export async function checkBlocklists(ctx: Context): Promise<Text> {
  const checker = new BlocklistChecker(ctx.network, ctx.settings.get('checks').spamhausKey)
  const targets = await checker.run(await mailAddresses(ctx), ownDomains(ctx))
  const at = Date.now()
  await ctx.db.tx(async () => {
    for (const { target, results } of targets) {
      for (const result of results) {
        const open = await ctx.db.get<{ id: number }>('SELECT id FROM listings WHERE target = ? AND list = ? AND cleared_at IS NULL', [
          target,
          result.list,
        ])
        if (result.state === 'listed') {
          if (open)
            await ctx.db.run('UPDATE listings SET last_at = ?, code = ?, reason = ? WHERE id = ?', [
              at,
              result.code,
              packText(result.reason),
              open.id,
            ])
          else
            await ctx.db.run('INSERT INTO listings (target, list, code, reason, first_at, last_at) VALUES (?, ?, ?, ?, ?, ?)', [
              target,
              result.list,
              result.code ?? '',
              packText(result.reason),
              at,
              at,
            ])
        } else if (result.state === 'clean' && open) {
          await ctx.db.run('UPDATE listings SET cleared_at = ? WHERE id = ?', [at, open.id])
        }
      }
    }
  })
  await ctx.snapshots.put('blocklists', { at, targets } satisfies ListingReport)
  const results = targets.flatMap((target) => target.results)
  const listed = results.filter((result) => result.state === 'listed').length
  if (listed > 0) return m`${plural(listed, m`Eintrag`, m`Einträge`)} auf Blocklisten`
  if (results.length === 0) return m`Noch keine Adresse bekannt`
  return results.some((result) => result.state === 'clean') ? m`Keine Einträge` : m`Keine Liste hat geantwortet`
}

export function probeTargets(host: string): NamedTarget[] {
  return [
    { id: 'smtp', title: m`SMTP-Empfang`, host, port: 25, greeting: 'smtp', security: 'starttls' },
    { id: 'submission', title: m`Versand mit STARTTLS`, host, port: 587, greeting: 'smtp', security: 'starttls' },
    { id: 'smtps', title: m`Versand mit TLS`, host, port: 465, greeting: 'smtp', security: 'tls' },
    { id: 'imaps', title: m`IMAP mit TLS`, host, port: 993, greeting: 'imap', security: 'tls' },
    { id: 'imap', title: m`IMAP mit STARTTLS`, host, port: 143, greeting: 'imap', security: 'starttls' },
    { id: 'pop3s', title: m`POP3 mit TLS`, host, port: 995, greeting: 'pop3', security: 'tls' },
    { id: 'sieve', title: m`Filterregeln (Sieve)`, host, port: 4190, greeting: 'sieve', security: 'starttls' },
    { id: 'https', title: m`Weboberfläche`, host, port: 443, greeting: 'none', security: 'tls' },
  ]
}

const ALWAYS_OFFERED = 'smtp'
const OFFERED = 'services.offered'

interface Offered {
  host: string
  ids: string[]
}

async function offeredServices(ctx: Context, host: string): Promise<string[]> {
  const known = ctx.cursors.get<Offered>(OFFERED)
  if (known) return known.host === host ? known.ids : [ALWAYS_OFFERED]
  const answered = await ctx.db.all<{ dim: string }>("SELECT DISTINCT dim FROM gauges WHERE metric = 'probe.ok' AND value > 0")
  return [...new Set([ALWAYS_OFFERED, ...answered.map((row) => row.dim)])]
}

export async function dropService(ctx: Context, id: string): Promise<ProbeResult | null> {
  const probes = ctx.snapshots.get<ProbeResult[]>('probes')
  const dropped = probes?.data.find((probe) => probe.id === id)
  if (!probes || !dropped) return null
  const host = mailHostname(ctx)
  const ids = (await offeredServices(ctx, host)).filter((entry) => entry !== id)
  await ctx.cursors.set(OFFERED, { host, ids } satisfies Offered)
  await ctx.snapshots.put(
    'probes',
    probes.data.map((probe) => (probe === dropped ? { ...probe, offered: false } : probe)),
    probes.at,
  )
  return dropped
}

export async function runProbes(ctx: Context, at = Date.now()): Promise<Text> {
  const host = mailHostname(ctx)
  const outcomes = await Promise.all(probeTargets(host).map(async (target) => ({ target, outcome: await ctx.network.probe(target) })))
  const known = await offeredServices(ctx, host)
  const reached = outcomes.filter(({ outcome }) => outcome.reached).map(({ target }) => target.id)
  const ids = [...new Set([...known, ...reached])]
  if (ctx.cursors.get<Offered>(OFFERED)?.host !== host || ids.length !== known.length)
    await ctx.cursors.set(OFFERED, { host, ids } satisfies Offered)

  const results: ProbeResult[] = []
  for (const { target, outcome } of outcomes) {
    const offered = ids.includes(target.id)
    if (target.id === 'smtp' && outcome.tls) {
      await ctx.snapshots.put('smtp.fingerprints', {
        spki: createHash('sha256').update(Buffer.from(outcome.tls.spki, 'base64')).digest('hex'),
        certificate: outcome.tls.certificate.fingerprint.replaceAll(':', '').toLowerCase(),
      })
    }
    if (offered) await ctx.gauges.record('probe.ok', outcome.ok ? 1 : 0, target.id, at)
    if (outcome.latency !== null) await ctx.gauges.record('probe.latency', outcome.latency, target.id, at)
    results.push({
      id: target.id,
      title: target.title,
      host,
      port: target.port,
      at,
      ok: outcome.ok,
      offered,
      latency: outcome.latency,
      banner: outcome.banner,
      error: outcome.error,
      tls: outcome.tls ? { protocol: outcome.tls.protocol, cipher: outcome.tls.cipher, certificate: outcome.tls.certificate } : null,
    })
  }
  await ctx.snapshots.put('probes', results)
  const watched = results.filter((result) => result.offered)
  const down = watched.filter((result) => !result.ok).length
  return down === 0 ? m`Alle Dienste antworten` : m`${down} von ${watched.length} Diensten antworten nicht`
}

export function registerChecks(ctx: Context) {
  const { scheduler } = ctx
  let checked = false

  scheduler.add({
    id: 'services.probes',
    title: m`Ports und Zertifikate`,
    group: 'services',
    every: () => (ctx.settings.get('checks').probes && mailHostname(ctx) ? 2 * MINUTE : null),
    run: () => runProbes(ctx),
  })

  scheduler.add({
    id: 'dns.domains',
    title: m`DNS-Einträge`,
    group: 'dns',
    every: () => (ownDomains(ctx).length > 0 ? 30 * MINUTE : null),
    timeout: 10 * MINUTE,
    run: async () => {
      const note = await checkDomains(ctx)
      checked = true
      return note
    },
  })

  scheduler.add({
    id: 'dns.accounts',
    title: m`DNS-Anbieter`,
    group: 'dns',
    every: () => (ctx.dns.connected ? HOUR : null),
    timeout: 5 * MINUTE,
    run: async () => {
      const { zones, failed } = await ctx.dns.refresh()
      if (failed.length > 0) throw new Problem(joined(failed))
      return plural(zones, m`Zone gefunden`, m`Zonen gefunden`)
    },
  })

  scheduler.add({
    id: 'dns.follow',
    title: m`Offene DNS-Änderungen`,
    group: 'dns',
    every: () => (checked && waitingDomains(ctx).length > 0 ? 20_000 : null),
    timeout: 5 * MINUTE,
    run: async () => {
      const domains = waitingDomains(ctx)
      for (const domain of domains) await (domain ? await checkDomain(ctx, domain) : await checkServer(ctx))
      const open = waitingDomains(ctx).length
      return open === 0
        ? m`Alle Änderungen sind sichtbar`
        : plural(open, m`Domain wartet auf die Nameserver`, m`Domains warten auf die Nameserver`)
    },
  })

  scheduler.add({
    id: 'dns.blocklists',
    title: m`Blocklisten`,
    group: 'dns',
    every: () => (ctx.settings.get('checks').blocklists && (mailHostname(ctx) || ownDomains(ctx).length > 0) ? HOUR : null),
    timeout: 10 * MINUTE,
    run: () => checkBlocklists(ctx),
  })
}
