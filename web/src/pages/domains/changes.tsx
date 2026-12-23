import { useQuery } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import type { EditPreview } from '@shared/dns.ts'
import type { RecordEdit } from '@shared/records.ts'
import type { DomainCheck, RecordCheck, RecordState } from '@shared/types.ts'
import { ApiError, send, useSend } from '../../lib/api.ts'
import { plural } from '../../lib/format.ts'
import { Button, Checkbox, Spinner } from '../../ui/controls.tsx'
import { CheckMark } from '../../ui/marks.tsx'
import { Dialog, notify } from '../../ui/overlay.tsx'
import { checkInfo } from './checks.tsx'
import { ChangeItem } from './diff.tsx'

const TOUCHES = ['domains', 'dns/zone', 'badges', 'ses', 'routes']

export function Preview({
  edits,
  onDone,
  onBack,
  note,
}: {
  edits: RecordEdit[]
  onDone: () => void
  onBack: () => void
  note?: ReactNode
}) {
  const [fresh, setFresh] = useState<EditPreview[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const loaded = useQuery({
    queryKey: ['dns/preview', edits],
    queryFn: () => send<{ previews: EditPreview[] }>('POST', 'dns/preview', { edits }),
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  })
  const previews = fresh ?? loaded.data?.previews ?? null
  const changes = previews?.flatMap((preview) => preview.changes) ?? []
  const apply = useSend((shown: EditPreview[]) => {
    const expect = Object.fromEntries(
      shown.flatMap((preview) => preview.changes).map((change) => [`${change.type} ${change.name}`, change.before]),
    )
    return send<{ changes: number }>('POST', 'dns/apply', { edits, expect })
  }, TOUCHES)

  const run = () => {
    if (!previews) return
    setError(null)
    apply.mutate(previews, {
      onSuccess: (result) => {
        const places = [...new Set(previews.filter((preview) => preview.changes.length > 0).map((preview) => preview.account.name))]
        notify(
          `${plural(result.changes, 'Eintrag', 'Einträge')} gespeichert`,
          `Bei ${places.join(' und ')}. Den alten Stand findest du im Verlauf.`,
        )
        onDone()
      },
      onError: (problem) => {
        const body = problem instanceof ApiError ? (problem.body as { previews?: EditPreview[] } | null) : null
        if (body?.previews) setFresh(body.previews)
        setError(problem.message)
      },
    })
  }

  if (loaded.isPending)
    return (
      <p className="flex items-center gap-3 py-6 text-sm text-faint" role="status">
        <Spinner />
        Vergleiche mit der Zone beim Anbieter
      </p>
    )
  if (!previews)
    return (
      <>
        <p role="alert" className="text-sm text-fail">
          {loaded.error?.message}
        </p>
        <div className="mt-6 flex justify-end gap-2">
          <Button look="quiet" onClick={onBack}>
            Zurück
          </Button>
          <Button onClick={() => void loaded.refetch()} busy={loaded.isFetching}>
            Erneut laden
          </Button>
        </div>
      </>
    )
  const names = [...new Set(previews.filter((preview) => preview.changes.length > 0).map((preview) => preview.account.name))]
  return (
    <>
      {changes.length === 0 ? (
        <p className="text-soft">
          In der Zone steht schon alles so. Bis alle Nameserver den neuen Stand liefern, kann es ein paar Minuten dauern.
        </p>
      ) : (
        <div className="grid gap-6">
          {previews
            .filter((preview) => preview.changes.length > 0)
            .map((preview) => (
              <section key={`${preview.account.id} ${preview.zone}`}>
                <h3 className="mb-2 text-sm text-faint">
                  Zone {preview.zone} bei {preview.account.name}
                </h3>
                {!preview.delegated && (
                  <p className="mb-3 flex items-start gap-2 text-sm text-wait">
                    <CheckMark state="warn" className="mt-1" />
                    Diese Domain nutzt andere Nameserver. Die Änderung wirkt erst, wenn sie zu {preview.account.name} umgezogen ist.
                  </p>
                )}
                <ul className="border-b border-line">
                  {preview.changes.map((change) => (
                    <ChangeItem key={`${change.type} ${change.name}`} change={change} />
                  ))}
                </ul>
              </section>
            ))}
        </div>
      )}
      {note && changes.length > 0 && <div className="mt-4 text-sm text-soft">{note}</div>}
      {error && (
        <p role="alert" className="mt-4 text-sm text-fail">
          {error}
        </p>
      )}
      <div className="mt-6 flex justify-end gap-2">
        <Button look="quiet" onClick={onBack}>
          {changes.length === 0 ? 'Schließen' : 'Zurück'}
        </Button>
        {changes.length > 0 && (
          <Button look="solid" busy={apply.isPending} onClick={run}>
            Bei {names.join(' und ')} speichern
          </Button>
        )}
      </div>
    </>
  )
}

export function ChangeDialog({
  edits,
  title,
  note,
  onClose,
}: {
  edits: RecordEdit[] | null
  title: string
  note?: ReactNode
  onClose: () => void
}) {
  return (
    <Dialog open={edits !== null} onClose={onClose} title={title} width="max-w-2xl">
      {edits && <Preview edits={edits} onDone={onClose} onBack={onClose} note={note} />}
    </Dialog>
  )
}

export interface Repair {
  check: DomainCheck
  record: RecordCheck
}

const WHY: Record<RecordState, string> = { ok: '', missing: 'fehlt', wrong: 'stimmt nicht', advice: 'Empfehlung' }
const keyOf = ({ check, record }: Repair) => `${check.id} ${record.type} ${record.name}`

function RepairForm({ repairs, elsewhere, onClose }: { repairs: Repair[]; elsewhere: string[]; onClose: () => void }) {
  const [chosen, setChosen] = useState(() => new Set(repairs.filter(({ record }) => record.state !== 'advice').map(keyOf)))
  const [edits, setEdits] = useState<RecordEdit[] | null>(null)
  if (edits) return <Preview edits={edits} onDone={onClose} onBack={() => setEdits(null)} />
  const picked = repairs.filter((repair) => chosen.has(keyOf(repair)))
  return (
    <>
      <ul className="border-b border-line">
        {repairs.map((repair) => {
          const key = keyOf(repair)
          const { check, record } = repair
          const title = checkInfo(check.id)?.title ?? check.title
          return (
            <li key={key} className="border-t border-line">
              <label className="grid cursor-pointer grid-cols-[16px_minmax(0,1fr)] gap-x-3 py-3">
                <span className="mt-0.5">
                  <Checkbox
                    label={`${title}, ${record.name}`}
                    checked={chosen.has(key)}
                    onChange={(next) => {
                      const set = new Set(chosen)
                      if (next) set.add(key)
                      else set.delete(key)
                      setChosen(set)
                    }}
                  />
                </span>
                <span className="min-w-0">
                  <span className="flex flex-wrap items-baseline gap-x-3 text-sm">
                    <span className="font-medium">{title}</span>
                    <span className={record.state === 'advice' ? 'text-faint' : 'text-soft'}>{WHY[record.state]}</span>
                  </span>
                  <span className="mt-0.5 block font-mono text-xs leading-5 break-all text-faint">
                    {record.type} {record.name}
                  </span>
                  <span className="block truncate font-mono text-xs leading-5 text-soft">{record.want ?? 'Alten Eintrag entfernen'}</span>
                </span>
              </label>
            </li>
          )
        })}
      </ul>
      {elsewhere.length > 0 && (
        <p className="mt-4 text-sm text-soft">
          Diese Einträge liegen bei einem Anbieter, der nicht verbunden ist: {elsewhere.join(', ')}. Trage sie dort selbst ein.
        </p>
      )}
      <div className="mt-6 flex justify-end gap-2">
        <Button look="quiet" onClick={onClose}>
          Abbrechen
        </Button>
        <Button look="solid" disabled={picked.length === 0} onClick={() => setEdits(picked.flatMap(({ record }) => record.edits))}>
          Änderungen ansehen
        </Button>
      </div>
    </>
  )
}

export function RepairDialog({
  open,
  repairs,
  elsewhere,
  onClose,
}: {
  open: boolean
  repairs: Repair[]
  elsewhere: string[]
  onClose: () => void
}) {
  return (
    <Dialog open={open} onClose={onClose} title="Einträge korrigieren" width="max-w-2xl">
      {open && <RepairForm repairs={repairs} elsewhere={elsewhere} onClose={onClose} />}
    </Dialog>
  )
}
