import { Download, X } from 'lucide-react'
import { useState } from 'react'
import { PROVIDERS } from '@shared/providers.ts'
import { DIRECTIONS, STATUSES, type Direction, type Status } from '@shared/status.ts'
import type { DeliveryItem } from '@shared/types.ts'
import { download, usePages } from '../lib/api.ts'
import { plural } from '../lib/format.ts'
import { say, t } from '../lib/i18n.ts'
import { useFilters, useRange, type Search } from '../lib/search.ts'
import { useServer, useWays, wayOf } from '../lib/ways.ts'
import { Button, SearchField, Select, type Option } from '../ui/controls.tsx'
import { Empty, Loading, Page, Problem, RangePicker } from '../ui/layout.tsx'
import { complain } from '../ui/overlay.tsx'
import { Table } from '../ui/table.tsx'
import {
  delayColumn,
  providerColumn,
  rcptColumn,
  reasonTitle,
  senderColumn,
  stackedColumn,
  statusColumn,
  subjectColumn,
  timeColumn,
} from './parts.tsx'

const STATUS_OPTIONS: Option<string>[] = [
  { value: 'all', label: t`Jeder Status` },
  { value: 'delivered,relayed', label: t`Zugestellt` },
  { value: 'deferred,queued,held', label: t`Unterwegs` },
  { value: 'bounced,expired', label: t`Bounces` },
  { value: 'rejected,postponed', label: t`Abgewiesen und zurückgestellt` },
  { value: 'deleted,lost', label: t`Gelöscht oder unbekannt` },
]

const DIRECTION_OPTIONS: Option<string>[] = [
  { value: 'all', label: t`Jede Richtung` },
  { value: 'out,forward', label: t`Versand` },
  { value: 'in', label: t`Empfang` },
  { value: 'internal', label: t`Intern` },
  { value: 'system', label: t`Fehlerberichte` },
]

const PROVIDER_OPTIONS: Option<string>[] = [
  { value: 'all', label: t`Jeder Anbieter` },
  ...Object.entries(PROVIDERS).map(([value, label]) => ({ value, label: say(label) })),
]

function withCurrent(options: Option<string>[], value: string | undefined, label: (value: string) => string): Option<string>[] {
  return !value || options.some((option) => option.value === value) ? options : [...options, { value, label: label(value) }]
}

const names = (catalogue: Record<string, string | { title: string }>) => (value: string) =>
  value
    .split(',')
    .map((part) => {
      const entry = catalogue[part]
      return typeof entry === 'string' ? entry : (entry?.title ?? part)
    })
    .join(', ')

function Filter({
  field,
  options,
  label,
  search,
  onChange,
}: {
  field: 'status' | 'direction' | 'via' | 'provider'
  options: Option<string>[]
  label: string
  search: Search
  onChange: (patch: Search) => void
}) {
  return (
    <Select
      label={label}
      value={search[field] ?? 'all'}
      options={options}
      onChange={(value) => onChange({ [field]: value === 'all' ? '' : value })}
    />
  )
}

