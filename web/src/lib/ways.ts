import { useMemo } from 'react'
import { SERVICES, splitWay, type ServiceType } from '@shared/services.ts'
import type { MailFeature, MailServerInfo } from '@shared/types.ts'
import type { Badges } from '@shared/views.ts'
import { TONES, WAY_TONES } from '../charts/base.tsx'
import { useApi } from './api.ts'
import { t } from './i18n.ts'

export type WayId = 'server' | ServiceType

export interface Way {
  id: WayId
  title: string
  tone: string
}

const UNKNOWN: MailServerInfo = { kind: 'mailcow', title: 'Mailcow', configured: false, writable: null, features: [] }

export const useBadges = () => useApi<Badges>('badges', {}, { every: 20_000 })

export function useServer(): MailServerInfo & { can: (feature: MailFeature) => boolean } {
  const server = useBadges().data?.server ?? UNKNOWN
  return { ...server, can: (feature) => server.features.includes(feature) }
}

export function useWays(): Way[] {
  const { data } = useBadges()
  return useMemo(() => {
    const types = [...new Set((data?.sending ?? []).map((service) => service.type))]
    return [
      { id: 'server', title: data?.server.title ?? t`Mailserver`, tone: TONES.bright },
      ...types.map((type, index): Way => ({ id: type, title: SERVICES[type].title, tone: WAY_TONES[index] ?? TONES.mid })),
    ]
  }, [data])
}

export function wayOf(ways: Way[], id: string): Way {
  const { type, passage } = splitWay(id)
  if (passage) {
    const base = wayOf(ways, type)
    const server = ways[0]?.title ?? t`Mailserver`
    return passage === 'app'
      ? { ...base, title: t`${base.title}, direkt` }
      : { ...base, title: t`${server} über ${base.title}`, tone: `color-mix(in oklab, ${base.tone} 60%, ${TONES.mid})` }
  }
  return ways.find((way) => way.id === id) ?? { id: id as WayId, title: SERVICES[id as ServiceType]?.title ?? id, tone: TONES.mid }
}
