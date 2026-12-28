import type { RoundtripRun } from './types.ts'

export type Verdict = 'good' | 'bad' | 'open'

export interface Bar {
  seconds: number
  slow?: boolean
  direct?: boolean
}

export const addressOf = (value: string) => (/<([^>]+)>/.exec(value)?.[1] ?? value).trim().toLowerCase()

export const isSlow = (run: RoundtripRun, seconds: number) => run.ok && run.deliverMs !== null && run.deliverMs > seconds * 1000

export function judge(run: RoundtripRun, { seconds, slow = true, direct = false }: Bar): Verdict {
  const bad = run.control === false ? 'open' : 'bad'
  if (run.ok) return slow && isSlow(run, seconds) ? bad : 'good'
  if (run.fault === 'missing') return bad
  return run.fault === 'send' && direct ? bad : 'open'
}

export function streak(runs: RoundtripRun[], bar: Bar): { good: number; bad: number } {
  const verdicts = runs.map((run) => judge(run, bar)).filter((verdict) => verdict !== 'open')
  const [first] = verdicts
  if (!first) return { good: 0, bad: 0 }
  const end = verdicts.findIndex((verdict) => verdict !== first)
  const length = end < 0 ? verdicts.length : end
  return first === 'good' ? { good: length, bad: 0 } : { good: 0, bad: length }
}
