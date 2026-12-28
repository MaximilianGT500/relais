import { Plus } from 'lucide-react'
import { encode } from 'uqr'
import { useMemo, useState, type SubmitEvent } from 'react'
import type { AuditItem, SourceStatus, TokenItem, UserItem } from '@shared/types.ts'
import type { SettingsOverview } from '@shared/views.ts'
import { LANGUAGE_OPTIONS, LanguageSelect } from '../../app/language.tsx'
import { useSession } from '../../app/session.tsx'
import { ThemeSelect } from '../../app/theme.tsx'
import { send, useSend } from '../../lib/api.ts'
import { ago, ahead, bytes, count, date, span, stamp, time } from '../../lib/format.ts'
import { say, t } from '../../lib/i18n.ts'
import { useGo } from '../../lib/search.ts'
import { Button, CopyButton, Field, Input, SecretInput, Select } from '../../ui/controls.tsx'
import { cx } from '../../ui/cx.ts'
import { Empty } from '../../ui/layout.tsx'
import { Dot } from '../../ui/marks.tsx'
import { Confirm, Dialog, complain, notify } from '../../ui/overlay.tsx'
import { Table, type Column } from '../../ui/table.tsx'
import { ChoiceRow, Form, NumberRow, Panel, Snippet, SwitchRow, TextRow, useDraft } from './form.tsx'

type Role = 'admin' | 'viewer'

const ROLES: { value: Role; label: string; hint: string }[] = [
  { value: 'admin', label: 'Admin', hint: t`Darf alles ändern` },
  { value: 'viewer', label: t`Lesen`, hint: t`Sieht alles, ändert nichts` },
]

const HOURS = Array.from({ length: 24 }, (_, hour) => ({ value: String(hour), label: time(new Date(2026, 0, 1, hour).getTime()) }))

export function NoticesPanel({ data }: { data: SettingsOverview }) {
  const general = useDraft('general', data.settings)
  const digest = useDraft('digest', data.settings)
  const quiet = useDraft('quiet', data.settings)
  return (
    <Panel title={t`Benachrichtigungen`} text={t`Wohin Alarme gehen, stellst du unter „Alarme“ bei den Kanälen ein.`}>
      <div className="grid gap-10">
        <Form draft={general}>
          <TextRow
            draft={general}
            name="publicUrl"
            label={t`Adresse von Relais`}
            type="url"
            placeholder="https://relais.example.com"
            hint={t`Damit führen Links in Alarmen und Berichten direkt auf die richtige Seite.`}
          />
          <ChoiceRow
            draft={general}
            name="language"
            label={t`Sprache der Benachrichtigungen`}
            hint={t`Gilt auch für die Anmeldeseite, wenn der Browser keine der Sprachen verlangt.`}
            options={LANGUAGE_OPTIONS}
          />
        </Form>
        <Form draft={digest}>
          <SwitchRow
            draft={digest}
            name="enabled"
            label={t`Tagesbericht`}
            hint={t`Geht an alle Kanäle, bei denen der Tagesbericht eingeschaltet ist.`}
          />
          <ChoiceRow draft={digest} name="hour" label={t`Uhrzeit`} parse={Number} options={HOURS} />
        </Form>
        <Form draft={quiet}>
          <SwitchRow
            draft={quiet}
            name="enabled"
            label={t`Ruhezeit`}
            hint={t`In dieser Zeit kommen nur kritische Alarme durch. Alles andere schickt Relais danach gesammelt.`}
          />
          <div className="flex flex-wrap gap-x-8 gap-y-5">
            <ChoiceRow draft={quiet} name="from" label={t`Von`} parse={Number} options={HOURS} />
            <ChoiceRow draft={quiet} name="to" label={t`Bis`} parse={Number} options={HOURS} />
          </div>
        </Form>
      </div>
    </Panel>
  )
}

