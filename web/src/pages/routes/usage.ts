import type { RouteEntry } from '@shared/views.ts'
import { list, plural } from '../../lib/format.ts'
import { t } from '../../lib/i18n.ts'

export function usage(route: RouteEntry): string {
  const parts = [
    route.domains.length > 0 ? route.domains.join(', ') : null,
    route.mailboxes.length > 0
      ? route.mailboxes.length <= 2
        ? route.mailboxes.join(', ')
        : plural(route.mailboxes.length, t`Postfach`, t`Postfächer`)
      : null,
  ].filter((part) => part !== null)
  return parts.length > 0 ? t`Für ${list(parts)}` : t`Noch niemandem zugeordnet`
}
