import { useNavigate, useSearch } from '@tanstack/react-router'
import { useCallback } from 'react'
import type { Range } from '@shared/types.ts'
import { t } from './i18n.ts'

export const KEYS = [
  'range',
  'q',
  'status',
  'direction',
  'provider',
  'category',
  'kind',
  'via',
  'open',
  'complaint',
  'view',
  'section',
  'domain',
  'action',
  'symbol',
  'outbound',
  'service',
  'priority',
  'm',
  's',
  'a',
] as const

export type SearchKey = (typeof KEYS)[number]
export type Search = Partial<Record<SearchKey, string>>

export function readSearch(raw: Record<string, unknown>): Search {
  const search: Search = {}
  for (const key of KEYS) {
    const value = raw[key]
    if (typeof value === 'string' && value !== '') search[key] = value
  }
  return search
}

export const parseSearch = (text: string) => Object.fromEntries(new URLSearchParams(text))

export function stringifySearch(search: Record<string, unknown>): string {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(search)) if (typeof value === 'string' && value !== '') query.set(key, value)
  const text = query.toString()
  return text ? `?${text}` : ''
}

export function useFilters(): [Search, (patch: Search, options?: { replace?: boolean }) => void] {
  const search = useSearch({ strict: false }) as Search
  const navigate = useNavigate()
  const update = useCallback(
    (patch: Search, options: { replace?: boolean } = {}) => {
      void navigate({
        to: '.',
        replace: options.replace ?? false,
        resetScroll: false,
        search: (before: Search) => readSearch({ ...before, ...patch }),
      } as Parameters<typeof navigate>[0])
    },
    [navigate],
  )
  return [search, update]
}

export const RANGES: { value: Range; label: string; brief: string }[] = [
  { value: '1h', label: t`Letzte Stunde`, brief: t`1 Std.` },
  { value: '6h', label: t`Letzte 6 Stunden`, brief: t`6 Std.` },
  { value: '24h', label: t`Letzte 24 Stunden`, brief: t`24 Std.` },
  { value: '7d', label: t`Letzte 7 Tage`, brief: t`7 Tage` },
  { value: '30d', label: t`Letzte 30 Tage`, brief: t`30 Tage` },
  { value: '90d', label: t`Letzte 90 Tage`, brief: t`90 Tage` },
  { value: '1y', label: t`Letztes Jahr`, brief: t`1 Jahr` },
]

export function useRange(fallback: Range = '24h'): Range {
  const [search] = useFilters()
  return RANGES.some((range) => range.value === search.range) ? (search.range as Range) : fallback
}

export function useGo(): (to: string, search?: Search) => void {
  const { range } = useSearch({ strict: false }) as Search
  const navigate = useNavigate()
  return useCallback(
    (to, search = {}) => void navigate({ to, search: (range ? { range, ...search } : search) as never }),
    [navigate, range],
  )
}
