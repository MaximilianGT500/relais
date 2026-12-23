import { useMemo, useState } from 'react'
import type { ScanAction } from '@shared/status.ts'
import type { QuarantineEntry, QuarantineOverview } from '@shared/views.ts'
import { useAdmin } from '../app/session.tsx'
import { send, useApi, useSend } from '../lib/api.ts'
import { count, decimal, plural, stamp } from '../lib/format.ts'
import { useFilters } from '../lib/search.ts'
import { Button, SearchField } from '../ui/controls.tsx'
import { Empty, Loaded, Page } from '../ui/layout.tsx'
import { Confirm, complain, notify } from '../ui/overlay.tsx'
import { Table, type Column } from '../ui/table.tsx'
import { Stacked } from './parts.tsx'
import { ActionMark } from './rspamd.tsx'

type Action = 'release' | 'learnham' | 'learnspam' | 'delete'

const DONE: Record<Action, string> = {
  release: 'Zugestellt',
  learnham: 'Zugestellt und als erwünscht gelernt',
  learnspam: 'Als Spam gelernt',
  delete: 'Gelöscht',
}

const columns: Column<QuarantineEntry>[] = [
  {
    key: 'stacked',
    title: 'Nachricht',
    className: 'md:hidden max-md:pr-0',
    render: (item) => (
      <Stacked
        side={stamp(item.at)}
        note={`${decimal(item.score)} Punkte, ${item.virus ? 'Schadsoftware: ' : ''}${item.subject || 'Ohne Betreff'}`}
      >
        {item.sender || 'Leerer Absender'}
      </Stacked>
    ),
  },
  {
    key: 'at',
    title: 'Zeit',
    className: 'w-[122px] max-md:hidden',
    cell: 'num text-soft',
    render: (item) => stamp(item.at),
    sort: (item) => item.at,
  },
  {
    key: 'score',
    title: 'Bewertung',
    align: 'right',
    className: 'w-[92px] max-md:hidden',
    render: (item) => decimal(item.score),
    sort: (item) => item.score,
  },
  {
    key: 'sender',
    title: 'Von',
    className: 'w-[22%] max-md:hidden',
    render: (item) => item.sender || <span className="text-faint">Leerer Absender</span>,
    sort: (item) => item.sender,
  },
  { key: 'rcpt', title: 'An', className: 'w-[21%] max-md:hidden', render: (item) => item.rcpt, sort: (item) => item.rcpt },
  {
    key: 'subject',
    title: 'Betreff',
    className: 'max-md:hidden max-xl:pr-0',
    render: (item) =>
      item.virus ? (
        <span className="text-fail">Schadsoftware: {item.subject}</span>
      ) : (
        item.subject || <span className="text-faint">Ohne Betreff</span>
      ),
    sort: (item) => item.subject,
  },
  {
    key: 'action',
    title: 'Entscheidung',
    className: 'w-[166px] max-xl:hidden',
    cell: 'text-soft',
    render: (item) => <ActionMark action={item.action as ScanAction} />,
  },
]

function Content({ data }: { data: QuarantineOverview }) {
  const admin = useAdmin()
  const [search, setFilters] = useFilters()
  const [ids, setIds] = useState(new Set<string>())
  const [limit, setLimit] = useState(100)
  const act = useSend((input: { action: Action; ids: number[] }) => send('POST', 'quarantine/action', input), ['quarantine', 'badges'])
  const { q } = search
  const shown = useMemo(() => {
    const text = q?.toLowerCase()
    return text
      ? data.data.filter((item) => `${item.sender} ${item.rcpt} ${item.subject} ${item.qid}`.toLowerCase().includes(text))
      : data.data
  }, [data.data, q])
  const picked = shown.filter((item) => ids.has(String(item.id))).map((item) => item.id)
  const run = (action: Action) =>
    act.mutateAsync({ action, ids: picked }).then(
      () => {
        setIds(new Set())
        notify(DONE[action], plural(picked.length, 'Nachricht', 'Nachrichten'))
      },
      (error: Error) => complain(error),
    )

  if (data.at === null)
    return <Empty title="Die Quarantäne ist noch nicht bekannt">Verbinde Mailcow in den Einstellungen, dann erscheint sie hier.</Empty>
  if (data.data.length === 0)
    return (
      <Empty title="Die Quarantäne ist leer">
        Hier landen abgewiesene und als Spam markierte Nachrichten, wenn sie in Mailcow eingeschaltet ist.
      </Empty>
    )

  return (
    <>
      <div className="mb-5 flex flex-wrap items-center gap-2">
        <SearchField
          value={q ?? ''}
          onChange={(value) => setFilters({ q: value }, { replace: true })}
          placeholder="Adresse oder Betreff"
          className="w-full sm:w-[300px]"
        />
        {picked.length > 0 && admin ? (
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <span className="num pr-2 text-sm text-soft">{picked.length} gewählt</span>
            <Button busy={act.isPending} onClick={() => void run('release')}>
              Zustellen
            </Button>
            <Button disabled={act.isPending} onClick={() => void run('learnham')}>
              Kein Spam
            </Button>
            <Button disabled={act.isPending} onClick={() => void run('learnspam')}>
              Als Spam lernen
            </Button>
            <Confirm
              trigger={
                <Button look="danger" disabled={act.isPending}>
                  Löschen
                </Button>
              }
              title={`${plural(picked.length, 'Nachricht', 'Nachrichten')} löschen?`}
              text="Sie verschwinden endgültig aus der Quarantäne. Das lässt sich nicht rückgängig machen."
              action="Löschen"
              onConfirm={() => run('delete')}
            />
          </div>
        ) : (
          <span className="num ml-auto text-sm text-faint">{plural(shown.length, 'Nachricht', 'Nachrichten')}</span>
        )}
      </div>
      {shown.length === 0 ? (
        <Empty title="Keine Nachricht passt zu dieser Suche" />
      ) : (
        <>
          <Table
            fixed
            dense
            label="Quarantäne"
            rows={shown.slice(0, limit)}
            columns={columns}
            id={(item) => String(item.id)}
            onOpen={(item) =>
              item.message
                ? setFilters({ m: String(item.message) })
                : notify('Keine Einzelheiten', 'Diese Nachricht kam an, bevor Relais mitgelesen hat.')
            }
            {...(admin ? { selection: { ids, onChange: setIds } } : {})}
          />
          {shown.length > limit && (
            <Button className="mt-6" onClick={() => setLimit(limit + 200)}>
              {count(Math.min(200, shown.length - limit))} weitere zeigen
            </Button>
          )}
        </>
      )}
    </>
  )
}

export function Quarantine() {
  const quarantine = useApi<QuarantineOverview>('quarantine')
  return (
    <Page title="Quarantäne">
      <Loaded query={quarantine}>{(data) => <Content data={data} />}</Loaded>
    </Page>
  )
}
