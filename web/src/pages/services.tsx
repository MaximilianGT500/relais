import { ChevronRight, RefreshCw } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { judge } from '@shared/roundtrips.ts'
import type { Text } from '@shared/speech.ts'
import type { ContainerInfo, RoundtripWatch } from '@shared/types.ts'
import type { LoginFailures, LoginGroup, ProbeEntry, ServiceOverview } from '@shared/views.ts'
import { useAdmin } from '../app/session.tsx'
import { TONES } from '../charts/base.tsx'
import { ColumnChart } from '../charts/columns.tsx'
import { LineChart } from '../charts/lines.tsx'
import { Meter, UptimeStrip } from '../charts/small.tsx'
import { send, useApi, useSend } from '../lib/api.ts'
import { ahead, bytes, count, date, DAY, duration, list, percent, plural, span, stamp } from '../lib/format.ts'
import { say, t } from '../lib/i18n.ts'
import { useFilters, useGo, useRange } from '../lib/search.ts'
import { useServer } from '../lib/ways.ts'
import { Button, Tip } from '../ui/controls.tsx'
import { cx } from '../ui/cx.ts'
import { Columns, Empty, Facts, Loaded, Page, RangePicker, Section, Tabs } from '../ui/layout.tsx'
import { CheckMark, Dot } from '../ui/marks.tsx'
import { Confirm, complain, notify } from '../ui/overlay.tsx'
import { Table, type Column } from '../ui/table.tsx'
import { runText } from './settings/roundtrips.tsx'

function CertificateNote({ probe }: { probe: ProbeEntry }) {
  if (!probe.tls) return <span className="text-faint">{t`Ohne Zertifikat`}</span>
  const { certificate, protocol } = probe.tls
  const left = certificate.validTo - Date.now()
  const tone = certificate.problem || left < 7 * DAY ? 'text-fail' : left < 21 * DAY ? 'text-wait' : 'text-soft'
  return (
    <Tip
      text={
        <>
          {t`${certificate.subject}, ausgestellt von ${certificate.issuer}`}
          <br />
          {t`Gültig bis ${date(certificate.validTo)}, ${protocol}`}
          {certificate.problem && (
            <>
              <br />
              {certificate.problem}
            </>
          )}
        </>
      }
    >
      <span className={tone}>
        {certificate.problem
          ? t`Zertifikat ungültig`
          : left < 0
            ? t`Zertifikat abgelaufen`
            : t`Zertifikat noch ${plural(Math.floor(left / DAY), t`Tag|einer`, t`Tage`)}`}
      </span>
    </Tip>
  )
}

function Probes({ data }: { data: ServiceOverview }) {
  const admin = useAdmin()
  const drop = useSend((id: string) => send('POST', 'services/drop', { id }), ['services', 'badges'])
  const [watched, idle] = [data.probes.filter((probe) => probe.offered !== false), data.probes.filter((probe) => probe.offered === false)]
  return (
    <>
      <ul>
        {watched.map((probe) => (
          <li
            key={probe.id}
            className="grid grid-cols-1 items-center gap-x-8 gap-y-2 border-b border-line py-3 text-sm md:grid-cols-[190px_minmax(0,1fr)_76px_84px_170px]"
          >
            <div className="flex items-baseline gap-2.5">
              <Dot inline tone={probe.ok ? 'ok' : 'fail'} />
              <span className="min-w-0">
                <span className="font-medium">{say(probe.title)}</span>
                <span className="num block truncate text-xs text-faint">
                  {probe.host}:{probe.port}
                </span>
              </span>
            </div>
            <div className="min-w-0">
              <UptimeStrip
                slots={probe.strip}
                since={data.since}
                slotLength={data.slot}
                label={t`Erreichbarkeit von ${probe.title} in den letzten 24 Stunden`}
              />
              {!probe.ok && (
                <p className="mt-1 flex flex-wrap gap-x-3 text-xs">
                  {probe.error && <span className="text-fail">{say(probe.error)}</span>}
                  {admin && (
                    <Confirm
                      trigger={
                        <button
                          type="button"
                          className="text-soft underline underline-offset-4 hover:text-ink"
                        >{t`Nicht mehr überwachen`}</button>
                      }
                      title={t`${probe.title} nicht mehr überwachen?`}
                      text={t`Richtig, wenn dein Server den Dienst nicht mehr anbietet. Der Alarm schließt sich dann. Antwortet Port ${probe.port} wieder, überwacht Relais ihn von selbst.`}
                      action={t`Nicht mehr überwachen`}
                      onConfirm={() =>
                        drop.mutateAsync(probe.id).then(() => notify(t`Wird nicht mehr überwacht`, say(probe.title)), complain)
                      }
                    />
                  )}
                </p>
              )}
            </div>
            <div className="flex gap-x-6 md:contents">
              <span className="num text-soft md:text-right">{probe.latency === null ? '–' : span(Math.round(probe.latency))}</span>
              <Tip text={t`Erreichbar in den letzten 30 Tagen`}>
                <span className="num text-soft md:text-right">{percent(probe.uptime, 2)}</span>
              </Tip>
              <span className="md:text-right">
                <CertificateNote probe={probe} />
              </span>
            </div>
          </li>
        ))}
      </ul>
      {idle.length > 0 && (
        <div className="max-w-prose pt-4 text-sm">
          <p>{t`Nicht überwacht: ${list(idle.map((probe) => `${say(probe.title)} (${probe.port})`))}`}</p>
          <p className="mt-0.5 text-faint">{t`Dort antwortet nichts, deshalb gelten diese Dienste als nicht angeboten. Sobald sich das ändert, überwacht Relais sie von selbst.`}</p>
        </div>
      )}
    </>
  )
}