export function DataPanel({ data }: { data: SettingsOverview }) {
  const draft = useDraft('privacy', data.settings)
  const { storage } = data
  return (
    <Panel
      title={t`Daten und Speicher`}
      text={t`${storage.engine === 'postgres' ? 'PostgreSQL' : 'SQLite'} belegt ${bytes(storage.bytes)}: ${count(storage.messages)} Nachrichten, ${count(storage.scans)} Prüfungen und ${count(storage.logs)} Protokollzeilen. Inhalte von E-Mails speichert Relais nie.`}
    >
      <Form draft={draft}>
        <NumberRow draft={draft} name="messageDays" label={t`Nachrichten aufbewahren`} unit={t`Tage`} min={1} max={365} />
        <NumberRow draft={draft} name="rejectDays" label={t`Abgewiesene aufbewahren`} unit={t`Tage`} min={1} max={365} />
        <NumberRow draft={draft} name="logDays" label={t`Protokolle aufbewahren`} unit={t`Tage`} min={1} max={90} />
        <NumberRow
          draft={draft}
          name="statDays"
          label={t`Statistik aufbewahren`}
          unit={t`Tage`}
          min={30}
          max={1825}
          hint={t`Nur Summen, ohne Adressen.`}
        />
        <SwitchRow
          draft={draft}
          name="keepSubjects"
          label={t`Betreff speichern`}
          hint={t`Ausgeschaltet bleiben Betreffzeilen leer, auch in der Suche.`}
        />
        <SwitchRow
          draft={draft}
          name="keepLogs"
          label={t`Protokollzeilen speichern`}
          hint={t`Ausgeschaltet fehlt das Protokoll in den Nachrichten und auf der Seite „Protokolle“.`}
        />
      </Form>
    </Panel>
  )
}

function Outcome({ row }: { row: SourceStatus }) {
  if (!row.enabled) return <span className="text-faint">{t`Ausgeschaltet`}</span>
  if (row.lastError && !row.ok) {
    return (
      <span className="text-fail" title={say(row.lastError)}>
        {say(row.lastError)}
      </span>
    )
  }
  return <span className="text-soft">{say(row.note ?? '–')}</span>
}

const sourceColumns = (run: (id: string) => void, busy: string | null): Column<SourceStatus>[] => [
  {
    key: 'title',
    title: t`Quelle`,
    className: 'md:w-[27%]',
    render: (row) => (
      <span className="flex items-baseline gap-2.5">
        <Dot inline tone={!row.enabled ? 'off' : row.ok ? 'ok' : 'fail'} />
        <span className="min-w-0">
          <span className={cx('block truncate', !row.enabled && 'text-faint')}>{say(row.title)}</span>
          <span className="block truncate text-xs md:hidden">
            <Outcome row={row} />
          </span>
        </span>
      </span>
    ),
  },
  { key: 'note', title: t`Ergebnis`, className: 'max-md:hidden', render: (row) => <Outcome row={row} /> },
  {
    key: 'last',
    title: t`Abgerufen`,
    align: 'right',
    className: 'w-[118px] max-md:hidden',
    cell: 'text-soft',
    render: (row) => (row.lastRunAt ? ago(row.lastRunAt) : '–'),
  },
  {
    key: 'next',
    title: t`Nächster Abruf`,
    align: 'right',
    className: 'w-[126px] max-lg:hidden',
    cell: 'text-soft',
    render: (row) => (row.enabled && row.nextAt && row.nextAt > Date.now() ? ahead(row.nextAt) : '–'),
  },
  {
    key: 'duration',
    title: t`Dauer`,
    align: 'right',
    className: 'w-[74px] max-lg:hidden',
    cell: 'text-soft',
    render: (row) => (row.durationMs === null ? '–' : span(row.durationMs)),
  },
  {
    key: 'run',
    title: '',
    align: 'right',
    className: 'w-[116px]',
    render: (row) =>
      row.enabled && (
        <Button look="quiet" className="-my-1 -mr-2 h-7 px-2" busy={busy === row.id} onClick={() => run(row.id)}>{t`Jetzt abrufen`}</Button>
      ),
  },
]

const GROUPS: Record<SourceStatus['group'], string> = {
  server: t`Mailserver`,
  rspamd: 'Rspamd',
  sending: t`Versanddienste`,
  dns: t`DNS und Blocklisten`,
  services: t`Dienste`,
  reports: t`Berichte`,
  system: 'Relais',
}

