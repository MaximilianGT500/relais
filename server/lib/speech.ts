import { readFileSync } from 'node:fs'
import { type Catalog, createSpeech, isLanguage, type Language, type Speech, type Text } from '../../shared/speech.ts'

const speeches = new Map<Language, Speech>()
let own: Language = isLanguage(process.env.RELAIS_LANGUAGE) ? process.env.RELAIS_LANGUAGE : 'de'

function catalogOf(language: Language): Catalog {
  if (language === 'de') return {}
  return JSON.parse(readFileSync(new URL(`../../shared/languages/${language}.json`, import.meta.url), 'utf8')) as Catalog
}

export function speechOf(language: Language): Speech {
  const known = speeches.get(language) ?? createSpeech(language, catalogOf(language))
  speeches.set(language, known)
  return known
}

export function setOwnLanguage(language: Language) {
  own = language
}

export const tell = (text: Text) => speechOf(own).say(text)
