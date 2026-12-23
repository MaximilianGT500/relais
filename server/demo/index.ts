import { rmSync } from 'node:fs'
import type { RoundtripRun } from '../../shared/types.ts'
import type { Config } from '../config.ts'
import type { Context } from '../context.ts'
import { storeReport } from '../ingest/reports.ts'
import { logger } from '../lib/log.ts'
import { parseDmarc, parseTlsReport } from '../parsers/reports.ts'
import { probeTargets } from '../sources/jobs-checks.ts'
import { parseRelay } from '../sources/mailcow.ts'
import { createKey } from './mailcow.ts'
import { DemoNetwork } from './network.ts'
import { Dice } from './random.ts'
import { Simulation, activity } from './simulation.ts'
import { DEMO_PASSWORD, DemoUpstream } from './upstream.ts'
import { ADDRESSES, DEMO_KEY, DEMO_TOKEN, DOMAINS, HOSTNAME, MAILBOXES, REMOTES } from './world.ts'
import { createMailcow, createZones } from './zones.ts'

const log = logger('demo')
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const DETAILED = 10 * DAY
const TICK = 3000

export interface Demo {
  network: DemoNetwork
  begin: (ctx: Context) => Promise<void>
  close: () => void
}

export function wipeDemo(config: Config) {
  for (const suffix of ['', '-wal', '-shm']) rmSync(`${config.databasePath}${suffix}`, { force: true })
}

export function createDemo(): Demo {
  const now = Date.now()
  const sim = new Simulation(20261223, now - DETAILED)
  sim.trouble({ blockFrom: now - 95 * MINUTE, attackFrom: now - 55 * MINUTE })
  const mailcow = createMailcow()
  const { cloudflare, hetzner, elsewhere, identities } = createZones(mailcow, new Dice(815))
  const network = new DemoNetwork([cloudflare, hetzner, elsewhere], mailcow, mailcow.keys['emi.example']!.pubkey, createKey(2048).pubkey)
  const upstream = new DemoUpstream(sim, {
    mailcow,
    cloudflare,
    hetzner,
    identities,
    resolves: (type, name) => network.resolve(type, name).length > 0,
  })
  mailcow.onChange = () => {
    sim.relays.clear()
    sim.silent.clear()
    for (const { address } of MAILBOXES) {
      const box = mailcow.box(address)
      if (!box || box.active === 0) sim.silent.add(address)
      const route = mailcow.routeFor(address)
      if (route) {
        const { host } = parseRelay(route.hostname)
        sim.relays.set(address, { host, ses: host.startsWith('email-smtp.') })
      }
    }
  }
  let timer: NodeJS.Timeout | null = null

  const begin = async (ctx: Context) => {
    const started = performance.now()
    ctx.settings.update('privacy', { messageDays: 30, logDays: 14 })
    ctx.settings.update('ses', {
      enabled: true,
      region: 'eu-central-1',
      accessKeyId: 'demo',
      secretAccessKey: 'demo',
      events: 'webhook',
      topics: ['arn:aws:sns:eu-central-1:000000000000:relais'],
    })
    fillPast(ctx, now - DETAILED)
    while (sim.now < now) {
      const output = sim.advance(Math.min(now, sim.now + 2 * HOUR))
      ctx.postfix.ingest(output.postfix)
      ctx.rspamd.ingest(output.scans)
      ctx.ses.ingest(output.ses)
      ctx.db.tx(() => {
        for (const [service, lines] of [
          ['dovecot', output.dovecot],
          ['netfilter', output.netfilter],
        ] as const) {
          for (const line of lines)
            ctx.db.run('INSERT INTO logs (at, service, program, priority, qid, message) VALUES (?, ?, ?, ?, NULL, ?)', [
              line.time,
              service,
              line.program,
              line.priority,
              line.message,
            ])
        }
      })
      upstream.push({}, output.scans)
    }
    settleOldBounces(ctx, now)
    fillGauges(ctx, now)
    await fillReports(ctx, now)
    fillRoundtrip(ctx, now)
    const url = await upstream.listen()
    ctx.settings.update('mailcow', { url, apiKey: DEMO_KEY, logInterval: 5 })
    ctx.settings.update('rspamd', { url: `${url}/rspamd`, password: DEMO_PASSWORD })
    ctx.settings.update('ses', { endpoint: url })
    ctx.settings.update('checks', { hostname: HOSTNAME, addresses: ADDRESSES })
    mailcow.onChange()
    await ctx.dns.save(null, { provider: 'cloudflare', name: 'Cloudflare', config: { token: DEMO_TOKEN } }, `${url}/cloudflare`)
    await ctx.dns.save(null, { provider: 'hetzner', name: 'Hetzner', config: { token: DEMO_TOKEN } }, `${url}/hetzner`)
    const sent = () =>
      ctx.db.value<number>("SELECT coalesce(sum(n), 0) FROM stats WHERE source = 'ses' AND ts >= ?", [Date.now() - DAY]) ?? 0
    upstream.setSent(sent())
    ctx.cursors.set('ses.last_event', now - 3 * MINUTE)
    timer = setInterval(() => {
      const output = sim.advance(Date.now())
      upstream.push({ postfix: output.postfix, dovecot: output.dovecot, netfilter: output.netfilter }, output.scans)
      if (output.ses.length > 0) {
        ctx.ses.ingest(output.ses)
        ctx.cursors.set('ses.last_event', Date.now())
      }
      upstream.setSent(sent())
    }, TICK)
    timer.unref()
    log.info(`Demo-Daten bereit nach ${Math.round(performance.now() - started)} ms`)
  }

  return {
    network,
    begin,
    close: () => {
      if (timer) clearInterval(timer)
      upstream.close()
    },
  }
}

