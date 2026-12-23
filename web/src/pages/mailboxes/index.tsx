import { Plus } from 'lucide-react'
import { useState } from 'react'
import { routeTitle } from '@shared/routes.ts'
import type { MailAlias, MailDomain } from '@shared/types.ts'
import type { MailboxEntry, MailboxOverview } from '@shared/views.ts'
import { useAdmin } from '../../app/session.tsx'
import { Meter } from '../../charts/small.tsx'
import { useApi } from '../../lib/api.ts'
import { ago, bytes, count, percent, plural } from '../../lib/format.ts'
import { useFilters, useGo } from '../../lib/search.ts'
import { Button, SearchField, Select } from '../../ui/controls.tsx'
import { Empty, Figure, Figures, Loaded, Page, Tabs } from '../../ui/layout.tsx'
import { Dot } from '../../ui/marks.tsx'
import { Drawer } from '../../ui/overlay.tsx'
import { Table, type Column } from '../../ui/table.tsx'
import { ReadOnlyHint } from './access.tsx'
import { Aliases, targetText } from './aliases.tsx'
import { MailboxForm } from './form.tsx'

const lastSeen = (box: MailboxEntry) => Math.max(box.lastImap ?? 0, box.lastSmtp ?? 0, box.lastPop3 ?? 0, box.lastSogo ?? 0)
const zero = <span className="text-faint">0</span>

const boxColumns = (data: MailboxOverview): Column<MailboxEntry>[] => [
  {
    key: 'address',
    title: 'Postfach',
    className: 'w-[26%]',
    render: (box) => (
      <span className="flex items-baseline gap-2.5">
        <Dot inline tone={box.active ? 'ok' : 'off'} />
        <span className="min-w-0">
          <span className="block truncate">{box.address}</span>
          <span className="block truncate text-xs text-faint">
            {[box.name, box.active ? null : 'ausgeschaltet'].filter(Boolean).join(', ')}
          </span>
        </span>
      </span>
    ),
    sort: (box) => box.address,
  },
  {
    key: 'quota',
    title: 'Speicher',
    className: 'w-[20%] max-sm:hidden',
    render: (box) => (
      <span className="block max-w-52">
        <Meter share={box.quota > 0 ? box.used / box.quota : 0} label={`Speicher von ${box.address}`} />
        <span className="num mt-1 block text-xs whitespace-nowrap text-faint">
          {bytes(box.used)} {box.quota > 0 ? `von ${bytes(box.quota)}, ${percent(box.used / box.quota, 0)}` : 'ohne Grenze'}
        </span>
      </span>
    ),
    sort: (box) => (box.quota > 0 ? box.used / box.quota : 0),
  },
  {
    key: 'sent',
    title: 'Gesendet',
    align: 'right',
    render: (box) => (box.sent24h ? count(box.sent24h) : zero),
    sort: (box) => box.sent24h,
  },
  {
    key: 'failed',
    title: 'Bounces',
    align: 'right',
    className: 'max-md:pr-0',
    render: (box) => (box.failed24h ? <span className="text-fail">{count(box.failed24h)}</span> : zero),
    sort: (box) => box.failed24h,
  },
  {
    key: 'received',
    title: 'Empfangen',
    align: 'right',
    className: 'max-md:hidden max-lg:pr-0',
    render: (box) => (box.received24h ? count(box.received24h) : zero),
    sort: (box) => box.received24h,
  },
  {
    key: 'attacks',
    title: 'Falsche Anmeldungen',
    align: 'right',
    className: 'max-lg:hidden',
    render: (box) =>
      box.attacks24h ? <span className={box.attacks24h >= 50 ? 'text-wait' : undefined}>{count(box.attacks24h)}</span> : zero,
    sort: (box) => box.attacks24h,
  },
  {
    key: 'route',
    title: 'Versandweg',
    className: 'max-xl:hidden',
    cell: 'text-soft whitespace-nowrap',
    render: (box) => {
      const own = data.routes.find((route) => route.id === box.route)
      if (own) return routeTitle(own.host)
      const home = data.routes.find((route) => route.id === data.domains.find((domain) => domain.name === box.domain)?.route)
      return <span className="text-faint">{home ? routeTitle(home.host) : 'Direkt'}</span>
    },
  },
  {
    key: 'seen',
    title: 'Zuletzt benutzt',
    align: 'right',
    className: 'max-lg:hidden',
    cell: 'text-soft whitespace-nowrap',
    render: (box) => (lastSeen(box) ? ago(lastSeen(box)) : <span className="text-faint">nie</span>),
    sort: lastSeen,
  },
]

