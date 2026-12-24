import { Fragment, cloneElement, createElement, type ReactElement, type ReactNode } from 'react'
import { createSpeech, isLanguage, keyOf, type Language, type Speech, type Text, type Value } from '@shared/speech.ts'
import { catalogOf } from './catalogs.ts'

const STORE = 'relais.language'

export let speech: Speech = createSpeech('de', {}, navigator.languages)
export let wanted: Language = 'de'

export async function speak(language: Language) {
  wanted = language
  const catalog = await catalogOf(language)
  if (!catalog) return
  speech = createSpeech(language, catalog, navigator.languages)
  document.documentElement.lang = language
}

function stored(): string | null {
  try {
    return localStorage.getItem(STORE)
  } catch {
    return null
  }
}

export function remember(language: Language) {
  try {
    localStorage.setItem(STORE, language)
  } catch {
    return
  }
}

export function preferred(own: Language | null | undefined, fallback: Language): Language {
  const chosen = stored()
  const spoken = navigator.languages.map((entry) => entry.slice(0, 2).toLowerCase()).find(isLanguage)
  return own ?? (isLanguage(chosen) ? chosen : null) ?? spoken ?? fallback
}

export const t = (parts: TemplateStringsArray, ...values: Value[]) => speech.fill(keyOf(parts), values)
export const say = (text: Text | null | undefined) => speech.say(text)

export function rich(text: string, nodes: ReactNode[]): ReactNode {
  const result: ReactNode[] = []
  const pattern = /<(\d+)(?:\/>|>(.*?)<\/\1>)/gs
  let last = 0
  for (const match of text.matchAll(pattern)) {
    if (match.index > last) result.push(text.slice(last, match.index))
    const node = nodes[Number(match[1])]
    result.push(
      match[2] === undefined
        ? createElement(Fragment, { key: match.index }, node)
        : cloneElement(node as ReactElement<{ children?: ReactNode }>, { key: match.index }, match[2]),
    )
    last = match.index + match[0].length
  }
  if (last < text.length) result.push(text.slice(last))
  return result
}
