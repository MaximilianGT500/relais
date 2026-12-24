import { ACTIONS } from '@shared/status.ts'
import type { ScanDetail } from '@shared/types.ts'
import type { RspamdOverview } from '@shared/views.ts'
import { useApi } from '../lib/api.ts'
import { bytes, moment, span } from '../lib/format.ts'
import { say, t } from '../lib/i18n.ts'
import { useFilters } from '../lib/search.ts'
import { Button } from '../ui/controls.tsx'
import { Facts, Loaded } from '../ui/layout.tsx'
import { Drawer } from '../ui/overlay.tsx'
import { Block, ScoreRuler, SymbolList, actionTitle, scoreText } from './parts.tsx'

export function ScanDrawer({ id, onClose }: { id: string | undefined; onClose: () => void }) {
  return (
    <Drawer open={Boolean(id)} onClose={onClose} title={t`Rspamd-Prüfung`}>
      {id && <Content key={id} id={id} />}
    </Drawer>
  )
}

function Content({ id }: { id: string }) {
  const query = useApi<ScanDetail>(`scans/${id}`)
  const rspamd = useApi<RspamdOverview>('rspamd', { range: '24h' })
  const [, setFilters] = useFilters()
  const limits = (rspamd.data?.stat?.data.thresholds ?? []).map((entry) => ({
    value: entry.value,
    label: entry.action === 'reject' ? t`Abweisen` : entry.action === 'add header' ? t`Spam` : t`Greylisting`,
  }))
  return (
    <Loaded query={query}>
      {(scan) => (
        <>
          <div className="py-7">
            <h2 className="text-xl font-medium tracking-[-0.015em] break-words">{scan.subject ?? t`Ohne Betreff`}</h2>
            <p className="mt-2 break-words text-soft">{t`${scan.sender ?? t`Leerer Absender`} an ${scan.rcpt ?? t`unbekannt`}`}</p>
            {scan.message && (
              <Button
                className="mt-4"
                onClick={() => setFilters({ m: String(scan.message), s: '' })}
              >{t`Weg der Nachricht ansehen`}</Button>
            )}
          </div>
          <Block title={say(actionTitle(scan.action))} actions={<span className="num text-lg font-medium">{scoreText(scan.score)}</span>}>
            <p className="-mt-2 mb-4 text-soft">{say(ACTIONS[scan.action]?.hint)}.</p>
            <ScoreRuler score={scan.score} limits={limits.length > 0 ? limits : [{ value: scan.required ?? 15, label: t`Abweisen` }]} />
            <SymbolList symbols={scan.symbols} />
          </Block>
          <Block title={t`Details`}>
            <Facts
              items={[
                [t`Zeit`, moment(scan.at)],
                ['IP', scan.ip ?? '–'],
                ...(scan.user ? ([[t`Postfach`, scan.user]] as [string, string][]) : []),
                [t`Größe`, bytes(scan.size)],
                [t`Prüfdauer`, scan.duration === null ? '–' : span(scan.duration * 1000)],
                ...(scan.messageId ? ([[t`Message-ID`, scan.messageId]] as [string, string][]) : []),
              ]}
            />
          </Block>
        </>
      )}
    </Loaded>
  )
}
