import { createRootRoute, createRoute, createRouter, lazyRouteComponent, redirect } from '@tanstack/react-router'
import { Shell } from './app/shell.tsx'
import { t } from './lib/i18n.ts'
import { parseSearch, readSearch, stringifySearch } from './lib/search.ts'
import { Empty } from './ui/layout.tsx'

const root = createRootRoute({
  component: Shell,
  validateSearch: readSearch,
  notFoundComponent: () => (
    <div className="pt-8">
      <Empty title={t`Diese Seite gibt es nicht`}>{t`Wähle links einen Bereich.`}</Empty>
    </div>
  ),
  errorComponent: ({ error }) => (
    <div className="pt-8">
      <Empty title={t`Die Seite konnte nicht angezeigt werden`}>{error instanceof Error ? error.message : String(error)}</Empty>
    </div>
  ),
})

const page = <T extends Record<string, unknown>>(path: string, load: () => Promise<T>, name: keyof T & string) =>
  createRoute({ getParentRoute: () => root, path, component: lazyRouteComponent(load, name) })

const moved = createRoute({
  getParentRoute: () => root,
  path: '/ses',
  beforeLoad: () => {
    throw redirect({ to: '/versand', replace: true })
  },
})

const tree = root.addChildren([
  page('/', () => import('./pages/overview.tsx'), 'Overview'),
  page('/nachrichten', () => import('./pages/messages.tsx'), 'Messages'),
  page('/bounces', () => import('./pages/bounces.tsx'), 'Bounces'),
  page('/empfaenger', () => import('./pages/recipients.tsx'), 'Recipients'),
  page('/warteschlange', () => import('./pages/queue.tsx'), 'Queue'),
  page('/anbieter', () => import('./pages/providers.tsx'), 'Providers'),
  page('/rspamd', () => import('./pages/rspamd.tsx'), 'Rspamd'),
  page('/quarantaene', () => import('./pages/quarantine.tsx'), 'Quarantine'),
  page('/versand', () => import('./pages/sending/index.tsx'), 'Sending'),
  page('/versand/$id', () => import('./pages/sending/detail.tsx'), 'SendingService'),
  page('/domains', () => import('./pages/domains/index.tsx'), 'Domains'),
  page('/blocklisten', () => import('./pages/blocklists.tsx'), 'Blocklists'),
  page('/berichte', () => import('./pages/reports.tsx'), 'Reports'),
  page('/postfaecher', () => import('./pages/mailboxes/index.tsx'), 'Mailboxes'),
  page('/versandwege', () => import('./pages/routes/index.tsx'), 'Routes'),
  page('/dienste', () => import('./pages/services.tsx'), 'Services'),
  page('/protokolle', () => import('./pages/logs.tsx'), 'Logs'),
  page('/alarme', () => import('./pages/alerts.tsx'), 'Alerts'),
  page('/einstellungen', () => import('./pages/settings/index.tsx'), 'Settings'),
  moved,
])

export const router = createRouter({
  routeTree: tree,
  parseSearch,
  stringifySearch,
  defaultPreload: 'intent',
  defaultPendingMs: 300,
  scrollRestoration: true,
})
