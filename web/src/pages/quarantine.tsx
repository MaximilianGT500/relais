import { useMemo, useState } from 'react'
import type { ScanAction } from '@shared/status.ts'
import type { QuarantineEntry, QuarantineOverview } from '@shared/views.ts'
import { useAdmin } from '../app/session.tsx'
import { send, useApi, useSend } from '../lib/api.ts'
import { count, decimal, plural, stamp } from '../lib/format.ts'
import { t } from '../lib/i18n.ts'
import { useFilters } from '../lib/search.ts'
import { Button, SearchField } from '../ui/controls.tsx'
import { Empty, Loaded, Page } from '../ui/layout.tsx'
import { Confirm, complain, notify } from '../ui/overlay.tsx'
import { Table, type Column } from '../ui/table.tsx'
import { Stacked } from './parts.tsx'
import { ActionMark } from './rspamd.tsx'

type Action = 'release' | 'learnham' | 'learnspam' | 'delete'

const DONE: Record<Action, string> = {
  release: t`Zugestellt`,
  learnham: t`Zugestellt und als erwünscht gelernt`,
  learnspam: t`Als Spam gelernt`,
  delete: t`Gelöscht`,
}

const columns: Column<QuarantineEntry>[] = [
  {
    key: 'stacked',
    title: t`Nachricht`,
    className: 'md:hidden max-md:pr-0',
    render: (item) => (
      <Stacked
        side={stamp(item.at)}
        note={[t`${decimal(item.score)} Punkte`, item.virus && t`Schadsoftware`, item.subject || t`Ohne Betreff`]
          .filter(Boolean)
          .join(', ')}
      >
        {item.sender || t`Leerer Absender`}
      </Stacked>
    ),
  },
  {
    key: 'at',
    title: t`Zeit`,
    className: 'w-[122px] max-md:hidden',
    cell: 'num text-soft',
    render: (item) => stamp(item.at),
    sort: (item) => item.at,
  },
  {
    key: 'score',
    title: t`Bewertung`,
    align: 'right',
    className: 'w-[92px] max-md:hidden',
    render: (item) => decimal(item.score),
    sort: (item) => item.score,
  },
  {
    key: 'sender',
    title: t`Von`,
    className: 'w-[22%] max-md:hidden',
    render: (item) => item.sender || <span className="text-faint">{t`Leerer Absender`}</span>,
    sort: (item) => item.sender,
  },
  { key: 'rcpt', title: t`An`, className: 'w-[21%] max-md:hidden', render: (item) => item.rcpt, sort: (item) => item.rcpt },
  {
    key: 'subject',
    title: t`Betreff`,
    className: 'max-md:hidden max-xl:pr-0',
    render: (item) =>
      item.virus ? (
        <span className="text-fail">{t`Schadsoftware: ${item.subject}`}</span>
      ) : (
        item.subject || <span className="text-faint">{t`Ohne Betreff`}</span>
      ),
    sort: (item) => item.subject,
  },
  {
    key: 'action',
    title: t`Entscheidung`,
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
        notify(DONE[action], plural(picked.length, t`Nachricht`, t`Nachrichten`))
      },
      (error: Error) => complain(error),
    )

  if (data.at === null)
    return (
      <Empty title={t`Die Quarantäne ist noch nicht bekannt`}>{t`Verbinde Mailcow in den Einstellungen, dann erscheint sie hier.`}</Empty>
    )
  if (data.data.length === 0)
    return (
      <Empty
        title={t`Die Quarantäne ist leer`}
      >{t`Hier landen abgewiesene und als Spam markierte Nachrichten, wenn sie in Mailcow eingeschaltet ist.`}</Empty>
    )

  return (
    <>
      <div className="mb-5 flex flex-wrap items-center gap-2">
        <SearchField
          value={q ?? ''}
          onChange={(value) => setFilters({ q: value }, { replace: true })}
          placeholder={t`Adresse oder Betreff`}
          className="w-full sm:w-[300px]"
        />
        {picked.length > 0 && admin ? (
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <span className="num pr-2 text-sm text-soft">{t`${picked.length} gewählt`}</span>
            <Button busy={act.isPending} onClick={() => void run('release')}>{t`Zustellen`}</Button>
            <Button disabled={act.isPending} onClick={() => void run('learnham')}>{t`Kein Spam`}</Button>
            <Button disabled={act.isPending} onClick={() => void run('learnspam')}>{t`Als Spam lernen`}</Button>
            <Confirm
              trigger={<Button look="danger" disabled={act.isPending}>{t`Löschen`}</Button>}
              title={t`${plural(picked.length, t`Nachricht`, t`Nachrichten`)} löschen?`}
              text={t`Sie verschwinden endgültig aus der Quarantäne. Das lässt sich nicht rückgängig machen.`}
              action={t`Löschen`}
              onConfirm={() => run('delete')}
            />
          </div>
        ) : (
          <span className="num ml-auto text-sm text-faint">{plural(shown.length, t`Nachricht`, t`Nachrichten`)}</span>
        )}
      </div>
      {shown.length === 0 ? (
        <Empty title={t`Keine Nachricht passt zu dieser Suche`} />
      ) : (
        <>
          <Table
            fixed
            dense
            label={t`Quarantäne`}
            rows={shown.slice(0, limit)}
            columns={columns}
            id={(item) => String(item.id)}
            onOpen={(item) =>
              item.message
                ? setFilters({ m: String(item.message) })
                : notify(t`Keine Einzelheiten`, t`Diese Nachricht kam an, bevor Relais mitgelesen hat.`)
            }
            {...(admin ? { selection: { ids, onChange: setIds } } : {})}
          />
          {shown.length > limit && (
            <Button className="mt-6" onClick={() => setLimit(limit + 200)}>
              {t`${count(Math.min(200, shown.length - limit))} weitere zeigen`}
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
    <Page title={t`Quarantäne`}>
      <Loaded query={quarantine}>{(data) => <Content data={data} />}</Loaded>
    </Page>
  )
}
