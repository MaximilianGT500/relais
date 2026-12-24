import { Download } from 'lucide-react'
import { useState } from 'react'
import { FAILED, STATUSES, type Status } from '@shared/status.ts'
import type { CheckState, DeliveryItem } from '@shared/types.ts'
import type { RecipientBlock, RecipientDetail, RecipientItem, RecipientOverview } from '@shared/views.ts'
import { useAdmin } from '../app/session.tsx'
import { download, send, useApi, useSend } from '../lib/api.ts'
import { agoLong, count, date, list, moment, stamp } from '../lib/format.ts'
import { say, t } from '../lib/i18n.ts'
import { useFilters, useRange } from '../lib/search.ts'
import { useBadges } from '../lib/ways.ts'
import { Button, CopyButton, SearchField } from '../ui/controls.tsx'
import { cx } from '../ui/cx.ts'
import { Empty, Facts, Figure, Figures, Loaded, Page, RangePicker, Section } from '../ui/layout.tsx'
import { CheckMark, StatusMark } from '../ui/marks.tsx'
import { Confirm, Drawer, complain, notify } from '../ui/overlay.tsx'
import { Table, type Column } from '../ui/table.tsx'
import { Block, Stacked, failureInfo, providerName, reasonTitle } from './parts.tsx'
import { REASONS } from './sending/suppression.tsx'

const TOUCHES = ['recipients', 'sending']

const namesOf = (blocks: RecipientBlock[]) => [...new Set(blocks.map((block) => block.name))]
const reasonOf = (item: Pick<DeliveryItem, 'status' | 'category'>) => (item.category ? reasonTitle(item) : null)

const columns: Column<RecipientItem>[] = [
  {
    key: 'stacked',
    title: t`Adresse`,
    className: 'md:hidden max-md:pr-0',
    render: (item) => (
      <Stacked
        mark={item.status && <StatusMark status={item.status} label={false} />}
        side={item.at ? stamp(item.at) : '–'}
        note={
          item.blocks.length > 0
            ? t`Gesperrt bei ${list(namesOf(item.blocks))}`
            : t`${count(item.failed)} gescheitert, ${count(item.delivered)} zugestellt`
        }
      >
        {item.address}
      </Stacked>
    ),
  },
  {
    key: 'address',
    title: t`Adresse`,
    className: 'max-md:hidden w-[26%] @max-[70rem]:w-[24%] @max-[56rem]:w-auto',
    render: (item) => <span title={item.address}>{item.address}</span>,
    sort: (item) => item.address,
  },
  {
    key: 'status',
    title: t`Letztes Ergebnis`,
    className: 'max-md:hidden w-[150px] @max-[70rem]:w-[134px]',
    render: (item) => (item.status ? <StatusMark status={item.status} /> : <span className="text-faint">{t`Keine E-Mail`}</span>),
    sort: (item) => item.status,
  },
  {
    key: 'reason',
    title: t`Grund`,
    className: '@max-[56rem]:hidden',
    cell: 'text-soft',
    render: (item) => (item.status && reasonOf({ status: item.status, category: item.category })) ?? '–',
    sort: (item) => item.category,
  },
  {
    key: 'blocks',
    title: t`Gesperrt bei`,
    className: 'max-lg:hidden w-[136px] @max-[70rem]:w-[124px]',
    render: (item) =>
      item.blocks.length > 0 ? <span className="text-fail">{namesOf(item.blocks).join(', ')}</span> : <span className="text-faint">–</span>,
    sort: (item) => item.blocks.length,
  },
  {
    key: 'failed',
    title: t`Gescheitert`,
    align: 'right',
    className: 'w-[112px] @max-[70rem]:w-[100px] max-md:hidden',
    render: (item) => <span className={cx(item.failed === 0 && 'text-faint')}>{count(item.failed)}</span>,
    sort: (item) => item.failed,
  },
  {
    key: 'delivered',
    title: t`Zugestellt`,
    align: 'right',
    className: 'w-[104px] @max-[70rem]:w-[92px] @max-[56rem]:hidden',
    cell: 'text-soft',
    render: (item) => count(item.delivered),
    sort: (item) => item.delivered,
  },
  {
    key: 'at',
    title: t`Zuletzt`,
    align: 'right',
    className: 'w-[128px] @max-[70rem]:w-[108px] max-md:hidden',
    cell: 'num text-soft',
    render: (item) => (item.at ? stamp(item.at) : '–'),
    sort: (item) => item.at,
  },
]

