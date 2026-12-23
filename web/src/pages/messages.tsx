import { Download, X } from 'lucide-react'
import { useState } from 'react'
import { PROVIDERS } from '@shared/providers.ts'
import { DIRECTIONS, STATUSES, type Direction, type Status } from '@shared/status.ts'
import type { DeliveryItem } from '@shared/types.ts'
import { download, usePages } from '../lib/api.ts'
import { count } from '../lib/format.ts'
import { useFilters, useRange, type Search } from '../lib/search.ts'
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
  { value: 'all', label: 'Jeder Status' },
  { value: 'delivered,relayed', label: 'Zugestellt' },
  { value: 'deferred,queued,held', label: 'Unterwegs' },
  { value: 'bounced,expired', label: 'Bounces' },
  { value: 'rejected,postponed', label: 'Abgewiesen und zurückgestellt' },
  { value: 'deleted,lost', label: 'Gelöscht oder unbekannt' },
]

const DIRECTION_OPTIONS: Option<string>[] = [
  { value: 'all', label: 'Jede Richtung' },
  { value: 'out,forward', label: 'Versand' },
  { value: 'in', label: 'Empfang' },
  { value: 'internal', label: 'Intern' },
  { value: 'system', label: 'Fehlerberichte' },
]

const VIA_OPTIONS: Option<string>[] = [
  { value: 'all', label: 'Jeder Weg' },
  { value: 'mailcow', label: 'Über Mailcow' },
  { value: 'ses', label: 'Über Amazon SES' },
]

const PROVIDER_OPTIONS: Option<string>[] = [
  { value: 'all', label: 'Jeder Anbieter' },
  ...Object.entries(PROVIDERS).map(([value, label]) => ({ value, label })),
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
  const { q, status, direction, provider, category, kind, via, complaint } = search
  const params = { range, q, status, direction, provider, category, kind, via, complaint }
  const list = usePages<DeliveryItem>('deliveries', params)
  const filtered = Boolean(q || status || direction || provider || category || kind || via || complaint)
  const change = (patch: Search) => setFilters(patch, { replace: true })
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
      title="Nachrichten"
      actions={
        <>
          <Button busy={saving} icon={<Download size={14} />} onClick={() => void save()}>
            CSV
          </Button>
          <RangePicker />
        </>
      }
    >
      <div className="mb-5 flex flex-wrap items-center gap-2">
        <SearchField
          value={q ?? ''}
          onChange={(value) => change({ q: value })}
          placeholder="Adresse, Betreff, ID, IP oder Serverantwort"
          className="w-full sm:w-[340px]"
        />
        <Filter
          field="direction"
          label="Richtung"
          search={search}
          onChange={change}
          options={withCurrent(DIRECTION_OPTIONS, direction, names(DIRECTIONS as Record<Direction, string>))}
        />
        <Filter
          field="status"
          label="Status"
          search={search}
          onChange={change}
          options={withCurrent(STATUS_OPTIONS, status, names(STATUSES as Record<Status, { title: string }>))}
        />
        <Filter
          field="provider"
          label="Anbieter"
          search={search}
          onChange={change}
          options={withCurrent(PROVIDER_OPTIONS, provider, (value) => value)}
        />
        <Filter field="via" label="Versandweg" search={search} onChange={change} options={VIA_OPTIONS} />
        {reason && (
          <Button onClick={() => change({ category: '' })}>
            {reason}
            <X size={14} />
          </Button>
        )}
        {complaint && (
          <Button onClick={() => change({ complaint: '' })}>
            Nur Beschwerden
            <X size={14} />
          </Button>
        )}
        {filtered && (
          <Button
            look="quiet"
            onClick={() => change({ q: '', status: '', direction: '', provider: '', category: '', kind: '', via: '', complaint: '' })}
          >
            Zurücksetzen
          </Button>
        )}
        {list.total !== null && (
          <span className="num ml-auto text-sm text-faint">{list.total >= 10_000 ? 'über 10.000' : count(list.total)} Zustellungen</span>
        )}
      </div>

      {list.isPending ? (
        <Loading />
      ) : list.error && list.items.length === 0 ? (
        <Problem error={list.error} retry={() => void list.refetch()} />
      ) : list.items.length === 0 ? (
        <Empty
          title={filtered ? 'Keine Nachricht passt zu diesen Filtern' : 'Noch keine Nachrichten'}
          action={
            filtered && (
              <Button
                onClick={() => change({ q: '', status: '', direction: '', provider: '', category: '', kind: '', via: '', complaint: '' })}
              >
                Filter zurücksetzen
              </Button>
            )
          }
        >
          {filtered
            ? 'Wähle einen längeren Zeitraum oder entferne einen Filter.'
            : 'Sobald Postfix oder Amazon SES etwas verarbeitet, erscheint es hier.'}
        </Empty>
      ) : (
        <div className={list.isPlaceholderData ? 'opacity-50 transition-opacity' : undefined}>
          <Table
            fixed
            dense
            label="Nachrichten"
            rows={list.items}
            columns={[stackedColumn, statusColumn, timeColumn, senderColumn, rcptColumn, subjectColumn, providerColumn, delayColumn]}
            id={(item) => String(item.id)}
            onOpen={(item) => setFilters({ m: String(item.message) })}
          />
          {list.hasNextPage && (
            <Button className="mt-6" busy={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
              Weitere laden
            </Button>
          )}
        </div>
      )}
    </Page>
  )
}
