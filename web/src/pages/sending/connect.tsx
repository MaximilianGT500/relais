import { ExternalLink } from 'lucide-react'
import { useState, type ChangeEvent, type SubmitEvent } from 'react'
import { SERVICES, SERVICE_TYPES, type ServiceType } from '@shared/services.ts'
import type { ServiceItem } from '@shared/types.ts'
import { send, useSend } from '../../lib/api.ts'
import { say, speech, t } from '../../lib/i18n.ts'
import { useGo } from '../../lib/search.ts'
import { useBadges } from '../../lib/ways.ts'
import { Button, Field, Input, SecretInput, Select } from '../../ui/controls.tsx'
import { Confirm, Dialog, complain, notify } from '../../ui/overlay.tsx'
import { Steps } from '../settings/form.tsx'
import { Toggle } from '../mailboxes/form.tsx'
import { SesRights } from './ses.tsx'

const OPTIONS = SERVICE_TYPES.map((value) => ({ value, label: SERVICES[value].title })).toSorted((a, b) =>
  a.label.localeCompare(b.label, speech.locale),
)

export const TOUCHES = ['sending', 'badges', 'overview', 'domains', 'routes', 'settings']

const startOf = (type: ServiceType, item: ServiceItem | null) =>
  Object.fromEntries(
    SERVICES[type].fields.map((field) => {
      const known = item?.config[field.key]
      return [field.key, typeof known === 'string' ? known : (field.options?.[0]?.[0] ?? '')]
    }),
  )

function ServiceForm({ item, first, onClose }: { item: ServiceItem | null; first: ServiceType; onClose: () => void }) {
  const go = useGo()
  const [type, setType] = useState<ServiceType>(item?.type ?? first)
  const [name, setName] = useState(item?.name ?? '')
  const [enabled, setEnabled] = useState(item?.enabled ?? true)
  const [config, setConfig] = useState<Record<string, string>>(() => startOf(type, item))
  const [error, setError] = useState<string | null>(null)
  const info = SERVICES[type]
  const save = useSend(() => {
    const input = { type, name: name.trim(), enabled, config }
    return item ? send<{ id: number }>('PUT', `sending/${item.id}`, input) : send<{ id: number }>('POST', 'sending', input)
  }, TOUCHES)
  const remove = useSend(() => send('DELETE', `sending/${item!.id}`), TOUCHES)
  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError(null)
    save.mutate(undefined, {
      onSuccess: ({ id }) => {
        notify(item ? t`Verbindung gespeichert` : t`${name.trim() || info.title} ist verbunden`)
        onClose()
        if (!item) go(`/versand/${id}`)
      },
      onError: (problem) => setError(problem.message),
    })
  }
  return (
    <form onSubmit={submit} className="grid gap-5">
      {!item && (
        <Field label={t`Dienst`}>
          {() => (
            <Select
              label={t`Dienst`}
              className="h-9"
              value={type}
              options={OPTIONS}
              onChange={(next) => {
                setType(next)
                setConfig(startOf(next, null))
                setError(null)
              }}
            />
          )}
        </Field>
      )}
      <div className="grid gap-3 rounded-md border border-line p-4">
        <Steps items={info.steps.map(say)} />
        <a
          href={info.url}
          target="_blank"
          rel="noreferrer"
          className="inline-flex w-fit items-center gap-1.5 text-sm font-medium underline underline-offset-4"
        >
          {t`${info.title} öffnen`}
          <ExternalLink size={13} />
        </a>
        {type === 'ses' && <SesRights queue={config.events === 'queue'} />}
      </div>
      {info.fields.map((field) => {
        if (field.key === 'queueUrl' && config.events !== 'queue') return null
        const stored = item?.config[field.key]
        const kept = typeof stored === 'object' && stored.set
        const label = field.optional && field.key !== 'queueUrl' ? t`${field.label}, freiwillig` : field.label
        const change = (value: string) => setConfig({ ...config, [field.key]: value })
        const shared = {
          value: config[field.key] ?? '',
          placeholder: kept ? t`Gespeichert, zum Ändern neu eingeben` : field.placeholder,
          required: (!field.optional || field.key === 'queueUrl') && !kept,
          onChange: (event: ChangeEvent<HTMLInputElement>) => change(event.target.value),
        }
        return (
          <Field key={`${type} ${field.key}`} label={say(label)} hint={say(field.hint || undefined)}>
            {(id) =>
              field.options ? (
                <Select
                  label={say(field.label)}
                  className="h-9"
                  value={config[field.key] ?? ''}
                  options={field.options.map(([value, text]) => ({
                    value,
                    label: type === 'ses' && field.key === 'region' ? `${say(text)}, ${value}` : say(text),
                  }))}
                  onChange={change}
                />
              ) : field.secret ? (
                <SecretInput id={id} {...shared} />
              ) : (
                <Input id={id} {...shared} />
              )
            }
          </Field>
        )
      })}
      <Field label={t`Name in Relais, freiwillig`} hint={t`Hilft, wenn du mehrere Konten beim selben Dienst hast.`}>
        {(id) => <Input id={id} value={name} maxLength={60} placeholder={info.title} onChange={(event) => setName(event.target.value)} />}
      </Field>
      {item && (
        <Toggle label={t`Aktiv`} hint={t`Ausgeschaltet fragt Relais den Dienst nicht mehr ab.`} checked={enabled} onChange={setEnabled} />
      )}
      {error && (
        <p role="alert" className="text-sm text-fail">
          {error}
        </p>
      )}
      <div className="mt-1 flex flex-wrap items-center justify-end gap-2">
        {item && (
          <span className="mr-auto">
            <Confirm
              trigger={<Button look="danger" busy={remove.isPending}>{t`Trennen`}</Button>}
              title={t`${item.name} trennen?`}
              text={t`Relais löscht die Zugangsdaten und fragt den Dienst nicht mehr ab. Schon erfasste Nachrichten bleiben, beim Dienst selbst ändert sich nichts.`}
              action={t`Verbindung trennen`}
              onConfirm={() =>
                remove.mutateAsync(undefined).then(() => {
                  notify(t`Verbindung getrennt`, item.name)
                  onClose()
                  go('/versand')
                }, complain)
              }
            />
          </span>
        )}
        <Button look="quiet" onClick={onClose}>{t`Abbrechen`}</Button>
        <Button type="submit" look="solid" busy={save.isPending}>
          {item ? (enabled ? t`Prüfen und speichern` : t`Speichern`) : t`Verbinden`}
        </Button>
      </div>
    </form>
  )
}

export function ServiceDialog({ target, onClose }: { target: ServiceItem | 'new' | null; onClose: () => void }) {
  const first = useBadges().data?.unconnected[0] ?? 'ses'
  return (
    <Dialog
      open={target !== null}
      onClose={onClose}
      title={target === 'new' ? t`Versanddienst verbinden` : target ? t`${target.name} bearbeiten` : ''}
    >
      {target && <ServiceForm item={target === 'new' ? null : target} first={first} onClose={onClose} />}
    </Dialog>
  )
}