export function SourcesPanel({ data }: { data: SettingsOverview }) {
  const go = useGo()
  const run = useSend((id: string) => send<SourceStatus>('POST', `sources/${id}/run`), ['settings', 'badges'])
  const start = (id: string) =>
    run.mutate(id, {
      onSuccess: (status) =>
        status.ok ? notify(t`Abgerufen`, say(status.note ?? undefined)) : complain(new Error(say(status.lastError ?? t`Keine Antwort`))),
      onError: complain,
    })
  const groups = (Object.keys(GROUPS) as SourceStatus['group'][]).filter(
    (group) => group === 'sending' || data.sources.some((source) => source.group === group),
  )
  return (
    <section>
      <h2 className="text-lg font-medium">{t`Datenquellen`}</h2>
      <p className="mt-1 max-w-prose text-soft">{t`Nach einem Fehler wartet Relais länger bis zum nächsten Versuch. Lehnt dein Mailserver oder Rspamd die Anmeldung ab, macht Relais 15 Minuten Pause, damit Fail2ban den Server nicht sperrt.`}</p>
      {groups.map((group) => (
        <div key={group} className="mt-8">
          <div className="mb-2 flex min-h-8 items-center justify-between gap-4">
            <h3 className="font-medium">{GROUPS[group]}</h3>
            {group === 'sending' && (
              <Button icon={<Plus size={14} />} onClick={() => go('/versand', { view: 'add' })}>{t`Dienst verbinden`}</Button>
            )}
          </div>
          {group === 'sending' && !data.sources.some((source) => source.group === group) && (
            <p className="max-w-prose text-soft">{t`Senden deine Anwendungen direkt über Amazon SES, Brevo, Scaleway TEM oder einen anderen Dienst, verbinde ihn als weitere Datenquelle. Dann siehst du auch die Nachrichten, die nie über deinen Mailserver liefen.`}</p>
          )}
          <Table
            fixed
            dense
            label={GROUPS[group]}
            rows={data.sources.filter((source) => source.group === group)}
            columns={sourceColumns(start, run.isPending ? (run.variables ?? null) : null)}
            id={(row) => row.id}
          />
        </div>
      ))}
    </section>
  )
}

function AddUser({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [role, setRole] = useState<Role>('viewer')
  const [error, setError] = useState<string | null>(null)
  const add = useSend(() => send('POST', 'users', { name, password, role }), ['settings'])
  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError(null)
    add.mutate(undefined, {
      onSuccess: () => {
        notify(t`Zugang angelegt`, name)
        onClose()
      },
      onError: (problem) => setError(problem.message),
    })
  }
  return (
    <form onSubmit={submit} className="grid gap-4">
      <Field label={t`Name`}>
        {(id) => <Input id={id} required minLength={2} maxLength={60} value={name} onChange={(event) => setName(event.target.value)} />}
      </Field>
      <Field label={t`Passwort`} hint={t`Mindestens 10 Zeichen.`}>
        {(id) => <SecretInput id={id} required minLength={10} value={password} onChange={(event) => setPassword(event.target.value)} />}
      </Field>
      <Field label={t`Rechte`}>{() => <Select label={t`Rechte`} className="h-9" value={role} options={ROLES} onChange={setRole} />}</Field>
      {error && (
        <p role="alert" className="text-sm text-fail">
          {error}
        </p>
      )}
      <div className="mt-2 flex justify-end gap-2">
        <Button look="quiet" onClick={onClose}>{t`Abbrechen`}</Button>
        <Button type="submit" look="solid" busy={add.isPending}>{t`Zugang anlegen`}</Button>
      </div>
    </form>
  )
}

function ResetPassword({ user, onClose }: { user: UserItem; onClose: () => void }) {
  const [password, setPassword] = useState('')
  const reset = useSend(() => send('PUT', `users/${user.id}`, { password }), ['settings'])
  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        reset.mutate(undefined, {
          onSuccess: () => {
            notify(t`Passwort gesetzt`, t`${user.name} muss sich neu anmelden.`)
            onClose()
          },
          onError: complain,
        })
      }}
    >
      <p className="text-soft">{t`${user.name} wird überall abgemeldet. Ein eingerichteter Zwei-Faktor-Schutz wird dabei ausgeschaltet.`}</p>
      <Field label={t`Neues Passwort`} hint={t`Mindestens 10 Zeichen.`}>
        {(id) => <SecretInput id={id} required minLength={10} value={password} onChange={(event) => setPassword(event.target.value)} />}
      </Field>
      <div className="mt-2 flex justify-end gap-2">
        <Button look="quiet" onClick={onClose}>{t`Abbrechen`}</Button>
        <Button type="submit" look="solid" busy={reset.isPending}>{t`Passwort setzen`}</Button>
      </div>
    </form>
  )
}

