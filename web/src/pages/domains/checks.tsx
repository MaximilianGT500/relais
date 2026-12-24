import { Globe } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import type { DomainHosting } from '@shared/dns.ts'
import { isUnder, type RecordEdit } from '@shared/records.ts'
import type { DomainCheck, RecordCheck, RecordState } from '@shared/types.ts'
import { useAdmin } from '../../app/session.tsx'
import { send, useSend } from '../../lib/api.ts'
import { agoLong } from '../../lib/format.ts'
import { say, t } from '../../lib/i18n.ts'
import { useServer } from '../../lib/ways.ts'
import { Button, CopyButton, Segments, Tip } from '../../ui/controls.tsx'
import { cx } from '../../ui/cx.ts'
import { CheckMark } from '../../ui/marks.tsx'
import { Dialog, complain, notify } from '../../ui/overlay.tsx'
import { Value } from './diff.tsx'
import type { SpreadTarget } from './spread.tsx'

export const CHECKS: { id: DomainCheck['id']; title: string; hint: string; matrix: boolean }[] = [
  { id: 'mx', title: 'MX', hint: t`Wohin andere Server deine E-Mails schicken`, matrix: true },
  { id: 'spf', title: 'SPF', hint: t`Welche Server für die Domain senden dürfen`, matrix: true },
  { id: 'dkim', title: 'DKIM', hint: t`Signatur, die eine Nachricht vor Veränderung schützt`, matrix: true },
  { id: 'dmarc', title: 'DMARC', hint: t`Was mit gefälschten Absendern passiert`, matrix: true },
  { id: 'service', title: t`Versanddienst`, hint: t`Einträge, mit denen ein Versanddienst die Domain bestätigt`, matrix: false },
  { id: 'mta_sts', title: 'MTA-STS', hint: t`Erzwingt Verschlüsselung beim Empfang`, matrix: true },
  { id: 'tls_rpt', title: 'TLS-RPT', hint: t`Berichte über fehlgeschlagene Verschlüsselung`, matrix: true },
  { id: 'dane', title: 'DANE', hint: t`Bindet das Zertifikat über DNSSEC an den Server`, matrix: true },
  { id: 'bimi', title: 'BIMI', hint: t`Zeigt dein Logo im Postfach`, matrix: true },
  { id: 'autoconfig', title: 'Autoconfig', hint: t`Richtet Mailprogramme von selbst ein`, matrix: true },
  { id: 'address', title: t`Adresse`, hint: t`IP-Adressen, auf die der Name des Mailservers zeigt`, matrix: false },
  { id: 'caa', title: 'CAA', hint: t`Wer Zertifikate für den Mailserver ausstellen darf`, matrix: false },
]

export const checkInfo = (id: DomainCheck['id']) => CHECKS.find((entry) => entry.id === id)

export function placeOf(hosting: DomainHosting[], name: string): DomainHosting | null {
  return hosting.filter((entry) => isUnder(name, entry.domain)).toSorted((a, b) => b.domain.length - a.domain.length)[0] ?? null
}

export const canEdit = (hosting: DomainHosting[], record: Pick<RecordCheck, 'edits'>) =>
  record.edits.length > 0 &&
  record.edits.every((edit) => {
    const place = placeOf(hosting, edit.name)
    return place?.account != null && place.delegated
  })

export interface CheckActions {
  hosting: DomainHosting[]
  hosted: boolean
  onEdit: (edits: RecordEdit[], title: string, note?: ReactNode) => void
  onSpread: (target: SpreadTarget) => void
}

const STATES: Record<RecordState, string> = { ok: '', missing: t`Fehlt`, wrong: t`Stimmt nicht`, advice: t`Empfehlung` }

const GRID = 'grid grid-cols-[52px_minmax(0,1fr)] gap-x-3'

