import { Plus } from 'lucide-react'
import { useEffect, useState, type SubmitEvent } from 'react'
import { Link } from '@tanstack/react-router'
import type { ChannelItem, ChannelType, IncidentItem, RuleField, RuleItem, Severity } from '@shared/types.ts'
import type { IncidentOverview } from '@shared/views.ts'
import { useAdmin } from '../app/session.tsx'
import { send, useApi, useSend } from '../lib/api.ts'
import { ago, moment, plural, span, stamp } from '../lib/format.ts'
import { useFilters } from '../lib/search.ts'
import { Button, Checkbox, Field, Input, SecretInput, Select, Switch } from '../ui/controls.tsx'
import { cx } from '../ui/cx.ts'
import { Empty, Loaded, Page, Section, Tabs } from '../ui/layout.tsx'
import { CheckMark, SeverityMark, severityTitle } from '../ui/marks.tsx'
import { Confirm, Dialog, complain, notify } from '../ui/overlay.tsx'
import { Table, type Column } from '../ui/table.tsx'

const TOUCHES = ['incidents', 'badges', 'overview']

function Open({ data }: { data: IncidentOverview }) {
  const admin = useAdmin()
  const ack = useSend((input: { id: number; done: boolean }) => send('POST', `incidents/${input.id}/ack`, { done: input.done }), TOUCHES)
  if (data.open.length === 0)
    return <Empty title="Nichts offen">Relais prüft alle 30 Sekunden. Sobald eine Regel anschlägt, steht es hier.</Empty>
  return (
    <ul>
      {data.open.map((incident) => {
        const [path = '/', query = ''] = (incident.link ?? '').split('?')
        return (
          <li
            key={incident.id}
            className="grid grid-cols-[12px_minmax(0,1fr)] gap-x-4 gap-y-3 border-b border-line py-5 md:grid-cols-[12px_minmax(0,1fr)_auto]"
          >
            <span className="relative top-1">
              <SeverityMark severity={incident.severity} />
            </span>
            <div className="min-w-0">
              <h2 className={cx('text-lg font-medium', incident.ackAt !== null && 'text-soft')}>{incident.title}</h2>
              <p className="mt-0.5 max-w-prose text-soft">{incident.detail}</p>
              <p className="mt-2 text-sm text-faint">
                {severityTitle(incident.severity)}, seit {span(Date.now() - incident.openedAt)}
                {incident.ackAt !== null && `, gesehen von ${incident.ackBy}`}
              </p>
            </div>
            <div className="flex items-start gap-2 max-md:col-start-2">
              {incident.link && (
                <Link
                  to={path}
                  search={Object.fromEntries(new URLSearchParams(query)) as never}
                  className="inline-flex h-8 items-center rounded-md border border-edge px-3 text-sm font-medium hover:border-faint hover:bg-raise"
                >
                  Ansehen
                </Link>
              )}
              {admin && (
                <Button
                  look="quiet"
                  disabled={ack.isPending}
                  onClick={() => ack.mutate({ id: incident.id, done: incident.ackAt === null }, { onError: complain })}
                >
                  {incident.ackAt === null ? 'Als gesehen markieren' : 'Wieder als neu markieren'}
                </Button>
              )}
            </div>
          </li>
        )
      })}
    </ul>
  )
}

function Amount({
  field,
  value,
  disabled,
  onSave,
}: {
  field: RuleField
  value: number
  disabled: boolean
  onSave: (value: number) => void
}) {
  const [draft, setDraft] = useState(String(value))
  useEffect(() => setDraft(String(value)), [value])
  const commit = () => {
    const next = Number(draft.replace(',', '.'))
    if (!Number.isFinite(next) || draft.trim() === '') return setDraft(String(value))
    const safe = Math.min(field.max, Math.max(field.min, next))
    setDraft(String(safe))
    if (safe !== value) onSave(safe)
  }
  return (
    <label className="inline-flex items-center gap-2 text-sm text-soft">
      {field.label}
      <input
        type="number"
        inputMode="decimal"
        min={field.min}
        max={field.max}
        step={field.step}
        disabled={disabled}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => event.key === 'Enter' && event.currentTarget.blur()}
        className="num h-7 w-18 rounded-md border border-edge bg-transparent px-2 text-right text-ink hover:border-faint focus-visible:outline-offset-0 disabled:text-faint [&::-webkit-inner-spin-button]:hidden"
      />
      {field.unit}
    </label>
  )
}

