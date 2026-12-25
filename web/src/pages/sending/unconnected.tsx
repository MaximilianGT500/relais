import { Link } from '@tanstack/react-router'
import { SERVICES } from '@shared/services.ts'
import { useAdmin } from '../../app/session.tsx'
import { speech, t } from '../../lib/i18n.ts'
import { useBadges, useServer } from '../../lib/ways.ts'
import { cx } from '../../ui/cx.ts'
import { Dot } from '../../ui/marks.tsx'

export function Unconnected({ className }: { className?: string }) {
  const admin = useAdmin()
  const server = useServer()
  const missing = useBadges().data?.unconnected ?? []
  if (!admin || missing.length === 0) return null
  const names = new Intl.ListFormat(speech.locale).format(missing.map((type) => SERVICES[type].title))
  return (
    <div className={cx('flex max-w-4xl items-start gap-3 rounded-md border border-line px-4 py-3', className)}>
      <span className="mt-2">
        <Dot tone="wait" />
      </span>
      <p className="min-w-0">
        {t`${server.title} sendet über ${names}, aber Relais ist dort noch nicht verbunden.`}{' '}
        <span className="text-soft">{t`Nachrichten, die deine Anwendungen direkt dorthin schicken, fehlen deshalb.`}</span>{' '}
        <Link
          to="/versand"
          search={{ view: 'add' } as never}
          className="font-medium whitespace-nowrap underline underline-offset-4"
        >{t`Jetzt verbinden`}</Link>
      </p>
    </div>
  )
}