function RecordItem({ record, title, actions }: { record: RecordCheck; title: string; actions: CheckActions }) {
  const admin = useAdmin()
  const [open, setOpen] = useState(false)
  const broken = record.state !== 'ok'
  const editable = admin && canEdit(actions.hosting, record)
  const single = record.live.length === 1 ? record.live[0] : undefined
  const tools = (
    <span className="flex items-center">
      <Tip text={t`Alle Nameserver vergleichen`}>
        <button
          type="button"
          aria-label={t`Nameserver für ${record.type} ${record.name} vergleichen`}
          onClick={() => actions.onSpread({ type: record.type, name: record.name })}
          className="inline-flex size-7 items-center justify-center rounded-md text-faint hover:bg-raise hover:text-ink"
        >
          <Globe size={14} />
        </button>
      </Tip>
      <CopyButton text={(broken && record.want) || record.live.join('\n')} label={t`Wert kopieren`} />
    </span>
  )
  if (!broken)
    return (
      <li className="flex items-start gap-3 border-t border-line py-1.5">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className={cx(GRID, 'min-w-0 flex-1 rounded-sm py-1 text-left font-mono text-xs leading-5')}
        >
          <span className="text-faint">{record.type}</span>
          <span className="min-w-0">
            <span className={cx('block text-soft', open ? 'break-all' : 'truncate')}>{record.name}</span>
            <span className={cx('block text-faint', open ? 'break-all whitespace-pre-wrap' : 'truncate')}>
              {record.live.join(open ? '\n' : ', ')}
            </span>
          </span>
        </button>
        {tools}
      </li>
    )
  return (
    <li className="flex items-start gap-3 border-t border-line py-1.5">
      <dl className={cx(GRID, 'min-w-0 flex-1 py-1 font-mono text-xs leading-5')}>
        <dt className="text-faint">{record.type}</dt>
        <dd className="break-all">{record.name}</dd>
        <dt className="font-sans text-faint">{t`Ist`}</dt>
        <dd>
          {record.live.length === 0 ? (
            <span className="font-sans text-soft">{t`Kein Eintrag`}</span>
          ) : (
            record.live.map((value) => (
              <span key={value} className="block">
                <Value text={value} tone="old" other={single && record.want ? record.want : undefined} />
              </span>
            ))
          )}
        </dd>
        {(record.want || record.edits.length > 0) && (
          <>
            <dt className="font-sans text-faint">{t`Soll`}</dt>
            <dd>
              {record.want ? (
                <Value text={record.want} tone="new" other={single} />
              ) : (
                <span className="font-sans text-soft">{t`Eintrag entfernen`}</span>
              )}
            </dd>
          </>
        )}
        <dd className="col-start-2 mt-2.5 mb-1 flex flex-wrap items-center gap-x-4 gap-y-2 font-sans text-sm">
          {record.pending !== null ? (
            <span className="text-soft" role="status">
              {t`${agoLong(record.pending)} gespeichert. Die Nameserver liefern noch den alten Stand, Relais fragt weiter nach.`}
            </span>
          ) : (
            <>
              {editable && (
                <Button
                  onClick={() => actions.onEdit(record.edits, record.state === 'missing' ? t`${title} eintragen` : t`${title} ändern`)}
                >
                  {record.live.length === 0 ? t`Eintragen` : t`Ändern`}
                </Button>
              )}
              <span className={record.state === 'advice' ? 'text-faint' : 'text-soft'}>{STATES[record.state]}</span>
            </>
          )}
        </dd>
      </dl>
      {tools}
    </li>
  )
}

