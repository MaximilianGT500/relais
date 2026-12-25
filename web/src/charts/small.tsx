import { useState, type ReactNode } from 'react'
import { count, dateShort, percent, plural, span, time } from '../lib/format.ts'
import { t } from '../lib/i18n.ts'
import { Tip } from '../ui/controls.tsx'
import { cx } from '../ui/cx.ts'
import { Bubble, BubbleRows, TONES, niceTicks, useWidth } from './base.tsx'

export interface BarItem {
  key: string
  label: ReactNode
  value: number
  note?: ReactNode
  tone?: string
}

export function BarList({
  items,
  onPick,
  active,
  format = count,
  label,
  max,
}: {
  items: BarItem[]
  onPick?: (key: string) => void
  active?: string | null
  format?: (value: number) => string
  label: string
  max?: number
}) {
  const top = max ?? Math.max(...items.map((item) => item.value), 1)
  return (
    <ul aria-label={label} className="-mx-3">
      {items.map((item) => {
        const body = (
          <>
            <span className="flex items-baseline justify-between gap-4">
              <span className="min-w-0 truncate">{item.label}</span>
              <span className="flex shrink-0 items-baseline gap-3">
                {item.note && <span className="text-xs text-faint">{item.note}</span>}
                <span className="num font-medium">{format(item.value)}</span>
              </span>
            </span>
            <span
              className="mt-1.5 block h-[3px] rounded-full"
              style={{ width: `${Math.max(0.6, (item.value / top) * 100)}%`, background: item.tone ?? TONES.taken }}
            />
          </>
        )
        return (
          <li key={item.key}>
            {onPick ? (
              <button
                type="button"
                aria-pressed={active === item.key}
                onClick={() => onPick(item.key)}
                className={cx(
                  'block w-full rounded-md px-3 py-2 text-left text-sm hover:bg-sheet',
                  active === item.key && 'bg-raise hover:bg-raise',
                )}
              >
                {body}
              </button>
            ) : (
              <div className="px-3 py-2 text-sm">{body}</div>
            )}
          </li>
        )
      })}
    </ul>
  )
}

export function Split({ parts, label }: { parts: { key: string; label: string; value: number; color: string }[]; label: string }) {
  const total = parts.reduce((sum, part) => sum + part.value, 0)
  if (total === 0) return <div className="h-2 rounded-full bg-raise" />
  return (
    <div
      role="img"
      aria-label={`${label}: ${parts.map((part) => `${part.label} ${count(part.value)}`).join(', ')}`}
      className="flex h-2 gap-0.5 overflow-hidden rounded-full"
    >
      {parts
        .filter((part) => part.value > 0)
        .map((part) => (
          <Tip key={part.key} text={`${part.label}: ${count(part.value)}, ${percent(part.value / total)}`}>
            <span className="h-full min-w-[3px]" style={{ flexGrow: part.value, flexBasis: 0, background: part.color }} />
          </Tip>
        ))}
    </div>
  )
}

export function Meter({ share, limit = 0.8, critical = 0.95, label }: { share: number; limit?: number; critical?: number; label: string }) {
  const tone = share >= critical ? TONES.fail : share >= limit ? TONES.wait : TONES.taken
  return (
    <div
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(share * 100)}
      className="h-1.5 w-full overflow-hidden rounded-full"
      style={{ background: `color-mix(in srgb, ${tone} 20%, ${TONES.ground})` }}
    >
      <div className="h-full rounded-full" style={{ width: `${Math.min(100, Math.max(1, share * 100))}%`, background: tone }} />
    </div>
  )
}

export function Spark({ values, failed, height = 28, label }: { values: number[]; failed?: number[]; height?: number; label: string }) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const top = Math.max(...values.map((value, index) => value + (failed?.[index] ?? 0)), 1)
  const band = values.length > 0 ? width / values.length : 0
  const thick = Math.max(1, band - 1)
  return (
    <div ref={ref} role="img" aria-label={label} style={{ height }} className="w-full">
      {width > 0 && (
        <svg width={width} height={height} className="block">
          {values.map((value, index) => {
            const good = (value / top) * height
            const bad = ((failed?.[index] ?? 0) / top) * height
            return (
              <g key={index}>
                {value > 0 && (
                  <rect x={index * band} y={height - Math.max(1, good)} width={thick} height={Math.max(1, good)} fill={TONES.ok} />
                )}
                {bad > 0 && (
                  <rect
                    x={index * band}
                    y={height - Math.max(1, good) - Math.max(2, bad)}
                    width={thick}
                    height={Math.max(2, bad)}
                    fill={TONES.fail}
                  />
                )}
              </g>
            )
          })}
        </svg>
      )}
    </div>
  )
}

