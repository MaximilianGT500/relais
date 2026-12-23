import { RefreshCw } from 'lucide-react'
import type { ReactNode } from 'react'
import type { ContainerInfo, RoundtripRun } from '@shared/types.ts'
import type { LoginFailures, LoginGroup, ProbeEntry, ServiceOverview } from '@shared/views.ts'
import { useAdmin } from '../app/session.tsx'
import { TONES } from '../charts/base.tsx'
import { ColumnChart } from '../charts/columns.tsx'
import { LineChart } from '../charts/lines.tsx'
import { Meter, UptimeStrip } from '../charts/small.tsx'
import { send, useApi, useSend } from '../lib/api.ts'
import { DAY, ago, ahead, bytes, count, date, duration, percent, plural, span, stamp } from '../lib/format.ts'
import { useFilters, useGo, useRange } from '../lib/search.ts'
import { Button, Tip } from '../ui/controls.tsx'
import { cx } from '../ui/cx.ts'
import { Columns, Empty, Facts, Loaded, Page, RangePicker, Section, Tabs } from '../ui/layout.tsx'
import { CheckMark, Dot } from '../ui/marks.tsx'
import { Confirm, complain, notify } from '../ui/overlay.tsx'
import { Table, type Column } from '../ui/table.tsx'

function CertificateNote({ probe }: { probe: ProbeEntry }) {
  if (!probe.tls) return <span className="text-faint">Ohne Zertifikat</span>
  const { certificate, protocol } = probe.tls
  const left = certificate.validTo - Date.now()
  const tone = certificate.problem || left < 7 * DAY ? 'text-fail' : left < 21 * DAY ? 'text-wait' : 'text-soft'
  return (
    <Tip
      text={
        <>
          {certificate.subject}, ausgestellt von {certificate.issuer}
          <br />
          Gültig bis {date(certificate.validTo)}, {protocol}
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
          ? 'Zertifikat ungültig'
          : left < 0
            ? 'Zertifikat abgelaufen'
            : `Zertifikat noch ${Math.floor(left / DAY)} Tage`}
      </span>
    </Tip>
  )
}

