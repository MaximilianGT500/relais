import { useState, type SubmitEvent } from 'react'
import { presetIdFor } from '@shared/routes.ts'
import type { Text } from '@shared/speech.ts'
import type { RouteEntry, RouteOverview } from '@shared/views.ts'
import { send } from '../../lib/api.ts'
import { say, t } from '../../lib/i18n.ts'
import { Button, Field, Input } from '../../ui/controls.tsx'
import { cx } from '../../ui/cx.ts'
import { CheckMark } from '../../ui/marks.tsx'
import { Dialog } from '../../ui/overlay.tsx'

interface Result {
  ok: boolean
  cause: Text | null
  answer: string
  dialog: string[]
}

const SIMULATOR = 'success@simulator.amazonses.com'

function firstSender(route: RouteEntry, data: RouteOverview): string {
  if (route.mailboxes[0]) return route.mailboxes[0]
  const domain =
    data.domains.find((entry) => route.domains.includes(entry.name)) ??
    data.domains.find((entry) => entry.standing.some((found) => found.route === route.id && found.state === 'verified'))
  return (domain ?? data.domains[0])?.mailboxes[0]?.address ?? ''
}

function TestForm({ route, data, onClose }: { route: RouteEntry; data: RouteOverview; onClose: () => void }) {
  const ses = presetIdFor(route.host) === 'ses'
  const [from, setFrom] = useState(() => firstSender(route, data))
  const [to, setTo] = useState(ses ? SIMULATOR : '')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<Result | null>(null)
  const submit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    setBusy(true)
    setResult(null)
    try {
      setResult(await send<Result>('POST', `routes/${route.id}/test`, { from, to }))
    } catch (problem) {
      setResult({ ok: false, cause: null, answer: problem instanceof Error ? problem.message : t`Keine Antwort`, dialog: [] })
    } finally {
      setBusy(false)
    }
  }
  return (
    <form onSubmit={submit} className="grid gap-5">
      <p className="text-soft">{t`Mailcow baut die Verbindung auf und verschickt darüber eine kurze Testnachricht. So siehst du, ob Zugang und Absender stimmen.`}</p>
      <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
        <Field label={t`Absender`}>
          {(id) => <Input id={id} type="email" required value={from} onChange={(event) => setFrom(event.target.value)} />}
        </Field>
        <Field label={t`Empfänger|einer`} hint={ses && to === SIMULATOR ? t`Testadresse von Amazon, schadet deinem Ruf nicht` : undefined}>
          {(id) => (
            <Input id={id} type="email" required value={to} placeholder="emi@example.com" onChange={(event) => setTo(event.target.value)} />
          )}
        </Field>
      </div>
      {result && (
        <div role="status">
          <p className={cx('flex items-start gap-2.5', !result.ok && 'text-fail')}>
            <CheckMark state={result.ok ? 'ok' : 'fail'} className="mt-1.5" />
            <span className="min-w-0 break-words">
              {result.ok ? t`Der Dienst hat die Testnachricht angenommen` : say(result.cause ?? result.answer)}
              {(result.ok || result.cause) && result.answer && <span className="block text-sm text-soft">{say(result.answer)}</span>}
            </span>
          </p>
          {result.dialog.length > 0 && (
            <pre
              tabIndex={0}
              aria-label={t`Ablauf der Verbindung`}
              className="mt-3 max-h-72 overflow-auto rounded-md border border-line p-3 font-mono text-xs leading-5 whitespace-pre-wrap text-soft"
            >
              {result.dialog.map((line, index) => {
                const [, side, text] = /^(SERVER -> CLIENT|CLIENT -> SERVER): ?(.*)$/.exec(line) ?? []
                return (
                  <span
                    key={index}
                    className={cx('block', side === 'CLIENT -> SERVER' ? 'text-faint' : /^[45]\d\d/.test(text ?? '') && 'text-fail')}
                  >
                    {side ? `${side === 'CLIENT -> SERVER' ? '>' : '<'} ${text}` : line}
                  </span>
                )
              })}
            </pre>
          )}
        </div>
      )}
      <div className="flex justify-end gap-2">
        <Button look="quiet" onClick={onClose}>{t`Schließen`}</Button>
        <Button type="submit" look="solid" busy={busy}>
          {result ? t`Noch einmal testen` : t`Testnachricht senden`}
        </Button>
      </div>
    </form>
  )
}

export function TestDialog({ route, data, onClose }: { route: RouteEntry | null; data: RouteOverview; onClose: () => void }) {
  return (
    <Dialog open={route !== null} onClose={onClose} title={route ? t`${route.title} testen` : ''} width="max-w-xl">
      {route && <TestForm route={route} data={data} onClose={onClose} />}
    </Dialog>
  )
}