export function Messages() {
  const range = useRange()
  const [search, setFilters] = useFilters()
  const [saving, setSaving] = useState(false)
  const ways = useWays()
  const server = useServer()
  const { q, status, direction, provider, category, kind, via, complaint } = search
  const params = { range, q, status, direction, provider, category, kind, via, complaint }
  const list = usePages<DeliveryItem>('deliveries', params)
  const filtered = Boolean(q || status || direction || provider || category || kind || via || complaint)
  const change = (patch: Search) => setFilters(patch, { replace: true })
  const viaOptions: Option<string>[] = [
    { value: 'all', label: t`Jeder Weg` },
    { value: 'direct', label: t`Direkt vom Mailserver` },
    ...ways
      .filter((way) => way.id !== 'server')
      .flatMap((way) =>
        (server.configured ? [way.id, `${way.id}.app`, `${way.id}.server`] : [way.id]).map((value) => ({
          value,
          label: wayOf(ways, value).title,
        })),
      ),
  ]
  const reason = category
    ? (reasonTitle({ category, status: status?.startsWith('rejected') || direction === 'in' ? 'rejected' : 'bounced' }) ?? category)
    : null

  const save = async () => {
    setSaving(true)
    await download('deliveries.csv', params, 'zustellungen.csv').catch(complain)
    setSaving(false)
  }

  return (
    <Page
      title={t`Nachrichten`}
      actions={
        <>
          <Button busy={saving} icon={<Download size={14} />} onClick={() => void save()}>{t`CSV`}</Button>
          <RangePicker />
        </>
      }
    >
      <div className="mb-5 flex flex-wrap items-center gap-2">
        <SearchField
          value={q ?? ''}
          onChange={(value) => change({ q: value })}
          placeholder={t`Adresse, Betreff, ID, IP oder Serverantwort`}
          className="w-full sm:w-[340px]"
        />
        <Filter
          field="direction"
          label={t`Richtung`}
          search={search}
          onChange={change}
          options={withCurrent(DIRECTION_OPTIONS, direction, names(DIRECTIONS as Record<Direction, string>))}
        />
        <Filter
          field="status"
          label={t`Status`}
          search={search}
          onChange={change}
          options={withCurrent(STATUS_OPTIONS, status, names(STATUSES as Record<Status, { title: string }>))}
        />
        <Filter
          field="provider"
          label={t`Anbieter`}
          search={search}
          onChange={change}
          options={withCurrent(PROVIDER_OPTIONS, provider, (value) => value)}
        />
        <Filter
          field="via"
          label={t`Versandweg`}
          search={search}
          onChange={change}
          options={withCurrent(viaOptions, via, (value) => wayOf(ways, value).title)}
        />
        {reason && (
          <Button onClick={() => change({ category: '' })}>
            {reason}
            <X size={14} />
          </Button>
        )}
        {complaint && (
          <Button onClick={() => change({ complaint: '' })}>
            {t`Nur Beschwerden`}
            <X size={14} />
          </Button>
        )}
        {filtered && (
          <Button
            look="quiet"
            onClick={() => change({ q: '', status: '', direction: '', provider: '', category: '', kind: '', via: '', complaint: '' })}
          >{t`Zurücksetzen`}</Button>
        )}
        {list.total !== null && (
          <span className="num ml-auto text-sm text-faint">
            {list.total >= 10_000 ? t`Mehr als 10.000 Zustellungen` : plural(list.total, t`Zustellung`, t`Zustellungen`)}
          </span>
        )}
      </div>

      {list.isPending ? (
        <Loading />
      ) : list.error && list.items.length === 0 ? (
        <Problem error={list.error} retry={() => void list.refetch()} />
      ) : list.items.length === 0 ? (
        <Empty
          title={filtered ? t`Keine Nachricht passt zu diesen Filtern` : t`Noch keine Nachrichten`}
          action={
            filtered && (
              <Button
                onClick={() => change({ q: '', status: '', direction: '', provider: '', category: '', kind: '', via: '', complaint: '' })}
              >{t`Filter zurücksetzen`}</Button>
            )
          }
        >
          {filtered
            ? t`Wähle einen längeren Zeitraum oder entferne einen Filter.`
            : t`Sobald dein Mailserver oder ein Versanddienst etwas verarbeitet, erscheint es hier.`}
        </Empty>
      ) : (
        <div className={list.isPlaceholderData ? 'opacity-50 transition-opacity' : undefined}>
          <Table
            fixed
            dense
            label={t`Nachrichten`}
            rows={list.items}
            columns={[stackedColumn, statusColumn, timeColumn, senderColumn, rcptColumn, subjectColumn, providerColumn, delayColumn]}
            id={(item) => String(item.id)}
            onOpen={(item) => setFilters({ m: String(item.message) })}
          />
          {list.hasNextPage && (
            <Button className="mt-6" busy={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>{t`Weitere laden`}</Button>
          )}
        </div>
      )}
    </Page>
  )
}
