import { Link } from '@tanstack/react-router'
import { rich, t } from '../../lib/i18n.ts'
import { useServer } from '../../lib/ways.ts'
import { CheckMark } from '../../ui/marks.tsx'

export function ReadOnlyHint({ writable }: { writable: boolean | null }) {
  const server = useServer()
  if (writable !== false) return null
  return (
    <p className="mb-8 flex max-w-prose items-start gap-2.5 text-soft">
      <CheckMark state="warn" className="mt-1.5" />
      <span>
        {rich(
          t`Der Zugang zu ${server.title} darf nur lesen, deshalb kannst du hier nichts ändern. Trage in den <0>Einstellungen</0> einen mit Schreibrechten ein.`,
          [<Link to="/einstellungen" search={{ section: 'server' } as never} className="text-ink underline underline-offset-4" />],
        )}
      </span>
    </p>
  )
}
