import { Link } from '@tanstack/react-router'
import { useState, type SubmitEvent } from 'react'
import { presetIdFor, ROUTE_PRESETS, sesHost, sesRegionOf, type RoutePresetId } from '@shared/routes.ts'
import { SES_REGIONS } from '@shared/services.ts'
import type { RouteEntry, RouteOverview } from '@shared/views.ts'
import { send, useSend } from '../../lib/api.ts'
import { rich, say, t } from '../../lib/i18n.ts'
import { useServer } from '../../lib/ways.ts'
import { Button, Field, Input, SecretInput, Select, Segments } from '../../ui/controls.tsx'
import { Confirm, Dialog, complain, notify } from '../../ui/overlay.tsx'
import { usage } from './usage.ts'

const TOUCHES = ['routes', 'mailboxes', 'domains']

const PRESETS = (Object.keys(ROUTE_PRESETS) as RoutePresetId[]).map((value) => ({ value, label: say(ROUTE_PRESETS[value].title) }))

type Stored = RouteOverview['stored'][number]

interface Draft {
  preset: RoutePresetId
  host: string
  port: string
  user: string
  password: string
  stored: number | null
}

const REGIONS: Record<string, string> = { eu: 'Europa', us: 'USA' }

function draftFor(preset: RoutePresetId, stored: Stored[]): Draft {
  const { hosts, ports, user } = ROUTE_PRESETS[preset]
  const known = stored.find((entry) => entry.type === preset)
  const near = hosts.find((entry) => entry.label === REGIONS[known?.region ?? '']) ?? hosts[0]
  return {
    preset,
    host: preset === 'ses' ? sesHost(known?.region ?? 'eu-central-1') : (near?.host ?? ''),
    port: String(ports[0]),
    user: user.value ?? '',
    password: '',
    stored: known?.id ?? null,
  }
}

