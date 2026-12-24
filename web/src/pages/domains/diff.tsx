import { ArrowRight } from 'lucide-react'
import type { PlannedSet } from '@shared/records.ts'
import { count, plural } from '../../lib/format.ts'
import { t } from '../../lib/i18n.ts'
import { cx } from '../../ui/cx.ts'

const split = (value: string) => value.split(/(\s+|(?<=[;,]))/).filter((part) => part !== '')
const plain = (part: string) => part.trim().replace(/[;,]$/, '')

export function Value({ text, other, tone }: { text: string; other?: string | undefined; tone: 'old' | 'new' | 'same' }) {
  if (other === undefined || tone === 'same')
    return <span className={cx('break-all', tone === 'new' ? 'text-ink' : tone === 'old' ? 'text-soft' : 'text-faint')}>{text}</span>
  const known = new Set(split(other).map(plain))
  return (
    <span className="break-all">
      {split(text).map((part, index) => (
        <span
          key={index}
          className={
            plain(part) === '' || known.has(plain(part))
              ? 'text-faint'
              : tone === 'new'
                ? 'text-ink underline decoration-edge underline-offset-4'
                : 'text-soft'
          }
        >
          {part}
        </span>
      ))}
    </span>
  )
}

const SIGNS = { old: '−', new: '+', same: '' }
const NAMES = { old: t`Entfällt`, new: t`Neu`, same: t`Bleibt` }

function Line({ tone, text, other }: { tone: 'old' | 'new' | 'same'; text: string; other?: string | undefined }) {
  return (
    <li className="grid grid-cols-[14px_minmax(0,1fr)] gap-1.5 font-mono text-xs leading-5">
      <span aria-hidden="true" className={cx('select-none', tone === 'old' ? 'text-fail' : 'text-ink')}>
        {SIGNS[tone]}
      </span>
      <span>
        <span className="sr-only">{NAMES[tone]}: </span>
        <Value text={text} other={other} tone={tone} />
      </span>
    </li>
  )
}

export function ValueDiff({ before, after, quiet = false }: { before: string[]; after: string[]; quiet?: boolean }) {
  const gone = before.filter((value) => !after.includes(value))
  const fresh = after.filter((value) => !before.includes(value))
  const same = after.filter((value) => before.includes(value))
  const pair = gone.length === 1 && fresh.length === 1
  return (
    <ul className="grid gap-0.5">
      {gone.map((value) => (
        <Line key={`-${value}`} tone="old" text={value} other={pair ? fresh[0] : undefined} />
      ))}
      {fresh.map((value) => (
        <Line key={`+${value}`} tone="new" text={value} other={pair ? gone[0] : undefined} />
      ))}
      {!quiet && same.map((value) => <Line key={value} tone="same" text={value} />)}
    </ul>
  )
}

const UNITS: [size: number, one: string, many: string][] = [
  [86_400, t`Tag`, t`Tage`],
  [3600, t`Std.`, t`Std.`],
  [60, t`Min.`, t`Min.`],
]

export function ttlTitle(ttl: number | null): string {
  if (ttl === null || ttl === 1) return t`Automatisch`
  const unit = UNITS.find(([size]) => ttl >= size && ttl % size === 0)
  return unit ? plural(ttl / unit[0], unit[1], unit[2]) : t`${count(ttl)} Sek.`
}

function Shift({ label, before, after }: { label: string; before: string; after: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      {label} {before}
      <ArrowRight size={12} aria-label={t`wird zu`} />
      <span className="text-ink">{after}</span>
    </span>
  )
}

export function ChangeItem({ change }: { change: PlannedSet }) {
  const kind = change.before.length === 0 ? t`Neu` : change.after.length === 0 ? t`Wird gelöscht` : t`Wird geändert`
  const alive = change.before.length > 0 && change.after.length > 0
  const ttl = alive && change.ttl !== null && change.ttl !== change.ttlBefore
  const proxy = (change.proxied ?? false) !== (change.proxiedBefore ?? false) && change.after.length > 0
  return (
    <li className="border-t border-line py-3">
      <div className="mb-1.5 flex flex-wrap items-baseline gap-x-3 text-sm">
        <span className="font-mono text-xs text-faint">{change.type}</span>
        <span className="min-w-0 font-medium break-all">{change.name}</span>
        <span className={cx('ml-auto text-xs', change.after.length === 0 ? 'text-fail' : 'text-faint')}>{kind}</span>
      </div>
      <ValueDiff before={change.before} after={change.after} />
      {(ttl || proxy) && (
        <p className="mt-1.5 flex flex-wrap gap-x-5 pl-5 text-xs text-faint">
          {ttl && <Shift label="TTL" before={ttlTitle(change.ttlBefore)} after={ttlTitle(change.ttl)} />}
          {proxy && <Shift label={t`Proxy`} before={change.proxiedBefore ? t`an` : t`aus`} after={change.proxied ? t`an` : t`aus`} />}
        </p>
      )}
    </li>
  )
}
