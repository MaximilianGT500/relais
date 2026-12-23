import { Link } from '@tanstack/react-router'
import { Plus, RefreshCw } from 'lucide-react'
import { useMemo, useState, type SubmitEvent } from 'react'
import type { SesConfigurationSet, SesIdentity, SesSuppressed } from '@shared/types.ts'
import type { SesOverview } from '@shared/views.ts'
import { useAdmin } from '../app/session.tsx'
import { TONES } from '../charts/base.tsx'
import { ColumnChart } from '../charts/columns.tsx'
import { LineChart } from '../charts/lines.tsx'
import { Meter } from '../charts/small.tsx'
import { send, useApi, useSend } from '../lib/api.ts'
import { ago, count, date, percent, plural } from '../lib/format.ts'
import { useFilters, useGo, useRange } from '../lib/search.ts'
import { Button, CopyButton, Field, Input, SearchField, Select } from '../ui/controls.tsx'
import { Columns, Empty, Facts, Figure, Figures, Loaded, Page, RangePicker, Section } from '../ui/layout.tsx'
import { CheckMark } from '../ui/marks.tsx'
import { Confirm, Dialog, complain, notify } from '../ui/overlay.tsx'
import { Table, type Column } from '../ui/table.tsx'

const SERIES = [
  { key: 'delivered', label: 'Zugestellt', color: TONES.ok },
  { key: 'relayed', label: 'Ergebnis offen', color: TONES.low },
  { key: 'deferred', label: 'Verzögert', color: TONES.wait },
  { key: 'bounced', label: 'Bounces', color: TONES.fail },
]

const ENFORCEMENT: Record<string, { title: string; tone: 'wait' | 'fail' | undefined }> = {
  HEALTHY: { title: 'In Ordnung', tone: undefined },
  PROBATION: { title: 'Unter Beobachtung', tone: 'wait' },
  SHUTDOWN: { title: 'Gesperrt', tone: 'fail' },
}

const EVENTS: Record<string, string> = {
  SEND: 'Gesendet',
  DELIVERY: 'Zugestellt',
  BOUNCE: 'Bounce',
  COMPLAINT: 'Beschwerde',
  REJECT: 'Abgewiesen',
  DELIVERY_DELAY: 'Verzögert',
  RENDERING_FAILURE: 'Vorlagenfehler',
  OPEN: 'Geöffnet',
  CLICK: 'Geklickt',
  SUBSCRIPTION: 'Abmeldung',
}

const NEEDED = ['SEND', 'DELIVERY', 'BOUNCE', 'COMPLAINT', 'REJECT', 'DELIVERY_DELAY']

const identityColumns: Column<SesIdentity>[] = [
  {
    key: 'name',
    title: 'Identität',
    render: (row) => (
      <span className="flex items-center gap-2.5">
        <CheckMark state={row.verified && row.sending ? 'ok' : row.status === 'PENDING' ? 'warn' : 'fail'} />
        <span>
          <span className="block font-medium whitespace-nowrap">{row.name}</span>
          {!row.verified && (
            <span className="block text-xs text-faint">{row.status === 'PENDING' ? 'Wartet auf die DNS-Einträge' : 'Nicht bestätigt'}</span>
          )}
        </span>
      </span>
    ),
    sort: (row) => row.name,
  },
  {
    key: 'type',
    title: 'Art',
    className: 'max-md:hidden',
    cell: 'text-soft',
    render: (row) => (row.type === 'DOMAIN' ? 'Domain' : row.type === 'EMAIL_ADDRESS' ? 'Adresse' : row.type),
  },
  {
    key: 'dkim',
    title: 'DKIM',
    className: 'max-sm:pr-0',
    render: (row) => (
      <span className="flex items-center gap-2.5 whitespace-nowrap">
        <CheckMark state={row.dkim.status === 'SUCCESS' && row.dkim.enabled ? 'ok' : row.dkim.status === 'PENDING' ? 'warn' : 'fail'} />
        <span className="text-soft">{row.dkim.length?.replace('RSA_', '').replace('_BIT', ' Bit') ?? 'Kein Schlüssel'}</span>
      </span>
    ),
  },
  {
    key: 'mailFrom',
    title: 'MAIL FROM',
    className: 'max-sm:hidden max-lg:pr-0',
    render: (row) =>
      row.mailFrom ? (
        <span className="flex items-center gap-2.5">
          <CheckMark state={row.mailFrom.status === 'SUCCESS' ? 'ok' : row.mailFrom.status === 'PENDING' ? 'warn' : 'fail'} />
          <span className="text-soft">{row.mailFrom.domain}</span>
        </span>
      ) : (
        <span className="text-faint">amazonses.com</span>
      ),
  },
  {
    key: 'set',
    title: 'Konfigurationssatz',
    className: 'max-lg:hidden',
    cell: 'text-soft',
    render: (row) => row.configurationSet ?? <span className="text-faint">keiner</span>,
  },
]