function RouteForm({ route, stored, onClose }: { route: RouteEntry | null; stored: Stored[]; onClose: () => void }) {
  const server = useServer()
  const [draft, setDraft] = useState<Draft>(() =>
    route
      ? { preset: presetIdFor(route.host), host: route.host, port: String(route.port), user: route.user, password: '', stored: null }
      : draftFor(stored[0]?.type ?? 'custom', stored),
  )
  const [error, setError] = useState<string | null>(null)
  const set = (patch: Partial<Draft>) => setDraft((before) => ({ ...before, ...patch }))
  const info = ROUTE_PRESETS[draft.preset]
  const region = sesRegionOf(draft.host)
  const ports = [...new Set([...info.ports, Number(draft.port)])].filter((port) => port > 0)
  const accounts = stored.filter((entry) => entry.type === draft.preset)
  const save = useSend(() => {
    const input = { host: draft.host.trim(), port: Number(draft.port), user: draft.user.trim(), password: draft.password }
    return route
      ? send('PUT', `routes/${route.id}`, { ...input, password: draft.password || undefined })
      : send('POST', 'routes', { ...input, preset: draft.preset, stored: draft.stored })
  }, TOUCHES)
  const remove = useSend(() => send('DELETE', `routes/${route!.id}`), TOUCHES)
  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError(null)
    save.mutate(undefined, {
      onSuccess: () => {
        notify(
          route ? t`Versandweg gespeichert` : t`Versandweg angelegt`,
          route ? undefined : t`Teste ihn jetzt und ordne ihm Domains oder Postfächer zu.`,
        )
        onClose()
      },
      onError: (problem) => setError(problem.message),
    })
  }
  return (
    <form onSubmit={submit} className="grid gap-5">
      {!route && (
        <Field label={t`Dienst`}>
          {() => (
            <Select
              label={t`Dienst`}
              className="h-9"
              value={draft.preset}
              options={PRESETS}
              onChange={(preset) => {
                setDraft(draftFor(preset, stored))
                setError(null)
              }}
            />
          )}
        </Field>
      )}
      {draft.preset === 'ses' && region ? (
        <Field label={t`Region`} hint={draft.host}>
          {() => (
            <Select
              label={t`Region`}
              className="h-9"
              value={region}
              options={SES_REGIONS.map(([value, label]) => ({ value: value as string, label: `${say(label)} (${value})` }))}
              onChange={(value) => set({ host: sesHost(value) })}
            />
          )}
        </Field>
      ) : info.hosts.length > 1 ? (
        <Field label={t`Server`} hint={draft.host}>
          {() => (
            <Select
              label={t`Server`}
              className="h-9"
              value={draft.host}
              options={info.hosts.map((entry) => ({ value: entry.host, label: say(entry.label) }))}
              onChange={(host) => set({ host })}
            />
          )}
        </Field>
      ) : (
        <Field label={t`Server`}>
          {(id) => (
            <Input
              id={id}
              required
              value={draft.host}
              placeholder="smtp.example.com"
              readOnly={draft.preset !== 'custom'}
              onChange={(event) => set({ host: event.target.value })}
            />
          )}
        </Field>
      )}
      <Field
        label={t`Port`}
        hint={
          server.kind === 'mailcow'
            ? t`Mailcow verbindet sich immer mit STARTTLS. Port 465 funktioniert deshalb nicht.`
            : t`Port 465 verschlüsselt von Anfang an, alle anderen mit STARTTLS.`
        }
      >
        {(id) =>
          draft.preset === 'custom' ? (
            <Input
              id={id}
              type="number"
              required
              min={1}
              max={65_535}
              value={draft.port}
              onChange={(event) => set({ port: event.target.value })}
              className="num w-24"
            />
          ) : (
            <span>
              <Segments
                label={t`Port`}
                value={draft.port}
                options={ports.map((port) => ({ value: String(port), label: String(port) }))}
                onChange={(port) => set({ port })}
              />
            </span>
          )
        }
      </Field>
      {!route && accounts.length > 0 && (
        <Field label={t`Zugang`}>
          {() => (
            <Select
              label={t`Zugang`}
              className="h-9"
              value={String(draft.stored ?? 'own')}
              options={[
                ...accounts.map((entry) => ({ value: String(entry.id), label: t`Gespeicherter Zugang von ${entry.name}` })),
                { value: 'own', label: t`Eigene SMTP-Daten` },
              ]}
              onChange={(value) => set({ stored: value === 'own' ? null : Number(value) })}
            />
          )}
        </Field>
      )}
      {draft.stored !== null ? (
        <p className="text-sm text-soft">
          {draft.preset === 'ses'
            ? t`Relais leitet das SMTP-Passwort aus deinem hinterlegten geheimen Schlüssel ab, so wie AWS es beschreibt, und gibt es an ${server.title} weiter. Der IAM-Benutzer braucht dafür das Recht ses:SendRawEmail.`
            : t`Relais gibt den hinterlegten Zugang an ${server.title} weiter.`}
        </p>
      ) : (
        <>
          <Field label={say(info.user.label)}>
            {(id) => (
              <Input
                id={id}
                required={draft.preset !== 'custom'}
                value={draft.user}
                placeholder={info.user.placeholder}
                readOnly={info.user.value !== undefined}
                onChange={(event) => set({ user: event.target.value })}
              />
            )}
          </Field>
          <Field
            label={say(info.password.label)}
            hint={
              draft.preset === 'ses'
                ? t`Das ist nicht der geheime AWS-Schlüssel. SES zeigt es dir beim Erstellen der SMTP-Zugangsdaten.`
                : undefined
            }
          >
            {(id) => (
              <SecretInput
                id={id}
                stored={route !== null}
                required={!route && draft.preset !== 'custom'}
                value={draft.password}
                onChange={(event) => set({ password: event.target.value })}
              />
            )}
          </Field>
        </>
      )}
      <p className="text-sm text-soft">
        {say(info.note)}
        {!route && draft.preset !== 'custom' && accounts.length === 0 && (
          <>
            {' '}
            {rich(
              t`Verbindest du ${info.title} unter <0>Versanddienste</0>, siehst du auch, was mit deinen Nachrichten nach der Übergabe passiert.`,
              [<Link to="/versand" search={{ view: 'add' } as never} className="text-ink underline underline-offset-4" />],
            )}
          </>
        )}
      </p>
      {error && (
        <p role="alert" className="text-sm text-fail">
          {error}
        </p>
      )}
      <div className="mt-1 flex flex-wrap items-center justify-end gap-2">
        {route && (
          <span className="mr-auto">
            <Confirm
              trigger={<Button look="danger" busy={remove.isPending}>{t`Löschen`}</Button>}
              title={t`${route.title} löschen?`}
              text={
                route.domains.length + route.mailboxes.length > 0
                  ? t`${usage(route)} geht die Post danach wieder direkt von deinem Server raus.`
                  : t`${server.title} vergisst damit auch die Zugangsdaten.`
              }
              action={t`Versandweg löschen`}
              onConfirm={() =>
                remove.mutateAsync(undefined).then(() => {
                  notify(t`Versandweg gelöscht`, say(route.title))
                  onClose()
                }, complain)
              }
            />
          </span>
        )}
        <Button look="quiet" onClick={onClose}>{t`Abbrechen`}</Button>
        <Button type="submit" look="solid" busy={save.isPending}>
          {route ? t`Speichern` : t`Versandweg anlegen`}
        </Button>
      </div>
    </form>
  )
}

export function RouteDialog({ target, stored, onClose }: { target: RouteEntry | 'new' | null; stored: Stored[]; onClose: () => void }) {
  return (
    <Dialog
      open={target !== null}
      onClose={onClose}
      title={target === 'new' ? t`Versandweg anlegen` : target ? t`${target.title} bearbeiten` : ''}
    >
      {target && <RouteForm route={target === 'new' ? null : target} stored={stored} onClose={onClose} />}
    </Dialog>
  )
}
