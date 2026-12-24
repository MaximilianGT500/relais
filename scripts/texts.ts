import { globSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseAst } from 'vite'
import { keyOf, LANGUAGE_IDS, type Catalog, type Language } from '../shared/speech.ts'

const root = resolve(import.meta.dirname, '..')
const SOURCES = ['shared/*.ts', 'server/**/*.ts', 'web/src/**/*.{ts,tsx}', 'demo/src/**/*.ts']
const TAGS = new Set(['m', 't'])

interface Node {
  type: string
  start: number
  [field: string]: unknown
}

const isNode = (value: unknown): value is Node => typeof value === 'object' && value !== null && 'type' in value

function keyIn(node: Node): string | null {
  if (node.type === 'TaggedTemplateExpression' && TAGS.has((node.tag as Node).name as string))
    return keyOf(((node.quasi as Node).quasis as { value: { cooked: string } }[]).map((part) => part.value.cooked))
  if (node.type !== 'CallExpression' || (node.callee as Node).name !== 'look') return null
  const [first] = node.arguments as Node[]
  return first?.type === 'Literal' ? String(first.value) : null
}

function walk(node: Node, found: (key: string, start: number) => void) {
  const key = keyIn(node)
  if (key && /\p{L}/u.test(key)) found(key, node.start)
  for (const value of Object.values(node)) for (const entry of Array.isArray(value) ? value : [value]) if (isNode(entry)) walk(entry, found)
}

export function textsInCode(): Map<string, string> {
  const texts = new Map<string, string>()
  for (const file of SOURCES.flatMap((pattern) => globSync(pattern, { cwd: root }).toSorted())) {
    const code = readFileSync(resolve(root, file), 'utf8')
    walk(parseAst(code, { lang: file.endsWith('x') ? 'tsx' : 'ts' }) as unknown as Node, (key, start) => {
      if (!texts.has(key)) texts.set(key, `${file}:${code.slice(0, start).split('\n').length}`)
    })
  }
  return texts
}

const pathOf = (language: Language) => resolve(root, `shared/languages/${language}.json`)
export const readCatalog = (language: Language) => JSON.parse(readFileSync(pathOf(language), 'utf8')) as Catalog
export const TRANSLATED = LANGUAGE_IDS.filter((language) => language !== 'de')

const slots = (text: string) => (text.match(/\{\d+\}|<\/?\d+\/?>/g) ?? []).toSorted().join(' ')
export const sameSlots = (key: string, text: string) => slots(key) === slots(text)

if (import.meta.main) {
  const texts = textsInCode()
  console.log(`${texts.size} Texte im Code`)
  for (const language of TRANSLATED) {
    const catalog = readCatalog(language)
    const missing = [...texts.keys()].filter((key) => !catalog[key])
    const unused = Object.keys(catalog).filter((key) => !texts.has(key))
    const broken = Object.entries(catalog).filter(([key, text]) => !sameSlots(key, text))
    console.log(`\n${language}: ${missing.length} fehlen, ${unused.length} überflüssig, ${broken.length} mit falschen Platzhaltern`)
    for (const key of missing) console.log(`  fehlt        ${texts.get(key)}  ${key}`)
    for (const key of unused) console.log(`  überflüssig  ${key}`)
    for (const [key, text] of broken) console.log(`  Platzhalter  ${key} → ${text}`)
    if (missing.length + broken.length > 0) process.exitCode = 1
    if (!process.argv.includes('--write')) continue
    const sorted = Object.fromEntries([...texts.keys()].flatMap((key) => (catalog[key] ? [[key, catalog[key]]] : [])))
    writeFileSync(pathOf(language), `${JSON.stringify(sorted, null, 2)}\n`)
  }
}
