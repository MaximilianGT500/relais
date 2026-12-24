import { Plus, RefreshCw } from 'lucide-react'
import { useState, type SubmitEvent } from 'react'
import type { CheckState, ServiceDomain } from '@shared/types.ts'
import type { SendingDetail } from '@shared/views.ts'
import { useAdmin } from '../../app/session.tsx'
import { send, useSend } from '../../lib/api.ts'
import { count } from '../../lib/format.ts'
import { say, t } from '../../lib/i18n.ts'
import { useFilters, useGo } from '../../lib/search.ts'
import { Button, CopyButton, Field, Input } from '../../ui/controls.tsx'
import { Empty, Section } from '../../ui/layout.tsx'
import { CheckMark } from '../../ui/marks.tsx'
import { Dialog, complain, notify } from '../../ui/overlay.tsx'
import { Table, type Column } from '../../ui/table.tsx'
import { TOUCHES } from './connect.tsx'

const STATES: Record<ServiceDomain['state'], { check: CheckState; text: string }> = {
  verified: { check: 'ok', text: t`Bestätigt` },
  pending: { check: 'warn', text: t`Wartet auf die DNS-Einträge` },
  failed: { check: 'fail', text: t`Nicht bestätigt` },
}

const columns = (scored: boolean): Column<ServiceDomain>[] => [
  {
    key: 'name',
    title: t`Domain`,
    render: (row) => (
      <span className="flex items-center gap-2.5">
        <CheckMark state={STATES[row.state].check} />
        <span className="min-w-0">
          <span className="block font-medium break-all">{row.name}</span>
          <span className="block text-xs text-faint">{say(row.detail ?? STATES[row.state].text)}</span>
        </span>
      </span>
    ),
    sort: (row) => row.name,
  },
  {
    key: 'records',
    title: t`DNS-Einträge`,
    align: 'right',
    className: 'max-sm:pr-0',
    render: (row) => {
      const known = row.records.filter((record) => record.ok !== null)
      const right = known.filter((record) => record.ok).length
      if (row.records.length === 0) return <span className="text-faint">–</span>
      return known.length === 0 ? (
        <span className="text-soft">{count(row.records.length)}</span>
      ) : (
        <span className={right < known.length ? 'text-wait' : undefined}>{t`${count(right)} von ${count(known.length)}`}</span>
      )
    },
  },
  {
    key: 'returnPath',
    title: t`Rückweg`,
    className: 'max-md:hidden',
    cell: 'text-soft',
    render: (row) => row.returnPath ?? <span className="text-faint">{t`Vom Dienst`}</span>,
  },
  ...(scored
    ? [
        {
          key: 'score',
          title: t`Ruf`,
          align: 'right' as const,
          className: 'max-md:hidden',
          render: (row: ServiceDomain) => (row.score === null ? '–' : count(row.score)),
          sort: (row: ServiceDomain) => row.score,
        },
      ]
    : []),
]

function Records({ domain }: { domain: ServiceDomain }) {
  return (
    <ul className="border-b border-line">
      {domain.records.map((record) => (
        <li key={`${record.type} ${record.name} ${record.value}`} className="grid gap-1 border-t border-line py-3 text-sm">
          <span className="flex items-center gap-2.5">
            <CheckMark state={record.ok === null ? 'unknown' : record.ok ? 'ok' : 'fail'} />
            <span className="num text-faint">{record.type}</span>
            <span className="min-w-0 break-all">{record.name}</span>
          </span>
          <span className="flex items-start gap-1 pl-[22px] text-soft">
            <span className="min-w-0 break-all">{record.value}</span>
            <CopyButton text={record.value} className="-my-1" />
          </span>
        </li>
      ))}
    </ul>
  )
}

