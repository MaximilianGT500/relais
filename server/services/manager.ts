import { isUnder } from '../../shared/records.ts'
import { serviceOfHost, sesRegionOf } from '../../shared/routes.ts'
import { isServiceType, SERVICES, type ServiceType } from '../../shared/services.ts'
import { m, type Text } from '../../shared/speech.ts'
import type { ServiceAccount, ServiceDomain, ServiceItem, ServiceSuppressed } from '../../shared/types.ts'
import type { Context } from '../context.ts'
import { randomToken, sameText } from '../lib/crypto.ts'
import { plural } from '../lib/format.ts'
import { InputError } from '../lib/http.ts'
import { logger } from '../lib/log.ts'
import { HookRefused, type HookRequest, type ServiceConfig, type ServiceDriver } from './driver.ts'
import { openDriver } from './index.ts'

const log = logger(m`versand`)
const MINUTE = 60_000

interface ServiceRow {
  id: number
  type: string
  name: string
  config: string
  enabled: number
  hook: string
  created_at: number
}

interface Service {
  id: number
  type: ServiceType
  name: string
  enabled: boolean
  hook: string
  config: ServiceConfig
  driver: ServiceDriver
}

export interface ServiceInput {
  type: ServiceType
  name: string
  enabled: boolean
  config: ServiceConfig
}

type Part = 'account' | 'domains' | 'suppressed' | 'statistics' | 'sets'

const intakeOf = (type: ServiceType, config: ServiceConfig): ServiceItem['intake'] => {
  if (type === 'ses') return config.events === 'webhook' ? 'push' : config.events === 'queue' && config.queueUrl ? 'queue' : 'none'
  return SERVICES[type].pull ? 'pull' : 'push'
}

const isLive = (type: ServiceType, config: ServiceConfig) => (type === 'ses' ? Boolean(config.topics?.trim()) : Boolean(config.connected))

const hidden = (type: ServiceType, config: ServiceConfig): ServiceItem['config'] =>
  Object.fromEntries(
    SERVICES[type].fields.map((field) => [field.key, field.secret ? { set: Boolean(config[field.key]) } : (config[field.key] ?? '')]),
  )

export class SendingServices {
  readonly #ctx: Context
  #services: Service[] = []

  constructor(ctx: Context) {
    this.#ctx = ctx
  }

  async load() {
    await this.#inherit()
    for (const service of this.#services) {
      this.#ctx.scheduler.remove(`sending.${service.id}.`)
      service.driver.close?.()
    }
    const rows = await this.#ctx.db.all<ServiceRow>('SELECT * FROM services ORDER BY id')
    this.#services = rows.flatMap((row) => {
      if (!isServiceType(row.type)) return []
      const config = JSON.parse(this.#ctx.vault.open(row.config) ?? '{}') as ServiceConfig
      return [
        {
          id: row.id,
          type: row.type,
          name: row.name,
          enabled: row.enabled === 1,
          hook: row.hook,
          config,
          driver: openDriver(row.type, config),
        },
      ]
    })
    for (const service of this.#services) if (service.enabled) this.#register(service)
  }

