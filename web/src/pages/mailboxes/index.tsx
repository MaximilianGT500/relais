import { Plus } from 'lucide-react'
import { useState } from 'react'
import { routeTitle } from '@shared/routes.ts'
import type { MailAlias, MailDomain } from '@shared/types.ts'
import type { MailboxEntry, MailboxOverview } from '@shared/views.ts'
import { useAdmin } from '../../app/session.tsx'
import { Meter } from '../../charts/small.tsx'
import { useApi } from '../../lib/api.ts'
import { ago, bytes, count, percent, plural } from '../../lib/format.ts'
import { say, t } from '../../lib/i18n.ts'
import { useFilters, useGo } from '../../lib/search.ts'
import { useServer } from '../../lib/ways.ts'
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
    title: t`Postfach`,
    className: 'w-[26%] max-sm:w-full max-sm:max-w-0',
    render: (box) => (
      <span className="flex items-baseline gap-2.5">
        <Dot inline tone={box.active ? 'ok' : 'off'} />
        <span className="min-w-0">
          <span className="block truncate">{box.address}</span>
          <span className="block truncate text-xs text-faint">
            {[box.name, box.active ? null : t`ausgeschaltet`].filter(Boolean).join(', ')}
          </span>
        </span>
      </span>
    ),
    sort: (box) => box.address,
  },
  {
    key: 'quota',
    title: t`Speicher`,
    className: 'w-[20%] max-sm:hidden',
    render: (box) => (
      <span className="block max-w-52">
        <Meter share={box.quota > 0 ? box.used / box.quota : 0} label={t`Speicher von ${box.address}`} />
        <span className="num mt-1 block text-xs whitespace-nowrap text-faint">
          {bytes(box.used)} {box.quota > 0 ? t`von ${bytes(box.quota)}, ${percent(box.used / box.quota, 0)}` : t`ohne Grenze`}
        </span>
      </span>
    ),
    sort: (box) => (box.quota > 0 ? box.used / box.quota : 0),
  },
  {
    key: 'sent',
    title: t`Gesendet`,
    align: 'right',
    render: (box) => (box.sent24h ? count(box.sent24h) : zero),
    sort: (box) => box.sent24h,
  },
  {
    key: 'failed',
    title: t`Bounces`,
    align: 'right',
    className: 'max-md:pr-0',
    render: (box) => (box.failed24h ? <span className="text-fail">{count(box.failed24h)}</span> : zero),
    sort: (box) => box.failed24h,
  },
  {
    key: 'received',
    title: t`Empfangen`,
    align: 'right',
    className: 'max-md:hidden @max-[44rem]:pr-0',
    render: (box) => (box.received24h ? count(box.received24h) : zero),
    sort: (box) => box.received24h,
  },
  {
    key: 'attacks',
    title: t`Falsche Anmeldungen`,
    align: 'right',
    className: '@max-[54rem]:hidden',
    render: (box) =>
      box.attacks24h ? <span className={box.attacks24h >= 50 ? 'text-wait' : undefined}>{count(box.attacks24h)}</span> : zero,
    sort: (box) => box.attacks24h,
  },
  {
    key: 'route',
    title: t`Versandweg`,
    className: '@max-[64rem]:hidden',
    cell: 'text-soft whitespace-nowrap',
    render: (box) => {
      const own = data.routes.find((route) => route.id === box.route)
      if (own) return say(routeTitle(own.host))
      const home = data.routes.find((route) => route.id === data.domains.find((domain) => domain.name === box.domain)?.route)
      return <span className="text-faint">{say(home ? routeTitle(home.host) : t`Direkt`)}</span>
    },
  },
  {
    key: 'seen',
    title: t`Zuletzt benutzt`,
    align: 'right',
    className: '@max-[44rem]:hidden',
    cell: 'text-soft whitespace-nowrap',
    render: (box) => (lastSeen(box) ? ago(lastSeen(box)) : <span className="text-faint">{t`nie`}</span>),
    sort: lastSeen,
  },
]

const domainColumns = (data: MailboxOverview): Column<MailDomain>[] => [
  { key: 'name', title: t`Domain`, render: (row) => <span className="font-medium">{row.name}</span>, sort: (row) => row.name },
  {
    key: 'boxes',
    title: t`Postfächer`,
    align: 'right',
    render: (row) => (row.maxMailboxes ? t`${count(row.mailboxes)} von ${count(row.maxMailboxes)}` : count(row.mailboxes)),
    sort: (row) => row.mailboxes,
  },
  {
    key: 'aliases',
    title: t`Aliasse`,
    align: 'right',
    className: 'max-sm:pr-0',
    render: (row) => (row.maxAliases ? t`${count(row.aliases)} von ${count(row.maxAliases)}` : count(row.aliases)),
    sort: (row) => row.aliases,
  },
  {
    key: 'messages',
    title: t`Nachrichten`,
    align: 'right',
    className: 'max-md:hidden',
    render: (row) => count(row.messages),
    sort: (row) => row.messages,
  },
  {
    key: 'bytes',
    title: t`Belegt`,
    align: 'right',
    className: 'max-sm:hidden max-lg:pr-0',
    render: (row) => (row.quota ? t`${bytes(row.bytes)}, vergeben bis ${bytes(row.quota)}` : bytes(row.bytes)),
    sort: (row) => row.bytes,
  },
  {
    key: 'route',
    title: t`Versandweg`,
    className: 'max-lg:hidden',
    cell: 'text-soft',
    render: (row) => {
      const route = data.routes.find((entry) => entry.id === row.route)
      return say(route ? routeTitle(route.host) : t`Direkt`)
    },
  },
  {
    key: 'dkim',
    title: 'DKIM',
    align: 'right',
    className: 'max-lg:hidden',
    cell: 'text-soft',
    render: (row) => (row.dkim[0] ? keyLength(row.dkim[0].length) : <span className="text-fail">{t`fehlt`}</span>),
  },
]

