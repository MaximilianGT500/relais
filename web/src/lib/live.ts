import { useEffect, useSyncExternalStore } from 'react'
import { concerns, queries } from './api.ts'

type Handler = (payload: Record<string, unknown>) => void

const handlers = new Map<string, Set<Handler>>()
const listeners = new Set<() => void>()
const waiting = new Map<string, ReturnType<typeof setTimeout>>()
let online = false
let source: EventSource | null = null

const TOUCHES: Record<string, string[]> = {
  message: ['overview', 'deliveries', 'badges', 'messages', 'bounces/summary'],
  bounce: ['badges', 'bounces/summary', 'deliveries', 'overview'],
  queue: ['queue', 'badges'],
  incident: ['incidents', 'badges', 'overview'],
  source: ['badges', 'services', 'settings'],
}

const SNAPSHOTS: [RegExp, string[]][] = [
  [/^quarantine$/, ['quarantine', 'badges']],
  [/^service\.\d+\.domains$/, ['sending', 'routes', 'domains']],
  [/^service\./, ['sending']],
  [/^rspamd\./, ['rspamd']],
  [/^(domain\.|server$|dns\.)/, ['domains', 'badges']],
  [/^blocklists$/, ['blocklists']],
  [/^(probes|host|containers|bans)$/, ['services']],
  [/^roundtrip\./, ['services', 'routes', 'roundtrips']],
  [/^(domains|mailboxes|aliases|routes)$/, ['mailboxes', 'routes']],
]

function refresh(keys: string[], pause = 2500) {
  for (const key of keys) {
    if (waiting.has(key)) continue
    waiting.set(
      key,
      setTimeout(() => {
        waiting.delete(key)
        void queries.invalidateQueries({ predicate: ({ queryKey }) => concerns(String(queryKey[0]), key) })
      }, pause),
    )
  }
}

function setOnline(value: boolean) {
  if (online === value) return
  online = value
  listeners.forEach((listener) => listener())
}

export function connectLive() {
  if (source || typeof EventSource === 'undefined') return
  source = new EventSource('/api/stream')
  source.addEventListener('hello', () => setOnline(true))
  source.addEventListener('error', () => setOnline(false))
  for (const name of [...Object.keys(TOUCHES), 'snapshot']) {
    source.addEventListener(name, (event) => {
      const payload = JSON.parse((event as MessageEvent<string>).data) as Record<string, unknown>
      if (name === 'snapshot') {
        const match = SNAPSHOTS.find(([pattern]) => pattern.test(String(payload.key)))
        if (match) refresh(match[1])
      } else {
        refresh(TOUCHES[name] ?? [])
      }
      handlers.get(name)?.forEach((handler) => handler(payload))
    })
  }
}

export function disconnectLive() {
  source?.close()
  source = null
  setOnline(false)
}

export function pretendOnline() {
  setOnline(true)
}

export function useOnline(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => online,
  )
}

export function useLive(name: string, handler: Handler) {
  useEffect(() => {
    const set = handlers.get(name) ?? new Set()
    handlers.set(name, set)
    set.add(handler)
    return () => void set.delete(handler)
  }, [name, handler])
}