function Setup({ check, domain, actions }: { check: DomainCheck; domain: string; actions: CheckActions }) {
  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState<'testing' | 'enforce'>('testing')
  const server = useServer()
  const replace = check.setup === 'dkim_replace'
  const sts = check.setup === 'mta_sts'
  const create = useSend(
    () =>
      sts
        ? send<{ edits: RecordEdit[] }>('POST', `domains/${domain}/mta-sts`, { mode })
        : send<{ edits: RecordEdit[] }>('POST', `domains/${domain}/dkim`, { replace }),
    ['domains', 'mailboxes'],
  )
  const label = sts
    ? check.records.length > 0
      ? t`Richtlinie ändern`
      : t`Einrichten`
    : replace
      ? t`Schlüssel ersetzen`
      : t`Schlüssel anlegen`
  const run = () =>
    create.mutate(undefined, {
      onSuccess: ({ edits }) => {
        setOpen(false)
        if (canEdit(actions.hosting, { edits }))
          actions.onEdit(
            edits,
            sts ? t`MTA-STS eintragen` : t`DKIM eintragen`,
            replace
              ? t`Den alten Eintrag lässt du noch ein paar Tage stehen. So bleiben Nachrichten prüfbar, die schon unterwegs sind.`
              : undefined,
          )
        else notify(t`In ${server.title} angelegt`, t`Trage jetzt die angezeigten Einträge bei deinem DNS-Anbieter ein.`)
      },
      onError: (problem) => {
        setOpen(false)
        complain(problem)
      },
    })
  return (
    <>
      <Button onClick={() => setOpen(true)}>{label}</Button>
      <Dialog open={open} onClose={() => setOpen(false)} title={sts ? t`MTA-STS für ${domain}` : t`${label} für ${domain}`}>
        {sts ? (
          <div className="grid gap-4">
            <p className="text-soft">{t`Mailcow veröffentlicht die Richtlinie unter mta-sts.${domain}. Relais zeigt dir danach die beiden DNS-Einträge, die dazu gehören. Ein Zertifikat für den Namen holt sich Mailcow von selbst.`}</p>
            <Segments
              label={t`Modus`}
              value={mode}
              onChange={setMode}
              options={[
                { value: 'testing', label: t`Testmodus` },
                { value: 'enforce', label: t`Erzwingen` },
              ]}
            />
            <p className="text-sm text-soft">
              {mode === 'testing'
                ? t`Andere Server melden Probleme, stellen aber trotzdem zu. Damit fängst du am besten an.`
                : t`Andere Server stellen nur noch verschlüsselt und mit gültigem Zertifikat zu. Klappt das nicht, kommt keine E-Mail an.`}
            </p>
          </div>
        ) : (
          <p className="text-soft">
            {replace
              ? t`Mailcow signiert danach sofort mit einem neuen Schlüssel (2048 Bit) unter einem neuen Selektor. Bis der neue Eintrag im DNS steht, schlägt die DKIM-Prüfung fehl. Trage ihn deshalb direkt im Anschluss ein.`
              : t`${server.title} bekommt einen Schlüssel mit 2048 Bit und signiert ab dann jede Nachricht dieser Domain. Danach fehlt nur noch der passende DNS-Eintrag.`}
          </p>
        )}
        <div className="mt-6 flex justify-end gap-2">
          <Button look="quiet" onClick={() => setOpen(false)}>{t`Abbrechen`}</Button>
          <Button look="solid" busy={create.isPending} onClick={run}>
            {sts ? t`Richtlinie speichern` : label}
          </Button>
        </div>
      </Dialog>
    </>
  )
}

export function CheckRow({ check, domain, actions }: { check: DomainCheck; domain: string; actions: CheckActions }) {
  const admin = useAdmin()
  const info = checkInfo(check.id)
  const title = check.id === 'service' ? check.title : (info?.title ?? say(check.title))
  const server = useServer()
  return (
    <div className="grid grid-cols-1 gap-x-6 gap-y-1 border-b border-line py-4 md:grid-cols-[168px_minmax(0,1fr)]">
      <div className="flex items-baseline gap-2.5">
        <span className="relative top-px">
          <CheckMark state={check.state} />
        </span>
        <span>
          <span className="font-medium">{say(title)}</span>
          <span className="block text-xs text-faint">{info?.hint}</span>
        </span>
      </div>
      <div className="min-w-0 max-md:pl-[22px]">
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
          <div className="min-w-0 flex-1 basis-72">
            <p className={cx(check.state === 'info' && 'text-soft')}>{say(check.summary)}</p>
            {check.notes.length > 0 && (
              <ul className="mt-1 text-sm text-soft">
                {check.notes.map((note) => (
                  <li key={say(note)}>{say(note)}</li>
                ))}
              </ul>
            )}
          </div>
          {admin &&
            actions.hosted &&
            check.setup &&
            (check.setup !== 'dkim_replace' || server.can('dkim_replace')) &&
            (check.setup !== 'mta_sts' || server.can('mta_sts')) && <Setup check={check} domain={domain} actions={actions} />}
        </div>
        {check.records.length > 0 && (
          <ul className="mt-3 -mb-2">
            {check.records.map((record) => (
              <RecordItem key={`${record.type} ${record.name}`} record={record} title={say(title)} actions={actions} />
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
