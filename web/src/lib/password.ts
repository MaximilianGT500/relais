import type { PasswordRules } from '@shared/views.ts'
import { list } from './format.ts'
import { t } from './i18n.ts'

const LOWER = 'abcdefghjkmnpqrstuvwxyz'
const UPPER = 'ABCDEFGHJKMNPQRSTUVWXYZ'
const DIGITS = '23456789'

function pick(alphabet: string): string {
  const limit = Math.floor(256 / alphabet.length) * alphabet.length
  const buffer = new Uint8Array(1)
  do crypto.getRandomValues(buffer)
  while (buffer[0]! >= limit)
  return alphabet[buffer[0]! % alphabet.length]!
}

export function createPassword(rules: PasswordRules | null): string {
  const groups = Math.max(4, Math.ceil(((rules?.length ?? 0) + 1) / 5))
  return Array.from({ length: groups }, () => [LOWER, UPPER, DIGITS, LOWER + UPPER + DIGITS].map(pick).join('')).join('-')
}

export function passwordProblem(password: string, rules: PasswordRules | null): string | null {
  if (!rules || password === '') return null
  const missing = [
    rules.letters && !/[a-z]/i.test(password) ? t`ein Buchstabe` : null,
    rules.mixedCase && !(/[a-z]/.test(password) && /[A-Z]/.test(password)) ? t`Groß- und Kleinbuchstaben` : null,
    rules.numbers && !/\d/.test(password) ? t`eine Zahl` : null,
    rules.special && !/[^a-z\d]/i.test(password) ? t`ein Sonderzeichen` : null,
  ].filter((entry) => entry !== null)
  if (password.length < rules.length) return t`Mindestens ${rules.length} Zeichen`
  return missing.length > 0 ? t`Es fehlt noch: ${missing.join(', ')}` : null
}

export function rulesText(rules: PasswordRules | null): string {
  if (!rules) return ''
  const parts = [
    rules.mixedCase ? t`Groß- und Kleinbuchstaben` : rules.letters ? t`Buchstaben` : null,
    rules.numbers ? t`Zahlen` : null,
    rules.special ? t`Sonderzeichen` : null,
  ].filter((entry) => entry !== null)
  return parts.length > 0 ? t`Mindestens ${rules.length} Zeichen, mit ${list(parts)}` : t`Mindestens ${rules.length} Zeichen`
}
