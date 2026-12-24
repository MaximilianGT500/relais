import { RefreshCw } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { DNS_PROVIDERS, type DomainHosting } from '@shared/dns.ts'
import { isUnder, type RecordEdit } from '@shared/records.ts'
import type { DomainReport, ServerReport } from '@shared/types.ts'
import type { DomainOverview } from '@shared/views.ts'
import { useAdmin } from '../../app/session.tsx'
import { send, useApi, useSend } from '../../lib/api.ts'
import { ago, plural } from '../../lib/format.ts'
import { say, t } from '../../lib/i18n.ts'
import { useFilters } from '../../lib/search.ts'
import { Button, Tip } from '../../ui/controls.tsx'
import { Empty, Loaded, Page, Section, Tabs } from '../../ui/layout.tsx'
import { CheckMark } from '../../ui/marks.tsx'
import { complain, notify } from '../../ui/overlay.tsx'
import { rowClass } from '../../ui/table.tsx'
import { ChangeDialog, RepairDialog, type Repair } from './changes.tsx'
import { canEdit, CheckRow, CHECKS, placeOf, type CheckActions } from './checks.tsx'
import { ConnectDialog, type Connecting } from './connect.tsx'
import { History } from './history.tsx'
import { SpreadDialog, type SpreadTarget } from './spread.tsx'
import { Zone } from './zone.tsx'

const MATRIX = CHECKS.filter((entry) => entry.matrix)

