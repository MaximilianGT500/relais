export type Row = Record<string, any>

const DEFAULTS: Record<string, Row> = {
  dns_accounts: { last_ok_at: null, last_error: null, last_error_at: null },
  fallbacks: { move: null },
}

const plain = (value: unknown) => (typeof value === 'boolean' ? Number(value) : (value ?? null))

function binder(params: Row | unknown[]) {
  let index = 0
  return (token: string): unknown => {
    if (token === '?') return plain((params as unknown[])[index++])
    if (token.startsWith(':')) return plain((params as Row)[token.slice(1)])
    if (token === 'NULL') return null
    return /^'.*'$/.test(token) ? token.slice(1, -1) : Number(token)
  }
}

export class Tables {
  readonly #tables = new Map<string, Row[]>()

  constructor(filled: Record<string, Row[]>) {
    for (const [name, rows] of Object.entries(filled)) this.#tables.set(name, rows)
  }

  rows(name: string): Row[] {
    const known = this.#tables.get(name)
    if (known) return known
    const fresh: Row[] = []
    this.#tables.set(name, fresh)
    return fresh
  }

  insert(name: string, values: Row): number {
    const rows = this.rows(name)
    const id = Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1
    rows.push({ id, ...DEFAULTS[name], ...Object.fromEntries(Object.entries(values).map(([key, value]) => [key, plain(value)])) })
    return id
  }

  select(sql: string, params: Row | unknown[]): Row[] | null {
    const found = /\bFROM (\w+)(?:\s+WHERE (.+?))?(?:\s+ORDER BY (\w+)( DESC)?)?(?:\s+LIMIT (\S+))?\s*$/s.exec(sql)
    if (!found) return null
    const [, name, where, order, down, limit] = found
    const value = binder(params)
    const wanted = (where ?? '')
      .split(' AND ')
      .filter(Boolean)
      .map((part) => part.split(' = '))
      .map(([column, token]) => [column!.trim(), value(token!.trim())] as const)
    const rows = this.rows(name!).filter((row) => wanted.every(([column, expected]) => row[column] === expected))
    if (order) rows.sort((a, b) => (a[order] - b[order]) * (down ? -1 : 1))
    return limit ? rows.slice(0, Number(value(limit))) : rows
  }

  change(sql: string, params: Row | unknown[]): number {
    const value = binder(params)
    const added = /^\s*INSERT INTO (\w+) \(([^)]+)\)\s*VALUES \(([^)]+)\)/.exec(sql)
    if (added) {
      const tokens = added[3]!.split(',').map((token) => token.trim())
      this.insert(added[1]!, Object.fromEntries(added[2]!.split(',').map((column, index) => [column.trim(), value(tokens[index]!)])))
      return 1
    }
    const updated = /^\s*UPDATE (\w+) SET (.+) WHERE (\w+) = (\S+)\s*$/s.exec(sql)
    if (updated) {
      const patch = Object.fromEntries(
        updated[2]!.split(',').map((part) => {
          const [column, token] = part.split(' = ')
          return [column!.trim(), value(token!.trim())]
        }),
      )
      const key = value(updated[4]!)
      const rows = this.rows(updated[1]!).filter((row) => row[updated[3]!] === key)
      for (const row of rows) Object.assign(row, patch)
      return rows.length
    }
    const removed = /^\s*DELETE FROM (\w+) WHERE (\w+) = (\S+)\s*$/.exec(sql)
    if (!removed) throw new Error(sql)
    const rows = this.rows(removed[1]!)
    const key = value(removed[3]!)
    const kept = rows.filter((row) => row[removed[2]!] !== key)
    this.#tables.set(removed[1]!, kept)
    return rows.length - kept.length
  }
}