export function AccessPanel({ data }: { data: SettingsOverview }) {
  const { user: me } = useSession()
  const [adding, setAdding] = useState(false)
  const [resetting, setResetting] = useState<UserItem | null>(null)
  const [tokenName, setTokenName] = useState('')
  const [token, setToken] = useState<string | null>(null)
  const role = useSend(
    (input: { id: number; role: Role }) => send('PUT', `users/${input.id}`, { role: input.role }),
    ['settings', 'session'],
  )
  const remove = useSend((id: number) => send('DELETE', `users/${id}`), ['settings'])
  const create = useSend((name: string) => send<{ token: string }>('POST', 'tokens', { name }), ['settings'])
  const revoke = useSend((id: number) => send('DELETE', `tokens/${id}`), ['settings'])

  const userColumns: Column<UserItem>[] = [
    { key: 'name', title: t`Name`, render: (row) => <span className="font-medium">{row.name}</span> },
    {
      key: 'role',
      title: t`Rechte`,
      render: (row) => (
        <Select
          quiet
          className="-ml-3"
          label={t`Rechte von ${row.name}`}
          value={row.role}
          options={ROLES}
          onChange={(next) => next !== row.role && role.mutate({ id: row.id, role: next }, { onError: complain })}
        />
      ),
    },
    { key: 'totp', title: t`Zwei-Faktor`, className: 'max-sm:hidden', cell: 'text-soft', render: (row) => (row.totp ? t`An` : t`Aus`) },
    {
      key: 'seen',
      title: t`Letzte Anmeldung`,
      className: 'max-md:hidden',
      cell: 'text-soft',
      render: (row) => (row.lastLoginAt ? ago(row.lastLoginAt) : t`Noch nie`),
    },
    {
      key: 'actions',
      title: '',
      align: 'right',
      render: (row) =>
        row.id !== me?.id && (
          <span className="inline-flex gap-1">
            <Button look="quiet" className="-my-1 h-7 px-2" onClick={() => setResetting(row)}>{t`Passwort setzen`}</Button>
            <Confirm
              trigger={<Button look="quiet" className="-my-1 h-7 px-2">{t`Löschen`}</Button>}
              title={t`Zugang von ${row.name} löschen?`}
              text={t`Die Person wird sofort abgemeldet.`}
              action={t`Zugang löschen`}
              onConfirm={() => remove.mutateAsync(row.id).then(() => notify(t`Zugang gelöscht`, row.name), complain)}
            />
          </span>
        ),
    },
  ]

  const tokenColumns: Column<TokenItem>[] = [
    { key: 'name', title: t`Name`, render: (row) => <span className="font-medium">{row.name}</span> },
    { key: 'hint', title: t`Endet auf`, cell: 'text-soft', render: (row) => row.hint },
    {
      key: 'used',
      title: t`Zuletzt benutzt`,
      className: 'max-sm:hidden',
      cell: 'text-soft',
      render: (row) => (row.usedAt ? ago(row.usedAt) : t`Noch nie`),
    },
    { key: 'created', title: t`Angelegt`, className: 'max-md:hidden', cell: 'text-soft', render: (row) => date(row.createdAt) },
    {
      key: 'actions',
      title: '',
      align: 'right',
      render: (row) => (
        <Confirm
          trigger={<Button look="quiet" className="-my-1 h-7 px-2">{t`Löschen`}</Button>}
          title={t`Token ${row.name} löschen?`}
          text={t`Programme mit diesem Token bekommen danach keine Daten mehr.`}
          action={t`Token löschen`}
          onConfirm={() => revoke.mutateAsync(row.id).then(() => notify(t`Token gelöscht`, row.name), complain)}
        />
      ),
    },
  ]

  return (
    <section className="grid gap-12">
      <div>
        <div className="mb-5 flex items-center justify-between gap-4">
          <h2 className="text-lg font-medium">{t`Zugänge`}</h2>
          <Button onClick={() => setAdding(true)}>{t`Zugang anlegen`}</Button>
        </div>
        {data.users.length === 0 ? (
          <Empty title={t`Im Demo-Modus gibt es keine Zugänge`} />
        ) : (
          <Table label={t`Zugänge`} dense rows={data.users} columns={userColumns} id={(row) => String(row.id)} />
        )}
      </div>
      <div>
        <h2 className="text-lg font-medium">{t`API-Token`}</h2>
        <p className="mt-1 max-w-prose text-soft">{t`Token dürfen nur lesen. Damit holst du Daten aus der API oder Messwerte für Prometheus und Grafana.`}</p>
        <form
          className="mt-5 mb-5 flex flex-wrap gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            create.mutate(tokenName, {
              onSuccess: (result) => {
                setToken(result.token)
                setTokenName('')
              },
              onError: complain,
            })
          }}
        >
          <Input
            aria-label={t`Name des Tokens`}
            required
            placeholder={t`Zum Beispiel Grafana`}
            maxLength={60}
            value={tokenName}
            onChange={(event) => setTokenName(event.target.value)}
            className="h-8 w-64"
          />
          <Button type="submit" busy={create.isPending}>{t`Token anlegen`}</Button>
        </form>
        {data.tokens.length > 0 && (
          <Table label={t`API-Token`} dense rows={data.tokens} columns={tokenColumns} id={(row) => String(row.id)} />
        )}
        <div className="mt-6 max-w-[640px]">
          <p className="mb-2 text-sm font-medium">{t`Eintrag für Prometheus`}</p>
          <Snippet
            text={t`- job_name: relais\n  scheme: ${location.protocol.replace(':', '')}\n  metrics_path: /metrics\n  authorization:\n    credentials: DEIN_TOKEN\n  static_configs:\n    - targets: ['${location.host}']`}
          />
        </div>
      </div>
      <Dialog open={adding} onClose={() => setAdding(false)} title={t`Zugang anlegen`}>
        <AddUser onClose={() => setAdding(false)} />
      </Dialog>
      <Dialog open={resetting !== null} onClose={() => setResetting(null)} title={t`Passwort setzen`}>
        {resetting && <ResetPassword user={resetting} onClose={() => setResetting(null)} />}
      </Dialog>
      <Dialog open={token !== null} onClose={() => setToken(null)} title={t`Dein neues Token`}>
        <p className="mb-4 text-soft">{t`Kopiere es jetzt. Relais zeigt es nur dieses eine Mal.`}</p>
        <div className="flex items-start gap-2 rounded-md border border-line bg-ground py-2 pr-2 pl-3">
          <code className="min-w-0 flex-1 py-1 font-mono text-xs leading-5 break-all">{token}</code>
          <CopyButton text={token ?? ''} />
        </div>
      </Dialog>
    </section>
  )
}

