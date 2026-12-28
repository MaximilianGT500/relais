import { Link } from '@tanstack/react-router'
import { ChevronRight, Plus } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { serviceOfHost } from '@shared/routes.ts'
import type { RouteDomain, RouteEntry, RouteOverview, RouteStats } from '@shared/views.ts'
import { useAdmin } from '../../app/session.tsx'
import { TONES } from '../../charts/base.tsx'
import { send, useApi, useSend } from '../../lib/api.ts'
import { ago, count, percent, plural } from '../../lib/format.ts'
import { say, t } from '../../lib/i18n.ts'
import { useServer, useWays, wayOf } from '../../lib/ways.ts'
import { Button, Select, Switch } from '../../ui/controls.tsx'
import { cx } from '../../ui/cx.ts'
import { Empty, Loaded, Page, Section } from '../../ui/layout.tsx'
import { CheckMark } from '../../ui/marks.tsx'
import { complain, notify } from '../../ui/overlay.tsx'
import { ReadOnlyHint } from '../mailboxes/access.tsx'
import { FallbackDialog, FallbackLine } from './fallback.tsx'
import { RouteDialog } from './form.tsx'
import { RiskDialog, riskOf, type Risk } from './risk.tsx'
import { TestDialog } from './test.tsx'
import { usage } from './usage.ts'

const TOUCHES = ['routes', 'mailboxes', 'domains']

