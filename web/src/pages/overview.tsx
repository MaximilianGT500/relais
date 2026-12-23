import { Link } from '@tanstack/react-router'
import { REJECTS, type RejectReason } from '@shared/rejects.ts'
import type { DeliveryItem, IncidentItem, OverviewData, Page as PageOf, ProviderStat } from '@shared/types.ts'
import { TONES } from '../charts/base.tsx'
import { ColumnChart } from '../charts/columns.tsx'
import { FlowChart } from '../charts/flow.tsx'
import { BarList, Split } from '../charts/small.tsx'
import { useAdmin } from '../app/session.tsx'
import { useApi } from '../lib/api.ts'
import { ago, change, count, percent } from '../lib/format.ts'
import { useFilters, useGo, useRange } from '../lib/search.ts'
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
  { key: 'delivered', label: 'Zugestellt', color: TONES.ok },
  { key: 'deferred', label: 'Verzögert', color: TONES.wait },
  { key: 'bounced', label: 'Bounces', color: TONES.fail },
]

const RECEIVED = [
  { key: 'received', label: 'Angenommen', color: TONES.ok },
  { key: 'postponed', label: 'Zurückgestellt', color: TONES.mid },
  { key: 'rejected', label: 'Abgewiesen', color: TONES.low },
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
                <span className={cx('font-medium', incident.ackAt !== null && 'text-soft')}>{incident.title}</span>
                <span className="block text-sm text-soft">{incident.detail}</span>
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
    title: 'Anbieter',
    render: (row) => <span className="whitespace-nowrap">{providerName(row.provider)}</span>,
    sort: (row) => providerName(row.provider),
  },
  { key: 'total', title: 'Gesendet', align: 'right', render: (row) => count(row.total), sort: (row) => row.total },
  {
    key: 'split',
    title: 'Ergebnis',
    className: 'w-[34%] min-w-28 max-sm:hidden',
    render: (row) => (
      <Split
        label={providerName(row.provider)}
        parts={[
          { key: 'delivered', label: 'Zugestellt', value: row.delivered, color: TONES.ok },
          { key: 'deferred', label: 'Verzögert', value: row.deferred, color: TONES.wait },
          { key: 'bounced', label: 'Bounces', value: row.bounced, color: TONES.fail },
        ]}
      />
    ),
  },
  { key: 'rate', title: 'Zustellrate', align: 'right', render: (row) => percent(row.rate), sort: (row) => row.rate },
  {
    key: 'bounced',
    title: 'Bounces',
    align: 'right',
    render: (row) => (row.bounced > 0 ? <span className="text-fail">{count(row.bounced)}</span> : <span className="text-faint">0</span>),
    sort: (row) => row.bounced,
  },
]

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
              {more === 1 ? 'Ein weiterer Hinweis' : `${more} weitere Hinweise`}
            </Link>
          )}
        </div>
      )}

      <Section title="Weg der Nachrichten">
        <FlowChart links={data.flow} range={range} />
      </Section>

      <Columns>
        <Section
          title="Versand"
          note={`${count(totals.sent)} Nachrichten${change(totals.sent, previous.sent) ? `, ${change(totals.sent, previous.sent)} zum Zeitraum davor` : ''}`}
        >
          <ColumnChart points={data.series} bounds={data.range} series={SENT} label="Versand im Zeitverlauf" />
        </Section>
        <Section
          title="Empfang"
          note={`${count(inbound)} Versuche${change(inbound, inboundBefore) ? `, ${change(inbound, inboundBefore)} zum Zeitraum davor` : ''}`}
        >
          <ColumnChart points={data.series} bounds={data.range} series={RECEIVED} label="Empfang im Zeitverlauf" />
        </Section>
      </Columns>

      <Columns>
        <Section title="Zustellung nach Anbieter">
          {data.providers.length === 0 ? (
            <Empty title="Noch nichts versendet" />
          ) : (
            <Table
              label="Zustellung nach Anbieter"
              rows={data.providers.slice(0, 10)}
              columns={providerColumns}
              id={(row) => row.provider}
              dense
              onOpen={(row) => go('/anbieter', { provider: row.provider })}
            />
          )}
        </Section>
        <div className="grid content-start gap-x-10 sm:grid-cols-2">
          <Section title="Gründe für Bounces">
            {data.failures.length === 0 ? (
              <Empty title="Keine Bounces">In diesem Zeitraum kam alles an.</Empty>
            ) : (
              <BarList
                label="Gründe für Bounces"
                onPick={(category) => go('/bounces', { category })}
                items={data.failures.slice(0, 8).map((entry) => ({
                  key: entry.category,
                  label: failureInfo(entry.category).title,
                  value: entry.count,
                  tone: TONES.fail,
                }))}
              />
            )}
          </Section>
          <Section title="Gründe für Abweisungen">
            {data.rejects.length === 0 ? (
              <Empty title="Nichts abgewiesen" />
            ) : (
              <BarList
                label="Gründe für Abweisungen"
                onPick={(category) => go('/nachrichten', { category, status: 'rejected,postponed' })}
                items={data.rejects.slice(0, 8).map((entry) => ({
                  key: entry.category,
                  label: REJECTS[entry.category as RejectReason]?.title ?? 'Sonstiger Grund',
                  value: entry.count,
                  tone: TONES.low,
                }))}
              />
            )}
          </Section>
        </div>
      </Columns>

      <Section
        title="Letzte Nachrichten"
        actions={
          <Link to="/nachrichten" search={keep as never} className="text-sm text-soft underline underline-offset-4 hover:text-ink">
            Alle Nachrichten
          </Link>
        }
      >
        <Table
          fixed
          label="Letzte Nachrichten"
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
  { id: 'mailcow', title: 'Mailcow', text: 'Versand, Empfang, Warteschlange, Quarantäne, Postfächer und der Zustand des Servers' },
  { id: 'rspamd', title: 'Rspamd', text: 'Regeln mit Beschreibung, Lernstand und Fehlermeldungen' },
  { id: 'ses', title: 'Amazon SES', text: 'Kontingent, Ruf, Sperrliste und was nach der Übergabe passiert' },
]

function Welcome() {
  return (
    <ul className="max-w-3xl border-t border-line">
      {CONNECTIONS.map((connection) => (
        <li key={connection.id} className="border-b border-line">
          <Link
            to="/einstellungen"
            search={{ section: connection.id } as never}
            className="group flex items-center justify-between gap-6 py-5"
          >
            <span className="min-w-0">
              <span className="block text-lg font-medium">{connection.title}</span>
              <span className="block text-sm text-soft">{connection.text}</span>
            </span>
            <span className="shrink-0 text-sm font-medium underline decoration-faint underline-offset-4 group-hover:decoration-ink">
              Verbinden
            </span>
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
  const empty = sources !== undefined && !sources.mailcow && !sources.ses && overview.data?.lastMessageAt === null
  return (
    <>
      <header className="flex flex-wrap items-start justify-between gap-x-8 gap-y-5 pt-8 pb-9 lg:pt-12">
        <div className="min-w-0">
          <h1 className="max-w-4xl text-lead font-medium tracking-[-0.03em] text-balance">{lead?.headline ?? 'Übersicht'}</h1>
          {lead && <p className="mt-3 text-soft">{lead.detail}</p>}
        </div>
        {!empty && <RangePicker />}
      </header>
      <Loaded query={overview}>{(data) => (empty ? admin && <Welcome /> : <Content data={data} />)}</Loaded>
    </>
  )
}