function Matrix({
  domains,
  hosting,
  active,
  onPick,
}: {
  domains: DomainReport[]
  hosting: DomainHosting[]
  active: string
  onPick: (domain: string) => void
}) {
  return (
    <div className="relative -mx-4 overflow-x-auto px-4 lg:-mx-3 lg:px-3">
      <table className="w-full min-w-[700px] text-sm" aria-label={t`DNS-Prüfungen je Domain`}>
        <thead>
          <tr>
            <th scope="col" className="border-b border-line pr-5 pb-2 text-left font-normal text-faint">{t`Domain`}</th>
            {MATRIX.map((entry) => (
              <th key={entry.id} scope="col" className="w-[9%] border-b border-line pb-2 text-center font-normal text-faint">
                <Tip text={entry.hint}>
                  <span>{entry.title}</span>
                </Tip>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {domains.map((report) => {
            const place = placeOf(hosting, report.domain)
            return (
              <tr key={report.domain} onClick={() => onPick(report.domain)} className={rowClass(true, active === report.domain)}>
                <th scope="row" className="border-b border-line p-0 text-left font-medium">
                  <button
                    type="button"
                    aria-pressed={active === report.domain}
                    className="w-full py-2.5 text-left focus-visible:-outline-offset-2"
                  >
                    {report.domain}
                    {(place?.hoster || place?.account) && (
                      <span className="block text-xs font-normal text-faint">
                        {place.account && place.delegated
                          ? t`DNS bei ${place.hoster?.title ?? place.account.name}`
                          : t`DNS bei ${place.hoster?.title ?? place.account?.name}, nicht verbunden`}
                      </span>
                    )}
                  </button>
                </th>
                {MATRIX.map((entry) => {
                  const check = report.checks.find((candidate) => candidate.id === entry.id)
                  return (
                    <td key={entry.id} className="border-b border-line text-center align-middle">
                      <Tip text={say(check?.summary ?? t`Noch nicht geprüft`)}>
                        <span className="inline-flex p-2">
                          <CheckMark state={check?.state ?? 'unknown'} />
                        </span>
                      </Tip>
                    </td>
                  )
                })}
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function HostLine({ place, onConnect }: { place: DomainHosting | null; onConnect: (target: Connecting) => void }) {
  const admin = useAdmin()
  if (!place) return null
  const { account, hoster, nameservers, delegated, zone } = place
  const servers = nameservers.join(', ')
  let state: 'ok' | 'warn' | 'info' = 'info'
  let text: ReactNode
  let action: ReactNode = null
  if (account && delegated) {
    state = 'ok'
    text = t`Verbunden mit ${account.name}, Zone ${zone}. Änderungen kannst du direkt hier machen.`
  } else if (account) {
    state = 'warn'
    text =
      nameservers.length === 0
        ? t`${account.name} kennt die Zone ${zone}, für die Domain sind aber noch keine Nameserver eingetragen. Die Einträge dort wirken erst, wenn du die Nameserver beim Registrar umstellst.`
        : t`${account.name} kennt die Zone ${zone}, für die Domain sind aber andere Nameserver eingetragen (${servers}). Die Einträge dort wirken erst, wenn du die Nameserver beim Registrar umstellst.`
  } else if (nameservers.length === 0) {
    state = zone === null ? 'info' : 'warn'
    text =
      zone === null
        ? t`Die Nameserver dieser Domain ließen sich noch nicht abfragen.`
        : t`Für diese Domain sind keine Nameserver eingetragen. Vielleicht ist sie nicht mehr registriert.`
  } else if (hoster?.provider) {
    text = <>{t`Die Einträge liegen bei ${hoster.title}. Verbinde den Anbieter, dann änderst du sie direkt hier.`}</>
    action = (
      <Button onClick={() => onConnect({ provider: hoster.provider })}>{t`${DNS_PROVIDERS[hoster.provider].title} verbinden`}</Button>
    )
  } else if (hoster) {
    text = <>{t`Die Einträge liegen bei ${hoster.title}. Dafür gibt es hier keine Anbindung, du trägst sie dort selbst ein.`}</>
  } else {
    text = <>{t`Diesen DNS-Anbieter kennt Relais nicht. Die Nameserver heißen ${servers}.`}</>
    action = <Button onClick={() => onConnect({ provider: null })}>{t`Anbieter verbinden`}</Button>
  }
  return (
    <div className="mb-5 flex flex-wrap items-center gap-x-6 gap-y-3 text-sm">
      <p className="flex max-w-prose min-w-0 items-start gap-2.5 text-soft">
        <CheckMark state={state} className="mt-1" />
        <span className="min-w-0">{text}</span>
      </p>
      {admin && action}
    </div>
  )
}

function Server({ report, actions }: { report: ServerReport; actions: CheckActions }) {
  return (
    <Section title={t`Mailserver`} note={report.hostname}>
      <div className="border-t border-line">
        <div className="grid grid-cols-1 gap-x-6 gap-y-1 border-b border-line py-4 md:grid-cols-[168px_minmax(0,1fr)]">
          <div className="flex items-baseline gap-2.5">
            <span className="relative top-px">
              <CheckMark
                state={
                  (['fail', 'warn', 'unknown'] as const).find((state) => report.addresses.some((address) => address.state === state)) ??
                  'ok'
                }
              />
            </span>
            <span>
              <span className="font-medium">{t`Reverse DNS`}</span>
              <span className="block text-xs text-faint">{t`Name, unter dem andere Server deine IP kennen`}</span>
            </span>
          </div>
          <div className="min-w-0 max-md:pl-[22px]">
            {report.addresses.length === 0 && <p className="text-soft">{t`Noch keine IP-Adresse bekannt`}</p>}
            <ul>
              {report.addresses.map((address) => (
                <li key={address.ip} className="py-1 first:pt-0">
                  <span className="num">{address.ip}</span>
                  <span className="block text-sm text-soft">
                    {say(address.summary)}
                    {address.names.length > 0 && address.state !== 'ok' && (
                      <span className="block">{t`Eingetragen ist ${address.names.join(', ')}`}</span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
            {report.addresses.some((address) => address.state === 'fail' || address.state === 'warn') && (
              <p className="mt-1 text-sm text-soft">{t`Reverse DNS stellst du beim Hoster des Servers ein, nicht beim DNS-Anbieter der Domain.`}</p>
            )}
          </div>
        </div>
        {report.checks.map((check) => (
          <CheckRow key={check.id} check={check} domain={report.hostname} actions={actions} />
        ))}
      </div>
    </Section>
  )
}

const weight = (report: DomainReport) =>
  report.checks.filter((entry) => entry.state === 'fail').length * 100 + report.checks.filter((entry) => entry.state === 'warn').length

function Content({ data }: { data: DomainOverview }) {
  const admin = useAdmin()
  const [search, setFilters] = useFilters()
  const [neediest] = useState(() => data.domains.toSorted((a, b) => weight(b) - weight(a))[0]?.domain)
  const [connecting, setConnecting] = useState<Connecting | null>(null)
  const [spread, setSpread] = useState<SpreadTarget | null>(null)
  const [change, setChange] = useState<{ edits: RecordEdit[]; title: string; note?: ReactNode } | null>(null)
  const [repairing, setRepairing] = useState(false)
  const check = useSend((domain: string) => send('POST', 'domains/check', { domain }), ['domains', 'badges'])
  if (data.domains.length === 0)
    return (
      <Empty
        title={t`Noch keine Domains`}
      >{t`Verbinde deinen Mailserver, dann übernimmt Relais deine Domains von selbst. Du kannst sie auch in den Einstellungen unter „DNS und Blocklisten“ eintragen.`}</Empty>
    )
  const wanted = search.domain ?? neediest
  const active = data.domains.find((report) => report.domain === wanted) ?? data.domains[0]!
  const { domain } = active
  const place = placeOf(data.hosting, domain)
  const sorted = CHECKS.map((entry) => active.checks.find((candidate) => candidate.id === entry.id)).filter((entry) => entry !== undefined)
  const actions: CheckActions = {
    hosting: data.hosting,
    hosted: data.hosted.includes(domain) && data.writable !== false,
    onEdit: (edits, title, note) => setChange({ edits, title, note }),
    onSpread: setSpread,
  }
  const open: Repair[] = sorted.flatMap((entry) =>
    entry.records
      .filter((record) => record.state !== 'ok' && record.pending === null && record.edits.length > 0)
      .map((record) => ({ check: entry, record })),
  )
  const repairs = open.filter(({ record }) => canEdit(data.hosting, record))
  const urgent = repairs.filter(({ record }) => record.state !== 'advice').length
  const elsewhere = open
    .filter(({ record }) => record.state !== 'advice' && !canEdit(data.hosting, record))
    .map(({ record }) => record.name)
  const edits = data.edits.filter((item) => isUnder(item.name, domain))
  const changes = data.changes.filter((item) => item.domain === domain)
  const view = ['zone', 'history'].includes(search.view ?? '') ? search.view! : 'checks'

  return (
    <>
      <Matrix
        domains={data.domains}
        hosting={data.hosting}
        active={domain}
        onPick={(next) => setFilters({ domain: next }, { replace: true })}
      />
      <Section
        className="mt-12"
        title={domain}
        note={active.at ? t`Geprüft ${ago(active.at)}` : t`Noch nicht geprüft`}
        actions={
          admin && (
            <>
              <Button
                icon={<RefreshCw size={13} />}
                busy={check.isPending}
                onClick={() => check.mutate(domain, { onSuccess: () => notify(t`Neu geprüft`, domain), onError: complain })}
              >{t`Neu prüfen`}</Button>
              {repairs.length > 0 && (
                <Button look={urgent > 0 ? 'solid' : 'line'} onClick={() => setRepairing(true)}>
                  {urgent > 0
                    ? t`${plural(urgent, t`DNS-Eintrag`, t`DNS-Einträge`)} korrigieren`
                    : t`${plural(repairs.length, t`Empfehlung`, t`Empfehlungen`)} ansehen`}
                </Button>
              )}
            </>
          )
        }
      >
        <HostLine place={place} onConnect={setConnecting} />
        <Tabs
          value={view}
          onChange={(next) => setFilters({ view: next === 'checks' ? '' : next }, { replace: true })}
          tabs={[
            { value: 'checks', label: t`Prüfung` },
            { value: 'zone', label: t`Zone` },
            { value: 'history', label: t`Verlauf`, count: edits.length + changes.length },
          ]}
        />
        {view === 'checks' &&
          (sorted.length === 0 ? (
            <Empty title={t`Die erste Prüfung läuft noch`} />
          ) : (
            sorted.map((entry) => <CheckRow key={entry.id} check={entry} domain={domain} actions={actions} />)
          ))}
        {view === 'zone' && (
          <div className="pt-6">
            {place?.account ? (
              <Zone key={domain} domain={domain} place={place} hostname={data.server?.hostname ?? ''} />
            ) : (
              <Empty
                title={t`Die Zone ist noch nicht zu sehen`}
              >{t`Mit einer Verbindung zum DNS-Anbieter siehst du hier alle Einträge der Domain und kannst sie ändern.`}</Empty>
            )}
          </div>
        )}
        {view === 'history' && (
          <History edits={edits} changes={changes} hosting={data.hosting} onEdit={(next, title) => setChange({ edits: next, title })} />
        )}
      </Section>
      {data.server && view === 'checks' && <Server report={data.server} actions={{ ...actions, hosted: false }} />}
      <RepairDialog open={repairing} repairs={repairs} elsewhere={elsewhere} onClose={() => setRepairing(false)} />
      <ChangeDialog edits={change?.edits ?? null} title={change?.title ?? ''} note={change?.note} onClose={() => setChange(null)} />
      <SpreadDialog target={spread} onClose={() => setSpread(null)} />
      <ConnectDialog target={connecting} onClose={() => setConnecting(null)} />
    </>
  )
}

export function Domains() {
  const domains = useApi<DomainOverview>('domains')
  return (
    <Page title={t`Domains`}>
      <Loaded query={domains}>{(data) => <Content data={data} />}</Loaded>
    </Page>
  )
}
