import { FAILURES, type FailureCategory } from '../../shared/failures.ts'
import { PROVIDERS } from '../../shared/providers.ts'
import type { ChannelItem, ChannelType, IncidentItem, RuleItem, Severity } from '../../shared/types.ts'
import type { Context } from '../context.ts'
import { count, duration, percent } from '../lib/format.ts'
import { InputError, describeError } from '../lib/http.ts'
import { logger } from '../lib/log.ts'
import { failureCategories, totals } from '../stats.ts'
import { CHANNELS, deliver, isChannelType, type ChannelConfig, type Notice } from './channels.ts'
import { RULES, ruleByType, type Finding, type RuleDefinition } from './rules.ts'

const log = logger('alarm')
const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const CALM = 5 * MINUTE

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

export function toIncident(row: IncidentRow): IncidentItem {
  return {
    id: row.id,
    rule: row.rule,
    subject: row.subject,
    severity: row.severity,
    title: row.title,
    detail: row.detail,
    link: row.link,
    openedAt: row.opened_at,
    updatedAt: row.updated_at,
    resolvedAt: row.resolved_at,
    ackAt: row.ack_at,
    ackBy: row.ack_by,
  }
}

export class AlertEngine {
  readonly #ctx: Context
  #bounces: { id: number; rcpt: string; category: string; provider: string }[] = []
  #flush: NodeJS.Timeout | null = null

