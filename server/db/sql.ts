import { shortHash } from '../lib/crypto.ts'
import type { Param, Params } from './index.ts'

interface Compiled {
  name: string | undefined
  text: string
  names: string[] | null
}

const known = new Map<string, Compiled>()

function compile(sql: string): Compiled {
  const cached = known.get(sql)
  if (cached) return cached
  const names: string[] = []
  let positional = 0
  let text = ''
  for (let index = 0; index < sql.length;) {
    const char = sql[index]!
    if (char === "'" || char === '"') {
      let end = index + 1
      while (end < sql.length && (sql[end] !== char || sql[end + 1] === char)) end += sql[end] === char ? 2 : 1
      text += sql.slice(index, end + 1)
      index = end + 1
    } else if (char === '?') {
      text += `$${++positional}`
      index++
    } else if (char === ':' && sql[index + 1] === ':') {
      text += '::'
      index += 2
    } else if (char === ':' && /[a-z_]/i.test(sql[index + 1] ?? '')) {
      const name = /^\w+/.exec(sql.slice(index + 1))![0]
      let slot = names.indexOf(name)
      if (slot < 0) slot = names.push(name) - 1
      text += `$${slot + 1}`
      index += name.length + 1
    } else {
      text += char
      index++
    }
  }
  const reusable = positional + names.length > 0 && !text.includes('), ($')
  const compiled = { name: reusable ? `r_${shortHash(text)}` : undefined, text, names: positional > 0 ? null : names }
  if (known.size > 1000) known.clear()
  known.set(sql, compiled)
  return compiled
}

function plain(value: Param): unknown {
  if (value === undefined) return null
  if (typeof value === 'boolean') return value ? 1 : 0
  if (typeof value === 'string') return value.includes('\0') ? value.replaceAll('\0', '') : value
  return value
}

export function numbered(sql: string, params: Params): { name: string | undefined; text: string; values: unknown[] } {
  const { name, text, names } = compile(sql)
  if (Array.isArray(params)) return { name, text, values: params.map(plain) }
  return { name, text, values: (names ?? []).map((key) => plain(params[key])) }
}
