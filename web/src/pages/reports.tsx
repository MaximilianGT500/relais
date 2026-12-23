import { Upload } from 'lucide-react'
import { useRef, useState, type DragEvent } from 'react'
import type { DmarcReportItem, DmarcSource, DmarcSummary, TlsReportItem } from '@shared/types.ts'
import type { DmarcOverview } from '@shared/views.ts'
import { useAdmin } from '../app/session.tsx'
import { TONES } from '../charts/base.tsx'
import { ColumnChart } from '../charts/columns.tsx'
import { Split } from '../charts/small.tsx'
import { send, useApi, useSend } from '../lib/api.ts'
import { count, dateShort, percent, plural } from '../lib/format.ts'
import { useFilters, useRange } from '../lib/search.ts'
import { Button, Segments } from '../ui/controls.tsx'
import { cx } from '../ui/cx.ts'
import { Empty, Loaded, Page, RangePicker, Section } from '../ui/layout.tsx'
import { CheckMark } from '../ui/marks.tsx'
import { complain, notify } from '../ui/overlay.tsx'
import { Table, type Column } from '../ui/table.tsx'

const POLICY: Record<string, string> = { none: 'Nur beobachten', quarantine: 'In den Spam-Ordner', reject: 'Abweisen' }

const summaryColumns: Column<DmarcSummary>[] = [
  { key: 'domain', title: 'Domain', render: (row) => <span className="font-medium">{row.domain}</span>, sort: (row) => row.domain },
  {
    key: 'policy',
    title: 'Richtlinie',
    className: 'max-md:hidden',
    cell: 'text-soft',
    render: (row) => (row.policy ? (POLICY[row.policy] ?? row.policy) : 'Unbekannt'),
  },
  { key: 'messages', title: 'Nachrichten', align: 'right', render: (row) => count(row.messages), sort: (row) => row.messages },
  {
    key: 'split',
    title: 'Echtheit bestätigt',
    className: 'w-[24%] min-w-32 max-sm:hidden',
    render: (row) => (
      <Split
        label={row.domain}
        parts={[
          { key: 'aligned', label: 'Bestätigt', value: row.aligned, color: TONES.ok },
          { key: 'failed', label: 'Nicht bestätigt', value: row.messages - row.aligned, color: TONES.fail },
        ]}
      />
    ),
  },
  {
    key: 'aligned',
    title: 'DMARC',
    align: 'right',
    className: 'max-md:pr-0',
    render: (row) => percent(row.aligned / row.messages),
    sort: (row) => row.aligned / row.messages,
  },
  {
    key: 'spf',
    title: 'SPF',
    align: 'right',
    className: 'max-lg:hidden',
    cell: 'text-soft',
    render: (row) => percent(row.spf / row.messages),
    sort: (row) => row.spf / row.messages,
  },
  {
    key: 'dkim',
    title: 'DKIM',
    align: 'right',
    className: 'max-lg:hidden',
    cell: 'text-soft',
    render: (row) => percent(row.dkim / row.messages),
    sort: (row) => row.dkim / row.messages,
  },
  {
    key: 'reports',
    title: 'Berichte',
    align: 'right',
    className: 'max-md:hidden',
    cell: 'text-soft',
    render: (row) => count(row.reports),
    sort: (row) => row.reports,
  },
]

const sourceColumns: Column<DmarcSource>[] = [
  {
    key: 'ip',
    title: 'Server',
    className: 'w-[34%]',
    render: (row) => (
      <span className="block min-w-0">
        <span className="block truncate">{row.host ?? row.ip}</span>
        <span className="num block text-xs text-faint">
          {row.host ? row.ip : 'Ohne Namen'}
          {row.own && ', dein Server'}
        </span>
      </span>
    ),
    sort: (row) => row.host ?? row.ip,
  },
  {
    key: 'domain',
    title: 'Absender-Domain',
    className: 'max-md:hidden',
    cell: 'text-soft',
    render: (row) => row.domain,
    sort: (row) => row.domain,
  },
  { key: 'messages', title: 'Nachrichten', align: 'right', render: (row) => count(row.messages), sort: (row) => row.messages },
  {
    key: 'aligned',
    title: 'Bestätigt',
    align: 'right',
    className: 'max-lg:pr-0',
    render: (row) => (
      <span className={cx(row.aligned === 0 && 'text-fail', row.aligned > 0 && row.aligned / row.messages < 0.9 && 'text-wait')}>
        {percent(row.aligned / row.messages, 0)}
      </span>
    ),
    sort: (row) => row.aligned / row.messages,
  },
  {
    key: 'spf',
    title: 'SPF',
    align: 'right',
    className: 'max-lg:hidden',
    cell: 'text-soft',
    render: (row) => percent(row.spf / row.messages, 0),
  },
  {
    key: 'dkim',
    title: 'DKIM',
    align: 'right',
    className: 'max-lg:hidden max-xl:pr-0',
    cell: 'text-soft',
    render: (row) => percent(row.dkim / row.messages, 0),
  },
  {
    key: 'fate',
    title: 'Beim Empfänger',
    align: 'right',
    className: 'max-xl:hidden',
    cell: 'text-soft',
    render: (row) => {
      const { reject = 0, quarantine = 0 } = row.disposition
      return reject > 0 ? `${count(reject)} abgewiesen` : quarantine > 0 ? `${count(quarantine)} in Spam` : 'zugestellt'
    },
  },
]

