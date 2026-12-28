import { Link } from '@tanstack/react-router'
import { useState, type SubmitEvent } from 'react'
import type { FallbackConfig, FallbackItem } from '@shared/types.ts'
import type { RouteEntry, RouteOverview } from '@shared/views.ts'
import { send, useSend } from '../../lib/api.ts'
import { list, MINUTE, moment, plural, time } from '../../lib/format.ts'
import { rich, say, t } from '../../lib/i18n.ts'
import { Button, Field, Input, Segments, Select, Switch } from '../../ui/controls.tsx'
import { cx } from '../../ui/cx.ts'
import { CheckMark } from '../../ui/marks.tsx'
import { Confirm, Dialog, complain, notify } from '../../ui/overlay.tsx'

const TOUCHES = ['routes', 'mailboxes', 'domains', 'services', 'badges', 'incidents', 'queue', 'settings']
const FRESH: Omit<FallbackConfig, 'target'> = {
  auto: false,
  roundtrip: null,
  control: null,
  fails: 3,
  slow: true,
  back: 'auto',
  goods: 3,
  minutes: 60,
}

const placesOf = ({ domains, mailboxes }: { domains: string[]; mailboxes: string[] }) => {
  const names = [...domains, ...mailboxes]
  return names.length <= 4
    ? list(names)
    : list([
        ...(domains.length > 0 ? [plural(domains.length, t`Domain`, t`Domains`)] : []),
        ...(mailboxes.length > 0 ? [plural(mailboxes.length, t`Postfach`, t`Postfächer`)] : []),
      ])
}

function Progress({ item }: { item: FallbackItem }) {
  if (!item.move) {
    if (!item.auto || item.problem) return null
    if (item.bad > 0)
      return <span className="text-wait">{t`${item.bad} von ${item.fails} Fehlschlägen in Folge, danach stellt Relais um.`}</span>
    return null
  }
  if (item.move.by === 'hand' || item.back === 'hand' || !item.auto) return <>{t`Zurück geht es von Hand.`}</>
  const earliest = item.move.at + item.minutes * MINUTE
  return (
    <>
      {t`${Math.min(item.good, item.goods)} von ${item.goods} pünktlichen Testnachrichten für den Rückweg.`}
      {earliest > Date.now() && ` ${t`Frühestens um ${time(earliest)} Uhr.`}`}
    </>
  )
}

export function FallbackLine({ route, editable, onEdit }: { route: RouteEntry; editable: boolean; onEdit: () => void }) {
  const item = route.fallback
  const turn = useSend((away: boolean) => send('POST', `routes/${route.id}/fallback/switch`, { away }), TOUCHES)
  const change = (away: boolean) =>
    turn.mutateAsync(away).then(() => notify(away ? t`Ausweichweg genommen` : t`Zurückgestellt`, say(route.title)), complain)
  if (!item)
    return editable ? (
      <div className="lg:col-span-3 lg:-mt-2">
        <Button look="quiet" className="ml-[10px]" onClick={onEdit}>{t`Ausweichweg einrichten`}</Button>
      </div>
    ) : null
  const { move } = item
  const auto = item.auto ? t`Relais stellt bei einem Ausfall von selbst um` : t`nur von Hand`
  return (
    <div
      className={cx(
        'grid min-w-0 grid-cols-1 items-start gap-x-8 gap-y-3 text-sm max-lg:ml-[22px] lg:col-span-3 lg:ml-[22px] lg:grid-cols-[minmax(0,1fr)_auto]',
        (move || item.problem || item.down) && 'rounded-md border border-line bg-sheet px-4 py-3',
      )}
    >
      <div className="grid min-w-0 gap-1">
        {move ? (
          <p className="flex items-start gap-2">
            <CheckMark state="warn" className="mt-1" />
            <span className="min-w-0 break-words">
              <span className="font-medium">{t`Weicht seit ${moment(move.at)} auf ${move.target} aus`}</span>
              <span className="text-soft">: {placesOf(move)}</span>
            </span>
          </p>
        ) : (
          <p className="text-soft">
            {t`Ausweichweg: ${item.title}`}, {auto}
          </p>
        )}
        {move?.reason && <p className="break-words text-soft">{say(move.reason)}</p>}
        {item.problem && (
          <p className="flex items-start gap-2 text-fail">
            <CheckMark state="fail" className="mt-1" />
            <span className="min-w-0 break-words">{say(item.problem)}</span>
          </p>
        )}
        {item.blocked && <p className="break-words text-fail">{say(item.blocked)}</p>}
        <p className="text-soft empty:hidden">
          <Progress item={item} />
        </p>
        {item.stays.map((stay) => (
          <p key={stay.name} className="break-words text-wait">
            {t`${stay.name} bleibt hier: ${stay.reason}`}
          </p>
        ))}
      </div>
      {editable && (
        <div className={cx('flex flex-wrap items-center gap-1', !move && 'max-lg:-ml-3')}>
          {move ? (
            <Button busy={turn.isPending} onClick={() => void change(false)}>{t`Zurückstellen`}</Button>
          ) : (
            <Confirm
              trigger={<Button look="quiet" busy={turn.isPending}>{t`Jetzt ausweichen`}</Button>}
              title={t`${route.title} auf ${item.title} umstellen?`}
              text={t`Relais ordnet alle Domains und Postfächer dieses Weges dem Ausweichweg zu, soweit der sie annimmt. Zurück geht es dann nur von Hand.`}
              action={t`Umstellen`}
              onConfirm={() => change(true)}
            />
          )}
          <Button look="quiet" onClick={onEdit}>{t`Ausweichweg ändern`}</Button>
        </div>
      )}
    </div>
  )
}

