import { Link } from '@tanstack/react-router'
import { useState, type ReactNode } from 'react'
import { REJECTS, type RejectReason } from '@shared/rejects.ts'
import { isServiceType, SERVICES } from '@shared/services.ts'
import { DIRECTIONS, FAILED, STATUSES, type Status } from '@shared/status.ts'
import type { MessageDetail } from '@shared/types.ts'
import type { RspamdOverview } from '@shared/views.ts'
import { useAdmin } from '../app/session.tsx'
import { DelayBar } from '../charts/small.tsx'
import { send, useApi, useSend } from '../lib/api.ts'
import { bytes, count, date, dayTitle, moment, plural, span, timeSeconds } from '../lib/format.ts'
import { say, t } from '../lib/i18n.ts'
import { useFilters } from '../lib/search.ts'
import { Button, CopyButton } from '../ui/controls.tsx'
import { Facts, Loaded, Raw } from '../ui/layout.tsx'
import { StatusMark } from '../ui/marks.tsx'
import { Drawer, complain } from '../ui/overlay.tsx'
import { Block, Postmasters, ScoreRuler, SymbolList, actionTitle, failureInfo, providerName, scoreText } from './parts.tsx'

const ENTRANCES: Record<string, string> = {
  smtps: t`SMTPS, Port 465`,
  submissions: t`SMTPS, Port 465`,
  submission: t`Submission, Port 587`,
  sogo: t`SOGo Webmail`,
  smtp: t`SMTP, Port 25`,
  smtpd: t`SMTP, Port 25`,
}

const VERDICTS: Record<string, string> = { pass: t`bestanden`, fail: t`nicht bestanden`, none: t`nicht vorhanden` }

type Delivery = MessageDetail['deliveries'][number]
type Event = MessageDetail['events'][number]

const text = (value: unknown) => (typeof value === 'string' && value !== '' ? value : null)
const amount = (value: unknown) => (typeof value === 'number' ? value : null)

function relayOf(event: Event, delivery: Delivery | undefined): string | null {
  const relay = event.data?.relay as { host?: string | null } | undefined
  return relay?.host ?? delivery?.relay.host ?? null
}

const reporter = (via: unknown) => (typeof via === 'string' && isServiceType(via) ? t`Gemeldet von ${SERVICES[via].title}` : null)

