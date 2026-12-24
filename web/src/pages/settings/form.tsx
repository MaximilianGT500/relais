import { useState, type ReactNode, type SubmitEvent } from 'react'
import type { PublicSettings, SettingsGroup } from '@shared/settings.ts'
import type { Text } from '@shared/speech.ts'
import { send, useSend } from '../../lib/api.ts'
import { say, t } from '../../lib/i18n.ts'
import { Button, CopyButton, Field, Input, SecretInput, Select, Switch, type Option } from '../../ui/controls.tsx'
import { cx } from '../../ui/cx.ts'
import { CheckMark } from '../../ui/marks.tsx'
import { notify } from '../../ui/overlay.tsx'

const TOUCHES = [
  'settings',
  'badges',
  'overview',
  'sending',
  'domains',
  'services',
  'blocklists',
  'reports',
  'mailboxes',
  'routes',
  'queue',
  'quarantine',
  'rspamd',
]

export interface Draft<G extends SettingsGroup> {
  value: <K extends keyof PublicSettings[G]>(key: K) => PublicSettings[G][K]
  set: <K extends keyof PublicSettings[G]>(key: K, value: PublicSettings[G][K] | string) => void
  stored: (key: keyof PublicSettings[G]) => boolean
  secret: (key: keyof PublicSettings[G]) => string
  dirty: boolean
  save: () => Promise<unknown>
  busy: boolean
  error: string | null
}

export function useDraft<G extends SettingsGroup>(group: G, settings: PublicSettings): Draft<G> {
  const [changes, setChanges] = useState<Record<string, unknown>>({})
  const [error, setError] = useState<string | null>(null)
  const saving = useSend((patch: Record<string, unknown>) => send('PUT', `settings/${group}`, patch), TOUCHES)
  const current = settings[group] as unknown as Record<string, unknown>
  return {
    value: (key) => (Object.hasOwn(changes, key) ? changes[key as string] : current[key as string]) as never,
    set: (key, value) =>
      setChanges((before) => {
        const next = { ...before, [key]: value }
        if (JSON.stringify(current[key as string]) === JSON.stringify(value)) delete next[key as string]
        return next
      }),
    stored: (key) => Boolean((current[key as string] as { set?: boolean })?.set),
    secret: (key) => (changes[key as string] as string | undefined) ?? '',
    dirty: Object.keys(changes).length > 0,
    busy: saving.isPending,
    error,
    save: async () => {
      setError(null)
      const patch = Object.fromEntries(
        Object.entries(changes).filter(
          ([key, value]) =>
            !(typeof current[key] === 'object' && current[key] !== null && 'set' in (current[key] as object) && value === ''),
        ),
      )
      try {
        await saving.mutateAsync(patch)
        setChanges({})
      } catch (problem) {
        setError(problem instanceof Error ? problem.message : t`Das hat nicht geklappt`)
        throw problem
      }
    },
  }
}

export function Form({
  draft,
  test,
  children,
  idle,
}: {
  draft: Pick<Draft<SettingsGroup>, 'dirty' | 'busy' | 'error' | 'save'>
  test?: string
  children: ReactNode
  idle?: boolean
}) {
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)
  const [testing, setTesting] = useState(false)
  const run = async () => {
    setTesting(true)
    setResult(null)
    try {
      if (draft.dirty) await draft.save()
      const { message } = await send<{ message: Text }>('POST', `test/${test}`)
      setResult({ ok: true, text: say(message) })
    } catch (problem) {
      setResult({ ok: false, text: problem instanceof Error ? problem.message : t`Keine Verbindung` })
    } finally {
      setTesting(false)
    }
  }
  const submit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    setResult(null)
    await draft.save().then(
      () => notify(t`Gespeichert`),
      () => null,
    )
  }
  return (
    <form onSubmit={submit} className="grid gap-5">
      {children}
      {draft.error && !result && (
        <p role="alert" className="text-sm text-fail">
          {draft.error}
        </p>
      )}
      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-3">
        <Button type="submit" look="solid" disabled={!draft.dirty} busy={draft.busy && !testing}>{t`Speichern`}</Button>
        {test && (
          <Button busy={testing} disabled={idle} onClick={() => void run()}>
            {draft.dirty ? t`Speichern und testen` : t`Verbindung testen`}
          </Button>
        )}
        {result && (
          <p role="status" className={cx('flex items-start gap-2 text-sm', !result.ok && 'text-fail')}>
            <CheckMark state={result.ok ? 'ok' : 'fail'} className="mt-1" />
            <span className="max-w-prose">{result.text}</span>
          </p>
        )}
      </div>
    </form>
  )
}

export function TextRow<G extends SettingsGroup>({
  draft,
  name,
  label,
  hint,
  ...props
}: {
  draft: Draft<G>
  name: keyof PublicSettings[G]
  label: string
  hint?: ReactNode
  placeholder?: string
  type?: string
  className?: string
  autoComplete?: string
}) {
  return (
    <Field label={label} hint={hint}>
      {(id) => (
        <Input id={id} value={String(draft.value(name) ?? '')} onChange={(event) => draft.set(name, event.target.value)} {...props} />
      )}
    </Field>
  )
}

