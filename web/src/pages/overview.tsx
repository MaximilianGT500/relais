import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import { REJECTS, type RejectReason } from '@shared/rejects.ts'
import type { DeliveryItem, IncidentItem, OverviewData, Page as PageOf, ProviderStat } from '@shared/types.ts'
import { TONES } from '../charts/base.tsx'
import { ColumnChart } from '../charts/columns.tsx'
import { FlowChart } from '../charts/flow.tsx'
import { BarList, Split } from '../charts/small.tsx'
import { useAdmin } from '../app/session.tsx'
import { Unconnected } from './sending/unconnected.tsx'
import { useApi } from '../lib/api.ts'
import { ago, change, count, percent, plural } from '../lib/format.ts'
import { say, t } from '../lib/i18n.ts'
import { useFilters, useGo, useRange } from '../lib/search.ts'
import { useWays, wayOf } from '../lib/ways.ts'
import { Segments } from '../ui/controls.tsx'
import { cx } from '../ui/cx.ts'
import { Columns, Empty, Loaded, RangePicker, Section } from '../ui/layout.tsx'
import { SeverityMark } from '../ui/marks.tsx'
import { Table, type Column } from '../ui/table.tsx'
import {
  delayColumn,
  failureInfo,
  providerColumn,
  providerName,
  rcptColumn,
  senderColumn,
  stackedColumn,
  statusColumn,
  subjectColumn,
  timeColumn,
} from './parts.tsx'

const SENT = [
  { key: 'delivered', label: t`Zugestellt`, color: TONES.ok },
  { key: 'deferred', label: t`Verzögert`, color: TONES.wait },
  { key: 'bounced', label: t`Bounces`, color: TONES.fail },
]

const RECEIVED = [
  { key: 'received', label: t`Angenommen`, color: TONES.taken },
  { key: 'postponed', label: t`Zurückgestellt`, color: TONES.delayed },
  { key: 'rejected', label: t`Abgewiesen`, color: TONES.refused },
]

export function Incidents({ items }: { items: IncidentItem[] }) {
  return (
    <ul className="-mx-3">
      {items.map((incident) => {
        const [path = '/alarme', query = ''] = (incident.link ?? '/alarme').split('?')
        return (
          <li key={incident.id}>
            <Link
              to={path}
              search={Object.fromEntries(new URLSearchParams(query)) as never}
              className="grid grid-cols-[12px_minmax(0,1fr)_auto] items-baseline gap-x-3 rounded-md px-3 py-2 hover:bg-sheet"
            >
              <span className="relative top-px">
                <SeverityMark severity={incident.severity} />
              </span>
              <span className="min-w-0">
                <span className={cx('font-medium', incident.ackAt !== null && 'text-soft')}>{say(incident.title)}</span>
                <span className="block text-sm text-soft">{say(incident.detail)}</span>
              </span>
              <span className="num text-sm whitespace-nowrap text-faint">{ago(incident.openedAt)}</span>
            </Link>
          </li>
        )
      })}
    </ul>
  )
}

const providerColumns: Column<ProviderStat>[] = [
  {
    key: 'provider',
    title: t`Anbieter`,
    render: (row) => <span className="whitespace-nowrap">{providerName(row.provider)}</span>,
    sort: (row) => providerName(row.provider),
  },
  { key: 'total', title: t`Gesendet`, align: 'right', render: (row) => count(row.total), sort: (row) => row.total },
  {
    key: 'split',
    title: t`Ergebnis`,
    className: 'w-[34%] min-w-16 max-sm:hidden',
    render: (row) => (
      <Split
        label={providerName(row.provider)}
        parts={[
          { key: 'delivered', label: t`Zugestellt`, value: row.delivered, color: TONES.ok },
          { key: 'deferred', label: t`Verzögert`, value: row.deferred, color: TONES.wait },
          { key: 'bounced', label: t`Bounces`, value: row.bounced, color: TONES.fail },
        ]}
      />
    ),
  },
  { key: 'rate', title: t`Zustellrate`, align: 'right', render: (row) => percent(row.rate), sort: (row) => row.rate },
  {
    key: 'bounced',
    title: t`Bounces`,
    align: 'right',
    render: (row) => (row.bounced > 0 ? <span className="text-fail">{count(row.bounced)}</span> : <span className="text-faint">0</span>),
    sort: (row) => row.bounced,
  },
]

