import { randomInt } from 'node:crypto'
import type { TokenItem, UserItem } from '../../shared/types.ts'
import type { Context } from '../context.ts'
import { digest, hashPassword, newTotpSecret, randomToken, sameText, totpUri, verifyPassword, verifyTotp } from '../lib/crypto.ts'
import { logger } from '../lib/log.ts'

const log = logger('zugang')
const DAY = 86_400_000
const SESSION_LIFE = 30 * DAY
const TOUCH = 10 * 60_000

export type Role = 'admin' | 'viewer'

export interface Principal {
  id: number
  name: string
  role: Role
  totp: boolean
  session: string | null
}

interface UserRow {
  id: number
  name: string
  role: Role
  password: string
  totp: string | null
  totp_step: number
  created_at: number
  last_login_at: number | null
}

interface Attempts {
  count: number
  until: number
}

export class Accounts {
  readonly #ctx: Context
  readonly #attempts = new Map<string, Attempts>()
  readonly #pending = new Map<number, string>()
  #setupCode: string | null = null
  #decoy: Promise<string> | null = null

  constructor(ctx: Context) {
    this.#ctx = ctx
    if (!ctx.config.DEMO && this.empty) {
      this.#setupCode = Array.from({ length: 8 }, () => 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'[randomInt(31)]).join('')
      log.info(`Einrichtungscode: ${this.#setupCode}`)
    }
  }

  get empty(): boolean {
    return this.#ctx.db.value<number>('SELECT count(*) FROM users') === 0
  }

  async setup(code: string, name: string, password: string): Promise<{ user: UserItem; session: string } | string> {
    if (!this.empty) return 'Relais ist schon eingerichtet'
    const wait = this.#blocked('setup')
    if (wait) return wait
    if (!this.#setupCode || !sameText(code.trim().toUpperCase(), this.#setupCode)) {
      this.#fail('setup')
      return 'Der Einrichtungscode stimmt nicht'
    }
    const id = await this.create(name, password, 'admin')
    this.#setupCode = null
    return { user: this.list().find((user) => user.id === id)!, session: this.open(id, null, null) }
  }

  async create(name: string, password: string, role: Role): Promise<number> {
    const hash = await hashPassword(password)
    return this.#ctx.db.run('INSERT INTO users (name, role, password, created_at) VALUES (?, ?, ?, ?)', [name, role, hash, Date.now()]).id
  }

