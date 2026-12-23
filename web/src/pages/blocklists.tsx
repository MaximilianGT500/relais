import { ExternalLink, RefreshCw } from 'lucide-react'
import { Link } from '@tanstack/react-router'
import type { ListingHistory, ListingResult } from '@shared/types.ts'
import type { BlocklistOverview } from '@shared/views.ts'
import { useAdmin } from '../app/session.tsx'
import { send, useApi, useSend } from '../lib/api.ts'
import { agoLong, moment, plural, span } from '../lib/format.ts'
import { Button, Tip } from '../ui/controls.tsx'
import { cx } from '../ui/cx.ts'
import { Empty, Loaded, Page, Section } from '../ui/layout.tsx'
import { CheckMark } from '../ui/marks.tsx'
import { complain, notify } from '../ui/overlay.tsx'
import { Table, type Column } from '../ui/table.tsx'

const CELL: Record<ListingResult['state'], { mark: 'ok' | 'fail' | 'info' | 'unknown'; text: string }> = {
  clean: { mark: 'ok', text: 'Nicht gelistet' },
  listed: { mark: 'fail', text: 'Gelistet' },
  refused: { mark: 'unknown', text: 'Die Liste beantwortet Anfragen von diesem DNS-Server nicht' },
  error: { mark: 'unknown', text: 'Keine Antwort' },
}

const historyColumns = (titles: Map<string, string>): Column<ListingHistory>[] => [
  {
    key: 'state',
    title: 'Stand',
    className: 'w-[132px]',
    render: (row) => (
      <span className={cx('flex items-center gap-2.5', row.clearedAt !== null && 'text-soft')}>
        {row.clearedAt === null ? <CheckMark state="fail" /> : <CheckMark state="ok" />}
        {row.clearedAt === null ? 'Gelistet' : 'Ausgetragen'}
      </span>
    ),
  },
  { key: 'target', title: 'Adresse', render: (row) => row.target },
  { key: 'list', title: 'Liste', render: (row) => titles.get(row.list) ?? row.list },
  { key: 'reason', title: 'Begründung', className: 'max-lg:hidden', cell: 'text-soft', render: (row) => row.reason ?? row.code },
  { key: 'first', title: 'Entdeckt', align: 'right', className: 'max-md:hidden', cell: 'text-soft', render: (row) => moment(row.firstAt) },
  { key: 'length', title: 'Dauer', align: 'right', cell: 'text-soft', render: (row) => span((row.clearedAt ?? Date.now()) - row.firstAt) },
]

