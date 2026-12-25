import { useState, type PointerEvent } from 'react'
import { moment } from '../lib/format.ts'
import { t } from '../lib/i18n.ts'
import { Bubble, BubbleRows, TONES, niceTicks, timeTicks, useWidth, type Bounds } from './base.tsx'

const BOTTOM = 24
const TOP = 10

export interface Limit {
  value: number
  label: string
}

export function LineChart({
  points,
  bounds,
  label,
  height = 160,
  format,
  limits = [],
  color = TONES.taken,
  left = 52,
}: {
  points: { ts: number; value: number }[]
  bounds: Bounds
  label: string
  height?: number
  format: (value: number) => string
  limits?: Limit[]
  color?: string
  left?: number
}) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const [active, setActive] = useState<number | null>(null)
  const plotWidth = Math.max(0, width - left)
  const plotHeight = height - TOP - BOTTOM
  const ticks = niceTicks(Math.max(...points.map((point) => point.value), ...limits.map((limit) => limit.value), Number.EPSILON), 2)
  const top = ticks.at(-1)!
  const x = (at: number) => left + ((at - bounds.from) / (bounds.to - bounds.from)) * plotWidth
  const y = (value: number) => TOP + plotHeight - (value / top) * plotHeight
  const path = points.map((point, index) => `${index === 0 ? 'M' : 'L'}${x(point.ts).toFixed(1)} ${y(point.value).toFixed(1)}`).join('')
  const last = points.at(-1)
  const hovered = active !== null ? points[active] : undefined

  const onMove = (event: PointerEvent<SVGRectElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    const at = bounds.from + ((event.clientX - box.left) / box.width) * (bounds.to - bounds.from)
    let best = 0
    points.forEach((point, index) => {
      if (Math.abs(point.ts - at) < Math.abs(points[best]!.ts - at)) best = index
    })
    setActive(points.length > 0 ? best : null)
  }

  return (
    <div ref={ref} className="relative" style={{ height }}>
      {width > 0 && (
        <svg
          width={width}
          height={height}
          role="img"
          aria-label={last ? t`${label}, zuletzt ${format(last.value)}` : label}
          className="block overflow-visible"
        >
          {ticks.map((tick) => (
            <g key={tick}>
              <line
                x1={left}
                x2={width}
                y1={y(tick)}
                y2={y(tick)}
                stroke={tick === 0 ? TONES.base : TONES.grid}
                shapeRendering="crispEdges"
              />
              <text x={left - 10} y={y(tick) + 4} textAnchor="end" fontSize="12" fill={TONES.axis} className="num">
                {format(tick)}
              </text>
            </g>
          ))}
          {timeTicks(bounds.from, bounds.to, plotWidth).map((tick) => (
            <text
              key={tick.at}
              x={x(tick.at)}
              y={height - 6}
              textAnchor={x(tick.at) > width - 24 ? 'end' : x(tick.at) < left + 16 ? 'start' : 'middle'}
              fontSize="12"
              fill={TONES.axis}
              className="num"
            >
              {tick.label}
            </text>
          ))}
          {limits.map((limit) => (
            <g key={limit.label}>
              <line
                x1={left}
                x2={width}
                y1={y(limit.value)}
                y2={y(limit.value)}
                stroke={TONES.rule}
                strokeWidth="1.5"
                strokeDasharray="6 4"
              />
              <text x={width} y={y(limit.value) - 6} textAnchor="end" fontSize="12" fill={TONES.rule}>
                {`${limit.label} ${format(limit.value)}`}
              </text>
            </g>
          ))}
          <path d={path} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
          {hovered && (
            <line x1={x(hovered.ts)} x2={x(hovered.ts)} y1={TOP} y2={TOP + plotHeight} stroke={TONES.cross} shapeRendering="crispEdges" />
          )}
          {(hovered ?? last) && (
            <circle
              cx={x((hovered ?? last)!.ts)}
              cy={y((hovered ?? last)!.value)}
              r="4"
              fill={color}
              stroke={TONES.ground}
              strokeWidth="2"
            />
          )}
          <rect
            x={left}
            y={0}
            width={plotWidth}
            height={height}
            fill="transparent"
            onPointerMove={onMove}
            onPointerLeave={() => setActive(null)}
          />
        </svg>
      )}
      {hovered && (
        <Bubble x={x(hovered.ts)} width={width}>
          <BubbleRows title={moment(hovered.ts)} rows={[{ color, label, value: format(hovered.value) }]} />
        </Bubble>
      )}
    </div>
  )
}