const noteOf = (amount: string, difference: string | null) => (difference ? t`${amount}, ${difference} zum Zeitraum davor` : amount)

function SentChart({ data }: { data: OverviewData }) {
  const ways = useWays()
  const [by, setBy] = useState<'result' | 'way'>('result')
  const present = Object.keys(data.ways[0] ?? {}).filter((key) => key !== 'ts' && data.ways.some((point) => (point[key] ?? 0) > 0))
  const known = [...ways.map((way) => way.id), ...present.filter((id) => !ways.some((way) => way.id === id))]
  const series = known
    .filter((id) => present.includes(id))
    .map((id) => {
      const way = wayOf(ways, id)
      return { key: id, label: id === 'server' ? t`Direkt` : way.title, color: way.tone }
    })
  const choice = (
    <Segments
      label={t`Aufteilen`}
      value={by}
      onChange={setBy}
      options={[
        { value: 'result', label: t`Ergebnis` },
        { value: 'way', label: t`Weg` },
      ]}
    />
  )
  return (
    <ColumnChart
      points={by === 'way' ? data.ways : data.series}
      bounds={data.range}
      series={by === 'way' ? series : SENT}
      label={by === 'way' ? t`Versand nach Weg` : t`Versand im Zeitverlauf`}
      {...(series.length > 1 ? { actions: choice } : {})}
    />
  )
}

function Content({ data }: { data: OverviewData }) {
  const [search, setFilters] = useFilters()
  const go = useGo()
  const range = search.range
  const keep = range ? { range } : {}
  const recent = useApi<PageOf<DeliveryItem>>('deliveries', { range: '7d', limit: 12, direction: 'out,forward,in,internal' })
  const { totals, previous } = data
  const inbound = totals.received + totals.rejected + totals.postponed
  const inboundBefore = previous.received + previous.rejected + previous.postponed
  const urgent = data.incidents.filter((incident) => incident.severity !== 'info').slice(0, 4)
  const more = data.incidents.length - urgent.length

  return (
    <>
      {urgent.length > 0 && (
        <div className="-mt-2 mb-10 max-w-4xl">
          <Incidents items={urgent} />
          {more > 0 && (
            <Link to="/alarme" className="mt-2 inline-block text-sm text-soft underline underline-offset-4 hover:text-ink">
              {more === 1 ? t`Ein weiterer Hinweis` : t`${more} weitere Hinweise`}
            </Link>
          )}
        </div>
      )}

      <Unconnected className="-mt-2 mb-10" />

      <Section title={t`Weg der Nachrichten`}>
        <FlowChart links={data.flow} range={range} />
      </Section>

      <Columns>
        <Section title={t`Versand`} note={noteOf(plural(totals.sent, t`Nachricht`, t`Nachrichten`), change(totals.sent, previous.sent))}>
          <SentChart data={data} />
        </Section>
        <Section title={t`Empfang`} note={noteOf(plural(inbound, t`Versuch`, t`Versuche`), change(inbound, inboundBefore))}>
          <ColumnChart points={data.series} bounds={data.range} series={RECEIVED} label={t`Empfang im Zeitverlauf`} />
        </Section>
      </Columns>

      <Columns>
        <Section title={t`Zustellung nach Anbieter`}>
          {data.providers.length === 0 ? (
            <Empty title={t`Noch nichts versendet`} />
          ) : (
            <Table
              label={t`Zustellung nach Anbieter`}
              rows={data.providers.slice(0, 10)}
              columns={providerColumns}
              id={(row) => row.provider}
              dense
              onOpen={(row) => go('/anbieter', { provider: row.provider })}
            />
          )}
        </Section>
        <div className="grid grid-cols-1 content-start gap-x-10 sm:grid-cols-2">
          <Section title={t`Gründe für Bounces`}>
            {data.failures.length === 0 ? (
              <Empty title={t`Keine Bounces`}>{t`In diesem Zeitraum kam alles an.`}</Empty>
            ) : (
              <BarList
                label={t`Gründe für Bounces`}
                onPick={(category) => go('/bounces', { category })}
                items={data.failures.slice(0, 8).map((entry) => ({
                  key: entry.category,
                  label: say(failureInfo(entry.category).title),
                  value: entry.count,
                  tone: TONES.fail,
                }))}
              />
            )}
          </Section>
          <Section title={t`Gründe für Abweisungen`}>
            {data.rejects.length === 0 ? (
              <Empty title={t`Nichts abgewiesen`} />
            ) : (
              <BarList
                label={t`Gründe für Abweisungen`}
                onPick={(category) => go('/nachrichten', { category, status: 'rejected,postponed' })}
                items={data.rejects.slice(0, 8).map((entry) => ({
                  key: entry.category,
                  label: say(REJECTS[entry.category as RejectReason]?.title ?? t`Sonstiger Grund`),
                  value: entry.count,
                  tone: TONES.delayed,
                }))}
              />
            )}
          </Section>
        </div>
      </Columns>

      <Section
        title={t`Letzte Nachrichten`}
        actions={
          <Link
            to="/nachrichten"
            search={keep as never}
            className="text-sm text-soft underline underline-offset-4 hover:text-ink"
          >{t`Alle Nachrichten`}</Link>
        }
      >
        <Table
          fixed
          label={t`Letzte Nachrichten`}
          rows={recent.data?.items ?? []}
          columns={[stackedColumn, statusColumn, timeColumn, senderColumn, rcptColumn, subjectColumn, providerColumn, delayColumn]}
          id={(item) => String(item.id)}
          active={null}
          onOpen={(item) => setFilters({ m: String(item.message) })}
        />
      </Section>
    </>
  )
}