  async #inherit() {
    const { db, vault, config } = this.#ctx
    const stored = await db.value<string>("SELECT value FROM settings WHERE key = 'ses'")
    if (stored) {
      const old = JSON.parse(stored) as Record<string, unknown>
      const text = (key: string) => (typeof old[key] === 'string' ? (old[key] as string) : '')
      if (text('accessKeyId')) {
        await this.#insert(
          {
            type: 'ses',
            name: SERVICES.ses.title,
            enabled: old.enabled === true,
            config: {
              region: text('region') || 'eu-central-1',
              accessKeyId: text('accessKeyId'),
              secretAccessKey: vault.open(text('secretAccessKey')) ?? '',
              events: text('events') || 'none',
              queueUrl: text('queueUrl'),
              topics: Array.isArray(old.topics) ? old.topics.join(' ') : '',
              ...(text('endpoint') ? { endpoint: text('endpoint') } : {}),
            },
          },
          text('hookPath').split('/').at(-1) || randomToken(24),
        )
      }
      await db.run("DELETE FROM settings WHERE key = 'ses'")
    }
    if (!config.SES_ACCESS_KEY_ID || !config.SES_SECRET_ACCESS_KEY) return
    if ((await db.value<number>("SELECT count(*) FROM services WHERE type = 'ses'")) !== 0) return
    await this.#insert({
      type: 'ses',
      name: SERVICES.ses.title,
      enabled: true,
      config: {
        region: config.SES_REGION ?? 'eu-central-1',
        accessKeyId: config.SES_ACCESS_KEY_ID,
        secretAccessKey: config.SES_SECRET_ACCESS_KEY,
        events: 'none',
      },
    })
  }

  #insert(input: ServiceInput, hook = randomToken(24)): Promise<number> {
    return this.#ctx.db.insert('services', {
      type: input.type,
      name: input.name,
      config: this.#ctx.vault.seal(JSON.stringify(input.config)),
      enabled: input.enabled,
      hook,
      created_at: Date.now(),
    })
  }

  async add(input: ServiceInput): Promise<Service> {
    const id = await this.#insert(input)
    await this.load()
    return this.find(id)
  }

  get connected() {
    return this.#services.some((service) => service.enabled)
  }

  active(type?: ServiceType): Service[] {
    return this.#services.filter((service) => service.enabled && (!type || service.type === type))
  }

  find(id: number): Service {
    const found = this.#services.find((service) => service.id === id)
    if (!found) throw new InputError(m`Diesen Versanddienst gibt es nicht mehr`)
    return found
  }

  expects(type: ServiceType): boolean {
    return this.active(type).some((service) => {
      const intake = intakeOf(service.type, service.config)
      return intake === 'pull' || intake === 'queue' || (intake === 'push' && isLive(service.type, service.config))
    })
  }

  hookUrl(service: Service): string {
    return `${this.#ctx.settings.get('general').publicUrl}/hooks/${service.type}/${service.hook}`
  }

  items(admin: boolean): ServiceItem[] {
    const status = this.#ctx.scheduler.status()
    return this.#services.map((service) => {
      const jobs = status.filter((job) => job.id.startsWith(`sending.${service.id}.`))
      const failed = jobs.filter((job) => !job.ok).sort((a, b) => (b.lastErrorAt ?? 0) - (a.lastErrorAt ?? 0))[0]
      return {
        id: service.id,
        type: service.type,
        name: service.name,
        enabled: service.enabled,
        config: hidden(service.type, service.config),
        intake: intakeOf(service.type, service.config),
        live: isLive(service.type, service.config),
        hook: admin && (SERVICES[service.type].push || service.config.events === 'webhook') ? this.hookUrl(service) : null,
        lastOkAt: jobs.reduce<number | null>((latest, job) => (job.lastOkAt && job.lastOkAt > (latest ?? 0) ? job.lastOkAt : latest), null),
        lastError: failed?.lastError ?? null,
        lastErrorAt: failed?.lastErrorAt ?? null,
        lastEventAt: this.#ctx.cursors.get<number>(`service.${service.id}.event`),
      }
    })
  }

  #clean(type: ServiceType, input: ServiceConfig, before: ServiceConfig): ServiceConfig {
    const clean: ServiceConfig = { ...before }
    for (const field of SERVICES[type].fields) {
      const given = input[field.key]?.trim()
      const value = given || (field.secret || given === undefined ? (before[field.key] ?? '') : '')
      const chosen = value || (field.options?.[0]?.[0] ?? '')
      if (!chosen && !field.optional) throw new InputError(m`${field.label} fehlt`)
      if (field.options && field.key !== 'region' && !field.options.some(([option]) => option === chosen))
        throw new InputError(m`${field.label} ist ungültig`)
      if (field.key === 'region' && !/^[a-z0-9-]{2,30}$/.test(chosen)) throw new InputError(m`${field.label} ist ungültig`)
      clean[field.key] = chosen
    }
    if (clean.queueUrl && !/^https:\/\/[^\s/]+/.test(clean.queueUrl))
      throw new InputError(m`Die Adresse der Warteschlange muss mit https:// beginnen`)
    if (type === 'ses' && clean.events === 'queue' && !clean.queueUrl) throw new InputError(m`Die Adresse der SQS-Warteschlange fehlt`)
    return clean
  }

  async save(id: number | null, input: ServiceInput, endpoint?: string): Promise<number> {
    const { db, vault } = this.#ctx
    const known = id === null ? null : this.find(id)
    if (known && known.type !== input.type) throw new InputError(m`Der Dienst einer Verbindung lässt sich nicht ändern`)
    const config = this.#clean(input.type, input.config, known?.config ?? (endpoint ? { endpoint } : {}))
    if (input.enabled) {
      const driver = openDriver(input.type, config)
      try {
        await driver.account()
      } finally {
        driver.close?.()
      }
    }
    const name = input.name.trim() || SERVICES[input.type].title
    const saved = known?.id ?? (await this.#insert({ ...input, name, config }))
    if (known)
      await db.run('UPDATE services SET name = ?, config = ?, enabled = ? WHERE id = ?', [
        name,
        vault.seal(JSON.stringify(config)),
        input.enabled,
        known.id,
      ])
    await this.load()
    return saved
  }

  async #patch(service: Service, patch: ServiceConfig) {
    service.config = { ...service.config, ...patch }
    await this.#ctx.db.run('UPDATE services SET config = ? WHERE id = ?', [
      this.#ctx.vault.seal(JSON.stringify(service.config)),
      service.id,
    ])
    service.driver.close?.()
    service.driver = openDriver(service.type, service.config)
  }

  async remove(id: number): Promise<string> {
    const service = this.find(id)
    await this.#ctx.db.run('DELETE FROM services WHERE id = ?', [id])
    for (const key of this.#ctx.snapshots.keys(`service.${id}.`)) await this.#ctx.snapshots.remove(key)
    await this.#ctx.cursors.remove(`service.${id}.cursor`)
    await this.#ctx.cursors.remove(`service.${id}.event`)
    await this.load()
    this.#ctx.scheduler.remove(`sending.${id}.`)
    return service.name
  }

  async connect(id: number): Promise<string> {
    const service = this.find(id)
    const { publicUrl } = this.#ctx.settings.get('general')
    if (!service.driver.connect) throw new InputError(m`${service.name} braucht keine Einrichtung`)
    if (!/^https:\/\//.test(publicUrl))
      throw new InputError(m`Trage zuerst unter „Einstellungen“ die öffentliche Adresse von Relais ein. Sie muss mit https:// beginnen.`)
    const learned = await service.driver.connect(this.hookUrl(service))
    await this.#patch(service, { ...learned, connected: String(Date.now()) })
    return service.name
  }

  async receive(type: string, token: string, request: HookRequest): Promise<boolean> {
    const service = this.#services.find((entry) => entry.type === type && sameText(entry.hook, token))
    if (!service?.enabled || !service.driver.receive) return false
    const answer = await service.driver.receive(request)
    if (answer.config) {
      await this.#patch(service, answer.config)
      log.info(m`${service.name}: Verbindung bestätigt`)
    }
    if (answer.events.length > 0 || !answer.config) await this.#touch(service)
    if (answer.events.length > 0) await this.#ctx.sending.ingest(service, answer.events)
    return true
  }

  #touch(service: Pick<Service, 'id'>, at = Date.now()) {
    return this.#ctx.cursors.set(`service.${service.id}.event`, at)
  }

  key(id: number, part: Part) {
    return `service.${id}.${part}`
  }

  standing(host: string, sender: string): { service: Pick<Service, 'id' | 'name'>; state: 'verified' | 'pending' | 'missing' } | null {
    const type = serviceOfHost(host)
    if (!type) return null
    const region = sesRegionOf(host)
    const domain = sender.split('@').at(-1)!.toLowerCase()
    let best: ReturnType<SendingServices['standing']> = null
    for (const service of this.active(type)) {
      if (type === 'ses' && region !== service.config.region) continue
      const known = this.#ctx.snapshots.data<ServiceDomain[]>(this.key(service.id, 'domains'))
      if (!known || !service.driver.domains) continue
      const matching = known.filter((entry) => entry.name.toLowerCase() === sender.toLowerCase() || isUnder(domain, entry.name))
      const state = matching.some((entry) => entry.state === 'verified') ? 'verified' : matching.length > 0 ? 'pending' : 'missing'
      const found = { service: { id: service.id, name: service.name }, state } as const
      if (state === 'verified') return found
      if (!best || state === 'pending') best = found
    }
    return best
  }

  domains(): { service: Pick<Service, 'id' | 'type' | 'name'>; domain: ServiceDomain }[] {
    return this.active().flatMap((service) =>
      (this.#ctx.snapshots.data<ServiceDomain[]>(this.key(service.id, 'domains')) ?? []).map((domain) => ({
        service: { id: service.id, type: service.type, name: service.name },
        domain,
      })),
    )
  }

  async refresh(id: number, part: Exclude<Part, 'sets'>): Promise<Text> {
    const { driver } = this.find(id)
    const { snapshots, gauges } = this.#ctx
    if (part === 'account') {
      const account = await driver.account()
      await snapshots.put(this.key(id, part), account)
      const record = async (metric: string, value: number | null) => {
        if (value !== null) await gauges.record(`service.${metric}`, value, String(id), Date.now(), 5 * MINUTE)
      }
      await record('used', account.quota?.used ?? null)
      await record('bounce_rate', account.bounceRate)
      await record('complaint_rate', account.complaintRate)
      return quotaNote(account)
    }
    if (part === 'domains') {
      const domains = (await driver.domains?.()) ?? []
      await snapshots.put(
        this.key(id, part),
        domains.sort((a, b) => a.name.localeCompare(b.name)),
      )
      if (driver.sets) await snapshots.put(this.key(id, 'sets'), await driver.sets())
      return plural(domains.length, m`Domain`, m`Domains`)
    }
    if (part === 'suppressed') {
      const entries = ((await driver.suppressed?.()) ?? []).sort((a, b) => (b.at ?? 0) - (a.at ?? 0))
      await snapshots.put(this.key(id, part), entries satisfies ServiceSuppressed[])
      return plural(entries.length, m`gesperrte Adresse`, m`gesperrte Adressen`)
    }
    const points = (await driver.statistics?.()) ?? []
    await snapshots.put(this.key(id, part), points)
    return plural(points.length, m`Messpunkt`, m`Messpunkte`)
  }

  async #pull(service: Service, signal: AbortSignal): Promise<Text> {
    const key = `service.${service.id}.cursor`
    const { events, cursor, done } = await service.driver.pull!(this.#ctx.cursors.get(key), signal)
    const added = events.length > 0 ? await this.#ctx.sending.ingest(service, events) : 0
    if (cursor !== undefined && cursor !== null) await this.#ctx.cursors.set(key, cursor)
    if (added > 0) await this.#touch(service)
    await done?.()
    return plural(added, m`neues Ereignis`, m`neue Ereignisse`)
  }

  #register(service: Service) {
    const { scheduler } = this.#ctx
    const add = (part: string, title: Text, every: number, run: (signal: AbortSignal) => Promise<Text>) =>
      scheduler.add({
        id: `sending.${service.id}.${part}`,
        title: m`${service.name}: ${title}`,
        group: 'sending',
        every: () => every,
        timeout: 5 * MINUTE,
        run,
      })
    add('account', m`Konto`, 5 * MINUTE, () => this.refresh(service.id, 'account'))
    if (service.driver.pull) add('events', m`Ereignisse`, service.type === 'ses' ? 1000 : MINUTE, (signal) => this.#pull(service, signal))
    if (service.driver.domains) add('domains', m`Domains`, 30 * MINUTE, () => this.refresh(service.id, 'domains'))
    if (service.driver.suppressed) add('suppressed', m`Sperrliste`, 15 * MINUTE, () => this.refresh(service.id, 'suppressed'))
    if (service.driver.statistics) add('statistics', m`Statistik`, 10 * MINUTE, () => this.refresh(service.id, 'statistics'))
  }

  close() {
    for (const service of this.#services) service.driver.close?.()
  }
}

function quotaNote({ quota }: ServiceAccount): Text {
  if (!quota) return m`Konto ist erreichbar`
  const used = quota.limit === null ? m`${quota.used} Nachrichten` : m`${quota.used} von ${quota.limit} Nachrichten`
  if (quota.period === 'rolling') return m`${used} in 24 Stunden`
  return quota.period === 'day' ? m`${used} heute` : m`${used} in diesem Monat`
}

export { HookRefused }
