import { RefreshCw } from 'lucide-react'
import type { SpreadAnswer } from '@shared/dns.ts'
import { useApi } from '../../lib/api.ts'
import { say, t } from '../../lib/i18n.ts'
import { Button } from '../../ui/controls.tsx'
import { cx } from '../../ui/cx.ts'
import { Loaded } from '../../ui/layout.tsx'
import { CheckMark } from '../../ui/marks.tsx'
import { Dialog } from '../../ui/overlay.tsx'

export interface SpreadTarget {
  type: string
  name: string
}

const GROUPS: { kind: SpreadAnswer['kind']; title: string }[] = [
  { kind: 'authority', title: t`Zuständige Nameserver` },
  { kind: 'public', title: t`Öffentliche Resolver` },
]

const same = (a: string[] | null, b: string[] | null) => a !== null && b !== null && a.join('\n') === b.join('\n')

function Answers({ answers }: { answers: SpreadAnswer[] }) {
  const truth = answers.find((answer) => answer.kind === 'authority' && answer.values !== null)?.values ?? null
  const late = answers.filter((answer) => answer.values !== null && truth !== null && !same(answer.values, truth)).length
  return (
    <>
      <p className="mb-5 text-soft">
        {truth === null
          ? t`Keiner der zuständigen Nameserver hat geantwortet.`
          : late === 0
            ? t`Alle Server, die geantwortet haben, liefern dasselbe.`
            : t`Einige Server liefern noch einen anderen Stand. Das legt sich, sobald ihre zwischengespeicherte Antwort abläuft.`}
      </p>
      {GROUPS.map(({ kind, title }) => (
        <section key={kind} className="mb-6 last:mb-0">
          <h3 className="mb-2 text-sm text-faint">{title}</h3>
          <ul className="border-b border-line">
            {answers
              .filter((answer) => answer.kind === kind)
              .map((answer) => {
                const state = answer.error ? 'unknown' : truth === null || same(answer.values, truth) ? 'ok' : 'warn'
                return (
                  <li
                    key={answer.server}
                    className="grid grid-cols-[12px_minmax(0,1fr)] gap-x-3 gap-y-1 border-t border-line py-2.5 text-sm sm:grid-cols-[12px_190px_minmax(0,1fr)]"
                  >
                    <CheckMark state={state} className="mt-1" />
                    <span className="min-w-0">
                      <span className="block truncate">{answer.title}</span>
                      {answer.server !== answer.title && <span className="num block truncate text-xs text-faint">{answer.server}</span>}
                    </span>
                    <span
                      className={cx(
                        'min-w-0 font-mono text-xs leading-5 break-all max-sm:col-start-2',
                        state === 'warn' ? 'text-ink' : 'text-soft',
                      )}
                    >
                      {answer.error ? (
                        <span className="font-sans text-sm text-faint">{say(answer.error)}</span>
                      ) : answer.values!.length === 0 ? (
                        <span className="font-sans text-sm text-faint">{t`Kein Eintrag`}</span>
                      ) : (
                        answer.values!.map((value) => (
                          <span key={value} className="block">
                            {value}
                          </span>
                        ))
                      )}
                    </span>
                  </li>
                )
              })}
          </ul>
        </section>
      ))}
    </>
  )
}

function Spread({ target }: { target: SpreadTarget }) {
  const spread = useApi<{ answers: SpreadAnswer[] }>('dns/spread', { ...target }, { every: 600_000 })
  return (
    <>
      <p className="-mt-3 mb-4 font-mono text-xs break-all text-faint">
        {target.type} {target.name}
      </p>
      <Loaded query={spread}>{(data) => <Answers answers={data.answers} />}</Loaded>
      <div className="mt-6 flex justify-end">
        <Button
          icon={<RefreshCw size={13} />}
          busy={spread.isFetching}
          onClick={() => void spread.refetch()}
        >{t`Noch einmal fragen`}</Button>
      </div>
    </>
  )
}

export function SpreadDialog({ target, onClose }: { target: SpreadTarget | null; onClose: () => void }) {
  return (
    <Dialog open={target !== null} onClose={onClose} title={t`Was die Nameserver antworten`} width="max-w-2xl">
      {target && <Spread key={`${target.type} ${target.name}`} target={target} />}
    </Dialog>
  )
}