const CONNECTIONS = [
  {
    to: '/einstellungen',
    search: { section: 'server' },
    title: t`Mailserver`,
    text: t`Mailcow oder Stalwart: Versand, Empfang, Warteschlange, Domains und Postfächer`,
  },
  {
    to: '/versand',
    search: { view: 'add' },
    title: t`Versanddienst`,
    text: t`Amazon SES, Brevo, Scaleway und andere: Kontingent, Sperrliste und was nach der Übergabe passiert`,
  },
  {
    to: '/einstellungen',
    search: { section: 'rspamd' },
    title: 'Rspamd',
    text: t`Regeln mit Beschreibung, Lernstand und Fehlermeldungen`,
  },
]

function Welcome() {
  return (
    <ul className="max-w-3xl border-t border-line">
      {CONNECTIONS.map((connection) => (
        <li key={connection.title} className="border-b border-line">
          <Link to={connection.to} search={connection.search as never} className="group flex items-center justify-between gap-6 py-5">
            <span className="min-w-0">
              <span className="block text-lg font-medium">{connection.title}</span>
              <span className="block text-sm text-soft">{connection.text}</span>
            </span>
            <span className="shrink-0 text-sm font-medium underline decoration-faint underline-offset-4 group-hover:decoration-ink">{t`Verbinden`}</span>
          </Link>
        </li>
      ))}
    </ul>
  )
}

export function Overview() {
  const range = useRange()
  const admin = useAdmin()
  const overview = useApi<OverviewData>('overview', { range }, { every: 30_000 })
  const lead = overview.data?.lead
  const sources = overview.data?.sources
  const empty = sources !== undefined && !sources.server.configured && sources.sending.length === 0 && overview.data?.lastMessageAt === null
  return (
    <>
      <header className="flex flex-wrap items-start justify-between gap-x-8 gap-y-5 pt-8 pb-9 lg:pt-12">
        <div className="min-w-0">
          <h1 className="max-w-4xl text-lead font-medium tracking-[-0.03em] text-balance">{say(lead?.headline ?? t`Übersicht`)}</h1>
          {lead && <p className="mt-3 text-soft">{say(lead.detail)}</p>}
        </div>
        {!empty && <RangePicker />}
      </header>
      <Loaded query={overview}>{(data) => (empty ? admin && <Welcome /> : <Content data={data} />)}</Loaded>
    </>
  )
}
