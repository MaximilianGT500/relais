import { useState, type SubmitEvent } from 'react'
import type { MailAlias, MailDomain } from '@shared/types.ts'
import type { MailboxOverview } from '@shared/views.ts'
import { useAdmin } from '../../app/session.tsx'
import { send, useSend } from '../../lib/api.ts'
import { Button, Field, Input, Select } from '../../ui/controls.tsx'
import { Empty } from '../../ui/layout.tsx'
import { Dot } from '../../ui/marks.tsx'
import { Confirm, Dialog, complain, notify } from '../../ui/overlay.tsx'
import { Table, type Column } from '../../ui/table.tsx'
import { Toggle } from './form.tsx'

const TARGETS: { value: MailAlias['target']; label: string; hint: string }[] = [
  { value: 'forward', label: 'Weiterleiten', hint: 'An ein oder mehrere Postfächer' },
  { value: 'discard', label: 'Verwerfen', hint: 'Annehmen und sofort löschen' },
  { value: 'spam', label: 'Als Spam lernen', hint: 'Zum Trainieren von Rspamd' },
  { value: 'ham', label: 'Als erwünscht lernen', hint: 'Zum Trainieren von Rspamd' },
]

const TOUCHES = ['mailboxes', 'domains']

export function targetText(alias: MailAlias): string {
  if (alias.target === 'forward') return alias.goto.join(', ')
  return { discard: 'Wird verworfen', spam: 'Wird als Spam gelernt', ham: 'Wird als erwünscht gelernt' }[alias.target]
}

const columns: Column<MailAlias>[] = [
  {
    key: 'address',
    title: 'Alias',
    className: 'w-[34%]',
    render: (alias) => (
      <span className="flex items-baseline gap-2.5">
        <Dot inline tone={alias.active ? 'ok' : 'off'} />
        <span className="min-w-0">
          <span className="block truncate">{alias.catchAll ? `Alles an ${alias.address}` : alias.address}</span>
          {(alias.comment || !alias.active) && (
            <span className="block truncate text-xs text-faint">
              {[alias.active ? null : 'Ausgeschaltet', alias.comment].filter(Boolean).join(', ')}
            </span>
          )}
        </span>
      </span>
    ),
    sort: (alias) => alias.address,
  },
  {
    key: 'goto',
    title: 'Ziel',
    className: 'max-sm:pr-0',
    render: (alias) => <span className={alias.target === 'forward' ? undefined : 'text-soft'}>{targetText(alias)}</span>,
    sort: targetText,
  },
  {
    key: 'sender',
    title: 'Als Absender',
    align: 'right',
    className: 'w-32 max-md:hidden',
    cell: 'text-soft',
    render: (alias) => (alias.senderAllowed ? 'erlaubt' : <span className="text-faint">gesperrt</span>),
  },
]