function QrCode({ text }: { text: string }) {
  const code = useMemo(() => encode(text, { ecc: 'M', border: 2 }), [text])
  const path = code.data.flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : ''))).join('')
  return (
    <svg
      viewBox={`0 0 ${code.size} ${code.size}`}
      role="img"
      aria-label={t`QR-Code für die Authenticator-App`}
      className="size-48 rounded-md bg-white"
      shapeRendering="crispEdges"
    >
      <path d={path} fill="#000" />
    </svg>
  )
}

function Totp() {
  const { user } = useSession()
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null)
  const [code, setCode] = useState('')
  const [password, setPassword] = useState('')
  const begin = useSend(() => send<{ secret: string; uri: string }>('POST', 'account/totp'))
  const confirm = useSend(() => send('PUT', 'account/totp', { code }), ['session', 'settings'])
  const remove = useSend(() => send('POST', 'account/totp/remove', { password }), ['session', 'settings'])

  if (user?.totp) {
    return (
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault()
          remove.mutate(undefined, {
            onSuccess: () => {
              setPassword('')
              notify(t`Zwei-Faktor-Schutz ausgeschaltet`)
            },
            onError: complain,
          })
        }}
      >
        <p className="text-soft">{t`Eingeschaltet. Beim Anmelden fragt Relais nach einem Code aus deiner App.`}</p>
        <Field label={t`Passwort zum Ausschalten`}>
          {(id) => (
            <SecretInput
              id={id}
              required
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          )}
        </Field>
        <Button type="submit" className="justify-self-start" busy={remove.isPending}>{t`Ausschalten`}</Button>
      </form>
    )
  }
  if (!setup) {
    return (
      <div>
        <p className="mb-4 text-soft">{t`Mit einem zweiten Faktor reicht ein gestohlenes Passwort nicht aus.`}</p>
        <Button
          busy={begin.isPending}
          onClick={() => begin.mutate(undefined, { onSuccess: setSetup, onError: complain })}
        >{t`Einrichten`}</Button>
      </div>
    )
  }
  return (
    <form
      className="grid gap-5"
      onSubmit={(event) => {
        event.preventDefault()
        confirm.mutate(undefined, {
          onSuccess: () => {
            setSetup(null)
            setCode('')
            notify(t`Zwei-Faktor-Schutz eingeschaltet`)
          },
          onError: complain,
        })
      }}
    >
      <p className="text-soft">{t`Scanne den Code mit deiner Authenticator-App oder gib den Schlüssel von Hand ein.`}</p>
      <QrCode text={setup.uri} />
      <span className="flex items-center gap-1 font-mono text-xs">
        <span className="break-all">{setup.secret.replace(/(.{4})/g, '$1 ').trim()}</span>
        <CopyButton text={setup.secret} />
      </span>
      <Field label={t`Code aus der App`}>
        {(id) => (
          <Input
            id={id}
            required
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onChange={(event) => setCode(event.target.value)}
            className="w-40 font-mono tracking-[0.3em]"
          />
        )}
      </Field>
      <div className="flex gap-2">
        <Button type="submit" look="solid" busy={confirm.isPending}>{t`Einschalten`}</Button>
        <Button look="quiet" onClick={() => setSetup(null)}>{t`Abbrechen`}</Button>
      </div>
    </form>
  )
}

