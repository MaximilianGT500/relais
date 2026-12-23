import type { PasswordRules } from '@shared/views.ts'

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
    rules.letters && !/[a-z]/i.test(password) ? 'ein Buchstabe' : null,
    rules.mixedCase && !(/[a-z]/.test(password) && /[A-Z]/.test(password)) ? 'Groß- und Kleinbuchstaben' : null,
    rules.numbers && !/\d/.test(password) ? 'eine Zahl' : null,
    rules.special && !/[^a-z\d]/i.test(password) ? 'ein Sonderzeichen' : null,
  ].filter((entry) => entry !== null)
  if (password.length < rules.length) return `Mindestens ${rules.length} Zeichen`
  return missing.length > 0 ? `Es fehlt noch: ${missing.join(', ')}` : null
}

export function rulesText(rules: PasswordRules | null): string {
  if (!rules) return ''
  const parts = [
    rules.mixedCase ? 'Groß- und Kleinbuchstaben' : rules.letters ? 'Buchstaben' : null,
    rules.numbers ? 'Zahlen' : null,
    rules.special ? 'Sonderzeichen' : null,
  ].filter((entry) => entry !== null)
  return `Mindestens ${rules.length} Zeichen${parts.length > 0 ? `, mit ${parts.join(' und ')}` : ''}`
}
