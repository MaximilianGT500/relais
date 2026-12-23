import { Link } from '@tanstack/react-router'
import { ChevronRight, Plus } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { sesRegionOf } from '@shared/routes.ts'
import type { RouteDomain, RouteEntry, RouteOverview, RouteStats } from '@shared/views.ts'
import { useAdmin } from '../../app/session.tsx'
import { send, useApi, useSend } from '../../lib/api.ts'
import { ago, count, percent, plural } from '../../lib/format.ts'
import { Button, Select, Switch } from '../../ui/controls.tsx'
import { cx } from '../../ui/cx.ts'
import { Empty, Loaded, Page, Section } from '../../ui/layout.tsx'
import { CheckMark, Dot } from '../../ui/marks.tsx'
import { complain, notify } from '../../ui/overlay.tsx'
import { ReadOnlyHint } from '../mailboxes/access.tsx'
import { RouteDialog } from './form.tsx'
import { RiskDialog, riskOf, type Risk } from './risk.tsx'
import { TestDialog } from './test.tsx'
import { usage } from './usage.ts'

const TOUCHES = ['routes', 'mailboxes', 'domains']

function Numbers({ stats }: { stats: RouteStats }) {
  const share = stats.sent > 0 ? stats.bounced / stats.sent : 0
  const cells: [string, ReactNode][] = [
    ['Gesendet', count(stats.sent)],
    ['Angenommen', stats.sent > 0 ? percent(stats.delivered / stats.sent) : '–'],
    ['Bounces', <span className={cx(share >= 0.05 && 'text-fail', stats.bounced === 0 && 'text-faint')}>{count(stats.bounced)}</span>],
    ['Zuletzt', <span className="text-soft">{stats.lastAt ? ago(stats.lastAt) : 'nie'}</span>],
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

const ROW = 'grid items-start gap-x-8 gap-y-4 border-b border-line py-4 lg:grid-cols-[minmax(0,1fr)_auto_216px]'

function RouteItem({ route, editable, onEdit, onTest }: { route: RouteEntry; editable: boolean; onEdit: () => void; onTest: () => void }) {
  const toggle = useSend((active: boolean) => send('PUT', `routes/${route.id}`, { active }), TOUCHES)
  const users = route.domains.length + route.mailboxes.length
  return (
    <li className={ROW}>
      <div className="flex min-w-0 items-baseline gap-2.5">
        <Dot inline tone={route.active ? 'ok' : 'off'} />
        <div className="min-w-0">
          <p className="font-medium">{route.title}</p>
          <p className="num text-sm break-words text-soft">
            {route.host}:{route.port}
          </p>
          <p className={cx('text-sm break-words', users === 0 ? 'text-faint' : 'text-soft')}>
            {route.active ? usage(route) : `Ausgeschaltet. ${users > 0 ? 'Wer ihn nutzt, sendet solange direkt.' : ''}`}
          </p>
        </div>
      </div>
      <div className="max-lg:pl-[22px]">
        <Numbers stats={route.stats} />
      </div>
      {editable && (
        <div className="flex items-center gap-1 max-lg:pl-[10px] lg:justify-end">
          <Button look="quiet" onClick={onTest}>
            Testen
          </Button>
          <Button look="quiet" onClick={onEdit}>
            Bearbeiten
          </Button>
          <span className="ml-2">
            <Switch
              label={`${route.title} einschalten`}
              checked={route.active}
              onChange={(active) =>
                toggle.mutate(active, {
                  onSuccess: () => notify(active ? 'Versandweg eingeschaltet' : 'Versandweg ausgeschaltet', route.title),
                  onError: complain,
                })
              }
            />
          </span>
        </div>
      )}
    </li>
  )
}

function SesNote({ domain, chosen, region }: { domain: RouteDomain; chosen: RouteEntry[]; region: string }) {
  const viaSes = chosen.some((route) => route.active && sesRegionOf(route.host) === region)
  if (!viaSes || domain.ses === null || domain.ses === 'verified') return null
  return (
    <p className="mt-1 flex items-start gap-2 text-sm text-wait">
      <CheckMark state="warn" className="mt-1" />
      <span>
        {domain.ses === 'missing' ? 'Amazon SES kennt diese Domain noch nicht' : 'Amazon SES hat diese Domain noch nicht bestätigt'} und
        lehnt ihre E-Mails deshalb ab.{' '}
        <Link
          to={domain.ses === 'missing' ? '/ses' : '/domains'}
          search={(domain.ses === 'missing' ? { view: 'add', domain: domain.name } : { domain: domain.name }) as never}
          className="text-ink underline underline-offset-4"
        >
          {domain.ses === 'missing' ? 'In SES anlegen' : 'Einträge ansehen'}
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
  const options = data.routes.map((route) => ({
    value: String(route.id),
    label: route.title,
    ...(route.active ? {} : { hint: 'Ausgeschaltet' }),
  }))
  const change = (input: Assignment, who: string) =>
    assign.mutate(input, {
      onSuccess: () => notify('Versandweg geändert', `${who}: ${byId(input.route)?.title ?? (input.domain ? 'Direkt' : 'wie die Domain')}`),
      onError: (problem) => {
        const risk = riskOf(problem)
        if (risk) setAsking({ risk, input, who })
        else complain(problem)
      },
    })
  return (
    <li className="border-b border-line">
      <div className="grid items-center gap-x-6 gap-y-3 py-3 sm:grid-cols-[minmax(0,1fr)_260px]">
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
              {plural(domain.mailboxes.length, 'Postfach', 'Postfächer')}
              {own.length > 0 && `, ${count(own.length)} mit eigenem Weg`}
            </span>
          </button>
          <div className="pl-[22px]">
            <SesNote domain={domain} chosen={chosen} region={data.ses.region} />
          </div>
        </div>
        {editable ? (
          <Select
            label={`Versandweg für ${domain.name}`}
            className="w-full"
            value={String(domain.route ?? 0)}
            options={[{ value: '0', label: 'Direkt', hint: 'Vom eigenen Server' }, ...options]}
            onChange={(value) => change({ domain: domain.name, route: Number(value) }, domain.name)}
          />
        ) : (
          <span className="text-sm text-soft sm:text-right">{home?.title ?? 'Direkt'}</span>
        )}
      </div>
      {open && (
        <ul className="pb-3 pl-[22px]">
          {domain.mailboxes.map((box) => (
            <li key={box.address} className="grid items-center gap-x-6 gap-y-1.5 py-1.5 sm:grid-cols-[minmax(0,1fr)_260px]">
              <span className={cx('truncate text-sm', box.route === null && 'text-soft')}>{box.address}</span>
              {editable ? (
                <Select
                  label={`Versandweg für ${box.address}`}
                  className="w-full"
                  quiet={box.route === null}
                  value={String(box.route ?? 0)}
                  options={[{ value: '0', label: 'Wie die Domain', hint: home?.title ?? 'Direkt' }, ...options]}
                  onChange={(value) => change({ mailboxes: [box.address], route: Number(value) }, box.address)}
                />
              ) : (
                <span className="text-sm text-soft sm:text-right">{byId(box.route)?.title ?? 'Wie die Domain'}</span>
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
  if (data.at === null)
    return <Empty title="Noch keine Versandwege bekannt">Verbinde Mailcow in den Einstellungen, dann erscheinen sie hier.</Empty>
  const editable = admin && data.writable !== false
  return (
    <>
      {admin && <ReadOnlyHint writable={data.writable} />}
      <Section title="Wege" note="Zahlen der letzten 7 Tage">
        <ul className="border-t border-line">
          <li className={ROW}>
            <div className="flex min-w-0 items-baseline gap-2.5">
              <Dot inline tone="ok" />
              <div>
                <p className="font-medium">Direkt</p>
                <p className="text-sm text-soft">
                  Dein Server stellt selbst bei den Empfängern zu. Das gilt, solange nichts anderes eingestellt ist.
                </p>
              </div>
            </div>
            <div className="max-lg:pl-[22px]">
              <Numbers stats={data.direct} />
            </div>
          </li>
          {data.routes.map((route) => (
            <RouteItem key={route.id} route={route} editable={editable} onEdit={() => setEditing(route)} onTest={() => setTesting(route)} />
          ))}
        </ul>
      </Section>
      <Section title="Wer sendet worüber" note="Ein eigener Weg am Postfach geht vor dem der Domain">
        <ul className="border-t border-line">
          {data.domains.map((domain) => (
            <DomainItem key={domain.name} domain={domain} data={data} editable={editable} />
          ))}
        </ul>
      </Section>
      <RouteDialog
        target={adding ? 'new' : editing}
        ses={data.ses}
        onClose={() => {
          setAdding(false)
          setEditing(null)
        }}
      />
      <TestDialog route={testing} data={data} onClose={() => setTesting(null)} />
    </>
  )
}

export function Routes() {
  const admin = useAdmin()
  const [adding, setAdding] = useState(false)
  const routes = useApi<RouteOverview>('routes')
  const editable = admin && routes.data !== undefined && routes.data.at !== null && routes.data.writable !== false
  return (
    <Page
      title="Versandwege"
      intro="Hier legst du fest, welcher Server die E-Mails einer Domain oder eines Postfachs verschickt. In Mailcow heißt das „Senderabhängige Transport Maps“."
      actions={
        editable && (
          <Button look="solid" icon={<Plus size={14} />} onClick={() => setAdding(true)}>
            Versandweg anlegen
          </Button>
        )
      }
    >
      <Loaded query={routes}>{(data) => <Content data={data} adding={adding} setAdding={setAdding} />}</Loaded>
    </Page>
  )
}
