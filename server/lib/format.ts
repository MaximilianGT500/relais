const numbers = new Intl.NumberFormat('de-DE')

export const count = (value: number) => numbers.format(value)

export const plural = (value: number, one: string, many: string) => `${count(value)} ${value === 1 ? one : many}`

export function percent(share: number, digits = 1): string {
  return `${new Intl.NumberFormat('de-DE', { minimumFractionDigits: 0, maximumFractionDigits: digits }).format(share * 100)} %`
}

export function duration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 90) return seconds === 1 ? '1 Sekunde' : `${seconds} Sekunden`
  const minutes = Math.round(seconds / 60)
  if (minutes < 90) return `${minutes} Minuten`
  const hours = Math.round(minutes / 60)
  if (hours < 36) return `${hours} Stunden`
  return `${Math.round(hours / 24)} Tage`
}

export const durationSince = (ms: number) => duration(ms).replace(/Tage$/, 'Tagen')
