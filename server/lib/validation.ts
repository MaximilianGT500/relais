import { z, type ZodError } from 'zod'
import { m, packText, unpackText, type Text } from '../../shared/speech.ts'

function explain(issue: z.core.$ZodRawIssue): Text {
  switch (issue.code) {
    case 'invalid_type':
      return issue.input === undefined || issue.input === null || issue.input === '' ? m`Eine Angabe fehlt` : m`Eine Angabe ist ungültig`
    case 'invalid_format':
      return issue.format === 'email' || issue.format === 'url' ? m`Das ist keine gültige Adresse` : m`Eine Angabe hat das falsche Format`
    case 'invalid_value':
      return m`Erlaubt sind nur diese Werte: ${{ list: issue.values.map(String) }}`
    case 'too_small':
      if (issue.origin === 'string')
        return Number(issue.minimum) <= 1 ? m`Eine Angabe fehlt` : m`Mindestens ${Number(issue.minimum)} Zeichen`
      return m`Der kleinste erlaubte Wert ist ${Number(issue.minimum)}`
    case 'too_big':
      if (issue.origin === 'string') return m`Höchstens ${Number(issue.maximum)} Zeichen`
      return m`Der größte erlaubte Wert ist ${Number(issue.maximum)}`
    default:
      return m`Ungültige Eingabe`
  }
}

z.config({ customError: (issue) => packText(explain(issue)) })

export const problemsOf = (error: ZodError) =>
  error.issues.map((issue) => ({ path: issue.path.map(String).join('.'), text: unpackText(issue.message) }))
