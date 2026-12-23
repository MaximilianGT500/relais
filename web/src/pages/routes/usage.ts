import type { RouteEntry } from '@shared/views.ts'
import { plural } from '../../lib/format.ts'

export function usage(route: RouteEntry): string {
  const parts = [
    route.domains.length > 0 ? route.domains.join(', ') : null,
    route.mailboxes.length > 0
      ? route.mailboxes.length <= 2
        ? route.mailboxes.join(', ')
        : plural(route.mailboxes.length, 'Postfach', 'Postfächer')
      : null,
  ].filter(Boolean)
  return parts.length > 0 ? `Für ${parts.join(' und ')}` : 'Noch niemandem zugeordnet'
}
