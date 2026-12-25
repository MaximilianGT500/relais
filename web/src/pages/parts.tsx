import { ExternalLink } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { FAILURES, FAILURE_KINDS, type FailureCategory, type FailureInfo, type FailureKind } from '@shared/failures.ts'
import { POSTMASTERS, PROVIDERS } from '@shared/providers.ts'
import { REJECTS, type RejectReason } from '@shared/rejects.ts'
import { SERVICES } from '@shared/services.ts'
import { ACTIONS, DIRECTIONS, type ScanAction } from '@shared/status.ts'
import type { DeliveryItem, ScanDetail } from '@shared/types.ts'
import { TONES } from '../charts/base.tsx'
import { decimal, signed, span, stamp } from '../lib/format.ts'
import { say, t } from '../lib/i18n.ts'
import { useServer } from '../lib/ways.ts'
import { Button } from '../ui/controls.tsx'
import { cx } from '../ui/cx.ts'
import { ComplaintMark, StatusMark } from '../ui/marks.tsx'
import type { Column } from '../ui/table.tsx'

export const providerName = (id: string) => say(PROVIDERS[id] ?? id)
export const actionTitle = (action: string) => ACTIONS[action as ScanAction]?.title ?? action

export function failureInfo(category: string | null): FailureInfo {
  return FAILURES[(category ?? 'unknown') as FailureCategory] ?? FAILURES.unknown
}

export function reasonTitle(item: Pick<DeliveryItem, 'status' | 'category'>): string | null {
  if (!item.category) return null
  if (item.status === 'rejected' || item.status === 'postponed') return say(REJECTS[item.category as RejectReason]?.title ?? null)
  return say(FAILURES[item.category as FailureCategory]?.title ?? null)
}

const KIND_TONE: Record<FailureKind, string> = { block: TONES.fail, soft: TONES.wait, hard: TONES.delayed }

export function KindMark({ kind }: { kind: FailureKind | null }) {
  if (!kind) return <span className="text-faint">–</span>
  return (
    <span className="inline-flex items-center gap-2 whitespace-nowrap">
      <span aria-hidden="true" className="size-2 rounded-[2px]" style={{ background: KIND_TONE[kind] }} />
      {say(FAILURE_KINDS[kind].title)}
    </span>
  )
}

export const kindTone = (kind: FailureKind) => KIND_TONE[kind]

export function Who({ value, empty = t`Leerer Absender` }: { value: string | null; empty?: string }) {
  return value ? <span title={value}>{value}</span> : <span className="text-faint">{empty}</span>
}

export function Stacked({ mark, side, note, children }: { mark?: ReactNode; side: ReactNode; note: ReactNode; children: ReactNode }) {
  return (
    <span className="flex min-w-0 items-start gap-3">
      {mark && <span className="mt-1">{mark}</span>}
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline justify-between gap-3">
          <span className="truncate">{children}</span>
          <span className="num shrink-0 text-xs text-faint">{side}</span>
        </span>
        <span className="block truncate text-faint">{note}</span>
      </span>
    </span>
  )
}

export const statusColumn: Column<DeliveryItem> = {
  key: 'status',
  title: t`Status`,
  className: 'w-[142px] @max-[70rem]:w-[132px] max-md:hidden',
  render: (item) => (
    <span className="flex items-center gap-2">
      <StatusMark status={item.status} />
      {item.complaintAt && (
        <span title={t`Vom Empfänger als Spam gemeldet`}>
          <ComplaintMark />
        </span>
      )}
    </span>
  ),
}

export const stackedColumn: Column<DeliveryItem> = {
  key: 'stacked',
  title: t`Nachricht`,
  className: 'md:hidden max-md:pr-0',
  render: (item) => (
    <Stacked
      mark={<StatusMark status={item.status} label={false} />}
      side={stamp(item.at)}
      note={item.subject ?? reasonTitle(item) ?? t`Ohne Betreff`}
    >
      {item.direction === 'in' ? (item.sender ?? t`Leerer Absender`) : item.rcpt}
    </Stacked>
  ),
}

export const timeColumn: Column<DeliveryItem> = {
  key: 'at',
  title: t`Zeit`,
  className: 'w-[122px] @max-[70rem]:w-[108px] max-md:hidden',
  cell: 'num text-soft',
  render: (item) => stamp(item.at),
}
export const senderColumn: Column<DeliveryItem> = {
  key: 'sender',
  title: t`Von`,
  className: 'max-md:hidden w-[21%] @max-[70rem]:w-[19%]',
  render: (item) => <Who value={item.sender} />,
}
export const rcptColumn: Column<DeliveryItem> = {
  key: 'rcpt',
  title: t`An`,
  className: 'max-md:hidden w-[21%] @max-[70rem]:w-[19%]',
  render: (item) => <Who value={item.rcpt} />,
}

function NoSubject() {
  return useServer().kind === 'stalwart' ? '–' : t`Ohne Betreff`
}

export const subjectColumn: Column<DeliveryItem> = {
  key: 'subject',
  title: t`Betreff`,
  className: 'max-md:hidden max-lg:pr-0',
  render: (item) =>
    item.subject ? (
      <span title={item.subject}>{item.subject}</span>
    ) : (
      <span className="text-faint">
        {(item.status === 'rejected' || item.status === 'postponed') && item.category ? reasonTitle(item) : <NoSubject />}
      </span>
    ),
}

function Path({ item }: { item: DeliveryItem }) {
  const { title } = useServer()
  if (item.direction !== 'out' && item.direction !== 'forward') return say(DIRECTIONS[item.direction])
  const provider = providerName(item.provider)
  if (!item.via) return provider
  const service = SERVICES[item.via].title
  return (
    <span title={item.source === 'server' ? t`${provider}, von ${title} über ${service}` : t`${provider}, direkt über ${service}`}>
      {provider}, {service}
    </span>
  )
}

