import { Download, X } from 'lucide-react'
import { useState } from 'react'
import type { FailureKind } from '@shared/failures.ts'
import type { DeliveryItem } from '@shared/types.ts'
import type { BounceSummary, Ranked } from '@shared/views.ts'
import { useAdmin } from '../app/session.tsx'
import { TONES } from '../charts/base.tsx'
import { ColumnChart } from '../charts/columns.tsx'
import { BarList } from '../charts/small.tsx'
import { download, send, useApi, usePages, useSend } from '../lib/api.ts'
import { change as changeOf, count, percent, plural, stamp } from '../lib/format.ts'
import { say, t } from '../lib/i18n.ts'
import { useFilters, useRange } from '../lib/search.ts'
import { Button, SearchField, Segments } from '../ui/controls.tsx'
import { cx } from '../ui/cx.ts'
import { Columns, Empty, Figure, Figures, Loaded, Loading, Page, RangePicker, Section } from '../ui/layout.tsx'
import { ComplaintMark, StatusMark } from '../ui/marks.tsx'
import { Confirm, complain, notify } from '../ui/overlay.tsx'
import { Table, type Column } from '../ui/table.tsx'
import { KindMark, Stacked, Who, failureInfo, kindTone, providerName } from './parts.tsx'

const KINDS = [
  { key: 'hard', label: t`Dauerhaft`, color: kindTone('hard') },
  { key: 'soft', label: t`Vorübergehend`, color: kindTone('soft') },
  { key: 'block', label: t`Geblockt`, color: kindTone('block') },
]

const columns: Column<DeliveryItem>[] = [
  {
    key: 'stacked',
    title: t`Bounce`,
    className: 'md:hidden max-md:pr-0',
    render: (item) => (
      <Stacked mark={<StatusMark status={item.status} label={false} />} side={stamp(item.at)} note={say(failureInfo(item.category).title)}>
        {item.rcpt}
      </Stacked>
    ),
  },
  { key: 'at', title: t`Zeit`, className: 'w-[122px] max-md:hidden', cell: 'num text-soft', render: (item) => stamp(item.at) },
  {
    key: 'rcpt',
    title: t`An`,
    className: 'max-md:hidden w-[22%]',
    render: (item) => (
      <span className="flex items-center gap-2">
        <span className="truncate">
          <Who value={item.rcpt} />
        </span>
        {item.complaintAt !== null && <ComplaintMark />}
      </span>
    ),
  },
  { key: 'sender', title: t`Von`, className: 'max-lg:hidden w-[17%]', cell: 'text-soft', render: (item) => <Who value={item.sender} /> },
  {
    key: 'reason',
    title: t`Grund`,
    className: 'max-md:hidden w-[23%]',
    render: (item) => <span className={cx(item.ackAt !== null && 'text-soft')}>{say(failureInfo(item.category).title)}</span>,
  },
  {
    key: 'kind',
    title: t`Art`,
    className: 'w-[134px] max-md:hidden max-lg:pr-0',
    cell: 'text-soft',
    render: (item) => <KindMark kind={item.kind} />,
  },
  {
    key: 'provider',
    title: t`Anbieter`,
    className: 'w-[128px] max-xl:hidden',
    cell: 'text-soft',
    render: (item) => providerName(item.provider),
  },
  {
    key: 'dsn',
    title: t`Code`,
    align: 'right',
    className: 'w-[64px] max-lg:hidden',
    cell: 'text-soft',
    render: (item) => item.dsn ?? item.code ?? '–',
  },
]

function Ranking({
  title,
  rows,
  name,
  field,
  empty,
}: {
  title: string
  rows: Ranked[]
  name?: (key: string) => string
  field: 'provider' | 'q'
  empty: string
}) {
  const [search, setFilters] = useFilters()
  return (
    <Section title={title}>
      {rows.length === 0 ? (
        <p className="text-sm text-faint">{empty}</p>
      ) : (
        <BarList
          label={title}
          active={search[field] ?? null}
          onPick={(key) => setFilters({ [field]: search[field] === key ? '' : key }, { replace: true })}
          items={rows
            .slice(0, 5)
            .map((row) => ({ key: row.key, label: name ? name(row.key) : row.key || t`Leerer Absender`, value: row.count }))}
        />
      )}
    </Section>
  )
}

