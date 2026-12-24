import type { Catalog, Language } from '@shared/speech.ts'
import { START } from '../clock.ts'

export async function catalogOf(language: Language): Promise<Catalog | null> {
  if (language === 'de') return {}
  const response = await fetch(`languages/${language}.json?v=${START}`).catch(() => null)
  return response?.ok ? ((await response.json()) as Catalog) : null
}
