import { useInfiniteQuery } from '@tanstack/react-query'
import { useState } from 'react'
import type { LogLine } from '@shared/types.ts'
import type { LogPage } from '@shared/views.ts'
import { get, useApi } from '../lib/api.ts'
import { dayTitle, timeSeconds } from '../lib/format.ts'
import { t } from '../lib/i18n.ts'
import { useFilters } from '../lib/search.ts'
import { Button, SearchField, Select, Switch } from '../ui/controls.tsx'
import { cx } from '../ui/cx.ts'
import { Empty, Loading, Page, Problem } from '../ui/layout.tsx'

const SERVICES: Record<string, string> = {
  postfix: 'Postfix',
  stalwart: 'Stalwart',
  dovecot: 'Dovecot',
  sogo: 'SOGo',
  netfilter: 'Fail2ban',
  acme: t`Zertifikate`,
  watchdog: 'Watchdog',
  autodiscover: 'Autodiscover',
  api: 'API',
  rspamd: 'Rspamd',
}

const LOUD = new Set(['err', 'error', 'crit', 'alert', 'emerg', '0', '1', '2', '3'])
const QUIET = new Set(['info', 'notice', 'debug', '5', '6', '7'])
const toneOf = (line: LogLine) =>
  LOUD.has(line.priority) && line.service !== 'netfilter' ? 'text-fail' : QUIET.has(line.priority) ? 'text-soft' : 'text-wait'

function Highlight({ text, find }: { text: string; find: string }) {
  if (!find) return text
  const at = text.toLowerCase().indexOf(find.toLowerCase())
  if (at < 0) return text
  return (
    <>
      {text.slice(0, at)}
      <mark className="rounded-[2px] bg-bright text-ground">{text.slice(at, at + find.length)}</mark>
      <Highlight text={text.slice(at + find.length)} find={find} />
    </>
  )
}

export function Logs() {
  const [search, setFilters] = useFilters()
  const [follow, setFollow] = useState(true)
  const { service, q = '', priority } = search
  const params = { service, q, priority }
  const services = useApi<LogPage>('logs', { limit: 1 })
  const logs = useInfiniteQuery({
    queryKey: ['logs', 'pages', params],
    queryFn: ({ pageParam, signal }) => get<LogPage>('logs', { ...params, cursor: pageParam }, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next,
    refetchInterval: (query) => (follow && (query.state.data?.pages.length ?? 0) <= 1 ? 5000 : false),
  })
  const lines = logs.data?.pages.flatMap((page) => page.items) ?? []
  const change = (patch: Parameters<typeof setFilters>[0]) => setFilters(patch, { replace: true })

  return (
    <Page title={t`Protokolle`}>
      <div className="mb-5 flex flex-wrap items-center gap-x-4 gap-y-2">
        <SearchField
          value={q}
          onChange={(value) => change({ q: value })}
          placeholder={t`Text, Adresse, IP oder Queue-ID`}
          className="w-full sm:w-[320px]"
        />
        <Select
          label={t`Dienst`}
          value={service ?? 'all'}
          onChange={(value) => change({ service: value === 'all' ? '' : value })}
          options={[
            { value: 'all', label: t`Alle Dienste` },
            ...(services.data?.services ?? []).map((row) => ({ value: row.service, label: SERVICES[row.service] ?? row.service })),
          ]}
        />
        <label className="flex items-center gap-2.5 text-sm text-soft">
          <Switch
            label={t`Nur Auffälliges`}
            checked={priority === 'problem'}
            onChange={(value) => change({ priority: value ? 'problem' : '' })}
          />
          {t`Nur Auffälliges`}
        </label>
        <label className="flex items-center gap-2.5 text-sm text-soft">
          <Switch label={t`Neue Zeilen nachladen`} checked={follow} onChange={setFollow} />
          {t`Neue Zeilen nachladen`}
        </label>
      </div>
      {logs.isPending ? (
        <Loading />
      ) : logs.error && lines.length === 0 ? (
        <Problem error={logs.error} retry={() => void logs.refetch()} />
      ) : lines.length === 0 ? (
        <Empty title={q || service || priority ? t`Keine Zeile passt zu diesen Filtern` : t`Noch keine Protokolle`}>
          {!(q || service || priority) &&
            t`Sobald dein Mailserver verbunden ist, liest Relais mit. Ob Protokolle gespeichert werden, legst du in den Einstellungen fest.`}
        </Empty>
      ) : (
        <>
          <ol className="font-mono text-xs leading-5" aria-label={t`Protokollzeilen, neueste zuerst`}>
            {lines.map((line, index) => {
              const before = lines[index - 1]
              const day = dayTitle(line.at)
              const fresh = !before || dayTitle(before.at) !== day
              return (
                <li key={line.id}>
                  {fresh && (
                    <div
                      className={cx('sticky top-0 z-10 bg-ground pb-2 font-sans text-sm font-medium max-lg:top-14', index > 0 && 'pt-6')}
                    >
                      {day}
                    </div>
                  )}
                  <div className="grid grid-cols-1 gap-x-5 border-b border-line/70 py-1 hover:bg-sheet md:grid-cols-[64px_176px_minmax(0,1fr)]">
                    <span className="text-faint">{timeSeconds(line.at)}</span>
                    <span className="truncate text-soft max-md:hidden" title={line.program}>
                      {line.program}
                    </span>
                    <span className={cx('min-w-0 break-words', toneOf(line))}>
                      {line.qid ? (
                        <>
                          <button
                            type="button"
                            className="text-ink underline decoration-edge underline-offset-4 hover:decoration-ink"
                            onClick={() => change({ q: line.qid! })}
                          >
                            <Highlight text={line.qid} find={q} />
                          </button>
                          <Highlight
                            text={line.message.startsWith(line.qid) ? line.message.slice(line.qid.length) : ` ${line.message}`}
                            find={q}
                          />
                        </>
                      ) : (
                        <Highlight text={line.message} find={q} />
                      )}
                    </span>
                  </div>
                </li>
              )
            })}
          </ol>
          {logs.hasNextPage && (
            <Button className="mt-6" busy={logs.isFetchingNextPage} onClick={() => void logs.fetchNextPage()}>{t`Ältere laden`}</Button>
          )}
        </>
      )}
    </Page>
  )
}