  async login(
    name: string,
    password: string,
    code: string,
    ip: string | null,
    agent: string | null,
  ): Promise<{ session: string } | { needsCode: true } | { error: string }> {
    const keys = [`ip:${ip ?? '?'}`, `name:${name.toLowerCase()}`]
    for (const key of keys) {
      const wait = this.#blocked(key)
      if (wait) return { error: wait }
    }
    const refuse = () => {
      for (const key of keys) this.#fail(key)
      return { error: 'Name, Passwort oder Code stimmt nicht' }
    }
    const user = this.#ctx.db.get<UserRow>('SELECT * FROM users WHERE name = ?', [name])
    if (!user) {
      this.#decoy ??= hashPassword(randomToken())
      await verifyPassword(password, await this.#decoy)
      return refuse()
    }
    if (!(await verifyPassword(password, user.password))) return refuse()
    if (user.totp) {
      if (!code) return { needsCode: true }
      const secret = this.#ctx.vault.open(user.totp)
      const step = secret ? verifyTotp(secret, code, Date.now(), user.totp_step) : null
      if (step === null) return refuse()
      this.#ctx.db.run('UPDATE users SET totp_step = ? WHERE id = ?', [step, user.id])
    }
    for (const key of keys) this.#attempts.delete(key)
    this.#ctx.db.run('UPDATE users SET last_login_at = ? WHERE id = ?', [Date.now(), user.id])
    return { session: this.open(user.id, ip, agent) }
  }

  open(user: number, ip: string | null, agent: string | null): string {
    const token = randomToken()
    const now = Date.now()
    this.#ctx.db.run('INSERT INTO sessions (id, user, created_at, seen_at, expires_at, ip, agent) VALUES (?, ?, ?, ?, ?, ?, ?)', [
      digest(token),
      user,
      now,
      now,
      now + SESSION_LIFE,
      ip,
      agent?.slice(0, 200) ?? null,
    ])
    return token
  }

  close(session: string) {
    this.#ctx.db.run('DELETE FROM sessions WHERE id = ?', [session])
  }

  resolve(token: string): Principal | null {
    const id = digest(token)
    const now = Date.now()
    const row = this.#ctx.db.get<UserRow & { seen_at: number }>(
      'SELECT u.*, s.seen_at FROM sessions s JOIN users u ON u.id = s.user WHERE s.id = ? AND s.expires_at > ?',
      [id, now],
    )
    if (!row) return null
    if (now - row.seen_at > TOUCH)
      this.#ctx.db.run('UPDATE sessions SET seen_at = ?, expires_at = ? WHERE id = ?', [now, now + SESSION_LIFE, id])
    return { id: row.id, name: row.name, role: row.role, totp: row.totp !== null, session: id }
  }

  list(): UserItem[] {
    return this.#ctx.db.all<UserRow>('SELECT * FROM users ORDER BY id').map((row) => ({
      id: row.id,
      name: row.name,
      role: row.role,
      totp: row.totp !== null,
      createdAt: row.created_at,
      lastLoginAt: row.last_login_at,
    }))
  }

  async changePassword(user: number, current: string, next: string, keep: string | null): Promise<string | null> {
    const row = this.#ctx.db.get<UserRow>('SELECT * FROM users WHERE id = ?', [user])
    if (!row || !(await verifyPassword(current, row.password))) return 'Das bisherige Passwort stimmt nicht'
    this.#ctx.db.run('UPDATE users SET password = ? WHERE id = ?', [await hashPassword(next), user])
    this.#ctx.db.run('DELETE FROM sessions WHERE user = ? AND id <> ?', [user, keep ?? ''])
    return null
  }

  async resetPassword(user: number, next: string) {
    this.#ctx.db.run('UPDATE users SET password = ?, totp = NULL WHERE id = ?', [await hashPassword(next), user])
    this.#ctx.db.run('DELETE FROM sessions WHERE user = ?', [user])
  }

  setRole(user: number, role: Role): string | null {
    if (role !== 'admin' && this.#lastAdmin(user)) return 'Mindestens ein Admin muss bleiben'
    this.#ctx.db.run('UPDATE users SET role = ? WHERE id = ?', [role, user])
    return null
  }

  remove(user: number): string | null {
    if (this.#lastAdmin(user)) return 'Mindestens ein Admin muss bleiben'
    this.#ctx.db.run('DELETE FROM users WHERE id = ?', [user])
    return null
  }

  #lastAdmin(user: number): boolean {
    const admins = this.#ctx.db.all<{ id: number }>("SELECT id FROM users WHERE role = 'admin'")
    return admins.length === 1 && admins[0]!.id === user
  }

  beginTotp(user: Principal): { secret: string; uri: string } {
    const secret = newTotpSecret()
    this.#pending.set(user.id, secret)
    return { secret, uri: totpUri(secret, user.name, 'Relais') }
  }

  confirmTotp(user: number, code: string): boolean {
    const secret = this.#pending.get(user)
    const step = secret ? verifyTotp(secret, code) : null
    if (!secret || step === null) return false
    this.#pending.delete(user)
    this.#ctx.db.run('UPDATE users SET totp = ?, totp_step = ? WHERE id = ?', [this.#ctx.vault.seal(secret), step, user])
    return true
  }

  async removeTotp(user: number, password: string): Promise<boolean> {
    const row = this.#ctx.db.get<UserRow>('SELECT * FROM users WHERE id = ?', [user])
    if (!row || !(await verifyPassword(password, row.password))) return false
    this.#ctx.db.run('UPDATE users SET totp = NULL, totp_step = 0 WHERE id = ?', [user])
    return true
  }

  tokens(): TokenItem[] {
    return this.#ctx.db
      .all<{ id: number; name: string; hint: string; created_at: number; used_at: number | null }>(
        'SELECT id, name, hint, created_at, used_at FROM tokens ORDER BY id',
      )
      .map((row) => ({ id: row.id, name: row.name, hint: row.hint, createdAt: row.created_at, usedAt: row.used_at }))
  }

  createToken(name: string): string {
    const token = `rl_${randomToken(30)}`
    this.#ctx.db.run('INSERT INTO tokens (name, hash, hint, created_at) VALUES (?, ?, ?, ?)', [
      name,
      digest(token),
      token.slice(-4),
      Date.now(),
    ])
    return token
  }

  removeToken(id: number) {
    this.#ctx.db.run('DELETE FROM tokens WHERE id = ?', [id])
  }

  checkToken(token: string): Principal | null {
    const row = this.#ctx.db.get<{ id: number; name: string; used_at: number | null }>(
      'SELECT id, name, used_at FROM tokens WHERE hash = ?',
      [digest(token)],
    )
    if (!row) return null
    if (!row.used_at || Date.now() - row.used_at > 60_000)
      this.#ctx.db.run('UPDATE tokens SET used_at = ? WHERE id = ?', [Date.now(), row.id])
    return { id: -row.id, name: `Token ${row.name}`, role: 'viewer', totp: false, session: null }
  }

  audit(actor: string, action: string, detail: string, ip: string | null) {
    this.#ctx.db.run('INSERT INTO audit (at, actor, action, detail, ip) VALUES (?, ?, ?, ?, ?)', [
      Date.now(),
      actor,
      action,
      detail.slice(0, 500),
      ip,
    ])
  }

  #blocked(key: string): string | null {
    const entry = this.#attempts.get(key)
    if (!entry || entry.until <= Date.now()) return null
    return `Zu viele Versuche. Warte ${Math.ceil((entry.until - Date.now()) / 1000)} Sekunden.`
  }

  #fail(key: string) {
    const count = (this.#attempts.get(key)?.count ?? 0) + 1
    const pause = count < 5 ? 0 : Math.min(15 * 60_000, 15_000 * 2 ** (count - 5))
    if (this.#attempts.size > 10_000) this.#attempts.clear()
    this.#attempts.set(key, { count, until: Date.now() + pause })
  }
}
