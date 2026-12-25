import { Link } from '@tanstack/react-router'
import { useId, useState } from 'react'
import type { FlowLink } from '@shared/types.ts'
import { count, percent } from '../lib/format.ts'
import { rich, t } from '../lib/i18n.ts'
import type { Search } from '../lib/search.ts'
import { useWays, wayOf } from '../lib/ways.ts'
import { cx } from '../ui/cx.ts'
import { Bubble, TONES, useWidth } from './base.tsx'

interface NodeInfo {
  id: string
  label: string
  to: string
  search: Search
  tone: string
}

const LOCAL: NodeInfo[] = [
  { id: 'internal', label: t`Intern`, to: '/nachrichten', search: { direction: 'internal' }, tone: TONES.mid },
  { id: 'inbound', label: t`Empfang von außen`, to: '/nachrichten', search: { direction: 'in' }, tone: TONES.taken },
]

const RESULTS = new Set(['delivered', 'waiting', 'bounced'])

const TARGETS: NodeInfo[] = [
  {
    id: 'delivered',
    label: t`Zugestellt`,
    to: '/nachrichten',
    search: { direction: 'out,forward', status: 'delivered,relayed' },
    tone: TONES.ok,
  },
  {
    id: 'waiting',
    label: t`Unterwegs`,
    to: '/nachrichten',
    search: { direction: 'out,forward', status: 'deferred,queued,held' },
    tone: TONES.wait,
  },
  { id: 'bounced', label: t`Bounces`, to: '/bounces', search: {}, tone: TONES.fail },
  {
    id: 'inbox',
    label: t`Posteingang`,
    to: '/nachrichten',
    search: { direction: 'in,internal', status: 'delivered' },
    tone: TONES.taken,
  },
  { id: 'junk', label: t`Junk-Ordner`, to: '/rspamd', search: { view: 'history', action: 'add header' }, tone: TONES.junk },
  {
    id: 'postponed',
    label: t`Zurückgestellt`,
    to: '/nachrichten',
    search: { direction: 'in', status: 'postponed' },
    tone: TONES.delayed,
  },
  {
    id: 'rejected',
    label: t`Abgewiesen`,
    to: '/nachrichten',
    search: { direction: 'in', status: 'rejected' },
    tone: TONES.refused,
  },
]

interface Placed extends NodeInfo {
  value: number
  y: number
  height: number
  center: number
}

const SLOT = 42
const GAP = 10
const THIN = 2

function place(nodes: (NodeInfo & { value: number })[], unit: number, total: number): Placed[] {
  const sizes = nodes.map((node) => Math.max(THIN, node.value * unit))
  const slots = sizes.map((size) => Math.max(SLOT, size))
  const used = slots.reduce((sum, slot) => sum + slot, 0) + GAP * Math.max(0, nodes.length - 1)
  const spread = nodes.length > 1 ? Math.max(0, (total - used) / (nodes.length - 1)) : 0
  let cursor = nodes.length > 1 ? 0 : (total - used) / 2
  return nodes.map((node, index) => {
    const slot = slots[index]!
    const size = sizes[index]!
    const y = cursor + (slot - size) / 2
    cursor += slot + GAP + spread
    return { ...node, y, height: size, center: y + size / 2 }
  })
}

function fit(nodes: { value: number }[], total: number): number {
  let low = 0
  let high = total / Math.max(1, ...nodes.map((node) => node.value))
  for (let round = 0; round < 40; round++) {
    const middle = (low + high) / 2
    const used = nodes.reduce((sum, node) => sum + Math.max(SLOT, node.value * middle), 0) + GAP * (nodes.length - 1)
    if (used > total) high = middle
    else low = middle
  }
  return low
}