export function NumberRow<G extends SettingsGroup>({
  draft,
  name,
  label,
  hint,
  unit,
  min,
  max,
}: {
  draft: Draft<G>
  name: keyof PublicSettings[G]
  label: string
  hint?: ReactNode
  unit?: string
  min: number
  max: number
}) {
  const value = draft.value(name)
  return (
    <Field label={label} hint={hint}>
      {(id) => (
        <span className="flex items-center gap-2.5 text-sm text-soft">
          <Input
            id={id}
            type="number"
            required
            min={min}
            max={max}
            value={String(value ?? '')}
            onChange={(event) => draft.set(name, (event.target.value === '' ? '' : Number(event.target.value)) as never)}
            className="num w-24 text-right text-ink"
          />
          {unit}
        </span>
      )}
    </Field>
  )
}

export function SecretRow<G extends SettingsGroup>({
  draft,
  name,
  label,
  hint,
}: {
  draft: Draft<G>
  name: keyof PublicSettings[G]
  label: string
  hint?: ReactNode
}) {
  return (
    <Field label={label} hint={hint}>
      {(id) => (
        <SecretInput
          id={id}
          stored={draft.stored(name)}
          value={draft.secret(name)}
          onChange={(event) => draft.set(name, event.target.value)}
        />
      )}
    </Field>
  )
}

export function SwitchRow<G extends SettingsGroup>({
  draft,
  name,
  label,
  hint,
}: {
  draft: Draft<G>
  name: keyof PublicSettings[G]
  label: string
  hint?: ReactNode
}) {
  return (
    <div className="flex items-start justify-between gap-6">
      <div>
        <div className="text-sm font-medium">{label}</div>
        {hint && <div className="max-w-prose text-xs text-faint">{hint}</div>}
      </div>
      <Switch label={label} checked={Boolean(draft.value(name))} onChange={(checked) => draft.set(name, checked as never)} />
    </div>
  )
}

export function ChoiceRow<G extends SettingsGroup, T extends string>({
  draft,
  name,
  label,
  hint,
  options,
  parse = (value) => value,
}: {
  draft: Draft<G>
  name: keyof PublicSettings[G]
  label: string
  hint?: ReactNode
  options: Option<T>[]
  parse?: (value: T) => unknown
}) {
  return (
    <Field label={label} hint={hint}>
      {() => (
        <Select
          label={label}
          className="h-9"
          value={String(draft.value(name)) as T}
          options={options}
          onChange={(value) => draft.set(name, parse(value) as never)}
        />
      )}
    </Field>
  )
}

export function ListRow<G extends SettingsGroup>({
  draft,
  name,
  label,
  hint,
  placeholder,
}: {
  draft: Draft<G>
  name: keyof PublicSettings[G]
  label: string
  hint?: ReactNode
  placeholder?: string
}) {
  const value = draft.value(name) as string[]
  const [text, setText] = useState(value.join('\n'))
  return (
    <Field label={label} hint={hint}>
      {(id) => (
        <textarea
          id={id}
          rows={Math.max(2, Math.min(6, text.split('\n').length))}
          spellCheck={false}
          placeholder={placeholder}
          value={text}
          onChange={(event) => {
            setText(event.target.value)
            draft.set(
              name,
              event.target.value
                .split(/[\n,;]+/)
                .map((line) => line.trim())
                .filter(Boolean) as never,
            )
          }}
          className="w-full resize-y rounded-md border border-edge bg-transparent px-3 py-2 text-sm placeholder:text-faint hover:border-faint focus-visible:outline-offset-0"
        />
      )}
    </Field>
  )
}

export function Steps({ items }: { items: ReactNode[] }) {
  return (
    <ol className="grid gap-2 text-sm text-soft">
      {items.map((item, index) => (
        <li key={index} className="grid grid-cols-[18px_minmax(0,1fr)] gap-2">
          <span className="num text-faint">{index + 1}</span>
          <span>{item}</span>
        </li>
      ))}
    </ol>
  )
}

export function Snippet({ text }: { text: string }) {
  return (
    <div className="flex items-start gap-2 rounded-md border border-line bg-sheet py-2 pr-2 pl-3">
      <pre className="min-w-0 flex-1 overflow-x-auto font-mono text-xs leading-5 whitespace-pre text-soft">{text}</pre>
      <CopyButton text={text} />
    </div>
  )
}

export function Panel({ title, text, children, aside }: { title: string; text?: ReactNode; children: ReactNode; aside?: ReactNode }) {
  return (
    <section>
      <h2 className="text-lg font-medium">{title}</h2>
      {text && <div className="mt-1 max-w-prose text-soft">{text}</div>}
      <div
        className={cx(
          'mt-7',
          aside ? 'grid grid-cols-1 gap-x-14 gap-y-10 xl:grid-cols-[minmax(0,480px)_minmax(0,460px)]' : 'max-w-[480px]',
        )}
      >
        <div className="max-w-[520px] min-w-0">{children}</div>
        {aside && <aside className="max-w-[520px] min-w-0">{aside}</aside>}
      </div>
    </section>
  )
}
