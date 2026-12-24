import { Problem } from '@shared/problem.ts'
import { m } from '@shared/speech.ts'
import type { DeliveryItem, LogLine, MessageDetail, ScanDetail } from '@shared/types.ts'
import { START } from './clock.ts'

export interface Snapshot {
  at: number
  totals: Record<string, number>
  scanTotals: Record<string, number>
  symbols: [name: string, description: string | null][]
  logServices: unknown[]
  replies: Record<string, unknown>
  shared: Record<string, Record<string, unknown>>
  chunks: Record<string, number>
}

type StoredMessage = Omit<MessageDetail, 'scan'> & { scan: number | null }

async function load<T>(name: string): Promise<T> {
  if (location.protocol === 'file:')
    throw new Problem(m`Die Demo braucht einen Webserver. Direkt aus einem Ordner geöffnet, darf der Browser ihre Daten nicht laden.`)
  const response = await fetch(`data/${name}?v=${START}`)
  if (!response.ok) throw new Problem(m`Die Demo konnte ihre Daten nicht laden`)
  return (await response.json()) as T
}

function once<T>(work: () => Promise<T>): () => Promise<T> {
  let running: Promise<T> | null = null
  return () => {
    running ??= work().catch((error) => {
      running = null
      throw error
    })
    return running
  }
}

function toObjects<T>([keys, ...rows]: unknown[][]): T[] {
  return rows.map((row) => Object.fromEntries((keys as string[]).map((key, index) => [key, row[index]])) as T)
}

export const snapshot = once(() => load<Snapshot>('snapshot.json'))
export const deliveries = once(async () => toObjects<DeliveryItem>(await load('deliveries.json')))
export const logs = once(async () => toObjects<LogLine>(await load('logs.json')))

export const scans = once(async () => {
  const [{ symbols }, rows] = await Promise.all([snapshot(), load<unknown[][]>('scans.json')])
  return toObjects<Omit<ScanDetail, 'symbols'> & { symbols: [number, number, string[]?][] }>(rows).map((scan): ScanDetail => ({
    ...scan,
    symbols: scan.symbols.map(([index, score, options]) => ({
      name: symbols[index]![0],
      description: symbols[index]![1],
      score,
      options: options ?? [],
    })),
  }))
})

const chunks = new Map<number, () => Promise<StoredMessage[]>>()

export async function message(id: number): Promise<MessageDetail | null> {
  const chunk = (await snapshot()).chunks[id]
  if (chunk === undefined) return null
  if (!chunks.has(chunk))
    chunks.set(
      chunk,
      once(() => load<StoredMessage[]>(`messages-${chunk}.json`)),
    )
  const [stored, checks] = await Promise.all([chunks.get(chunk)!(), scans()])
  const found = stored.find((entry) => entry.id === id)
  return found ? { ...found, scan: checks.find((scan) => scan.id === found.scan) ?? null } : null
}