function describe(
  event: Event,
  detail: MessageDetail,
  delivery: Delivery | undefined,
): { status: Status; title: ReactNode; note?: ReactNode; raw?: string | null } {
  const data = event.data ?? {}
  const several = detail.deliveries.length > 1 && delivery ? `, ${delivery.rcpt}` : ''
  const reason = text(data.category)
  switch (event.type) {
    case 'accepted': {
      const user = text(data.user)
      const service = text(data.service)
      if (service && isServiceType(service)) return { status: 'queued', title: t`${SERVICES[service].title} hat die Nachricht angenommen` }
      return {
        status: 'queued',
        title: user ? t`Eingeliefert von ${user}` : t`Verbindung von ${event.text ?? t`unbekannt`}`,
        note: [service && (ENTRANCES[service] ?? service), text(data.ip)].filter(Boolean).join(', '),
      }
    }
    case 'verified':
      return {
        status: 'queued',
        title: t`Absender geprüft`,
        note: ['spf', 'dkim', 'dmarc']
          .filter((name) => text(data[name]))
          .map((name) => `${name.toUpperCase()} ${VERDICTS[text(data[name])!] ?? text(data[name])}`)
          .join(', '),
      }
    case 'scanned':
      return {
        status: 'queued',
        title: t`Rspamd: ${actionTitle(event.text ?? '')}`,
        note: [
          t`Bewertung ${scoreText(amount(data.score))} von ${amount(data.required) ?? 15}`,
          amount(data.duration) === null ? null : t`geprüft in ${span(amount(data.duration)! * 1000)}`,
        ]
          .filter(Boolean)
          .join(', '),
      }
    case 'queued':
      return {
        status: 'queued',
        title: t`In der Warteschlange`,
        note: [bytes(amount(data.size)), plural(amount(data.nrcpt) ?? 1, t`Empfänger|einer`, t`Empfänger`)].join(', '),
      }
    case 'relayed':
      return {
        status: 'relayed',
        title: `${delivery?.via ? t`An ${SERVICES[delivery.via].title} übergeben` : t`Übergeben`}${several}`,
        raw: event.text,
      }
    case 'delivered':
      return {
        status: 'delivered',
        title: `${t`Zugestellt`}${several}`,
        note: reporter(data.via) ?? relayOf(event, delivery),
        raw: event.text,
      }
    case 'deferred':
      return {
        status: 'deferred',
        title: `${t`Verzögert`}${several}`,
        note: say(reason ? failureInfo(reason).title : relayOf(event, delivery)),
        raw: event.text,
      }
    case 'bounced':
      return {
        status: 'bounced',
        title: `${t`Abgelehnt`}${several}`,
        note: data.via === 'mailbox' ? t`Rückmeldung per E-Mail` : (reporter(data.via) ?? relayOf(event, delivery)),
        raw: event.text,
      }
    case 'expired':
      return { status: 'expired', title: `${t`Nach allen Versuchen aufgegeben`}${several}`, raw: event.text }
    case 'rejected':
    case 'postponed':
      return {
        status: event.type,
        title: `${say(STATUSES[event.type].title)}: ${say(REJECTS[reason as RejectReason]?.title ?? t`Sonstiger Grund`)}`,
        note: text(data.stage) ? t`In der Phase ${text(data.stage)}` : null,
        raw: event.text,
      }
    case 'held':
      return { status: 'held', title: t`Angehalten` }
    case 'released':
      return { status: 'queued', title: t`Wieder freigegeben` }
    case 'deleted':
      return { status: 'deleted', title: t`Aus der Warteschlange gelöscht` }
    case 'notice':
      return {
        status: 'queued',
        title: event.text === 'delay' ? t`Absender über die Verzögerung informiert` : t`Fehlerbericht an den Absender geschickt`,
        note: amount(data.child) ? (
          <Link
            to="."
            search={((before: Record<string, string>) => ({ ...before, m: String(data.child) })) as never}
            className="underline underline-offset-4 hover:text-ink"
          >{t`Fehlerbericht öffnen`}</Link>
        ) : null,
      }
    case 'complaint':
      return { status: 'bounced', title: `${t`Vom Empfänger als Spam gemeldet`}${several}`, note: event.text }
    case 'opened':
      return { status: 'delivered', title: `${t`Geöffnet`}${several}`, note: event.text }
    case 'clicked':
      return { status: 'delivered', title: `${t`Link geöffnet`}${several}`, note: event.text }
    case 'unsubscribed':
      return { status: 'delivered', title: `${t`Abgemeldet`}${several}`, note: event.text }
    default:
      return { status: 'queued', title: event.type, note: event.text }
  }
}

function Timeline({ detail }: { detail: MessageDetail }) {
  const [all, setAll] = useState(false)
  const shown = all ? detail.events : detail.events.slice(-40)
  return (
    <>
      {shown.length < detail.events.length && (
        <Button look="quiet" className="mb-2 -ml-3" onClick={() => setAll(true)}>
          {t`${count(detail.events.length - shown.length)} frühere Schritte zeigen`}
        </Button>
      )}
      <ol>
        {shown.map((event, index) => {
          const { status, title, note, raw } = describe(
            event,
            detail,
            detail.deliveries.find((delivery) => delivery.id === event.delivery),
          )
          const before = shown[index - 1]
          const fresh = !before || dayTitle(before.at) !== dayTitle(event.at)
          const last = index === shown.length - 1
          return (
            <li key={event.id} className="grid grid-cols-[64px_12px_minmax(0,1fr)] gap-x-4 text-sm">
              <div className="num pt-px text-right text-faint">
                {fresh && index > 0 && <div className="text-xs leading-5">{dayTitle(event.at)}</div>}
                {timeSeconds(event.at)}
              </div>
              <div className="relative flex justify-center">
                <span className="relative z-10 mt-1 h-fit bg-ground py-0.5">
                  <StatusMark status={status} label={false} />
                </span>
                {!last && <span className="absolute top-3 bottom-[-6px] w-px bg-edge" />}
              </div>
              <div className={last ? 'pb-1' : 'pb-4'}>
                <div>{title}</div>
                {note && <div className="text-faint">{note}</div>}
                {raw && <Raw className="mt-1">{raw}</Raw>}
              </div>
            </li>
          )
        })}
      </ol>
    </>
  )
}

