import { useMemo, useState } from 'react'
import type { QueueItem } from '@shared/types.ts'
import type { QueueOverview } from '@shared/views.ts'
import { useAdmin } from '../app/session.tsx'
import { TONES } from '../charts/base.tsx'
import { BarList } from '../charts/small.tsx'
import { send, useApi, useSend } from '../lib/api.ts'
import { ago, bytes, count, moment, plural, span } from '../lib/format.ts'
import { useFilters } from '../lib/search.ts'
import { Button, SearchField } from '../ui/controls.tsx'
import { Empty, Figure, Figures, Loaded, Page, Section } from '../ui/layout.tsx'
import { StatusMark } from '../ui/marks.tsx'
import { Confirm, complain, notify } from '../ui/overlay.tsx'
import { Table, type Column } from '../ui/table.tsx'
import { Stacked, Who, failureInfo, providerName } from './parts.tsx'

type Action = 'deliver' | 'hold' | 'unhold' | 'delete' | 'flush'

const DONE: Record<Action, string> = {
  deliver: 'Zustellung angestoßen',
  hold: 'Angehalten',
  unhold: 'Freigegeben',
  delete: 'Aus der Warteschlange gelöscht',
  flush: 'Alle Nachrichten werden erneut versucht',
}

const stateOf = (item: QueueItem) => (item.queue === 'hold' ? 'held' : item.queue === 'deferred' ? 'deferred' : 'queued')
const reasonOf = (item: QueueItem) => item.recipients.find((recipient) => recipient.category)?.category ?? null

const columns: Column<QueueItem>[] = [
  {
    key: 'stacked',
    title: 'Nachricht',
    className: 'md:hidden max-md:pr-0',
    render: (item) => {
      const category = reasonOf(item)
      return (
        <Stacked
          mark={<StatusMark status={stateOf(item)} label={false} />}
          side={span(Date.now() - item.at)}
          note={category ? failureInfo(category).title : item.queue === 'hold' ? 'Von Hand angehalten' : 'Erster Versuch steht an'}
        >
          {item.recipients[0]?.address ?? 'Unbekannt'}
        </Stacked>
      )
    },
  },
  {
    key: 'state',
    title: 'Status',
    className: 'w-[150px] max-md:hidden',
    render: (item) => <StatusMark status={stateOf(item)} className="flex" />,
  },
  {
    key: 'age',
    title: 'Wartet seit',
    className: 'w-[104px] max-md:hidden',
    cell: 'num text-soft',
    render: (item) => <span title={moment(item.at)}>{span(Date.now() - item.at)}</span>,
    sort: (item) => -item.at,
  },
  {
    key: 'sender',
    title: 'Von',
    className: 'w-[19%] max-lg:hidden',
    render: (item) => <Who value={item.sender} />,
    sort: (item) => item.sender,
  },
  {
    key: 'rcpt',
    title: 'An',
    className: 'w-[23%] max-md:hidden',
    render: (item) => (
      <>
        <Who value={item.recipients[0]?.address ?? null} empty="Unbekannt" />
        {item.recipients.length > 1 && <span className="text-faint"> und {item.recipients.length - 1} weitere</span>}
      </>
    ),
    sort: (item) => item.recipients[0]?.address ?? null,
  },
  {
    key: 'reason',
    title: 'Grund',
    className: 'max-md:hidden max-lg:pr-0',
    render: (item) => {
      const category = reasonOf(item)
      const reason = item.recipients.find((recipient) => recipient.reason)?.reason
      return category ? (
        <span title={reason ?? undefined}>{failureInfo(category).title}</span>
      ) : (
        <span className="text-faint">{item.queue === 'hold' ? 'Von Hand angehalten' : 'Erster Versuch steht an'}</span>
      )
    },
    sort: (item) => reasonOf(item),
  },
  {
    key: 'provider',
    title: 'Anbieter',
    className: 'w-[128px] max-xl:hidden',
    cell: 'text-soft',
    render: (item) => providerName(item.recipients[0]?.provider ?? 'other'),
  },
  {
    key: 'size',
    title: 'Größe',
    align: 'right',
    className: 'w-[76px] max-lg:hidden',
    cell: 'text-soft',
    render: (item) => bytes(item.size),
    sort: (item) => item.size,
  },
]

