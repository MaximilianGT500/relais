import { Dialog as BaseDialog } from '@base-ui/react/dialog'
import { Menu } from '@base-ui/react/menu'
import { Link, Outlet, useLocation, useNavigate } from '@tanstack/react-router'
import { Menu as MenuIcon, Search as SearchIcon, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { FAILURES, type FailureCategory } from '@shared/failures.ts'
import type { Text } from '@shared/speech.ts'
import type { Badges } from '@shared/views.ts'
import { queries, send } from '../lib/api.ts'
import { ago, count } from '../lib/format.ts'
import { say, t } from '../lib/i18n.ts'
import { connectLive, disconnectLive, useLive, useOnline } from '../lib/live.ts'
import { useFilters } from '../lib/search.ts'
import { useBadges } from '../lib/ways.ts'
import { MessageDrawer } from '../pages/message.tsx'
import { RecipientDrawer } from '../pages/recipients.tsx'
import { ScanDrawer } from '../pages/scan.tsx'
import { Button, Tip } from '../ui/controls.tsx'
import { cx } from '../ui/cx.ts'
import { Dot, Logo } from '../ui/marks.tsx'
import { notify } from '../ui/overlay.tsx'
import { LanguageSelect } from './language.tsx'
import { NAV, pageFor } from './nav.ts'
import { Palette } from './palette.tsx'
import { useSession } from './session.tsx'
import { ThemeSelect } from './theme.tsx'

function useNow(pause = 1000): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), pause)
    return () => clearInterval(timer)
  }, [pause])
  return now
}

const LINE = '-mx-2 flex items-center gap-2 rounded-sm px-2 py-0.5 text-soft hover:bg-raise hover:text-ink'

function SourceLines({ badges, sidebar = false }: { badges: Badges; sidebar?: boolean }) {
  const now = useNow()
  const online = useOnline()
  const groups = [
    { id: 'server', title: badges.server.title, to: '/einstellungen', section: 'server', prefix: 'server.' },
    ...(badges.rspamd ? [{ id: 'rspamd', title: 'Rspamd', to: '/einstellungen', section: 'rspamd', prefix: 'rspamd.' }] : []),
    ...badges.sending.map(({ id, name }) => ({
      id: `sending-${id}`,
      title: name,
      to: `/versand/${id}`,
      section: '',
      prefix: `sending.${id}.`,
    })),
  ].map((group) => {
    const sources = badges.sources.filter((source) => source.id.startsWith(group.prefix) && source.enabled)
    return {
      ...group,
      sources,
      failing: sources.find((source) => !source.ok),
      last: Math.max(0, ...sources.map((source) => source.lastOkAt ?? 0)),
    }
  })
  const fold = sidebar && groups.length > 2
  const working = groups.filter((group) => group.sources.length > 0 && !group.failing).length
  return (
    <div className="grid gap-1 text-xs">
      {!online && (
        <div className="mb-1 flex items-center gap-2 text-wait">
          <Dot tone="wait" />
          {t`Keine Live-Verbindung`}
        </div>
      )}
      {fold && (
        <Link to="/einstellungen" search={{ section: 'sources' } as never} className={cx(LINE, 'hidden low:flex')}>
          <Dot tone={working === groups.length ? 'ok' : 'fail'} />
          <span className="truncate">{t`Datenquellen`}</span>
          <span className="num ml-auto shrink-0 text-faint">{t`${count(working)} von ${count(groups.length)}`}</span>
        </Link>
      )}
      {groups.map(({ sources, failing, last, ...group }) => {
        const line = (
          <Link
            to={group.to}
            search={(group.section ? { section: sources.length > 0 ? 'sources' : group.section } : {}) as never}
            className={LINE}
          >
            <Dot tone={sources.length === 0 ? 'off' : failing ? 'fail' : 'ok'} />
            <span className="truncate">{group.title}</span>
            <span className="num ml-auto shrink-0 text-faint">
              {sources.length === 0
                ? t`inaktiv`
                : failing
                  ? t`Fehler`
                  : last === 0
                    ? t`startet`
                    : now - last < 60_000
                      ? t`gerade eben`
                      : ago(last, now)}
            </span>
          </Link>
        )
        return failing?.lastError ? (
          <Tip key={group.id} text={`${say(failing.title)}: ${say(failing.lastError)}`}>
            {line}
          </Tip>
        ) : (
          <div key={group.id} className={cx(fold && !failing && sources.length > 0 && 'low:hidden')}>
            {line}
          </div>
        )
      })}
    </div>
  )
}