function settleOldBounces(ctx: Context, now: number) {
  ctx.db.run("UPDATE deliveries SET ack_at = last_at + 7200000, ack_by = 'Emi' WHERE status IN ('bounced', 'expired') AND last_at < ?", [
    now - 9 * HOUR,
  ])
}

function fillPast(ctx: Context, until: number) {
  const dice = new Dice(4711)
  const weight = REMOTES.reduce((sum, remote) => sum + remote.weight, 0)
  const share = new Map<string, number>()
  for (const remote of REMOTES) share.set(remote.provider, (share.get(remote.provider) ?? 0) + remote.weight / weight)
  const add = (
    ts: number,
    direction: string,
    source: string,
    provider: string,
    domain: string,
    status: string,
    category: string,
    n: number,
    delay = 0,
  ) => {
    if (n <= 0) return
    ctx.db.run(
      `INSERT INTO stats (ts, direction, source, provider, domain, status, category, n, delay_sum) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT DO UPDATE SET n = n + excluded.n, delay_sum = delay_sum + excluded.delay_sum`,
      [ts, direction, source, provider, domain, status, category, n, delay * n],
    )
  }
  const scan = (ts: number, action: string, outbound: number, n: number, score: number) => {
    if (n > 0)
      ctx.db.run('INSERT OR REPLACE INTO scan_stats (ts, action, outbound, n, score_sum, duration_sum) VALUES (?, ?, ?, ?, ?, ?)', [
        ts,
        action,
        outbound,
        n,
        score * n,
        0.4 * n,
      ])
  }
  const fill = (ts: number, step: number) => {
    let level = 0
    for (let at = ts; at < ts + step; at += HOUR) level += activity(at)
    const growth = 0.62 + 0.38 * (1 - (until - ts) / (365 * DAY))
    const base = (level / 24) * growth
    const domain = DOMAINS[dice.int(0, 2)]!
    for (const [provider, part] of share) {
      const mails = dice.poisson(330 * base * part)
      const failed = dice.poisson(mails * (provider === 'yahoo' ? 0.045 : 0.017))
      add(ts, 'out', 'mailcow', provider, domain, 'delivered', '', Math.max(0, mails - failed), 1.6)
      add(
        ts,
        'out',
        'mailcow',
        provider,
        domain,
        'bounced',
        dice.chance(0.7) ? 'mailbox_unknown' : dice.pick(['mailbox_full', 'spam_content', 'authentication', 'connection']),
        failed,
      )
      const app = dice.poisson(140 * base * part)
      const returned = dice.poisson(app * 0.012)
      add(ts, 'out', 'ses', provider, 'lea-shop.example', 'delivered', '', Math.max(0, app - returned), 1.9)
      add(ts, 'out', 'ses', provider, 'lea-shop.example', 'bounced', 'mailbox_unknown', returned)
      const day = new Date(ts)
      if (step === DAY ? [2, 5].includes(day.getDay()) : [2, 5].includes(day.getDay()) && day.getHours() === 10)
        add(ts, 'out', 'ses', provider, 'lea-shop.example', 'delivered', '', Math.round(330 * part * growth * dice.between(0.85, 1.1)), 2.1)
    }
    const flat = step / DAY
    const received = dice.poisson(440 * base)
    const junk = dice.poisson(70 * flat * growth)
    const wave = dice.chance(0.04) ? dice.between(1.6, 3) : 1
    const spam = dice.poisson(150 * flat * growth * wave)
    const waiting = dice.poisson(45 * flat * growth)
    add(ts, 'in', 'mailcow', 'local', domain, 'delivered', '', received + junk, 0.6)
    add(ts, 'in', 'mailcow', 'local', domain, 'rejected', 'spam', spam)
    add(ts, 'in', 'mailcow', 'local', domain, 'rejected', 'client_listed', dice.poisson(120 * flat * wave))
    add(ts, 'in', 'mailcow', 'local', domain, 'rejected', 'recipient_unknown', dice.poisson(95 * flat))
    add(ts, 'in', 'mailcow', 'local', domain, 'rejected', 'relay_denied', dice.poisson(75 * flat))
    add(ts, 'in', 'mailcow', 'local', domain, 'postponed', 'greylisted', waiting)
    add(ts, 'internal', 'mailcow', 'local', domain, 'delivered', '', dice.poisson(42 * base), 0.5)
    scan(ts, 'no action', 0, received, -2.4)
    scan(ts, 'add header', 0, junk, 10.8)
    scan(ts, 'reject', 0, spam, 21)
    scan(ts, 'greylist', 0, waiting, 7.4)
    scan(ts, 'no action', 1, dice.poisson(370 * base), -3)
  }
  ctx.db.tx(() => {
    const hourly = Math.floor((until - 45 * DAY) / DAY) * DAY
    for (let ts = hourly - 320 * DAY; ts < hourly; ts += DAY) fill(ts, DAY)
    for (let ts = hourly; ts < Math.floor(until / HOUR) * HOUR; ts += HOUR) fill(ts, HOUR)
  })
}