const MUTES = [
  { value: '0', label: 'Nicht stumm' },
  { value: '1', label: 'Stumm für 1 Stunde' },
  { value: '8', label: 'Stumm für 8 Stunden' },
  { value: '24', label: 'Stumm für 1 Tag' },
  { value: '168', label: 'Stumm für 1 Woche' },
]

function Rule({ rule, channels }: { rule: RuleItem; channels: ChannelItem[] }) {
  const admin = useAdmin()
  const save = useSend(
    (patch: Partial<Pick<RuleItem, 'enabled' | 'severity' | 'params' | 'channels' | 'mutedUntil'>>) =>
      send<RuleItem>('PUT', `rules/${rule.type}`, patch),
    TOUCHES,
  )
  const update = (patch: Parameters<typeof save.mutate>[0]) => save.mutate(patch, { onError: complain })
  const muted = rule.mutedUntil !== null && rule.mutedUntil > Date.now()
  return (
    <li className="grid grid-cols-[36px_minmax(0,1fr)] gap-x-4 border-b border-line py-4">
      <Switch label={rule.title} checked={rule.enabled} disabled={!admin || save.isPending} onChange={(enabled) => update({ enabled })} />
      <div className="min-w-0">
        <div className="flex flex-wrap items-baseline gap-x-3">
          <h3 className={cx('font-medium', !rule.enabled && 'text-soft')}>{rule.title}</h3>
          {rule.open > 0 && <span className="text-sm text-fail">{rule.open} offen</span>}
        </div>
        <p className="max-w-prose text-sm text-soft">{rule.description}</p>
        {rule.enabled && (
          <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-2">
            {rule.fields.map((field) => (
              <Amount
                key={field.key}
                field={field}
                value={rule.params[field.key] ?? field.min}
                disabled={!admin}
                onSave={(value) => update({ params: { ...rule.params, [field.key]: value } })}
              />
            ))}
            <div className="-ml-3 flex flex-wrap items-center">
              {admin ? (
                <>
                  <Select
                    quiet
                    label="Dringlichkeit"
                    value={rule.severity}
                    onChange={(severity: Severity) => update({ severity })}
                    options={[
                      { value: 'critical', label: 'Kritisch' },
                      { value: 'warning', label: 'Warnung' },
                      { value: 'info', label: 'Hinweis' },
                    ]}
                  />
                  <Select
                    quiet
                    label="Stummschalten"
                    value={muted ? 'muted' : '0'}
                    onChange={(value) =>
                      value !== 'muted' && update({ mutedUntil: value === '0' ? null : Date.now() + Number(value) * 3_600_000 })
                    }
                    options={muted ? [{ value: 'muted', label: `Stumm bis ${moment(rule.mutedUntil!)}` }, ...MUTES] : MUTES}
                  />
                </>
              ) : (
                <span className="pl-3 text-sm text-faint">{severityTitle(rule.severity)}</span>
              )}
              {channels.length > 0 && (
                <span className="flex flex-wrap items-center gap-x-4 gap-y-1 pl-3 text-sm text-soft">
                  {channels.map((channel) => {
                    const active = rule.channels.includes(channel.id)
                    return (
                      <label key={channel.id} className="flex cursor-pointer items-center gap-2">
                        <Checkbox
                          label={channel.name}
                          checked={active}
                          onChange={(next) =>
                            admin &&
                            update({ channels: next ? [...rule.channels, channel.id] : rule.channels.filter((id) => id !== channel.id) })
                          }
                        />
                        {channel.name}
                      </label>
                    )
                  })}
                </span>
              )}
            </div>
          </div>
        )}
      </div>
    </li>
  )
}

