import type { Catalog, Language } from '@shared/speech.ts'

const FILES: Record<Exclude<Language, 'de'>, () => Promise<{ default: Catalog }>> = {
  en: () => import('@shared/languages/en.json'),
  fr: () => import('@shared/languages/fr.json'),
  es: () => import('@shared/languages/es.json'),
  it: () => import('@shared/languages/it.json'),
  nl: () => import('@shared/languages/nl.json'),
}

export async function catalogOf(language: Language): Promise<Catalog | null> {
  if (language === 'de') return {}
  const file = await FILES[language]().catch(() => null)
  return file?.default ?? null
}