function fillGauges(ctx: Context, now: number) {
  const dice = new Dice(99)
  ctx.db.tx(() => {
    for (let at = now - 30 * DAY; at < now; at += 6 * HOUR) {
      const age = (now - at) / (30 * DAY)
      ctx.gauges.record('ses.bounce_rate', 0.0142 + 0.006 * age * Math.sin(age * 9) + dice.between(-0.0006, 0.0006), '', at)
      ctx.gauges.record('ses.complaint_rate', 0.00041 + 0.0002 * age * Math.cos(age * 7) + dice.between(-0.00003, 0.00003), '', at)
      ctx.gauges.record('host.disk', Math.round(64 - age * 5.5), '', at)
    }
    for (let at = now - DAY; at < now; at += 15 * MINUTE) {
      ctx.gauges.record('rspamd.scan_time', dice.between(0.22, 0.46), '', at)
      ctx.gauges.record('queue.total', dice.int(3, 11), '', at)
    }
    for (const target of probeTargets(HOSTNAME)) {
      for (let at = now - 30 * DAY; at < now; at += at < now - DAY ? 4 * HOUR : 8 * MINUTE) {
        const broken =
          (target.id === 'sieve' && at > now - 15.2 * HOUR && at < now - 14.7 * HOUR) ||
          (target.id === 'imaps' && at > now - 9.1 * DAY && at < now - 8.9 * DAY)
        ctx.gauges.record('probe.ok', broken ? 0 : 1, target.id, at)
        if (!broken) ctx.gauges.record('probe.latency', dice.between(9, 26), target.id, at)
      }
    }
  })
}