const reportColumns: Column<DmarcReportItem>[] = [
  { key: 'org', title: 'Von', render: (row) => row.org, sort: (row) => row.org },
  { key: 'domain', title: 'Für', cell: 'text-soft', render: (row) => row.domain, sort: (row) => row.domain },
  {
    key: 'day',
    title: 'Tag',
    align: 'right',
    cell: 'text-soft whitespace-nowrap',
    render: (row) => dateShort(row.beginAt),
    sort: (row) => row.beginAt,
  },
  { key: 'messages', title: 'Nachrichten', align: 'right', render: (row) => count(row.messages), sort: (row) => row.messages },
  {
    key: 'aligned',
    title: 'Bestätigt',
    align: 'right',
    render: (row) => percent(row.aligned / row.messages, 0),
    sort: (row) => row.aligned / row.messages,
  },
]

const FAILURE_NAMES: Record<string, string> = {
  'starttls-not-supported': 'STARTTLS fehlt',
  'certificate-host-mismatch': 'Zertifikat passt nicht zum Namen',
  'certificate-expired': 'Zertifikat abgelaufen',
  'certificate-not-trusted': 'Zertifikat nicht vertrauenswürdig',
  'validation-failure': 'Prüfung fehlgeschlagen',
  'tlsa-invalid': 'TLSA-Eintrag ungültig',
  'dnssec-invalid': 'DNSSEC ungültig',
  'dane-required': 'DANE verlangt',
  'sts-policy-fetch-error': 'MTA-STS-Richtlinie nicht abrufbar',
  'sts-policy-invalid': 'MTA-STS-Richtlinie ungültig',
  'sts-webpki-invalid': 'MTA-STS-Zertifikat ungültig',
}

const tlsColumns: Column<TlsReportItem>[] = [
  {
    key: 'org',
    title: 'Von',
    render: (row) => (
      <span className="flex items-baseline gap-2.5">
        <CheckMark state={row.failure === 0 ? 'ok' : 'fail'} className="relative top-px" />
        <span>
          {row.org}
          {row.failures.length > 0 && (
            <span className="block text-xs text-fail">
              {row.failures.map((failure) => FAILURE_NAMES[failure.type] ?? failure.type).join(', ')}
            </span>
          )}
        </span>
      </span>
    ),
    sort: (row) => row.org,
  },
  { key: 'domain', title: 'Für', cell: 'text-soft', render: (row) => row.domain, sort: (row) => row.domain },
  {
    key: 'day',
    title: 'Tag',
    align: 'right',
    cell: 'text-soft whitespace-nowrap',
    render: (row) => dateShort(row.beginAt),
    sort: (row) => row.beginAt,
  },
  { key: 'success', title: 'Sicher', align: 'right', render: (row) => count(row.success), sort: (row) => row.success },
  {
    key: 'failure',
    title: 'Fehler',
    align: 'right',
    render: (row) => (row.failure > 0 ? <span className="text-fail">{count(row.failure)}</span> : <span className="text-faint">0</span>),
    sort: (row) => row.failure,
  },
]

function useUpload() {
  return useSend(
    (files: File[]) => {
      const form = new FormData()
      for (const file of files) form.append('files', file)
      return send<{ added: number; known: number }>('POST', 'reports/upload', form)
    },
    ['reports'],
  )
}

function More<T>({
  rows,
  columns,
  id,
  label,
  first = 12,
}: {
  rows: T[]
  columns: Column<T>[]
  id: (row: T) => string
  label: string
  first?: number
}) {
  const [all, setAll] = useState(false)
  return (
    <>
      <Table dense label={label} rows={all ? rows : rows.slice(0, first)} columns={columns} id={id} />
      {rows.length > first && (
        <Button look="quiet" className="mt-3 -ml-3" onClick={() => setAll(!all)}>
          {all ? 'Weniger zeigen' : `Alle ${count(rows.length)} zeigen`}
        </Button>
      )}
    </>
  )
}

