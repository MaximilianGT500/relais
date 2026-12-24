import { useMemo, useState, type SubmitEvent } from 'react'
import type { ServiceSuppressed } from '@shared/types.ts'
import type { SendingDetail } from '@shared/views.ts'
import { useAdmin } from '../../app/session.tsx'
import { send, useSend } from '../../lib/api.ts'
import { date, plural } from '../../lib/format.ts'
import { t } from '../../lib/i18n.ts'
import { useFilters } from '../../lib/search.ts'
import { Button, Input, SearchField, Select } from '../../ui/controls.tsx'
import { Empty, Section } from '../../ui/layout.tsx'
import { Confirm, complain, notify } from '../../ui/overlay.tsx'
import { Table, type Column } from '../../ui/table.tsx'

export const REASONS: Record<ServiceSuppressed['reason'], string> = {
  bounce: t`Bounce`,
  complaint: t`Beschwerde`,
  unsubscribe: t`Abgemeldet`,
  invalid: t`Ungültige Adresse`,
  block: 'Blockiert',
  manual: t`Von Hand`,
}

export function Suppression({ data, items }: { data: SendingDetail; items: ServiceSuppressed[] }) {
  const admin = useAdmin()
  const [search, setFilters] = useFilters()
  const [address, setAddress] = useState('')
  const [reason, setReason] = useState<'bounce' | 'complaint'>('bounce')
  const [limit, setLimit] = useState(10)
  const { item, can } = data
  const add = useSend((input: { address: string; reason: string }) => send('POST', `sending/${item.id}/suppressed`, input), ['sending'])
  const remove = useSend((entry: string) => send('POST', `sending/${item.id}/suppressed/remove`, { entry }), ['sending'])
  const { q } = search
  const shown = useMemo(() => (q ? items.filter((entry) => entry.address.toLowerCase().includes(q.toLowerCase())) : items), [items, q])

  const columns: Column<ServiceSuppressed>[] = [
    {
      key: 'address',
      title: t`Adresse`,
      render: (row) => (
        <span className="min-w-0">
          <span className="block break-all">{row.address}</span>
          {row.detail && <span className="block text-xs break-words text-faint">{row.detail}</span>}
        </span>
      ),
      sort: (row) => row.address,
    },
    {
      key: 'reason',
      title: t`Grund`,
      cell: 'text-soft whitespace-nowrap',
      render: (row) => REASONS[row.reason],
      sort: (row) => row.reason,
    },
    ...(items.some((entry) => entry.scope)
      ? [
          {
            key: 'scope',
            title: t`Gilt für`,
            className: 'max-md:hidden',
            cell: 'text-soft',
            render: (row: ServiceSuppressed) => row.scope ?? t`Alles`,
          },
        ]
      : []),
    {
      key: 'at',
      title: t`Seit`,
      align: 'right',
      className: 'max-sm:hidden',
      cell: 'text-soft whitespace-nowrap',
      render: (row) => (row.at ? date(row.at) : '–'),
      sort: (row) => row.at,
    },
    ...(admin && can.unsuppress
      ? [
          {
            key: 'remove',
            title: '',
            align: 'right' as const,
            className: 'w-24',
            render: (row: ServiceSuppressed) => (
              <Confirm
                trigger={<Button look="quiet" className="-my-1 -mr-2 h-7 px-2">{t`Entfernen`}</Button>}
                title={t`${row.address} entfernen?`}
                text={t`${item.name} sendet dann wieder an diese Adresse. Kommt erneut ein Bounce oder eine Beschwerde, schadet das deinem Ruf.`}
                action={t`Von der Sperrliste nehmen`}
                onConfirm={() => remove.mutateAsync(row.id).then(() => notify(t`Von der Sperrliste genommen`, row.address), complain)}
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
          notify(t`Auf die Sperrliste gesetzt`, address)
          setAddress('')
        },
        onError: complain,
      },
    )
  }

  return (
    <Section title={t`Sperrliste`} note={plural(items.length, t`Adresse`, t`Adressen`)}>
      {(items.length > 0 || (admin && can.suppress)) && (
        <div className="mb-5 flex flex-wrap items-center gap-2">
          {items.length > 0 && (
            <SearchField
              value={q ?? ''}
              onChange={(value) => setFilters({ q: value }, { replace: true })}
              placeholder={t`Adresse suchen`}
              className="w-full sm:w-64"
            />
          )}
          {admin && can.suppress && (
            <form onSubmit={submit} className="ml-auto flex flex-wrap items-center gap-2">
              <Input
                type="email"
                required
                aria-label={t`Adresse sperren`}
                placeholder={t`Adresse sperren`}
                value={address}
                onChange={(event) => setAddress(event.target.value)}
                className="h-8 w-56"
              />
              <Select
                label={t`Grund`}
                value={reason}
                onChange={setReason}
                options={[
                  { value: 'bounce', label: REASONS.bounce },
                  { value: 'complaint', label: REASONS.complaint },
                ]}
              />
              <Button type="submit" busy={add.isPending}>{t`Hinzufügen`}</Button>
            </form>
          )}
        </div>
      )}
      {shown.length === 0 ? (
        <Empty title={q && items.length > 0 ? t`Diese Adresse ist nicht gesperrt` : t`Die Sperrliste ist leer`} />
      ) : (
        <>
          <Table dense label={t`Sperrliste`} rows={shown.slice(0, limit)} columns={columns} id={(row) => row.id} />
          {shown.length > limit && <Button className="mt-5" onClick={() => setLimit(limit + 100)}>{t`Weitere zeigen`}</Button>}
        </>
      )}
    </Section>
  )
}