function Rules({ data }: { data: IncidentOverview }) {
  const groups = [...new Set(data.rules.map((rule) => rule.group))]
  return (
    <>
      {data.channels.length === 0 && (
        <p className="max-w-prose pt-6 text-soft">
          Alarme erscheinen bisher nur hier in Relais. Lege unter „Kanäle“ fest, wohin sie zusätzlich gehen sollen, zum Beispiel nach
          Discord oder auf dein Handy.
        </p>
      )}
      <div className="pt-8">
        {groups.map((group) => (
          <Section key={group} title={group} className="border-t-0 pt-0">
            <ul className="-mt-2 max-w-4xl border-t border-line">
              {data.rules
                .filter((rule) => rule.group === group)
                .map((rule) => (
                  <Rule key={rule.type} rule={rule} channels={data.channels} />
                ))}
            </ul>
          </Section>
        ))}
      </div>
    </>
  )
}

function Editor({ channel, types, onClose }: { channel: ChannelItem | 'new'; types: IncidentOverview['types']; onClose: () => void }) {
  const existing = channel === 'new' ? null : channel
  const [type, setType] = useState<ChannelType>(existing?.type ?? 'discord')
  const [name, setName] = useState(existing?.name ?? '')
  const [digest, setDigest] = useState(existing?.digest ?? false)
  const [config, setConfig] = useState<Record<string, string>>(() =>
    Object.fromEntries(Object.entries(existing?.config ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === 'string')),
  )
  const [error, setError] = useState<string | null>(null)
  const definition = types.find((entry) => entry.type === type)!
  const save = useSend(() => {
    const input = { type, name: name.trim() || definition.title, enabled: existing?.enabled ?? true, digest, config }
    return existing ? send('PUT', `channels/${existing.id}`, input) : send('POST', 'channels', input)
  }, ['incidents'])
  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError(null)
    save.mutate(undefined, {
      onSuccess: () => {
        notify(
          existing ? 'Kanal gespeichert' : 'Kanal angelegt',
          existing ? undefined : 'Schick gleich eine Testnachricht, um ihn zu prüfen.',
        )
        onClose()
      },
      onError: (problem) => setError(problem.message),
    })
  }
  return (
    <form onSubmit={submit} className="grid gap-4">
      {!existing && (
        <Field label="Art">
          {() => (
            <Select
              label="Art"
              className="h-9"
              value={type}
              onChange={(next) => {
                setType(next)
                setConfig({})
              }}
              options={types.map((entry) => ({ value: entry.type, label: entry.title }))}
            />
          )}
        </Field>
      )}
      <Field label="Name">
        {(id) => (
          <Input id={id} value={name} placeholder={definition.title} maxLength={60} onChange={(event) => setName(event.target.value)} />
        )}
      </Field>
      {definition.fields.map((field) => {
        const stored = existing?.config[field.key]
        const kept = typeof stored === 'object' && stored.set
        const shared = {
          value: config[field.key] ?? '',
          placeholder: kept ? 'Gespeichert, zum Ändern neu eingeben' : field.placeholder,
          required: !field.optional && !kept,
          onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
            const { [field.key]: _, ...rest } = config
            setConfig(kept && event.target.value === '' ? rest : { ...rest, [field.key]: event.target.value })
          },
        }
        return (
          <Field key={field.key} label={field.optional ? `${field.label}, freiwillig` : field.label}>
            {(id) => (field.secret ? <SecretInput id={id} {...shared} /> : <Input id={id} {...shared} />)}
          </Field>
        )
      })}
      <label className="flex items-center justify-between gap-6 border-t border-line pt-4 text-sm">
        <span>
          <span className="block font-medium">Tagesbericht</span>
          <span className="text-faint">Einmal am Tag Versand, Bounces und offene Alarme</span>
        </span>
        <Switch label="Tagesbericht" checked={digest} onChange={setDigest} />
      </label>
      {error && (
        <p role="alert" className="text-sm text-fail">
          {error}
        </p>
      )}
      <div className="mt-2 flex justify-end gap-2">
        <Button look="quiet" onClick={onClose}>
          Abbrechen
        </Button>
        <Button type="submit" look="solid" busy={save.isPending}>
          {existing ? 'Speichern' : 'Kanal anlegen'}
        </Button>
      </div>
    </form>
  )
}

