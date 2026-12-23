import { Link } from '@tanstack/react-router'
import { CheckMark } from '../../ui/marks.tsx'

export function ReadOnlyHint({ writable }: { writable: boolean | null }) {
  if (writable !== false) return null
  return (
    <p className="mb-8 flex max-w-prose items-start gap-2.5 text-soft">
      <CheckMark state="warn" className="mt-1.5" />
      <span>
        Der API-Key von Mailcow darf nur lesen, deshalb kannst du hier nichts ändern. Trage in den{' '}
        <Link to="/einstellungen" search={{ section: 'mailcow' } as never} className="text-ink underline underline-offset-4">
          Einstellungen
        </Link>{' '}
        einen Key mit Lese-Schreib-Zugriff ein.
      </span>
    </p>
  )
}
