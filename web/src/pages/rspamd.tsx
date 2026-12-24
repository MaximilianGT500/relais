import { X } from 'lucide-react'
import { useMemo, useState } from 'react'
import { ACTIONS, ACTION_ORDER, type ScanAction } from '@shared/status.ts'
import type { ScanItem } from '@shared/types.ts'
import type { Offender, RspamdOverview, SymbolRow } from '@shared/views.ts'
import { TONES } from '../charts/base.tsx'
import { ColumnChart } from '../charts/columns.tsx'
import { LineChart } from '../charts/lines.tsx'
import { Histogram } from '../charts/small.tsx'
import { useApi, usePages } from '../lib/api.ts'
import { bytes, count, decimal, percent, plural, short, signed, span, stamp } from '../lib/format.ts'
import { say, t } from '../lib/i18n.ts'
import { useFilters, useRange } from '../lib/search.ts'
import { Button, SearchField, Select } from '../ui/controls.tsx'
import { Columns, Empty, Facts, Figure, Figures, Loaded, Loading, Page, RangePicker, Raw, Section, Tabs } from '../ui/layout.tsx'
import { Table, type Column } from '../ui/table.tsx'
import { Stacked, Who, actionTitle, scoreText } from './parts.tsx'

export const ACTION_TONES: Record<ScanAction, string> = {
  'no action': TONES.ok,
  greylist: TONES.taken,
  'add header': TONES.wait,
  'rewrite subject': TONES.wait,
  'soft reject': TONES.delayed,
  reject: TONES.fail,
}

const SERIES = [
  { key: 'no action', label: t`Sauber`, color: ACTION_TONES['no action'] },
  { key: 'greylist', label: t`Greylisting`, color: ACTION_TONES.greylist },
  { key: 'add header', label: t`Markiert`, color: ACTION_TONES['add header'] },
  { key: 'reject', label: t`Abgewiesen`, color: ACTION_TONES.reject },
]

const LIMIT_NAMES: Record<string, string> = {
  greylist: t`Greylisting`,
  'add header': t`Spam`,
  'rewrite subject': t`Betreff`,
  reject: t`Abweisen`,
}

export function ActionMark({ action }: { action: ScanAction }) {
  return (
    <span className="inline-flex items-center gap-2 whitespace-nowrap">
      <span aria-hidden="true" className="size-2 rounded-[2px]" style={{ background: ACTION_TONES[action] }} />
      {say(actionTitle(action))}
    </span>
  )
}

const symbolColumns: Column<SymbolRow>[] = [
  {
    key: 'symbol',
    title: t`Symbol`,
    className: 'w-[46%]',
    render: (row) => (
      <span className="block min-w-0">
        <span className="block truncate">{row.symbol}</span>
        {row.description && <span className="block truncate text-xs text-faint">{row.description}</span>}
      </span>
    ),
    sort: (row) => row.symbol,
  },
  { key: 'count', title: t`Treffer`, align: 'right', render: (row) => count(row.count), sort: (row) => row.count },
  {
    key: 'average',
    title: t`Schnitt`,
    align: 'right',
    className: 'max-sm:hidden',
    render: (row) => signed(row.score / row.count, 2),
    sort: (row) => row.score / row.count,
  },
  {
    key: 'score',
    title: t`Summe`,
    align: 'right',
    className: 'max-md:hidden',
    render: (row) => signed(row.score, 0),
    sort: (row) => row.score,
  },
  {
    key: 'spam',
    title: t`Bei Spam`,
    align: 'right',
    render: (row) => percent(row.spam / row.count, 0),
    sort: (row) => row.spam / row.count,
  },
]

const offenderColumns = (title: string): Column<Offender>[] => [
  { key: 'key', title, className: 'w-[56%]', render: (row) => <span title={row.key}>{row.key}</span> },
  { key: 'count', title: t`Spam`, align: 'right', render: (row) => count(row.count) },
  { key: 'score', title: t`Schnitt`, align: 'right', render: (row) => decimal(row.score) },
]