function MailFromField({ domain, value, onChange }: { domain: string; value: string; onChange: (value: string) => void }) {
  return (
    <Field
      label="MAIL FROM, freiwillig"
      hint="Technischer Absender auf deiner eigenen Domain. Damit besteht auch SPF die Prüfung von DMARC. Die Subdomain darf sonst für nichts benutzt werden."
    >
      {(id) => (
        <span className="flex h-9 items-center rounded-md border border-edge pr-3 focus-within:border-faint hover:border-faint">
          <Input
            id={id}
            value={value}
            placeholder="bounce"
            pattern="[A-Za-z0-9\-]+(\.[A-Za-z0-9\-]+)*"
            title="Nur der Teil vor der Domain"
            onChange={(event) => onChange(event.target.value)}
            className="h-full min-w-0 flex-1 border-0 pr-1"
          />
          <span className="max-w-[60%] truncate text-sm text-faint">.{domain || 'example.com'}</span>
        </span>
      )}
    </Field>
  )
}

function DomainForm({ identity, suggested, onClose }: { identity: SesIdentity | null; suggested: string; onClose: () => void }) {
  const go = useGo()
  const [domain, setDomain] = useState(identity?.name ?? suggested)
  const [label, setLabel] = useState(identity ? (identity.mailFrom?.domain.replace(`.${identity.name}`, '') ?? '') : 'bounce')
  const [error, setError] = useState<string | null>(null)
  const name = domain.trim().toLowerCase()
  const save = useSend(() => {
    const mailFrom = label.trim() ? `${label.trim().toLowerCase()}.${name}` : null
    return identity ? send('PUT', `ses/domains/${name}`, { mailFrom }) : send('POST', 'ses/domains', { domain: name, mailFrom })
  }, ['ses', 'domains', 'routes'])
  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError(null)
    save.mutate(undefined, {
      onSuccess: () => {
        notify(identity ? 'MAIL FROM geändert' : 'Domain in SES angelegt', 'Es fehlen noch DNS-Einträge, dann bestätigt SES die Domain.', {
          action: { label: 'Einträge ansehen', run: () => go('/domains', { domain: name }) },
        })
        onClose()
      },
      onError: (problem) => setError(problem.message),
    })
  }
  return (
    <form onSubmit={submit} className="grid gap-5">
      {!identity && (
        <Field label="Domain" hint="SES erstellt drei DKIM-Schlüssel mit 2048 Bit dafür.">
          {(id) => <Input id={id} required value={domain} placeholder="example.com" onChange={(event) => setDomain(event.target.value)} />}
        </Field>
      )}
      <MailFromField domain={name} value={label} onChange={setLabel} />
      {error && (
        <p role="alert" className="text-sm text-fail">
          {error}
        </p>
      )}
      <div className="mt-1 flex justify-end gap-2">
        <Button look="quiet" onClick={onClose}>
          Abbrechen
        </Button>
        <Button type="submit" look="solid" busy={save.isPending}>
          {identity ? 'Speichern' : 'In SES anlegen'}
        </Button>
      </div>
    </form>
  )
}

