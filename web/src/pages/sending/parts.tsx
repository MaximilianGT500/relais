import { SERVICES } from '@shared/services.ts'
import type { ServiceAccount, ServiceItem } from '@shared/types.ts'
import { Meter } from '../../charts/small.tsx'
import { ago, count, percent } from '../../lib/format.ts'
import { say, t } from '../../lib/i18n.ts'
import { useWays, wayOf } from '../../lib/ways.ts'
import type { CheckState } from '@shared/types.ts'

export const RESULTS = ['delivered', 'relayed', 'deferred', 'bounced'] as const

const STATES: Record<ServiceAccount['state'], { title: string; check: CheckState }> = {
  active: { title: t`In Ordnung`, check: 'ok' },
  sandbox: { title: t`Testbetrieb`, check: 'warn' },
  review: { title: t`Unter Beobachtung`, check: 'warn' },
  paused: { title: t`Versand pausiert`, check: 'fail' },
}

const PERIODS: Record<NonNullable<ServiceAccount['quota']>['period'], string> = {
  day: t`heute`,
  rolling: t`in 24 Std.`,
  month: t`diesen Monat`,
}

export function healthOf(item: ServiceItem, account: ServiceAccount | null | undefined): { title: string; check: CheckState } {
  if (!item.enabled) return { title: t`Ausgeschaltet`, check: 'unknown' }
  if (item.lastError) return { title: t`Nicht erreichbar`, check: 'fail' }
  return account ? STATES[account.state] : { title: t`Wird abgerufen`, check: 'unknown' }
}

export function placeOf(item: ServiceItem): string | null {
  const field = SERVICES[item.type].fields.find((entry) => entry.key === 'region')
  const chosen = item.config.region
  return say((typeof chosen === 'string' && field?.options?.find(([value]) => value === chosen)?.[1]) || null)
}

export function ServiceMark({ item, className }: { item: Pick<ServiceItem, 'type'>; className?: string }) {
  const { tone } = wayOf(useWays(), item.type)
  return <span aria-hidden="true" className={`size-2 shrink-0 rounded-[2px] ${className ?? ''}`} style={{ background: tone }} />
}

export function Quota({ account }: { account: ServiceAccount | null | undefined }) {
  const quota = account?.quota
  if (!quota) return <span className="text-faint">{t`Unbekannt`}</span>
  if (quota.limit === null)
    return (
      <span className="text-soft">
        {count(quota.used)} {PERIODS[quota.period]}
      </span>
    )
  const share = quota.limit > 0 ? quota.used / quota.limit : 1
  return (
    <span className="grid gap-1.5">
      <span className="num text-xs whitespace-nowrap text-soft">
        {t`${count(quota.used)} von ${count(quota.limit)} ${PERIODS[quota.period]}`}
      </span>
      <Meter share={share} label={t`Kontingent`} />
    </span>
  )
}

export function quotaText(account: ServiceAccount): { value: string; note: string } {
  const { quota } = account
  if (!quota) return { value: t`Unbekannt`, note: t`Meldet der Dienst nicht` }
  if (quota.limit === null) return { value: t`Unbegrenzt`, note: `${count(quota.used)} ${PERIODS[quota.period]}` }
  return {
    value: percent(quota.limit > 0 ? quota.used / quota.limit : 1),
    note: t`${count(quota.used)} von ${count(quota.limit)} ${PERIODS[quota.period]}`,
  }
}

export function feedbackText(item: ServiceItem): string {
  if (item.intake === 'none') return t`Ausgeschaltet`
  if (item.intake === 'push' && !item.live) return t`Noch nicht eingerichtet`
  return item.lastEventAt ? t`Zuletzt ${ago(item.lastEventAt)}` : t`Noch keine`
}