function Symbols({ rows }: { rows: SymbolRow[] }) {
  const [, setFilters] = useFilters()
  const [text, setText] = useState('')
  const [all, setAll] = useState(false)
  const found = useMemo(
    () =>
      rows.filter((row) => !text || `${row.symbol} ${row.description ?? ''} ${row.group ?? ''}`.toLowerCase().includes(text.toLowerCase())),
    [rows, text],
  )
  return (
    <Section
      title={t`Symbole`}
      note={plural(found.length, t`Regel hat ausgelöst`, t`Regeln haben ausgelöst`)}
      actions={<SearchField value={text} onChange={setText} placeholder={t`Symbol suchen`} className="w-52" />}
    >
      {found.length === 0 ? (
        <Empty title={t`Kein Symbol passt zu dieser Suche`} />
      ) : (
        <>
          <Table
            fixed
            dense
            label={t`Symbole`}
            rows={all ? found : found.slice(0, 15)}
            columns={symbolColumns}
            id={(row) => row.symbol}
            onOpen={(row) => setFilters({ view: 'history', symbol: row.symbol })}
          />
          {found.length > 15 && (
            <Button look="quiet" className="mt-3 -ml-3" onClick={() => setAll(!all)}>
              {all ? t`Weniger zeigen` : t`Alle ${found.length} zeigen`}
            </Button>
          )}
        </>
      )}
    </Section>
  )
}

