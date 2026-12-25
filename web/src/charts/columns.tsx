import { useId, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import type { Point } from '@shared/types.ts'
import { count, short } from '../lib/format.ts'
import { t } from '../lib/i18n.ts'
import {
  Bubble,
  BubbleRows,
  DataTable,
  Legend,
  TONES,
  TableToggle,
  bucketTitle,
  niceTicks,
  timeTicks,
  useWidth,
  type Bounds,
  type Series,
} from './base.tsx'

const LEFT = 44
const BOTTOM = 24
const TOP = 8

function roundedTop(x: number, y: number, width: number, height: number): string {
  const radius = Math.min(3, width / 2, height)
  return `M${x} ${y + height}V${y + radius}Q${x} ${y} ${x + radius} ${y}H${x + width - radius}Q${x + width} ${y} ${x + width} ${y + radius}V${y + height}Z`
}

export function ColumnChart({
  points,
  bounds,
  series,
  height = 200,
  label,
  legend = true,
  format = count,
  actions,
}: {
  points: Point[]
  bounds: Bounds
  series: Series[]
  height?: number
  label: string
  legend?: boolean
  format?: (value: number) => string
  actions?: ReactNode
}) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const [active, setActive] = useState<number | null>(null)
  const [asTable, setAsTable] = useState(false)
  const hint = useId()
  const plotWidth = Math.max(0, width - LEFT)
  const plotHeight = height - TOP - BOTTOM
  const sums = points.map((point) => series.reduce((sum, entry) => sum + (point[entry.key] ?? 0), 0))
  const ticks = niceTicks(Math.max(...sums, 1), height < 150 ? 2 : 3, true)
  const top = ticks.at(-1)!
  const band = points.length > 0 ? plotWidth / points.length : 0
  const thick = Math.min(24, Math.max(1, band - Math.max(1, Math.min(3, band * 0.24))))
  const scale = (value: number) => (value / top) * plotHeight
  const totals = Object.fromEntries(series.map((entry) => [entry.key, points.reduce((sum, point) => sum + (point[entry.key] ?? 0), 0)]))
  const hovered = active !== null ? points[active] : undefined

  const onMove = (event: PointerEvent<SVGRectElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    setActive(Math.min(points.length - 1, Math.max(0, Math.floor(((event.clientX - box.left) / box.width) * points.length))))
  }
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    setActive((before) => Math.min(points.length - 1, Math.max(0, (before ?? points.length) + (event.key === 'ArrowLeft' ? -1 : 1))))
  }

  return (
    <figure className="min-w-0">
      <div className="mb-3 flex min-h-8 items-center justify-between gap-4">
        {legend ? <Legend series={series} totals={totals} format={format} /> : <span />}
        <div className="flex shrink-0 items-center gap-1">
          {actions}
          <TableToggle shown={asTable} onToggle={() => setAsTable(!asTable)} />
        </div>
      </div>
      {asTable ? (
        <DataTable
          head={[t`Zeitraum`, ...series.map((entry) => entry.label)]}
          rows={points.map((point) => [bucketTitle(point.ts, bounds.step), ...series.map((entry) => point[entry.key] ?? 0)])}
        />
      ) : (
        <div ref={ref} className="relative" style={{ height }}>
          {width > 0 && (
            <svg
              width={width}
              height={height}
              role="img"
              aria-label={label}
              aria-describedby={hint}
              tabIndex={0}
              onKeyDown={onKey}
              onBlur={() => setActive(null)}
              className="block overflow-visible rounded-sm focus-visible:outline-offset-4"
            >
              {ticks.map((tick) => {
                const y = TOP + plotHeight - scale(tick)
                return (
                  <g key={tick}>
                    <line
                      x1={LEFT}
                      x2={width}
                      y1={y}
                      y2={y}
                      stroke={tick === 0 ? TONES.base : TONES.grid}
                      strokeWidth="1"
                      shapeRendering="crispEdges"
                    />
                    <text x={LEFT - 10} y={y + 4} textAnchor="end" fontSize="12" fill={TONES.axis} className="num">
                      {short(tick)}
                    </text>
                  </g>
                )
              })}
              {timeTicks(bounds.from, bounds.to, plotWidth).map((tick) => {
                const x = LEFT + ((tick.at - bounds.from) / (bounds.to - bounds.from)) * plotWidth
                return (
                  <text
                    key={tick.at}
                    x={x}
                    y={height - 6}
                    textAnchor={x > width - 24 ? 'end' : x < LEFT + 16 ? 'start' : 'middle'}
                    fontSize="12"
                    fill={TONES.axis}
                    className="num"
                  >
                    {tick.label}
                  </text>
                )
              })}
              {active !== null && (
                <rect x={LEFT + active * band} y={TOP} width={band} height={plotHeight} fill="currentColor" fillOpacity="0.07" />
              )}
              {points.map((point, index) => {
                const x = LEFT + index * band + (band - thick) / 2
                const visible = series.filter((entry) => (point[entry.key] ?? 0) > 0)
                let base = TOP + plotHeight
                return visible.map((entry, order) => {
                  const full = Math.max(1.5, scale(point[entry.key]!))
                  const gap = order > 0 && full > 4 ? 2 : order > 0 ? 1 : 0
                  const size = Math.max(1.5, full - gap)
                  const y = base - gap - size
                  base = y
                  return order === visible.length - 1 && thick > 3 ? (
                    <path key={entry.key} d={roundedTop(x, y, thick, size)} fill={entry.color} />
                  ) : (
                    <rect key={entry.key} x={x} y={y} width={thick} height={size} fill={entry.color} />
                  )
                })
              })}
              <rect
                x={LEFT}
                y={0}
                width={plotWidth}
                height={height}
                fill="transparent"
                onPointerMove={onMove}
                onPointerLeave={() => setActive(null)}
              />
            </svg>
          )}
          {hovered && active !== null && (
            <Bubble x={LEFT + (active + 0.5) * band} width={width}>
              <BubbleRows
                title={bucketTitle(hovered.ts, bounds.step)}
                rows={series.map((entry) => ({ color: entry.color, label: entry.label, value: format(hovered[entry.key] ?? 0) }))}
              />
            </Bubble>
          )}
          <span id={hint} className="sr-only">
            {t`${series.map((entry) => `${entry.label}: ${format(totals[entry.key] ?? 0)}`).join(', ')}. Mit den Pfeiltasten durch die Zeit gehen.`}
          </span>
          <span className="sr-only" aria-live="polite">
            {hovered &&
              `${bucketTitle(hovered.ts, bounds.step)}: ${series.map((entry) => `${entry.label} ${format(hovered[entry.key] ?? 0)}`).join(', ')}`}
          </span>
        </div>
      )}
    </figure>
  )
}
