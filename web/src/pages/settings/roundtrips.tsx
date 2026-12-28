import { Plus } from 'lucide-react'
import { useState, type ReactNode, type SubmitEvent } from 'react'
import { isSlow } from '@shared/roundtrips.ts'
import type { Text } from '@shared/speech.ts'
import type { RoundtripItem, RoundtripRun } from '@shared/types.ts'
import { send, useApi, useSend } from '../../lib/api.ts'
import { ago, plural, span } from '../../lib/format.ts'
import { say, t } from '../../lib/i18n.ts'
import { Button, Field, Input, SecretInput, Switch } from '../../ui/controls.tsx'
import { Empty, Loaded } from '../../ui/layout.tsx'
import { CheckMark } from '../../ui/marks.tsx'
import { Confirm, Dialog, complain, notify } from '../../ui/overlay.tsx'

const TOUCHES = ['roundtrips', 'services', 'routes', 'settings', 'badges']

type Config = Omit<RoundtripItem['config'], 'smtpPassword' | 'imapPassword'> & { smtpPassword: string; imapPassword: string }

interface Draft {
  name: string
  enabled: boolean
  config: Config
}

interface Target {
  id: number | null
  copy: RoundtripItem | null
  draft: Draft
}

const FRESH: Draft = {
  name: '',
  enabled: true,
  config: {
    minutes: 30,
    seconds: 120,
    smtpHost: '',
    smtpPort: 587,
    smtpSecure: false,
    smtpUser: '',
    smtpPassword: '',
    from: '',
    to: '',
    imapHost: '',
    imapPort: 993,
    imapSecure: true,
    imapUser: '',
    imapPassword: '',
    insecure: false,
  },
}

const draftOf = ({ name, enabled, config }: RoundtripItem): Draft => ({
  name,
  enabled,
  config: { ...config, smtpPassword: '', imapPassword: '' },
})

export function runText(run: RoundtripRun, seconds: number): { state: 'ok' | 'warn' | 'fail'; text: string } {
  if (!run.ok) return { state: 'fail', text: run.fault === 'receive' ? t`Ziel nicht erreichbar` : t`Nicht angekommen` }
  const took = span(run.deliverMs ?? 0)
  if (run.spam) return { state: 'warn', text: t`Im Spam-Ordner nach ${took}` }
  if (isSlow(run, seconds)) return { state: 'warn', text: t`Langsam, nach ${took}` }
  return { state: 'ok', text: t`Angekommen nach ${took}` }
}

function Toggle({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string
  hint?: ReactNode
  checked: boolean
  onChange: (on: boolean) => void
}) {
  return (
    <div className="flex items-start justify-between gap-6">
      <div>
        <div className="text-sm font-medium">{label}</div>
        {hint && <div className="max-w-prose text-xs text-faint">{hint}</div>}
      </div>
      <Switch label={label} checked={checked} onChange={onChange} />
    </div>
  )
}

