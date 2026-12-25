import { useParams } from '@tanstack/react-router'
import { useState } from 'react'
import { SERVICES } from '@shared/services.ts'
import type { Point, ServicePoint } from '@shared/types.ts'
import type { SendingDetail } from '@shared/views.ts'
import { useAdmin } from '../../app/session.tsx'
import { TONES } from '../../charts/base.tsx'
import { ColumnChart } from '../../charts/columns.tsx'
import { LineChart } from '../../charts/lines.tsx'
import { Meter } from '../../charts/small.tsx'
import { useApi } from '../../lib/api.ts'
import { agoLong, count, DAY, percent, plural } from '../../lib/format.ts'
import { say, t } from '../../lib/i18n.ts'
import { useRange } from '../../lib/search.ts'
import { useServer } from '../../lib/ways.ts'
import { Button } from '../../ui/controls.tsx'
import { Columns, Figure, Figures, Loaded, Page, RangePicker, Section } from '../../ui/layout.tsx'
import { CheckMark } from '../../ui/marks.tsx'
import { ServiceDialog } from './connect.tsx'
import { Domains } from './domains.tsx'
import { Feedback } from './feedback.tsx'
import { healthOf, placeOf, quotaText } from './parts.tsx'
import { Suppression } from './suppression.tsx'

const SERIES = [
  { key: 'delivered', label: t`Zugestellt`, color: TONES.ok },
  { key: 'relayed', label: t`Ergebnis offen`, color: TONES.junk },
  { key: 'deferred', label: t`Verzögert`, color: TONES.wait },
  { key: 'bounced', label: t`Bounces`, color: TONES.fail },
]

const REPORTED = [
  { key: 'accepted', label: t`Gesendet`, color: TONES.taken },
  { key: 'rejected', label: t`Abgewiesen`, color: TONES.wait },
  { key: 'bounced', label: t`Bounces`, color: TONES.fail },
]

const toneOf = (value: number | null, warn: number, fail: number) =>
  value === null ? undefined : value >= fail ? ('fail' as const) : value >= warn ? ('wait' as const) : undefined

function daily(points: ServicePoint[]): { points: Point[]; bounds: { from: number; to: number; step: number } } {
  const start = new Date(Math.min(...points.map((point) => point.ts)))
  start.setHours(0, 0, 0, 0)
  const from = start.getTime()
  const days = Math.max(1, Math.ceil((Date.now() - from) / DAY))
  const result = Array.from({ length: days }, (_, index): Point => ({ ts: from + index * DAY, accepted: 0, rejected: 0, bounced: 0 }))
  for (const point of points) {
    const day = result[Math.floor((point.ts - from) / DAY)]
    if (!day) continue
    day.bounced! += point.bounced
    day.rejected! += point.rejected
    day.accepted! += Math.max(0, point.sent - point.bounced - point.rejected)
  }
  return { points: result, bounds: { from, to: from + days * DAY, step: DAY } }
}

function Summary({ data }: { data: SendingDetail }) {
  const { item } = data
  const account = data.account?.data
  const { title, check } = healthOf(item, account)
  const service = SERVICES[item.type].title
  const quota = account?.quota
  const text = account ? quotaText(account) : { value: '–', note: t`Noch nicht abgerufen` }
  const ses = item.type === 'ses'
  const sum = (keys: string[]) => data.series.reduce((total, point) => total + keys.reduce((part, key) => part + (point[key] ?? 0), 0), 0)
  const sent = sum(['delivered', 'relayed', 'deferred', 'bounced'])
  const accepted = sum(['delivered', 'relayed'])
  return (
    <Figures className="pb-10">
      <Figure
        label={t`Konto`}
        value={title}
        tone={check === 'fail' ? 'fail' : check === 'warn' ? 'wait' : undefined}
        note={[...new Set([say(account?.plan), placeOf(item), say(account?.name)])].filter(Boolean).join(', ') || service}
      />
      <div className="min-w-0">
        <Figure label={t`Kontingent`} value={text.value} note={text.note} />
        {quota?.limit ? (
          <div className="mt-2 max-w-40">
            <Meter share={quota.used / quota.limit} label={t`Kontingent`} />
          </div>
        ) : null}
      </div>
      {account?.rate ? <Figure label={t`Senderate`} value={t`${count(account.rate)} je Sek.`} note={t`Höchstens erlaubt`} /> : null}
      <Figure
        label={t`Angenommen`}
        value={percent(sent > 0 ? accepted / sent : null)}
        note={t`${count(accepted)} von ${plural(sent, t`Nachricht`, t`Nachrichten`)}`}
      />
      {account && account.bounceRate !== null ? (
        <Figure
          label={t`Bounce-Rate`}
          value={percent(account.bounceRate, 2)}
          tone={toneOf(account.bounceRate, 0.02, 0.05)}
          note={ses ? t`AWS prüft ab 5 %` : t`Laut ${service}`}
        />
      ) : (
        <Figure
          label={t`Bounce-Rate`}
          value={percent(sent > 0 ? sum(['bounced']) / sent : null)}
          tone={sent >= 20 ? toneOf(sum(['bounced']) / sent, 0.02, 0.05) : undefined}
          note={plural(sum(['bounced']), t`Bounce`, t`Bounces`)}
        />
      )}
      {account && account.complaintRate !== null && (
        <Figure
          label={t`Beschwerderate`}
          value={percent(account.complaintRate, 3)}
          tone={toneOf(account.complaintRate, 0.0005, 0.001)}
          note={ses ? t`AWS prüft ab 0,1 %` : t`Laut ${service}`}
        />
      )}
      {account && account.score !== null && (
        <Figure
          label={t`Ruf`}
          value={t`${count(account.score)} von 100`}
          tone={account.score < 60 ? 'fail' : account.score < 80 ? 'wait' : undefined}
          note={t`Laut ${service}`}
        />
      )}
    </Figures>
  )
}

