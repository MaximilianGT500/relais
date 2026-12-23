import { ExternalLink } from 'lucide-react'
import { useState, type ChangeEvent, type SubmitEvent } from 'react'
import { DNS_PROVIDERS, type DnsAccount, type DnsProviderId } from '@shared/dns.ts'
import { send, useSend } from '../../lib/api.ts'
import { plural } from '../../lib/format.ts'
import { Button, Field, Input, SecretInput, Select } from '../../ui/controls.tsx'
import { Dialog, notify } from '../../ui/overlay.tsx'
import { Steps } from '../settings/form.tsx'

const OPTIONS = (Object.keys(DNS_PROVIDERS) as DnsProviderId[])
  .map((value) => ({ value, label: DNS_PROVIDERS[value].title, ...(DNS_PROVIDERS[value].note ? { hint: DNS_PROVIDERS[value].note } : {}) }))
  .toSorted((a, b) => a.label.localeCompare(b.label, 'de'))

export type Connecting = { provider: DnsProviderId | null } | { account: DnsAccount }

function ConnectForm({ target, onClose }: { target: Connecting; onClose: () => void }) {
  const account = 'account' in target ? target.account : null
  const suggested = 'provider' in target ? target.provider : null
  const [provider, setProvider] = useState<DnsProviderId>(account?.provider ?? suggested ?? 'cloudflare')
  const [name, setName] = useState(account?.name ?? '')
  const [config, setConfig] = useState<Record<string, string>>(() =>
    Object.fromEntries(Object.entries(account?.config ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === 'string')),
  )
  const [error, setError] = useState<string | null>(null)
  const info = DNS_PROVIDERS[provider]
  const save = useSend(() => {
    const input = { provider, name: name.trim(), config }
    return account ? send<DnsAccount>('PUT', `dns/accounts/${account.id}`, input) : send<DnsAccount>('POST', 'dns/accounts', input)
  }, ['dns/accounts', 'domains', 'badges', 'settings'])
  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError(null)
    save.mutate(undefined, {
      onSuccess: (saved) => {
        notify(
          account ? 'Verbindung gespeichert' : `${saved.name} ist verbunden`,
          saved.zones.length === 0
            ? 'In diesem Konto liegt noch keine deiner Domains.'
            : `${plural(saved.zones.length, 'Zone', 'Zonen')}: ${saved.zones.slice(0, 4).join(', ')}${saved.zones.length > 4 ? ' und weitere' : ''}`,
        )
        onClose()
      },
      onError: (problem) => setError(problem.message),
    })
  }
  return (
    <form onSubmit={submit} className="grid gap-5">
      {!account && (
        <Field label="Anbieter">
          {() => (
            <Select
              label="Anbieter"
              className="h-9"
              value={provider}
              options={OPTIONS}
              onChange={(next) => {
                setProvider(next)
                setConfig({})
                setError(null)
              }}
            />
          )}
        </Field>
      )}
      <div className="grid gap-3 rounded-md border border-line p-4">
        <Steps items={info.steps} />
        {info.url && (
          <a
            href={info.url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex w-fit items-center gap-1.5 text-sm font-medium underline underline-offset-4"
          >
            {info.title} öffnen
            <ExternalLink size={13} />
          </a>
        )}
      </div>
      {info.fields.map((field) => {
        const stored = account?.config[field.key]
        const kept = typeof stored === 'object' && stored.set
        const shared = {
          value: config[field.key] ?? '',
          placeholder: kept ? 'Gespeichert, zum Ändern neu eingeben' : field.placeholder,
          required: !field.optional && !kept,
          onChange: (event: ChangeEvent<HTMLInputElement>) => setConfig({ ...config, [field.key]: event.target.value }),
        }
        return (
          <Field key={`${provider} ${field.key}`} label={field.optional ? `${field.label}, freiwillig` : field.label}>
            {(id) => (field.secret ? <SecretInput id={id} {...shared} /> : <Input id={id} {...shared} />)}
          </Field>
        )
      })}
      <Field label="Name in Relais, freiwillig" hint="Hilft, wenn du mehrere Konten beim selben Anbieter hast.">
        {(id) => <Input id={id} value={name} maxLength={60} placeholder={info.title} onChange={(event) => setName(event.target.value)} />}
      </Field>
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
          {account ? 'Prüfen und speichern' : 'Verbinden'}
        </Button>
      </div>
    </form>
  )
}

export function ConnectDialog({ target, onClose }: { target: Connecting | null; onClose: () => void }) {
  return (
    <Dialog
      open={target !== null}
      onClose={onClose}
      title={target && 'account' in target ? `${target.account.name} bearbeiten` : 'DNS-Anbieter verbinden'}
    >
      {target && <ConnectForm target={target} onClose={onClose} />}
    </Dialog>
  )
}