function AliasForm({ alias, domains, onClose }: { alias: MailAlias | null; domains: MailDomain[]; onClose: () => void }) {
  const [address, setAddress] = useState(alias?.address ?? '')
  const [target, setTarget] = useState<MailAlias['target']>(alias?.target ?? 'forward')
  const [goto, setGoto] = useState(alias?.goto.join('\n') ?? '')
  const [active, setActive] = useState(alias?.active ?? true)
  const [senderAllowed, setSenderAllowed] = useState(alias?.senderAllowed ?? true)
  const [comment, setComment] = useState(alias?.comment ?? '')
  const [error, setError] = useState<string | null>(null)
  const save = useSend(() => {
    const input = {
      address: address.trim(),
      target,
      goto: target === 'forward' ? [...new Set(goto.split(/[\s,;]+/).filter(Boolean))] : [],
      active,
      senderAllowed,
      comment: comment.trim(),
    }
    return alias ? send('PUT', `aliases/${alias.id}`, input) : send('POST', 'aliases', input)
  }, TOUCHES)
  const remove = useSend(() => send('DELETE', `aliases/${alias!.id}`), TOUCHES)
  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError(null)
    save.mutate(undefined, {
      onSuccess: () => {
        notify(alias ? 'Alias gespeichert' : 'Alias angelegt', address.trim())
        onClose()
      },
      onError: (problem) => setError(problem.message),
    })
  }
  if (alias?.group)
    return (
      <p className="text-soft">
        Diesen Alias verwaltet die Gruppe „{alias.group}“ in Mailcow. Er führt zu {targetText(alias)} und lässt sich nur dort ändern.
      </p>
    )
  const example = domains.find((entry) => address.endsWith(`@${entry.name}`))?.name ?? alias?.domain ?? domains[0]?.name ?? 'example.com'
  return (
    <form onSubmit={submit} className="grid gap-5">
      <Field label="Adresse" hint={`Mit @${example} fängst du alles auf, was an unbekannte Adressen dieser Domain geht.`}>
        {(id) => (
          <Input id={id} required value={address} placeholder={`info@${example}`} onChange={(event) => setAddress(event.target.value)} />
        )}
      </Field>
      <Field label="Was mit der E-Mail passiert">
        {() => <Select label="Ziel" className="h-9" value={target} options={TARGETS} onChange={setTarget} />}
      </Field>
      {target === 'forward' && (
        <Field label="An" hint="Eine Adresse je Zeile">
          {(id) => (
            <textarea
              id={id}
              required
              rows={Math.min(8, Math.max(3, goto.split('\n').length))}
              spellCheck={false}
              value={goto}
              placeholder={`emi@${example}`}
              onChange={(event) => setGoto(event.target.value)}
              className="w-full resize-y rounded-md border border-edge bg-transparent px-3 py-2 text-sm placeholder:text-faint hover:border-faint focus-visible:outline-offset-0"
            />
          )}
        </Field>
      )}
      <Field label="Kommentar, freiwillig">
        {(id) => <Input id={id} maxLength={160} value={comment} onChange={(event) => setComment(event.target.value)} />}
      </Field>
      <Toggle label="Aktiv" checked={active} onChange={setActive} />
      <Toggle
        label="Als Absender erlauben"
        hint="Die Empfänger dürfen mit dieser Adresse auch E-Mails verschicken."
        checked={senderAllowed}
        onChange={setSenderAllowed}
      />
      {error && (
        <p role="alert" className="text-sm text-fail">
          {error}
        </p>
      )}
      <div className="mt-1 flex flex-wrap items-center justify-end gap-2">
        {alias && (
          <span className="mr-auto">
            <Confirm
              trigger={
                <Button look="danger" busy={remove.isPending}>
                  Löschen
                </Button>
              }
              title={`${alias.address} löschen?`}
              text="E-Mails an diese Adresse werden danach abgewiesen."
              action="Alias löschen"
              onConfirm={() =>
                remove.mutateAsync(undefined).then(() => {
                  notify('Alias gelöscht', alias.address)
                  onClose()
                }, complain)
              }
            />
          </span>
        )}
        <Button look="quiet" onClick={onClose}>
          Abbrechen
        </Button>
        <Button type="submit" look="solid" busy={save.isPending}>
          {alias ? 'Speichern' : 'Alias anlegen'}
        </Button>
      </div>
    </form>
  )
}

export function Aliases({
  data,
  shown,
  editing,
  setEditing,
}: {
  data: MailboxOverview
  shown: MailAlias[]
  editing: MailAlias | 'new' | null
  setEditing: (alias: MailAlias | 'new' | null) => void
}) {
  const admin = useAdmin()
  return (
    <>
      {shown.length === 0 ? (
        <Empty title={data.aliases.length === 0 ? 'Noch keine Aliasse' : 'Kein Alias passt zu dieser Suche'}>
          {data.aliases.length === 0 && 'Mit einem Alias bekommt ein Postfach eine weitere Adresse.'}
        </Empty>
      ) : (
        <Table
          dense
          fixed
          label="Aliasse"
          rows={shown}
          columns={columns}
          id={(alias) => String(alias.id)}
          {...(admin && data.writable !== false ? { onOpen: setEditing } : {})}
        />
      )}
      <Dialog open={editing !== null} onClose={() => setEditing(null)} title={editing === 'new' ? 'Alias anlegen' : 'Alias bearbeiten'}>
        {editing && <AliasForm alias={editing === 'new' ? null : editing} domains={data.domains} onClose={() => setEditing(null)} />}
      </Dialog>
    </>
  )
}
