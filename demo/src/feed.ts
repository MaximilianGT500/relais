import { visible } from './replay.ts'

const STEP = 2000

class Feed extends EventTarget {
  #seen = Date.now()
  readonly #timer: ReturnType<typeof setInterval>

  constructor(_url: string) {
    super()
    queueMicrotask(() => this.#say('hello', {}))
    this.#timer = setInterval(() => void this.#look(), STEP)
  }

  close() {
    clearInterval(this.#timer)
  }

  #say(name: string, payload: unknown) {
    this.dispatchEvent(new MessageEvent(name, { data: JSON.stringify(payload) }))
  }

  async #look() {
    const from = this.#seen
    this.#seen = Date.now()
    const fresh = (await visible()).filter((item) => item.at > from && item.at <= this.#seen)
    if (fresh.length === 0) return
    this.#say('message', { ids: fresh.map((item) => item.message) })
    for (const item of fresh) {
      if (item.status !== 'bounced' && item.status !== 'expired') continue
      this.#say('bounce', {
        id: item.id,
        message: item.message,
        rcpt: item.rcpt,
        category: item.category,
        provider: item.provider,
        at: item.at,
      })
    }
  }
}

globalThis.EventSource = Feed as unknown as typeof EventSource