function Cause({ delivery, admin }: { delivery: Delivery; admin: boolean }) {
  const ack = useSend(
    (done: boolean) => send('POST', 'bounces/ack', { ids: [delivery.id], done }),
    ['messages', 'deliveries', 'bounces/summary', 'badges', 'overview'],
  )
  const info = failureInfo(delivery.category)
  const failed = FAILED.includes(delivery.status)
  return (
    <section className="border-t border-line py-6">
      <h3 className="text-lg font-medium">{say(info.title)}</h3>
      <p className="mt-1 max-w-prose text-soft">{say(info.cause)}</p>
      <ul className="mt-4 grid max-w-prose gap-1.5">
        {info.advice.map((line) => (
          <li key={say(line)} className="grid grid-cols-[12px_1fr] gap-2">
            <span aria-hidden="true" className="mt-2.5 h-px w-2 bg-soft" />
            {say(line)}
          </li>
        ))}
      </ul>
      {delivery.kind === 'block' && !delivery.via && (
        <div className="mt-4">
          <Postmasters provider={delivery.provider} />
        </div>
      )}
      {failed && admin && (
        <div className="mt-5">
          <Button busy={ack.isPending} onClick={() => ack.mutate(delivery.ackAt === null, { onError: complain })}>
            {delivery.ackAt === null ? t`Als erledigt markieren` : t`Wieder öffnen`}
          </Button>
          {delivery.ackAt !== null && (
            <span className="ml-3 text-sm text-faint">{t`Erledigt von ${delivery.ackBy}, ${moment(delivery.ackAt)}`}</span>
          )}
        </div>
      )}
    </section>
  )
}

function Copyable({ value }: { value: string }) {
  return (
    <span className="flex items-start gap-1">
      <span className="min-w-0 break-all">{value}</span>
      <CopyButton text={value} className="-my-1" />
    </span>
  )
}