function UserMenu() {
  const { user, demo, home, version } = useSession()
  const navigate = useNavigate()
  const logout = async () => {
    await send('POST', 'logout').catch(() => null)
    disconnectLive()
    queries.clear()
    await queries.invalidateQueries()
    location.assign('/')
  }
  if (demo)
    return (
      <div className="grid gap-1">
        <div className="flex items-center justify-between gap-3">
          <LanguageSelect quiet className="-mx-3 h-7 text-xs" />
          <ThemeSelect />
        </div>
        <div className="flex justify-between gap-3 text-xs text-faint">
          {t`Demo mit erfundenen Daten`}
          {home && <a href={home} className="shrink-0 text-soft underline underline-offset-4 hover:text-ink">{t`Website`}</a>}
        </div>
      </div>
    )
  return (
    <Menu.Root>
      <Menu.Trigger className="-mx-2 flex items-center justify-between rounded-sm px-2 py-1 text-left text-xs text-soft hover:bg-raise hover:text-ink data-popup-open:bg-raise">
        <span className="truncate">{user?.name}</span>
        <span className="text-faint">{user?.role === 'admin' ? 'Admin' : t`Lesen`}</span>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner side="top" align="start" sideOffset={6} className="z-50">
          <Menu.Popup className="min-w-48 rounded-lg border border-edge bg-sheet p-1 text-sm shadow-2xl shadow-shade outline-hidden">
            <Menu.Item
              onClick={() => void navigate({ to: '/einstellungen', search: { section: 'account' } as never })}
              className="cursor-default rounded-md px-3 py-1.5 outline-hidden data-highlighted:bg-raise"
            >{t`Mein Konto`}</Menu.Item>
            <Menu.Item
              onClick={() => void logout()}
              className="cursor-default rounded-md px-3 py-1.5 outline-hidden data-highlighted:bg-raise"
            >{t`Abmelden`}</Menu.Item>
            <div className="mt-1 grid gap-2 border-t border-line px-3 pt-2 pb-1 text-xs text-faint">
              <ThemeSelect />
              Relais {version}
            </div>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  )
}

function NavList({ badges, onPick }: { badges: Badges | undefined; onPick?: () => void }) {
  const [search] = useFilters()
  const { pathname } = useLocation()
  return (
    <nav aria-label={t`Hauptnavigation`} className="grid gap-4 max-lg:gap-5 low:gap-3 flat:gap-2">
      {NAV.map((group, index) => (
        <ul key={index} className="grid">
          {group.map((item) => {
            if (badges && item.shown && !item.shown(badges)) return null
            const amount = badges ? (item.badge?.(badges) ?? 0) : 0
            const active = pageFor(pathname) === item
            return (
              <li key={item.to}>
                <Link
                  to={item.to}
                  search={(search.range ? { range: search.range } : {}) as never}
                  onClick={onPick}
                  aria-current={active ? 'page' : undefined}
                  className={cx(
                    '-mx-2.5 flex h-8 items-center justify-between rounded-md px-2.5 text-sm max-lg:h-10 max-lg:text-base low:h-7 flat:h-6.5',
                    active ? 'bg-raise font-medium text-ink' : 'text-soft hover:text-ink',
                  )}
                >
                  {item.title}
                  {amount > 0 && (
                    <span className={cx('num text-xs font-normal', item.urgent ? 'text-fail' : 'text-faint')}>{count(amount)}</span>
                  )}
                </Link>
              </li>
            )
          })}
        </ul>
      ))}
    </nav>
  )
}

function useBounceNotices(open: (message: number) => void) {
  const pending = useRef<{ message: number; rcpt: string; category: string }[]>([])
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useLive(
    'bounce',
    useCallback(
      (payload) => {
        pending.current.push(payload as (typeof pending.current)[number])
        timer.current ??= setTimeout(() => {
          const batch = pending.current
          pending.current = []
          timer.current = null
          const first = batch[0]!
          if (batch.length === 1) {
            notify(t`Bounce bei ${first.rcpt}`, say(FAILURES[first.category as FailureCategory]?.title), {
              tone: 'fail',
              action: { label: t`Nachricht ansehen`, run: () => open(first.message) },
            })
          } else {
            notify(
              t`${batch.length} neue Bounces`,
              [...new Set(batch.map((entry) => say(FAILURES[entry.category as FailureCategory]?.title ?? t`Nicht eindeutig`)))]
                .slice(0, 3)
                .join(', '),
              { tone: 'fail' },
            )
          }
        }, 1500)
      },
      [open],
    ),
  )
  useLive(
    'incident',
    useCallback((payload) => {
      if (payload.state === 'opened' && payload.severity !== 'info')
        notify(say(payload.title as Text), undefined, payload.severity === 'critical' ? { tone: 'fail' } : {})
      if (payload.state === 'resolved') notify(t`Behoben`, say(payload.title as Text))
    }, []),
  )
}

