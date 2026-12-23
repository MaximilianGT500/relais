import { shortHash } from '../lib/crypto.ts'
import { BUCKET, type Ledger } from './ledger.ts'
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

  ingest(rows: HistoryRow[]): number {
    const ordered = rows.filter((row) => Number.isFinite(row?.unix_time)).sort((a, b) => a.unix_time - b.unix_time)
    return this.#ledger.batch(() => ordered.reduce((sum, row) => sum + (this.#insert(row) ? 1 : 0), 0))
  }

  #insert(row: HistoryRow): boolean {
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
    const inserted = db.run(
      `INSERT OR IGNORE INTO scans (hash, message_id, at, action, score, required, sender, from_header, rcpt, ip, user, subject, size, duration, symbols)
       VALUES (:hash, :messageId, :at, :action, :score, :required, :sender, :from, :rcpt, :ip, :user, :subject, :size, :duration, :symbols)`,
      {
        hash,
        messageId,
        at,
        action: row.action,
        score: row.score,
        required: row.required_score ?? null,
        sender: known(row.sender_smtp)?.toLowerCase() ?? null,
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
    if (inserted.changes === 0) return false
    db.run(
      `INSERT INTO scan_stats (ts, action, outbound, n, score_sum, duration_sum) VALUES (?, ?, ?, 1, ?, ?)
       ON CONFLICT DO UPDATE SET n = n + 1, score_sum = score_sum + excluded.score_sum, duration_sum = duration_sum + excluded.duration_sum`,
      [Math.floor(at / BUCKET) * BUCKET, row.action, user !== null, row.score, row.time_real ?? 0],
    )
    const hour = Math.floor(at / HOUR) * HOUR
    for (const [name, score] of symbols) {
      db.run(
        `INSERT INTO symbol_stats (ts, symbol, n, score_sum, spam) VALUES (?, ?, 1, ?, ?)
         ON CONFLICT DO UPDATE SET n = n + 1, score_sum = score_sum + excluded.score_sum, spam = spam + excluded.spam`,
        [hour, name, score, SPAM.has(row.action)],
      )
    }
    if (messageId) this.#link(inserted.id, messageId, at)
    return true
  }

  #link(scan: number, messageId: string, at: number) {
    const message = this.#ledger.db.get<{ id: number }>(
      `SELECT id FROM messages WHERE message_id = :messageId AND scan IS NULL AND source = 'mailcow' AND first_at BETWEEN :from AND :to
       ORDER BY abs(first_at - :at) LIMIT 1`,
      { messageId, at, from: at - 15 * 60_000, to: at + 15 * 60_000 },
    )
    if (message) linkScan(this.#ledger, scan, message.id)
  }
}
