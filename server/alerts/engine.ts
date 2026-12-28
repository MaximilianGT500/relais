import { FAILURES, type FailureCategory } from '../../shared/failures.ts'
import { PROVIDERS } from '../../shared/providers.ts'
import { judge } from '../../shared/roundtrips.ts'
import { routeTitle } from '../../shared/routes.ts'
import { m, packText, unpackText, type Text } from '../../shared/speech.ts'
import type { ChannelItem, ChannelType, IncidentItem, RuleItem, Severity } from '../../shared/types.ts'
import type { Context } from '../context.ts'
import { duration, joined, percent, plural } from '../lib/format.ts'
import { InputError, describeError } from '../lib/http.ts'
import { logger } from '../lib/log.ts'
import { speechOf } from '../lib/speech.ts'
import type { Settings } from '../settings.ts'
import { failureCategories, totals } from '../stats.ts'
import { CHANNELS, deliver, isChannelType, spoken, type ChannelConfig, type Notice } from './channels.ts'
import { RULES, ruleByType, type Finding, type RuleDefinition } from './rules.ts'

const log = logger(m`alarm`)
const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const CALM = 5 * MINUTE
const HELD = { key: 'alerts.held', most: 300, shown: 15 }

interface RuleRow {
  type: string
  enabled: number
  severity: Severity
  params: string
  channels: string
  muted_until: number | null
}

interface ChannelRow {
  id: number
  type: string
  name: string
  config: string
  enabled: number
  digest: number
  last_ok_at: number | null
  last_error: string | null
  last_error_at: number | null
}

interface IncidentRow {
  id: number
  rule: string
  subject: string
  severity: Severity
  title: string
  detail: string
  link: string | null
  opened_at: number
  updated_at: number
  calm_since: number | null
  resolved_at: number | null
  ack_at: number | null
  ack_by: string | null
}

interface Held {
  channels: number[]
  incident: number | null
  notice: Notice
}

export function isQuiet({ enabled, from, to }: Settings['quiet'], at: number): boolean {
  if (!enabled || from === to) return false
  const hour = new Date(at).getHours()
  return from < to ? hour >= from && hour < to : hour >= from || hour < to
}

function condense(held: Held[]): { count: number; fields: [Text, Text][] } {
  const rows = new Map<string, { title: Text; opened: number | null; resolved: number | null }>()
  held.forEach(({ incident, notice }, index) => {
    const key = incident === null ? `single ${index}` : `incident ${incident}`
    const known = rows.get(key)
    if (notice.event === 'resolved')
      rows.set(key, { title: known?.title ?? notice.title, opened: known?.opened ?? null, resolved: notice.at })
    else rows.set(key, { title: notice.title, opened: known?.opened ?? notice.at, resolved: null })
  })
  const clock = (at: number): Text => ({ at, form: 'time' })
  const lines = [...rows.values()].map(({ title, opened, resolved }): [Text, Text] => [
    title,
    opened === null
      ? clock(resolved!)
      : resolved === null
        ? m`Seit ${clock(opened)} Uhr`
        : m`Von ${clock(opened)} bis ${clock(resolved)} Uhr, behoben`,
  ])
  const more = lines.length - HELD.shown
  const rest: [Text, Text][] = more > 0 ? [[m`Außerdem`, plural(more, m`weitere Meldung`, m`weitere Meldungen`)]] : []
  return { count: lines.length, fields: [...lines.slice(0, HELD.shown), ...rest] }
}

export function toIncident(row: IncidentRow): IncidentItem {
  return {
    id: row.id,
    rule: row.rule,
    subject: row.subject,
    severity: row.severity,
    title: unpackText(row.title),
    detail: unpackText(row.detail),
    link: row.link,
    openedAt: row.opened_at,
    updatedAt: row.updated_at,
    resolvedAt: row.resolved_at,
    ackAt: row.ack_at,
    ackBy: row.ack_by,
  }
}

function chosen(rule: RuleRow, existing: number[]): number[] {
  const stored = JSON.parse(rule.channels) as number[] | 'all'
  return stored === 'all' ? existing : stored.filter((id) => existing.includes(id))
}