  constructor(ctx: Context) {
    this.#ctx = ctx
    this.#install()
    ctx.bus.on('bounce', (bounce) => this.#onBounce(bounce))
  }

  #install() {
    for (const rule of RULES) {
      this.#ctx.db.run('INSERT OR IGNORE INTO rules (type, enabled, severity, params, channels) VALUES (?, ?, ?, ?, ?)', [
        rule.type,
        rule.enabled,
        rule.severity,
        JSON.stringify(rule.defaults),
        '"all"',
      ])
    }
  }

  register() {
    this.#ctx.scheduler.add({
      id: 'system.alerts',
      title: 'Alarmprüfung',
      group: 'system',
      every: () => 30_000,
      run: async () => this.evaluate(),
    })
    this.#ctx.scheduler.add({
      id: 'system.digest',
      title: 'Tagesbericht',
      group: 'system',
      every: () => 5 * MINUTE,
      run: () => this.#maybeDigest(),
    })
  }

  #row(type: string): RuleRow | undefined {
    return this.#ctx.db.get<RuleRow>('SELECT * FROM rules WHERE type = ?', [type])
  }

  #paramsOf(rule: RuleDefinition, row: RuleRow): Record<string, number> {
    return { ...rule.defaults, ...(JSON.parse(row.params) as Record<string, number>) }
  }

  rules(): RuleItem[] {
    const open = new Map(
      this.#ctx.db
        .all<{ rule: string; n: number }>('SELECT rule, count(*) AS n FROM incidents WHERE resolved_at IS NULL GROUP BY rule')
        .map((row) => [row.rule, row.n]),
    )
    return RULES.map((rule) => {
      const row = this.#row(rule.type)!
      return {
        type: rule.type,
        group: rule.group,
        title: rule.title,
        description: rule.description,
        fields: rule.fields,
        enabled: row.enabled === 1,
        severity: row.severity,
        params: this.#paramsOf(rule, row),
        channels: this.#channelIds(row),
        mutedUntil: row.muted_until && row.muted_until > Date.now() ? row.muted_until : null,
        open: open.get(rule.type) ?? 0,
      }
    })
  }

  updateRule(type: string, patch: Partial<Pick<RuleItem, 'enabled' | 'severity' | 'params' | 'channels' | 'mutedUntil'>>): RuleItem | null {
    const rule = ruleByType.get(type)
    const row = this.#row(type)
    if (!rule || !row) return null
    const params = this.#paramsOf(rule, row)
    for (const field of rule.fields) {
      const value = patch.params?.[field.key]
      if (value !== undefined && Number.isFinite(value)) params[field.key] = Math.min(field.max, Math.max(field.min, value))
    }
    this.#ctx.db.run('UPDATE rules SET enabled = ?, severity = ?, params = ?, channels = ?, muted_until = ? WHERE type = ?', [
      patch.enabled ?? row.enabled === 1,
      patch.severity ?? row.severity,
      JSON.stringify(params),
      patch.channels ? JSON.stringify(patch.channels) : row.channels,
      patch.mutedUntil === undefined ? row.muted_until : patch.mutedUntil,
      type,
    ])
    if (patch.enabled === false) {
      this.#ctx.db.run('UPDATE incidents SET resolved_at = ?, updated_at = ? WHERE rule = ? AND resolved_at IS NULL', [
        Date.now(),
        Date.now(),
        type,
      ])
    }
    return this.rules().find((entry) => entry.type === type) ?? null
  }

  evaluate(now = Date.now()): string {
    let opened = 0
    for (const rule of RULES) {
      const row = this.#row(rule.type)
      if (!row?.enabled || !rule.evaluate) continue
      let findings: Finding[] | null
      try {
        findings = rule.evaluate(this.#ctx, this.#paramsOf(rule, row), now)
      } catch (error) {
        log.error(`Regel ${rule.type} ist fehlgeschlagen`, error)
        continue
      }
      if (findings) opened += this.#apply(row, findings, now)
    }
    const open = this.#ctx.db.value<number>('SELECT count(*) FROM incidents WHERE resolved_at IS NULL') ?? 0
    return opened > 0
      ? opened === 1
        ? 'Ein neuer Alarm'
        : `${opened} neue Alarme`
      : open === 0
        ? 'Alles ruhig'
        : open === 1
          ? 'Ein offener Alarm'
          : `${open} offene Alarme`
  }

  #apply(rule: RuleRow, findings: Finding[], now: number): number {
    const { db, bus } = this.#ctx
    const open = db.all<IncidentRow>('SELECT * FROM incidents WHERE rule = ? AND resolved_at IS NULL', [rule.type])
    const bySubject = new Map(open.map((incident) => [incident.subject, incident]))
    let opened = 0
    for (const finding of findings) {
      const severity = finding.severity ?? rule.severity
      const known = bySubject.get(finding.subject)
      bySubject.delete(finding.subject)
      if (known) {
        db.run('UPDATE incidents SET title = ?, detail = ?, severity = ?, updated_at = ?, calm_since = NULL WHERE id = ?', [
          finding.title,
          finding.detail,
          severity,
          now,
          known.id,
        ])
        if (known.severity !== 'critical' && severity === 'critical')
          this.#notifyIncident(rule, { ...known, ...finding, severity, link: finding.link ?? null }, 'incident', now)
        continue
      }
      const { id } = db.run(
        'INSERT INTO incidents (rule, subject, severity, title, detail, link, opened_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [rule.type, finding.subject, severity, finding.title, finding.detail, finding.link ?? null, now, now],
      )
      opened++
      bus.emit('incident', { id, state: 'opened', title: finding.title, severity })
      this.#notifyIncident(rule, db.get<IncidentRow>('SELECT * FROM incidents WHERE id = ?', [id])!, 'incident', now)
    }
    for (const incident of bySubject.values()) {
      if (incident.calm_since === null) {
        db.run('UPDATE incidents SET calm_since = ? WHERE id = ?', [now, incident.id])
      } else if (now - incident.calm_since >= CALM) {
        db.run('UPDATE incidents SET resolved_at = ?, updated_at = ? WHERE id = ?', [now, now, incident.id])
        bus.emit('incident', { id: incident.id, state: 'resolved', title: incident.title, severity: incident.severity })
        this.#notifyIncident(rule, incident, 'resolved', now)
      }
    }
    return opened
  }

  #notifyIncident(
    rule: RuleRow,
    incident: Pick<IncidentRow, 'id' | 'title' | 'detail' | 'severity' | 'link' | 'opened_at'>,
    event: 'incident' | 'resolved',
    now: number,
  ) {
    if (rule.muted_until && rule.muted_until > now) return
    const notice: Notice = {
      event,
      severity: incident.severity,
      title: event === 'resolved' ? `Behoben: ${incident.title}` : incident.title,
      detail: event === 'resolved' ? `Das Problem bestand ${duration(now - incident.opened_at)}.` : incident.detail,
      fields: [],
      link: this.#link(incident.link),
      at: now,
    }
    void this.send(this.#channelIds(rule), notice, incident.id)
  }

  #link(path: string | null): string | null {
    const { publicUrl } = this.#ctx.settings.get('general')
    return path && publicUrl ? `${publicUrl}${path}` : null
  }

  #channelIds(rule: RuleRow): number[] {
    const stored = JSON.parse(rule.channels) as number[] | 'all'
    const existing = this.#ctx.db.all<{ id: number }>('SELECT id FROM channels').map((row) => row.id)
    return stored === 'all' ? existing : stored.filter((id) => existing.includes(id))
  }

  #onBounce(bounce: { id: number; rcpt: string; category: string; provider: string }) {
    const row = this.#row('bounce_any')
    if (!row?.enabled || (row.muted_until && row.muted_until > Date.now())) return
    this.#bounces.push(bounce)
    this.#flush ??= setTimeout(() => this.flushBounces(), MINUTE).unref()
  }

  flushBounces() {
    this.#flush = null
    const bounces = this.#bounces
    this.#bounces = []
    const row = this.#row('bounce_any')
    if (bounces.length === 0 || !row) return
    const first = bounces[0]!
    const reason = (category: string) => FAILURES[category as FailureCategory]?.title ?? 'Unbekannter Grund'
    void this.send(this.#channelIds(row), {
      event: 'bounces',
      severity: row.severity,
      title: bounces.length === 1 ? `Bounce: ${first.rcpt}` : `${count(bounces.length)} neue Bounces`,
      detail: bounces.length === 1 ? `${reason(first.category)} (${PROVIDERS[first.provider] ?? first.provider})` : '',
      fields: bounces.length === 1 ? [] : bounces.slice(0, 10).map((bounce) => [bounce.rcpt, reason(bounce.category)]),
      link: this.#link('/bounces'),
      at: Date.now(),
    })
  }

  channels(): ChannelItem[] {
    return this.#ctx.db.all<ChannelRow>('SELECT * FROM channels ORDER BY id').flatMap((row) => {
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
          lastError: row.last_error,
          lastErrorAt: row.last_error_at,
        },
      ]
    })
  }

  #openConfig(row: ChannelRow): ChannelConfig {
    return JSON.parse(this.#ctx.vault.open(row.config) ?? '{}') as ChannelConfig
  }

  saveChannel(
    id: number | null,
    input: { type: ChannelType; name: string; enabled: boolean; digest: boolean; config: Record<string, string | undefined> },
  ): number {
    const { db, vault } = this.#ctx
    const existing = id === null ? undefined : db.get<ChannelRow>('SELECT * FROM channels WHERE id = ?', [id])
    const before = existing ? this.#openConfig(existing) : {}
    const config: ChannelConfig = {}
    for (const field of CHANNELS[input.type].fields) {
      config[field.key] = (input.config[field.key] ?? before[field.key] ?? '').trim()
      if (!field.optional && !config[field.key]) throw new InputError(`${field.label} fehlt`)
      if (['url', 'server'].includes(field.key) && config[field.key] && !/^https?:\/\/[^\s/]+/i.test(config[field.key]!))
        throw new InputError(`${field.label} muss mit https:// beginnen`)
    }
    const values = [input.type, input.name, vault.seal(JSON.stringify(config)), input.enabled, input.digest]
    if (existing) {
      db.run('UPDATE channels SET type = ?, name = ?, config = ?, enabled = ?, digest = ?, last_error = NULL WHERE id = ?', [
        ...values,
        existing.id,
      ])
      return existing.id
    }
    return db.run('INSERT INTO channels (type, name, config, enabled, digest, created_at) VALUES (?, ?, ?, ?, ?, ?)', [
      ...values,
      Date.now(),
    ]).id
  }

  removeChannel(id: number) {
    this.#ctx.db.run('DELETE FROM channels WHERE id = ?', [id])
  }

  async test(id: number): Promise<string | null> {
    const row = this.#ctx.db.get<ChannelRow>('SELECT * FROM channels WHERE id = ?', [id])
    if (!row) return 'Kanal nicht gefunden'
    return this.#sendTo(row, {
      event: 'test',
      severity: 'info',
      title: 'Relais ist verbunden',
      detail: 'Alarme kommen ab jetzt in diesem Kanal an.',
      fields: [],
      link: this.#link('/alarme'),
      at: Date.now(),
    })
  }

  async send(channelIds: number[], notice: Notice, incident: number | null = null): Promise<void> {
    if (channelIds.length === 0) return
    const rows = this.#ctx.db.all<ChannelRow>('SELECT * FROM channels WHERE enabled = 1').filter((row) => channelIds.includes(row.id))
    await Promise.all(rows.map((row) => this.#sendTo(row, notice, incident, 3)))
  }

  async #sendTo(row: ChannelRow, notice: Notice, incident: number | null = null, tries = 1): Promise<string | null> {
    if (!isChannelType(row.type)) return 'Unbekannte Art'
    const config = this.#openConfig(row)
    let problem: string | null = null
    for (let attempt = 1; attempt <= tries; attempt++) {
      try {
        await deliver(row.type, config, notice)
        problem = null
        break
      } catch (error) {
        problem = describeError(error)
        if (attempt < tries) await new Promise((resolve) => setTimeout(resolve, attempt * 4000).unref())
      }
    }
    const at = Date.now()
    if (problem) {
      log.warn(`Kanal ${row.name}: ${problem}`)
      this.#ctx.db.run('UPDATE channels SET last_error = ?, last_error_at = ? WHERE id = ?', [problem, at, row.id])
    } else {
      this.#ctx.db.run('UPDATE channels SET last_ok_at = ?, last_error = NULL WHERE id = ?', [at, row.id])
    }
    if (this.#ctx.db.get('SELECT 1 FROM channels WHERE id = ?', [row.id])) {
      this.#ctx.db.run('INSERT INTO notifications (at, channel, incident, title, ok, error) VALUES (?, ?, ?, ?, ?, ?)', [
        at,
        row.id,
        incident,
        notice.title,
        problem === null,
        problem,
      ])
    }
    return problem
  }

  async #maybeDigest(): Promise<string> {
    const { enabled, hour } = this.#ctx.settings.get('digest')
    if (!enabled) return 'Ausgeschaltet'
    const now = new Date()
    const today = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`
    if (now.getHours() !== hour || this.#ctx.cursors.get<string>('digest') === today) return `Täglich um ${hour} Uhr`
    this.#ctx.cursors.set('digest', today)
    const targets = this.#ctx.db.all<{ id: number }>('SELECT id FROM channels WHERE enabled = 1 AND digest = 1').map((row) => row.id)
    await this.send(targets, this.digest(now.getTime()))
    return 'Bericht verschickt'
  }

  digest(now = Date.now()): Notice {
    const { db } = this.#ctx
    const sums = totals(db, now - DAY, now)
    const before = totals(db, now - 2 * DAY, now - DAY)
    const final = sums.delivered + sums.bounced
    const causes = failureCategories(db, now - DAY, now).slice(0, 3)
    const open = db.all<IncidentRow>('SELECT * FROM incidents WHERE resolved_at IS NULL ORDER BY opened_at')
    const change =
      before.sent > 0
        ? ` (${sums.sent >= before.sent ? '+' : '−'}${percent(Math.abs(sums.sent - before.sent) / before.sent, 0)} zum Vortag)`
        : ''
    const fields: [string, string][] = [
      ['Gesendet', `${count(sums.sent)}${change}`],
      ['Zugestellt', final > 0 ? percent(sums.delivered / final) : '–'],
      ['Bounces', count(sums.bounced)],
      ['Empfangen', count(sums.received)],
      ['Abgewiesen', count(sums.rejected)],
    ]
    if (causes.length > 0)
      fields.push([
        'Häufigste Gründe',
        causes.map((cause) => `${FAILURES[cause.category as FailureCategory]?.title ?? cause.category} (${count(cause.count)})`).join(', '),
      ])
    if (open.length > 0)
      fields.push([
        'Offene Alarme',
        open
          .slice(0, 5)
          .map((incident) => incident.title)
          .join('\n'),
      ])
    return {
      event: 'digest',
      severity: 'info',
      title: 'Tagesbericht',
      detail:
        open.length === 0
          ? 'Keine offenen Alarme.'
          : `${open.length === 1 ? 'Ein Alarm ist' : `${count(open.length)} Alarme sind`} noch offen.`,
      fields,
      link: this.#link('/'),
      at: now,
    }
  }
}