export const providerColumn: Column<DeliveryItem> = {
  key: 'provider',
  title: t`Weg`,
  className: 'w-[176px] @max-[70rem]:w-[124px] max-xl:hidden',
  cell: 'text-soft',
  render: (item) => <Path item={item} />,
}

export const delayColumn: Column<DeliveryItem> = {
  key: 'delay',
  title: t`Dauer`,
  align: 'right',
  className: 'w-[76px] max-lg:hidden',
  cell: 'text-soft',
  render: (item) => (item.delay === null ? <span className="text-faint">–</span> : span(item.delay * 1000)),
}

const RULER_FROM = -10
const RULER_TO = 20

export function ScoreRuler({ score, limits }: { score: number; limits: { value: number; label: string }[] }) {
  const at = (value: number) => ((Math.min(RULER_TO, Math.max(RULER_FROM, value)) - RULER_FROM) / (RULER_TO - RULER_FROM)) * 100
  const zero = at(0)
  const here = at(score)
  return (
    <div className="pt-1 pb-5">
      <div className="relative h-2">
        <div className="absolute inset-x-0 top-[3px] h-0.5 bg-raise" />
        <div className="absolute top-[3px] h-0.5 bg-ink" style={{ left: `${Math.min(zero, here)}%`, width: `${Math.abs(here - zero)}%` }} />
        <span className="absolute top-0 h-2 w-px bg-faint" style={{ left: `${zero}%` }} />
        {limits.map((limit) => (
          <span key={limit.label} className="absolute top-0 h-2 w-px bg-soft" style={{ left: `${at(limit.value)}%` }} />
        ))}
        <span
          className="absolute -top-0.5 size-3 -translate-x-1/2 rounded-full border-2 border-ground bg-bright"
          style={{ left: `${here}%` }}
        />
      </div>
      <div className="relative mt-1 h-4 text-xs text-faint">
        <span className="absolute -translate-x-1/2" style={{ left: `${zero}%` }}>
          0
        </span>
        {limits
          .filter((limit, index) => index === limits.length - 1 || index === limits.length - 2)
          .map((limit) => (
            <span key={limit.label} className="absolute -translate-x-1/2 whitespace-nowrap" style={{ left: `${at(limit.value)}%` }}>
              {limit.label} {limit.value}
            </span>
          ))}
      </div>
    </div>
  )
}

export function SymbolList({ symbols }: { symbols: ScanDetail['symbols'] }) {
  const [all, setAll] = useState(false)
  const sorted = symbols.toSorted((a, b) => Math.abs(b.score) - Math.abs(a.score) || a.name.localeCompare(b.name))
  const strong = sorted.filter((symbol) => Math.abs(symbol.score) >= 0.05)
  const shown = all ? sorted : strong.slice(0, 14)
  const top = Math.max(1, ...sorted.map((symbol) => Math.abs(symbol.score)))
  const hidden = sorted.length - shown.length
  return (
    <div>
      <ul className="text-sm">
        {shown.map((symbol) => (
          <li
            key={symbol.name}
            className="grid grid-cols-[minmax(0,1fr)_96px_52px] items-center gap-4 border-b border-line py-2 sm:grid-cols-[minmax(0,1fr)_180px_52px]"
          >
            <div className="min-w-0">
              <div className="truncate">{symbol.name}</div>
              {(symbol.description || symbol.options.length > 0) && (
                <div className="text-xs text-faint">
                  {symbol.description}
                  {symbol.options.length > 0 && (
                    <span className="block truncate" title={symbol.options.join(', ')}>
                      {symbol.options.slice(0, 4).join(', ')}
                    </span>
                  )}
                </div>
              )}
            </div>
            <div className="relative h-2">
              <span className="absolute inset-y-0 left-1/2 w-px bg-edge" />
              <span
                className="absolute inset-y-0"
                style={{
                  background: symbol.score > 0 ? TONES.wait : TONES.ok,
                  borderRadius: symbol.score > 0 ? '0 2px 2px 0' : '2px 0 0 2px',
                  width: `${(Math.abs(symbol.score) / top) * 50}%`,
                  ...(symbol.score > 0 ? { left: 'calc(50% + 1px)' } : { right: '50%' }),
                }}
              />
            </div>
            <span className={cx('num text-right', symbol.score === 0 && 'text-faint')}>{signed(symbol.score, 2)}</span>
          </li>
        ))}
      </ul>
      {(hidden > 0 || all) && (
        <Button look="quiet" className="mt-2 -ml-3" onClick={() => setAll(!all)}>
          {all ? t`Weniger zeigen` : hidden === 1 ? t`Ein weiteres Symbol zeigen` : t`${hidden} weitere Symbole zeigen`}
        </Button>
      )}
    </div>
  )
}

export function Block({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="border-t border-line py-6 first:border-t-0">
      <div className="mb-3 flex min-h-7 items-center justify-between gap-4">
        <h3 className="font-medium">{title}</h3>
        {actions}
      </div>
      {children}
    </section>
  )
}

export function Postmasters({ provider }: { provider: string }) {
  const links = POSTMASTERS[provider]
  if (!links) return null
  return (
    <ul className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
      {links.map((link) => (
        <li key={link.url}>
          <a href={link.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 underline underline-offset-4">
            {say(link.title)}
            {link.url.startsWith('http') && <ExternalLink size={13} />}
          </a>
        </li>
      ))}
    </ul>
  )
}

export const scoreText = (score: number | null) => (score === null ? '–' : score > 0 ? decimal(score) : signed(score))
