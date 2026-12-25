import { createContext, use, useEffect, useState, type ReactNode, type SubmitEvent } from 'react'
import type { SessionInfo } from '@shared/types.ts'
import { queries, send, useApi } from '../lib/api.ts'
import { preferred, t, wanted } from '../lib/i18n.ts'
import { Button, Field, Input, SecretInput } from '../ui/controls.tsx'
import { Problem } from '../ui/layout.tsx'
import { Logo } from '../ui/marks.tsx'
import { LanguageSelect } from './language.tsx'
import { ThemeSelect } from './theme.tsx'

const SessionContext = createContext<SessionInfo | null>(null)

export function useSession(): SessionInfo {
  const session = use(SessionContext)
  if (!session) throw new Error(t`Keine Sitzung`)
  return session
}

export const useAdmin = () => useSession().user?.role === 'admin'

const refresh = () => queries.invalidateQueries({ queryKey: ['session'] })

function Gate({ title, text, children }: { title: string; text?: string; children: ReactNode }) {
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-[360px] flex-col justify-center px-5 pb-[12vh]">
      <Logo size={28} />
      <h1 className="mt-6 text-xl font-medium tracking-[-0.015em]">{title}</h1>
      {text && <p className="mt-2 text-soft">{text}</p>}
      <div className="mt-7">{children}</div>
      <div className="mt-8 flex items-center justify-between gap-4">
        <LanguageSelect quiet className="-ml-3" />
        <ThemeSelect />
      </div>
    </main>
  )
}

function useForm(work: () => Promise<void>) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await work()
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : t`Das hat nicht geklappt`)
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, submit }
}

function Login() {
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [asks, setAsks] = useState(false)
  const { busy, error, submit } = useForm(async () => {
    const result = await send<{ ok?: boolean; needsCode?: boolean }>('POST', 'login', { name, password, code })
    if (result.needsCode) setAsks(true)
    else await refresh()
  })
  return (
    <Gate title={t`Anmelden`}>
      <form onSubmit={submit} className="grid gap-4">
        {asks ? (
          <Field label={t`Code aus deiner Authenticator-App`}>
            {(id) => (
              <Input
                id={id}
                name="code"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                autoFocus
                required
                value={code}
                onChange={(event) => setCode(event.target.value)}
                className="font-mono tracking-[0.3em]"
              />
            )}
          </Field>
        ) : (
          <>
            <Field label={t`Name`}>
              {(id) => (
                <Input
                  id={id}
                  name="username"
                  autoComplete="username"
                  autoFocus
                  required
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              )}
            </Field>
            <Field label={t`Passwort`}>
              {(id) => (
                <SecretInput
                  id={id}
                  name="password"
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                />
              )}
            </Field>
          </>
        )}
        {error && (
          <p role="alert" className="text-sm text-fail">
            {error}
          </p>
        )}
        <Button type="submit" look="solid" busy={busy} className="mt-2 h-9">
          {asks ? t`Code bestätigen` : t`Anmelden`}
        </Button>
        {asks && (
          <Button
            look="quiet"
            onClick={() => {
              setAsks(false)
              setCode('')
            }}
          >{t`Zurück`}</Button>
        )}
      </form>
    </Gate>
  )
}

function Setup() {
  const [code, setCode] = useState('')
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const { busy, error, submit } = useForm(async () => {
    await send('POST', 'setup', { code, name, password })
    await refresh()
  })
  return (
    <Gate title={t`Relais einrichten`} text={t`Lege den ersten Zugang an. Er bekommt alle Rechte.`}>
      <form onSubmit={submit} className="grid gap-4">
        <Field label={t`Einrichtungscode`} hint={t`Steht beim Start im Protokoll des Servers.`}>
          {(id) => (
            <Input
              id={id}
              required
              autoFocus
              maxLength={8}
              value={code}
              onChange={(event) => setCode(event.target.value.toUpperCase())}
              className="font-mono tracking-[0.2em]"
            />
          )}
        </Field>
        <Field label={t`Name`}>
          {(id) => (
            <Input
              id={id}
              name="username"
              autoComplete="username"
              required
              minLength={2}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          )}
        </Field>
        <Field label={t`Passwort`} hint={t`Mindestens 10 Zeichen.`}>
          {(id) => (
            <SecretInput
              id={id}
              name="password"
              required
              minLength={10}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          )}
        </Field>
        {error && (
          <p role="alert" className="text-sm text-fail">
            {error}
          </p>
        )}
        <Button type="submit" look="solid" busy={busy} className="mt-2 h-9">{t`Zugang anlegen`}</Button>
      </form>
    </Gate>
  )
}

function Reload() {
  useEffect(() => location.reload(), [])
  return null
}

export function SessionGate({ children }: { children: ReactNode }) {
  const session = useApi<SessionInfo>('session', {}, { every: 5 * 60_000 })
  if (session.data?.state === 'ready') {
    if (preferred(session.data.user?.language, session.data.language) !== wanted) {
      return <Reload />
    }
    return <SessionContext value={session.data}>{children}</SessionContext>
  }
  if (session.data?.state === 'login') return <Login />
  if (session.data?.state === 'setup') return <Setup />
  if (session.error) {
    return (
      <main className="mx-auto max-w-lg px-5 pt-[20vh]">
        <Problem error={session.error} retry={() => void session.refetch()} />
      </main>
    )
  }
  return null
}
