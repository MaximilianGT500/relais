import type { Text } from '../../shared/speech.ts'
import { textOf } from '../../shared/problem.ts'
import { tell } from './speech.ts'

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 } as const
export type Level = keyof typeof LEVELS

let threshold: number = LEVELS.info

export function setLevel(level: Level) {
  threshold = LEVELS[level]
}

function write(level: Level, scope: Text, message: Text, extra?: unknown) {
  if (LEVELS[level] < threshold) return
  const detail = extra === undefined ? '' : extra instanceof Error ? `: ${tell(textOf(extra))}` : ` ${JSON.stringify(extra)}`
  const line = `${new Date().toISOString()} ${level.padEnd(5)} ${tell(scope)}: ${tell(message)}${detail}\n`
  if (level === 'error' || level === 'warn') process.stderr.write(line)
  else process.stdout.write(line)
}

export function logger(scope: Text) {
  return {
    debug: (message: Text, extra?: unknown) => write('debug', scope, message, extra),
    info: (message: Text, extra?: unknown) => write('info', scope, message, extra),
    warn: (message: Text, extra?: unknown) => write('warn', scope, message, extra),
    error: (message: Text, extra?: unknown) => write('error', scope, message, extra),
  }
}
