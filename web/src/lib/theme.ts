import { useSyncExternalStore } from 'react'

export type Theme = 'dark' | 'light' | 'system'

const STORE = 'relais.theme'
const CHANGED = 'relais-theme'

export const isTheme = (value: unknown): value is Theme => value === 'dark' || value === 'light' || value === 'system'

let current: Theme | null = null

function read(): Theme {
  if (current) return current
  try {
    const stored = localStorage.getItem(STORE)
    return isTheme(stored) ? stored : 'dark'
  } catch {
    return 'dark'
  }
}

export function chooseTheme(theme: Theme) {
  current = theme
  try {
    localStorage.setItem(STORE, theme)
  } catch {
    document.documentElement.dataset.theme = theme === 'light' ? 'light' : 'dark'
  }
  dispatchEvent(new Event(CHANGED))
}

function subscribe(update: () => void) {
  const onStorage = () => {
    current = null
    update()
  }
  addEventListener(CHANGED, update)
  addEventListener('storage', onStorage)
  return () => {
    removeEventListener(CHANGED, update)
    removeEventListener('storage', onStorage)
  }
}

export const useTheme = (): Theme => useSyncExternalStore(subscribe, read)