export function UptimeStrip({
  slots,
  since,
  slotLength,
  label,
}: {
  slots: ({ ok: boolean; latency: number | null } | null)[]
  since: number
  slotLength: number
  label: string
}) {
  const [active, setActive] = useState<number | null>(null)
  const [ref, width] = useWidth<HTMLDivElement>()
  const slot = active !== null ? slots[active] : null
  return (
    <div ref={ref} role="img" aria-label={label} className="relative flex h-6 w-full gap-px" onPointerLeave={() => setActive(null)}>
      {slots.map((entry, index) => (
        <span
          key={index}
          onPointerEnter={() => setActive(index)}
          className={cx('h-full min-w-0 flex-1 rounded-[1px]', active === index && 'brightness-150')}
          style={{ background: entry === null ? TONES.grid : entry.ok ? TONES.open : TONES.fail }}
        />
      ))}
      {active !== null && (
        <div className="absolute top-7 right-0 left-0 z-10">
          <Bubble x={((active + 0.5) / slots.length) * width} width={width}>
            <div className="whitespace-nowrap">
              <div className="text-xs text-faint">
                {t`${time(since + active * slotLength)} bis ${time(since + (active + 1) * slotLength)}`}
              </div>
              {slot === null || slot === undefined ? (
                t`Nicht geprüft`
              ) : slot.ok ? (
                slot.latency ? (
                  t`Antwortet in ${span(slot.latency)}`
                ) : (
                  t`Antwortet`
                )
              ) : (
                <span className="text-fail">{t`Keine Antwort`}</span>
              )}
            </div>
          </Bubble>
        </div>
      )}
    </div>
  )
}

export function Histogram({
  buckets,
  limits,
  toneOf,
  label,
  height = 200,
}: {
  buckets: { bucket: number; count: number }[]
  limits: { value: number; label: string }[]
  toneOf: (score: number) => string
  label: string
  height?: number
}) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const [active, setActive] = useState<number | null>(null)
  const min = -15
  const max = 31
  const values = Array.from({ length: max - min }, (_, index) => ({
    from: min + index,
    count: buckets.find((entry) => entry.bucket === min + index)?.count ?? 0,
  }))
  const left = 44
  const bottom = 24
  const top = 22
  const plotHeight = height - bottom - top
  const plotWidth = Math.max(0, width - left)
  const band = plotWidth / values.length
  const ticks = niceTicks(Math.max(...values.map((value) => value.count), 1), 2, true)
  const peak = ticks.at(-1)!
  const x = (value: number) => left + (value - min) * band
  const hovered = active !== null ? values[active] : undefined
  return (
    <div ref={ref} className="relative" style={{ height }}>
      {width > 0 && (
        <svg width={width} height={height} role="img" aria-label={label} className="block overflow-visible">
          {ticks.map((tick) => {
            const y = top + plotHeight - (tick / peak) * plotHeight
            return (
              <g key={tick}>
                <line x1={left} x2={width} y1={y} y2={y} stroke={tick === 0 ? TONES.base : TONES.grid} shapeRendering="crispEdges" />
                <text x={left - 10} y={y + 4} textAnchor="end" fontSize="12" fill={TONES.axis} className="num">
                  {count(tick)}
                </text>
              </g>
            )
          })}
          {values.map((value, index) => {
            const size = (value.count / peak) * plotHeight
            return value.count > 0 ? (
              <rect
                key={value.from}
                x={x(value.from) + 1}
                y={top + plotHeight - Math.max(1.5, size)}
                width={Math.max(1, band - 2)}
                height={Math.max(1.5, size)}
                fill={toneOf(value.from)}
                rx={Math.min(2, size / 2)}
                opacity={active === null || active === index ? 1 : 0.55}
              />
            ) : null
          })}
          {limits.map((limit, index) => (
            <g key={limit.label}>
              <line
                x1={x(limit.value)}
                x2={x(limit.value)}
                y1={14}
                y2={top + plotHeight}
                stroke={TONES.rule}
                strokeWidth="1.5"
                strokeDasharray="6 4"
              />
              <text
                x={x(limit.value) + (index === 0 ? -6 : 6)}
                y={12}
                textAnchor={index === 0 ? 'end' : 'start'}
                fontSize="12"
                fill={TONES.rule}
              >
                {t`${limit.label} ab ${limit.value}`}
              </text>
            </g>
          ))}
          {[-15, -10, -5, 0, 5, 10, 15, 20, 25, 30].map((tick) => (
            <text key={tick} x={x(tick)} y={height - 6} textAnchor="middle" fontSize="12" fill={TONES.axis} className="num">
              {String(tick).replace('-', '−')}
            </text>
          ))}
          <rect
            x={left}
            y={0}
            width={plotWidth}
            height={height}
            fill="transparent"
            onPointerMove={(event) => {
              const box = event.currentTarget.getBoundingClientRect()
              setActive(Math.min(values.length - 1, Math.max(0, Math.floor(((event.clientX - box.left) / box.width) * values.length))))
            }}
            onPointerLeave={() => setActive(null)}
          />
        </svg>
      )}
      {hovered && (
        <Bubble x={x(hovered.from + 0.5)} width={width}>
          <BubbleRows
            title={t`Bewertung ${hovered.from} bis ${hovered.from + 1}`}
            rows={[{ color: toneOf(hovered.from), label: t`Nachrichten`, value: count(hovered.count) }]}
          />
        </Bubble>
      )}
    </div>
  )
}

