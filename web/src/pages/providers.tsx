import { FAILURES, type FailureCategory } from '@shared/failures.ts'
import type { ProviderDetail, ProviderEntry } from '@shared/views.ts'
import { TONES } from '../charts/base.tsx'
import { ColumnChart } from '../charts/columns.tsx'
import { BarList, HeatMap, Spark } from '../charts/small.tsx'
import { useApi } from '../lib/api.ts'
import { count, percent, span } from '../lib/format.ts'
import { useFilters, useGo, useRange } from '../lib/search.ts'
import { Button } from '../ui/controls.tsx'
import { Empty, Loaded, Page, RangePicker, Section } from '../ui/layout.tsx'
import { Table, type Column } from '../ui/table.tsx'
import { Postmasters, failureInfo, providerName } from './parts.tsx'

const seconds = (value: number | null) => (value === null ? <span className="text-faint">–</span> : span(value * 1000))

const columns: Column<ProviderEntry>[] = [
  {
    key: 'provider',
    title: 'Anbieter',
    render: (row) => <span className="font-medium whitespace-nowrap">{providerName(row.provider)}</span>,
    sort: (row) => providerName(row.provider),
  },
  { key: 'total', title: 'Gesendet', align: 'right', render: (row) => count(row.total), sort: (row) => row.total },
  {
    key: 'trend',
    title: 'Verlauf',
    className: 'w-[170px] min-w-[140px] max-md:hidden',
    render: (row) => (
      <Spark
        label={`Verlauf für ${providerName(row.provider)}`}
        values={row.series.map((point) => point.delivered ?? 0)}
        failed={row.series.map((point) => point.bounced ?? 0)}
        height={22}
      />
    ),
  },
  { key: 'rate', title: 'Zustellrate', align: 'right', render: (row) => percent(row.rate), sort: (row) => row.rate },
  {
    key: 'deferred',
    title: 'Verzögert',
    align: 'right',
    className: 'max-sm:hidden',
    render: (row) => (row.deferred > 0 ? <span className="text-wait">{count(row.deferred)}</span> : <span className="text-faint">0</span>),
    sort: (row) => row.deferred,
  },
  {
    key: 'bounced',
    title: 'Bounces',
    align: 'right',
    className: 'max-lg:pr-0',
    render: (row) => (row.bounced > 0 ? <span className="text-fail">{count(row.bounced)}</span> : <span className="text-faint">0</span>),
    sort: (row) => row.bounced,
  },
  {
    key: 'median',
    title: 'Übliche Dauer',
    align: 'right',
    className: 'max-lg:hidden',
    render: (row) => seconds(row.median),
    sort: (row) => row.median,
  },
  {
    key: 'slow',
    title: '95 % unter',
    align: 'right',
    className: 'max-lg:hidden',
    render: (row) => seconds(row.slow),
    sort: (row) => row.slow,
  },
  {
    key: 'tls',
    title: 'Verschlüsselt',
    align: 'right',
    className: 'max-lg:hidden max-xl:pr-0',
    render: (row) => percent(row.tls, 0),
    sort: (row) => row.tls,
  },
  {
    key: 'cause',
    title: 'Häufigster Grund',
    className: 'max-xl:hidden',
    cell: 'text-soft whitespace-nowrap',
    render: (row) => (row.causes[0] ? failureInfo(row.causes[0].category).title : <span className="text-faint">–</span>),
  },
]

function Detail({ row, data }: { row: ProviderEntry; data: ProviderDetail }) {
  const go = useGo()
  return (
    <div className="grid gap-x-12 gap-y-6 pt-4 pb-8 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
      <ColumnChart
        points={row.series}
        bounds={data.range}
        height={150}
        label={`Zustellung an ${providerName(row.provider)}`}
        series={[
          { key: 'delivered', label: 'Zugestellt', color: TONES.ok },
          { key: 'bounced', label: 'Bounces', color: TONES.fail },
        ]}
      />
      <div>
        {row.causes.length === 0 ? (
          <p className="text-soft">Keine Ablehnungen in diesem Zeitraum.</p>
        ) : (
          <BarList
            label="Gründe"
            items={row.causes
              .slice(0, 5)
              .map((cause) => ({ key: cause.category, label: failureInfo(cause.category).title, value: cause.count, tone: TONES.fail }))}
          />
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          <Button onClick={() => go('/nachrichten', { provider: row.provider, direction: 'out,forward' })}>Nachrichten ansehen</Button>
          {row.bounced > 0 && <Button onClick={() => go('/bounces', { provider: row.provider })}>Bounces ansehen</Button>}
        </div>
        {row.causes.some((cause) => FAILURES[cause.category as FailureCategory]?.side === 'sender') && (
          <div className="mt-5">
            <Postmasters provider={row.provider} />
          </div>
        )}
      </div>
    </div>
  )
}

export function Providers() {
  const range = useRange()
  const [search, setFilters] = useFilters()
  const detail = useApi<ProviderDetail>('providers', { range })
  return (
    <Page title="Anbieter" actions={<RangePicker />}>
      <Loaded query={detail}>
        {(data) =>
          data.providers.length === 0 ? (
            <Empty title="Noch nichts versendet">Sobald Nachrichten rausgehen, siehst du hier, bei welchem Anbieter sie ankommen.</Empty>
          ) : (
            <>
              <Section>
                <Table
                  label="Zustellung nach Anbieter"
                  rows={data.providers}
                  columns={columns}
                  id={(row) => row.provider}
                  active={search.provider ?? null}
                  onOpen={(row) => setFilters({ provider: search.provider === row.provider ? '' : row.provider }, { replace: true })}
                  detail={(row) => (row.provider === search.provider ? <Detail row={row} data={data} /> : null)}
                />
              </Section>
              <Section title="Versandzeiten" note={['1h', '6h', '24h'].includes(range) ? 'Letzte 7 Tage' : undefined}>
                <div className="max-w-4xl">
                  <HeatMap cells={data.hours} />
                </div>
              </Section>
            </>
          )
        }
      </Loaded>
    </Page>
  )
}