function Overview({ data, q }: { data: RecipientOverview; q: string | undefined }) {
  const badges = useBadges()
  const [, setFilters] = useFilters()
  const range = useRange('30d')
  const [saving, setSaving] = useState(false)
  const { totals, items } = data
  const save = async () => {
    setSaving(true)
    await download('recipients.csv', { range, q }, 'recipients.csv').catch(complain)
    setSaving(false)
  }
  return (
    <>
      <Figures className="pb-10">
        <Figure label={t`Angeschrieben`} value={count(totals.addresses)} note={t`Verschiedene Adressen im Zeitraum`} />
        <Figure
          label={t`Mit Fehlern`}
          value={count(totals.failing)}
          tone={totals.failing > 0 ? 'fail' : undefined}
          note={t`Mindestens eine E-Mail kam nicht an`}
        />
        {(badges.data?.sending.length ?? 0) > 0 && (
          <Figure
            label={t`Gesperrt`}
            value={count(totals.blocked)}
            tone={totals.blocked > 0 ? 'wait' : undefined}
            note={t`Steht auf der Sperrliste eines Versanddienstes`}
          />
        )}
      </Figures>
      <Section
        title={q ? t`Gefundene Adressen` : t`Adressen mit Fehlern`}
        note={data.more ? t`Die ersten ${count(items.length)}` : count(items.length)}
        actions={items.length > 0 && <Button busy={saving} icon={<Download size={14} />} onClick={() => void save()}>{t`CSV`}</Button>}
      >
        {items.length === 0 ? (
          q ? (
            <Empty title={t`Zu „${q}“ gibt es nichts`}>
              {t`In diesem Zeitraum ging keine E-Mail an eine solche Adresse, und sie steht auf keiner Sperrliste.`}
            </Empty>
          ) : (
            <Empty title={t`Keine Adresse mit Fehlern`}>{t`In diesem Zeitraum kam jede E-Mail an.`}</Empty>
          )
        ) : (
          <Table
            fixed
            dense
            label={t`Empfänger`}
            rows={items}
            columns={columns}
            id={(item) => item.address}
            onOpen={(item) => setFilters({ a: item.address })}
          />
        )}
      </Section>
    </>
  )
}

export function Recipients() {
  const range = useRange('30d')
  const [{ q }, setFilters] = useFilters()
  const recipients = useApi<RecipientOverview>('recipients', { range, q })
  return (
    <Page
      title={t`Empfänger`}
      actions={
        <>
          <SearchField
            value={q ?? ''}
            onChange={(value) => setFilters({ q: value }, { replace: true })}
            placeholder={t`Adresse oder Domain`}
            className="w-full sm:w-64"
          />
          <RangePicker fallback="30d" />
        </>
      }
    >
      <Loaded query={recipients}>{(data) => <Overview data={data} q={q} />}</Loaded>
    </Page>
  )
}

function verdictOf({ items, blocks }: RecipientDetail): { state: CheckState; title: string; text: string } {
  const last = items[0]
  if (blocks.length > 0)
    return {
      state: 'fail',
      title: t`Gesperrt bei ${list(namesOf(blocks))}`,
      text: t`Der Dienst nimmt E-Mails an diese Adresse nicht mehr an, bis du sie von der Sperrliste nimmst.`,
    }
  if (!last) return { state: 'unknown', title: t`Noch keine E-Mail`, text: t`An diese Adresse ging bisher nichts, was Relais gesehen hat.` }
  if (FAILED.includes(last.status))
    return last.kind === 'hard'
      ? {
          state: 'fail',
          title: t`Lehnt dauerhaft ab`,
          text: t`Nimm die Adresse aus deinen Verteilern. Weitere Versuche schaden deinem Ruf.`,
        }
      : { state: 'fail', title: t`Letzte E-Mail kam nicht an`, text: say(failureInfo(last.category).cause) }
  if (last.status === 'deferred') return { state: 'warn', title: t`Zustellung verzögert`, text: say(STATUSES.deferred.hint) }
  return last.status === 'delivered'
    ? { state: 'ok', title: t`Nimmt E-Mails an`, text: t`Die letzte E-Mail kam ${agoLong(last.at)} an.` }
    : { state: 'info', title: say(STATUSES[last.status].title), text: say(STATUSES[last.status].hint) }
}