export class AlertEngine {
  readonly #ctx: Context
  #bounces: { id: number; rcpt: string; category: string; provider: string }[] = []
  #flush: NodeJS.Timeout | null = null
  #held: Held[] | null = null

  constructor(ctx: Context) {
    this.#ctx = ctx
    ctx.bus.on('bounce', (bounce) => this.#onBounce(bounce))
  }

  async install() {
    for (const rule of RULES) {
      await this.#ctx.db.run(
        'INSERT INTO rules (type, enabled, severity, params, channels) VALUES (?, ?, ?, ?, ?) ON CONFLICT (type) DO NOTHING',
        [rule.type, rule.enabled, rule.severity, JSON.stringify(rule.defaults), '"all"'],
      )
    }
  }

  register() {
    this.#ctx.scheduler.add({
      id: 'system.alerts',
      title: m`Alarmprüfung`,
      group: 'system',
      every: () => 30_000,
      run: async () => this.evaluate(),
    })
    this.#ctx.scheduler.add({
      id: 'system.digest',
      title: m`Tagesbericht`,
      group: 'system',
      every: () => 5 * MINUTE,
      run: () => this.#maybeDigest(),
    })
  }

  #row(type: string): Promise<RuleRow | undefined> {
    return this.#ctx.db.get<RuleRow>('SELECT * FROM rules WHERE type = ?', [type])
  }

  #paramsOf(rule: RuleDefinition, row: RuleRow): Record<string, number> {
    return { ...rule.defaults, ...(JSON.parse(row.params) as Record<string, number>) }
  }

  async rules(): Promise<RuleItem[]> {
    const open = new Map(
      (
        await this.#ctx.db.all<{ rule: string; n: number }>(
          'SELECT rule, count(*) AS n FROM incidents WHERE resolved_at IS NULL GROUP BY rule',
        )
      ).map((row) => [row.rule, row.n]),
    )
    const rows = new Map((await this.#ctx.db.all<RuleRow>('SELECT * FROM rules')).map((row) => [row.type, row]))
    const channels = await this.#channelList()
    return RULES.map((rule) => {
      const row = rows.get(rule.type)!
      return {
        type: rule.type,
        group: rule.group,
        title: rule.title,
        description: rule.description,
        fields: rule.fields,
        enabled: row.enabled === 1,
        severity: row.severity,
        params: this.#paramsOf(rule, row),
        channels: chosen(row, channels),
        mutedUntil: row.muted_until && row.muted_until > Date.now() ? row.muted_until : null,
        open: open.get(rule.type) ?? 0,
      }
    })
  }

  async updateRule(
    type: string,
    patch: Partial<Pick<RuleItem, 'enabled' | 'severity' | 'params' | 'channels' | 'mutedUntil'>>,
  ): Promise<RuleItem | null> {
    const rule = ruleByType.get(type)
    const row = await this.#row(type)
    if (!rule || !row) return null
    const params = this.#paramsOf(rule, row)
    for (const field of rule.fields) {
      const value = patch.params?.[field.key]
      if (value !== undefined && Number.isFinite(value)) params[field.key] = Math.min(field.max, Math.max(field.min, value))
    }
    await this.#ctx.db.run('UPDATE rules SET enabled = ?, severity = ?, params = ?, channels = ?, muted_until = ? WHERE type = ?', [
      patch.enabled ?? row.enabled === 1,
      patch.severity ?? row.severity,
      JSON.stringify(params),
      patch.channels ? JSON.stringify(patch.channels) : row.channels,
      patch.mutedUntil === undefined ? row.muted_until : patch.mutedUntil,
      type,
    ])
    if (patch.enabled === false) {
      await this.#ctx.db.run('UPDATE incidents SET resolved_at = ?, updated_at = ? WHERE rule = ? AND resolved_at IS NULL', [
        Date.now(),
        Date.now(),
        type,
      ])
    }
    return (await this.rules()).find((entry) => entry.type === type) ?? null
  }

  async evaluate(now = Date.now()): Promise<Text> {
    let opened = 0
    for (const rule of RULES) {
      const row = await this.#row(rule.type)
      if (!row?.enabled || !rule.evaluate) continue
      let findings: Finding[] | null
      try {
        findings = await rule.evaluate(this.#ctx, this.#paramsOf(rule, row), now)
      } catch (error) {
        log.error(m`Regel ${rule.type} ist fehlgeschlagen`, error)
        continue
      }
      if (findings) opened += await this.#apply(row, findings, now)
    }
    await this.#deliverHeld(now)
    const open = (await this.#ctx.db.value<number>('SELECT count(*) FROM incidents WHERE resolved_at IS NULL')) ?? 0
    return opened > 0
      ? opened === 1
        ? m`Ein neuer Alarm`
        : m`${opened} neue Alarme`
      : open === 0
        ? m`Alles ruhig`
        : open === 1
          ? m`Ein offener Alarm`
          : m`${open} offene Alarme`
  }

  async #apply(rule: RuleRow, findings: Finding[], now: number): Promise<number> {
    const { db, bus } = this.#ctx
    const open = await db.all<IncidentRow>('SELECT * FROM incidents WHERE rule = ? AND resolved_at IS NULL', [rule.type])
    const bySubject = new Map(open.map((incident) => [incident.subject, incident]))
    let opened = 0
    for (const finding of findings) {
      const severity = finding.severity ?? rule.severity
      const known = bySubject.get(finding.subject)
      bySubject.delete(finding.subject)
      if (known) {
        await db.run('UPDATE incidents SET title = ?, detail = ?, severity = ?, updated_at = ?, calm_since = NULL WHERE id = ?', [
          packText(finding.title),
          packText(finding.detail),
          severity,
          now,
          known.id,
        ])
        if (known.severity !== 'critical' && severity === 'critical')
          await this.#notifyIncident(
            rule,
            { id: known.id, openedAt: known.opened_at, ...finding, severity, link: finding.link ?? null },
            'incident',
            now,
          )
        continue
      }
      const id = await db.insert('incidents', {
        rule: rule.type,
        subject: finding.subject,
        severity,
        title: packText(finding.title),
        detail: packText(finding.detail),
        link: finding.link ?? null,
        opened_at: now,
        updated_at: now,
      })
      opened++
      bus.emit('incident', { id, state: 'opened', title: finding.title, severity })
      await this.#notifyIncident(rule, { id, openedAt: now, ...finding, severity, link: finding.link ?? null }, 'incident', now)
    }
    for (const incident of bySubject.values()) {
      if (incident.calm_since === null) {
        await db.run('UPDATE incidents SET calm_since = ? WHERE id = ?', [now, incident.id])
      } else if (now - incident.calm_since >= CALM) {
        await db.run('UPDATE incidents SET resolved_at = ?, updated_at = ? WHERE id = ?', [now, now, incident.id])
        bus.emit('incident', { id: incident.id, state: 'resolved', title: unpackText(incident.title), severity: incident.severity })
        await this.#notifyIncident(rule, toIncident(incident), 'resolved', now)
      }
    }
    return opened
  }

  async #notifyIncident(
    rule: RuleRow,
    incident: Pick<IncidentItem, 'id' | 'title' | 'detail' | 'severity' | 'link' | 'openedAt'>,
    event: 'incident' | 'resolved',
    now: number,
  ) {
    if (rule.muted_until && rule.muted_until > now) return
    const notice: Notice = {
      event,
      severity: incident.severity,
      title: event === 'resolved' ? m`Behoben: ${incident.title}` : incident.title,
      detail: event === 'resolved' ? m`Das Problem bestand ${duration(now - incident.openedAt)}.` : incident.detail,
      fields: [],
      link: this.#link(incident.link),
      at: now,
    }
    this.#dispatch(await this.#channelIds(rule), notice, incident.id)
  }

  #dispatch(channels: number[], notice: Notice, incident: number | null = null) {
    if (notice.severity !== 'critical' && isQuiet(this.#ctx.settings.get('quiet'), notice.at)) {
      void this.#hold({ channels, incident, notice }).catch((error) => log.error(m`Meldung ließ sich nicht aufheben`, error))
      return
    }
    void this.send(channels, notice, incident).catch((error) => log.error(m`Benachrichtigung ließ sich nicht verschicken`, error))
  }

  async #hold(entry: Held) {
    if (entry.channels.length === 0) return
    this.#held = [...this.#waiting(), entry].slice(-HELD.most)
    await this.#ctx.cursors.set(HELD.key, this.#held)
  }

  #waiting(): Held[] {
    this.#held ??= this.#ctx.cursors.get<Held[]>(HELD.key) ?? []
    return this.#held
  }

  async #deliverHeld(now: number) {
    const quiet = this.#ctx.settings.get('quiet')
    const held = this.#waiting()
    if (held.length === 0 || isQuiet(quiet, now)) return
    this.#held = []
    await this.#ctx.cursors.remove(HELD.key)
    for (const id of new Set(held.flatMap((entry) => entry.channels))) {
      const own = held.filter((entry) => entry.channels.includes(id))
      const [first] = own
      const { count, fields } = condense(own)
      const notice: Notice =
        own.length === 1
          ? first!.notice
          : {
              event: 'quiet',
              severity: own.some((entry) => entry.notice.severity === 'warning') ? 'warning' : 'info',
              title: m`Ruhezeit: ${plural(count, m`Meldung`, m`Meldungen`)}`,
              detail: m`Das ist seit ${{ at: first!.notice.at, form: 'time' }} Uhr passiert.`,
              fields,
              link: this.#link('/alarme'),
              at: now,
            }
      void this.send([id], notice).catch((error) => log.error(m`Benachrichtigung ließ sich nicht verschicken`, error))
    }
  }

  #link(path: string | null): string | null {
    const { publicUrl } = this.#ctx.settings.get('general')
    return path && publicUrl ? `${publicUrl}${path}` : null
  }

  async #channelList(): Promise<number[]> {
    return (await this.#ctx.db.all<{ id: number }>('SELECT id FROM channels ORDER BY id')).map((row) => row.id)
  }

  async #channelIds(rule: RuleRow): Promise<number[]> {
    return chosen(rule, await this.#channelList())
  }

  #onBounce(bounce: { id: number; rcpt: string; category: string; provider: string }) {
    this.#bounces.push(bounce)
    this.#flush ??= setTimeout(() => void this.flushBounces(), MINUTE).unref()
  }

  async flushBounces() {
    this.#flush = null
    const bounces = this.#bounces
    this.#bounces = []
    const row = await this.#row('bounce_any')
    if (bounces.length === 0 || !row?.enabled || (row.muted_until && row.muted_until > Date.now())) return
    const first = bounces[0]!
    const reason = (category: string) => FAILURES[category as FailureCategory]?.title ?? m`Unbekannter Grund`
    this.#dispatch(await this.#channelIds(row), {
      event: 'bounces',
      severity: row.severity,
      title: bounces.length === 1 ? m`Bounce: ${first.rcpt}` : m`${bounces.length} neue Bounces`,
      detail: bounces.length === 1 ? m`${reason(first.category)} (${PROVIDERS[first.provider] ?? first.provider})` : '',
      fields: bounces.length === 1 ? [] : bounces.slice(0, 10).map((bounce) => [bounce.rcpt, reason(bounce.category)]),
      link: this.#link('/bounces'),
      at: Date.now(),
    })
  }

  async channels(): Promise<ChannelItem[]> {
    return (await this.#ctx.db.all<ChannelRow>('SELECT * FROM channels ORDER BY id')).flatMap((row) => {
      if (!isChannelType(row.type)) return []
      const config = this.#openConfig(row)
      return [
        {
          id: row.id,
          type: row.type,
          name: row.name,
          enabled: row.enabled === 1,
          digest: row.digest === 1,
          config: Object.fromEntries(
            CHANNELS[row.type].fields.map((field) => [
              field.key,
              field.secret ? { set: Boolean(config[field.key]) } : (config[field.key] ?? ''),
            ]),
          ),
          lastOkAt: row.last_ok_at,
          lastError: unpackText(row.last_error),
          lastErrorAt: row.last_error_at,
        },
      ]
    })
  }

  #openConfig(row: ChannelRow): ChannelConfig {
    return JSON.parse(this.#ctx.vault.open(row.config) ?? '{}') as ChannelConfig
  }

  async saveChannel(
    id: number | null,
    input: { type: ChannelType; name: string; enabled: boolean; digest: boolean; config: Record<string, string | undefined> },
  ): Promise<number> {
    const { db, vault } = this.#ctx
    const existing = id === null ? undefined : await db.get<ChannelRow>('SELECT * FROM channels WHERE id = ?', [id])
    const before = existing ? this.#openConfig(existing) : {}
    const config: ChannelConfig = {}
    for (const field of CHANNELS[input.type].fields) {
      config[field.key] = (input.config[field.key] ?? before[field.key] ?? '').trim()
      if (!field.optional && !config[field.key]) throw new InputError(m`${field.label} fehlt`)
      if (['url', 'server'].includes(field.key) && config[field.key] && !/^https?:\/\/[^\s/]+/i.test(config[field.key]!))
        throw new InputError(m`${field.label} muss mit http:// oder https:// beginnen`)
    }
    const values = {
      type: input.type,
      name: input.name,
      config: vault.seal(JSON.stringify(config)),
      enabled: input.enabled,
      digest: input.digest,
    }
    if (existing) {
      await db.run(
        'UPDATE channels SET type = :type, name = :name, config = :config, enabled = :enabled, digest = :digest, last_error = NULL WHERE id = :id',
        { ...values, id: existing.id },
      )
      return existing.id
    }
    return db.insert('channels', { ...values, created_at: Date.now() })
  }

  async removeChannel(id: number) {
    await this.#ctx.db.run('DELETE FROM channels WHERE id = ?', [id])
  }

  async test(id: number): Promise<Text | null> {
    const row = await this.#ctx.db.get<ChannelRow>('SELECT * FROM channels WHERE id = ?', [id])
    if (!row) return m`Kanal nicht gefunden`
    return this.#sendTo(row, {
      event: 'test',
      severity: 'info',
      title: m`Relais ist verbunden`,
      detail: m`Alarme kommen ab jetzt in diesem Kanal an.`,
      fields: [],
      link: this.#link('/alarme'),
      at: Date.now(),
    })
  }

  async send(channelIds: number[], notice: Notice, incident: number | null = null): Promise<void> {
    if (channelIds.length === 0) return
    const rows = (await this.#ctx.db.all<ChannelRow>('SELECT * FROM channels WHERE enabled = 1')).filter((row) =>
      channelIds.includes(row.id),
    )
    await Promise.all(rows.map((row) => this.#sendTo(row, notice, incident, 3)))
  }

  async #sendTo(row: ChannelRow, notice: Notice, incident: number | null = null, tries = 1): Promise<Text | null> {
    if (!isChannelType(row.type)) return m`Unbekannte Art`
    const config = this.#openConfig(row)
    let problem: Text | null = null
    const speech = speechOf(this.#ctx.settings.get('general').language)
    for (let attempt = 1; attempt <= tries; attempt++) {
      try {
        await deliver(row.type, config, spoken(notice, speech))
        problem = null
        break
      } catch (error) {
        problem = describeError(error)
        if (attempt < tries) await new Promise((resolve) => setTimeout(resolve, attempt * 4000).unref())
      }
    }
    const at = Date.now()
    if (problem) {
      log.warn(m`Kanal ${row.name}: ${problem}`)
      await this.#ctx.db.run('UPDATE channels SET last_error = ?, last_error_at = ? WHERE id = ?', [packText(problem), at, row.id])
    } else {
      await this.#ctx.db.run('UPDATE channels SET last_ok_at = ?, last_error = NULL WHERE id = ?', [at, row.id])
    }
    if (await this.#ctx.db.get('SELECT 1 FROM channels WHERE id = ?', [row.id])) {
      await this.#ctx.db.run('INSERT INTO notifications (at, channel, incident, title, ok, error) VALUES (?, ?, ?, ?, ?, ?)', [
        at,
        row.id,
        incident,
        packText(notice.title),
        problem === null,
        packText(problem),
      ])
    }
    return problem
  }

  async #maybeDigest(): Promise<Text> {
    const { enabled, hour } = this.#ctx.settings.get('digest')
    if (!enabled) return m`Ausgeschaltet`
    const now = new Date()
    const today = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`
    if (now.getHours() !== hour || this.#ctx.cursors.get<string>('digest') === today) return m`Täglich um ${hour} Uhr`
    await this.#ctx.cursors.set('digest', today)
    const targets = (await this.#ctx.db.all<{ id: number }>('SELECT id FROM channels WHERE enabled = 1 AND digest = 1')).map(
      (row) => row.id,
    )
    await this.send(targets, await this.digest(now.getTime()))
    return m`Bericht verschickt`
  }

  async digest(now = Date.now()): Promise<Notice> {
    const { db } = this.#ctx
    const sums = await totals(db, now - DAY, now)
    const before = await totals(db, now - 2 * DAY, now - DAY)
    const final = sums.delivered + sums.bounced
    const causes = (await failureCategories(db, now - DAY, now)).slice(0, 3)
    const open = await db.all<IncidentRow>('SELECT * FROM incidents WHERE resolved_at IS NULL ORDER BY opened_at')
    const share = before.sent > 0 ? (sums.sent - before.sent) / before.sent : null
    const fields: [Text, Text][] = [
      [m`Gesendet`, share === null ? m`${sums.sent}` : m`${sums.sent} (${share < 0 ? '−' : '+'}${percent(Math.abs(share), 0)} zum Vortag)`],
      [m`Zugestellt`, final > 0 ? percent(sums.delivered / final) : '–'],
      [m`Bounces`, m`${sums.bounced}`],
      [m`Empfangen`, m`${sums.received}`],
      [m`Abgewiesen`, m`${sums.rejected}`],
    ]
    if (causes.length > 0)
      fields.push([
        m`Häufigste Gründe`,
        joined(causes.map((cause) => m`${FAILURES[cause.category as FailureCategory]?.title ?? cause.category} (${cause.count})`)),
      ])
    const tests = this.#ctx.roundtrips.all().flatMap(({ id, name, enabled, config }) => {
      const runs = this.#ctx.roundtrips.runs(id).filter((run) => run.at >= now - DAY)
      if (!enabled || runs.length === 0) return []
      const good = runs.filter((run) => judge(run, { seconds: config.seconds }) === 'good')
      const mean = good.reduce((sum, run) => sum + (run.deliverMs ?? 0), 0) / good.length
      return [
        good.length > 0
          ? m`${name}: ${good.length} von ${runs.length} pünktlich, im Schnitt nach ${duration(mean)}`
          : m`${name}: ${good.length} von ${runs.length} pünktlich`,
      ]
    })
    if (tests.length > 0) fields.push([m`Testnachrichten`, joined(tests, '\n')])
    const moves = this.#ctx.fallbacks
      .known()
      .flatMap(({ route, item }) => (item.move ? [m`${routeTitle(route.host)} weicht auf ${item.move.target} aus`] : []))
    if (moves.length > 0) fields.push([m`Ausweichwege`, joined(moves, '\n')])
    if (open.length > 0)
      fields.push([
        m`Offene Alarme`,
        joined(
          open.slice(0, 5).map((incident) => unpackText(incident.title)),
          '\n',
        ),
      ])
    return {
      event: 'digest',
      severity: 'info',
      title: m`Tagesbericht`,
      detail: open.length === 0 ? m`Keine offenen Alarme.` : m`${plural(open.length, m`Alarm ist noch offen`, m`Alarme sind noch offen`)}.`,
      fields,
      link: this.#link('/'),
      at: now,
    }
  }
}