function Content({ data }: { data: QueueOverview }) {
  const admin = useAdmin()
  const [search, setFilters] = useFilters()
  const [ids, setIds] = useState(new Set<string>())
  const act = useSend((input: { action: Action; ids: string[] }) => send('POST', 'queue/action', input), ['queue', 'badges'])
  const items = data.data
  const { q, category } = search

  const shown = useMemo(() => {
    const text = q?.toLowerCase()
    return items.filter(
      (item) =>
        (!category || item.recipients.some((recipient) => recipient.category === category)) &&
        (!text ||
          item.id.toLowerCase().includes(text) ||
          item.sender.toLowerCase().includes(text) ||
          item.recipients.some(
            (recipient) => recipient.address.toLowerCase().includes(text) || recipient.reason?.toLowerCase().includes(text),
          )),
    )
  }, [items, q, category])

  const groups = useMemo(() => {
    const totals = new Map<string, number>()
    for (const item of items) {
      const key = reasonOf(item)
      if (key) totals.set(key, (totals.get(key) ?? 0) + 1)
    }
    return [...totals].sort((a, b) => b[1] - a[1])
  }, [items])

  const chosen = shown.filter((item) => ids.has(item.id))
  const run = (action: Action, list: string[]) =>
    act.mutateAsync({ action, ids: list }).then(
      () => {
        setIds(new Set())
        notify(DONE[action], action === 'flush' ? undefined : plural(list.length, 'Nachricht', 'Nachrichten'))
      },
      (error: Error) => complain(error),
    )
  const picked = chosen.map((item) => item.id)
  const held = items.filter((item) => item.queue === 'hold').length
  const oldest = Math.min(...items.map((item) => item.at))

  if (data.at === null)
    return <Empty title="Die Warteschlange ist noch nicht bekannt">Verbinde Mailcow in den Einstellungen, dann erscheint sie hier.</Empty>
  if (items.length === 0) return <Empty title="Die Warteschlange ist leer">Zuletzt abgefragt {ago(data.at)}</Empty>

  return (
    <>
      <Figures className="pb-10">
        <Figure label="Nachrichten" value={count(items.length)} note={`Stand ${ago(data.at)}`} />
        <Figure label="Empfänger" value={count(items.reduce((sum, item) => sum + item.recipients.length, 0))} />
        <Figure
          label="Älteste"
          value={span(Date.now() - oldest)}
          tone={Date.now() - oldest > 86_400_000 ? 'wait' : undefined}
          note={`Seit ${moment(oldest)}`}
        />
        <Figure label="Angehalten" value={count(held)} tone={held > 0 ? 'wait' : undefined} />
        <Figure label="Größe" value={bytes(items.reduce((sum, item) => sum + item.size, 0))} />
      </Figures>

      {groups.length > 0 && (
        <Section
          title="Worauf gewartet wird"
          actions={
            category && (
              <Button look="quiet" onClick={() => setFilters({ category: '' }, { replace: true })}>
                Alle zeigen
              </Button>
            )
          }
        >
          <div className="grid gap-x-12 gap-y-6 lg:grid-cols-2">
            <BarList
              label="Gründe in der Warteschlange"
              active={category ?? null}
              onPick={(key) => setFilters({ category: category === key ? '' : key }, { replace: true })}
              items={groups.map(([key, value]) => ({ key, label: failureInfo(key).title, value, tone: TONES.wait }))}
            />
            <div className="max-w-prose">
              <p className="text-soft">{failureInfo(category ?? groups[0]![0]).cause}</p>
              <ul className="mt-4 grid gap-1.5">
                {failureInfo(category ?? groups[0]![0]).advice.map((line) => (
                  <li key={line} className="grid grid-cols-[12px_1fr] gap-2">
                    <span aria-hidden="true" className="mt-2.5 h-px w-2 bg-soft" />
                    {line}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </Section>
      )}

      <Section
        title="Wartende Nachrichten"
        note={shown.length < items.length ? `${count(shown.length)} von ${count(items.length)}` : undefined}
      >
        <div className="mb-5 flex flex-wrap items-center gap-2">
          <SearchField
            value={q ?? ''}
            onChange={(value) => setFilters({ q: value }, { replace: true })}
            placeholder="Adresse, Grund oder Queue-ID"
            className="w-full sm:w-[300px]"
          />
          {admin && (
            <div className="ml-auto flex flex-wrap gap-2">
              {picked.length > 0 ? (
                <>
                  <span className="num self-center pr-2 text-sm text-soft">{picked.length} gewählt</span>
                  <Button busy={act.isPending} onClick={() => void run('deliver', picked)}>
                    Jetzt zustellen
                  </Button>
                  {chosen.some((item) => item.queue !== 'hold') && (
                    <Button disabled={act.isPending} onClick={() => void run('hold', picked)}>
                      Anhalten
                    </Button>
                  )}
                  {chosen.some((item) => item.queue === 'hold') && (
                    <Button disabled={act.isPending} onClick={() => void run('unhold', picked)}>
                      Freigeben
                    </Button>
                  )}
                  <Confirm
                    trigger={
                      <Button look="danger" disabled={act.isPending}>
                        Löschen
                      </Button>
                    }
                    title={`${plural(picked.length, 'Nachricht', 'Nachrichten')} löschen?`}
                    text="Sie werden nicht zugestellt, und die Absender bekommen keine Benachrichtigung. Das lässt sich nicht rückgängig machen."
                    action="Löschen"
                    onConfirm={() => run('delete', picked)}
                  />
                </>
              ) : (
                <Button busy={act.isPending} onClick={() => void run('flush', [])}>
                  Alle erneut versuchen
                </Button>
              )}
            </div>
          )}
        </div>
        {shown.length === 0 ? (
          <Empty title="Keine Nachricht passt zu dieser Suche" />
        ) : (
          <Table
            fixed
            dense
            label="Warteschlange"
            rows={shown}
            columns={columns}
            id={(item) => item.id}
            onOpen={(item) =>
              item.message
                ? setFilters({ m: String(item.message) })
                : notify('Keine Einzelheiten', 'Diese Nachricht kam an, bevor Relais mitgelesen hat.')
            }
            {...(admin ? { selection: { ids, onChange: setIds } } : {})}
          />
        )}
      </Section>
    </>
  )
}

export function Queue() {
  const queue = useApi<QueueOverview>('queue', {}, { every: 15_000 })
  return (
    <Page title="Warteschlange">
      <Loaded query={queue}>{(data) => <Content data={data} />}</Loaded>
    </Page>
  )
}