function BlockEntry({ block, address }: { block: RecipientBlock; address: string }) {
  const admin = useAdmin()
  const remove = useSend(() => send('POST', `sending/${block.service}/suppressed/remove`, { entry: block.entry.id }), TOUCHES)
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-line py-2.5 text-sm">
      <span className="font-medium">{block.name}</span>
      <span className="text-soft">{REASONS[block.entry.reason]}</span>
      <span className="min-w-0 flex-1 text-faint">{block.entry.at ? t`seit ${date(block.entry.at)}` : ''}</span>
      {admin && block.removable && (
        <Confirm
          trigger={<Button look="quiet" busy={remove.isPending} className="-my-1 -mr-2 h-7 px-2">{t`Entfernen`}</Button>}
          title={t`${address} entfernen?`}
          text={t`${block.name} sendet dann wieder an diese Adresse. Kommt erneut ein Bounce oder eine Beschwerde, schadet das deinem Ruf.`}
          action={t`Von der Sperrliste nehmen`}
          onConfirm={() => remove.mutateAsync(undefined).then(() => notify(t`Von der Sperrliste genommen`, address), complain)}
        />
      )}
      {block.entry.detail && <span className="w-full text-xs break-words text-faint">{block.entry.detail}</span>}
    </li>
  )
}

const ORDER: Status[] = ['delivered', 'relayed', 'deferred', 'queued', 'held', 'bounced', 'expired', 'rejected', 'deleted', 'lost']

function Body({ detail }: { detail: RecipientDetail }) {
  const [, setFilters] = useFilters()
  const verdict = verdictOf(detail)
  const failure = detail.items.find((item) => FAILED.includes(item.status))
  const facts = ORDER.filter((status) => detail.counts[status]).map((status): [string, string] => [
    say(STATUSES[status].title),
    count(detail.counts[status]!),
  ])
  return (
    <>
      <div className="py-7">
        <h2 className="flex items-start gap-2 text-xl font-medium tracking-[-0.015em]">
          <span className="min-w-0 break-all">{detail.address}</span>
          <CopyButton text={detail.address} />
        </h2>
        <p className="mt-4 flex items-center gap-2.5 font-medium">
          <CheckMark state={verdict.state} />
          {verdict.title}
        </p>
        <p className="mt-1 max-w-prose text-soft">{verdict.text}</p>
      </div>

      {detail.blocks.length > 0 && (
        <Block title={t`Sperrlisten`}>
          <ul>
            {detail.blocks.map((block) => (
              <BlockEntry key={`${block.service} ${block.entry.id}`} block={block} address={detail.address} />
            ))}
          </ul>
        </Block>
      )}

      {failure && (
        <Block title={t`Letzter Fehler`} actions={<span className="text-sm text-faint">{moment(failure.at)}</span>}>
          <p className="font-medium">{say(failureInfo(failure.category).title)}</p>
          <p className="mt-1 max-w-prose text-soft">{say(failureInfo(failure.category).cause)}</p>
          {failure.response && <p className="mt-3 font-mono text-xs break-words text-faint">{failure.response}</p>}
        </Block>
      )}

      {detail.items.length > 0 && (
        <Block title={t`Zahlen|Titel`}>
          <Facts
            items={[
              [t`Anbieter`, providerName(detail.provider ?? 'other')],
              ...facts,
              [t`Erste E-Mail`, detail.firstAt ? moment(detail.firstAt) : '–'],
              [t`Zuletzt angekommen`, detail.deliveredAt ? moment(detail.deliveredAt) : t`Noch nie`],
            ]}
          />
        </Block>
      )}

      {detail.items.length > 0 && (
        <Block title={t`Letzte E-Mails`}>
          <ul className="text-sm">
            {detail.items.map((item) => (
              <li key={item.id} className="border-b border-line">
                <button
                  type="button"
                  onClick={() => setFilters({ m: String(item.message), a: '' })}
                  className="-mx-2 flex w-[calc(100%+16px)] flex-wrap items-center gap-x-4 gap-y-1 rounded-sm px-2 py-2 text-left hover:bg-raise"
                >
                  <span className="w-36 shrink-0">
                    <StatusMark status={item.status} />
                  </span>
                  <span className="min-w-0 flex-1 truncate">{item.subject ?? item.sender ?? t`Leerer Absender`}</span>
                  <span className="num shrink-0 text-faint">{stamp(item.at)}</span>
                </button>
              </li>
            ))}
          </ul>
        </Block>
      )}
    </>
  )
}

export function RecipientDrawer({ address, onClose }: { address: string | undefined; onClose: () => void }) {
  return (
    <Drawer open={Boolean(address)} onClose={onClose} title={t`Empfänger|einer`}>
      {address && <Content key={address} address={address} />}
    </Drawer>
  )
}

function Content({ address }: { address: string }) {
  const query = useApi<RecipientDetail>(`recipients/${encodeURIComponent(address)}`)
  return <Loaded query={query}>{(detail) => <Body detail={detail} />}</Loaded>
}