function DomainForm({
  data,
  domain,
  suggested,
  onClose,
}: {
  data: SendingDetail
  domain: ServiceDomain | null
  suggested: string
  onClose: () => void
}) {
  const go = useGo()
  const { item, can } = data
  const [name, setName] = useState(domain?.name ?? suggested)
  const [label, setLabel] = useState(domain ? (domain.returnPath?.replace(`.${domain.name}`, '') ?? '') : can.returnPath ? 'bounce' : '')
  const [error, setError] = useState<string | null>(null)
  const clean = name.trim().toLowerCase()
  const own = data.own.includes(clean)
  const save = useSend(() => {
    const returnPath = can.returnPath && label.trim() ? `${label.trim().toLowerCase()}.${clean}` : null
    return domain
      ? send('PUT', `sending/${item.id}/domains/${encodeURIComponent(domain.name)}`, { returnPath })
      : send('POST', `sending/${item.id}/domains`, { domain: clean, returnPath })
  }, TOUCHES)
  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError(null)
    save.mutate(undefined, {
      onSuccess: () => {
        notify(
          domain ? t`Rückweg geändert` : t`Domain bei ${item.name} angelegt`,
          t`Es fehlen noch DNS-Einträge, dann wird sie bestätigt.`,
          {
            ...(own ? { action: { label: t`Einträge ansehen`, run: () => go('/domains', { domain: clean }) } } : {}),
          },
        )
        onClose()
      },
      onError: (problem) => setError(problem.message),
    })
  }
  const editable = !domain || can.returnPath
  return (
    <form onSubmit={submit} className="grid gap-5">
      {!domain && (
        <Field label={t`Domain`} hint={t`${item.name} erzeugt dafür die nötigen Schlüssel.`}>
          {(id) => <Input id={id} required value={name} placeholder="example.com" onChange={(event) => setName(event.target.value)} />}
        </Field>
      )}
      {can.returnPath && (
        <Field
          label={t`Rückweg, freiwillig`}
          hint={t`Technischer Absender auf deiner eigenen Domain. Damit besteht auch SPF die Prüfung von DMARC. Die Subdomain darf sonst für nichts benutzt werden.`}
        >
          {(id) => (
            <span className="flex h-9 items-center rounded-md border border-edge pr-3 focus-within:border-faint hover:border-faint">
              <Input
                id={id}
                value={label}
                placeholder="bounce"
                pattern="[A-Za-z0-9\-]+(\.[A-Za-z0-9\-]+)*"
                title={t`Nur der Teil vor der Domain`}
                onChange={(event) => setLabel(event.target.value)}
                className="h-full min-w-0 flex-1 border-0 pr-1"
              />
              <span className="max-w-[60%] truncate text-sm text-faint">.{clean || 'example.com'}</span>
            </span>
          )}
        </Field>
      )}
      {domain && domain.records.length > 0 && <Records domain={domain} />}
      {error && (
        <p role="alert" className="text-sm text-fail">
          {error}
        </p>
      )}
      <div className="mt-1 flex justify-end gap-2">
        {domain && own && <Button className="mr-auto" onClick={() => go('/domains', { domain: domain.name })}>{t`DNS prüfen`}</Button>}
        <Button look="quiet" onClick={onClose}>
          {editable ? t`Abbrechen` : t`Schließen`}
        </Button>
        {editable && (
          <Button type="submit" look="solid" busy={save.isPending}>
            {domain ? t`Speichern` : t`Domain anlegen`}
          </Button>
        )}
      </div>
    </form>
  )
}

export function Domains({ data, items }: { data: SendingDetail; items: ServiceDomain[] }) {
  const admin = useAdmin()
  const [search, setFilters] = useFilters()
  const [editing, setEditing] = useState<ServiceDomain | 'new' | null>(null)
  const { item, can } = data
  const refresh = useSend(() => send('POST', `sending/${item.id}/refresh`, { part: 'domains' }), TOUCHES)
  const target = editing ?? (admin && can.addDomain && search.view === 'add' ? 'new' : null)
  const close = () => {
    setEditing(null)
    if (search.view === 'add') setFilters({ view: '', domain: '' }, { replace: true })
  }
  return (
    <Section
      title={t`Domains`}
      actions={
        admin && (
          <>
            <Button
              icon={<RefreshCw size={13} />}
              busy={refresh.isPending}
              onClick={() => refresh.mutate(undefined, { onSuccess: () => notify(t`Neu abgerufen`), onError: complain })}
            >{t`Neu abrufen`}</Button>
            {can.addDomain && <Button icon={<Plus size={14} />} onClick={() => setEditing('new')}>{t`Domain anlegen`}</Button>}
          </>
        )
      }
    >
      {items.length === 0 ? (
        <Empty title={t`Noch keine Domain`}>
          {can.addDomain
            ? t`${item.name} sendet nur für Domains, die du dort bestätigt hast.`
            : t`Domains legst du direkt bei ${item.name} an.`}
        </Empty>
      ) : (
        <Table
          label={t`Domains`}
          rows={items}
          columns={columns(items.some((entry) => entry.score !== null))}
          id={(row) => row.name}
          {...(admin ? { onOpen: setEditing } : {})}
        />
      )}
      <Dialog open={target !== null} onClose={close} title={target === 'new' ? t`Domain anlegen` : (target?.name ?? '')}>
        {target && (
          <DomainForm
            key={target === 'new' ? 'new' : target.name}
            data={data}
            domain={target === 'new' ? null : target}
            suggested={search.view === 'add' ? (search.domain ?? '') : ''}
            onClose={close}
          />
        )}
      </Dialog>
    </Section>
  )
}
