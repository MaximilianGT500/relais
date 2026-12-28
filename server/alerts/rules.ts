import { FAILURES, type FailureCategory } from '../../shared/failures.ts'
import { PROVIDERS } from '../../shared/providers.ts'
import { isSlow } from '../../shared/roundtrips.ts'
import { routeTitle } from '../../shared/routes.ts'
import { m, type Text } from '../../shared/speech.ts'
import type {
  ContainerInfo,
  DomainCheck,
  DomainReport,
  HostInfo,
  ListingReport,
  Mailbox,
  ProbeResult,
  QueueItem,
  RuleField,
  ServerReport,
  ServiceAccount,
  Severity,
} from '../../shared/types.ts'
import type { Context } from '../context.ts'
import { ago, ahead, duration, joined, percent, plural } from '../lib/format.ts'
import { ownDomains, routesSnapshot } from '../mail/directory.ts'
import { describePlaces } from '../roundtrips/fallbacks.ts'
import { totals } from '../stats.ts'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

export interface Finding {
  subject: string
  title: Text
  detail: Text
  link?: string
  severity?: Severity
}

export interface RuleDefinition {
  type: string
  group: Text
  title: Text
  description: Text
  severity: Severity
  enabled: boolean
  fields: RuleField[]
  defaults: Record<string, number>
  evaluate: ((ctx: Context, params: Record<string, number>, now: number) => Finding[] | null | Promise<Finding[] | null>) | null
}

const field = (key: string, label: Text, unit: Text, min: number, max: number, step = 1): RuleField => ({
  key,
  label,
  unit,
  min,
  max,
  step,
})

function fresh<T>(ctx: Context, key: string, age: number, now: number): T | null {
  const snapshot = ctx.snapshots.get<T>(key)
  return snapshot && now - snapshot.at <= age ? snapshot.data : null
}

interface AccountPlace {
  name: string
  link: string
  subject: string
}

function eachAccount(ctx: Context, now: number, check: (place: AccountPlace, account: ServiceAccount) => Finding[]): Finding[] | null {
  const accounts = ctx.services.active().flatMap((service) => {
    const account = fresh<ServiceAccount>(ctx, ctx.services.key(service.id, 'account'), HOUR, now)
    return account ? [{ place: { name: service.name, link: `/versand/${service.id}`, subject: String(service.id) }, account }] : []
  })
  return accounts.length === 0 && ctx.services.connected ? null : accounts.flatMap(({ place, account }) => check(place, account))
}

const MAJOR_LISTS = new Set(['spamhaus_zen', 'spamhaus_dbl', 'spamcop', 'barracuda'])

const brief = (value: string) =>
  value
    .replaceAll('\n', ', ')
    .replace(/[A-Za-z0-9+/]{80,}={0,2}/g, (run) => `${run.slice(0, 4)}…${run.slice(-16)}`)
    .slice(0, 280)

const isWaiting = ({ records }: DomainCheck) => {
  const off = records.filter((record) => record.state !== 'ok')
  return off.length > 0 && off.every((record) => record.pending !== null)
}