function Content({ data }: { data: DmarcOverview }) {
  const [search, setFilters] = useFilters()
  const [only, setOnly] = useState<'all' | 'foreign'>('all')
  if (data.reports.length === 0 && data.tls.length === 0) {
    return (
      <Empty title="Noch keine Berichte">
        Google, Microsoft und andere schicken täglich Berichte an die Adresse aus deinem DMARC-Eintrag. Hinterlege das Postfach in den
        Einstellungen oder zieh die Dateien hier ins Fenster.
      </Empty>
    )
  }
  const messages = data.summary.reduce((sum, row) => sum + row.messages, 0)
  const aligned = data.summary.reduce((sum, row) => sum + row.aligned, 0)
  const sources = only === 'foreign' ? data.sources.filter((row) => row.aligned < row.messages) : data.sources
  return (
    <>
      <Section>
        <Table
          label="DMARC nach Domain"
          rows={data.summary}
          columns={summaryColumns}
          id={(row) => row.domain}
          active={search.domain ?? null}
          onOpen={(row) => setFilters({ domain: search.domain === row.domain ? '' : row.domain }, { replace: true })}
        />
      </Section>
      <Section title="Verlauf" note={`${percent(messages ? aligned / messages : null)} von ${count(messages)} Nachrichten bestätigt`}>
        <ColumnChart
          points={data.series}
          bounds={data.range}
          height={200}
          label="DMARC-Ergebnisse im Zeitverlauf"
          series={[
            { key: 'aligned', label: 'Bestätigt', color: TONES.ok },
            { key: 'failed', label: 'Nicht bestätigt', color: TONES.fail },
          ]}
        />
      </Section>
      <Section
        title="Wer in deinem Namen sendet"
        note={plural(sources.length, 'Server', 'Server')}
        actions={
          <Segments
            label="Auswahl"
            value={only}
            onChange={setOnly}
            options={[
              { value: 'all', label: 'Alle' },
              { value: 'foreign', label: 'Nur auffällige' },
            ]}
          />
        }
      >
        {sources.length === 0 ? (
          <Empty title="Keine auffälligen Server" />
        ) : (
          <More rows={sources} columns={sourceColumns} id={(row) => `${row.ip}-${row.domain}`} label="Sendende Server" first={15} />
        )}
      </Section>
      <div className="grid gap-x-12 xl:grid-cols-2">
        <Section title="Verschlüsselung beim Empfang" note={plural(data.tls.length, 'Bericht', 'Berichte')}>
          {data.tls.length === 0 ? (
            <p className="text-sm text-faint">Dafür braucht deine Domain einen TLS-RPT-Eintrag.</p>
          ) : (
            <More rows={data.tls} columns={tlsColumns} id={(row) => String(row.id)} label="TLS-Berichte" />
          )}
        </Section>
        <Section title="Eingegangene DMARC-Berichte" note={count(data.reports.length)}>
          <More rows={data.reports} columns={reportColumns} id={(row) => String(row.id)} label="DMARC-Berichte" />
        </Section>
      </div>
    </>
  )
}

export function Reports() {
  const range = useRange('30d')
  const admin = useAdmin()
  const [search] = useFilters()
  const [over, setOver] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const reports = useApi<DmarcOverview>('reports', { range, domain: search.domain })
  const upload = useUpload()
  const take = (files: FileList | null) => {
    if (!files?.length) return
    upload.mutate([...files], {
      onSuccess: ({ added, known }) =>
        notify(
          added > 0 ? `${plural(added, 'Bericht', 'Berichte')} übernommen` : 'Nichts Neues dabei',
          known > 0 ? `${known} waren schon da` : undefined,
        ),
      onError: complain,
    })
    if (input.current) input.current.value = ''
  }
  const drop = admin
    ? {
        onDragOver: (event: DragEvent) => {
          event.preventDefault()
          setOver(true)
        },
        onDragLeave: () => setOver(false),
        onDrop: (event: DragEvent) => {
          event.preventDefault()
          setOver(false)
          take(event.dataTransfer.files)
        },
      }
    : {}
  return (
    <div {...drop} className={cx('min-h-[70vh] rounded-lg outline-offset-8', over && 'outline-2 outline-edge outline-dashed')}>
      <Page
        title="Berichte"
        actions={
          <>
            {admin && (
              <>
                <input
                  ref={input}
                  type="file"
                  multiple
                  accept=".xml,.gz,.zip,.json,.eml"
                  className="hidden"
                  onChange={(event) => take(event.target.files)}
                />
                <Button busy={upload.isPending} icon={<Upload size={14} />} onClick={() => input.current?.click()}>
                  Berichte hochladen
                </Button>
              </>
            )}
            <RangePicker fallback="30d" />
          </>
        }
      >
        <Loaded query={reports}>{(data) => <Content data={data} />}</Loaded>
      </Page>
    </div>
  )
}