export function Shell() {
  const [search, setFilters] = useFilters()
  const { pathname } = useLocation()
  const [menu, setMenu] = useState(false)
  const [finder, setFinder] = useState(false)
  const badges = useBadges()
  const title = pageFor(pathname)?.title ?? 'Relais'
  const openMessage = useCallback((message: number) => setFilters({ m: String(message), s: '', a: '' }), [setFilters])
  useBounceNotices(openMessage)

  useEffect(() => {
    connectLive()
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setFinder((before) => !before)
      }
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    const amount = badges.data?.incidents ?? 0
    document.title = `${amount > 0 ? `(${amount}) ` : ''}${title} – Relais`
  }, [title, badges.data?.incidents])

  return (
    <div className="lg:grid lg:grid-cols-[232px_minmax(0,1fr)]">
      <a
        href="#inhalt"
        className="sr-only z-50 rounded-md bg-bright px-3 py-2 text-ground focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
      >{t`Zum Inhalt springen`}</a>
      <aside className="sticky top-0 hidden h-dvh flex-col border-r border-line px-6 pt-7 pb-5 lg:flex flat:pt-5 flat:pb-4">
        <Link to="/" className="mb-6 flex items-center gap-2.5 text-lg font-medium tracking-[-0.02em] flat:mb-4">
          <Logo />
          Relais
        </Link>
        <button
          type="button"
          onClick={() => setFinder(true)}
          className="mb-6 flex h-8 items-center gap-2 rounded-md border border-line px-2.5 text-sm text-faint hover:border-edge hover:text-ink flat:mb-4"
        >
          <SearchIcon size={14} />
          {t`Suchen`}
          <kbd className="ml-auto font-sans text-xs">{navigator.platform.startsWith('Mac') ? '⌘ K' : t`Strg K`}</kbd>
        </button>
        <div className="no-bar -mx-6 min-h-0 flex-1 overflow-y-auto px-6">
          <NavList badges={badges.data} />
        </div>
        <div className="mt-4 grid gap-3 border-t border-line pt-4">
          {badges.data && <SourceLines badges={badges.data} sidebar />}
          <UserMenu />
        </div>
      </aside>

      <header className="sticky top-0 z-30 flex h-14 items-center gap-1 border-b border-line bg-ground px-4 lg:hidden">
        <Link to="/" className="mr-auto flex items-center gap-2.5 text-lg font-medium tracking-[-0.02em]">
          <Logo />
          Relais
        </Link>
        <Button look="quiet" aria-label={t`Suchen`} onClick={() => setFinder(true)} icon={<SearchIcon size={18} />} className="size-10" />
        <Button look="quiet" aria-label={t`Menü öffnen`} onClick={() => setMenu(true)} icon={<MenuIcon size={18} />} className="size-10" />
      </header>
      <BaseDialog.Root open={menu} onOpenChange={setMenu}>
        <BaseDialog.Portal>
          <BaseDialog.Popup className="fixed inset-0 z-40 flex flex-col bg-ground outline-hidden lg:hidden">
            <div className="flex h-14 shrink-0 items-center border-b border-line px-4">
              <BaseDialog.Title className="mr-auto text-lg font-medium">{t`Menü`}</BaseDialog.Title>
              <BaseDialog.Close
                render={<Button look="quiet" aria-label={t`Menü schließen`} icon={<X size={18} />} className="size-10" />}
              />
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
              <NavList badges={badges.data} onPick={() => setMenu(false)} />
              <div className="mt-8 grid gap-4 border-t border-line pt-5">
                {badges.data && <SourceLines badges={badges.data} />}
                <UserMenu />
              </div>
            </div>
          </BaseDialog.Popup>
        </BaseDialog.Portal>
      </BaseDialog.Root>

      <main id="inhalt" className="min-w-0 px-4 pb-20 sm:px-6 lg:px-10">
        <div className="mx-auto max-w-[1480px]">
          <Outlet />
        </div>
      </main>

      <MessageDrawer id={search.m} onClose={() => setFilters({ m: '' })} />
      <ScanDrawer id={search.s} onClose={() => setFilters({ s: '' })} />
      <RecipientDrawer address={search.a} onClose={() => setFilters({ a: '' })} />
      <Palette open={finder} onClose={() => setFinder(false)} range={search.range} />
    </div>
  )
}