function Usage({ label, share, note }: { label: string; share: number | null; note: ReactNode }) {
  return (
    <div>
      <div className="mb-1.5 flex items-baseline justify-between text-sm">
        <span>{label}</span>
        <span className="num font-medium">{percent(share, 0)}</span>
      </div>
      <Meter share={share ?? 0} label={label} />
      <div className="mt-1.5 text-xs text-faint">{note}</div>
    </div>
  )
}

function Host({ data }: { data: ServiceOverview }) {
  const host = data.host?.data
  if (!host) return <p className="text-sm text-faint">{t`Dein Mailserver hat noch keine Angaben geliefert.`}</p>
  return (
    <>
      <div className="grid grid-cols-1 gap-x-10 gap-y-6 sm:grid-cols-3">
        <Usage
          label={t`Prozessor`}
          share={host.cpu === null ? null : host.cpu / 100}
          note={host.cores ? plural(host.cores, t`Kern`, t`Kerne`) : t`Anzahl der Kerne unbekannt`}
        />
        <Usage
          label={t`Arbeitsspeicher`}
          share={host.memory === null ? null : host.memory / 100}
          note={host.memoryTotal ? t`${bytes(host.memoryTotal)} eingebaut` : t`Größe unbekannt`}
        />
        <Usage
          label={t`Speicherplatz`}
          share={host.disk ? host.disk.percent / 100 : null}
          note={host.disk ? t`${bytes(host.disk.used)} von ${bytes(host.disk.total)}` : t`Unbekannt`}
        />
      </div>
      <Facts
        className="mt-7"
        items={[
          ['Mailcow', host.version ?? t`Unbekannt`],
          [t`Läuft seit`, host.uptime === null ? t`Unbekannt` : span(host.uptime * 1000)],
          [t`Architektur`, host.architecture ?? t`Unbekannt`],
        ]}
      />
    </>
  )
}

function Containers({ items }: { items: ContainerInfo[] }) {
  const sorted = items.toSorted((a, b) => Number(a.state === 'running') - Number(b.state === 'running') || a.name.localeCompare(b.name))
  return (
    <ul className="grid grid-cols-1 gap-x-10 sm:grid-cols-2 xl:grid-cols-3">
      {sorted.map((container) => {
        const up = container.state === 'running'
        return (
          <li key={container.name} className="flex items-baseline gap-2.5 border-b border-line py-2 text-sm">
            <Dot inline tone={up ? 'ok' : 'fail'} />
            <Tip text={container.image}>
              <span className={cx('truncate', !up && 'text-fail')}>{container.name.replace(/-mailcow$/, '')}</span>
            </Tip>
            <span className="num ml-auto text-xs whitespace-nowrap text-faint">
              {up ? (container.startedAt ? span(Date.now() - container.startedAt) : t`läuft`) : t`gestoppt`}
            </span>
          </li>
        )
      })}
    </ul>
  )
}

function remaining(text: string): string {
  const parts = /(\d+)h (\d+)m (\d+)s/.exec(text)
  if (parts) return span((Number(parts[1]) * 3600 + Number(parts[2]) * 60 + Number(parts[3])) * 1000)
  const until = Date.parse(text)
  return Number.isNaN(until) ? text : span(Math.max(0, until - Date.now()))
}