const domainColumns = (data: MailboxOverview): Column<MailDomain>[] => [
  { key: 'name', title: 'Domain', render: (row) => <span className="font-medium">{row.name}</span>, sort: (row) => row.name },
  {
    key: 'boxes',
    title: 'Postfächer',
    align: 'right',
    render: (row) => `${count(row.mailboxes)}${row.maxMailboxes ? ` von ${count(row.maxMailboxes)}` : ''}`,
    sort: (row) => row.mailboxes,
  },
  {
    key: 'aliases',
    title: 'Aliasse',
    align: 'right',
    className: 'max-sm:pr-0',
    render: (row) => `${count(row.aliases)}${row.maxAliases ? ` von ${count(row.maxAliases)}` : ''}`,
    sort: (row) => row.aliases,
  },
  {
    key: 'messages',
    title: 'Nachrichten',
    align: 'right',
    className: 'max-md:hidden',
    render: (row) => count(row.messages),
    sort: (row) => row.messages,
  },
  {
    key: 'bytes',
    title: 'Belegt',
    align: 'right',
    className: 'max-sm:hidden max-lg:pr-0',
    render: (row) => `${bytes(row.bytes)}${row.quota ? `, vergeben bis ${bytes(row.quota)}` : ''}`,
    sort: (row) => row.bytes,
  },
  {
    key: 'route',
    title: 'Versandweg',
    className: 'max-lg:hidden',
    cell: 'text-soft',
    render: (row) => {
      const route = data.routes.find((entry) => entry.id === row.route)
      return route ? routeTitle(route.host) : 'Direkt'
    },
  },
  {
    key: 'dkim',
    title: 'DKIM',
    align: 'right',
    className: 'max-lg:hidden',
    cell: 'text-soft',
    render: (row) => (row.dkim ? `${row.dkim.length} Bit` : <span className="text-fail">fehlt</span>),
  },
]

function Summary({ data }: { data: MailboxOverview }) {
  const tight = data.mailboxes.filter((box) => box.quota > 0 && box.used / box.quota >= 0.9).length
  const idle = data.mailboxes.filter((box) => box.active && Date.now() - lastSeen(box) > 90 * 86_400_000).length
  return (
    <Figures className="pb-10">
      <Figure label="Postfächer" value={count(data.mailboxes.length)} note={`In ${plural(data.domains.length, 'Domain', 'Domains')}`} />
      <Figure
        label="Belegt"
        value={bytes(data.mailboxes.reduce((sum, box) => sum + box.used, 0))}
        note={`${count(data.mailboxes.reduce((sum, box) => sum + box.messages, 0))} Nachrichten`}
      />
      <Figure label="Fast voll" value={count(tight)} tone={tight > 0 ? 'wait' : undefined} note="Über 90 % belegt" />
      <Figure label="Ungenutzt" value={count(idle)} note="Seit 90 Tagen kein Zugriff" />
    </Figures>
  )
}

type Editing = { box: MailboxEntry | null }

