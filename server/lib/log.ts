const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 } as const
export type Level = keyof typeof LEVELS

let threshold: number = LEVELS.info

export function setLevel(level: Level) {
  threshold = LEVELS[level]
}

function write(level: Level, scope: string, message: string, extra?: unknown) {
  if (LEVELS[level] < threshold) return
  const detail = extra === undefined ? '' : ` ${extra instanceof Error ? extra.message : JSON.stringify(extra)}`
  const line = `${new Date().toISOString()} ${level.padEnd(5)} ${scope}: ${message}${detail}\n`
  if (level === 'error' || level === 'warn') process.stderr.write(line)
  else process.stdout.write(line)
}

export function logger(scope: string) {
  return {
    debug: (message: string, extra?: unknown) => write('debug', scope, message, extra),
    info: (message: string, extra?: unknown) => write('info', scope, message, extra),
    warn: (message: string, extra?: unknown) => write('warn', scope, message, extra),
    error: (message: string, extra?: unknown) => write('error', scope, message, extra),
  }
}
