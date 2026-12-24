import { Download, Lock, Plus, RefreshCw } from 'lucide-react'
import { useMemo, useState, type SubmitEvent } from 'react'
import { DNS_PROVIDERS, type DomainHosting, type ZoneView } from '@shared/dns.ts'
import { absoluteName, canonical, checkRecord, relativeName, toZoneText, type RecordEdit, type ZoneSet } from '@shared/records.ts'
import { useAdmin } from '../../app/session.tsx'
import { useApi } from '../../lib/api.ts'
import { plural } from '../../lib/format.ts'
import { say, t } from '../../lib/i18n.ts'
import { Button, Field, Input, SearchField, Select, Switch, Tip } from '../../ui/controls.tsx'
import { Empty, Loaded } from '../../ui/layout.tsx'
import { CheckMark } from '../../ui/marks.tsx'
import { Dialog, notify } from '../../ui/overlay.tsx'
import { Table, type Column } from '../../ui/table.tsx'
import { Preview } from './changes.tsx'
import { ttlTitle } from './diff.tsx'

interface Row {
  key: string
  set: ZoneSet
  value: string
}

interface Part {
  key: string
  label: string
  placeholder?: string
  narrow?: boolean
  area?: boolean
  options?: { value: string; label: string }[]
}

const PARTS: Record<string, Part[]> = {
  A: [{ key: 'value', label: 'IPv4-Adresse', placeholder: '203.0.113.25' }],
  AAAA: [{ key: 'value', label: 'IPv6-Adresse', placeholder: '2001:db8::25' }],
  CNAME: [{ key: 'value', label: t`Ziel`, placeholder: 'mail.example.com' }],
  NS: [{ key: 'value', label: t`Nameserver`, placeholder: 'ns1.example.com' }],
  MX: [
    { key: 'priority', label: t`Priorität`, placeholder: '10', narrow: true },
    { key: 'value', label: t`Mailserver`, placeholder: 'mail.example.com' },
  ],
  TXT: [{ key: 'value', label: t`Text`, area: true }],
  SRV: [
    { key: 'priority', label: t`Priorität`, placeholder: '0', narrow: true },
    { key: 'weight', label: t`Gewicht`, placeholder: '1', narrow: true },
    { key: 'port', label: t`Port`, placeholder: '443', narrow: true },
    { key: 'value', label: t`Ziel`, placeholder: 'mail.example.com' },
  ],
  CAA: [
    {
      key: 'tag',
      label: t`Regel`,
      options: [
        { value: 'issue', label: t`Zertifikate (issue)` },
        { value: 'issuewild', label: t`Wildcard-Zertifikate (issuewild)` },
        { value: 'issuemail', label: t`S/MIME-Zertifikate (issuemail)` },
        { value: 'iodef', label: t`Meldungen an (iodef)` },
      ],
    },
    { key: 'value', label: t`Wert`, placeholder: 'letsencrypt.org' },
  ],
  TLSA: [{ key: 'value', label: t`Wert`, placeholder: '3 1 1 …', area: true }],
}

function takeApart(type: string, value: string): Record<string, string> {
  const words = value.split(' ')
  if (type === 'MX') return { priority: words[0] ?? '', value: words.slice(1).join(' ') }
  if (type === 'SRV') return { priority: words[0] ?? '', weight: words[1] ?? '', port: words[2] ?? '', value: words.slice(3).join(' ') }
  if (type === 'CAA') return { flags: words[0] ?? '0', tag: words[1] ?? 'issue', value: words.slice(2).join(' ').replace(/^"|"$/g, '') }
  return { value }
}

function putTogether(type: string, parts: Record<string, string>): string {
  const { priority = '', weight = '', port = '', value = '', flags = '0', tag = 'issue' } = parts
  if (type === 'MX') return canonical(type, `${priority.trim()} ${value}`)
  if (type === 'SRV') return canonical(type, `${priority.trim()} ${weight.trim()} ${port.trim()} ${value}`)
  if (type === 'CAA') return canonical(type, `${flags} ${tag} "${value.trim()}"`)
  return canonical(type, type === 'TXT' ? value.trim() : value)
}

const TTLS = [60, 300, 3600, 14_400, 86_400]

