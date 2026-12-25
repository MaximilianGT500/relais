import { ExternalLink, RefreshCw } from 'lucide-react'
import { Link } from '@tanstack/react-router'
import type { ListingHistory, ListingResult } from '@shared/types.ts'
import type { BlocklistOverview } from '@shared/views.ts'
import { useAdmin } from '../app/session.tsx'
import { send, useApi, useSend } from '../lib/api.ts'
import { agoLong, moment, plural, span } from '../lib/format.ts'
import { rich, say, t } from '../lib/i18n.ts'
import { Button, Tip } from '../ui/controls.tsx'
import { cx } from '../ui/cx.ts'
import { Empty, Loaded, Page, Section } from '../ui/layout.tsx'
import { CheckMark } from '../ui/marks.tsx'
import { complain, notify } from '../ui/overlay.tsx'
import { Table, type Column } from '../ui/table.tsx'

const CELL: Record<ListingResult['state'], { mark: 'ok' | 'fail' | 'info' | 'unknown'; text: string }> = {
  clean: { mark: 'ok', text: t`Nicht gelistet` },
  listed: { mark: 'fail', text: t`Gelistet` },
  refused: { mark: 'unknown', text: t`Die Liste beantwortet Anfragen von diesem DNS-Server nicht` },
  error: { mark: 'unknown', text: t`Keine Antwort` },
}

const historyColumns = (titles: Map<string, string>): Column<ListingHistory>[] => [
  {
    key: 'state',
    title: t`Stand`,
    className: 'w-[132px]',
    render: (row) => (
      <span className={cx('flex items-center gap-2.5', row.clearedAt !== null && 'text-soft')}>
        {row.clearedAt === null ? <CheckMark state="fail" /> : <CheckMark state="ok" />}
        {row.clearedAt === null ? t`Gelistet` : t`Ausgetragen`}
      </span>
    ),
  },
  { key: 'target', title: t`Adresse`, render: (row) => row.target },
  { key: 'list', title: t`Liste`, render: (row) => titles.get(row.list) ?? row.list },
  { key: 'reason', title: t`Begründung`, className: 'max-lg:hidden', cell: 'text-soft', render: (row) => say(row.reason ?? row.code) },
  { key: 'first', title: t`Entdeckt`, align: 'right', className: 'max-md:hidden', cell: 'text-soft', render: (row) => moment(row.firstAt) },
  { key: 'length', title: t`Dauer`, align: 'right', cell: 'text-soft', render: (row) => span((row.clearedAt ?? Date.now()) - row.firstAt) },
]

function Content({ data }: { data: BlocklistOverview }) {
  if (!data.report)
    return (
      <Empty
        title={t`Noch keine Prüfung`}
      >{t`Trage Hostname und IP-Adressen in den Einstellungen unter „DNS und Blocklisten“ ein oder verbinde deinen Mailserver.`}</Empty>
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
      ? t`Ein Eintrag gefunden.`
      : hits.length > 1
        ? t`${hits.length} Einträge gefunden.`
        : silent.length === lists.size
          ? t`Keine Liste hat geantwortet.`
          : t`Auf keiner Liste.`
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
                <th scope="col" className="border-b border-line pr-8 pb-2 text-left font-normal text-faint">{t`Liste`}</th>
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
                          <Tip text={`${cell.text}${result.reason ? `: ${say(result.reason)}` : ''}`}>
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
          {t`Relais prüft ${plural(targets.length, t`Adresse`, t`Adressen`)} gegen ${plural(lists.size, t`Liste`, t`Listen`)}, zuletzt ${agoLong(at)}.`}
          {silent.length > 0 && silent.length < lists.size && t` Ohne Antwort: ${silent.map((list) => lists.get(list)).join(', ')}.`}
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
                {hit.reason && <span className="text-sm text-faint">{say(hit.reason)}</span>}
                {hit.url && (
                  <a
                    href={hit.url}
                    target="_blank"
                    rel="noreferrer"
                    className="ml-auto inline-flex items-center gap-1.5 text-sm underline underline-offset-4 hover:text-bright"
                  >
                    {t`Eintrag prüfen und austragen`}
                    <ExternalLink size={13} />
                  </a>
                )}
              </li>
            ))}
          </ul>
        )}
        {refused && !data.key && (
          <p className="mt-6 max-w-prose text-sm text-soft">
            {rich(
              t`Spamhaus beantwortet Anfragen über öffentliche DNS-Server nicht. Mit einem kostenlosen DQS-Schlüssel klappt es. Du trägst ihn in den <0>Einstellungen</0> ein.`,
              [
                <Link
                  to="/einstellungen"
                  search={{ section: 'checks' } as never}
                  className="underline underline-offset-4 hover:text-ink"
                />,
              ],
            )}
          </p>
        )}
      </div>
      <div className="grid grid-cols-1 gap-x-12 min-[90rem]:grid-cols-2">
        {addresses.length > 0 && <Grid title={t`IP-Adressen`} rows={addresses} />}
        {names.length > 0 && <Grid title={t`Domains`} rows={names} />}
      </div>
      {data.history.length > 0 && (
        <Section title={t`Verlauf`}>
          <Table
            label={t`Verlauf der Einträge`}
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
      title={t`Blocklisten`}
      actions={
        admin && (
          <Button
            icon={<RefreshCw size={13} />}
            busy={check.isPending}
            onClick={() => check.mutate(undefined, { onSuccess: () => notify(t`Alle Listen geprüft`), onError: complain })}
          >{t`Neu prüfen`}</Button>
        )
      }
    >
      <Loaded query={lists}>{(data) => <Content data={data} />}</Loaded>
    </Page>
  )
}