function Bans({ data }: { data: ServiceOverview }) {
  const admin = useAdmin()
  const bans = data.bans?.data
  const unban = useSend((network: string) => send('POST', 'services/unban', { network }), ['services'])
  if (!bans) return <p className="text-sm text-faint">{t`Dein Mailserver hat noch keine Angaben geliefert.`}</p>
  return (
    <>
      {bans.maxAttempts !== null && (
        <p className="mb-3 text-sm text-soft">{t`Gesperrt wird nach ${bans.maxAttempts} Fehlversuchen für ${bans.banTime ? duration(bans.banTime * 1000) : t`unbekannte Zeit`}.`}</p>
      )}
      {bans.active.length === 0 ? (
        <p className="text-sm text-faint">{t`Gerade ist niemand gesperrt.`}</p>
      ) : (
        <ul>
          {bans.active.map((ban) => (
            <li key={ban.network} className="flex min-h-10 items-center gap-4 border-b border-line py-1.5 text-sm">
              <span className="num">{ban.network}</span>
              <span className="num ml-auto text-faint">{ban.leaving ? t`wird aufgehoben` : t`noch ${remaining(ban.until)}`}</span>
              {admin && !ban.leaving && (
                <Confirm
                  trigger={<Button look="quiet" className="h-7 px-2">{t`Aufheben`}</Button>}
                  title={t`Sperre für ${ban.network} aufheben?`}
                  text={t`Die Adresse darf sich danach wieder verbinden. Nach weiteren Fehlversuchen wird sie erneut gesperrt.`}
                  action={t`Sperre aufheben`}
                  onConfirm={() => unban.mutateAsync(ban.network).then(() => notify(t`Sperre aufgehoben`, ban.network), complain)}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {bans.permanent.length > 0 && (
        <p className="mt-4 text-sm text-soft">
          {t`Dauerhaft gesperrt:`} <span className="num">{bans.permanent.join(', ')}</span>
        </p>
      )}
    </>
  )
}

const passed = (value: string | null) => (value === null ? 'unknown' : value === 'pass' ? 'ok' : 'fail')
const RUN_TONES = { good: TONES.open, bad: TONES.fail, slow: TONES.wait, open: TONES.blank }
const SHOWN = 48

function RunStrip({ item }: { item: RoundtripWatch }) {
  const runs = item.runs.slice(0, SHOWN).toReversed()
  return (
    <div role="img" aria-label={t`Die letzten Testnachrichten von ${item.name}`} className="flex h-6 w-full gap-px">
      {Array.from({ length: SHOWN - runs.length }, (_, index) => (
        <span key={`none ${index}`} className="h-full min-w-0 flex-1 rounded-[1px]" style={{ background: TONES.grid }} />
      ))}
      {runs.map((run) => {
        const verdict = judge(run, { seconds: item.seconds, direct: true })
        return (
          <Tip
            key={run.at}
            text={
              <>
                <span className="text-faint">{stamp(run.at)}</span>
                <br />
                {runText(run, item.seconds).text}
                {run.lateMs !== null && (
                  <>
                    <br />
                    {t`Kam nach ${duration(run.lateMs)} doch noch an`}
                  </>
                )}
              </>
            }
          >
            <span
              className="h-full min-w-0 flex-1 rounded-[1px] hover:brightness-150"
              style={{ background: RUN_TONES[run.ok && (verdict === 'bad' || run.spam) ? 'slow' : verdict] }}
            />
          </Tip>
        )
      })}
    </div>
  )
}

function RoundtripDetail({ item }: { item: RoundtripWatch }) {
  const admin = useAdmin()
  const run = useSend(() => send<{ message: Text }>('POST', `roundtrips/${item.id}/run`), ['services', 'routes'])
  const runs = item.runs.toSorted((a, b) => a.at - b.at)
  const last = runs.at(-1)
  const good = runs.filter((entry) => entry.ok && entry.deliverMs !== null)
  const troubled = item.runs.filter((entry) => !entry.ok || entry.spam || entry.lateMs !== null).slice(0, 6)
  return (
    <div className="pt-1 pb-6 md:pl-[22px]">
      <div className="mb-5 flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
        <span className="break-words text-soft">
          {t`${item.from} an ${item.to}, alle ${plural(item.minutes, t`Minute`, t`Minuten`)}`}
          {item.route && t`, wacht über ${item.route}`}
        </span>
        {last &&
          (['spf', 'dkim', 'dmarc'] as const).map((key) => (
            <span key={key} className="flex items-center gap-2 text-soft">
              <CheckMark state={passed(last[key])} />
              {key.toUpperCase()}
            </span>
          ))}
        {admin && item.enabled && (
          <Button
            className="ml-auto"
            busy={run.isPending || item.running}
            onClick={() => run.mutate(undefined, { onSuccess: ({ message }) => notify(item.name, say(message)), onError: complain })}
          >{t`Jetzt testen`}</Button>
        )}
      </div>
      {good.length > 1 && (
        <LineChart
          points={good.map((entry) => ({ ts: entry.at, value: entry.deliverMs! }))}
          bounds={{ from: runs[0]!.at, to: Math.max(last!.at, runs[0]!.at + 1), step: 60_000 }}
          label={t`Laufzeit`}
          format={span}
          left={60}
        />
      )}
      {troubled.length > 0 && (
        <ul className="mt-5 grid gap-1.5 text-sm">
          {troubled.map((entry) => (
            <li key={entry.at} className="grid grid-cols-1 gap-x-6 sm:grid-cols-[150px_minmax(0,1fr)]">
              <span className="num text-faint">{stamp(entry.at)}</span>
              <span className="min-w-0 break-words">
                {entry.error ? say(entry.error) : runText(entry, item.seconds).text}
                {entry.control === false && (
                  <span className="text-soft"> {t`Auch die Gegenprobe kam nicht an, es liegt also am Ziel.`}</span>
                )}
                {entry.lateMs !== null && <span className="text-soft"> {t`Kam nach ${duration(entry.lateMs)} doch noch an.`}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function Roundtrips({ items }: { items: RoundtripWatch[] }) {
  const admin = useAdmin()
  const go = useGo()
  const [open, setOpen] = useState<number | null>(null)
  if (items.length === 0)
    return (
      <div className="max-w-prose">
        <p className="text-soft">{t`Relais kann regelmäßig Testnachrichten verschicken und messen, wann sie ankommen und ob SPF, DKIM und DMARC bestehen.`}</p>
        {admin && (
          <Button className="mt-4" onClick={() => go('/einstellungen', { section: 'roundtrip' })}>{t`Testnachricht einrichten`}</Button>
        )}
      </div>
    )
  return (
    <ul>
      {items.map((item) => {
        const last = item.runs[0]
        const result = last ? runText(last, item.seconds) : null
        const shown = open === item.id
        return (
          <li key={item.id} className="border-b border-line">
            <button
              type="button"
              aria-expanded={shown}
              onClick={() => setOpen(shown ? null : item.id)}
              className="grid w-full grid-cols-1 items-center gap-x-8 gap-y-2 py-3 text-left text-sm md:grid-cols-[190px_minmax(0,1fr)_394px]"
            >
              <span className="flex min-w-0 items-center gap-2">
                <ChevronRight size={14} className={cx('shrink-0 text-faint transition-transform duration-150', shown && 'rotate-90')} />
                <span className="truncate font-medium">{item.name}</span>
              </span>
              <RunStrip item={item} />
              <span className="flex min-w-0 items-center gap-2.5 md:justify-end">
                {!item.enabled ? (
                  <span className="text-faint">{t`Ausgeschaltet`}</span>
                ) : result ? (
                  <>
                    <CheckMark state={result.state} />
                    <span className={cx('truncate', result.state === 'fail' && 'text-fail')}>{result.text}</span>
                  </>
                ) : (
                  <span className="text-faint">{t`Die erste Testnachricht ist noch unterwegs.`}</span>
                )}
              </span>
            </button>
            {shown && <RoundtripDetail item={item} />}
          </li>
        )
      })}
    </ul>
  )
}

function Server({ data }: { data: ServiceOverview }) {
  const server = useServer()
  const admin = useAdmin()
  const go = useGo()
  return (
    <div className="pt-6">
      <Section title={t`Erreichbarkeit`} note={t`Letzte 24 Stunden`} className="border-t-0 pt-0">
        {data.probes.length === 0 ? (
          <Empty
            title={t`Noch nichts geprüft`}
          >{t`Trage in den Einstellungen unter „DNS und Blocklisten“ den Hostnamen deines Mailservers ein.`}</Empty>
        ) : (
          <Probes data={data} />
        )}
      </Section>
      <Section
        title={t`Testnachrichten`}
        note={data.roundtrips.length > 0 ? t`Die letzten ${SHOWN} je Zeile` : undefined}
        actions={
          admin &&
          data.roundtrips.length > 0 && (
            <Button look="quiet" onClick={() => go('/einstellungen', { section: 'roundtrip' })}>{t`Verwalten`}</Button>
          )
        }
      >
        <Roundtrips items={data.roundtrips} />
      </Section>
      <Columns>
        {server.can('host') && (
          <Section title={t`Auslastung`}>
            <Host data={data} />
          </Section>
        )}
        <Section title={t`Gesperrte Adressen`}>
          <Bans data={data} />
        </Section>
      </Columns>
      {server.can('containers') && (
        <Section
          title={t`Container`}
          note={data.containers ? plural(data.containers.data.length, t`Container|einer`, t`Container`) : undefined}
        >
          {data.containers ? (
            <Containers items={data.containers.data} />
          ) : (
            <p className="text-sm text-faint">{t`Dein Mailserver hat noch keine Angaben geliefert.`}</p>
          )}
        </Section>
      )}
    </div>
  )
}

const groupColumns = (title: string, spread: string): Column<LoginGroup>[] => [
  { key: 'key', title, className: 'w-[44%]', render: (row) => <span className="num">{row.key}</span> },
  { key: 'count', title: t`Versuche`, align: 'right', render: (row) => count(row.count) },
  { key: 'spread', title: spread, align: 'right', className: 'max-sm:pr-0', cell: 'text-soft', render: (row) => count(row.spread) },
  { key: 'last', title: t`Zuletzt`, align: 'right', className: 'max-sm:hidden', cell: 'text-soft', render: (row) => stamp(row.lastAt) },
]

function Logins() {
  const range = useRange()
  const go = useGo()
  const logins = useApi<LoginFailures>('logins', { range })
  return (
    <Loaded query={logins}>
      {(data) =>
        data.total === 0 ? (
          <Empty title={t`Keine falschen Anmeldungen`}>{t`In diesem Zeitraum hat sich niemand vertippt oder herumprobiert.`}</Empty>
        ) : (
          <div className="pt-6">
            <Section title={t`Falsche Anmeldungen`} note={count(data.total)} className="border-t-0 pt-0">
              <ColumnChart
                points={data.series}
                bounds={data.range}
                series={[{ key: 'failed', label: t`Falsche Anmeldungen`, color: TONES.fail }]}
                label={t`Falsche Anmeldungen im Zeitverlauf`}
                legend={false}
                height={180}
              />
            </Section>
            <Columns>
              <Section title={t`Woher`}>
                <Table
                  fixed
                  dense
                  label={t`Adressen mit falschen Anmeldungen`}
                  rows={data.addresses}
                  columns={groupColumns('IP', t`Postfächer`)}
                  id={(row) => row.key}
                  onOpen={(row) => go('/protokolle', { q: row.key })}
                />
              </Section>
              <Section title={t`Auf welche Postfächer`}>
                <Table
                  fixed
                  dense
                  label={t`Postfächer mit falschen Anmeldungen`}
                  rows={data.users}
                  columns={groupColumns(t`Postfach`, t`Adressen`)}
                  id={(row) => row.key}
                  onOpen={(row) => go('/protokolle', { q: row.key })}
                />
              </Section>
            </Columns>
          </div>
        )
      }
    </Loaded>
  )
}

export function Services() {
  const admin = useAdmin()
  const [search, setFilters] = useFilters()
  const view = search.view === 'logins' ? 'logins' : 'server'
  const services = useApi<ServiceOverview>('services', {}, { enabled: view === 'server' })
  const check = useSend(() => send('POST', 'services/check'), ['services', 'badges'])
  const next = services.data?.sources.find((source) => source.id === 'services.probes')?.nextAt
  return (
    <Page
      title={t`Dienste`}
      actions={
        view === 'logins' ? (
          <RangePicker />
        ) : (
          <>
            {next && next > Date.now() && <span className="text-sm text-faint max-sm:hidden">{t`Nächste Prüfung ${ahead(next)}`}</span>}
            {admin && (
              <Button
                icon={<RefreshCw size={13} />}
                busy={check.isPending}
                onClick={() => check.mutate(undefined, { onSuccess: () => notify(t`Alle Ports geprüft`), onError: complain })}
              >{t`Neu prüfen`}</Button>
            )}
          </>
        )
      }
    >
      <Tabs
        value={view}
        onChange={(value) => setFilters({ view: value === 'logins' ? 'logins' : '' })}
        tabs={[
          { value: 'server', label: t`Server` },
          { value: 'logins', label: t`Falsche Anmeldungen` },
        ]}
      />
      {view === 'logins' ? <Logins /> : <Loaded query={services}>{(data) => <Server data={data} />}</Loaded>}
    </Page>
  )
}
