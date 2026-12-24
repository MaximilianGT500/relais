import { Link } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import { SERVICES } from '@shared/services.ts'
import type { ServiceSet } from '@shared/types.ts'
import type { SendingDetail } from '@shared/views.ts'
import { useAdmin } from '../../app/session.tsx'
import { send, useSend } from '../../lib/api.ts'
import { ago } from '../../lib/format.ts'
import { rich, t } from '../../lib/i18n.ts'
import { Button, CopyButton } from '../../ui/controls.tsx'
import { Facts, Section } from '../../ui/layout.tsx'
import { CheckMark } from '../../ui/marks.tsx'
import { complain, notify } from '../../ui/overlay.tsx'
import { Steps } from '../settings/form.tsx'
import { TOUCHES } from './connect.tsx'

const EVENTS: Record<string, string> = {
  SEND: t`Gesendet`,
  DELIVERY: t`Zugestellt`,
  BOUNCE: t`Bounce`,
  COMPLAINT: t`Beschwerde`,
  REJECT: t`Abgewiesen`,
  DELIVERY_DELAY: t`Verzögert`,
  RENDERING_FAILURE: t`Vorlagenfehler`,
  OPEN: t`Geöffnet`,
  CLICK: t`Geklickt`,
  SUBSCRIPTION: t`Abmeldung`,
}
const NEEDED = ['SEND', 'DELIVERY', 'BOUNCE', 'COMPLAINT', 'REJECT', 'DELIVERY_DELAY']

const missingIn = (set: ServiceSet) => {
  const active = new Set(set.destinations.filter((destination) => destination.enabled).flatMap((destination) => destination.events))
  return NEEDED.filter((event) => !active.has(event))
}

function Address({ hook }: { hook: string }) {
  return (
    <span className="flex items-start gap-1">
      <span className="min-w-0 break-all">{hook}</span>
      <CopyButton text={hook} className="-my-1" />
    </span>
  )
}

function Sets({ sets }: { sets: ServiceSet[] }) {
  return (
    <ul className="mt-6 border-b border-line">
      {sets.map((set) => {
        const missing = missingIn(set)
        return (
          <li
            key={set.name}
            className="grid grid-cols-1 gap-x-6 gap-y-1 border-t border-line py-3 text-sm sm:grid-cols-[180px_minmax(0,1fr)]"
          >
            <span className="flex items-center gap-2.5 font-medium">
              <CheckMark state={missing.length === 0 ? 'ok' : 'warn'} />
              <span className="min-w-0">{set.name}</span>
            </span>
            <span className="text-soft">
              {missing.length === 0
                ? t`Meldet alles, was Relais braucht`
                : t`Meldet nicht: ${missing.map((event) => EVENTS[event] ?? event).join(', ')}`}
              {set.destinations.map((destination) => (
                <span key={destination.name} className="block break-all text-faint">
                  {destination.name}: {destination.target}
                </span>
              ))}
            </span>
          </li>
        )
      })}
    </ul>
  )
}

export function Feedback({ data }: { data: SendingDetail }) {
  const admin = useAdmin()
  const { item, can, secure } = data
  const service = SERVICES[item.type].title
  const hook = item.hook && (item.hook.startsWith('http') ? item.hook : `${location.origin}${item.hook}`)
  const connect = useSend(() => send('POST', `sending/${item.id}/connect`), TOUCHES)
  const ways: Record<typeof item.intake, ReactNode> = {
    pull: item.live
      ? t`${service} meldet Ergebnisse sofort, zusätzlich fragt Relais regelmäßig nach`
      : t`Relais fragt ${service} regelmäßig ab`,
    push: item.live ? t`${service} meldet Ergebnisse sofort` : t`Noch nicht eingerichtet, Relais kennt nur die Übergabe`,
    queue: t`Über eine SQS-Warteschlange`,
    none: t`Ausgeschaltet, Relais kennt nur die Übergabe`,
  }
  const open = admin && can.connect && !item.live
  const sns = admin && item.type === 'ses' && item.intake === 'push' && !item.live && hook
  return (
    <Section
      title={t`Rückmeldungen`}
      actions={
        open &&
        secure && (
          <Button
            look={item.intake === 'push' ? 'solid' : 'line'}
            busy={connect.isPending}
            onClick={() =>
              connect.mutate(undefined, {
                onSuccess: () => notify(t`Rückmeldungen eingerichtet`, t`${service} meldet Ergebnisse ab jetzt sofort.`),
                onError: complain,
              })
            }
          >
            {item.intake === 'push' ? t`Einrichten` : t`Sofort melden lassen`}
          </Button>
        )
      }
    >
      <Facts
        items={[
          [t`Empfang`, ways[item.intake]],
          [t`Letztes Ereignis`, item.lastEventAt ? ago(item.lastEventAt) : t`Noch keines`],
          ...(hook && item.live ? ([[t`Adresse`, <Address key="hook" hook={hook} />]] as [string, ReactNode][]) : []),
        ]}
      />
      {open && !secure && (
        <p className="mt-5 flex max-w-prose items-start gap-2.5 text-soft">
          <CheckMark state={item.intake === 'push' ? 'warn' : 'info'} className="mt-1.5" />
          <span>
            {rich(
              t`Damit ${service} Ergebnisse sofort meldet, muss Relais über HTTPS aus dem Internet erreichbar sein. Trage die Adresse unter <0>Benachrichtigungen</0> ein.`,
              [<Link to="/einstellungen" search={{ section: 'notices' } as never} className="text-ink underline underline-offset-4" />],
            )}
          </span>
        </p>
      )}
      {sns && (
        <div className="mt-6 max-w-prose">
          <Steps
            items={[
              <>{t`Lege in Amazon SNS ein Standard-Thema an.`}</>,
              <>
                {t`Abonniere es mit dem Protokoll HTTPS und dieser Adresse. Relais bestätigt das Abo von selbst.`}
                <span className="mt-1 block text-ink">
                  <Address hook={hook} />
                </span>
              </>,
              <>{t`Füge deinem Konfigurationssatz in SES ein Ereignisziel mit diesem Thema hinzu und wähle Senden, Zustellung, Bounce, Beschwerde, Ablehnung und Verzögerung.`}</>,
              <>{t`Stelle den Satz als Standard für deine Identität ein.`}</>,
            ]}
          />
        </div>
      )}
      {data.sets && data.sets.data.length > 0 && <Sets sets={data.sets.data} />}
    </Section>
  )
}