function Content({ data }: { data: BlocklistOverview }) {
  if (!data.report)
    return (
      <Empty title="Noch keine Prüfung">
        Trage Hostname und IP-Adressen in den Einstellungen unter „DNS und Blocklisten“ ein oder verbinde Mailcow.
      </Empty>
    )
  const { targets, at } = data.report
  const lists = new Map<string, string>()
  for (const target of targets) for (const result of target.results) if (!lists.has(result.list)) lists.set(result.list, result.title)
  const hits = targets.flatMap((target) =>
    target.results.filter((result) => result.state === 'listed').map((result) => ({ target: target.target, ...result })),
  )
  const refused = targets.some((target) => target.results.some((result) => result.state === 'refused'))
  const silent = [...lists.keys()].filter((list) =>
    targets.every((target) =>
      target.results.every((result) => result.list !== list || result.state === 'refused' || result.state === 'error'),
    ),
  )
  const headline =
    hits.length === 1
      ? 'Ein Eintrag gefunden.'
      : hits.length > 1
        ? `${hits.length} Einträge gefunden.`
        : silent.length === lists.size
          ? 'Keine Liste hat geantwortet.'
          : 'Auf keiner Liste.'
  const addresses = targets.filter((target) => target.kind === 'ip')
  const names = targets.filter((target) => target.kind === 'domain')

  const Grid = ({ title, rows }: { title: string; rows: typeof targets }) => {
    const own = [...lists].filter(([list]) => rows.some((target) => target.results.some((result) => result.list === list)))
    return (
      <Section title={title}>
        <div className="relative -mx-4 overflow-x-auto px-4 lg:mx-0 lg:px-0">
          <table className="text-sm" aria-label={title}>
            <thead>
              <tr>
                <th scope="col" className="border-b border-line pr-8 pb-2 text-left font-normal text-faint">
                  Liste
                </th>
                {rows.map((target) => (
                  <th
                    key={target.target}
                    scope="col"
                    className="num border-b border-line px-5 pb-2 text-center font-normal whitespace-nowrap text-soft"
                  >
                    {target.target}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {own.map(([list, name]) => (
                <tr key={list}>
                  <th scope="row" className="border-b border-line py-2 pr-8 text-left font-normal whitespace-nowrap">
                    {name}
                  </th>
                  {rows.map((target) => {
                    const result = target.results.find((entry) => entry.list === list)
                    const cell = result ? CELL[result.state] : null
                    return (
                      <td key={target.target} className="border-b border-line px-5 text-center">
                        {cell && result ? (
                          <Tip text={`${cell.text}${result.reason ? `: ${result.reason}` : ''}`}>
                            <span className="inline-flex p-1.5">
                              <CheckMark state={cell.mark} />
                            </span>
                          </Tip>
                        ) : (
                          <span className="text-faint">–</span>
                        )}
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
    )
  }

  return (
    <>
      <div className="max-w-4xl pb-10">
        <p className="text-lead font-medium tracking-[-0.03em]">{headline}</p>
        <p className="mt-3 text-soft">
          {plural(targets.length, 'Adresse', 'Adressen')} gegen {plural(lists.size, 'Liste', 'Listen')} geprüft, zuletzt {agoLong(at)}.
          {silent.length > 0 && silent.length < lists.size && ` Ohne Antwort: ${silent.map((list) => lists.get(list)).join(', ')}.`}
        </p>
        {hits.length > 0 && (
          <ul className="mt-6">
            {hits.map((hit) => (
              <li key={`${hit.target}-${hit.list}`} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 border-t border-line py-3">
                <span className="flex items-baseline gap-2.5 font-medium">
                  <CheckMark state="fail" className="relative top-px" />
                  {hit.title}
                </span>
                <span className="num text-soft">{hit.target}</span>
                {hit.reason && <span className="text-sm text-faint">{hit.reason}</span>}
                {hit.url && (
                  <a
                    href={hit.url}
                    target="_blank"
                    rel="noreferrer"
                    className="ml-auto inline-flex items-center gap-1.5 text-sm underline underline-offset-4 hover:text-white"
                  >
                    Eintrag prüfen und austragen
                    <ExternalLink size={13} />
                  </a>
                )}
              </li>
            ))}
          </ul>
        )}
        {refused && !data.key && (
          <p className="mt-6 max-w-prose text-sm text-soft">
            Spamhaus beantwortet Anfragen über öffentliche DNS-Server nicht. Mit einem kostenlosen DQS-Schlüssel klappt es. Du trägst ihn in
            den{' '}
            <Link to="/einstellungen" search={{ section: 'checks' } as never} className="underline underline-offset-4 hover:text-ink">
              Einstellungen
            </Link>{' '}
            ein.
          </p>
        )}
      </div>
      <div className="grid gap-x-12 xl:grid-cols-2">
        {addresses.length > 0 && <Grid title="IP-Adressen" rows={addresses} />}
        {names.length > 0 && <Grid title="Domains" rows={names} />}
      </div>
      {data.history.length > 0 && (
        <Section title="Verlauf">
          <Table
            label="Verlauf der Einträge"
            dense
            rows={data.history}
            columns={historyColumns(lists)}
            id={(row) => `${row.target}-${row.list}-${row.firstAt}`}
          />
        </Section>
      )}
    </>
  )
}

export function Blocklists() {
  const admin = useAdmin()
  const lists = useApi<BlocklistOverview>('blocklists')
  const check = useSend(() => send('POST', 'blocklists/check'), ['blocklists', 'badges'])
  return (
    <Page
      title="Blocklisten"
      actions={
        admin && (
          <Button
            icon={<RefreshCw size={13} />}
            busy={check.isPending}
            onClick={() => check.mutate(undefined, { onSuccess: () => notify('Alle Listen geprüft'), onError: complain })}
          >
            Neu prüfen
          </Button>
        )
      }
    >
      <Loaded query={lists}>{(data) => <Content data={data} />}</Loaded>
    </Page>
  )
}
