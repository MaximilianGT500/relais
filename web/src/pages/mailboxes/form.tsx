import { Dices } from 'lucide-react'
import { useState, type ReactNode, type SubmitEvent } from 'react'
import { routeTitle } from '@shared/routes.ts'
import type { MailProtocol } from '@shared/types.ts'
import type { MailboxEntry, MailboxOverview } from '@shared/views.ts'
import { Meter } from '../../charts/small.tsx'
import { send, useSend } from '../../lib/api.ts'
import { ago, bytes, count, date, percent, plural } from '../../lib/format.ts'
import { say, t } from '../../lib/i18n.ts'
import { createPassword, passwordProblem, rulesText } from '../../lib/password.ts'
import { useGo } from '../../lib/search.ts'
import { useServer } from '../../lib/ways.ts'
import { Button, CopyButton, Field, Input, Select, Switch } from '../../ui/controls.tsx'
import { Facts } from '../../ui/layout.tsx'
import { Confirm, complain, notify } from '../../ui/overlay.tsx'
import { RiskDialog, riskOf, type Risk } from '../routes/risk.tsx'

const MB = 1_048_576
const GB = 1024 * MB
const TOUCHES = ['mailboxes', 'routes', 'domains', 'overview']

const PROTOCOLS: { id: MailProtocol; title: string; hint: string }[] = [
  { id: 'imap', title: 'IMAP', hint: t`Mailprogramme und Handys` },
  { id: 'smtp', title: 'SMTP', hint: t`Senden über ein Mailprogramm` },
  { id: 'pop3', title: 'POP3', hint: t`Ältere Mailprogramme` },
  { id: 'eas', title: 'ActiveSync', hint: t`Exchange-Konten auf dem Handy` },
  { id: 'dav', title: t`CalDAV und CardDAV`, hint: t`Kalender und Kontakte` },
  { id: 'sieve', title: 'Sieve', hint: t`Filterregeln im Mailprogramm verwalten` },
]

const FRAMES = [
  { value: 's', label: t`je Sekunde` },
  { value: 'm', label: t`je Minute` },
  { value: 'h', label: t`je Stunde` },
  { value: 'd', label: t`je Tag` },
]

interface Draft {
  local: string
  domain: string
  name: string
  active: boolean
  quota: string
  password: string
  protocols: MailProtocol[]
  webmail: boolean
  forceTlsIn: boolean
  forceTlsOut: boolean
  forcePassword: boolean
  route: string
  limited: boolean
  limit: string
  frame: string
}

const gigabytes = (value: number) => String(Math.round((value / GB) * 100) / 100)

function draftOf(box: MailboxEntry | null, data: MailboxOverview, domain: string): Draft {
  const home = data.domains.find((entry) => entry.name === domain) ?? data.domains[0]
  return {
    local: '',
    domain: home?.name ?? '',
    name: box?.name ?? '',
    active: box?.active ?? true,
    quota: gigabytes(box?.quota ?? home?.defaultQuota ?? 3 * GB),
    password: '',
    protocols: box?.protocols ?? PROTOCOLS.map((entry) => entry.id),
    webmail: box?.webmail ?? true,
    forceTlsIn: box?.forceTlsIn ?? false,
    forceTlsOut: box?.forceTlsOut ?? false,
    forcePassword: box?.forcePassword ?? false,
    route: String(box?.route ?? 0),
    limited: Boolean(box?.limit && !box.limitInherited),
    limit: String(box?.limit && !box.limitInherited ? box.limit.value : 100),
    frame: box?.limit && !box.limitInherited ? box.limit.frame : 'h',
  }
}

function payloadOf(draft: Draft) {
  return {
    name: draft.name.trim(),
    active: draft.active,
    quota: Math.round(Number(draft.quota.replace(',', '.')) * 1024) * MB,
    password: draft.password,
    protocols: PROTOCOLS.map((entry) => entry.id).filter((id) => draft.protocols.includes(id)),
    webmail: draft.webmail,
    forceTlsIn: draft.forceTlsIn,
    forceTlsOut: draft.forceTlsOut,
    forcePassword: draft.forcePassword,
    route: Number(draft.route),
    limit: draft.limited ? { value: Number(draft.limit), frame: draft.frame } : null,
  }
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="grid grid-cols-1 gap-x-8 gap-y-4 border-t border-line py-6 sm:grid-cols-[130px_minmax(0,1fr)]">
      <h3 className="font-medium">{title}</h3>
      <div className="grid gap-4">{children}</div>
    </section>
  )
}