export function AccountPanel() {
  const { user, demo } = useSession()
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const change = useSend(() => send('POST', 'account/password', { current, next }), ['settings'])
  if (demo)
    return (
      <Empty
        title={t`Im Demo-Modus gibt es kein Konto`}
      >{t`Mit deinen eigenen Daten stellst du hier Sprache, Passwort und Zwei-Faktor-Schutz ein.`}</Empty>
    )
  return (
    <Panel
      title={user?.name ?? t`Mein Konto`}
      text={user?.role === 'admin' ? t`Du hast alle Rechte.` : t`Du darfst alles ansehen, aber nichts ändern.`}
    >
      <div className="grid gap-12">
        <div className="grid gap-2">
          <h3 className="font-medium">{t`Sprache`}</h3>
          <p className="text-soft">{t`Gilt für dein Konto auf allen Geräten.`}</p>
          <LanguageSelect own className="mt-2 h-9 w-56 justify-self-start" />
        </div>
        <div className="grid gap-2">
          <h3 className="font-medium">{t`Darstellung`}</h3>
          <p className="text-soft">{t`Gilt für diesen Browser.`}</p>
          <ThemeSelect labels className="mt-2" />
        </div>
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault()
            change.mutate(undefined, {
              onSuccess: () => {
                setCurrent('')
                setNext('')
                notify(t`Passwort geändert`, t`Andere Geräte sind abgemeldet.`)
              },
              onError: complain,
            })
          }}
        >
          <h3 className="font-medium">{t`Passwort`}</h3>
          <Field label={t`Bisheriges Passwort`}>
            {(id) => (
              <SecretInput
                id={id}
                required
                autoComplete="current-password"
                value={current}
                onChange={(event) => setCurrent(event.target.value)}
              />
            )}
          </Field>
          <Field label={t`Neues Passwort`} hint={t`Mindestens 10 Zeichen.`}>
            {(id) => <SecretInput id={id} required minLength={10} value={next} onChange={(event) => setNext(event.target.value)} />}
          </Field>
          <Button type="submit" className="justify-self-start" busy={change.isPending}>{t`Passwort ändern`}</Button>
        </form>
        <div>
          <h3 className="mb-2 font-medium">{t`Zwei-Faktor-Schutz`}</h3>
          <Totp />
        </div>
      </div>
    </Panel>
  )
}

const auditColumns: Column<AuditItem>[] = [
  { key: 'at', title: t`Zeit`, className: 'w-[122px]', cell: 'num text-soft', render: (row) => stamp(row.at) },
  { key: 'actor', title: t`Wer`, className: 'w-[12%]', render: (row) => row.actor },
  { key: 'action', title: t`Was`, className: 'w-[24%] max-md:w-auto max-md:pr-0', render: (row) => say(row.action) },
  {
    key: 'detail',
    title: t`Einzelheiten`,
    className: 'max-md:hidden max-lg:pr-0',
    cell: 'text-soft whitespace-normal break-words',
    render: (row) => say(row.detail),
  },
  {
    key: 'ip',
    title: 'IP',
    align: 'right',
    className: 'w-[124px] max-lg:hidden',
    cell: 'text-soft',
    render: (row) => <span title={row.ip ?? undefined}>{row.ip ?? '–'}</span>,
  },
]

export function AuditPanel({ data }: { data: SettingsOverview }) {
  return (
    <section>
      <h2 className="text-lg font-medium">{t`Änderungsverlauf`}</h2>
      <p className="mt-1 mb-6 max-w-prose text-soft">{t`Wer hat was geändert oder ausgelöst. Einträge bleiben ein Jahr erhalten.`}</p>
      {data.audit.length === 0 ? (
        <p className="text-sm text-faint">{t`Noch keine Einträge`}</p>
      ) : (
        <Table fixed dense label={t`Änderungsverlauf`} rows={data.audit} columns={auditColumns} id={(row) => String(row.id)} />
      )}
    </section>
  )
}