function RecordForm({ row, view, hostname, onClose }: { row: Row | null; view: ZoneView; hostname: string; onClose: () => void }) {
  const info = DNS_PROVIDERS[view.account.provider]
  const [type, setType] = useState(row?.set.type ?? 'TXT')
  const [label, setLabel] = useState(row ? relativeName(row.set.name, view.zone) : '')
  const [parts, setParts] = useState<Record<string, string>>(() => (row ? takeApart(row.set.type, row.value) : {}))
  const [ttl, setTtl] = useState(() => (row ? String(row.set.ttl ?? 'auto') : info.auto ? 'auto' : String(Math.max(3600, info.minTtl))))
  const [proxied, setProxied] = useState(row?.set.proxied ?? false)
  const [error, setError] = useState<string | null>(null)
  const [edits, setEdits] = useState<RecordEdit[] | null>(null)
  const name = absoluteName(label, view.zone)
  const proxy = info.proxy && ['A', 'AAAA', 'CNAME'].includes(type)
  const choices = [...new Set([...TTLS.filter((value) => value >= info.minTtl), ...(ttl === 'auto' ? [] : [Number(ttl)])])].toSorted(
    (a, b) => a - b,
  )

  if (edits) return <Preview edits={edits} onDone={onClose} onBack={() => setEdits(null)} />

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    const value = putTogether(type, parts)
    const problem = checkRecord(type, name, value, view.zone)
    setError(say(problem))
    if (problem) return
    const settings = {
      ...(info.ttl ? { ttl: ttl === 'auto' ? null : Number(ttl) } : {}),
      ...(proxy ? { proxied } : {}),
    }
    if (!row) return setEdits([{ type, name, remove: [], add: [value], ...settings }])
    if (row.set.type === type && row.set.name === name) return setEdits([{ type, name, remove: [row.value], add: [value], ...settings }])
    setEdits([
      { type: row.set.type, name: row.set.name, remove: [row.value], add: [] },
      { type, name, remove: [], add: [value], ...settings },
    ])
  }

  return (
    <form onSubmit={submit} className="grid gap-4">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-[120px_minmax(0,1fr)]">
        <Field label={t`Typ`}>
          {() => (
            <Select
              label={t`Typ`}
              className="h-9"
              value={type}
              options={info.types.map((value) => ({ value, label: value }))}
              onChange={(next) => {
                setType(next)
                setError(null)
              }}
            />
          )}
        </Field>
        <Field label={t`Name`} hint={t`Leer lassen für ${view.zone} selbst`}>
          {(id) => (
            <span className="flex h-9 items-center rounded-md border border-edge pr-3 focus-within:border-faint hover:border-faint">
              <Input
                id={id}
                value={label}
                onChange={(event) => setLabel(event.target.value)}
                className="h-full min-w-0 flex-1 border-0 pr-1 font-mono text-xs"
              />
              <span className="max-w-[55%] truncate text-sm text-faint">.{view.zone}</span>
            </span>
          )}
        </Field>
      </div>
      <div className="flex flex-wrap gap-4">
        {(PARTS[type] ?? PARTS.TXT!).map((part) => (
          <Field key={part.key} label={part.label} className={part.narrow ? 'w-20' : 'min-w-52 flex-1'}>
            {(id) =>
              part.options ? (
                <Select
                  label={part.label}
                  className="h-9"
                  value={parts[part.key] ?? part.options[0]!.value}
                  options={part.options}
                  onChange={(value) => setParts({ ...parts, [part.key]: value })}
                />
              ) : part.area ? (
                <textarea
                  id={id}
                  rows={Math.min(8, Math.max(3, Math.ceil((parts[part.key]?.length ?? 0) / 70)))}
                  spellCheck={false}
                  value={parts[part.key] ?? ''}
                  placeholder={part.placeholder}
                  onChange={(event) => setParts({ ...parts, [part.key]: event.target.value })}
                  className="w-full resize-y rounded-md border border-edge bg-transparent px-3 py-2 font-mono text-xs leading-5 break-all placeholder:text-faint hover:border-faint focus-visible:outline-offset-0"
                />
              ) : (
                <Input
                  id={id}
                  value={parts[part.key] ?? ''}
                  placeholder={part.placeholder}
                  inputMode={part.narrow ? 'numeric' : undefined}
                  onChange={(event) => setParts({ ...parts, [part.key]: event.target.value })}
                />
              )
            }
          </Field>
        ))}
      </div>
      {info.ttl && (
        <Field
          label={t`Gültigkeit (TTL)`}
          hint={
            row && row.set.values.length > 1
              ? t`Gilt für alle ${row.set.values.length} Werte vom Typ ${row.set.type} unter diesem Namen`
              : t`So lange merken sich andere Server die Antwort`
          }
        >
          {() => (
            <Select
              label={t`Gültigkeit`}
              className="h-9 w-full sm:w-52"
              value={ttl}
              onChange={setTtl}
              options={[
                ...(info.auto ? [{ value: 'auto', label: t`Automatisch` }] : []),
                ...choices.map((value) => ({ value: String(value), label: ttlTitle(value) })),
              ]}
            />
          )}
        </Field>
      )}
      {proxy && (
        <div className="flex items-start justify-between gap-6">
          <div>
            <div className="text-sm font-medium">{t`Über den Proxy von ${info.title} leiten`}</div>
            <div className="max-w-prose text-xs text-faint">{t`Nur für Websites. Für alles, was mit E-Mail zu tun hat, muss der Proxy aus sein.`}</div>
          </div>
          <Switch label={t`Proxy`} checked={proxied} onChange={setProxied} />
        </div>
      )}
      {proxy && proxied && name === hostname && (
        <p className="flex items-start gap-2 text-sm text-wait">
          <CheckMark state="warn" className="mt-1" />
          {t`Über diesen Namen läuft dein Mailserver. Mit Proxy kommt keine E-Mail mehr an.`}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-fail">
          {error}
        </p>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {row && (
          <Button
            look="danger"
            className="mr-auto"
            onClick={() => setEdits([{ type: row.set.type, name: row.set.name, remove: [row.value], add: [] }])}
          >{t`Löschen`}</Button>
        )}
        <Button look="quiet" className={row ? undefined : 'ml-auto'} onClick={onClose}>{t`Abbrechen`}</Button>
        <Button type="submit" look="solid">{t`Änderung ansehen`}</Button>
      </div>
    </form>
  )
}

function zoneFile(view: ZoneView): string {
  const lines = view.sets.flatMap((set) =>
    set.values.map((value) => [`${set.name}.`, set.ttl ?? 300, 'IN', set.type, toZoneText(set.type, value)].join('\t')),
  )
  return `$ORIGIN ${view.zone}.\n${lines.join('\n')}\n`
}

function save(view: ZoneView) {
  const url = URL.createObjectURL(new Blob([zoneFile(view)], { type: 'text/plain' }))
  const link = document.createElement('a')
  link.href = url
  link.download = `${view.zone}.zone.txt`
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

function Records({ view, hostname, reload, busy }: { view: ZoneView; hostname: string; reload: () => void; busy: boolean }) {
  const admin = useAdmin()
  const info = DNS_PROVIDERS[view.account.provider]
  const [text, setText] = useState('')
  const [type, setType] = useState('all')
  const [editing, setEditing] = useState<Row | 'new' | null>(null)
  const rows = useMemo(
    () => view.sets.flatMap((set) => set.values.map((value): Row => ({ key: `${set.type} ${set.name} ${value}`, set, value }))),
    [view],
  )
  const types = [...new Set(rows.map((row) => row.set.type))]
  const wanted = text.trim().toLowerCase()
  const shown = rows.filter(
    (row) => (type === 'all' || row.set.type === type) && (!wanted || `${row.set.name} ${row.value}`.toLowerCase().includes(wanted)),
  )
  const writable = admin
  const columns: Column<Row>[] = [
    {
      key: 'name',
      title: t`Name`,
      className: 'w-[30%] max-sm:w-[42%]',
      cell: 'font-mono text-xs',
      render: (row) => (
        <span className="flex items-center gap-2">
          <span className="truncate" title={row.set.name}>
            {relativeName(row.set.name, view.zone) || <span className="text-faint">{view.zone}</span>}
          </span>
          {row.set.locked && (
            <Tip text={say(row.set.locked)}>
              <span className="text-faint">
                <Lock size={12} aria-label={say(row.set.locked)} />
              </span>
            </Tip>
          )}
        </span>
      ),
      sort: (row) => relativeName(row.set.name, view.zone),
    },
    { key: 'type', title: t`Typ`, className: 'w-[72px]', cell: 'text-soft', render: (row) => row.set.type, sort: (row) => row.set.type },
    {
      key: 'value',
      title: t`Wert`,
      cell: 'font-mono text-xs text-soft',
      className: 'max-sm:pr-0',
      render: (row) => <span title={row.value.length > 60 ? row.value : undefined}>{row.value}</span>,
    },
    ...(info.ttl
      ? [
          {
            key: 'ttl',
            title: 'TTL',
            align: 'right' as const,
            className: 'w-28 max-sm:hidden',
            cell: 'text-soft',
            render: (row: Row) => ttlTitle(row.set.ttl),
            sort: (row: Row) => row.set.ttl ?? 1,
          },
        ]
      : []),
    ...(info.proxy
      ? [
          {
            key: 'proxy',
            title: t`Proxy`,
            align: 'right' as const,
            className: 'w-16 max-md:hidden',
            render: (row: Row) =>
              row.set.proxied ? (
                row.set.name === hostname ? (
                  <Tip text={t`Mit Proxy kommt an diesem Namen keine E-Mail an`}>
                    <span className="text-fail">{t`an`}</span>
                  </Tip>
                ) : (
                  t`an`
                )
              ) : (
                <span className="text-faint">{row.set.proxied === null ? '' : t`aus`}</span>
              ),
          },
        ]
      : []),
  ]
  return (
    <>
      <div className="mb-5 flex flex-wrap items-center gap-2">
        <SearchField value={text} onChange={setText} placeholder={t`Eintrag suchen`} className="w-full sm:w-64" />
        <Select
          label={t`Typ`}
          value={type}
          onChange={setType}
          options={[{ value: 'all', label: t`Alle Typen` }, ...types.map((value) => ({ value, label: value }))]}
        />
        <span className="ml-auto flex flex-wrap items-center gap-2">
          <Tip text={t`Neu laden`}>
            <Button look="quiet" aria-label={t`Zone neu laden`} icon={<RefreshCw size={14} />} busy={busy} onClick={reload} />
          </Tip>
          <Tip text={t`Als Zonendatei speichern`}>
            <Button look="quiet" aria-label={t`Als Zonendatei speichern`} icon={<Download size={14} />} onClick={() => save(view)} />
          </Tip>
          {writable && <Button icon={<Plus size={14} />} onClick={() => setEditing('new')}>{t`Eintrag anlegen`}</Button>}
        </span>
      </div>
      {shown.length === 0 ? (
        <Empty title={t`Kein Eintrag passt zu dieser Suche`} />
      ) : (
        <Table
          dense
          fixed
          label={t`Einträge der Zone ${view.zone}`}
          rows={shown}
          columns={columns}
          id={(row) => row.key}
          {...(writable
            ? { onOpen: (row: Row) => (row.set.locked ? notify(t`Dieser Eintrag ist gesperrt`, say(row.set.locked)) : setEditing(row)) }
            : {})}
        />
      )}
      <p className="mt-4 text-sm text-faint">
        {t`${plural(rows.length, t`DNS-Eintrag`, t`DNS-Einträge`)} in der Zone ${view.zone} bei ${view.account.name}`}
      </p>
      <Dialog
        open={editing !== null}
        onClose={() => setEditing(null)}
        title={editing === 'new' ? t`Eintrag anlegen` : t`Eintrag bearbeiten`}
        width="max-w-2xl"
      >
        {editing && (
          <RecordForm row={editing === 'new' ? null : editing} view={view} hostname={hostname} onClose={() => setEditing(null)} />
        )}
      </Dialog>
    </>
  )
}

export function Zone({ domain, place, hostname }: { domain: string; place: DomainHosting; hostname: string }) {
  const zone = useApi<ZoneView>('dns/zone', { domain }, { enabled: place.account !== null, every: 5 * 60_000 })
  return (
    <Loaded query={zone}>
      {(view) => <Records key={view.zone} view={view} hostname={hostname} reload={() => void zone.refetch()} busy={zone.isFetching} />}
    </Loaded>
  )
}