export function Toggle({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string
  hint?: ReactNode
  checked: boolean
  onChange: (checked: boolean) => void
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

function PasswordField({
  value,
  onChange,
  rules,
  required,
}: {
  value: string
  onChange: (value: string) => void
  rules: MailboxOverview['password']
  required: boolean
}) {
  const problem = passwordProblem(value, rules)
  return (
    <Field label={required ? t`Passwort` : t`Neues Passwort`} hint={problem ?? rulesText(rules)}>
      {(id) => (
        <span className="flex items-center gap-2">
          <Input
            id={id}
            required={required}
            value={value}
            autoComplete="new-password"
            placeholder={required ? undefined : t`Leer lassen, um es zu behalten`}
            onChange={(event) => onChange(event.target.value)}
            className="min-w-0 flex-1 font-mono text-xs"
          />
          {value && <CopyButton text={value} label={t`Passwort kopieren`} />}
          <Button icon={<Dices size={15} />} className="h-9" onClick={() => onChange(createPassword(rules))}>{t`Erzeugen`}</Button>
        </span>
      )}
    </Field>
  )
}

export function MailboxForm({
  box,
  data,
  domain,
  onClose,
}: {
  box: MailboxEntry | null
  data: MailboxOverview
  domain: string
  onClose: () => void
}) {
  const go = useGo()
  const server = useServer()
  const [start] = useState(() => draftOf(box, data, domain))
  const [draft, setDraft] = useState(start)
  const [error, setError] = useState<string | null>(null)
  const [risk, setRisk] = useState<Risk | null>(null)
  const set = (patch: Partial<Draft>) => setDraft((before) => ({ ...before, ...patch }))
  const home = data.domains.find((entry) => entry.name === (box?.domain ?? draft.domain))
  const most = box ? box.quotaMax : (home?.quotaLeft ?? 0)
  const external = box !== null && server.kind === 'mailcow' && box.login !== 'mailcow'
  const dirty = JSON.stringify(start) !== JSON.stringify(draft)
  const byDomain = home?.route ? data.routes.find((route) => route.id === home.route) : undefined

  const save = useSend((force: boolean) => {
    const payload = payloadOf(draft)
    if (!box) return send('POST', 'mailboxes', { ...payload, address: `${draft.local.trim()}@${draft.domain}`, force })
    const before = payloadOf(start) as Record<string, unknown>
    const patch = Object.fromEntries(
      Object.entries(payload).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(before[key])),
    )
    return send('PUT', `mailboxes/${encodeURIComponent(box.address)}`, { ...patch, force })
  }, TOUCHES)
  const remove = useSend(() => send('DELETE', `mailboxes/${encodeURIComponent(box!.address)}`), TOUCHES)

  const run = (force: boolean) =>
    save.mutate(force, {
      onSuccess: () => {
        notify(box ? t`Postfach gespeichert` : t`Postfach angelegt`, box?.address ?? `${draft.local.trim()}@${draft.domain}`)
        onClose()
      },
      onError: (failure) => {
        const found = riskOf(failure)
        if (found) setRisk(found)
        else setError(failure.message)
      },
    })

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    const quota = Number(draft.quota.replace(',', '.'))
    if (!Number.isFinite(quota) || quota < 0) return setError(t`Der Speicher muss eine Zahl sein`)
    const problem = passwordProblem(draft.password, data.password)
    if (problem) return setError(t`Passwort: ${problem}`)
    setError(null)
    run(false)
  }

  return (
    <form onSubmit={submit}>
      {box && (
        <header className="pt-6 pb-6">
          <h2 className="text-lg font-medium break-all">{box.address}</h2>
          <div className="mt-4 max-w-80">
            <Meter share={box.quota > 0 ? box.used / box.quota : 0} label={t`Speicher`} />
            <p className="num mt-1.5 text-sm text-soft">
              {bytes(box.used)} {box.quota > 0 ? t`von ${bytes(box.quota)}, ${percent(box.used / box.quota, 0)}` : t`ohne Grenze`}
              {server.can('mailbox_details') && `, ${plural(box.messages, t`Nachricht`, t`Nachrichten`)}`}
            </p>
          </div>
          <Facts
            className="mt-5"
            items={[
              ...(server.can('mailbox_details')
                ? ([
                    [t`Zuletzt IMAP`, box.lastImap ? ago(box.lastImap) : t`nie`],
                    [t`Zuletzt SMTP`, box.lastSmtp ? ago(box.lastSmtp) : t`nie`],
                  ] as [string, ReactNode][])
                : []),
              ...(box.created ? ([[t`Angelegt`, date(Date.parse(box.created.replace(' ', 'T')))]] as [string, ReactNode][]) : []),
            ]}
          />
          <Button className="mt-5" onClick={() => go('/nachrichten', { q: box.address })}>{t`Nachrichten ansehen`}</Button>
        </header>
      )}

      <Group title={t`Allgemein`}>
        {!box && (
          <Field label={t`Adresse`}>
            {(id) => (
              <span className="flex flex-wrap items-center gap-2">
                <Input
                  id={id}
                  required
                  value={draft.local}
                  placeholder="emi"
                  pattern="[^@\s]+"
                  title={t`Der Teil vor dem @`}
                  onChange={(event) => set({ local: event.target.value })}
                  className="w-44 max-sm:w-full"
                />
                <span className="text-faint">@</span>
                <Select
                  label={t`Domain`}
                  className="h-9"
                  value={draft.domain}
                  options={data.domains.map((entry) => ({ value: entry.name, label: entry.name }))}
                  onChange={(value) => {
                    const next = data.domains.find((entry) => entry.name === value)
                    set({ domain: value, ...(next && draft.quota === start.quota ? { quota: gigabytes(next.defaultQuota) } : {}) })
                  }}
                />
              </span>
            )}
          </Field>
        )}
        <Field label={t`Name`}>
          {(id) => (
            <Input id={id} value={draft.name} maxLength={200} placeholder="Emi" onChange={(event) => set({ name: event.target.value })} />
          )}
        </Field>
        <Field
          label={t`Speicher`}
          hint={
            most === 0
              ? t`0 bedeutet ohne Grenze`
              : box
                ? t`Höchstens ${bytes(most)} in dieser Domain`
                : t`Höchstens ${bytes(most)} in dieser Domain, 0 bedeutet ohne Grenze`
          }
        >
          {(id) => (
            <span className="flex items-center gap-2.5 text-sm text-soft">
              <Input
                id={id}
                inputMode="decimal"
                required
                value={draft.quota}
                onChange={(event) => set({ quota: event.target.value })}
                className="num w-24 text-right text-ink"
              />
              {t`GB`}
            </span>
          )}
        </Field>
        {server.can('mailbox_details') && (
          <Toggle
            label={t`Aktiv`}
            hint={t`Ausgeschaltet nimmt das Postfach nichts mehr an und niemand kann sich anmelden.`}
            checked={draft.active}
            onChange={(active) => set({ active })}
          />
        )}
      </Group>

      <Group title={t`Anmeldung`}>
        {external ? (
          <p className="text-sm text-soft">{t`Die Anmeldung läuft über ${box.login}. Das Passwort änderst du dort.`}</p>
        ) : (
          <>
            <PasswordField value={draft.password} rules={data.password} required={!box} onChange={(password) => set({ password })} />
            {server.can('protocols') && (
              <Toggle
                label={t`Neues Passwort verlangen`}
                hint={t`Beim nächsten Anmelden in Mailcow muss ein eigenes Passwort gesetzt werden.`}
                checked={draft.forcePassword}
                onChange={(forcePassword) => set({ forcePassword })}
              />
            )}
          </>
        )}
      </Group>

      {server.can('protocols') && (
        <Group title={t`Zugriff`}>
          {PROTOCOLS.map((entry) => (
            <Toggle
              key={entry.id}
              label={entry.title}
              hint={entry.hint}
              checked={draft.protocols.includes(entry.id)}
              onChange={(checked) =>
                set({ protocols: checked ? [...draft.protocols, entry.id] : draft.protocols.filter((id) => id !== entry.id) })
              }
            />
          ))}
          <Toggle label={t`Webmail`} hint={t`SOGo im Browser`} checked={draft.webmail} onChange={(webmail) => set({ webmail })} />
        </Group>
      )}

      <Group title={t`Versand`}>
        <Field label={t`Versandweg`} hint={t`Gilt nur für dieses Postfach und geht vor der Einstellung der Domain.`}>
          {() => (
            <Select
              label={t`Versandweg`}
              className="h-9 w-full sm:w-80"
              value={draft.route}
              onChange={(route) => set({ route })}
              options={[
                { value: '0', label: t`Wie die Domain`, hint: say(byDomain ? routeTitle(byDomain.host) : t`Direkt vom eigenen Server`) },
                ...data.routes.map((route) => ({
                  value: String(route.id),
                  label: say(routeTitle(route.host)),
                  hint: route.active ? `${route.host}:${route.port}` : t`${`${route.host}:${route.port}`}, ausgeschaltet`,
                })),
              ]}
            />
          )}
        </Field>
        {server.can('limits') && (
          <Toggle
            label={t`Eigenes Sendelimit`}
            hint={
              box?.limit && box.limitInherited
                ? t`Ohne eigenes Limit gilt das der Domain: ${count(box.limit.value)} ${FRAMES.find((entry) => entry.value === box.limit!.frame)?.label ?? ''}`
                : t`Bremst den Versand, falls jemand das Passwort errät.`
            }
            checked={draft.limited}
            onChange={(limited) => set({ limited })}
          />
        )}
        {draft.limited && (
          <div className="flex items-center gap-2.5 text-sm text-soft">
            <Input
              type="number"
              required
              min={1}
              max={1_000_000}
              aria-label={t`Nachrichten`}
              value={draft.limit}
              onChange={(event) => set({ limit: event.target.value })}
              className="num w-24 text-right text-ink"
            />
            {t`Nachrichten`}
            <Select label={t`Zeitraum`} className="h-9" value={draft.frame} options={FRAMES} onChange={(frame) => set({ frame })} />
          </div>
        )}
        {server.can('tls_policy') && (
          <>
            <Toggle
              label={t`Nur verschlüsselt senden`}
              hint={t`Server ohne TLS bekommen dann keine E-Mail mehr von diesem Postfach.`}
              checked={draft.forceTlsOut}
              onChange={(forceTlsOut) => set({ forceTlsOut })}
            />
            <Toggle
              label={t`Nur verschlüsselt empfangen`}
              hint={t`E-Mails von Servern ohne TLS werden abgewiesen.`}
              checked={draft.forceTlsIn}
              onChange={(forceTlsIn) => set({ forceTlsIn })}
            />
          </>
        )}
      </Group>

      <footer className="sticky -bottom-16 -mx-5 -mb-16 flex flex-wrap items-center gap-2 border-t border-line bg-ground px-5 py-4 sm:-mx-8 sm:px-8">
        {box && (
          <span className="mr-auto">
            <Confirm
              trigger={<Button look="danger" busy={remove.isPending}>{t`Löschen`}</Button>}
              title={t`${box.address} löschen?`}
              text={t`Das Postfach verschwindet mit allen Nachrichten, Kalendern und Kontakten. Das lässt sich in Relais nicht rückgängig machen. Aliasse, die nur hierher führen, werden mitgelöscht.`}
              action={t`Postfach löschen`}
              onConfirm={() =>
                remove.mutateAsync(undefined).then(() => {
                  notify(t`Postfach gelöscht`, box.address)
                  onClose()
                }, complain)
              }
            />
          </span>
        )}
        {error && (
          <p role="alert" className="min-w-0 flex-1 basis-60 text-sm text-fail">
            {error}
          </p>
        )}
        <span className="ml-auto flex gap-2">
          <Button look="quiet" onClick={onClose}>{t`Abbrechen`}</Button>
          <Button type="submit" look="solid" disabled={!dirty} busy={save.isPending}>
            {box ? t`Speichern` : t`Postfach anlegen`}
          </Button>
        </span>
      </footer>
      <RiskDialog risk={risk} onClose={() => setRisk(null)} onForce={() => run(true)} />
    </form>
  )
}
