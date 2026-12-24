import { shortHash } from '../lib/crypto.ts'
import { BUCKET, domainOf, type Ledger } from './ledger.ts'
import { linkScan } from './postfix.ts'

export interface HistoryRow {
  'message-id'?: string
  unix_time: number
  action: string
  score: number
  required_score?: number
  sender_smtp?: string
  sender_mime?: string
  rcpt_smtp?: string[] | string
  rcpt_mime?: string[] | string
  ip?: string
  user?: string
  subject?: string
  size?: number
  time_real?: number
  symbols?: Record<string, { score?: number; options?: string[]; description?: string }>
}

export type SymbolEntry = [name: string, score: number, options?: string[]]

export interface RspamdOptions {
  keepSubjects: () => boolean
}

const HOUR = 3_600_000
const SPAM = new Set(['reject', 'add header', 'rewrite subject'])

const known = (value: string | undefined) => (value && value !== 'unknown' && value !== 'undef' ? value : null)

export class RspamdIngest {
  readonly #ledger: Ledger
  readonly #options: RspamdOptions

  constructor(ledger: Ledger, options: RspamdOptions) {
    this.#ledger = ledger
    this.#options = options
  }

  async ingest(rows: HistoryRow[]): Promise<number> {
    const ordered = rows.filter((row) => Number.isFinite(row?.unix_time)).sort((a, b) => a.unix_time - b.unix_time)
    return this.#ledger.batch(async () => {
      let added = 0
      for (const row of ordered) if (await this.#insert(row)) added++
      return added
    })
  }

  async #insert(row: HistoryRow): Promise<boolean> {
    const db = this.#ledger.db
    const messageId = known(row['message-id'])?.replace(/^<|>$/g, '') ?? null
    const rcpt = [row.rcpt_smtp?.length ? row.rcpt_smtp : (row.rcpt_mime ?? [])].flat().map((value) => value.toLowerCase())
    const at = Math.round(row.unix_time * 1000)
    const hash = shortHash([messageId, row.unix_time, row.ip, row.score, row.size, rcpt.join(',')].join('|'))
    const symbols: SymbolEntry[] = Object.entries(row.symbols ?? {})
      .map(([name, symbol]): SymbolEntry => {
        const options = (symbol.options ?? []).slice(0, 12).map((option) => String(option).slice(0, 200))
        const score = Math.round((symbol.score ?? 0) * 1000) / 1000
        return options.length > 0 ? [name, score, options] : [name, score]
      })
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    const user = known(row.user)?.toLowerCase() ?? null
    const sender = known(row.sender_smtp)?.toLowerCase() ?? null
    const id = await db.value<number>(
      `INSERT INTO scans (hash, message_id, at, action, score, required, sender, sender_domain, from_header, rcpt, ip, login, subject, size, duration, symbols)
       VALUES (:hash, :messageId, :at, :action, :score, :required, :sender, :domain, :from, :rcpt, :ip, :user, :subject, :size, :duration, :symbols)
       ON CONFLICT (hash) DO NOTHING RETURNING id`,
      {
        hash,
        messageId,
        at,
        action: row.action,
        score: row.score,
        required: row.required_score ?? null,
        sender,
        domain: domainOf(sender),
        from: known(row.sender_mime)?.toLowerCase() ?? null,
        rcpt: rcpt.join(', ') || null,
        ip: known(row.ip),
        user,
        subject: this.#options.keepSubjects() ? known(row.subject) : null,
        size: row.size ?? null,
        duration: row.time_real ?? null,
        symbols: JSON.stringify(symbols),
      },
    )
    if (id === undefined) return false
    await db.run(
      `INSERT INTO scan_stats (ts, action, outbound, n, score_sum, duration_sum) VALUES (?, ?, ?, 1, ?, ?)
       ON CONFLICT (ts, action, outbound) DO UPDATE SET n = scan_stats.n + 1, score_sum = scan_stats.score_sum + excluded.score_sum,
         duration_sum = scan_stats.duration_sum + excluded.duration_sum`,
      [Math.floor(at / BUCKET) * BUCKET, row.action, user !== null, row.score, row.time_real ?? 0],
    )
    const hour = Math.floor(at / HOUR) * HOUR
    for (const [name, score] of symbols) {
      await db.run(
        `INSERT INTO symbol_stats (ts, symbol, n, score_sum, spam) VALUES (?, ?, 1, ?, ?)
         ON CONFLICT (ts, symbol) DO UPDATE SET n = symbol_stats.n + 1, score_sum = symbol_stats.score_sum + excluded.score_sum,
           spam = symbol_stats.spam + excluded.spam`,
        [hour, name, score, SPAM.has(row.action)],
      )
    }
    if (messageId) await this.#link(id, messageId, at)
    return true
  }

  async #link(scan: number, messageId: string, at: number) {
    const message = await this.#ledger.db.get<{ id: number }>(
      `SELECT id FROM messages WHERE message_id = :messageId AND scan IS NULL AND source = 'server' AND first_at BETWEEN :from AND :to
       ORDER BY abs(first_at - :at) LIMIT 1`,
      { messageId, at, from: at - 15 * 60_000, to: at + 15 * 60_000 },
    )
    if (message) await linkScan(this.#ledger, scan, message.id)
  }
}
