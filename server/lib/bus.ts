import type { Text } from '../../shared/speech.ts'
import { EventEmitter } from 'node:events'

export interface LiveEvents {
  message: { ids: number[] }
  bounce: { id: number; message: number; rcpt: string; category: string; provider: string; at: number }
  queue: { total: number }
  incident: { id: number; state: 'opened' | 'resolved' | 'updated'; title: Text; severity: string }
  source: { id: string; ok: boolean }
  snapshot: { key: string }
}

export type LiveName = keyof LiveEvents

export class Bus {
  readonly #emitter = new EventEmitter({ captureRejections: false })

  constructor() {
    this.#emitter.setMaxListeners(0)
  }

  emit<K extends LiveName>(name: K, payload: LiveEvents[K]) {
    this.#emitter.emit(name, payload)
    this.#emitter.emit('any', name, payload)
  }

  on<K extends LiveName>(name: K, handler: (payload: LiveEvents[K]) => void): () => void {
    this.#emitter.on(name, handler)
    return () => this.#emitter.off(name, handler)
  }

  onAny(handler: (name: LiveName, payload: unknown) => void): () => void {
    this.#emitter.on('any', handler)
    return () => this.#emitter.off('any', handler)
  }
}