const WEEKDAYS = [t`Mo`, t`Di`, t`Mi`, t`Do`, t`Fr`, t`Sa`, t`So`]

const clockAt = (hour: number) => time(new Date(2026, 0, 1, hour).getTime())

export function HeatMap({ cells }: { cells: { day: number; hour: number; total: number; bounced: number }[] }) {
  const [active, setActive] = useState<{ day: number; hour: number } | null>(null)
  const find = (day: number, hour: number) => cells.find((cell) => (cell.day + 6) % 7 === day && cell.hour === hour)
  const top = Math.max(...cells.map((cell) => cell.total), 1)
  const cell = active ? find(active.day, active.hour) : undefined
  return (
    <div>
      <div className="grid grid-cols-[28px_repeat(24,minmax(0,1fr))] gap-0.5 text-xs text-faint" onPointerLeave={() => setActive(null)}>
        {WEEKDAYS.map((name, day) => (
          <div key={name} className="contents">
            <span className="self-center">{name}</span>
            {Array.from({ length: 24 }, (_, hour) => {
              const value = find(day, hour)
              const share = value ? value.total / top : 0
              return (
                <span
                  key={hour}
                  onPointerEnter={() => setActive({ day, hour })}
                  className={cx('h-6 rounded-[2px]', active?.day === day && active.hour === hour && 'outline-1 outline-white')}
                  style={{
                    background:
                      value && value.total > 0
                        ? `color-mix(in oklab, ${TONES.taken} ${Math.round(14 + 86 * Math.sqrt(share))}%, ${TONES.ground})`
                        : TONES.blank,
                  }}
                />
              )
            })}
          </div>
        ))}
        <span />
        {Array.from({ length: 24 }, (_, hour) => (
          <span key={hour} className="num text-center">
            {hour % 3 === 0 ? hour : ''}
          </span>
        ))}
      </div>
      <p className="mt-2 h-5 text-sm text-soft">
        {active
          ? t`${WEEKDAYS[active.day]}, ${clockAt(active.hour)} bis ${clockAt(active.hour + 1)}: ${[
              plural(cell?.total ?? 0, t`Nachricht`, t`Nachrichten`),
              cell?.bounced && plural(cell.bounced, t`Bounce`, t`Bounces`),
            ]
              .filter(Boolean)
              .join(', ')}`
          : t`Je kräftiger die Farbe, desto mehr Nachrichten.`}
      </p>
    </div>
  )
}

const PHASES = [
  { key: 'a', label: t`Annahme und Prüfung`, color: TONES.refused },
  { key: 'b', label: t`Warteschlange`, color: TONES.junk },
  { key: 'c', label: t`Verbindungsaufbau`, color: TONES.delayed },
  { key: 'd', label: t`Übertragung`, color: TONES.taken },
]

export function DelayBar({ delays, format }: { delays: [number, number, number, number]; format: (ms: number) => string }) {
  const total = delays.reduce((sum, value) => sum + value, 0)
  return (
    <div>
      <Split
        label={t`Dauer nach Abschnitt`}
        parts={PHASES.map((phase, index) => ({ ...phase, value: Math.max(total * 0.004, delays[index]!) }))}
      />
      <ul className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-xs text-soft">
        {PHASES.map((phase, index) => (
          <li key={phase.key} className="flex items-center gap-1.5">
            <span aria-hidden="true" className="size-2 rounded-[2px]" style={{ background: phase.color }} />
            {phase.label}
            <span className="num text-ink">{format(delays[index]! * 1000)}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

export const dayLabel = dateShort