function Numbers({ stats }: { stats: RouteStats }) {
  const share = stats.sent > 0 ? stats.bounced / stats.sent : 0
  const cells: [string, ReactNode][] = [
    [t`Gesendet`, count(stats.sent)],
    [t`Angenommen`, stats.sent > 0 ? percent(stats.delivered / stats.sent) : '–'],
    [t`Bounces`, <span className={cx(share >= 0.05 && 'text-fail', stats.bounced === 0 && 'text-faint')}>{count(stats.bounced)}</span>],
    [t`Zuletzt`, <span className="text-soft">{stats.lastAt ? ago(stats.lastAt) : t`nie`}</span>],
  ]
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-[76px_92px_70px_104px]">
      {cells.map(([label, value]) => (
        <div key={label}>
          <dt className="text-xs text-faint">{label}</dt>
          <dd className="num whitespace-nowrap">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

const ROW = 'grid grid-cols-1 items-start gap-x-8 gap-y-4 border-b border-line py-4 lg:grid-cols-[minmax(0,1fr)_auto_216px]'

function RouteItem({
  route,
  editable,
  onEdit,
  onTest,
  onFallback,
}: {
  route: RouteEntry
  editable: boolean
  onEdit: () => void
  onTest: () => void
  onFallback: () => void
}) {
  const server = useServer()
  const type = serviceOfHost(route.host)
  const { tone } = wayOf(useWays(), type ?? '')
  const toggle = useSend((active: boolean) => send('PUT', `routes/${route.id}`, { active }), TOUCHES)
  const users = route.domains.length + route.mailboxes.length
  return (
    <li className={ROW}>
      <div className="flex min-w-0 items-baseline gap-3">
        <span
          aria-hidden="true"
          className={cx('size-2 shrink-0 rounded-[2px]', !route.active && 'opacity-40')}
          style={{ background: tone }}
        />
        <div className="min-w-0">
          <p className={cx('font-medium', !route.active && 'text-soft')}>{say(route.title)}</p>
          <p className="num text-sm break-words text-soft">
            {route.host}:{route.port}
          </p>
          <p className={cx('text-sm break-words', users === 0 ? 'text-faint' : 'text-soft')}>
            {route.active ? usage(route) : users > 0 ? t`Ausgeschaltet. Wer ihn nutzt, sendet solange direkt.` : t`Ausgeschaltet.`}
          </p>
        </div>
      </div>
      <div className="max-lg:pl-[22px]">
        <Numbers stats={route.stats} />
      </div>
      {editable && (
        <div className="flex items-center gap-1 max-lg:pl-[10px] lg:justify-end">
          {server.can('route_test') && <Button look="quiet" onClick={onTest}>{t`Testen`}</Button>}
          <Button look="quiet" onClick={onEdit}>{t`Bearbeiten`}</Button>
          {server.can('route_switch') && (
            <span className="ml-2">
              <Switch
                label={t`${route.title} einschalten`}
                checked={route.active}
                onChange={(active) =>
                  toggle.mutate(active, {
                    onSuccess: () => notify(active ? t`Versandweg eingeschaltet` : t`Versandweg ausgeschaltet`, say(route.title)),
                    onError: complain,
                  })
                }
              />
            </span>
          )}
        </div>
      )}
      <FallbackLine route={route} editable={editable} onEdit={onFallback} />
    </li>
  )
}

function StandingNote({ domain, chosen }: { domain: RouteDomain; chosen: RouteEntry[] }) {
  const active = new Set(chosen.filter((route) => route.active).map((route) => route.id))
  const problem = domain.standing.find((entry) => active.has(entry.route) && entry.state !== 'verified')
  if (!problem) return null
  const missing = problem.state === 'missing'
  return (
    <p className="mt-1 flex items-start gap-2 text-sm text-wait">
      <CheckMark state="warn" className="mt-1" />
      <span>
        {missing
          ? t`${problem.title} kennt diese Domain noch nicht und lehnt ihre E-Mails deshalb ab.`
          : t`${problem.title} hat diese Domain noch nicht bestätigt und lehnt ihre E-Mails deshalb ab.`}{' '}
        <Link
          to={missing ? `/versand/${problem.service}` : '/domains'}
          search={(missing ? { view: 'add', domain: domain.name } : { domain: domain.name }) as never}
          className="text-ink underline underline-offset-4"
        >
          {missing ? t`Domain anlegen` : t`Einträge ansehen`}
        </Link>
      </span>
    </p>
  )
}

interface Assignment {
  domain?: string
  mailboxes?: string[]
  route: number
  force?: boolean
}

function DomainItem({ domain, data, editable }: { domain: RouteDomain; data: RouteOverview; editable: boolean }) {
  const [open, setOpen] = useState(false)
  const [asking, setAsking] = useState<{ risk: Risk; input: Assignment; who: string } | null>(null)
  const assign = useSend((input: Assignment) => send('PUT', 'assignments', input), TOUCHES)
  const byId = (id: number | null) => data.routes.find((route) => route.id === id)
  const own = domain.mailboxes.filter((box) => box.route !== null)
  const home = byId(domain.route)
  const chosen = [home, ...own.map((box) => byId(box.route))].filter((route) => route !== undefined)
  const away = data.routes.find((route) => route.fallback?.move?.domains.includes(domain.name))
  const noteOf = (address: string) => {
    const from = data.routes.find((route) => route.fallback?.move?.mailboxes.includes(address))
    if (from) return t`weicht von ${from.title} aus`
    const test = data.roundtrips.find((entry) => entry.from === address)
    const guarded = test && data.routes.find((route) => route.fallback?.auto && route.fallback.roundtrip === test.id)
    return guarded ? t`Prüfpostfach für ${guarded.title}` : null
  }
  const options = data.routes.map((route) => ({
    value: String(route.id),
    label: say(route.title),
    ...(route.active ? {} : { hint: t`Ausgeschaltet` }),
  }))
  const change = (input: Assignment, who: string) =>
    assign.mutate(input, {
      onSuccess: () =>
        notify(t`Versandweg geändert`, `${who}: ${say(byId(input.route)?.title ?? (input.domain ? t`Direkt` : t`wie die Domain`))}`),
      onError: (problem) => {
        const risk = riskOf(problem)
        if (risk) setAsking({ risk, input, who })
        else complain(problem)
      },
    })
  return (
    <li className="border-b border-line">
      <div className="grid grid-cols-1 items-center gap-x-6 gap-y-3 py-3 sm:grid-cols-[minmax(0,1fr)_260px]">
        <div className="min-w-0">
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            className="flex max-w-full items-center gap-2 rounded-sm text-left"
          >
            <ChevronRight size={14} className={cx('shrink-0 text-faint transition-transform duration-150', open && 'rotate-90')} />
            <span className="truncate font-medium">{domain.name}</span>
            <span className="shrink-0 text-sm text-faint">
              {plural(domain.mailboxes.length, t`Postfach`, t`Postfächer`)}
              {own.length > 0 && t`, ${count(own.length)} mit eigenem Weg`}
            </span>
          </button>
          <div className="pl-[22px]">
            {away && <p className="mt-1 text-sm text-wait">{t`Weicht gerade von ${away.title} aus`}</p>}
            <StandingNote domain={domain} chosen={chosen} />
          </div>
        </div>
        {editable ? (
          <Select
            label={t`Versandweg für ${domain.name}`}
            className="w-full"
            value={String(domain.route ?? 0)}
            options={[{ value: '0', label: t`Direkt`, hint: t`Vom eigenen Server` }, ...options]}
            onChange={(value) => change({ domain: domain.name, route: Number(value) }, domain.name)}
          />
        ) : (
          <span className="text-sm text-soft sm:text-right">{say(home?.title ?? t`Direkt`)}</span>
        )}
      </div>
      {open && (
        <ul className="pb-3 pl-[22px]">
          {domain.mailboxes.map((box) => (
            <li key={box.address} className="grid grid-cols-1 items-center gap-x-6 gap-y-1.5 py-1.5 sm:grid-cols-[minmax(0,1fr)_260px]">
              <span className={cx('truncate text-sm', box.route === null && 'text-soft')}>
                {box.address}
                {noteOf(box.address) && <span className="ml-2 text-xs text-faint">{noteOf(box.address)}</span>}
              </span>
              {editable ? (
                <Select
                  label={t`Versandweg für ${box.address}`}
                  className="w-full"
                  quiet={box.route === null}
                  value={String(box.route ?? 0)}
                  options={[{ value: '0', label: t`Wie die Domain`, hint: say(home?.title ?? t`Direkt`) }, ...options]}
                  onChange={(value) => change({ mailboxes: [box.address], route: Number(value) }, box.address)}
                />
              ) : (
                <span className="text-sm text-soft sm:text-right">{say(byId(box.route)?.title ?? t`Wie die Domain`)}</span>
              )}
            </li>
          ))}
        </ul>
      )}
      <RiskDialog
        risk={asking?.risk ?? null}
        onClose={() => setAsking(null)}
        onForce={() => asking && change({ ...asking.input, force: true }, asking.who)}
      />
    </li>
  )
}

function Content({ data, adding, setAdding }: { data: RouteOverview; adding: boolean; setAdding: (open: boolean) => void }) {
  const admin = useAdmin()
  const [editing, setEditing] = useState<RouteEntry | null>(null)
  const [testing, setTesting] = useState<RouteEntry | null>(null)
  const [falling, setFalling] = useState<RouteEntry | null>(null)
  if (data.at === null)
    return (
      <Empty
        title={t`Noch keine Versandwege bekannt`}
      >{t`Verbinde deinen Mailserver in den Einstellungen, dann erscheinen sie hier.`}</Empty>
    )
  const editable = admin && data.writable !== false
  return (
    <>
      {admin && <ReadOnlyHint writable={data.writable} />}
      <Section title={t`Wege`} note={t`Zahlen der letzten 7 Tage`}>
        <ul className="border-t border-line">
          <li className={ROW}>
            <div className="flex min-w-0 items-baseline gap-3">
              <span aria-hidden="true" className="size-2 shrink-0 rounded-[2px]" style={{ background: TONES.bright }} />
              <div>
                <p className="font-medium">{t`Direkt`}</p>
                <p className="text-sm text-soft">{t`Dein Server stellt selbst bei den Empfängern zu. Das gilt, solange nichts anderes eingestellt ist.`}</p>
              </div>
            </div>
            <div className="max-lg:pl-[22px]">
              <Numbers stats={data.direct} />
            </div>
          </li>
          {data.routes.map((route) => (
            <RouteItem
              key={route.id}
              route={route}
              editable={editable}
              onEdit={() => setEditing(route)}
              onTest={() => setTesting(route)}
              onFallback={() => setFalling(route)}
            />
          ))}
        </ul>
      </Section>
      <Section title={t`Wer sendet worüber`} note={t`Ein eigener Weg am Postfach geht vor dem der Domain`}>
        <ul className="border-t border-line">
          {data.domains.map((domain) => (
            <DomainItem key={domain.name} domain={domain} data={data} editable={editable} />
          ))}
        </ul>
      </Section>
      <RouteDialog
        target={adding ? 'new' : editing}
        stored={data.stored}
        onClose={() => {
          setAdding(false)
          setEditing(null)
        }}
      />
      <TestDialog route={testing} data={data} onClose={() => setTesting(null)} />
      <FallbackDialog route={falling} data={data} onClose={() => setFalling(null)} />
    </>
  )
}

export function Routes() {
  const admin = useAdmin()
  const server = useServer()
  const [adding, setAdding] = useState(false)
  const routes = useApi<RouteOverview>('routes')
  const editable = admin && routes.data !== undefined && routes.data.at !== null && routes.data.writable !== false
  return (
    <Page
      title={t`Versandwege`}
      intro={
        server.kind === 'mailcow'
          ? t`Hier legst du fest, welcher Server die E-Mails einer Domain oder eines Postfachs verschickt. In Mailcow heißt das „Senderabhängige Transport Maps“.`
          : t`Hier legst du fest, welcher Server die E-Mails einer Domain oder eines Postfachs verschickt.`
      }
      actions={editable && <Button look="solid" icon={<Plus size={14} />} onClick={() => setAdding(true)}>{t`Versandweg anlegen`}</Button>}
    >
      <Loaded query={routes}>{(data) => <Content data={data} adding={adding} setAdding={setAdding} />}</Loaded>
    </Page>
  )
}
