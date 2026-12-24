import { canonical, type PlannedSet } from '../../../shared/records.ts'
import { m } from '../../../shared/speech.ts'
import { totpCode } from '../../lib/crypto.ts'
import {
  DnsApiError,
  DnsHttp,
  asciiName,
  groupRecords,
  operationsFor,
  type DnsClient,
  type NativeRecord,
  type RecordDraft,
  type ZoneRef,
} from '../client.ts'

interface InwxAnswer<T> {
  code: number
  msg: string
  reason?: string
  resData?: T
}

interface InwxRecord {
  id: number | string
  name: string
  type: string
  content: string
  ttl: number
  prio?: number
}

function valueOf({ type, content, prio }: InwxRecord): string {
  if (type === 'TXT') return content
  if (type === 'MX' || type === 'SRV') return canonical(type, `${prio ?? 0} ${content}`)
  return canonical(type, content)
}

export class InwxClient extends DnsHttp implements DnsClient {
  readonly #url: string
  readonly #login: { user: string; pass: string }
  readonly #secret: string
  #cookie: string | null = null

  constructor(user: string, password: string, secret = '', url = 'https://api.domrobot.com/jsonrpc/') {
    super('inwx')
    this.#login = { user, pass: password }
    this.#secret = secret
    this.#url = url
  }

  protected explain(): string | null {
    return null
  }

  async #post<T>(method: string, params: Record<string, unknown>): Promise<InwxAnswer<T>> {
    const { body, headers } = await this.call<InwxAnswer<T>>(this.#url, {
      method: 'POST',
      headers: this.#cookie ? { cookie: this.#cookie } : {},
      json: { method, params },
    })
    const cookies = [headers['set-cookie'] ?? []].flat().map((entry) => entry.split(';')[0]!)
    if (cookies.length > 0) this.#cookie = cookies.join('; ')
    if (!body) throw new DnsApiError(m`INWX antwortet nicht im erwarteten Format`)
    return body
  }

  async #open() {
    this.#cookie = null
    const answer = await this.#post<{ tfa?: string }>('account.login', { ...this.#login, lang: 'de' })
    if (answer.code !== 1000) throw new DnsApiError(m`INWX akzeptiert Benutzer oder Passwort nicht`, 401)
    if (!answer.resData?.tfa || answer.resData.tfa === '0') return
    if (!this.#secret) throw new DnsApiError(m`Bei INWX ist die Zwei-Faktor-Anmeldung an. Trage den geheimen Schlüssel dafür ein.`, 401)
    const unlocked = await this.#post('account.unlock', { tan: totpCode(this.#secret, Math.floor(Date.now() / 30_000)) })
    if (unlocked.code !== 1000)
      throw new DnsApiError(m`INWX lehnt den Einmalcode ab. Prüfe den geheimen Schlüssel und die Uhrzeit des Servers.`, 401)
  }

  async #ask<T>(method: string, params: Record<string, unknown>, repeat = true): Promise<T> {
    if (!this.#cookie) await this.#open()
    const answer = await this.#post<T>(method, params)
    if ((answer.code === 2200 || answer.code === 2002) && repeat) {
      this.#cookie = null
      return this.#ask(method, params, false)
    }
    if (answer.code >= 2000) throw new DnsApiError(m`INWX meldet: ${answer.reason || answer.msg}`)
    return answer.resData as T
  }

  async close() {
    if (this.#cookie) await this.#post('account.logout', {}).catch(() => null)
    this.#cookie = null
  }

  async zones(): Promise<ZoneRef[]> {
    const found: ZoneRef[] = []
    for (let page = 1; ; page++) {
      const { count, domains = [] } = await this.#ask<{ count: number; domains?: { domain: string; type?: string }[] }>('nameserver.list', {
        page,
        pagelimit: 100,
      })
      for (const { domain, type } of domains)
        if (type !== 'SLAVE') found.push({ id: asciiName(domain), name: asciiName(domain), nameservers: [] })
      if (domains.length === 0 || page * 100 >= count) return found
    }
  }

  async #records(zone: ZoneRef): Promise<NativeRecord[]> {
    const { record = [] } = await this.#ask<{ record?: InwxRecord[] }>('nameserver.info', { domain: zone.id })
    return record.map((entry) => ({
      id: String(entry.id),
      name: asciiName(entry.name) || zone.name,
      type: entry.type,
      value: valueOf(entry),
      ttl: entry.ttl,
      proxied: null,
      raw: entry,
    }))
  }

  async sets(zone: ZoneRef) {
    return groupRecords(await this.#records(zone), zone.name, this.types)
  }

  async apply(zone: ZoneRef, changes: PlannedSet[]) {
    const input = ({ name, type, value, ttl }: RecordDraft) => {
      const parts = value.split(' ')
      const ranked = type === 'MX' || type === 'SRV'
      return {
        name,
        type,
        content: ranked ? parts.slice(1).join(' ') : value,
        ttl: Math.max(ttl ?? 3600, 300),
        ...(ranked ? { prio: Number(parts[0]) } : {}),
      }
    }
    for (const operation of operationsFor(await this.#records(zone), changes)) {
      if (operation.kind === 'create') await this.#ask('nameserver.createRecord', { domain: zone.id, ...input(operation.draft) })
      else {
        const { id } = operation.record.raw as InwxRecord
        if (operation.kind === 'update') await this.#ask('nameserver.updateRecord', { id, ...input(operation.draft) })
        else await this.#ask('nameserver.deleteRecord', { id })
      }
    }
  }
}