function Cause({ category }: { category: string }) {
  const info = failureInfo(category)
  return (
    <div className="max-w-prose">
      <h3 className="text-lg font-medium">{say(info.title)}</h3>
      <p className="mt-1 text-soft">{say(info.cause)}</p>
      <ul className="mt-4 grid gap-1.5">
        {info.advice.map((line) => (
          <li key={say(line)} className="grid grid-cols-[12px_1fr] gap-2">
            <span aria-hidden="true" className="mt-2.5 h-px w-2 bg-soft" />
            {say(line)}
          </li>
        ))}
      </ul>
    </div>
  )
}

function Summary({ data }: { data: BounceSummary }) {
  const [search, setFilters] = useFilters()
  const { totals, previous } = data
  const share = (sums: BounceSummary['totals']) => {
    const final = sums.delivered + sums.bounced
    return final > 0 ? sums.bounced / final : null
  }
  const rate = share(totals)
  const blocked = data.series.reduce((sum, point) => sum + (point.block ?? 0), 0)
  const open = data.categories.reduce((sum, row) => sum + row.open, 0)
  const picked = search.category
  const difference = changeOf(totals.bounced, previous.bounced)

  return (
    <>
      <Figures className="pb-10">
        <Figure
          label={t`Bounces`}
          value={count(totals.bounced)}
          note={difference ? t`${difference} zum Zeitraum davor` : t`${count(previous.bounced)} im Zeitraum davor`}
        />
        <Figure
          label={t`Bounce-Rate`}
          value={percent(rate)}
          tone={rate === null ? undefined : rate >= 0.05 ? 'fail' : rate >= 0.02 ? 'wait' : undefined}
          note={t`Gut ist unter 2 %`}
        />
        <Figure label={t`Geblockt`} value={count(blocked)} tone={blocked > 0 ? 'fail' : undefined} note={t`Hier liegt es am Absender`} />
        <Figure label={t`Noch offen`} value={count(open)} note={t`Nicht als erledigt markiert`} />
        <Figure
          label={t`Beschwerden`}
          value={count(data.complaints)}
          tone={data.complaints > 0 ? 'fail' : undefined}
          note={t`Als Spam gemeldet`}
        />
      </Figures>

      <Columns>
        <Section title={t`Verlauf`}>
          <ColumnChart points={data.series} bounds={data.range} series={KINDS} label={t`Bounces im Zeitverlauf`} height={220} />
        </Section>
        <Section
          title={t`Gründe`}
          actions={picked && <Button look="quiet" onClick={() => setFilters({ category: '' }, { replace: true })}>{t`Alle zeigen`}</Button>}
        >
          {data.categories.length === 0 ? (
            <Empty title={t`Keine Bounces`}>{t`In diesem Zeitraum kam alles an.`}</Empty>
          ) : (
            <div className="grid grid-cols-1 gap-x-10 gap-y-6 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
              <BarList
                label={t`Gründe`}
                active={picked ?? null}
                onPick={(category) => setFilters({ category: picked === category ? '' : category }, { replace: true })}
                items={data.categories
                  .slice(0, 9)
                  .map((row) => ({ key: row.key, label: say(failureInfo(row.key).title), value: row.count, tone: TONES.fail }))}
              />
              <Cause category={picked ?? data.categories[0]!.key} />
            </div>
          )}
        </Section>
      </Columns>

      <div className="grid grid-cols-1 gap-x-12 lg:grid-cols-3">
        <Ranking title={t`Anbieter|mehrere`} rows={data.providers} name={providerName} field="provider" empty={t`Keine`} />
        <Ranking title={t`Absender|mehrere`} rows={data.senders} field="q" empty={t`Keine`} />
        <Ranking
          title={t`Wiederholt betroffene Empfänger`}
          rows={data.recipients}
          field="q"
          empty={t`Keine Adresse ist mehrfach gescheitert.`}
        />
      </div>
    </>
  )
}

