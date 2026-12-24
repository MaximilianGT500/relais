import { ArrowRight } from 'lucide-react'
import type { DnsEditItem, DomainHosting } from '@shared/dns.ts'
import type { RecordEdit } from '@shared/records.ts'
import type { DomainChange } from '@shared/types.ts'
import { useAdmin } from '../../app/session.tsx'
import { moment } from '../../lib/format.ts'
import { t } from '../../lib/i18n.ts'
import { Button } from '../../ui/controls.tsx'
import { Section } from '../../ui/layout.tsx'
import { canEdit, CHECKS } from './checks.tsx'
import { ValueDiff } from './diff.tsx'

export function undo(item: DnsEditItem): RecordEdit {
  return {
    type: item.type,
    name: item.name,
    remove: item.after.filter((value) => !item.before.includes(value)),
    add: item.before.filter((value) => !item.after.includes(value)),
    ...(item.ttlBefore === null ? {} : { ttl: item.ttlBefore }),
    ...(item.proxiedBefore === null ? {} : { proxied: item.proxiedBefore }),
  }
}

export function History({
  edits,
  changes,
  hosting,
  onEdit,
}: {
  edits: DnsEditItem[]
  changes: DomainChange[]
  hosting: DomainHosting[]
  onEdit: (edits: RecordEdit[], title: string) => void
}) {
  const admin = useAdmin()
  return (
    <>
      <Section title={t`In Relais geändert`} className="border-t-0">
        {edits.length === 0 ? (
          <p className="text-sm text-faint">{t`Noch keine Änderung. Jede steht danach hier und lässt sich zurücknehmen.`}</p>
        ) : (
          <ul className="border-t border-line">
            {edits.map((item) => {
              const back = [undo(item)]
              return (
                <li
                  key={item.id}
                  className="grid grid-cols-1 items-start gap-x-6 gap-y-1.5 border-b border-line py-3 text-sm md:grid-cols-[122px_minmax(0,1fr)_auto]"
                >
                  <span>
                    <span className="num block text-faint">{moment(item.at)}</span>
                    <span className="text-soft">{item.actor}</span>
                  </span>
                  <span className="min-w-0">
                    <span className="mb-1 block font-mono text-xs leading-5 break-all">
                      <span className="mr-3 text-faint">{item.type}</span>
                      {item.name}
                    </span>
                    <ValueDiff before={item.before} after={item.after} quiet />
                  </span>
                  {admin && canEdit(hosting, { edits: back }) && (
                    <Button
                      look="quiet"
                      className="-mr-3 max-md:-ml-3 max-md:justify-self-start"
                      onClick={() => onEdit(back, t`Änderung zurücknehmen`)}
                    >{t`Zurücknehmen`}</Button>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </Section>
      <Section title={t`Im DNS beobachtet`} note={t`Auch Änderungen, die jemand direkt beim Anbieter gemacht hat`}>
        {changes.length === 0 ? (
          <p className="text-sm text-faint">{t`Seit Relais mitliest, hat sich nichts geändert.`}</p>
        ) : (
          <ul className="border-t border-line">
            {changes.map((change, index) => (
              <li
                key={index}
                className="grid grid-cols-1 gap-x-6 gap-y-1 border-b border-line py-3 text-sm md:grid-cols-[122px_110px_minmax(0,1fr)]"
              >
                <span className="num text-faint">{moment(change.at)}</span>
                <span>{CHECKS.find((entry) => entry.id === change.record)?.title ?? change.record}</span>
                <span className="grid min-w-0 grid-cols-[minmax(0,1fr)_14px_minmax(0,1fr)] gap-3 font-mono text-xs leading-5 break-all whitespace-pre-wrap">
                  <span className="text-faint">{change.before ?? t`Kein Eintrag`}</span>
                  <ArrowRight size={14} className="mt-0.5 text-faint" aria-label={t`wurde zu`} />
                  <span className="text-soft">{change.after ?? t`Entfernt`}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </>
  )
}