function Identities({ items }: { items: SesIdentity[] }) {
  const admin = useAdmin()
  const [search, setFilters] = useFilters()
  const [editing, setEditing] = useState<SesIdentity | 'new' | null>(null)
  const refresh = useSend(() => send('POST', 'ses/domains/refresh'), ['ses', 'routes'])
  const target = editing ?? (admin && search.view === 'add' ? 'new' : null)
  const close = () => {
    setEditing(null)
    if (search.view === 'add') setFilters({ view: '', domain: '' }, { replace: true })
  }
  return (
    <Section
      title="Identitäten"
      actions={
        admin && (
          <>
            <Button
              icon={<RefreshCw size={13} />}
              busy={refresh.isPending}
              onClick={() => refresh.mutate(undefined, { onSuccess: () => notify('Neu abgerufen'), onError: complain })}
            >
              Neu abrufen
            </Button>
            <Button icon={<Plus size={14} />} onClick={() => setEditing('new')}>
              Domain anlegen
            </Button>
          </>
        )
      }
    >
      <Table
        label="Identitäten"
        rows={items}
        columns={identityColumns}
        id={(row) => row.name}
        {...(admin ? { onOpen: (row: SesIdentity) => row.type === 'DOMAIN' && setEditing(row) } : {})}
      />
      <Dialog open={target !== null} onClose={close} title={target === 'new' ? 'Domain in SES anlegen' : (target?.name ?? '')}>
        {target && (
          <DomainForm
            identity={target === 'new' ? null : target}
            suggested={search.view === 'add' ? (search.domain ?? '') : ''}
            onClose={close}
          />
        )}
      </Dialog>
    </Section>
  )
}

function Suppression({ items }: { items: SesSuppressed[] }) {
  const admin = useAdmin()
  const [search, setFilters] = useFilters()
  const [address, setAddress] = useState('')
  const [reason, setReason] = useState<'BOUNCE' | 'COMPLAINT'>('BOUNCE')
  const [limit, setLimit] = useState(10)
  const add = useSend((input: { address: string; reason: string }) => send('POST', 'ses/suppression', input), ['ses'])
  const remove = useSend((target: string) => send('DELETE', `ses/suppression/${encodeURIComponent(target)}`), ['ses'])
  const { q } = search
  const shown = useMemo(() => (q ? items.filter((item) => item.address.toLowerCase().includes(q.toLowerCase())) : items), [items, q])

  const columns: Column<SesSuppressed>[] = [
    { key: 'address', title: 'Adresse', render: (row) => row.address, sort: (row) => row.address },
    {
      key: 'reason',
      title: 'Grund',
      cell: 'text-soft',
      render: (row) => (row.reason === 'COMPLAINT' ? 'Beschwerde' : 'Bounce'),
      sort: (row) => row.reason,
    },
    { key: 'at', title: 'Seit', align: 'right', cell: 'text-soft whitespace-nowrap', render: (row) => date(row.at), sort: (row) => row.at },
    ...(admin
      ? [
          {
            key: 'remove',
            title: '',
            align: 'right' as const,
            className: 'w-24',
            render: (row: SesSuppressed) => (
              <Confirm
                trigger={
                  <Button look="quiet" className="-my-1 -mr-2 h-7 px-2">
                    Entfernen
                  </Button>
                }
                title={`${row.address} entfernen?`}
                text="SES sendet dann wieder an diese Adresse. Kommt erneut ein Bounce oder eine Beschwerde, schadet das deinem Ruf."
                action="Von der Sperrliste nehmen"
                onConfirm={() => remove.mutateAsync(row.address).then(() => notify('Von der Sperrliste genommen', row.address), complain)}
              />
            ),
          },
        ]
      : []),
  ]

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    add.mutate(
      { address, reason },
      {
        onSuccess: () => {
          notify('Auf die Sperrliste gesetzt', address)
          setAddress('')
        },
        onError: complain,
      },
    )
  }

  return (
    <Section title="Sperrliste" note={plural(items.length, 'Adresse', 'Adressen')}>
      <div className="mb-5 flex flex-wrap items-center gap-2">
        <SearchField
          value={q ?? ''}
          onChange={(value) => setFilters({ q: value }, { replace: true })}
          placeholder="Adresse suchen"
          className="w-full sm:w-64"
        />
        {admin && (
          <form onSubmit={submit} className="ml-auto flex flex-wrap items-center gap-2">
            <Input
              type="email"
              required
              aria-label="Adresse sperren"
              placeholder="Adresse sperren"
              value={address}
              onChange={(event) => setAddress(event.target.value)}
              className="h-8 w-56"
            />
            <Select
              label="Grund"
              value={reason}
              onChange={setReason}
              options={[
                { value: 'BOUNCE', label: 'Bounce' },
                { value: 'COMPLAINT', label: 'Beschwerde' },
              ]}
            />
            <Button type="submit" busy={add.isPending}>
              Hinzufügen
            </Button>
          </form>
        )}
      </div>
      {shown.length === 0 ? (
        <Empty title={q ? 'Diese Adresse ist nicht gesperrt' : 'Die Sperrliste ist leer'} />
      ) : (
        <>
          <Table dense label="Sperrliste" rows={shown.slice(0, limit)} columns={columns} id={(row) => row.address} />
          {shown.length > limit && (
            <Button className="mt-5" onClick={() => setLimit(limit + 100)}>
              Weitere zeigen
            </Button>
          )}
        </>
      )}
    </Section>
  )
}

