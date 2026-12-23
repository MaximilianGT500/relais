import { shortHash } from '../lib/crypto.ts'

const WINDOW = 5

export interface Fresh<T> {
  rows: T[]
  anchor: string[]
  complete: boolean
}

export function pickFresh<T>(newestFirst: T[], anchor: string[] | null, identify: (row: T) => string): Fresh<T> {
  const hashes = newestFirst.map((row) => shortHash(identify(row)))
  const next = hashes.slice(0, WINDOW)
  if (!anchor || anchor.length === 0) return { rows: newestFirst.toReversed(), anchor: next, complete: true }
  const limit = hashes.length
  for (let start = 0; start < limit; start++) {
    const span = Math.min(anchor.length, limit - start)
    let same = true
    for (let offset = 0; offset < span; offset++) {
      if (hashes[start + offset] !== anchor[offset]) {
        same = false
        break
      }
    }
    if (same) return { rows: newestFirst.slice(0, start).toReversed(), anchor: next.length > 0 ? next : anchor, complete: true }
  }
  return { rows: newestFirst.toReversed(), anchor: next.length > 0 ? next : anchor, complete: false }
}

export async function readFresh<T>(
  load: (count: number) => Promise<T[]>,
  anchor: string[] | null,
  identify: (row: T) => string,
  sizes: number[],
): Promise<Fresh<T> & { gap: boolean }> {
  let last: Fresh<T> = { rows: [], anchor: anchor ?? [], complete: true }
  const steps = anchor && anchor.length > 0 ? sizes : sizes.slice(-1)
  for (const size of steps) {
    const rows = await load(size)
    last = pickFresh(rows, anchor, identify)
    if (last.complete || rows.length < size) break
  }
  return { ...last, gap: !last.complete && last.rows.length > 0 }
}
