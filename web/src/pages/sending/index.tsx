import { Plus } from 'lucide-react'
import { useState } from 'react'
import { SERVICES, type ServiceType } from '@shared/services.ts'
import type { Point } from '@shared/types.ts'
import type { SendingEntry, SendingOverview } from '@shared/views.ts'
import { useAdmin } from '../../app/session.tsx'
import { ColumnChart } from '../../charts/columns.tsx'
import { Spark } from '../../charts/small.tsx'
import { useApi } from '../../lib/api.ts'
import { count, percent } from '../../lib/format.ts'
import { say, t } from '../../lib/i18n.ts'
import { useFilters, useGo, useRange } from '../../lib/search.ts'
import { useWays, wayOf } from '../../lib/ways.ts'
import { Button } from '../../ui/controls.tsx'
import { Empty, Loaded, Page, RangePicker, Section } from '../../ui/layout.tsx'
import { CheckMark } from '../../ui/marks.tsx'
import { Table, type Column } from '../../ui/table.tsx'
import { ServiceDialog } from './connect.tsx'
import { Unconnected } from './unconnected.tsx'
import { Quota, RESULTS, ServiceMark, feedbackText, healthOf, placeOf } from './parts.tsx'

const good = (point: Point) => (point.delivered ?? 0) + (point.relayed ?? 0)
const bad = (point: Point) => (point.bounced ?? 0) + (point.deferred ?? 0)

const columns: Column<SendingEntry>[] = [
  {
    key: 'name',
    title: t`Dienst`,
    className: 'min-w-44',
    render: ({ item }) => {
      const detail = [item.name === SERVICES[item.type].title ? null : SERVICES[item.type].title, placeOf(item)].filter(Boolean).join(', ')
      return (
        <span className="flex items-center gap-2.5">
          <ServiceMark item={item} />
          <span className="min-w-0">
            <span className="block font-medium">{item.name}</span>
            {detail && <span className="block text-xs text-faint">{detail}</span>}
          </span>
        </span>
      )
    },
    sort: ({ item }) => item.name,
  },
  {
    key: 'state',
    title: t`Konto`,
    className: 'max-sm:hidden',
    render: ({ item, account }) => {
      const { title, check } = healthOf(item, account?.data)
      return (
        <span className="flex items-center gap-2 whitespace-nowrap" title={say(item.lastError ?? undefined)}>
          <CheckMark state={check} />
          {title}
        </span>
      )
    },
  },
  {
    key: 'quota',
    title: t`Kontingent`,
    className: 'w-44 @max-[50rem]:hidden',
    render: ({ account }) => <Quota account={account?.data} />,
  },
  {
    key: 'series',
    title: t`Verlauf`,
    className: 'w-40 @max-[64rem]:hidden',
    render: ({ item, series }) => (
      <Spark values={series.map(good)} failed={series.map(bad)} height={24} label={t`Versand über ${item.name}`} />
    ),
  },
  { key: 'sent', title: t`Gesendet`, align: 'right', render: ({ stats }) => count(stats.sent), sort: ({ stats }) => stats.sent },
  {
    key: 'delivered',
    title: t`Angenommen`,
    align: 'right',
    className: 'max-md:hidden',
    render: ({ stats }) => (stats.sent > 0 ? percent(stats.delivered / stats.sent) : '–'),
    sort: ({ stats }) => (stats.sent > 0 ? stats.delivered / stats.sent : null),
  },
  {
    key: 'bounced',
    title: t`Bounces`,
    align: 'right',
    className: 'max-md:pr-0',
    render: ({ stats }) => <span className={stats.bounced === 0 ? 'text-faint' : undefined}>{count(stats.bounced)}</span>,
    sort: ({ stats }) => stats.bounced,
  },
  {
    key: 'domains',
    title: t`Domains`,
    align: 'right',
    className: 'max-md:hidden @max-[58rem]:pr-0',
    render: ({ domains, verified }) =>
      domains === null ? (
        <span className="text-faint">–</span>
      ) : (
        <span className={verified === domains ? undefined : 'text-wait'}>{t`${count(verified ?? 0)} von ${count(domains)}`}</span>
      ),
  },
  {
    key: 'events',
    title: t`Rückmeldungen`,
    align: 'right',
    className: '@max-[58rem]:hidden',
    cell: 'text-soft whitespace-nowrap',
    render: ({ item }) => <span className={item.intake === 'push' && !item.live ? 'text-wait' : undefined}>{feedbackText(item)}</span>,
  },
]

function volume(items: SendingEntry[]): Point[] {
  const types = [...new Set(items.map(({ item }) => item.type))]
  return (items[0]?.series ?? []).map(({ ts }, index) => ({
    ts,
    ...Object.fromEntries(
      types.map((type) => [
        type,
        items
          .filter(({ item }) => item.type === type)
          .reduce((sum, { series }) => sum + RESULTS.reduce((total, key) => total + (series[index]?.[key] ?? 0), 0), 0),
      ]),
    ),
  }))
}

function Content({ data, onAdd }: { data: SendingOverview; onAdd: (() => void) | null }) {
  const go = useGo()
  const ways = useWays()
  const { items } = data
  if (items.length === 0)
    return (
      <Empty
        title={t`Noch kein Versanddienst verbunden`}
        action={onAdd && <Button onClick={onAdd}>{t`Dienst verbinden`}</Button>}
      >{t`Verschickst du über Amazon SES, Brevo, Scaleway oder einen anderen Dienst, holt Relais von dort das Ergebnis jeder Nachricht, auch wenn sie nie über deinen Mailserver lief. Dazu kommen dein Kontingent, der Stand deiner Domains und die Sperrliste.`}</Empty>
    )
  const types = [...new Set(items.map(({ item }) => item.type))] as ServiceType[]
  return (
    <>
      <div className="pb-10">
        <ColumnChart
          points={volume(items)}
          bounds={data.range}
          series={types.map((type) => ({ key: type, label: wayOf(ways, type).title, color: wayOf(ways, type).tone }))}
          label={t`Versand je Dienst`}
          height={220}
        />
      </div>
      <Section title={t`Verbundene Dienste`}>
        <Table
          label={t`Versanddienste`}
          rows={items}
          columns={columns}
          id={({ item }) => String(item.id)}
          onOpen={({ item }) => go(`/versand/${item.id}`)}
        />
      </Section>
    </>
  )
}

export function Sending() {
  const admin = useAdmin()
  const range = useRange()
  const [search, setFilters] = useFilters()
  const [adding, setAdding] = useState(false)
  const sending = useApi<SendingOverview>('sending', { range })
  const open = admin && (adding || search.view === 'add')
  const close = () => {
    setAdding(false)
    if (search.view === 'add') setFilters({ view: '' }, { replace: true })
  }
  return (
    <Page
      title={t`Versanddienste`}
      actions={
        <>
          <RangePicker />
          {admin && <Button look="solid" icon={<Plus size={14} />} onClick={() => setAdding(true)}>{t`Dienst verbinden`}</Button>}
        </>
      }
    >
      <Unconnected className="mb-10" />
      <Loaded query={sending}>{(data) => <Content data={data} onAdd={admin ? () => setAdding(true) : null} />}</Loaded>
      <ServiceDialog target={open ? 'new' : null} onClose={close} />
    </Page>
  )
}