function Events({ data }: { data: SesOverview }) {
  const { intake } = data
  const hook = intake.hook && (intake.hook.startsWith('http') ? intake.hook : `${location.origin}${intake.hook}`)
  const sets = data.sets?.data ?? []
  const complete = (set: SesConfigurationSet) => {
    const active = new Set(set.destinations.filter((destination) => destination.enabled).flatMap((destination) => destination.events))
    return NEEDED.filter((event) => !active.has(event))
  }
  return (
    <Section title="Rückmeldungen von SES">
      <Facts
        items={[
          [
            'Empfang',
            intake.events === 'webhook'
              ? 'Über SNS an Relais'
              : intake.events === 'queue'
                ? 'Über eine SQS-Warteschlange'
                : 'Ausgeschaltet, Relais kennt nur die Übergabe an SES',
          ],
          ['Letztes Ereignis', intake.lastEventAt ? ago(intake.lastEventAt) : 'Noch keines'],
          ...(intake.events === 'webhook' && hook
            ? ([
                [
                  'Adresse für SNS',
                  <span key="hook" className="flex items-start gap-1">
                    <span className="min-w-0 break-all">{hook}</span>
                    <CopyButton text={hook} className="-my-1" />
                  </span>,
                ],
              ] as [string, React.ReactNode][])
            : []),
        ]}
      />
      {sets.length > 0 && (
        <ul className="mt-6">
          {sets.map((set) => {
            const missing = complete(set)
            return (
              <li key={set.name} className="grid gap-x-6 gap-y-1 border-t border-line py-3 text-sm sm:grid-cols-[180px_minmax(0,1fr)]">
                <span className="flex items-center gap-2.5 font-medium">
                  <CheckMark state={missing.length === 0 ? 'ok' : 'warn'} />
                  {set.name}
                </span>
                <span className="text-soft">
                  {missing.length === 0
                    ? 'Meldet alles, was Relais braucht'
                    : `Meldet nicht: ${missing.map((event) => EVENTS[event] ?? event).join(', ')}`}
                  {set.destinations.map((destination) => (
                    <span key={destination.name} className="block break-all text-faint">
                      {destination.name}: {destination.target}
                    </span>
                  ))}
                </span>
              </li>
            )
          })}
        </ul>
      )}
    </Section>
  )
}

