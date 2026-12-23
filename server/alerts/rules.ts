import { FAILURES, type FailureCategory } from '../../shared/failures.ts'
import { PROVIDERS } from '../../shared/providers.ts'
import type {
  ContainerInfo,
  DomainCheck,
  DomainReport,
  HostInfo,
  ListingReport,
  Mailbox,
  ProbeResult,
  QueueItem,
  RoundtripRun,
  RuleField,
  SesAccount,
  ServerReport,
  Severity,
} from '../../shared/types.ts'
import type { Context } from '../context.ts'
import { count, duration, durationSince, percent, plural } from '../lib/format.ts'
import { ownDomains } from '../sources/jobs-mailcow.ts'
import { totals } from '../stats.ts'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

export interface Finding {
  subject: string
  title: string
  detail: string
  link?: string
  severity?: Severity
}

export interface RuleDefinition {
  type: string
  group: string
  title: string
  description: string
  severity: Severity
  enabled: boolean
  fields: RuleField[]
  defaults: Record<string, number>
  evaluate: ((ctx: Context, params: Record<string, number>, now: number) => Finding[] | null) | null
}

const field = (key: string, label: string, unit: string, min: number, max: number, step = 1): RuleField => ({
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

const MAJOR_LISTS = new Set(['spamhaus_zen', 'spamhaus_dbl', 'spamcop', 'barracuda'])

const isWaiting = ({ records }: DomainCheck) => {
  const off = records.filter((record) => record.state !== 'ok')
  return off.length > 0 && off.every((record) => record.pending !== null)
}

export const RULES: RuleDefinition[] = [
  {
    type: 'bounce_any',
    group: 'Zustellung',
    title: 'Jeder neue Bounce',
    description: 'Meldet jede endgültig abgelehnte Nachricht. Mehrere Bounces innerhalb einer Minute kommen gebündelt.',
    severity: 'info',
    enabled: true,
    fields: [],
    defaults: {},
    evaluate: null,
  },
  {
    type: 'bounce_rate',
    group: 'Zustellung',
    title: 'Bounce-Rate zu hoch',
    description: 'Anteil der abgelehnten Nachrichten am gesamten Versand.',
    severity: 'critical',
    enabled: true,
    fields: [
      field('percent', 'Grenze', '%', 1, 100),
      field('hours', 'Zeitraum', 'Std.', 1, 72),
      field('volume', 'Ab', 'Nachrichten', 5, 10_000),
    ],
    defaults: { percent: 5, hours: 6, volume: 20 },
    evaluate: (ctx, params, now) => {
      const sums = totals(ctx.db, now - params.hours! * HOUR, now + MINUTE)
      const final = sums.delivered + sums.bounced
      const rate = final > 0 ? (sums.bounced / final) * 100 : 0
      if (final < params.volume! || rate < params.percent!) return []
      return [
        {
          subject: 'all',
          title: `Bounce-Rate liegt bei ${percent(rate / 100)}`,
          detail: `${count(sums.bounced)} von ${count(final)} Nachrichten ${params.hours === 1 ? 'der letzten Stunde' : `der letzten ${params.hours} Stunden`} wurden abgelehnt.`,
          link: '/bounces',
        },
      ]
    },
  },
  {
    type: 'provider_block',
    group: 'Zustellung',
    title: 'Ein Anbieter blockt dich',
    description: 'Ein Empfänger-Anbieter lehnt dich als Absender ab, etwa wegen Ruf, Blockliste oder fehlender Authentifizierung.',
    severity: 'critical',
    enabled: true,
    fields: [field('count', 'Ab', 'Ablehnungen', 1, 500), field('hours', 'Zeitraum', 'Std.', 1, 72)],
    defaults: { count: 3, hours: 3 },
    evaluate: (ctx, params, now) =>
      ctx.db
        .all<{ provider: string; category: string; n: number }>(
          `SELECT provider, category, count(*) AS n FROM deliveries
           WHERE last_at >= ? AND status IN ('bounced', 'expired', 'deferred') AND kind = 'block' AND direction IN ('out', 'forward') AND category <> 'suppressed'
           GROUP BY provider, category HAVING n >= ?`,
          [now - params.hours! * HOUR, params.count!],
        )
        .map((row) => ({
          subject: `${row.provider}:${row.category}`,
          title: `${PROVIDERS[row.provider] ?? row.provider} lehnt Nachrichten ab`,
          detail: `${FAILURES[row.category as FailureCategory]?.title ?? row.category}: ${plural(row.n, 'Ablehnung', 'Ablehnungen')} in ${params.hours === 1 ? 'einer Stunde' : `${params.hours} Stunden`}.`,
          link: `/bounces?provider=${row.provider}`,
        })),
  },
  {
    type: 'sender_spike',
    group: 'Zustellung',
    title: 'Postfach sendet auffällig viel',
    description: 'Deutet oft auf ein gestohlenes Passwort hin.',
    severity: 'critical',
    enabled: true,
    fields: [field('count', 'Ab', 'Empfängern je Stunde', 10, 10_000, 10)],
    defaults: { count: 200 },
    evaluate: (ctx, params, now) =>
      ctx.db
        .all<{ user: string; n: number }>(
          `SELECT m.user AS user, count(*) AS n FROM messages m JOIN deliveries d ON d.message = m.id
           WHERE m.first_at >= ? AND m.user IS NOT NULL AND d.direction = 'out' GROUP BY m.user HAVING n >= ?`,
          [now - HOUR, params.count!],
        )
        .map((row) => ({
          subject: row.user,
          title: `${row.user} sendet ungewöhnlich viel`,
          detail: `${count(row.n)} Empfänger in der letzten Stunde. Prüfe, ob das Passwort noch sicher ist.`,
          link: `/nachrichten?q=${encodeURIComponent(row.user)}`,
        })),
  },
  {
    type: 'outbound_spam',
    group: 'Zustellung',
    title: 'Eigener Versand sieht nach Spam aus',
    description: 'Rspamd stuft Nachrichten angemeldeter Postfächer als Spam ein.',
    severity: 'warning',
    enabled: true,
    fields: [field('count', 'Ab', 'Nachrichten je Stunde', 1, 500)],
    defaults: { count: 3 },
    evaluate: (ctx, params, now) =>
      ctx.db
        .all<{ user: string; n: number }>(
          "SELECT user, count(*) AS n FROM scans WHERE at >= ? AND user IS NOT NULL AND action IN ('reject', 'add header', 'rewrite subject') GROUP BY user HAVING n >= ?",
          [now - HOUR, params.count!],
        )
        .map((row) => ({
          subject: row.user,
          title: `Nachrichten von ${row.user} wirken wie Spam`,
          detail: `Rspamd hat in der letzten Stunde ${plural(row.n, 'Nachricht', 'Nachrichten')} beanstandet.`,
          link: `/rspamd?view=history&q=${encodeURIComponent(row.user)}`,
        })),
  },
  {
    type: 'silence',
    group: 'Zustellung',
    title: 'Kein Versand mehr',
    description: 'Schlägt an, wenn über längere Zeit keine einzige Nachricht hinausging.',
    severity: 'warning',
    enabled: false,
    fields: [field('hours', 'Nach', 'Std.', 1, 168)],
    defaults: { hours: 24 },
    evaluate: (ctx, params, now) => {
      const last = ctx.db.value<number | null>(
        "SELECT max(last_at) FROM deliveries WHERE direction IN ('out', 'forward') AND status IN ('delivered', 'relayed')",
      )
      if (!last || now - last < params.hours! * HOUR) return []
      return [
        {
          subject: 'all',
          title: 'Seit längerem geht keine Nachricht hinaus',
          detail: `Die letzte Zustellung liegt ${duration(now - last)} zurück.`,
          link: '/nachrichten?direction=out',
        },
      ]
    },
  },
  {
    type: 'queue_size',
    group: 'Warteschlange',
    title: 'Warteschlange wächst',
    description: 'Zu viele Nachrichten warten auf den nächsten Versuch.',
    severity: 'warning',
    enabled: true,
    fields: [field('count', 'Ab', 'Nachrichten', 1, 100_000)],
    defaults: { count: 50 },
    evaluate: (ctx, params, now) => {
      const items = fresh<QueueItem[]>(ctx, 'queue', 10 * MINUTE, now)
      if (!items) return null
      if (items.length < params.count!) return []
      return [
        {
          subject: 'all',
          title: `${count(items.length)} Nachrichten warten`,
          detail: `Die älteste wartet seit ${durationSince(now - items[0]!.at)}.`,
          link: '/warteschlange',
        },
      ]
    },
  },
  {
    type: 'queue_age',
    group: 'Warteschlange',
    title: 'Nachricht hängt fest',
    description: 'Eine einzelne Nachricht wartet schon zu lange.',
    severity: 'info',
    enabled: true,
    fields: [field('hours', 'Nach', 'Std.', 1, 120)],
    defaults: { hours: 12 },
    evaluate: (ctx, params, now) => {
      const items = fresh<QueueItem[]>(ctx, 'queue', 10 * MINUTE, now)
      if (!items) return null
      const stuck = items.filter((item) => now - item.at >= params.hours! * HOUR)
      if (stuck.length === 0) return []
      return [
        {
          subject: 'all',
          title: stuck.length === 1 ? 'Eine Nachricht hängt fest' : `${count(stuck.length)} Nachrichten hängen fest`,
          detail: `An ${stuck[0]!.recipients[0]?.address ?? 'unbekannt'}, seit ${durationSince(now - stuck[0]!.at)}.`,
          link: '/warteschlange',
        },
      ]
    },
  },
  {
    type: 'ses_status',
    group: 'Amazon SES',
    title: 'SES-Konto eingeschränkt',
    description: 'Amazon prüft dein Konto oder hat den Versand gestoppt.',
    severity: 'critical',
    enabled: true,
    fields: [],
    defaults: {},
    evaluate: (ctx, _, now) => {
      const account = fresh<SesAccount>(ctx, 'ses.account', HOUR, now)
      if (!account) return null
      if (!account.sending || account.enforcement === 'SHUTDOWN')
        return [
          {
            subject: 'account',
            title: 'Amazon SES hat den Versand gestoppt',
            detail: 'Über SES gehen keine Nachrichten mehr hinaus.',
            link: '/ses',
          },
        ]
      if (account.enforcement === 'PROBATION')
        return [
          {
            subject: 'account',
            title: 'Amazon SES prüft dein Konto',
            detail: 'Senke Bounces und Beschwerden, sonst droht ein Versandstopp.',
            link: '/ses',
          },
        ]
      return []
    },
  },
  {
    type: 'ses_bounce',
    group: 'Amazon SES',
    title: 'SES-Bounce-Rate',
    description: 'Amazon empfiehlt unter 2 % und prüft Konten ab 5 %.',
    severity: 'warning',
    enabled: true,
    fields: [field('percent', 'Grenze', '%', 0.5, 20, 0.5)],
    defaults: { percent: 2 },
    evaluate: (ctx, params, now) => {
      const account = fresh<SesAccount>(ctx, 'ses.account', HOUR, now)
      if (!account) return null
      const rate = account.bounceRate
      if (rate === null || rate * 100 < params.percent!) return []
      return [
        {
          subject: 'account',
          title: `SES-Bounce-Rate bei ${percent(rate)}`,
          detail: 'Ab 5 % stellt Amazon das Konto unter Beobachtung.',
          link: '/ses',
          ...(rate >= 0.05 ? { severity: 'critical' as const } : {}),
        },
      ]
    },
  },
  {
    type: 'ses_complaint',
    group: 'Amazon SES',
    title: 'SES-Beschwerderate',
    description: 'Empfänger markieren deine Nachrichten als Spam. Amazon empfiehlt unter 0,1 %.',
    severity: 'critical',
    enabled: true,
    fields: [field('percent', 'Grenze', '%', 0.01, 5, 0.01)],
    defaults: { percent: 0.1 },
    evaluate: (ctx, params, now) => {
      const account = fresh<SesAccount>(ctx, 'ses.account', HOUR, now)
      if (!account) return null
      const rate = account.complaintRate
      if (rate === null || rate * 100 < params.percent!) return []
      return [
        {
          subject: 'account',
          title: `SES-Beschwerderate bei ${percent(rate, 2)}`,
          detail: 'Zu viele Empfänger melden deine Nachrichten als Spam.',
          link: '/ses',
        },
      ]
    },
  },
  {
    type: 'ses_quota',
    group: 'Amazon SES',
    title: 'SES-Kontingent fast verbraucht',
    description: 'Anteil am Versandlimit der letzten 24 Stunden.',
    severity: 'warning',
    enabled: true,
    fields: [field('percent', 'Ab', '%', 10, 100, 5)],
    defaults: { percent: 80 },
    evaluate: (ctx, params, now) => {
      const account = fresh<SesAccount>(ctx, 'ses.account', HOUR, now)
      if (!account) return null
      if (account.max24h <= 0) return []
      const share = account.sent24h / account.max24h
      if (share * 100 < params.percent!) return []
      return [
        {
          subject: 'account',
          title: `SES-Kontingent zu ${percent(share, 0)} verbraucht`,
          detail: `${count(account.sent24h)} von ${count(account.max24h)} Nachrichten in 24 Stunden.`,
          link: '/ses',
        },
      ]
    },
  },
  {
    type: 'blocklist',
    group: 'Ruf',
    title: 'Auf einer Blockliste',
    description: 'Deine Server-IP oder eine Domain wurde gelistet.',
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
            title: `${target} steht auf ${result.title}`,
            detail: result.reason ?? `Antwort der Liste: ${result.code}`,
            link: '/blocklisten',
            ...(MAJOR_LISTS.has(result.list) ? { severity: 'critical' as const } : {}),
          })),
      )
    },
  },
  {
    type: 'dns',
    group: 'Ruf',
    title: 'DNS-Eintrag fehlt oder ist falsch',
    description: 'SPF, DKIM, DMARC, MX, Reverse DNS oder die Adresse des Mailservers stimmen nicht mehr.',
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
            title: `${check.title} für ${report.domain} ist fehlerhaft`,
            detail: check.summary,
            link: `/domains?domain=${report.domain}`,
          })),
      )
      const server = fresh<ServerReport>(ctx, 'server', 2 * DAY, now)
      for (const address of server?.addresses ?? []) {
        if (address.state === 'fail')
          findings.push({
            subject: `ptr:${address.ip}`,
            title: `Reverse DNS für ${address.ip} ist fehlerhaft`,
            detail: address.summary,
            link: '/domains',
            severity: 'critical',
          })
      }
      for (const check of server?.checks ?? []) {
        if (check.state === 'fail' && !isWaiting(check))
          findings.push({
            subject: `server:${check.id}`,
            title: `${check.title} für ${server!.hostname} ist fehlerhaft`,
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
    group: 'Ruf',
    title: 'DNS-Eintrag wurde geändert',
    description: 'Ein geprüfter Eintrag sieht anders aus als vorher, obwohl ihn niemand in Relais geändert hat.',
    severity: 'info',
    enabled: true,
    fields: [],
    defaults: {},
    evaluate: (ctx, _, now) =>
      ctx.db
        .all<{ id: number; domain: string; record: string; before: string | null; after: string | null }>(
          `SELECT c.id, c.domain, c.record, c.before, c.after FROM domain_changes c WHERE c.at >= ? AND NOT EXISTS (
             SELECT 1 FROM dns_edits e WHERE e.at BETWEEN c.at - ? AND c.at
               AND (e.name = c.domain OR substr(e.name, -length(c.domain) - 1) = '.' || c.domain OR instr(e.name, c.domain || '.') = 1)
           ) ORDER BY c.at DESC LIMIT 50`,
          [now - 6 * HOUR, 2 * HOUR],
        )
        .map((row) => ({
          subject: `change:${row.id}`,
          title: row.after === null ? `${row.record} von ${row.domain} ist verschwunden` : `${row.record} von ${row.domain} wurde geändert`,
          detail: `Vorher: ${row.before ?? 'kein Eintrag'}. Jetzt: ${row.after ?? 'kein Eintrag'}`.slice(0, 600),
          link: `/domains?domain=${row.domain}&view=history`,
        })),
  },
  {
    type: 'certificate',
    group: 'Dienste',
    title: 'Zertifikat läuft ab',
    description: 'Prüft die Zertifikate aller Mail-Ports.',
    severity: 'warning',
    enabled: true,
    fields: [field('days', 'Vorlauf', 'Tage', 1, 60)],
    defaults: { days: 14 },
    evaluate: (ctx, params, now) => {
      const probes = fresh<ProbeResult[]>(ctx, 'probes', 30 * MINUTE, now)
      if (!probes) return null
      const seen = new Map<string, Finding>()
      for (const probe of probes) {
        const certificate = probe.tls?.certificate
        if (!certificate || seen.has(certificate.fingerprint)) continue
        const left = certificate.validTo - now
        const place = `${probe.title}, Port ${probe.port}`
        if (left <= 0)
          seen.set(certificate.fingerprint, {
            subject: certificate.fingerprint,
            title: `Zertifikat für ${certificate.subject} ist abgelaufen`,
            detail: place,
            link: '/dienste',
            severity: 'critical',
          })
        else if (left <= params.days! * DAY)
          seen.set(certificate.fingerprint, {
            subject: certificate.fingerprint,
            title: `Zertifikat für ${certificate.subject} läuft in ${durationSince(left)} ab`,
            detail: place,
            link: '/dienste',
          })
        else if (!certificate.trusted)
          seen.set(certificate.fingerprint, {
            subject: certificate.fingerprint,
            title: `Zertifikat für ${certificate.subject} wird nicht akzeptiert`,
            detail: `${certificate.problem ?? 'Unbekannter Grund'} (${place})`,
            link: '/dienste',
          })
      }
      return [...seen.values()]
    },
  },
  {
    type: 'service_down',
    group: 'Dienste',
    title: 'Dienst antwortet nicht',
    description: 'SMTP, IMAP, POP3, Sieve oder die Weboberfläche ist von außen nicht erreichbar.',
    severity: 'critical',
    enabled: true,
    fields: [field('checks', 'Nach', 'Fehlschlägen', 1, 10)],
    defaults: { checks: 2 },
    evaluate: (ctx, params, now) => {
      const probes = fresh<ProbeResult[]>(ctx, 'probes', 30 * MINUTE, now)
      if (!probes) return null
      return probes
        .filter((probe) => {
          if (probe.ok) return false
          const recent = ctx.db.all<{ value: number }>(
            "SELECT value FROM gauges WHERE metric = 'probe.ok' AND dim = ? ORDER BY ts DESC LIMIT ?",
            [probe.id, params.checks!],
          )
          return recent.length >= params.checks! && recent.every((entry) => entry.value === 0)
        })
        .map((probe) => ({
          subject: probe.id,
          title: `${probe.title} antwortet nicht`,
          detail: `Port ${probe.port}: ${probe.error ?? 'keine Antwort'}`,
          link: '/dienste',
        }))
    },
  },
  {
    type: 'container_down',
    group: 'Dienste',
    title: 'Mailcow-Container läuft nicht',
    description: 'Ein Container ist gestoppt oder startet ständig neu.',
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
          title: `Container ${container.name} läuft nicht`,
          detail: `Zustand: ${container.state || 'unbekannt'}`,
          link: '/dienste',
        }))
    },
  },
  {
    type: 'disk',
    group: 'Dienste',
    title: 'Speicherplatz wird knapp',
    description: 'Belegung des Laufwerks, auf dem die Postfächer liegen.',
    severity: 'warning',
    enabled: true,
    fields: [field('percent', 'Ab', '%', 50, 99)],
    defaults: { percent: 85 },
    evaluate: (ctx, params, now) => {
      const host = fresh<HostInfo>(ctx, 'host', 30 * MINUTE, now)
      if (!host?.disk) return null
      if (host.disk.percent < params.percent!) return []
      return [
        {
          subject: 'vmail',
          title: `Speicher zu ${host.disk.percent} % belegt`,
          detail: `${host.disk.used} von ${host.disk.total} auf ${host.disk.device}`,
          link: '/dienste',
          ...(host.disk.percent >= 95 ? { severity: 'critical' as const } : {}),
        },
      ]
    },
  },
  {
    type: 'roundtrip',
    group: 'Dienste',
    title: 'Testnachricht kommt nicht an',
    description: 'Eine Testnachricht kam nicht oder zu langsam an.',
    severity: 'critical',
    enabled: true,
    fields: [field('seconds', 'Höchstens', 'Sek.', 5, 240, 5)],
    defaults: { seconds: 120 },
    evaluate: (ctx, params, now) => {
      if (!ctx.settings.get('roundtrip').enabled) return []
      const last = fresh<RoundtripRun[]>(ctx, 'roundtrip', DAY, now)?.[0]
      if (!last) return null
      if (!last.ok)
        return [{ subject: 'all', title: 'Testnachricht kam nicht an', detail: last.error ?? 'Unbekannter Fehler', link: '/dienste' }]
      if (last.deliverMs !== null && last.deliverMs > params.seconds! * 1000)
        return [
          {
            subject: 'all',
            title: 'Zustellung ist langsam',
            detail: `Die Testnachricht brauchte ${duration(last.deliverMs)}.`,
            link: '/dienste',
            severity: 'warning',
          },
        ]
      return []
    },
  },
  {
    type: 'mailbox_quota',
    group: 'Postfächer',
    title: 'Postfach fast voll',
    description: 'Volle Postfächer lehnen neue Nachrichten ab.',
    severity: 'info',
    enabled: true,
    fields: [field('percent', 'Ab', '%', 50, 100)],
    defaults: { percent: 95 },
    evaluate: (ctx, params, now) => {
      const mailboxes = fresh<Mailbox[]>(ctx, 'mailboxes', HOUR, now)
      if (!mailboxes) return null
      return mailboxes
        .filter((mailbox) => mailbox.active && mailbox.quota > 0 && (mailbox.used / mailbox.quota) * 100 >= params.percent!)
        .map((mailbox) => ({
          subject: mailbox.address,
          title: `${mailbox.address} ist zu ${percent(mailbox.used / mailbox.quota, 0)} voll`,
          detail: 'Neue Nachrichten werden bald abgewiesen.',
          link: '/postfaecher',
        }))
    },
  },
  {
    type: 'login_attack',
    group: 'Postfächer',
    title: 'Viele falsche Passwörter',
    description: 'Fehlgeschlagene Anmeldungen für ein bestehendes Postfach.',
    severity: 'warning',
    enabled: true,
    fields: [field('count', 'Ab', 'Versuchen je Stunde', 5, 5000, 5)],
    defaults: { count: 30 },
    evaluate: (ctx, params, now) => {
      const mailboxes = new Set((ctx.snapshots.data<Mailbox[]>('mailboxes') ?? []).map((mailbox) => mailbox.address))
      return ctx.db
        .all<{ user: string; n: number; sources: number }>(
          'SELECT user, count(*) AS n, count(DISTINCT ip) AS sources FROM auth_failures WHERE at >= ? AND user IS NOT NULL GROUP BY user HAVING n >= ?',
          [now - HOUR, params.count!],
        )
        .filter((row) => mailboxes.has(row.user))
        .map((row) => ({
          subject: row.user,
          title: `Angriff auf ${row.user}`,
          detail: `${count(row.n)} falsche Passwörter von ${plural(row.sources, 'Adresse', 'Adressen')} in einer Stunde.`,
          link: '/dienste?view=logins',
        }))
    },
  },
  {
    type: 'source_down',
    group: 'Relais',
    title: 'Datenquelle ausgefallen',
    description: 'Mailcow, Rspamd oder Amazon SES liefert keine Daten mehr. Solange das so ist, sind andere Alarme blind.',
    severity: 'warning',
    enabled: true,
    fields: [field('minutes', 'Nach', 'Min.', 2, 240)],
    defaults: { minutes: 10 },
    evaluate: (ctx, params, now) =>
      ctx.scheduler
        .status()
        .filter(
          (source) =>
            source.enabled &&
            !source.ok &&
            source.group !== 'system' &&
            source.id !== 'services.roundtrip' &&
            now - (source.lastOkAt ?? source.lastErrorAt ?? now) >= params.minutes! * MINUTE,
        )
        .map((source) => ({
          subject: source.id,
          title: `${source.title} liefert keine Daten`,
          detail: source.lastError ?? 'Unbekannter Fehler',
          link: '/einstellungen?section=sources',
        })),
  },
]

export const ruleByType = new Map(RULES.map((rule) => [rule.type, rule]))