function RoundtripForm({ target, onClose }: { target: Target; onClose: () => void }) {
  const [draft, setDraft] = useState(target.draft)
  const [error, setError] = useState<string | null>(null)
  const { config } = draft
  const set = (patch: Partial<Config>) => setDraft((before) => ({ ...before, config: { ...before.config, ...patch } }))
  const save = useSend(
    () =>
      send<{ id: number }>(target.id === null ? 'POST' : 'PUT', target.id === null ? 'roundtrips' : `roundtrips/${target.id}`, {
        ...draft,
        copy: target.copy?.id ?? null,
      }),
    TOUCHES,
  )
  const remove = useSend(() => send('DELETE', `roundtrips/${target.id}`), TOUCHES)
  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError(null)
    save.mutate(undefined, {
      onSuccess: () => {
        notify(target.id === null ? t`Testnachricht angelegt` : t`Testnachricht gespeichert`, draft.name || config.to)
        onClose()
      },
      onError: (problem) => setError(problem.message),
    })
  }
  const text = (
    key: 'smtpHost' | 'smtpUser' | 'from' | 'to' | 'imapHost' | 'imapUser',
    label: string,
    placeholder: string,
    required = false,
    hint?: string,
  ) => (
    <Field label={label} hint={hint}>
      {(id) => (
        <Input
          id={id}
          required={required}
          placeholder={placeholder}
          value={config[key]}
          onChange={(event) => set({ [key]: event.target.value })}
        />
      )}
    </Field>
  )
  const amount = (
    key: 'minutes' | 'seconds' | 'smtpPort' | 'imapPort',
    label: string,
    min: number,
    max: number,
    unit?: string,
    hint?: string,
  ) => (
    <Field label={label} hint={hint}>
      {(id) => (
        <span className="flex items-center gap-2.5 text-sm text-soft">
          <Input
            id={id}
            type="number"
            required
            min={min}
            max={max}
            value={String(config[key] || '')}
            onChange={(event) => set({ [key]: Number(event.target.value) })}
            className="num w-24 text-right text-ink"
          />
          {unit}
        </span>
      )}
    </Field>
  )
  const secret = (key: 'smtpPassword' | 'imapPassword') => (
    <Field label={t`Passwort`}>
      {(id) => (
        <SecretInput
          id={id}
          stored={target.id !== null || target.copy !== null}
          value={config[key]}
          onChange={(event) => set({ [key]: event.target.value })}
        />
      )}
    </Field>
  )
  return (
    <form onSubmit={submit} className="grid gap-5">
      <Field label={t`Name`} hint={t`Steht in Alarmen und Listen. Leer lassen, um die Zieladresse zu nehmen.`}>
        {(id) => (
          <Input
            id={id}
            maxLength={80}
            placeholder={t`Über Scaleway`}
            value={draft.name}
            onChange={(event) => setDraft({ ...draft, name: event.target.value })}
          />
        )}
      </Field>
      <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
        {amount('minutes', t`Abstand`, 5, 1440, t`Minuten`)}
        {amount('seconds', t`Zu langsam ab`, 5, 240, t`Sekunden`)}
      </div>
      <h3 className="mt-2 font-medium">{t`Senden`}</h3>
      <div className="grid grid-cols-[minmax(0,1fr)_96px] gap-3">
        {text('smtpHost', t`SMTP-Server`, 'mail.example.com', true)}
        {amount('smtpPort', t`Port`, 1, 65535)}
      </div>
      <Toggle
        label={t`Verbindung sofort verschlüsseln`}
        hint={t`Üblich bei Port 465. Ohne diese Einstellung nutzt Relais STARTTLS.`}
        checked={config.smtpSecure}
        onChange={(smtpSecure) => set({ smtpSecure })}
      />
      <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
        {text('smtpUser', t`Benutzer`, 'test@example.com')}
        {secret('smtpPassword')}
      </div>
      {text('from', t`Absender`, 'test@example.com', false, t`Leer lassen, um den Benutzer zu nehmen.`)}
      <h3 className="mt-2 font-medium">{t`Empfangen`}</h3>
      {text('to', t`Zieladresse`, 'lea@example.net', true)}
      <div className="grid grid-cols-[minmax(0,1fr)_96px] gap-3">
        {text('imapHost', t`IMAP-Server`, 'imap.example.net', true)}
        {amount('imapPort', t`Port`, 1, 65535)}
      </div>
      <Toggle label={t`Verbindung sofort verschlüsseln`} checked={config.imapSecure} onChange={(imapSecure) => set({ imapSecure })} />
      <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
        {text('imapUser', t`Benutzer`, 'lea@example.net')}
        {secret('imapPassword')}
      </div>
      <Toggle label={t`Selbst signiertes Zertifikat erlauben`} checked={config.insecure} onChange={(insecure) => set({ insecure })} />
      {error && (
        <p role="alert" className="text-sm text-fail">
          {error}
        </p>
      )}
      <div className="mt-1 flex flex-wrap items-center justify-end gap-2">
        {target.id !== null && (
          <span className="mr-auto">
            <Confirm
              trigger={<Button look="danger" busy={remove.isPending}>{t`Löschen`}</Button>}
              title={t`${target.draft.name} löschen?`}
              text={t`Relais verschickt diese Testnachricht nicht mehr und löscht ihren Verlauf und die Zugangsdaten.`}
              action={t`Testnachricht löschen`}
              onConfirm={() =>
                remove.mutateAsync(undefined).then(() => {
                  notify(t`Testnachricht gelöscht`, target.draft.name)
                  onClose()
                }, complain)
              }
            />
          </span>
        )}
        <Button look="quiet" onClick={onClose}>{t`Abbrechen`}</Button>
        <Button type="submit" look="solid" busy={save.isPending}>
          {target.id === null ? t`Testnachricht anlegen` : t`Speichern`}
        </Button>
      </div>
    </form>
  )
}