function Analysis({ data }: { data: RspamdOverview }) {
  const [, setFilters] = useFilters()
  const total = data.actions.reduce((sum, row) => sum + row.count, 0)
  const outbound = data.actions.reduce((sum, row) => sum + row.outbound, 0)
  const inbound = total - outbound
  const spam = data.actions
    .filter((row) => ['reject', 'add header', 'rewrite subject'].includes(row.action))
    .reduce((sum, row) => sum + row.count - row.outbound, 0)
  const rejected = data.actions.find((row) => row.action === 'reject')?.count ?? 0
  const duration = data.actions.reduce((sum, row) => sum + row.duration, 0)
  const stat = data.stat?.data
  const limits = (stat?.thresholds ?? []).map((entry) => ({ value: entry.value, label: LIMIT_NAMES[entry.action] ?? entry.action }))
  const errors = data.errors?.data ?? []
  const steps = (stat?.thresholds ?? []).toSorted((a, b) => b.value - a.value)
  const toneOf = (score: number) => ACTION_TONES[(steps.find((step) => score >= step.value)?.action ?? 'no action') as ScanAction]

  if (total === 0 && !stat)
    return <Empty title={t`Noch keine Prüfungen`}>{t`Verbinde Rspamd in den Einstellungen oder wähle einen längeren Zeitraum.`}</Empty>

  return (
    <>
      <Figures className="pt-7 pb-10">
        <Figure label={t`Geprüft`} value={count(total)} note={t`${count(inbound)} von außen, ${count(outbound)} von eigenen Postfächern`} />
        <Figure
          label={t`Spam-Anteil`}
          value={percent(inbound ? spam / inbound : null)}
          note={t`${plural(spam, t`Nachricht`, t`Nachrichten`)} von außen`}
        />
        <Figure label={t`Abgewiesen`} value={count(rejected)} note={t`Gar nicht erst angenommen`} />
        <Figure label={t`Prüfdauer`} value={total ? span((duration / total) * 1000) : '–'} note={t`Im Schnitt je Nachricht`} />
        {stat && <Figure label={t`Gelernt`} value={count(stat.learned)} note={t`Nachrichten seit dem Start`} />}
      </Figures>

      <Columns>
        <Section title={t`Entscheidungen`}>
          <ColumnChart
            points={data.series}
            bounds={data.range}
            series={SERIES}
            label={t`Entscheidungen von Rspamd im Zeitverlauf`}
            height={220}
          />
        </Section>
        <Section title={t`Bewertungen`} note={t`Nachrichten von außen`}>
          <div className="pt-11">
            <Histogram
              buckets={data.scores}
              limits={limits.filter((limit) => limit.label !== 'Greylisting')}
              toneOf={toneOf}
              label={t`Verteilung der Bewertungen`}
              height={220}
            />
          </div>
        </Section>
      </Columns>

      <Columns className="xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <Symbols rows={data.symbols} />
        <div className="min-w-0">
          <Section title={t`Absender mit dem meisten Spam`}>
            {data.senders.length === 0 ? (
              <p className="text-sm text-faint">{t`Keine`}</p>
            ) : (
              <Table
                fixed
                dense
                label={t`Absender mit dem meisten Spam`}
                rows={data.senders}
                columns={offenderColumns(t`Domain`)}
                id={(row) => row.key}
                onOpen={(row) => setFilters({ view: 'history', q: row.key })}
              />
            )}
          </Section>
          <Section title={t`Adressen mit dem meisten Spam`}>
            {data.networks.length === 0 ? (
              <p className="text-sm text-faint">{t`Keine`}</p>
            ) : (
              <Table
                fixed
                dense
                label={t`Adressen mit dem meisten Spam`}
                rows={data.networks}
                columns={offenderColumns('IP')}
                id={(row) => row.key}
                onOpen={(row) => setFilters({ view: 'history', q: row.key })}
              />
            )}
          </Section>
        </div>
      </Columns>

      <Columns>
        <Section title={t`Prüfdauer im Verlauf`}>
          {data.scanTime.length < 2 ? (
            <p className="text-sm text-faint">{t`Dafür fehlen noch Messwerte.`}</p>
          ) : (
            <LineChart points={data.scanTime} bounds={data.range} label={t`Prüfdauer`} format={(value) => span(value * 1000)} left={64} />
          )}
        </Section>
        <Section title={t`Dienst`}>
          {stat ? (
            <Facts
              items={[
                [t`Version`, stat.version || t`unbekannt`],
                [t`Läuft seit`, span(stat.uptime * 1000)],
                [
                  t`Grenzwerte`,
                  stat.thresholds.map((entry) => t`${LIMIT_NAMES[entry.action] ?? entry.action} ab ${entry.value}`).join(', ') ||
                    t`unbekannt`,
                ],
                [
                  'Bayes',
                  stat.bayes
                    .map((entry) => `${entry.symbol === 'BAYES_SPAM' ? t`Spam` : t`Kein Spam`} ${short(entry.revision)}`)
                    .join(', ') || t`nicht trainiert`,
                ],
                [t`Fuzzy-Speicher`, stat.fuzzy.map((entry) => `${entry.name} ${short(entry.count)}`).join(', ') || t`keiner`],
                [t`Speicher`, bytes(stat.bytes)],
                [t`Verbindung`, data.direct ? t`Direkt zum Controller` : t`Über die Mailcow-API`],
              ]}
            />
          ) : (
            <p className="text-sm text-faint">{t`Keine Angaben. Hinterlege das Rspamd-Passwort in den Einstellungen.`}</p>
          )}
        </Section>
      </Columns>

      {errors.length > 0 && (
        <Section title={t`Fehlermeldungen`} note={count(errors.length)}>
          <ul className="grid gap-3">
            {errors.slice(0, 20).map((error, index) => (
              <li key={index} className="grid grid-cols-1 gap-x-6 text-sm sm:grid-cols-[122px_minmax(0,1fr)]">
                <span className="num text-faint">{stamp(error.at)}</span>
                <Raw>
                  {error.module}: {error.message}
                </Raw>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </>
  )
}

const scanColumns: Column<ScanItem>[] = [
  {
    key: 'stacked',
    title: t`Prüfung`,
    className: 'md:hidden max-md:pr-0',
    render: (row) => (
      <Stacked side={stamp(row.at)} note={t`${actionTitle(row.action)}, Bewertung ${scoreText(row.score)}`}>
        {row.sender ?? t`Leerer Absender`}
      </Stacked>
    ),
  },
  { key: 'action', title: t`Entscheidung`, className: 'w-[166px] max-md:hidden', render: (row) => <ActionMark action={row.action} /> },
  { key: 'score', title: t`Bewertung`, align: 'right', className: 'w-[86px] max-md:hidden', render: (row) => scoreText(row.score) },
  { key: 'at', title: t`Zeit`, className: 'w-[122px] max-md:hidden', cell: 'num text-soft', render: (row) => stamp(row.at) },
  {
    key: 'sender',
    title: t`Von`,
    className: 'w-[21%] max-lg:w-auto max-lg:pr-0 max-md:hidden',
    render: (row) => <Who value={row.sender} />,
  },
  { key: 'rcpt', title: t`An`, className: 'w-[19%] max-lg:hidden', render: (row) => <Who value={row.rcpt} empty="–" /> },
  {
    key: 'subject',
    title: t`Betreff`,
    className: 'max-lg:hidden max-xl:pr-0',
    render: (row) => row.subject ?? <span className="text-faint">{t`Ohne Betreff`}</span>,
  },
  {
    key: 'duration',
    title: t`Dauer`,
    align: 'right',
    className: 'w-[72px] max-xl:hidden',
    cell: 'text-soft',
    render: (row) => (row.duration === null ? '–' : span(row.duration * 1000)),
  },
]

function History() {
  const range = useRange()
  const [search, setFilters] = useFilters()
  const { q, action, symbol, outbound } = search
  const list = usePages<ScanItem>('scans', { range, q, action, symbol, outbound })
  const change = (patch: Parameters<typeof setFilters>[0]) => setFilters(patch, { replace: true })
  return (
    <div className="pt-6">
      <div className="mb-5 flex flex-wrap items-center gap-2">
        <SearchField
          value={q ?? ''}
          onChange={(value) => change({ q: value })}
          placeholder={t`Adresse, Betreff, IP oder Message-ID`}
          className="w-full sm:w-[320px]"
        />
        <Select
          label={t`Entscheidung`}
          value={action ?? 'all'}
          onChange={(value) => change({ action: value === 'all' ? '' : value })}
          options={[
            { value: 'all', label: t`Jede Entscheidung` },
            ...ACTION_ORDER.map((value) => ({ value, label: say(ACTIONS[value].title) })),
          ]}
        />
        <Select
          label={t`Herkunft`}
          value={outbound ?? 'all'}
          onChange={(value) => change({ outbound: value === 'all' ? '' : value })}
          options={[
            { value: 'all', label: t`Jede Herkunft` },
            { value: '0', label: t`Von außen` },
            { value: '1', label: t`Von eigenen Postfächern` },
          ]}
        />
        {symbol && (
          <Button onClick={() => change({ symbol: '' })}>
            {symbol}
            <X size={14} />
          </Button>
        )}
        {list.total !== null && (
          <span className="num ml-auto text-sm text-faint">
            {list.total >= 10_000 ? t`Mehr als 10.000 Prüfungen` : plural(list.total, t`Prüfung|einer`, t`Prüfungen`)}
          </span>
        )}
      </div>
      {list.isPending ? (
        <Loading />
      ) : list.items.length === 0 ? (
        <Empty title={t`Keine Prüfung passt zu diesen Filtern`}>{t`Wähle einen längeren Zeitraum oder entferne einen Filter.`}</Empty>
      ) : (
        <>
          <Table
            fixed
            dense
            label={t`Prüfverlauf`}
            rows={list.items}
            columns={scanColumns}
            id={(row) => String(row.id)}
            onOpen={(row) => setFilters({ s: String(row.id) })}
          />
          {list.hasNextPage && (
            <Button className="mt-6" busy={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>{t`Weitere laden`}</Button>
          )}
        </>
      )}
    </div>
  )
}

export function Rspamd() {
  const range = useRange()
  const [search, setFilters] = useFilters()
  const view = search.view === 'history' ? 'history' : 'analysis'
  const overview = useApi<RspamdOverview>('rspamd', { range }, { enabled: view === 'analysis' })
  return (
    <Page title="Rspamd" actions={<RangePicker />}>
      <Tabs
        value={view}
        onChange={(next) => setFilters({ view: next === 'history' ? 'history' : '', q: '', action: '', symbol: '', outbound: '' })}
        tabs={[
          { value: 'analysis', label: t`Auswertung` },
          { value: 'history', label: t`Prüfverlauf` },
        ]}
      />
      {view === 'history' ? <History /> : <Loaded query={overview}>{(data) => <Analysis data={data} />}</Loaded>}
    </Page>
  )
}
