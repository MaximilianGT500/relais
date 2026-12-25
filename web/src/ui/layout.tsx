import { Tabs as BaseTabs } from '@base-ui/react/tabs'
import { Link } from '@tanstack/react-router'
import { ChevronLeft } from 'lucide-react'
import { useId, type ReactNode } from 'react'
import type { Range } from '@shared/types.ts'
import { count } from '../lib/format.ts'
import { t } from '../lib/i18n.ts'
import { RANGES, useFilters, useRange } from '../lib/search.ts'
import { Button, Select, Spinner } from './controls.tsx'
import { cx } from './cx.ts'

export function Page({
  title,
  actions,
  children,
  intro,
  back,
}: {
  title: string
  actions?: ReactNode
  children: ReactNode
  intro?: ReactNode
  back?: { to: string; label: string }
}) {
  return (
    <>
      <header className="flex flex-wrap items-center gap-x-4 gap-y-3 pt-6 pb-6 lg:pt-9">
        <div className="mr-auto min-w-0">
          {back && (
            <Link to={back.to} className="mb-1.5 flex w-fit items-center gap-1 rounded-sm text-sm text-soft hover:text-ink">
              <ChevronLeft size={14} className="-ml-1" />
              {back.label}
            </Link>
          )}
          <h1 className="text-xl font-medium tracking-[-0.015em] break-words">{title}</h1>
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        {intro && (
          <div className="basis-full">
            <p className="max-w-prose text-soft">{intro}</p>
          </div>
        )}
      </header>
      {children}
    </>
  )
}

export function Section({
  title,
  note,
  actions,
  children,
  className,
}: {
  title?: string
  note?: ReactNode
  actions?: ReactNode
  children: ReactNode
  className?: string
}) {
  const id = useId()
  return (
    <section aria-labelledby={title ? id : undefined} className={cx('min-w-0 border-t border-line pt-5 pb-10', className)}>
      {(title || actions) && (
        <div className="mb-4 flex min-h-8 flex-wrap items-center gap-x-4 gap-y-2">
          {title && (
            <h2 id={id} className="min-w-0 text-base font-medium">
              {title}
            </h2>
          )}
          {note && <div className="min-w-0 text-sm text-faint">{note}</div>}
          {actions && <div className="ml-auto flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  )
}

export function Columns({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx('grid grid-cols-1 gap-x-12 xl:grid-cols-2', className)}>{children}</div>
}

export function RangePicker({ fallback = '24h' }: { fallback?: Range }) {
  const range = useRange(fallback)
  const [, setFilters] = useFilters()
  return (
    <Select
      label={t`Zeitraum`}
      value={range}
      options={RANGES}
      onChange={(next) => setFilters({ range: next === fallback ? '' : next })}
      className="min-w-44"
    />
  )
}

export function Tabs({
  value,
  onChange,
  tabs,
}: {
  value: string
  onChange: (value: string) => void
  tabs: { value: string; label: string; count?: number | null }[]
}) {
  return (
    <BaseTabs.Root value={value} onValueChange={(next) => onChange(String(next))}>
      <BaseTabs.List className="no-bar relative flex gap-6 overflow-x-auto border-b border-line">
        {tabs.map((tab) => (
          <BaseTabs.Tab
            key={tab.value}
            value={tab.value}
            className="flex h-10 items-center gap-2 text-sm whitespace-nowrap text-soft hover:text-ink focus-visible:-outline-offset-2 data-active:text-ink"
          >
            {tab.label}
            {tab.count ? <span className="num text-faint">{count(tab.count)}</span> : null}
          </BaseTabs.Tab>
        ))}
        <BaseTabs.Indicator className="absolute bottom-0 left-0 h-px w-(--active-tab-width) translate-x-(--active-tab-left) bg-bright transition-[translate,width] duration-200 ease-out" />
      </BaseTabs.List>
    </BaseTabs.Root>
  )
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="max-w-prose py-8">
      <p className="font-medium">{title}</p>
      {children && <div className="mt-1 text-soft">{children}</div>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  )
}

export function Loading() {
  return (
    <div className="flex items-center gap-3 py-16 text-sm text-faint" role="status">
      <Spinner />
      {t`Wird geladen`}
    </div>
  )
}

export function Problem({ error, retry }: { error: Error; retry?: () => void }) {
  return (
    <div role="alert" className="max-w-prose py-10">
      <p className="font-medium text-fail">{t`Die Daten konnten nicht geladen werden.`}</p>
      <p className="mt-1 text-soft">{error.message}</p>
      {retry && <Button className="mt-4" onClick={retry}>{t`Erneut laden`}</Button>}
    </div>
  )
}

interface Loadable<T> {
  data: T | undefined
  error: Error | null
  isPending: boolean
  isPlaceholderData?: boolean
  refetch: () => unknown
}

export function Loaded<T>({ query, children }: { query: Loadable<T>; children: (data: T) => ReactNode }) {
  if (query.data !== undefined)
    return <div className={cx('transition-opacity duration-150', query.isPlaceholderData && 'opacity-50')}>{children(query.data)}</div>
  if (query.error) return <Problem error={query.error} retry={() => void query.refetch()} />
  return <Loading />
}

export function Facts({ items, className }: { items: [label: string, value: ReactNode][]; className?: string }) {
  return (
    <dl className={cx('grid grid-cols-[minmax(110px,auto)_1fr] gap-x-6 gap-y-2 text-sm', className)}>
      {items.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-faint">{label}</dt>
          <dd className="min-w-0 break-words">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

export function Figure({
  label,
  value,
  note,
  tone,
}: {
  label: string
  value: ReactNode
  note?: ReactNode
  tone?: 'wait' | 'fail' | undefined
}) {
  return (
    <div className="min-w-0">
      <div className="text-sm text-soft">{label}</div>
      <div
        className={cx(
          'mt-1 text-[26px] leading-8 font-medium tracking-[-0.02em]',
          tone === 'fail' && 'text-fail',
          tone === 'wait' && 'text-wait',
        )}
      >
        {value}
      </div>
      {note && <div className="mt-0.5 text-xs text-faint">{note}</div>}
    </div>
  )
}

export function Figures({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cx('grid grid-cols-2 gap-x-8 gap-y-6 sm:grid-cols-3 lg:grid-cols-[repeat(auto-fit,minmax(150px,1fr))]', className)}>
      {children}
    </div>
  )
}

export function Raw({ children, className }: { children: ReactNode; className?: string }) {
  return <pre className={cx('font-mono text-xs leading-5 break-words whitespace-pre-wrap text-soft', className)}>{children}</pre>
}
