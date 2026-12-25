import { Table2, ChartColumn } from 'lucide-react'
import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { count, dateShort, DAY, dayTitle, HOUR, MINUTE, parts, time } from '../lib/format.ts'
import { t } from '../lib/i18n.ts'
import { Button, Tip } from '../ui/controls.tsx'
import { cx } from '../ui/cx.ts'

export const TONES = {
  bright: 'var(--tone-bright)',
  mid: 'var(--tone-mid)',
  low: 'var(--tone-low)',
  ok: 'var(--tone-ok)',
  wait: 'var(--tone-wait)',
  fail: 'var(--tone-fail)',
  open: 'var(--tone-open)',
  taken: 'var(--tone-taken)',
  delayed: 'var(--tone-delayed)',
  refused: 'var(--tone-refused)',
  junk: 'var(--tone-junk)',
  grid: 'var(--tone-grid)',
  axis: 'var(--tone-axis)',
  rule: 'var(--tone-rule)',
  base: 'var(--tone-base)',
  cross: 'var(--tone-cross)',
  ground: 'var(--tone-ground)',
  blank: 'var(--tone-blank)',
} as const

export const WAY_TONES = [1, 2, 3, 4, 5].map((slot) => `var(--tone-way-${slot})`)

export interface Series {
  key: string
  label: string
  color: string
}

export interface Bounds {
  from: number
  to: number
  step: number
}

export function useWidth<T extends HTMLElement>(): [RefObject<T | null>, number] {
  const ref = useRef<T | null>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    setWidth(element.clientWidth)
    const observer = new ResizeObserver(() => setWidth(element.clientWidth))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return [ref, width]
}

export function niceTicks(max: number, amount = 3, whole = false): number[] {
  if (max <= 0) return [0, 1]
  const rough = max / amount
  const power = 10 ** Math.floor(Math.log10(rough))
  const unit = rough / power
  const exact = (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 2.5 ? 2.5 : unit <= 5 ? 5 : 10) * power
  const step = whole ? Math.ceil(exact) : exact
  const ticks: number[] = []
  for (let value = 0; value < max + step * 0.999; value += step) ticks.push(Number(value.toPrecision(12)))
  return ticks
}

const INTERVALS = [
  5 * MINUTE,
  10 * MINUTE,
  15 * MINUTE,
  30 * MINUTE,
  HOUR,
  2 * HOUR,
  3 * HOUR,
  4 * HOUR,
  6 * HOUR,
  12 * HOUR,
  DAY,
  2 * DAY,
  3 * DAY,
  5 * DAY,
  7 * DAY,
  14 * DAY,
]

export function timeTicks(from: number, to: number, width: number): { at: number; label: string }[] {
  const room = Math.max(2, Math.floor(width / 84))
  const interval = INTERVALS.find((candidate) => (to - from) / candidate <= room)
  const ticks: { at: number; label: string }[] = []
  if (!interval) {
    const cursor = new Date(from)
    cursor.setDate(1)
    cursor.setHours(0, 0, 0, 0)
    const months = Math.max(1, Math.ceil((to - from) / (30 * DAY) / room))
    for (let index = 0; cursor.getTime() < to && index < 60; index++) {
      if (cursor.getTime() >= from) ticks.push({ at: cursor.getTime(), label: parts(cursor.getTime(), { month: 'short' }) })
      cursor.setMonth(cursor.getMonth() + months)
    }
    return ticks
  }
  if (interval >= DAY) {
    const cursor = new Date(from)
    cursor.setHours(0, 0, 0, 0)
    if (cursor.getTime() < from) cursor.setDate(cursor.getDate() + 1)
    while (cursor.getTime() < to) {
      ticks.push({
        at: cursor.getTime(),
        label:
          interval === DAY && to - from <= 8 * DAY
            ? parts(cursor.getTime(), { weekday: 'short', day: 'numeric' })
            : dateShort(cursor.getTime()),
      })
      cursor.setDate(cursor.getDate() + interval / DAY)
    }
    return ticks
  }
  const midnight = new Date(from)
  midnight.setHours(0, 0, 0, 0)
  for (let at = midnight.getTime(); at < to; at += interval) {
    if (at < from) continue
    const local = new Date(at)
    ticks.push({ at, label: local.getHours() === 0 && local.getMinutes() === 0 ? dateShort(at) : time(at) })
  }
  return ticks
}

export function bucketTitle(at: number, step: number): string {
  if (step >= 7 * DAY) return t`Woche ab ${dateShort(at)}`
  if (step >= DAY) return dayTitle(at)
  return t`${dayTitle(at)}, ${time(at)} bis ${time(at + step)}`
}

export function Legend({
  series,
  totals,
  format = count,
}: {
  series: Series[]
  totals?: Record<string, number>
  format?: (value: number) => string
}) {
  return (
    <ul className="flex flex-wrap items-center gap-x-5 gap-y-1 text-sm">
      {series.map((entry) => (
        <li key={entry.key} className="flex items-center gap-2 whitespace-nowrap text-soft">
          <span aria-hidden="true" className="size-2 rounded-[2px]" style={{ background: entry.color }} />
          {entry.label}
          {totals && <span className="num text-ink">{format(totals[entry.key] ?? 0)}</span>}
        </li>
      ))}
    </ul>
  )
}

export function TableToggle({ shown, onToggle }: { shown: boolean; onToggle: () => void }) {
  return (
    <Tip text={shown ? t`Als Diagramm zeigen` : t`Als Tabelle zeigen`}>
      <Button
        look="quiet"
        aria-label={shown ? t`Als Diagramm zeigen` : t`Als Tabelle zeigen`}
        onClick={onToggle}
        icon={shown ? <ChartColumn size={15} /> : <Table2 size={15} />}
      />
    </Tip>
  )
}

export function Bubble({ x, width, children }: { x: number; width: number; children: ReactNode }) {
  const right = x > width / 2
  return (
    <div
      className="pointer-events-none absolute top-0 z-10 min-w-36 rounded-md border border-edge bg-sheet px-3 py-2 text-sm shadow-xl shadow-shade"
      style={right ? { right: width - x + 12 } : { left: x + 12 }}
    >
      {children}
    </div>
  )
}

export function BubbleRows({ title, rows }: { title: string; rows: { color: string; label: string; value: string }[] }) {
  return (
    <>
      <div className="mb-1 text-xs whitespace-nowrap text-faint">{title}</div>
      {rows.map((row) => (
        <div key={row.label} className="flex items-center gap-2 leading-5 whitespace-nowrap">
          <span aria-hidden="true" className="h-0.5 w-2.5 rounded-full" style={{ background: row.color }} />
          <span className="num font-medium">{row.value}</span>
          <span className="text-soft">{row.label}</span>
        </div>
      ))}
    </>
  )
}

export function DataTable({ head, rows, className }: { head: string[]; rows: (string | number)[][]; className?: string }) {
  return (
    <div className={cx('max-h-72 overflow-auto', className)}>
      <table className="w-full text-sm">
        <thead className="sticky top-0 bg-ground">
          <tr>
            {head.map((title, index) => (
              <th
                key={title}
                scope="col"
                className={cx(
                  'border-b border-line py-1.5 pr-6 font-normal text-faint last:pr-0',
                  index === 0 ? 'text-left' : 'text-right',
                )}
              >
                {title}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={String(row[0])}>
              {row.map((cell, index) => (
                <td
                  key={head[index]}
                  className={cx('num border-b border-line py-1 pr-6 last:pr-0', index === 0 ? 'text-left text-soft' : 'text-right')}
                >
                  {typeof cell === 'number' ? count(cell) : cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