function Content({ data, creating, setCreating }: { data: MailboxOverview; creating: boolean; setCreating: (open: boolean) => void }) {
  const admin = useAdmin()
  const go = useGo()
  const [search, setFilters] = useFilters()
  const [editing, setEditing] = useState<Editing | null>(null)
  const [alias, setAlias] = useState<MailAlias | null>(null)
  const { q, domain } = search
  const view = ['aliases', 'domains'].includes(search.view ?? '') ? search.view! : 'mailboxes'
  if (data.at === null)
    return <Empty title="Noch keine Postfächer bekannt">Verbinde Mailcow in den Einstellungen, dann erscheinen sie hier.</Empty>
  const text = q?.toLowerCase()
  const editable = admin && data.writable !== false
  const boxes = data.mailboxes.filter(
    (box) => (!domain || box.domain === domain) && (!text || `${box.address} ${box.name}`.toLowerCase().includes(text)),
  )
  const aliases = data.aliases.filter(
    (entry) =>
      (!domain || entry.domain === domain) &&
      (!text || `${entry.address} ${targetText(entry)} ${entry.comment}`.toLowerCase().includes(text)),
  )
  const drawer: Editing | null = creating && view === 'mailboxes' ? { box: null } : editing
  const close = () => {
    setCreating(false)
    setEditing(null)
  }
  return (
    <>
      <Summary data={data} />
      {admin && <ReadOnlyHint writable={data.writable} />}
      <Tabs
        value={view}
        onChange={(next) => setFilters({ view: next === 'mailboxes' ? '' : next, q: '' }, { replace: true })}
        tabs={[
          { value: 'mailboxes', label: 'Postfächer', count: data.mailboxes.length },
          { value: 'aliases', label: 'Aliasse', count: data.aliases.length },
          { value: 'domains', label: 'Domains', count: data.domains.length },
        ]}
      />
      {view !== 'domains' && (
        <div className="flex flex-wrap items-center gap-2 py-6">
          <SearchField
            key={view}
            value={q ?? ''}
            onChange={(value) => setFilters({ q: value }, { replace: true })}
            placeholder={view === 'aliases' ? 'Alias suchen' : 'Postfach suchen'}
            className="w-full sm:w-64"
          />
          <Select
            label="Domain"
            value={domain ?? 'all'}
            onChange={(value) => setFilters({ domain: value === 'all' ? '' : value }, { replace: true })}
            options={[{ value: 'all', label: 'Alle Domains' }, ...data.domains.map((row) => ({ value: row.name, label: row.name }))]}
          />
          {view === 'mailboxes' && <span className="text-sm text-faint sm:ml-2">Zahlen der letzten 24 Stunden</span>}
        </div>
      )}
      {view === 'mailboxes' &&
        (boxes.length === 0 ? (
          <Empty title="Kein Postfach passt zu dieser Suche" />
        ) : (
          <Table
            dense
            label="Postfächer"
            rows={boxes}
            columns={boxColumns(data)}
            id={(box) => box.address}
            onOpen={(box) => (editable ? setEditing({ box }) : go('/nachrichten', { q: box.address }))}
          />
        ))}
      {view === 'aliases' && (
        <Aliases
          data={data}
          shown={aliases}
          editing={creating ? 'new' : alias}
          setEditing={(next) => {
            if (next === null) setCreating(false)
            setAlias(next === 'new' ? null : next)
          }}
        />
      )}
      {view === 'domains' && (
        <div className="pt-6">
          <Table
            dense
            label="Domains in Mailcow"
            rows={data.domains}
            columns={domainColumns(data)}
            id={(row) => row.name}
            onOpen={(row) => setFilters({ domain: row.name, view: '' })}
          />
        </div>
      )}
      <Drawer open={drawer !== null} onClose={close} title={drawer?.box ? 'Postfach bearbeiten' : 'Postfach anlegen'}>
        {drawer && <MailboxForm key={drawer.box?.address ?? 'new'} box={drawer.box} data={data} domain={domain ?? ''} onClose={close} />}
      </Drawer>
    </>
  )
}

export function Mailboxes() {
  const admin = useAdmin()
  const [search] = useFilters()
  const [creating, setCreating] = useState(false)
  const mailboxes = useApi<MailboxOverview>('mailboxes')
  const { data } = mailboxes
  const editable = admin && data !== undefined && data.at !== null && data.writable !== false && search.view !== 'domains'
  return (
    <Page
      title="Postfächer"
      actions={
        editable && (
          <Button look="solid" icon={<Plus size={14} />} onClick={() => setCreating(true)}>
            {search.view === 'aliases' ? 'Alias anlegen' : 'Postfach anlegen'}
          </Button>
        )
      }
    >
      <Loaded query={mailboxes}>{(loaded) => <Content data={loaded} creating={creating} setCreating={setCreating} />}</Loaded>
    </Page>
  )
}