function Content({ data }: { data: SesOverview }) {
  const account = data.account?.data
  if (!data.intake.enabled) {
    return (
      <Empty
        title="Amazon SES ist nicht verbunden"
        action={
          <Link to="/einstellungen" search={{ section: 'ses' } as never} className="font-medium underline underline-offset-4">
            In den Einstellungen verbinden
          </Link>
        }
      >
        Mit einem Zugangsschlüssel zeigt Relais hier Kontingent, Ruf, Identitäten, Rückmeldungen und die Sperrliste.
      </Empty>
    )
  }
  if (!account)
    return (
      <Empty title="Noch keine Angaben von Amazon SES">
        Der erste Abruf läuft gerade oder ist fehlgeschlagen. Den Stand siehst du in den Einstellungen unter „Datenquellen“.
      </Empty>
    )
  const health = ENFORCEMENT[account.enforcement] ?? { title: account.enforcement, tone: 'wait' as const }
  const quota = account.max24h > 0 ? account.sent24h / account.max24h : 0
  const { engagement } = data

  return (
    <>
      <Figures className="pb-10">
        <Figure
          label="Konto"
          value={account.sending ? health.title : 'Versand pausiert'}
          tone={account.sending ? health.tone : 'fail'}
          note={`${account.region}, ${account.production ? 'Produktivbetrieb' : 'Sandbox'}`}
        />
        <div className="min-w-0">
          <Figure
            label="Kontingent"
            value={account.max24h > 0 ? percent(quota) : 'Unbegrenzt'}
            note={`${count(account.sent24h)} von ${account.max24h > 0 ? count(account.max24h) : 'unbegrenzt'} in 24 Std.`}
          />
          {account.max24h > 0 && (
            <div className="mt-2 max-w-40">
              <Meter share={quota} label="Kontingent" />
            </div>
          )}
        </div>
        <Figure label="Senderate" value={`${count(account.rate)} je Sek.`} note="Höchstens erlaubt" />
        <Figure
          label="Bounce-Rate"
          value={percent(account.bounceRate, 2)}
          tone={
            account.bounceRate === null ? undefined : account.bounceRate >= 0.05 ? 'fail' : account.bounceRate >= 0.02 ? 'wait' : undefined
          }
          note="AWS prüft ab 5 %"
        />
        <Figure
          label="Beschwerderate"
          value={percent(account.complaintRate, 3)}
          tone={
            account.complaintRate === null
              ? undefined
              : account.complaintRate >= 0.001
                ? 'fail'
                : account.complaintRate >= 0.0005
                  ? 'wait'
                  : undefined
          }
          note="AWS prüft ab 0,1 %"
        />
      </Figures>

      <Section
        title="Ergebnisse"
        note={
          engagement.delivered > 0
            ? `${percent(engagement.opened / engagement.delivered, 0)} geöffnet, ${percent(engagement.clicked / engagement.delivered, 0)} geklickt, ${plural(engagement.complained, 'Beschwerde', 'Beschwerden')}`
            : undefined
        }
      >
        <ColumnChart points={data.series} bounds={data.range} series={SERIES} label="Ergebnisse über Amazon SES" height={220} />
      </Section>

      <Columns>
        <Section title="Bounce-Rate laut AWS">
          {data.bounceRate.length < 2 ? (
            <p className="text-sm text-faint">Dafür fehlen noch Messwerte.</p>
          ) : (
            <LineChart
              points={data.bounceRate}
              bounds={data.range}
              label="Bounce-Rate"
              format={(value) => percent(value)}
              limits={[{ value: 0.05, label: 'Prüfung ab' }]}
            />
          )}
        </Section>
        <Section title="Beschwerderate laut AWS">
          {data.complaintRate.length < 2 ? (
            <p className="text-sm text-faint">Dafür fehlen noch Messwerte.</p>
          ) : (
            <LineChart
              points={data.complaintRate}
              bounds={data.range}
              label="Beschwerderate"
              format={(value) => percent(value, 2)}
              limits={[{ value: 0.001, label: 'Prüfung ab' }]}
            />
          )}
        </Section>
      </Columns>

      <Identities items={data.identities?.data ?? []} />
      <Events data={data} />

      <Suppression items={data.suppressed?.data ?? []} />
    </>
  )
}

export function Ses() {
  const range = useRange()
  const ses = useApi<SesOverview>('ses', { range })
  return (
    <Page title="Amazon SES" actions={<RangePicker />}>
      <Loaded query={ses}>{(data) => <Content data={data} />}</Loaded>
    </Page>
  )
}