function Body({ detail }: { detail: MessageDetail }) {
  const admin = useAdmin()
  const [, setFilters] = useFilters()
  const rspamd = useApi<RspamdOverview>('rspamd', { range: '24h' }, { enabled: detail.scan !== null })
  const outward = detail.direction === 'out' || detail.direction === 'forward'
  const troubled = outward ? detail.deliveries.filter((delivery) => FAILED.includes(delivery.status) || delivery.status === 'deferred') : []
  const main = detail.deliveries[0]
  const timed = detail.deliveries.filter((delivery) => delivery.delays && delivery.delays.some((value) => value > 0))
  const limits = (rspamd.data?.stat?.data.thresholds ?? []).map((entry) => ({
    value: entry.value,
    label: entry.action === 'reject' ? t`Abweisen` : entry.action === 'add header' ? t`Spam` : t`Greylisting`,
  }))

  return (
    <>
      <div className="py-7">
        <h2 className="text-xl font-medium tracking-[-0.015em] break-words">{detail.subject ?? t`Ohne Betreff`}</h2>
        <p className="mt-2 break-words text-soft">
          {detail.deliveries.length > 1
            ? t`${detail.sender ?? t`Leerer Absender`} an ${main?.rcpt} und ${detail.deliveries.length - 1} weitere`
            : t`${detail.sender ?? t`Leerer Absender`} an ${main?.rcpt ?? t`Unbekannt`}`}
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
          <StatusMark status={detail.status} className="font-medium" />
          <span className="text-faint">{say(STATUSES[detail.status].hint)}</span>
        </div>
        {outward && main && detail.deliveries.length === 1 && (
          <Button className="mt-5" onClick={() => setFilters({ a: main.rcpt, m: '' })}>{t`Verlauf des Empfängers`}</Button>
        )}
      </div>

      {troubled.slice(0, 3).map((delivery) => (
        <Cause key={delivery.id} delivery={delivery} admin={admin} />
      ))}

      <Block title={t`Verlauf`} actions={<span className="text-sm text-faint">{date(detail.firstAt)}</span>}>
        <Timeline detail={detail} />
      </Block>

      {detail.deliveries.length > 1 && (
        <Block title={plural(detail.deliveries.length, t`Empfänger|einer`, t`Empfänger`)}>
          <ul className="text-sm">
            {detail.deliveries.map((delivery) => (
              <li key={delivery.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-line py-2">
                <span className="w-36">
                  <StatusMark status={delivery.status} />
                </span>
                <button
                  type="button"
                  onClick={() => setFilters({ a: delivery.rcpt, m: '' })}
                  className="min-w-0 flex-1 truncate text-left hover:underline hover:underline-offset-4"
                >
                  {delivery.rcpt}
                </button>
                <span className="text-faint">{providerName(delivery.provider)}</span>
              </li>
            ))}
          </ul>
        </Block>
      )}

      {timed.length > 0 && (
        <Block title={t`Dauer`} actions={<span className="num text-sm text-soft">{t`${span((timed[0]!.delay ?? 0) * 1000)} gesamt`}</span>}>
          <DelayBar delays={timed[0]!.delays!} format={span} />
        </Block>
      )}

      {detail.scan && (
        <Block
          title={t`Rspamd: ${actionTitle(detail.scan.action)}`}
          actions={<span className="num text-lg font-medium">{scoreText(detail.scan.score)}</span>}
        >
          <ScoreRuler
            score={detail.scan.score}
            limits={limits.length > 0 ? limits : [{ value: detail.scan.required ?? 15, label: t`Abweisen` }]}
          />
          <SymbolList symbols={detail.scan.symbols} />
        </Block>
      )}

      <Block title={t`Details`}>
        <Facts
          items={[
            [t`Richtung`, say(DIRECTIONS[detail.direction])] as [string, ReactNode],
            detail.fromHeader && detail.fromHeader !== detail.sender ? ([t`Von-Zeile`, detail.fromHeader] as [string, ReactNode]) : null,
            detail.user ? ([t`Postfach`, detail.user] as [string, ReactNode]) : null,
            detail.clientIp
              ? ([t`Eingeliefert von`, [detail.clientHost, detail.clientIp].filter(Boolean).join(', ')] as [string, ReactNode])
              : null,
            detail.helo ? (['HELO', detail.helo] as [string, ReactNode]) : null,
            main?.relay.host
              ? ([
                  t`Zielserver`,
                  [main.relay.host, main.relay.ip, main.relay.port && t`Port ${String(main.relay.port)}`].filter(Boolean).join(', '),
                ] as [string, ReactNode])
              : null,
            main?.tls
              ? ([
                  t`Verschlüsselung`,
                  [
                    main.tls.protocol,
                    main.tls.cipher,
                    main.tls.trust === 'verified' || main.tls.trust === 'trusted' ? t`Zertifikat geprüft` : null,
                  ]
                    .filter(Boolean)
                    .join(', '),
                ] as [string, ReactNode])
              : null,
            main?.origTo ? ([t`Ursprünglich an`, main.origTo] as [string, ReactNode]) : null,
            detail.size ? ([t`Größe`, bytes(detail.size)] as [string, ReactNode]) : null,
            detail.messageId ? ([t`Message-ID`, <Copyable key="mid" value={detail.messageId} />] as [string, ReactNode]) : null,
            detail.qid ? ([t`Queue-ID`, <Copyable key="qid" value={detail.qid} />] as [string, ReactNode]) : null,
            detail.via
              ? ([
                  t`Versanddienst`,
                  detail.source === 'server' ? SERVICES[detail.via].title : t`${SERVICES[detail.via].title}, direkt übergeben`,
                ] as [string, ReactNode])
              : null,
            detail.remoteId ? ([t`Kennung beim Dienst`, <Copyable key="remote" value={detail.remoteId} />] as [string, ReactNode]) : null,
            detail.parent
              ? ([
                  t`Fehlerbericht zu`,
                  <Link
                    key="parent"
                    to="."
                    search={((before: Record<string, string>) => ({ ...before, m: String(detail.parent) })) as never}
                    className="underline underline-offset-4"
                  >{t`Ursprüngliche Nachricht öffnen`}</Link>,
                ] as [string, ReactNode])
              : null,
          ].filter((entry) => entry !== null)}
        />
      </Block>

      {detail.logs.length > 0 && (
        <Block
          title={t`Protokoll`}
          actions={
            <CopyButton
              text={detail.logs.map((line) => `${new Date(line.at).toISOString()} ${line.program}: ${line.message}`).join('\n')}
              label={t`Protokoll kopieren`}
            />
          }
        >
          <ul className="grid gap-2 font-mono text-xs leading-5">
            {detail.logs.map((line, index) => (
              <li key={index} className="grid grid-cols-[64px_minmax(0,1fr)] gap-x-4">
                <span className="text-faint">{timeSeconds(line.at)}</span>
                <span className="break-words text-soft">
                  <span className="text-ink">{line.program.replace(/^postfix\//, '')}</span> {line.message}
                </span>
              </li>
            ))}
          </ul>
        </Block>
      )}
    </>
  )
}

export function MessageDrawer({ id, onClose }: { id: string | undefined; onClose: () => void }) {
  return (
    <Drawer open={Boolean(id)} onClose={onClose} title={t`Nachricht`}>
      {id && <Content key={id} id={id} />}
    </Drawer>
  )
}

function Content({ id }: { id: string }) {
  const query = useApi<MessageDetail>(`messages/${id}`, {}, { every: 15_000 })
  return <Loaded query={query}>{(detail) => <Body detail={detail} />}</Loaded>
}
