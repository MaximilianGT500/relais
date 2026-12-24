import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { test } from 'node:test'

const ROOT = resolve(import.meta.dirname, '..')
const SKIPPED = new Set(['node_modules', 'dist', 'data', 'backups', '.git'])

const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

function documents(directory = ROOT): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return SKIPPED.has(entry.name) ? [] : documents(path)
    return entry.name.endsWith('.md') ? [relative(ROOT, path)] : []
  })
}

const withoutCode = (text: string) => text.replace(/^(```|~~~)[\s\S]*?^\1/gm, '')

function anchors(path: string): Set<string> {
  const seen = new Map<string, number>()
  const found = new Set<string>()
  for (const [, heading] of withoutCode(read(path)).matchAll(/^#{1,6} (.+)$/gm)) {
    const slug = heading!
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/[`*]/g, '')
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, '')
      .replace(/\s/g, '-')
    const count = seen.get(slug) ?? 0
    seen.set(slug, count + 1)
    found.add(count ? `${slug}-${count}` : slug)
  }
  return found
}

function links(path: string): string[] {
  const text = withoutCode(read(path)).replace(/`[^`\n]*`/g, 'code')
  const markdown = [...text.matchAll(/\]\(([^)\s]+)\)/g)].map((match) => match[1]!)
  const html = [...text.matchAll(/(?:href|src)="([^"]+)"/g)].map((match) => match[1]!)
  return [...markdown, ...html]
}

const REPOSITORY = 'https://github.com/MaximilianGT500/relais/blob/main/'
const RAW = 'https://raw.githubusercontent.com/MaximilianGT500/relais/main/'

function broken(path: string, link: string): string | null {
  let target = link
  let base = dirname(path)
  for (const prefix of [REPOSITORY, RAW]) {
    if (!link.startsWith(prefix)) continue
    target = link.slice(prefix.length)
    base = '.'
  }
  if (/^[a-z]+:/i.test(target)) return null
  const [file, anchor] = target.split('#')
  const found = file ? join(base, decodeURIComponent(file)) : path
  if (!existsSync(join(ROOT, found))) return `${path}: ${link} führt ins Leere`
  if (!anchor || statSync(join(ROOT, found)).isDirectory()) return null
  return anchors(found).has(decodeURIComponent(anchor)) ? null : `${path}: Abschnitt ${link} gibt es nicht`
}

function configured(): Set<string> {
  const block = /z\.object\(\{([\s\S]*?)\n\}\)/.exec(read('server/config.ts'))![1]!
  return new Set([...block.matchAll(/^ {2}([A-Z_]+):/gm)].map((match) => match[1]!))
}

function composed(): Set<string> {
  const files = ['compose.yaml', 'docker/mailcow.yml'].map(read).join('\n')
  return new Set([...files.matchAll(/\$\{([A-Z_]+)/g)].map((match) => match[1]!))
}

const INSIDE_CONTAINER = new Set(['PORT', 'HOST', 'DATA_DIR', 'DEMO'])
const READ_BY_COMPOSE = new Set(['COMPOSE_PROFILES', 'COMPOSE_FILE'])

test('Verweise in den Anleitungen führen ans Ziel', () => {
  const problems = documents().flatMap((path) => links(path).map((link) => broken(path, link)))
  assert.deepEqual(problems.filter(Boolean), [])
})

test('Verweise in Vorlagen und Beispielen führen ans Ziel', () => {
  const files = [
    '.env.example',
    '.env.en.example',
    'install.sh',
    'docker/relais-host',
    ...readdirSync(join(ROOT, '.github/ISSUE_TEMPLATE')).map((name) => `.github/ISSUE_TEMPLATE/${name}`),
  ]
  const problems = files.flatMap((path) =>
    [...read(path).matchAll(/https:\/\/(?:github\.com|raw\.githubusercontent\.com)\/[^\s)"'$]+/g)].map((match) => broken(path, match[0])),
  )
  assert.deepEqual(problems.filter(Boolean), [])
})

for (const [language, template, guide] of [
  ['deutsch', '.env.example', 'docs/env.md'],
  ['englisch', '.env.en.example', 'docs/en/env.md'],
] as const)
  test(`jede Umgebungsvariable steht in der Vorlage und in der Anleitung, ${language}`, () => {
    const listed = new Set([...read(template).matchAll(/^(?:# )?([A-Z_]+)=/gm)].map((match) => match[1]!))
    const text = read(guide)
    const known = new Set([...configured(), ...composed(), ...READ_BY_COMPOSE])
    assert.deepEqual(
      [...known].filter((name) => !INSIDE_CONTAINER.has(name) && !listed.has(name)),
      [],
    )
    assert.deepEqual(
      [...known].filter((name) => !text.includes(`\`${name}\``)),
      [],
    )
    assert.deepEqual(
      [...listed].filter((name) => !known.has(name)),
      [],
    )
  })

test('die Version ist überall dieselbe', () => {
  const { version } = JSON.parse(read('package.json')) as { version: string }
  const lock = JSON.parse(read('package-lock.json')) as { version: string; packages: Record<string, { version: string }> }
  assert.equal(lock.version, version)
  assert.equal(lock.packages['']!.version, version)
  assert.equal(/^## (\d+\.\d+\.\d+) \(\d{4}-\d{2}-\d{2}\)$/m.exec(read('CHANGELOG.md'))?.[1], version)
})