function FallbackForm({ route, data, onClose }: { route: RouteEntry; data: RouteOverview; onClose: () => void }) {
  const others = data.routes.filter((entry) => entry.id !== route.id)
  const known = route.fallback
  const [draft, setDraft] = useState<FallbackConfig>(() => {
    if (known) {
      const { target, auto, roundtrip, control, fails, slow, back, goods, minutes } = known
      const there = (id: number | null) => (data.roundtrips.some((entry) => entry.id === id) ? id : null)
      return { target, auto, roundtrip: there(roundtrip), control: there(control), fails, slow, back, goods, minutes }
    }
    return { ...FRESH, target: others.find((entry) => entry.active)?.id ?? 0 }
  })
  const [error, setError] = useState<string | null>(null)
  const set = (patch: Partial<FallbackConfig>) => setDraft((before) => ({ ...before, ...patch }))
  const save = useSend(() => send<{ bound: string | null }>('PUT', `routes/${route.id}/fallback`, draft), TOUCHES)
  const remove = useSend(() => send('DELETE', `routes/${route.id}/fallback`), TOUCHES)
  const chosen = data.roundtrips.find((entry) => entry.id === draft.roundtrip)
  const box = data.domains.flatMap((domain) => domain.mailboxes).find((entry) => entry.address === chosen?.from)
  const controls = data.roundtrips.filter((entry) => entry.id !== draft.roundtrip && (!chosen || entry.to === chosen.to))
  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError(null)
    save.mutate(undefined, {
      onSuccess: ({ bound }) => {
        notify(t`Ausweichweg gespeichert`, bound ? t`${bound} sendet jetzt immer über ${route.title}` : say(route.title))
        onClose()
      },
      onError: (problem) => setError(problem.message),
    })
  }
  const amount = (key: 'fails' | 'goods' | 'minutes', label: string, unit: string, min: number, max: number) => (
    <Field label={label}>
      {(id) => (
        <span className="flex items-center gap-2.5 text-sm text-soft">
          <Input
            id={id}
            type="number"
            required
            min={min}
            max={max}
            value={String(draft[key])}
            onChange={(event) => set({ [key]: Number(event.target.value) })}
            className="num w-20 text-right text-ink"
          />
          {unit}
        </span>
      )}
    </Field>
  )
  return (
    <form onSubmit={submit} className="grid gap-5">
      <Field
        label={t`Ausweichen auf`}
        hint={t`Domains, die der Ausweichweg nicht kennt oder nicht bestätigt hat, bleiben, wo sie sind. Relais meldet sie dir.`}
      >
        {() => (
          <Select
            label={t`Ausweichen auf`}
            className="h-9"
            value={String(draft.target)}
            options={[
              { value: '0', label: t`Direkt`, hint: t`Vom eigenen Server` },
              ...others.map((entry) => ({
                value: String(entry.id),
                label: say(entry.title),
                hint: entry.active ? `${entry.host}:${entry.port}` : t`Ausgeschaltet`,
              })),
            ]}
            onChange={(value) => set({ target: Number(value) })}
          />
        )}
      </Field>
      <div className="flex items-start justify-between gap-6">
        <div>
          <div className="text-sm font-medium">{t`Bei einem Ausfall von selbst umstellen`}</div>
          <div className="max-w-prose text-xs text-faint">{t`Sonst stellst du mit einem Klick um, sobald du es für nötig hältst.`}</div>
        </div>
        <Switch
          label={t`Bei einem Ausfall von selbst umstellen`}
          checked={draft.auto}
          onChange={(auto) => set({ auto, roundtrip: draft.roundtrip ?? (auto ? (data.roundtrips[0]?.id ?? null) : null) })}
        />
      </div>
      {draft.auto && data.roundtrips.length === 0 && (
        <p className="text-sm text-wait">
          {rich(t`Dafür braucht Relais eine Testnachricht, die über diesen Weg geht. Leg sie zuerst in den <0>Einstellungen</0> an.`, [
            <Link to="/einstellungen" search={{ section: 'roundtrip' } as never} className="text-ink underline underline-offset-4" />,
          ])}
        </p>
      )}
      {draft.auto && data.roundtrips.length > 0 && (
        <>
          <Field
            label={t`Testnachricht über diesen Weg`}
            hint={
              box && box.route !== route.id
                ? t`Beim Speichern ordnet Relais ${box.address} fest diesem Versandweg zu. Das Postfach weicht nie mit aus, nimm also eines, über das sonst niemand schreibt.`
                : t`Ihr Absender ist fest an diesen Versandweg gebunden und weicht nie mit aus. So merkt Relais, wann der Weg wieder geht.`
            }
          >
            {() => (
              <Select
                label={t`Testnachricht über diesen Weg`}
                className="h-9"
                value={String(draft.roundtrip ?? '')}
                options={data.roundtrips.map((entry) => ({
                  value: String(entry.id),
                  label: entry.name,
                  hint: entry.enabled ? t`${entry.from} an ${entry.to}` : t`Ausgeschaltet`,
                }))}
                onChange={(value) => set({ roundtrip: Number(value), control: draft.control === Number(value) ? null : draft.control })}
              />
            )}
          </Field>
          <Field
            label={t`Gegenprobe, freiwillig`}
            hint={t`Eine zweite Testnachricht über einen anderen Weg an dasselbe Ziel. Kommt auch sie nicht an, liegt es am Ziel, und Relais stellt nichts um.`}
          >
            {() => (
              <Select
                label={t`Gegenprobe, freiwillig`}
                className="h-9"
                value={String(draft.control ?? 0)}
                options={[
                  { value: '0', label: t`Keine` },
                  ...controls.map((entry) => ({ value: String(entry.id), label: entry.name, hint: t`${entry.from} an ${entry.to}` })),
                ]}
                onChange={(value) => set({ control: Number(value) || null })}
              />
            )}
          </Field>
          {amount('fails', t`Umstellen nach`, t`Fehlschlägen in Folge`, 1, 20)}
          <div className="flex items-start justify-between gap-6">
            <div className="text-sm font-medium">{t`Zu langsam zählt auch als Fehlschlag`}</div>
            <Switch label={t`Zu langsam zählt auch als Fehlschlag`} checked={draft.slow} onChange={(slow) => set({ slow })} />
          </div>
          <Field label={t`Zurück zu diesem Weg`}>
            {() => (
              <span>
                <Segments
                  label={t`Zurück zu diesem Weg`}
                  value={draft.back}
                  options={[
                    { value: 'auto', label: t`Von selbst` },
                    { value: 'hand', label: t`Nur von Hand` },
                  ]}
                  onChange={(back) => set({ back })}
                />
              </span>
            )}
          </Field>
          {draft.back === 'auto' && (
            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
              {amount('goods', t`Zurück nach`, t`pünktlichen in Folge`, 1, 20)}
              {amount('minutes', t`Frühestens nach`, t`Minuten`, 0, 1440)}
            </div>
          )}
        </>
      )}
      <p className="text-sm text-soft">{t`Nachrichten, die in deiner Warteschlange hängen, versucht dein Server nach dem Umstellen gleich noch einmal. Was der Dienst schon angenommen hat, holt Relais nicht zurück.`}</p>
      {error && (
        <p role="alert" className="text-sm text-fail">
          {error}
        </p>
      )}
      <div className="mt-1 flex flex-wrap items-center justify-end gap-2">
        {known && !known.move && (
          <Button
            look="danger"
            className="mr-auto"
            busy={remove.isPending}
            onClick={() =>
              remove.mutate(undefined, {
                onSuccess: () => {
                  notify(t`Ausweichweg entfernt`, say(route.title))
                  onClose()
                },
                onError: (problem) => setError(problem.message),
              })
            }
          >{t`Entfernen`}</Button>
        )}
        <Button look="quiet" onClick={onClose}>{t`Abbrechen`}</Button>
        <Button type="submit" look="solid" disabled={draft.auto && draft.roundtrip === null} busy={save.isPending}>{t`Speichern`}</Button>
      </div>
    </form>
  )
}

export function FallbackDialog({ route, data, onClose }: { route: RouteEntry | null; data: RouteOverview; onClose: () => void }) {
  return (
    <Dialog open={route !== null} onClose={onClose} title={route ? t`Ausweichweg für ${route.title}` : ''}>
      {route && <FallbackForm key={route.id} route={route} data={data} onClose={onClose} />}
    </Dialog>
  )
}