function Row({ item, onEdit, onCopy }: { item: RoundtripItem; onEdit: () => void; onCopy: () => void }) {
  const toggle = useSend((enabled: boolean) => send('PUT', `roundtrips/${item.id}`, { name: item.name, enabled }), TOUCHES)
  const run = useSend(() => send<{ message: Text }>('POST', `roundtrips/${item.id}/run`), TOUCHES)
  const { config, last } = item
  const result = last ? runText(last, config.seconds) : null
  return (
    <li className="grid grid-cols-1 items-start gap-x-6 gap-y-3 border-b border-line py-4 lg:grid-cols-[minmax(0,1fr)_auto]">
      <div className="flex min-w-0 items-start gap-2.5">
        <CheckMark state={item.enabled && result ? result.state : 'unknown'} className="mt-1.5" />
        <div className="min-w-0">
          <p className="font-medium break-words">{item.name}</p>
          <p className="text-sm break-words text-soft">{t`${config.from} an ${config.to}, alle ${plural(config.minutes, t`Minute`, t`Minuten`)}`}</p>
          <p className="text-sm break-words text-faint">
            {!item.enabled ? t`Ausgeschaltet` : last && result ? `${result.text}, ${ago(last.at)}` : t`Noch nicht verschickt`}
          </p>
          {item.enabled && last?.error && <p className="text-sm break-words text-fail">{say(last.error)}</p>}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1 max-lg:pl-[10px]">
        <Button
          look="quiet"
          busy={run.isPending}
          disabled={!item.enabled}
          onClick={() => run.mutate(undefined, { onSuccess: ({ message }) => notify(item.name, say(message)), onError: complain })}
        >{t`Testen`}</Button>
        <Button look="quiet" onClick={onEdit}>{t`Bearbeiten`}</Button>
        <Button look="quiet" onClick={onCopy}>{t`Duplizieren`}</Button>
        <span className="ml-2">
          <Switch
            label={t`${item.name} einschalten`}
            checked={item.enabled}
            onChange={(enabled) => toggle.mutate(enabled, { onError: complain })}
          />
        </span>
      </div>
    </li>
  )
}

export function RoundtripsPanel() {
  const [target, setTarget] = useState<Target | null>(null)
  const items = useApi<{ items: RoundtripItem[] }>('roundtrips', {}, { every: 20_000 })
  return (
    <section className="max-w-4xl">
      <h2 className="text-lg font-medium">{t`Testnachrichten`}</h2>
      <p className="mt-1 max-w-prose text-soft">{t`Relais verschickt regelmäßig eine Nachricht, wartet am Ziel darauf und misst die Laufzeit. So merkst du einen Ausfall, bevor sich jemand meldet. Mit einer Testnachricht je Versandweg siehst du, welcher davon hängt.`}</p>
      <div className="mt-7">
        <Loaded query={items}>
          {(data) =>
            data.items.length === 0 ? (
              <Empty
                title={t`Noch keine Testnachricht`}
              >{t`Du brauchst ein Postfach auf deinem Mailserver zum Senden und eines bei einem anderen Anbieter zum Empfangen. Relais löscht seine Testnachrichten dort wieder.`}</Empty>
            ) : (
              <ul className="border-t border-line">
                {data.items.map((item) => (
                  <Row
                    key={item.id}
                    item={item}
                    onEdit={() => setTarget({ id: item.id, copy: null, draft: draftOf(item) })}
                    onCopy={() => setTarget({ id: null, copy: item, draft: { ...draftOf(item), name: '' } })}
                  />
                ))}
              </ul>
            )
          }
        </Loaded>
        <Button
          className="mt-5"
          icon={<Plus size={14} />}
          onClick={() => setTarget({ id: null, copy: null, draft: FRESH })}
        >{t`Testnachricht anlegen`}</Button>
        <p className="mt-6 max-w-prose text-sm text-faint">{t`Soll eine Testnachricht einen Versandweg überwachen, nimm als Absender ein eigenes Postfach, über das sonst niemand schreibt.`}</p>
      </div>
      <Dialog
        open={target !== null}
        onClose={() => setTarget(null)}
        title={
          target?.id === null ? (target.copy ? t`${target.copy.name} duplizieren` : t`Testnachricht anlegen`) : t`Testnachricht bearbeiten`
        }
        width="max-w-xl"
      >
        {target && <RoundtripForm key={`${target.id} ${target.copy?.id}`} target={target} onClose={() => setTarget(null)} />}
      </Dialog>
    </section>
  )
}