const keyLength = (length: string) => (/^\d+$/.test(length) ? t`${length} Bit` : length)

const DETAILS = ['seen', 'messages']
const withDetails = <T,>(columns: Column<T>[], detailed: boolean) =>
  detailed ? columns : columns.filter((column) => !DETAILS.includes(column.key))

function Summary({ data, detailed }: { data: MailboxOverview; detailed: boolean }) {
  const tight = data.mailboxes.filter((box) => box.quota > 0 && box.used / box.quota >= 0.9).length
  const idle = data.mailboxes.filter((box) => box.active && Date.now() - lastSeen(box) > 90 * 86_400_000).length
  return (
    <Figures className="pb-10">
      <Figure
        label={t`Postfächer`}
        value={count(data.mailboxes.length)}
        note={t`In ${plural(data.domains.length, t`Domain`, t`Domains`)}`}
      />
      <Figure
        label={t`Belegt`}
        value={bytes(data.mailboxes.reduce((sum, box) => sum + box.used, 0))}
        note={
          detailed
            ? plural(
                data.mailboxes.reduce((sum, box) => sum + box.messages, 0),
                t`Nachricht`,
                t`Nachrichten`,
              )
            : undefined
        }
      />
      <Figure label={t`Fast voll`} value={count(tight)} tone={tight > 0 ? 'wait' : undefined} note={t`Über 90 % belegt`} />
      {detailed && <Figure label={t`Ungenutzt`} value={count(idle)} note={t`Seit 90 Tagen kein Zugriff`} />}
    </Figures>
  )
}

type Editing = { box: MailboxEntry | null }

function Content({ data, creating, setCreating }: { data: MailboxOverview; creating: boolean; setCreating: (open: boolean) => void }) {
  const admin = useAdmin()
  const detailed = useServer().can('mailbox_details')
  const go = useGo()
  const [search, setFilters] = useFilters()
  const [editing, setEditing] = useState<Editing | null>(null)
  const [alias, setAlias] = useState<MailAlias | null>(null)
  const { q, domain } = search
  const view = ['aliases', 'domains'].includes(search.view ?? '') ? search.view! : 'mailboxes'
  if (data.at === null)
    return (
      <Empty
        title={t`Noch keine Postfächer bekannt`}
      >{t`Verbinde deinen Mailserver in den Einstellungen, dann erscheinen sie hier.`}</Empty>
    )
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
      <Summary data={data} detailed={detailed} />
      {admin && <ReadOnlyHint writable={data.writable} />}
      <Tabs
        value={view}
        onChange={(next) => setFilters({ view: next === 'mailboxes' ? '' : next, q: '' }, { replace: true })}
        tabs={[
          { value: 'mailboxes', label: t`Postfächer`, count: data.mailboxes.length },
          { value: 'aliases', label: t`Aliasse`, count: data.aliases.length },
          { value: 'domains', label: t`Domains`, count: data.domains.length },
        ]}
      />
      {view !== 'domains' && (
        <div className="flex flex-wrap items-center gap-2 py-6">
          <SearchField
            key={view}
            value={q ?? ''}
            onChange={(value) => setFilters({ q: value }, { replace: true })}
            placeholder={view === 'aliases' ? t`Alias suchen` : t`Postfach suchen`}
            className="w-full sm:w-64"
          />
          <Select
            label={t`Domain`}
            value={domain ?? 'all'}
            onChange={(value) => setFilters({ domain: value === 'all' ? '' : value }, { replace: true })}
            options={[{ value: 'all', label: t`Alle Domains` }, ...data.domains.map((row) => ({ value: row.name, label: row.name }))]}
          />
          {view === 'mailboxes' && <span className="text-sm text-faint sm:ml-2">{t`Zahlen der letzten 24 Stunden`}</span>}
        </div>
      )}
      {view === 'mailboxes' &&
        (boxes.length === 0 ? (
          <Empty title={t`Kein Postfach passt zu dieser Suche`} />
        ) : (
          <Table
            dense
            label={t`Postfächer`}
            rows={boxes}
            columns={withDetails(boxColumns(data), detailed)}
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
            label={t`Domains im Mailserver`}
            rows={data.domains}
            columns={withDetails(domainColumns(data), detailed)}
            id={(row) => row.name}
            onOpen={(row) => setFilters({ domain: row.name, view: '' })}
          />
        </div>
      )}
      <Drawer open={drawer !== null} onClose={close} title={drawer?.box ? t`Postfach bearbeiten` : t`Postfach anlegen`}>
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
      title={t`Postfächer`}
      actions={
        editable && (
          <Button look="solid" icon={<Plus size={14} />} onClick={() => setCreating(true)}>
            {search.view === 'aliases' ? t`Alias anlegen` : t`Postfach anlegen`}
          </Button>
        )
      }
    >
      <Loaded query={mailboxes}>{(loaded) => <Content data={loaded} creating={creating} setCreating={setCreating} />}</Loaded>
    </Page>
  )
}