export function FlowChart({ links, range }: { links: FlowLink[]; range: string | undefined }) {
  const ways = useWays()
  const paint = useId()
  const [ref, width] = useWidth<HTMLDivElement>()
  const [active, setActive] = useState<string | null>(null)
  const [tip, setTip] = useState<{ x: number; y: number; link: FlowLink } | null>(null)
  const sum = (side: 'from' | 'to', id: string) => links.filter((link) => link[side] === id).reduce((total, link) => total + link.value, 0)
  const known = ways.slice(1).map((way) => way.id)
  const senders = [
    ...new Set([
      'server',
      ...known.map((id) => `${id}.server`),
      ...known,
      ...known.map((id) => `${id}.app`),
      ...links.map((link) => link.from),
    ]),
  ]
    .filter((id) => id !== 'internal' && id !== 'inbound')
    .map((id): NodeInfo => {
      const way = wayOf(ways, id)
      const direct = id === 'server'
      return {
        id,
        label: direct ? t`${way.title}, direkt` : way.title,
        to: '/nachrichten',
        search: { direction: 'out,forward', via: direct ? 'direct' : id },
        tone: way.tone,
      }
    })
  const sources = [...senders, ...LOCAL]
  const origins = sources.map((node) => ({ ...node, value: sum('from', node.id) })).filter((node) => node.value > 0)
  const targets = TARGETS.map((node) => ({ ...node, value: sum('to', node.id) })).filter((node) => node.value > 0)
  const outgoing = senders.reduce((total, node) => total + sum('from', node.id), 0)
  const incoming = sum('from', 'inbound')
  const shareOf = (node: { id: string; value: number }) =>
    RESULTS.has(node.id)
      ? outgoing
        ? node.value / outgoing
        : null
      : ['junk', 'postponed', 'rejected'].includes(node.id)
        ? incoming
          ? node.value / incoming
          : null
        : null
  const linkSearch = (search: Search): Search => (range ? { ...search, range } : search)
  const compactLayout = width > 0 && width < 620
  const height = Math.max(330, Math.max(targets.length, origins.length) * (SLOT + GAP) + 24)
  const unit = Math.min(fit(origins, height), fit(targets, height))
  const left = place(origins, unit, height)
  const right = place(targets, unit, height)
  const labelLeft = 186
  const labelRight = 168
  const start = labelLeft
  const end = width - labelRight
  const names = new Map([...sources, ...TARGETS].map((node) => [node.id, node.label]))

  if (links.length === 0) return <p className="py-10 text-soft">{t`In diesem Zeitraum kam keine Nachricht vorbei.`}</p>

  const offsets = { from: new Map(left.map((node) => [node.id, node.y])), to: new Map(right.map((node) => [node.id, node.y])) }
  const ribbons = origins.flatMap((origin) =>
    targets.flatMap((target) => {
      const link = links.find((entry) => entry.from === origin.id && entry.to === target.id)
      if (!link) return []
      const size = Math.max(THIN, link.value * unit)
      const y0 = offsets.from.get(origin.id)!
      const y1 = offsets.to.get(target.id)!
      offsets.from.set(origin.id, y0 + size)
      offsets.to.set(target.id, y1 + size)
      const bend = (end - start) * 0.5
      const x0 = start + 5
      const x1 = end - 5
      const d = `M${x0} ${y0}C${x0 + bend} ${y0} ${x1 - bend} ${y1} ${x1} ${y1}V${y1 + size}C${x1 - bend} ${y1 + size} ${x0 + bend} ${y0 + size} ${x0} ${y0 + size}Z`
      return [{ link, d, origin, target }]
    }),
  )

  const NodeLabel = ({ node, side }: { node: Placed; side: 'left' | 'right' }) => (
    <Link
      to={node.to}
      search={linkSearch(node.search) as never}
      onPointerEnter={() => setActive(node.id)}
      onPointerLeave={() => setActive(null)}
      onFocus={() => setActive(node.id)}
      onBlur={() => setActive(null)}
      className={cx(
        'absolute block -translate-y-1/2 rounded-sm transition-opacity duration-150',
        side === 'left' ? 'left-0 pr-4 text-left' : 'right-0 pl-4 text-left',
        active &&
          active !== node.id &&
          !ribbons.some(
            (ribbon) =>
              (ribbon.link.from === active && ribbon.link.to === node.id) || (ribbon.link.to === active && ribbon.link.from === node.id),
          ) &&
          'opacity-35',
      )}
      style={{ top: node.center, width: side === 'left' ? labelLeft : labelRight }}
    >
      <span className="block truncate text-sm text-soft">{node.label}</span>
      <span className="flex items-baseline gap-2">
        <span
          className={cx(
            'text-lg font-medium tracking-[-0.01em]',
            node.tone === TONES.wait && 'text-wait',
            node.tone === TONES.fail && 'text-fail',
          )}
        >
          {count(node.value)}
        </span>
        {side === 'right' && shareOf(node) !== null && <span className="text-sm text-faint">{percent(shareOf(node))}</span>}
      </span>
    </Link>
  )

  return (
    <div ref={ref} className="relative" style={compactLayout ? undefined : { height }}>
      {compactLayout && (
        <div className="grid gap-6">
          {[
            { title: t`Versand`, total: outgoing, nodes: right.filter((node) => RESULTS.has(node.id)) },
            {
              title: t`Empfang`,
              total: incoming + sum('from', 'internal'),
              nodes: right.filter((node) => !RESULTS.has(node.id)),
            },
          ].map((group) => (
            <div key={group.title}>
              <div className="mb-2 flex items-baseline justify-between">
                <span className="text-soft">{group.title}</span>
                <span className="text-lg font-medium">{count(group.total)}</span>
              </div>
              {group.nodes.map((node) => (
                <Link
                  key={node.id}
                  to={node.to}
                  search={linkSearch(node.search) as never}
                  className="grid grid-cols-[7.5rem_1fr_3.5rem] items-center gap-3 py-1.5 text-sm"
                >
                  <span className="text-soft">{node.label}</span>
                  <span
                    className="block h-1.5 rounded-full"
                    style={{ width: `${Math.max(1, (node.value / Math.max(1, group.total)) * 100)}%`, background: node.tone }}
                  />
                  <span className="num text-right">{count(node.value)}</span>
                </Link>
              ))}
            </div>
          ))}
        </div>
      )}
      {!compactLayout && width > 0 && (
        <>
          <svg width={width} height={height} className="absolute inset-0" aria-hidden="true">
            <defs>
              {ribbons.map(({ link, origin, target }) => (
                <linearGradient
                  key={`${link.from}-${link.to}`}
                  id={`${paint}${link.from}-${link.to}`}
                  gradientUnits="userSpaceOnUse"
                  x1={start}
                  x2={end}
                >
                  <stop offset="0.05" stopColor={origin.tone} />
                  <stop offset="0.85" stopColor={target.tone} />
                </linearGradient>
              ))}
            </defs>
            {ribbons.map(({ link, d }) => {
              const lit = active === null || active === link.from || active === link.to
              return (
                <path
                  key={`${link.from}-${link.to}`}
                  d={d}
                  fill={`url(#${paint}${link.from}-${link.to})`}
                  fillOpacity={lit ? (active ? 0.72 : 0.46) : 0.08}
                  className="transition-[fill-opacity] duration-150"
                  onPointerMove={(event) => {
                    const box = ref.current!.getBoundingClientRect()
                    setTip({ x: event.clientX - box.left, y: event.clientY - box.top, link })
                  }}
                  onPointerLeave={() => setTip(null)}
                />
              )
            })}
            {left.map((node) => (
              <rect key={node.id} x={start} y={node.y} width="4" height={node.height} rx={Math.min(2, node.height / 2)} fill={node.tone} />
            ))}
            {right.map((node) => (
              <rect
                key={node.id}
                x={end - 4}
                y={node.y}
                width="4"
                height={node.height}
                rx={Math.min(2, node.height / 2)}
                fill={node.tone}
              />
            ))}
          </svg>
          {left.map((node) => (
            <NodeLabel key={node.id} node={node} side="left" />
          ))}
          {right.map((node) => (
            <NodeLabel key={node.id} node={node} side="right" />
          ))}
          {tip && (
            <div className="absolute" style={{ top: Math.max(0, tip.y - 28), left: 0 }}>
              <Bubble x={tip.x} width={width}>
                <div className="whitespace-nowrap text-soft">
                  {rich(t`<0>${count(tip.link.value)}</0> von ${names.get(tip.link.from)} zu ${names.get(tip.link.to)}`, [
                    <span className="num font-medium text-ink" />,
                  ])}
                </div>
              </Bubble>
            </div>
          )}
        </>
      )}
    </div>
  )
}