function Content({ data }: { data: SendingDetail }) {
  const { item, engagement, passages } = data
  const server = useServer()
  const reported = data.statistics?.data ?? []
  const blind = item.intake === 'none' || (item.intake === 'push' && !item.live)
  const numbers = blind && reported.length > 0 ? daily(reported) : null
  const rates = [
    { title: t`Bounce-Rate`, points: data.bounceRate, limit: 0.05, digits: 1 },
    { title: t`Beschwerderate`, points: data.complaintRate, limit: 0.001, digits: 2 },
  ].filter((entry) => entry.points.length >= 2)
  return (
    <>
      {item.lastError && item.enabled && (
        <p role="status" className="mb-8 flex max-w-prose items-start gap-2.5">
          <CheckMark state="fail" className="mt-1.5" />
          <span>
            {t`Der letzte Abruf ${item.lastErrorAt ? agoLong(item.lastErrorAt) : ''} ist fehlgeschlagen.`}
            <span className="block text-sm break-words text-soft">{say(item.lastError)}</span>
          </span>
        </p>
      )}
      <Summary data={data} />
      <Section
        title={t`Ergebnisse`}
        note={
          [
            passages.app > 0 && passages.server > 0
              ? t`${count(passages.app)} direkt übergeben, ${count(passages.server)} über ${server.title}`
              : null,
            engagement.delivered > 0 && engagement.opened + engagement.clicked + engagement.complained > 0
              ? t`${percent(engagement.opened / engagement.delivered, 0)} geöffnet, ${percent(engagement.clicked / engagement.delivered, 0)} geklickt, ${plural(engagement.complained, t`Beschwerde`, t`Beschwerden`)}`
              : null,
          ]
            .filter(Boolean)
            .join(', ') || undefined
        }
      >
        <ColumnChart points={data.series} bounds={data.range} series={SERIES} label={t`Ergebnisse über ${item.name}`} height={220} />
      </Section>
      {numbers && (
        <Section title={t`Zahlen von ${SERVICES[item.type].title}`} note={t`Nur Summen je Tag, ohne einzelne Nachrichten`}>
          <ColumnChart
            points={numbers.points}
            bounds={numbers.bounds}
            series={REPORTED}
            label={t`Vom Dienst gemeldete Zahlen`}
            height={180}
          />
        </Section>
      )}
      {rates.length > 0 && (
        <Columns>
          {rates.map(({ title, points, limit, digits }) => (
            <Section key={title} title={title} note={t`Laut ${SERVICES[item.type].title}`}>
              <LineChart
                points={points}
                bounds={data.range}
                label={title}
                format={(value) => percent(value, digits)}
                limits={[{ value: limit, label: item.type === 'ses' ? t`Prüfung ab` : t`Kritisch ab` }]}
              />
            </Section>
          ))}
        </Columns>
      )}
      <Feedback data={data} />
      {data.domains && <Domains data={data} items={data.domains.data} />}
      {data.suppressed && <Suppression data={data} items={data.suppressed.data} />}
    </>
  )
}

export function SendingService() {
  const { id } = useParams({ strict: false }) as { id: string }
  const admin = useAdmin()
  const range = useRange()
  const [editing, setEditing] = useState(false)
  const query = useApi<SendingDetail>(`sending/${id}`, { range })
  const item = query.data?.item.id === Number(id) ? query.data.item : undefined
  return (
    <Page
      title={item?.name ?? t`Versanddienst`}
      back={{ to: '/versand', label: t`Alle Versanddienste` }}
      actions={
        <>
          <RangePicker />
          {admin && item && <Button onClick={() => setEditing(true)}>{t`Bearbeiten`}</Button>}
        </>
      }
    >
      <Loaded query={query}>{(data) => <Content key={id} data={data} />}</Loaded>
      <ServiceDialog target={editing && item ? item : null} onClose={() => setEditing(false)} />
    </Page>
  )
}
