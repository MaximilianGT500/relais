import { Link } from '@tanstack/react-router'
import { useState, type SubmitEvent } from 'react'
import { presetIdFor, ROUTE_PRESETS, SES_REGIONS, sesHost, sesRegionOf, type RoutePresetId } from '@shared/routes.ts'
import type { RouteEntry, RouteOverview } from '@shared/views.ts'
import { send, useSend } from '../../lib/api.ts'
import { Button, Field, Input, SecretInput, Select, Segments } from '../../ui/controls.tsx'
import { Confirm, Dialog, complain, notify } from '../../ui/overlay.tsx'
import { usage } from './usage.ts'

const TOUCHES = ['routes', 'mailboxes', 'domains']

const PRESETS = (Object.keys(ROUTE_PRESETS) as RoutePresetId[]).map((value) => ({ value, label: ROUTE_PRESETS[value].title }))

interface Draft {
  preset: RoutePresetId
  host: string
  port: string
  user: string
  password: string
  stored: boolean
}

function draftFor(preset: RoutePresetId, ses: RouteOverview['ses']): Draft {
  const { hosts, ports, user } = ROUTE_PRESETS[preset]
  return {
    preset,
    host: preset === 'ses' ? sesHost(ses.region) : (hosts[0]?.host ?? ''),
    port: String(ports[0]),
    user: user.value ?? '',
    password: '',
    stored: preset === 'ses' && ses.connected,
  }
}

function RouteForm({ route, ses, onClose }: { route: RouteEntry | null; ses: RouteOverview['ses']; onClose: () => void }) {
  const [draft, setDraft] = useState<Draft>(() =>
    route
      ? { preset: presetIdFor(route.host), host: route.host, port: String(route.port), user: route.user, password: '', stored: false }
      : draftFor('ses', ses),
  )
  const [error, setError] = useState<string | null>(null)
  const set = (patch: Partial<Draft>) => setDraft((before) => ({ ...before, ...patch }))
  const info = ROUTE_PRESETS[draft.preset]
  const region = sesRegionOf(draft.host)
  const ports = [...new Set([...info.ports, Number(draft.port)])].filter((port) => port > 0)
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
          route ? 'Versandweg gespeichert' : 'Versandweg angelegt',
          route ? undefined : 'Teste ihn jetzt und ordne ihm Domains oder Postfächer zu.',
        )
        onClose()
      },
      onError: (problem) => setError(problem.message),
    })
  }
  return (
    <form onSubmit={submit} className="grid gap-5">
      {!route && (
        <Field label="Dienst">
          {() => (
            <Select
              label="Dienst"
              className="h-9"
              value={draft.preset}
              options={PRESETS}
              onChange={(preset) => {
                setDraft(draftFor(preset, ses))
                setError(null)
              }}
            />
          )}
        </Field>
      )}
      {draft.preset === 'ses' && region ? (
        <Field label="Region" hint={draft.host}>
          {() => (
            <Select
              label="Region"
              className="h-9"
              value={region}
              options={SES_REGIONS.map(([value, label]) => ({ value: value as string, label: `${label} (${value})` }))}
              onChange={(value) => set({ host: sesHost(value) })}
            />
          )}
        </Field>
      ) : info.hosts.length > 1 ? (
        <Field label="Server" hint={draft.host}>
          {() => (
            <Select
              label="Server"
              className="h-9"
              value={draft.host}
              options={info.hosts.map((entry) => ({ value: entry.host, label: entry.label }))}
              onChange={(host) => set({ host })}
            />
          )}
        </Field>
      ) : (
        <Field label="Server">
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
      <Field label="Port" hint="Mailcow verbindet sich immer mit STARTTLS. Port 465 funktioniert deshalb nicht.">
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
                label="Port"
                value={draft.port}
                options={ports.map((port) => ({ value: String(port), label: String(port) }))}
                onChange={(port) => set({ port })}
              />
            </span>
          )
        }
      </Field>
      {draft.preset === 'ses' && !route && ses.connected && (
        <Field label="Zugang">
          {() => (
            <span>
              <Segments
                label="Zugang"
                value={draft.stored ? 'stored' : 'own'}
                options={[
                  { value: 'stored', label: 'Gespeicherter AWS-Zugang' },
                  { value: 'own', label: 'Eigene SMTP-Daten' },
                ]}
                onChange={(value) => set({ stored: value === 'stored' })}
              />
            </span>
          )}
        </Field>
      )}
      {draft.stored ? (
        <p className="text-sm text-soft">
          Relais leitet das SMTP-Passwort aus deinem hinterlegten geheimen Schlüssel ab, so wie AWS es beschreibt, und gibt es an Mailcow
          weiter. Der IAM-Benutzer braucht dafür das Recht ses:SendRawEmail.
        </p>
      ) : (
        <>
          <Field label={info.user.label}>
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
            label={info.password.label}
            hint={
              draft.preset === 'ses'
                ? 'Das ist nicht der geheime AWS-Schlüssel. SES zeigt es dir beim Erstellen der SMTP-Zugangsdaten.'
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
        {info.note}
        {draft.preset === 'ses' && !ses.connected && (
          <>
            {' '}
            Mit einem{' '}
            <Link to="/einstellungen" search={{ section: 'ses' } as never} className="text-ink underline underline-offset-4">
              verbundenen AWS-Konto
            </Link>{' '}
            übernimmt Relais den Zugang von selbst.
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
              trigger={
                <Button look="danger" busy={remove.isPending}>
                  Löschen
                </Button>
              }
              title={`${route.title} löschen?`}
              text={
                route.domains.length + route.mailboxes.length > 0
                  ? `${usage(route)} geht die Post danach wieder direkt von deinem Server raus.`
                  : 'Mailcow vergisst damit auch die Zugangsdaten.'
              }
              action="Versandweg löschen"
              onConfirm={() =>
                remove.mutateAsync(undefined).then(() => {
                  notify('Versandweg gelöscht', route.title)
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
          {route ? 'Speichern' : 'Versandweg anlegen'}
        </Button>
      </div>
    </form>
  )
}

export function RouteDialog({
  target,
  ses,
  onClose,
}: {
  target: RouteEntry | 'new' | null
  ses: RouteOverview['ses']
  onClose: () => void
}) {
  return (
    <Dialog
      open={target !== null}
      onClose={onClose}
      title={target === 'new' ? 'Versandweg anlegen' : target ? `${target.title} bearbeiten` : ''}
    >
      {target && <RouteForm route={target === 'new' ? null : target} ses={ses} onClose={onClose} />}
    </Dialog>
  )
}
