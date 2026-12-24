import { Problem } from '../../shared/problem.ts'
import type { Text } from '../../shared/speech.ts'
import type { HttpResult } from '../lib/http.ts'

const PAUSE = 15 * 60_000

export class Gate {
  #until = 0
  #reason: Text = ''
  #trusted = false
  #first: Promise<unknown> | null = null

  async pass(attempt: () => Promise<HttpResult>, denial: (response: HttpResult) => Text | null): Promise<HttpResult> {
    if (!this.#trusted && this.#first) await this.#first
    if (Date.now() < this.#until) throw new Problem(this.#reason)
    const run = this.#attempt(attempt, denial)
    if (!this.#trusted) this.#first = run.catch(() => null)
    return run
  }

  retry() {
    this.#until = 0
    this.#trusted = false
  }

  async #attempt(attempt: () => Promise<HttpResult>, denial: (response: HttpResult) => Text | null): Promise<HttpResult> {
    const response = await attempt()
    const reason = denial(response)
    if (reason) {
      this.#until = Date.now() + PAUSE
      this.#reason = reason
      this.#trusted = false
      throw new Problem(reason)
    }
    this.#trusted = true
    return response
  }
}