async function fillReports(ctx: Context, now: number) {
  const dice = new Dice(2024)
  const orgs = ['google.com', 'Enterprise Outlook', 'Yahoo', 'GMX', 'mail.ru', 'Fastmail Pty Ltd']
  const today = Math.floor(now / DAY) * DAY
  for (let day = 14; day >= 1; day--) {
    for (const domain of DOMAINS) {
      for (const org of orgs) {
        if (!dice.chance(org === 'google.com' ? 0.95 : 0.5)) continue
        const begin = (today - day * DAY) / 1000
        const policy = domain === 'emi.example' ? 'reject' : domain === 'mia-studio.example' ? 'quarantine' : 'none'
        const record = (ip: string, n: number, dkim: string, spf: string, disposition: string, from: string, selector: string) =>
          `<record><row><source_ip>${ip}</source_ip><count>${n}</count><policy_evaluated><disposition>${disposition}</disposition><dkim>${dkim}</dkim><spf>${spf}</spf></policy_evaluated></row><identifiers><header_from>${domain}</header_from><envelope_from>${from}</envelope_from></identifiers><auth_results><dkim><domain>${dkim === 'pass' ? domain : from}</domain><selector>${selector}</selector><result>${dkim}</result></dkim><spf><domain>${from}</domain><result>${spf}</result></spf></auth_results></record>`
        const rows = [record(ADDRESSES[0]!, dice.int(8, 90), 'pass', 'pass', 'none', domain, 'dkim')]
        if (domain !== 'emi.example')
          rows.push(
            record(
              `192.0.2.${dice.int(196, 199)}`,
              dice.int(10, domain === 'lea-shop.example' ? 160 : 30),
              'pass',
              dice.chance(0.8) ? 'pass' : 'fail',
              'none',
              'eu-central-1.amazonses.com',
              'ses',
            ),
          )
        if (dice.chance(0.35))
          rows.push(record(`198.51.100.${dice.int(180, 184)}`, dice.int(1, 24), 'fail', 'fail', policy, 'konto-31.invalid', 'x'))
        if (domain === 'lea-shop.example' && dice.chance(0.4))
          rows.push(record('192.0.2.85', dice.int(2, 9), 'fail', 'fail', 'none', 'shopdienst.example', 's1'))
        const source = `<?xml version="1.0"?><feedback><report_metadata><org_name>${org}</org_name><email>noreply@${org.replace(/\s/g, '').toLowerCase()}</email><report_id>${begin}${dice.hex(8)}</report_id><date_range><begin>${begin}</begin><end>${begin + 86_399}</end></date_range></report_metadata><policy_published><domain>${domain}</domain><adkim>r</adkim><aspf>r</aspf><p>${policy}</p><sp>${policy}</sp><pct>100</pct></policy_published>${rows.join('')}</feedback>`
        await storeReport(ctx, { kind: 'dmarc', report: parseDmarc(source) })
      }
    }
    for (const org of ['Google Inc.', 'Microsoft Corporation']) {
      const failures = org === 'Google Inc.' && day === 6 ? 3 : 0
      const source = JSON.stringify({
        'organization-name': org,
        'date-range': {
          'start-datetime': new Date(today - day * DAY).toISOString(),
          'end-datetime': new Date(today - (day - 1) * DAY - 1000).toISOString(),
        },
        'contact-info': 'smtp-tls-reporting@google.com',
        'report-id': `${day}-${org}`,
        policies: [
          {
            policy: {
              'policy-type': 'sts',
              'policy-string': ['version: STSv1', 'mode: enforce'],
              'policy-domain': 'emi.example',
              'mx-host': [HOSTNAME],
            },
            summary: { 'total-successful-session-count': dice.int(20, 90), 'total-failure-session-count': failures },
            ...(failures
              ? {
                  'failure-details': [
                    { 'result-type': 'certificate-expired', 'failed-session-count': failures, 'receiving-mx-hostname': HOSTNAME },
                  ],
                }
              : {}),
          },
        ],
      })
      await storeReport(ctx, { kind: 'tls', report: parseTlsReport(source) })
    }
  }
}

function fillRoundtrip(ctx: Context, now: number) {
  const dice = new Dice(5150)
  const runs: RoundtripRun[] = Array.from({ length: 48 }, (_, index) => {
    const sendMs = Math.round(dice.between(420, 980))
    const slow = index === 17
    return {
      at: now - 4 * MINUTE - index * 30 * MINUTE,
      ok: true,
      sendMs,
      deliverMs: sendMs + Math.round(slow ? 48_000 : dice.between(2200, 5200)),
      spf: 'pass',
      dkim: 'pass',
      dmarc: 'pass',
      error: null,
    }
  })
  ctx.snapshots.put('roundtrip', runs)
}