export const RULES: RuleDefinition[] = [
  {
    type: 'bounce_any',
    group: m`Zustellung`,
    title: m`Jeder neue Bounce`,
    description: m`Meldet jede endgültig abgelehnte Nachricht. Mehrere Bounces innerhalb einer Minute kommen gebündelt.`,
    severity: 'info',
    enabled: true,
    fields: [],
    defaults: {},
    evaluate: null,
  },
  {
    type: 'bounce_rate',
    group: m`Zustellung`,
    title: m`Bounce-Rate zu hoch`,
    description: m`Anteil der abgelehnten Nachrichten am gesamten Versand.`,
    severity: 'critical',
    enabled: true,
    fields: [
      field('percent', m`Grenze`, '%', 1, 100),
      field('hours', m`Zeitraum`, m`Std.`, 1, 72),
      field('volume', m`Ab`, m`Nachrichten`, 5, 10_000),
    ],
    defaults: { percent: 5, hours: 6, volume: 20 },
    evaluate: async (ctx, params, now) => {
      const sums = await totals(ctx.db, now - params.hours! * HOUR, now + MINUTE)
      const final = sums.delivered + sums.bounced
      const rate = final > 0 ? (sums.bounced / final) * 100 : 0
      if (final < params.volume! || rate < params.percent!) return []
      return [
        {
          subject: 'all',
          title: m`Bounce-Rate liegt bei ${percent(rate / 100)}`,
          detail: m`${sums.bounced} von ${final} Nachrichten der letzten ${duration(params.hours! * HOUR)} wurden abgelehnt.`,
          link: '/bounces',
        },
      ]
    },
  },
  {
    type: 'provider_block',
    group: m`Zustellung`,
    title: m`Ein Anbieter blockt dich`,
    description: m`Ein Empfänger-Anbieter lehnt dich als Absender ab, etwa wegen Ruf, Blockliste oder fehlender Authentifizierung.`,
    severity: 'critical',
    enabled: true,
    fields: [field('count', m`Ab`, m`Ablehnungen`, 1, 500), field('hours', m`Zeitraum`, m`Std.`, 1, 72)],
    defaults: { count: 3, hours: 3 },
    evaluate: async (ctx, params, now) =>
      (
        await ctx.db.all<{ provider: string; category: string; n: number }>(
          `SELECT provider, category, count(*) AS n FROM deliveries
           WHERE last_at >= ? AND status IN ('bounced', 'expired', 'deferred') AND kind = 'block' AND direction IN ('out', 'forward') AND category <> 'suppressed'
           GROUP BY provider, category HAVING count(*) >= ?`,
          [now - params.hours! * HOUR, params.count!],
        )
      ).map((row) => ({
        subject: `${row.provider}:${row.category}`,
        title: m`${PROVIDERS[row.provider] ?? row.provider} lehnt Nachrichten ab`,
        detail: m`${FAILURES[row.category as FailureCategory]?.title ?? row.category}: ${plural(row.n, m`Ablehnung`, m`Ablehnungen`)} in ${duration(params.hours! * HOUR)}.`,
        link: `/bounces?provider=${row.provider}`,
      })),
  },
  {
    type: 'sender_spike',
    group: m`Zustellung`,
    title: m`Postfach sendet auffällig viel`,
    description: m`Deutet oft auf ein gestohlenes Passwort hin.`,
    severity: 'critical',
    enabled: true,
    fields: [field('count', m`Ab`, m`Empfängern je Stunde`, 10, 10_000, 10)],
    defaults: { count: 200 },
    evaluate: async (ctx, params, now) =>
      (
        await ctx.db.all<{ login: string; n: number }>(
          `SELECT m.login AS login, count(*) AS n FROM messages m JOIN deliveries d ON d.message = m.id
           WHERE m.first_at >= ? AND m.login IS NOT NULL AND d.direction = 'out' GROUP BY m.login HAVING count(*) >= ?`,
          [now - HOUR, params.count!],
        )
      ).map((row) => ({
        subject: row.login,
        title: m`${row.login} sendet ungewöhnlich viel`,
        detail: m`${row.n} Empfänger in der letzten Stunde. Prüfe, ob das Passwort noch sicher ist.`,
        link: `/nachrichten?q=${encodeURIComponent(row.login)}`,
      })),
  },
  {
    type: 'outbound_spam',
    group: m`Zustellung`,
    title: m`Eigener Versand sieht nach Spam aus`,
    description: m`Rspamd stuft Nachrichten angemeldeter Postfächer als Spam ein.`,
    severity: 'warning',
    enabled: true,
    fields: [field('count', m`Ab`, m`Nachrichten je Stunde`, 1, 500)],
    defaults: { count: 3 },
    evaluate: async (ctx, params, now) =>
      (
        await ctx.db.all<{ login: string; n: number }>(
          `SELECT login, count(*) AS n FROM scans
           WHERE at >= ? AND login IS NOT NULL AND action IN ('reject', 'add header', 'rewrite subject') GROUP BY login HAVING count(*) >= ?`,
          [now - HOUR, params.count!],
        )
      ).map((row) => ({
        subject: row.login,
        title: m`Nachrichten von ${row.login} wirken wie Spam`,
        detail: m`Rspamd hat in der letzten Stunde ${plural(row.n, m`Nachricht`, m`Nachrichten`)} beanstandet.`,
        link: `/rspamd?view=history&q=${encodeURIComponent(row.login)}`,
      })),
  },
  {
    type: 'silence',
    group: m`Zustellung`,
    title: m`Kein Versand mehr`,
    description: m`Schlägt an, wenn über längere Zeit keine einzige Nachricht hinausging.`,
    severity: 'warning',
    enabled: false,
    fields: [field('hours', m`Nach`, m`Std.`, 1, 168)],
    defaults: { hours: 24 },
    evaluate: async (ctx, params, now) => {
      const last = await ctx.db.value<number | null>(
        "SELECT max(last_at) FROM deliveries WHERE direction IN ('out', 'forward') AND status IN ('delivered', 'relayed')",
      )
      if (!last || now - last < params.hours! * HOUR) return []
      return [
        {
          subject: 'all',
          title: m`Seit längerem geht keine Nachricht hinaus`,
          detail: m`Die letzte Zustellung war ${ago(now - last)}.`,
          link: '/nachrichten?direction=out',
        },
      ]
    },
  },
  {
    type: 'queue_size',
    group: m`Warteschlange`,
    title: m`Warteschlange wächst`,
    description: m`Zu viele Nachrichten warten auf den nächsten Versuch.`,
    severity: 'warning',
    enabled: true,
    fields: [field('count', m`Ab`, m`Nachrichten`, 1, 100_000)],
    defaults: { count: 50 },
    evaluate: (ctx, params, now) => {
      const items = fresh<QueueItem[]>(ctx, 'queue', 10 * MINUTE, now)
      if (!items) return null
      if (items.length < params.count!) return []
      return [
        {
          subject: 'all',
          title: m`${items.length} Nachrichten warten`,
          detail: m`Die älteste wurde ${ago(now - items[0]!.at)} eingeliefert.`,
          link: '/warteschlange',
        },
      ]
    },
  },
  {
    type: 'queue_age',
    group: m`Warteschlange`,
    title: m`Nachricht hängt fest`,
    description: m`Eine einzelne Nachricht wartet schon zu lange.`,
    severity: 'info',
    enabled: true,
    fields: [field('hours', m`Nach`, m`Std.`, 1, 120)],
    defaults: { hours: 12 },
    evaluate: (ctx, params, now) => {
      const items = fresh<QueueItem[]>(ctx, 'queue', 10 * MINUTE, now)
      if (!items) return null
      const stuck = items.filter((item) => now - item.at >= params.hours! * HOUR)
      if (stuck.length === 0) return []
      return [
        {
          subject: 'all',
          title: stuck.length === 1 ? m`Eine Nachricht hängt fest` : m`${stuck.length} Nachrichten hängen fest`,
          detail: m`An ${stuck[0]!.recipients[0]?.address ?? m`Unbekannt`}, eingeliefert ${ago(now - stuck[0]!.at)}.`,
          link: '/warteschlange',
        },
      ]
    },
  },
  {
    type: 'service_status',
    group: m`Versanddienste`,
    title: m`Konto eingeschränkt`,
    description: m`Der Versanddienst prüft dein Konto oder hat den Versand gestoppt.`,
    severity: 'critical',
    enabled: true,
    fields: [],
    defaults: {},
    evaluate: (ctx, _, now) =>
      eachAccount(ctx, now, ({ name, link, subject }, account) => {
        if (account.state === 'paused')
          return [
            { subject, title: m`${name} hat den Versand gestoppt`, detail: m`Über ${name} gehen keine Nachrichten mehr hinaus.`, link },
          ]
        if (account.state === 'review')
          return [
            { subject, title: m`${name} prüft dein Konto`, detail: m`Senke Bounces und Beschwerden, sonst droht ein Versandstopp.`, link },
          ]
        return []
      }),
  },
  {
    type: 'service_bounce',
    group: m`Versanddienste`,
    title: m`Bounce-Rate beim Versanddienst`,
    description: m`Die Bounce-Rate, die der Dienst selbst meldet. Üblich sind unter 2 %, ab 5 % drohen Einschränkungen.`,
    severity: 'warning',
    enabled: true,
    fields: [field('percent', m`Grenze`, '%', 0.5, 20, 0.5)],
    defaults: { percent: 2 },
    evaluate: (ctx, params, now) =>
      eachAccount(ctx, now, ({ name, link, subject }, { bounceRate: rate }) =>
        rate === null || rate * 100 < params.percent!
          ? []
          : [
              {
                subject,
                title: m`Bounce-Rate bei ${name} liegt bei ${percent(rate)}`,
                detail: m`Ab 5 % schränken Versanddienste Konten oft ein.`,
                link,
                ...(rate >= 0.05 ? { severity: 'critical' as const } : {}),
              },
            ],
      ),
  },
  {
    type: 'service_complaint',
    group: m`Versanddienste`,
    title: m`Beschwerderate beim Versanddienst`,
    description: m`Empfänger markieren deine Nachrichten als Spam. Üblich sind unter 0,1 %.`,
    severity: 'critical',
    enabled: true,
    fields: [field('percent', m`Grenze`, '%', 0.01, 5, 0.01)],
    defaults: { percent: 0.1 },
    evaluate: (ctx, params, now) =>
      eachAccount(ctx, now, ({ name, link, subject }, { complaintRate: rate }) =>
        rate === null || rate * 100 < params.percent!
          ? []
          : [
              {
                subject,
                title: m`Beschwerderate bei ${name} liegt bei ${percent(rate, 2)}`,
                detail: m`Zu viele Empfänger melden deine Nachrichten als Spam.`,
                link,
              },
            ],
      ),
  },
  {
    type: 'service_quota',
    group: m`Versanddienste`,
    title: m`Kontingent fast verbraucht`,
    description: m`Anteil am Versandlimit, das dein Tarif oder der Dienst vorgibt.`,
    severity: 'warning',
    enabled: true,
    fields: [field('percent', m`Ab`, '%', 10, 100, 5)],
    defaults: { percent: 80 },
    evaluate: (ctx, params, now) =>
      eachAccount(ctx, now, ({ name, link, subject }, { quota }) => {
        if (!quota?.limit) return []
        const share = quota.used / quota.limit
        if (share * 100 < params.percent!) return []
        return [
          {
            subject,
            title: m`Kontingent bei ${name} zu ${percent(share, 0)} verbraucht`,
            detail: m`${quota.used} von ${quota.limit} Nachrichten.`,
            link,
          },
        ]
      }),
  },
  {
    type: 'service_domain',
    group: m`Versanddienste`,
    title: m`Domain ist nicht mehr bestätigt`,
    description: m`Ein Versanddienst erkennt eine deiner Domains nicht oder nicht mehr an.`,
    severity: 'warning',
    enabled: true,
    fields: [],
    defaults: {},
    evaluate: (ctx) => {
      const own = new Set(ownDomains(ctx))
      return ctx.services
        .domains()
        .filter(({ domain }) => domain.state === 'failed' && own.has(domain.name))
        .map(({ service, domain }) => ({
          subject: `${service.id}:${domain.name}`,
          title: m`${service.name} erkennt ${domain.name} nicht an`,
          detail: m`Prüfe die DNS-Einträge, die der Dienst verlangt.`,
          link: `/domains?domain=${domain.name}`,
        }))
    },
  },
  {
    type: 'route_down',
    group: m`Versanddienste`,
    title: m`Versandweg nimmt nichts mehr an`,
    description: m`Über einen Versandweg kam in letzter Zeit keine einzige Nachricht durch. Dafür brauchst du keine Testnachricht.`,
    severity: 'critical',
    enabled: true,
    fields: [field('count', m`Ab`, m`Nachrichten`, 1, 500), field('minutes', m`Zeitraum`, m`Min.`, 5, 240, 5)],
    defaults: { count: 3, minutes: 30 },
    evaluate: async (ctx, params, now) => {
      const findings: Finding[] = []
      for (const host of new Set(routesSnapshot(ctx).map((route) => route.host))) {
        const rows = await ctx.db.all<{ state: string; category: string | null; n: number }>(
          `SELECT CASE WHEN status IN ('delivered', 'relayed') THEN 'good' ELSE 'bad' END AS state, category, count(*) AS n FROM deliveries
           WHERE last_at >= ? AND source = 'server' AND direction IN ('out', 'forward')
             AND (relay_host = ? OR (relay_host IS NULL AND (response ${ctx.db.like} ? OR response ${ctx.db.like} ?)))
             AND (status IN ('delivered', 'relayed', 'deferred') OR category IN ('connection', 'dns', 'tls', 'login_failed', 'relay_denied'))
           GROUP BY 1, 2 ORDER BY n DESC`,
          [now - params.minutes! * MINUTE, host, `% ${host}[%`, `%name=${host} %`],
        )
        const bad = rows.filter((row) => row.state === 'bad')
        const total = bad.reduce((sum, row) => sum + row.n, 0)
        if (total < params.count! || bad.length < rows.length) continue
        findings.push({
          subject: host,
          title: m`${routeTitle(host)} nimmt keine Nachrichten an`,
          detail: m`${plural(total, m`Nachricht`, m`Nachrichten`)} in ${duration(params.minutes! * MINUTE)}, keine kam durch. Grund: ${FAILURES[bad[0]!.category as FailureCategory]?.title ?? m`Unbekannter Grund`}.`,
          link: '/versandwege',
        })
      }
      return findings
    },
  },
  {
    type: 'route_fallback',
    group: m`Versanddienste`,
    title: m`Versandweg weicht aus`,
    description: m`Relais hat Domains auf einen Ausweichweg umgestellt, oder das Ausweichen klappt nicht. Der Alarm endet, sobald alles zurückgestellt ist.`,
    severity: 'warning',
    enabled: true,
    fields: [],
    defaults: {},
    evaluate: (ctx) =>
      ctx.fallbacks.known().flatMap(({ route, item }): Finding[] => {
        const title = routeTitle(route.host)
        const link = '/versandwege'
        const { move, down, stays, blocked, problem } = item
        const findings: Finding[] = []
        if (move)
          findings.push({
            subject: `${route.id}`,
            title: m`${title} weicht auf ${move.target} aus`,
            detail: move.reason
              ? m`${describePlaces(move)}. Grund: ${move.reason}`
              : m`${describePlaces(move)}. Umgestellt von ${move.actor}.`,
            link,
          })
        if (blocked)
          findings.push({
            subject: `${route.id}:blocked`,
            title: m`${title} kann nicht ausweichen`,
            detail: blocked,
            link,
            severity: 'critical',
          })
        else if (stays.length > 0)
          findings.push({
            subject: `${route.id}:stays`,
            title: m`${plural(stays.length, m`Absender bleibt`, m`Absender bleiben`)} auf ${title}`,
            detail: joined(
              stays.slice(0, 5).map((stay) => m`${stay.name}: ${stay.reason}`),
              '; ',
            ),
            link,
            ...(down ? { severity: 'critical' as const } : {}),
          })
        if (problem)
          findings.push({ subject: `${route.id}:problem`, title: m`Ausweichweg für ${title} ist außer Betrieb`, detail: problem, link })
        return findings
      }),
  },
  {
    type: 'blocklist',
    group: m`Ruf`,
    title: m`Auf einer Blockliste`,
    description: m`Deine Server-IP oder eine Domain wurde gelistet.`,
    severity: 'warning',
    enabled: true,
    fields: [],
    defaults: {},
    evaluate: (ctx, _, now) => {
      const report = fresh<ListingReport>(ctx, 'blocklists', 6 * HOUR, now)
      if (!report) return null
      return report.targets.flatMap(({ target, results }) =>
        results
          .filter((result) => result.state === 'listed')
          .map((result) => ({
            subject: `${target}:${result.list}`,
            title: m`${target} steht auf ${result.title}`,
            detail: result.reason ?? m`Antwort der Liste: ${result.code}`,
            link: '/blocklisten',
            ...(MAJOR_LISTS.has(result.list) ? { severity: 'critical' as const } : {}),
          })),
      )
    },
  },
  {
    type: 'dns',
    group: m`Ruf`,
    title: m`DNS-Eintrag fehlt oder ist falsch`,
    description: m`SPF, DKIM, DMARC, MX, Reverse DNS oder die Adresse des Mailservers stimmen nicht mehr.`,
    severity: 'warning',
    enabled: true,
    fields: [],
    defaults: {},
    evaluate: (ctx, _, now) => {
      const domains = ownDomains(ctx)
      const reports = domains
        .map((domain) => fresh<DomainReport>(ctx, `domain.${domain}`, 2 * DAY, now))
        .filter((report) => report !== null)
      if (domains.length > 0 && reports.length === 0) return null
      const findings: Finding[] = reports.flatMap((report) =>
        report.checks
          .filter((check) => check.state === 'fail' && !isWaiting(check))
          .map((check) => ({
            subject: `${report.domain}:${check.id}`,
            title: m`${check.title} für ${report.domain} ist fehlerhaft`,
            detail: check.summary,
            link: `/domains?domain=${report.domain}`,
          })),
      )
      const server = fresh<ServerReport>(ctx, 'server', 2 * DAY, now)
      for (const address of server?.addresses ?? []) {
        if (address.state === 'fail')
          findings.push({
            subject: `ptr:${address.ip}`,
            title: m`Reverse DNS für ${address.ip} ist fehlerhaft`,
            detail: address.summary,
            link: '/domains',
            severity: 'critical',
          })
      }
      for (const check of server?.checks ?? []) {
        if (check.state === 'fail' && !isWaiting(check))
          findings.push({
            subject: `server:${check.id}`,
            title: m`${check.title} für ${server!.hostname} ist fehlerhaft`,
            detail: check.summary,
            link: '/domains',
            ...(check.id === 'address' ? { severity: 'critical' as const } : {}),
          })
      }
      return findings
    },
  },
  {
    type: 'dns_change',
    group: m`Ruf`,
    title: m`DNS-Eintrag wurde geändert`,
    description: m`Ein geprüfter Eintrag sieht anders aus als vorher, obwohl ihn niemand in Relais geändert hat.`,
    severity: 'info',
    enabled: true,
    fields: [],
    defaults: {},
    evaluate: async (ctx, _, now) => {
      const changes = await ctx.db.all<{
        id: number
        at: number
        domain: string
        record: string
        before: string | null
        after: string | null
      }>('SELECT id, at, domain, record, before, after FROM domain_changes WHERE at >= ? ORDER BY at DESC LIMIT 50', [now - 6 * HOUR])
      const edits = await ctx.db.all<{ at: number; name: string }>('SELECT at, name FROM dns_edits WHERE at >= ?', [now - 8 * HOUR])
      const own = (change: { at: number; domain: string }) =>
        edits.some(
          ({ at, name }) =>
            at <= change.at &&
            at >= change.at - 2 * HOUR &&
            (name === change.domain || name.endsWith(`.${change.domain}`) || name.startsWith(`${change.domain}.`)),
        )
      return changes
        .filter((change) => !own(change))
        .map((row) => ({
          subject: `change:${row.id}`,
          title:
            row.after === null ? m`${row.record} von ${row.domain} ist verschwunden` : m`${row.record} von ${row.domain} wurde geändert`,
          detail: m`Vorher: ${row.before === null ? m`kein Eintrag` : brief(row.before)}. Jetzt: ${row.after === null ? m`kein Eintrag` : brief(row.after)}`,
          link: `/domains?domain=${row.domain}&view=history`,
        }))
    },
  },
  {
    type: 'certificate',
    group: m`Dienste`,
    title: m`Zertifikat läuft ab`,
    description: m`Prüft die Zertifikate aller Mail-Ports.`,
    severity: 'warning',
    enabled: true,
    fields: [field('days', m`Vorlauf`, m`Tage`, 1, 60)],
    defaults: { days: 14 },
    evaluate: (ctx, params, now) => {
      const probes = fresh<ProbeResult[]>(ctx, 'probes', 30 * MINUTE, now)
      if (!probes) return null
      const seen = new Map<string, Finding>()
      for (const probe of probes) {
        const certificate = probe.tls?.certificate
        if (!certificate || seen.has(certificate.fingerprint)) continue
        const left = certificate.validTo - now
        const place = m`${probe.title}, Port ${probe.port}`
        if (left <= 0)
          seen.set(certificate.fingerprint, {
            subject: certificate.fingerprint,
            title: m`Zertifikat für ${certificate.subject} ist abgelaufen`,
            detail: place,
            link: '/dienste',
            severity: 'critical',
          })
        else if (left <= params.days! * DAY)
          seen.set(certificate.fingerprint, {
            subject: certificate.fingerprint,
            title: m`Zertifikat für ${certificate.subject} läuft ${ahead(left)} ab`,
            detail: place,
            link: '/dienste',
          })
        else if (!certificate.trusted)
          seen.set(certificate.fingerprint, {
            subject: certificate.fingerprint,
            title: m`Zertifikat für ${certificate.subject} wird nicht akzeptiert`,
            detail: m`${certificate.problem ?? m`Unbekannter Grund`} (${place})`,
            link: '/dienste',
          })
      }
      return [...seen.values()]
    },
  },
  {
    type: 'service_down',
    group: m`Dienste`,
    title: m`Dienst antwortet nicht`,
    description: m`SMTP, IMAP, POP3, Sieve oder die Weboberfläche ist von außen nicht erreichbar.`,
    severity: 'critical',
    enabled: true,
    fields: [field('checks', m`Nach`, m`Fehlschlägen`, 1, 10)],
    defaults: { checks: 2 },
    evaluate: async (ctx, params, now) => {
      const probes = fresh<ProbeResult[]>(ctx, 'probes', 30 * MINUTE, now)
      if (!probes) return null
      const down: ProbeResult[] = []
      for (const probe of probes) {
        if (probe.ok || probe.offered === false) continue
        const recent = await ctx.db.all<{ value: number }>(
          "SELECT value FROM gauges WHERE metric = 'probe.ok' AND dim = ? ORDER BY ts DESC LIMIT ?",
          [probe.id, params.checks!],
        )
        if (recent.length >= params.checks! && recent.every((entry) => entry.value === 0)) down.push(probe)
      }
      return down.map((probe) => ({
        subject: probe.id,
        title: m`${probe.title} antwortet nicht`,
        detail: m`Port ${probe.port}: ${probe.error ?? m`keine Antwort`}`,
        link: '/dienste',
      }))
    },
  },
  {
    type: 'container_down',
    group: m`Dienste`,
    title: m`Mailcow-Container läuft nicht`,
    description: m`Ein Container ist gestoppt oder startet ständig neu.`,
    severity: 'critical',
    enabled: true,
    fields: [],
    defaults: {},
    evaluate: (ctx, _, now) => {
      const containers = fresh<ContainerInfo[]>(ctx, 'containers', 10 * MINUTE, now)
      if (!containers) return null
      return containers
        .filter((container) => container.state !== 'running')
        .map((container) => ({
          subject: container.name,
          title: m`Container ${container.name} läuft nicht`,
          detail: m`Zustand: ${container.state || m`unbekannt`}`,
          link: '/dienste',
        }))
    },
  },
  {
    type: 'disk',
    group: m`Dienste`,
    title: m`Speicherplatz wird knapp`,
    description: m`Belegung des Laufwerks, auf dem die Postfächer liegen.`,
    severity: 'warning',
    enabled: true,
    fields: [field('percent', m`Ab`, '%', 50, 99)],
    defaults: { percent: 85 },
    evaluate: (ctx, params, now) => {
      const host = fresh<HostInfo>(ctx, 'host', 30 * MINUTE, now)
      if (!host?.disk) return null
      if (host.disk.percent < params.percent!) return []
      return [
        {
          subject: 'vmail',
          title: m`Speicher zu ${host.disk.percent} % belegt`,
          detail: m`${{ bytes: host.disk.used }} von ${{ bytes: host.disk.total }} auf ${host.disk.device}`,
          link: '/dienste',
          ...(host.disk.percent >= 95 ? { severity: 'critical' as const } : {}),
        },
      ]
    },
  },
  {
    type: 'roundtrip',
    group: m`Dienste`,
    title: m`Testnachricht kommt nicht an`,
    description: m`Eine Testnachricht kam nicht an, brauchte zu lange oder landete im Spam-Ordner. Was zu lange ist, stellst du bei der Testnachricht ein.`,
    severity: 'critical',
    enabled: true,
    fields: [field('runs', m`Nach`, m`Fehlschlägen`, 1, 10)],
    defaults: { runs: 1 },
    evaluate: (ctx, params, now) =>
      ctx.roundtrips
        .all()
        .filter((item) => item.enabled)
        .flatMap(({ id, name, config }): Finding[] => {
          const recent = ctx.roundtrips.runs(id).slice(0, params.runs!)
          const last = recent[0]
          if (!last || recent.length < params.runs! || now - last.at > DAY + config.minutes * MINUTE) return []
          const place = { subject: String(id), link: '/dienste' }
          if (recent.every((run) => !run.ok))
            return [
              last.fault === 'receive'
                ? {
                    ...place,
                    title: m`Ziel der Testnachricht ${name} ist nicht erreichbar`,
                    detail: last.error ?? m`Unbekannter Fehler`,
                    severity: 'warning',
                  }
                : { ...place, title: m`Testnachricht ${name} kam nicht an`, detail: last.error ?? m`Unbekannter Fehler` },
            ]
          if (recent.every((run) => isSlow(run, config.seconds)))
            return [
              {
                ...place,
                title: m`Testnachricht ${name} ist langsam`,
                detail: m`Die Testnachricht brauchte ${duration(last.deliverMs!)}.`,
                severity: 'warning',
              },
            ]
          if (recent.every((run) => run.spam))
            return [
              {
                ...place,
                title: m`Testnachricht ${name} landet im Spam-Ordner`,
                detail: m`Sie kam an, aber ${config.to} hat sie als Spam einsortiert.`,
                severity: 'warning',
              },
            ]
          return []
        }),
  },
  {
    type: 'mailbox_quota',
    group: m`Postfächer`,
    title: m`Postfach fast voll`,
    description: m`Volle Postfächer lehnen neue Nachrichten ab.`,
    severity: 'info',
    enabled: true,
    fields: [field('percent', m`Ab`, '%', 50, 100)],
    defaults: { percent: 95 },
    evaluate: (ctx, params, now) => {
      const mailboxes = fresh<Mailbox[]>(ctx, 'mailboxes', HOUR, now)
      if (!mailboxes) return null
      return mailboxes
        .filter((mailbox) => mailbox.active && mailbox.quota > 0 && (mailbox.used / mailbox.quota) * 100 >= params.percent!)
        .map((mailbox) => ({
          subject: mailbox.address,
          title: m`${mailbox.address} ist zu ${percent(mailbox.used / mailbox.quota, 0)} voll`,
          detail: m`Neue Nachrichten werden bald abgewiesen.`,
          link: '/postfaecher',
        }))
    },
  },
  {
    type: 'login_attack',
    group: m`Postfächer`,
    title: m`Viele falsche Passwörter`,
    description: m`Fehlgeschlagene Anmeldungen für ein bestehendes Postfach.`,
    severity: 'warning',
    enabled: true,
    fields: [field('count', m`Ab`, m`Versuchen je Stunde`, 5, 5000, 5)],
    defaults: { count: 30 },
    evaluate: async (ctx, params, now) => {
      const mailboxes = new Set((ctx.snapshots.data<Mailbox[]>('mailboxes') ?? []).map((mailbox) => mailbox.address))
      return (
        await ctx.db.all<{ login: string; n: number; sources: number }>(
          'SELECT login, count(*) AS n, count(DISTINCT ip) AS sources FROM auth_failures WHERE at >= ? AND login IS NOT NULL GROUP BY login HAVING count(*) >= ?',
          [now - HOUR, params.count!],
        )
      )
        .filter((row) => mailboxes.has(row.login))
        .map((row) => ({
          subject: row.login,
          title: m`Angriff auf ${row.login}`,
          detail: m`${row.n} falsche Passwörter von ${plural(row.sources, m`Adresse`, m`Adressen`)} in einer Stunde.`,
          link: '/dienste?view=logins',
        }))
    },
  },
  {
    type: 'source_down',
    group: m`Relais`,
    title: m`Datenquelle ausgefallen`,
    description: m`Mailserver, Rspamd oder ein Versanddienst liefert keine Daten mehr. Solange das so ist, sind andere Alarme blind.`,
    severity: 'warning',
    enabled: true,
    fields: [field('minutes', m`Nach`, m`Min.`, 2, 240)],
    defaults: { minutes: 10 },
    evaluate: (ctx, params, now) =>
      ctx.scheduler
        .status()
        .filter(
          (source) =>
            source.enabled &&
            !source.ok &&
            source.group !== 'system' &&
            !source.id.startsWith('services.roundtrip.') &&
            now - (source.lastOkAt ?? source.lastErrorAt ?? now) >= params.minutes! * MINUTE,
        )
        .map((source) => ({
          subject: source.id,
          title: m`${source.title} liefert keine Daten`,
          detail: source.lastError ?? m`Unbekannter Fehler`,
          link: '/einstellungen?section=sources',
        })),
  },
]

export const ruleByType = new Map(RULES.map((rule) => [rule.type, rule]))