function List() {
  const range = useRange()
  const admin = useAdmin()
  const [search, setFilters] = useFilters()
  const { q, provider, category, kind, open } = search
  const params = { range, q, provider, category, kind, open, status: 'bounced,expired', direction: 'out,forward' }
  const list = usePages<DeliveryItem>('deliveries', params)
  const [ids, setIds] = useState(new Set<string>())
  const [saving, setSaving] = useState(false)
  const ack = useSend(
    (input: { ids?: number[]; all?: boolean; done: boolean }) => send<{ changes: number }>('POST', 'bounces/ack', input),
    ['deliveries', 'bounces/summary', 'badges', 'overview'],
  )
  const chosen = list.items.filter((item) => ids.has(String(item.id)))
  const reopen = chosen.length > 0 && chosen.every((item) => item.ackAt !== null)
  const filtered = Boolean(q || provider || category || kind)

  const finish = (input: { ids?: number[]; all?: boolean; done: boolean }) =>
    ack.mutateAsync(input).then(
      ({ changes }) => {
        setIds(new Set())
        notify(
          input.done
            ? plural(changes, t`Bounce erledigt`, t`Bounces erledigt`)
            : plural(changes, t`Bounce wieder offen`, t`Bounces wieder offen`),
        )
      },
      (error: Error) => complain(error),
    )

  return (
    <Section title={t`Alle Bounces`} note={list.total === null ? undefined : count(list.total)}>
      <div className="mb-5 flex flex-wrap items-center gap-2">
        <SearchField
          value={q ?? ''}
          onChange={(value) => setFilters({ q: value }, { replace: true })}
          placeholder={t`Adresse, Betreff oder Serverantwort`}
          className="w-full sm:w-[300px]"
        />
        <Segments
          label={t`Bearbeitungsstand`}
          value={open ? 'open' : 'all'}
          onChange={(value) => setFilters({ open: value === 'open' ? '1' : '' }, { replace: true })}
          options={[
            { value: 'all', label: t`Alle` },
            { value: 'open', label: t`Offen` },
          ]}
        />
        {category && (
          <Button onClick={() => setFilters({ category: '' }, { replace: true })}>
            {say(failureInfo(category).title)}
            <X size={14} />
          </Button>
        )}
        {provider && (
          <Button onClick={() => setFilters({ provider: '' }, { replace: true })}>
            {providerName(provider)}
            <X size={14} />
          </Button>
        )}
        {kind && (
          <Button onClick={() => setFilters({ kind: '' }, { replace: true })}>
            {KINDS.find((entry) => entry.key === (kind as FailureKind))?.label}
            <X size={14} />
          </Button>
        )}
        <div className="ml-auto flex flex-wrap gap-2">
          <Button
            busy={saving}
            icon={<Download size={14} />}
            onClick={async () => {
              setSaving(true)
              await download('deliveries.csv', params, 'bounces.csv').catch(complain)
              setSaving(false)
            }}
          >{t`CSV`}</Button>
          {admin &&
            (chosen.length > 0 ? (
              <Button look="solid" busy={ack.isPending} onClick={() => void finish({ ids: chosen.map((item) => item.id), done: !reopen })}>
                {reopen ? t`${chosen.length} wieder öffnen` : t`${chosen.length} als erledigt markieren`}
              </Button>
            ) : (
              <Confirm
                trigger={<Button>{t`Alle erledigen`}</Button>}
                title={t`Alle Bounces als erledigt markieren?`}
                text={t`Das betrifft alle offenen Bounces, auch die aus anderen Zeiträumen. Die Einträge bleiben erhalten.`}
                action={t`Alle erledigen`}
                onConfirm={() => finish({ all: true, done: true })}
              />
            ))}
        </div>
      </div>
      {list.isPending ? (
        <Loading />
      ) : list.items.length === 0 ? (
        <Empty title={open && !filtered ? t`Alles erledigt` : filtered ? t`Kein Bounce passt zu diesen Filtern` : t`Keine Bounces`}>
          {filtered ? t`Entferne einen Filter oder wähle einen längeren Zeitraum.` : t`Neue Bounces erscheinen hier sofort.`}
        </Empty>
      ) : (
        <>
          <Table
            fixed
            dense
            label={t`Bounces`}
            rows={list.items}
            columns={columns}
            id={(item) => String(item.id)}
            onOpen={(item) => setFilters({ m: String(item.message) })}
            {...(admin ? { selection: { ids, onChange: setIds } } : {})}
          />
          {list.hasNextPage && (
            <Button className="mt-6" busy={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>{t`Weitere laden`}</Button>
          )}
        </>
      )}
    </Section>
  )
}

export function Bounces() {
  const range = useRange()
  const summary = useApi<BounceSummary>('bounces/summary', { range })
  return (
    <Page title={t`Bounces`} actions={<RangePicker />}>
      <Loaded query={summary}>{(data) => <Summary data={data} />}</Loaded>
      <List />
    </Page>
  )
}