function Channels({ data }: { data: IncidentOverview }) {
  const admin = useAdmin()
  const [editing, setEditing] = useState<ChannelItem | 'new' | null>(null)
  const test = useSend((id: number) => send('POST', `channels/${id}/test`), ['incidents'])
  const remove = useSend((id: number) => send('DELETE', `channels/${id}`), ['incidents'])
  const toggle = useSend(
    (channel: ChannelItem) =>
      send('PUT', `channels/${channel.id}`, {
        type: channel.type,
        name: channel.name,
        enabled: !channel.enabled,
        digest: channel.digest,
        config: {},
      }),
    ['incidents'],
  )
  return (
    <div className="pt-6">
      {admin && data.channels.length > 0 && (
        <Button className="mb-4" icon={<Plus size={14} />} onClick={() => setEditing('new')}>
          Kanal anlegen
        </Button>
      )}
      {data.channels.length === 0 ? (
        <Empty
          title="Noch kein Kanal"
          action={
            admin && (
              <Button look="solid" onClick={() => setEditing('new')}>
                Kanal anlegen
              </Button>
            )
          }
        >
          Alarme gehen auf Wunsch an Discord, Telegram, ntfy, Slack, E-Mail oder einen eigenen Webhook.
        </Empty>
      ) : (
        <ul className="border-t border-line">
          {data.channels.map((channel) => (
            <li key={channel.id} className="flex flex-wrap items-center gap-x-5 gap-y-2 border-b border-line py-3">
              <Switch
                label={channel.name}
                checked={channel.enabled}
                disabled={!admin}
                onChange={() => toggle.mutate(channel, { onError: complain })}
              />
              <div className="min-w-0 flex-1">
                <div className="font-medium">{channel.name}</div>
                <div
                  className={cx(
                    'text-sm',
                    channel.lastError && (!channel.lastOkAt || channel.lastErrorAt! > channel.lastOkAt) ? 'text-fail' : 'text-faint',
                  )}
                >
                  {data.types.find((entry) => entry.type === channel.type)?.title}
                  {channel.digest && ', mit Tagesbericht'}
                  {channel.lastError && (!channel.lastOkAt || channel.lastErrorAt! > channel.lastOkAt)
                    ? `, zuletzt fehlgeschlagen: ${channel.lastError}`
                    : channel.lastOkAt
                      ? `, zuletzt benutzt ${ago(channel.lastOkAt)}`
                      : ', noch nicht benutzt'}
                </div>
              </div>
              {admin && (
                <div className="flex gap-1">
                  <Button
                    busy={test.isPending && test.variables === channel.id}
                    onClick={() =>
                      test.mutate(channel.id, { onSuccess: () => notify('Testnachricht verschickt', channel.name), onError: complain })
                    }
                  >
                    Test schicken
                  </Button>
                  <Button look="quiet" onClick={() => setEditing(channel)}>
                    Bearbeiten
                  </Button>
                  <Confirm
                    trigger={<Button look="quiet">Löschen</Button>}
                    title={`${channel.name} löschen?`}
                    text="Alarme gehen dann nicht mehr an diesen Kanal."
                    action="Kanal löschen"
                    onConfirm={() => remove.mutateAsync(channel.id).then(() => notify('Kanal gelöscht', channel.name), complain)}
                  />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <Dialog open={editing !== null} onClose={() => setEditing(null)} title={editing === 'new' ? 'Kanal anlegen' : 'Kanal bearbeiten'}>
        {editing !== null && <Editor channel={editing} types={data.types} onClose={() => setEditing(null)} />}
      </Dialog>
    </div>
  )
}

const closedColumns: Column<IncidentItem>[] = [
  {
    key: 'title',
    title: 'Alarm',
    render: (row) => (
      <span className="flex items-baseline gap-3">
        <SeverityMark severity={row.severity} />
        <span>
          {row.title}
          <span className="block text-xs text-faint">{row.detail}</span>
        </span>
      </span>
    ),
  },
  {
    key: 'opened',
    title: 'Begann',
    align: 'right',
    className: 'max-md:hidden',
    cell: 'text-soft',
    render: (row) => moment(row.openedAt),
    sort: (row) => row.openedAt,
  },
  {
    key: 'resolved',
    title: 'Behoben',
    align: 'right',
    className: 'max-sm:pr-0',
    cell: 'text-soft',
    render: (row) => moment(row.resolvedAt!),
    sort: (row) => row.resolvedAt,
  },
  {
    key: 'length',
    title: 'Dauer',
    align: 'right',
    className: 'max-sm:hidden',
    render: (row) => span(row.resolvedAt! - row.openedAt),
    sort: (row) => row.resolvedAt! - row.openedAt,
  },
]

const sentColumns: Column<IncidentOverview['sent'][number]>[] = [
  { key: 'ok', title: '', className: 'w-6', render: (row) => <CheckMark state={row.ok ? 'ok' : 'fail'} /> },
  { key: 'title', title: 'Nachricht', render: (row) => (row.error ? `${row.title}: ${row.error}` : row.title) },
  { key: 'channel', title: 'Kanal', cell: 'text-soft', render: (row) => row.channel },
  { key: 'at', title: 'Zeit', align: 'right', cell: 'text-soft', render: (row) => stamp(row.at) },
]

function Past({ data }: { data: IncidentOverview }) {
  return (
    <div className="pt-6">
      <Section title="Behobene Alarme" note={plural(data.closed.length, 'Eintrag', 'Einträge')} className="border-t-0 pt-0">
        {data.closed.length === 0 ? (
          <p className="text-sm text-faint">Noch keine</p>
        ) : (
          <Table label="Behobene Alarme" dense rows={data.closed} columns={closedColumns} id={(row) => String(row.id)} />
        )}
      </Section>
      <Section title="Verschickte Benachrichtigungen">
        {data.sent.length === 0 ? (
          <p className="text-sm text-faint">Noch keine</p>
        ) : (
          <Table label="Verschickte Benachrichtigungen" dense rows={data.sent} columns={sentColumns} id={(row) => String(row.id)} />
        )}
      </Section>
    </div>
  )
}

export function Alerts() {
  const [search, setFilters] = useFilters()
  const view = ['rules', 'channels', 'history'].includes(search.view ?? '') ? search.view! : 'open'
  const incidents = useApi<IncidentOverview>('incidents', {}, { every: 30_000 })
  return (
    <Page title="Alarme">
      <Tabs
        value={view}
        onChange={(value) => setFilters({ view: value === 'open' ? '' : value })}
        tabs={[
          { value: 'open', label: 'Offen', count: incidents.data?.open.length ?? null },
          { value: 'rules', label: 'Regeln' },
          { value: 'channels', label: 'Kanäle', count: incidents.data?.channels.length ?? null },
          { value: 'history', label: 'Verlauf' },
        ]}
      />
      <Loaded query={incidents}>
        {(data) =>
          view === 'rules' ? (
            <Rules data={data} />
          ) : view === 'channels' ? (
            <Channels data={data} />
          ) : view === 'history' ? (
            <Past data={data} />
          ) : (
            <Open data={data} />
          )
        }
      </Loaded>
    </Page>
  )
}