function Probes({ data }: { data: ServiceOverview }) {
  return (
    <ul>
      {data.probes.map((probe) => (
        <li
          key={probe.id}
          className="grid items-center gap-x-8 gap-y-2 border-b border-line py-3 text-sm md:grid-cols-[190px_minmax(0,1fr)_76px_84px_170px]"
        >
          <div className="flex items-baseline gap-2.5">
            <Dot inline tone={probe.ok ? 'ok' : 'fail'} />
            <span className="min-w-0">
              <span className="font-medium">{probe.title}</span>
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
              label={`Erreichbarkeit von ${probe.title} in den letzten 24 Stunden`}
            />
            {probe.error && <p className="mt-1 text-xs text-fail">{probe.error}</p>}
          </div>
          <div className="flex gap-x-6 md:contents">
            <span className="num text-soft md:text-right">{probe.latency === null ? '–' : `${Math.round(probe.latency)} ms`}</span>
            <Tip text="Erreichbar in den letzten 30 Tagen">
              <span className="num text-soft md:text-right">{percent(probe.uptime, 2)}</span>
            </Tip>
            <span className="md:text-right">
              <CertificateNote probe={probe} />
            </span>
          </div>
        </li>
      ))}
    </ul>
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
  if (!host) return <p className="text-sm text-faint">Mailcow hat noch keine Angaben geliefert.</p>
  return (
    <>
      <div className="grid gap-x-10 gap-y-6 sm:grid-cols-3">
        <Usage
          label="Prozessor"
          share={host.cpu === null ? null : host.cpu / 100}
          note={host.cores ? plural(host.cores, 'Kern', 'Kerne') : 'Anzahl der Kerne unbekannt'}
        />
        <Usage
          label="Arbeitsspeicher"
          share={host.memory === null ? null : host.memory / 100}
          note={host.memoryTotal ? `${bytes(host.memoryTotal)} eingebaut` : 'Größe unbekannt'}
        />
        <Usage
          label="Speicherplatz"
          share={host.disk ? host.disk.percent / 100 : null}
          note={host.disk ? `${host.disk.used} von ${host.disk.total}` : 'Unbekannt'}
        />
      </div>
      <Facts
        className="mt-7"
        items={[
          ['Mailcow', host.version ?? 'Unbekannt'],
          ['Läuft seit', host.uptime === null ? 'Unbekannt' : span(host.uptime * 1000)],
          ['Architektur', host.architecture ?? 'Unbekannt'],
        ]}
      />
    </>
  )
}

function Containers({ items }: { items: ContainerInfo[] }) {
  const sorted = items.toSorted((a, b) => Number(a.state === 'running') - Number(b.state === 'running') || a.name.localeCompare(b.name))
  return (
    <ul className="grid gap-x-10 sm:grid-cols-2">
      {sorted.map((container) => {
        const up = container.state === 'running'
        return (
          <li key={container.name} className="flex items-baseline gap-2.5 border-b border-line py-2 text-sm">
            <Dot inline tone={up ? 'ok' : 'fail'} />
            <Tip text={container.image}>
              <span className={cx('truncate', !up && 'text-fail')}>{container.name.replace(/-mailcow$/, '')}</span>
            </Tip>
            <span className="num ml-auto text-xs whitespace-nowrap text-faint">
              {up ? (container.startedAt ? span(Date.now() - container.startedAt) : 'läuft') : 'gestoppt'}
            </span>
          </li>
        )
      })}
    </ul>
  )
}

function remaining(text: string): string {
  const parts = /(\d+)h (\d+)m (\d+)s/.exec(text)
  return parts ? span((Number(parts[1]) * 3600 + Number(parts[2]) * 60 + Number(parts[3])) * 1000) : text
}

function Bans({ data }: { data: ServiceOverview }) {
  const admin = useAdmin()
  const bans = data.bans?.data
  const unban = useSend((network: string) => send('POST', 'services/unban', { network }), ['services'])
  if (!bans) return <p className="text-sm text-faint">Mailcow hat noch keine Angaben geliefert.</p>
  return (
    <>
      <p className="mb-3 text-sm text-soft">
        Gesperrt wird nach {bans.maxAttempts ?? '–'} Fehlversuchen für {bans.banTime ? duration(bans.banTime * 1000) : 'unbekannte Zeit'}.
      </p>
      {bans.active.length === 0 ? (
        <p className="text-sm text-faint">Gerade ist niemand gesperrt.</p>
      ) : (
        <ul>
          {bans.active.map((ban) => (
            <li key={ban.network} className="flex min-h-10 items-center gap-4 border-b border-line py-1.5 text-sm">
              <span className="num">{ban.network}</span>
              <span className="num ml-auto text-faint">{ban.leaving ? 'wird aufgehoben' : `noch ${remaining(ban.until)}`}</span>
              {admin && !ban.leaving && (
                <Confirm
                  trigger={
                    <Button look="quiet" className="h-7 px-2">
                      Aufheben
                    </Button>
                  }
                  title={`Sperre für ${ban.network} aufheben?`}
                  text="Die Adresse darf sich danach wieder verbinden. Nach weiteren Fehlversuchen sperrt Mailcow sie erneut."
                  action="Sperre aufheben"
                  onConfirm={() => unban.mutateAsync(ban.network).then(() => notify('Sperre aufgehoben', ban.network), complain)}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {bans.permanent.length > 0 && (
        <p className="mt-4 text-sm text-soft">
          Dauerhaft gesperrt: <span className="num">{bans.permanent.join(', ')}</span>
        </p>
      )}
    </>
  )
}

const passed = (value: string | null) => (value === null ? 'unknown' : value === 'pass' ? 'ok' : 'fail')

function Roundtrip({ data }: { data: ServiceOverview }) {
  const go = useGo()
  if (!data.roundtripEnabled) {
    return (
      <div className="max-w-prose">
        <p className="text-soft">
          Relais kann regelmäßig eine Testnachricht verschicken und messen, wann sie ankommt und ob SPF, DKIM und DMARC bestehen.
        </p>
        <Button className="mt-4" onClick={() => go('/einstellungen', { section: 'roundtrip' })}>
          Testnachricht einrichten
        </Button>
      </div>
    )
  }
  const runs = data.roundtrip.toSorted((a, b) => a.at - b.at)
  const last = runs.at(-1)
  const total = (run: RoundtripRun) => run.deliverMs ?? run.sendMs ?? 0
  const good = runs.filter((run) => run.ok)
  if (!last) return <p className="text-sm text-faint">Die erste Testnachricht ist noch unterwegs.</p>
  return (
    <>
      <div className="mb-5 flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
        <span className="flex items-center gap-2.5 font-medium">
          <CheckMark state={last.ok ? 'ok' : 'fail'} />
          {last.ok ? `Angekommen nach ${span(total(last))}` : 'Nicht angekommen'}
        </span>
        {(['spf', 'dkim', 'dmarc'] as const).map((key) => (
          <span key={key} className="flex items-center gap-2 text-soft">
            <CheckMark state={passed(last[key])} />
            {key.toUpperCase()}
          </span>
        ))}
        <span className="num ml-auto text-faint">{ago(last.at)}</span>
      </div>
      {last.error && <p className="mb-4 text-sm text-fail">{last.error}</p>}
      {good.length > 1 && (
        <LineChart
          points={good.map((run) => ({ ts: run.at, value: total(run) }))}
          bounds={{ from: runs[0]!.at, to: Math.max(last.at, runs[0]!.at + 1), step: 60_000 }}
          label="Laufzeit"
          format={span}
          left={60}
        />
      )}
    </>
  )
}

function Server({ data }: { data: ServiceOverview }) {
  return (
    <div className="pt-6">
      <Section title="Erreichbarkeit" note="Letzte 24 Stunden" className="border-t-0 pt-0">
        {data.probes.length === 0 ? (
          <Empty title="Noch nichts geprüft">
            Trage in den Einstellungen unter „DNS und Blocklisten“ den Hostnamen deines Mailservers ein.
          </Empty>
        ) : (
          <Probes data={data} />
        )}
      </Section>
      <Columns>
        <Section title="Auslastung">
          <Host data={data} />
        </Section>
        <Section title="Testnachricht">
          <Roundtrip data={data} />
        </Section>
      </Columns>
      <Columns>
        <Section title="Container" note={data.containers ? plural(data.containers.data.length, 'Container', 'Container') : undefined}>
          {data.containers ? (
            <Containers items={data.containers.data} />
          ) : (
            <p className="text-sm text-faint">Mailcow hat noch keine Angaben geliefert.</p>
          )}
        </Section>
        <Section title="Gesperrte Adressen">
          <Bans data={data} />
        </Section>
      </Columns>
    </div>
  )
}

const groupColumns = (title: string, spread: string): Column<LoginGroup>[] => [
  { key: 'key', title, className: 'w-[44%]', render: (row) => <span className="num">{row.key}</span> },
  { key: 'count', title: 'Versuche', align: 'right', render: (row) => count(row.count) },
  { key: 'spread', title: spread, align: 'right', className: 'max-sm:pr-0', cell: 'text-soft', render: (row) => count(row.spread) },
  { key: 'last', title: 'Zuletzt', align: 'right', className: 'max-sm:hidden', cell: 'text-soft', render: (row) => stamp(row.lastAt) },
]

function Logins() {
  const range = useRange()
  const go = useGo()
  const logins = useApi<LoginFailures>('logins', { range })
  return (
    <Loaded query={logins}>
      {(data) =>
        data.total === 0 ? (
          <Empty title="Keine falschen Anmeldungen">In diesem Zeitraum hat sich niemand vertippt oder herumprobiert.</Empty>
        ) : (
          <div className="pt-6">
            <Section title="Falsche Anmeldungen" note={count(data.total)} className="border-t-0 pt-0">
              <ColumnChart
                points={data.series}
                bounds={data.range}
                series={[{ key: 'failed', label: 'Falsche Anmeldungen', color: TONES.ok }]}
                label="Falsche Anmeldungen im Zeitverlauf"
                legend={false}
                height={180}
              />
            </Section>
            <Columns>
              <Section title="Woher">
                <Table
                  fixed
                  dense
                  label="Adressen mit falschen Anmeldungen"
                  rows={data.addresses}
                  columns={groupColumns('IP', 'Postfächer')}
                  id={(row) => row.key}
                  onOpen={(row) => go('/protokolle', { q: row.key })}
                />
              </Section>
              <Section title="Auf welche Postfächer">
                <Table
                  fixed
                  dense
                  label="Postfächer mit falschen Anmeldungen"
                  rows={data.users}
                  columns={groupColumns('Postfach', 'Adressen')}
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
      title="Dienste"
      actions={
        view === 'logins' ? (
          <RangePicker />
        ) : (
          <>
            {next && next > Date.now() && <span className="text-sm text-faint max-sm:hidden">Nächste Prüfung {ahead(next)}</span>}
            {admin && (
              <Button
                icon={<RefreshCw size={13} />}
                busy={check.isPending}
                onClick={() => check.mutate(undefined, { onSuccess: () => notify('Alle Ports geprüft'), onError: complain })}
              >
                Neu prüfen
              </Button>
            )}
          </>
        )
      }
    >
      <Tabs
        value={view}
        onChange={(value) => setFilters({ view: value === 'logins' ? 'logins' : '' })}
        tabs={[
          { value: 'server', label: 'Server' },
          { value: 'logins', label: 'Falsche Anmeldungen' },
        ]}
      />
      {view === 'logins' ? <Logins /> : <Loaded query={services}>{(data) => <Server data={data} />}</Loaded>}
    </Page>
  )
}
