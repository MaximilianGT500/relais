import { Plus } from 'lucide-react'
import { useState } from 'react'
import { DNS_PROVIDERS, type DnsAccount } from '@shared/dns.ts'
import { send, useApi, useSend } from '../../lib/api.ts'
import { ago, plural } from '../../lib/format.ts'
import { Button } from '../../ui/controls.tsx'
import { Empty, Loaded } from '../../ui/layout.tsx'
import { CheckMark } from '../../ui/marks.tsx'
import { Confirm, complain, notify } from '../../ui/overlay.tsx'
import { ConnectDialog, type Connecting } from '../domains/connect.tsx'

function Account({ account, onEdit }: { account: DnsAccount; onEdit: () => void }) {
  const remove = useSend(() => send('DELETE', `dns/accounts/${account.id}`), ['dns/accounts', 'domains'])
  const { title } = DNS_PROVIDERS[account.provider]
  const healthy = account.lastError === null
  return (
    <li className="grid items-start gap-x-6 gap-y-2 border-b border-line py-4 sm:grid-cols-[minmax(0,1fr)_auto]">
      <div className="flex min-w-0 items-start gap-2.5">
        <CheckMark state={healthy ? 'ok' : 'fail'} className="mt-1.5" />
        <div className="min-w-0">
          <p className="font-medium">
            {account.name}
            {account.name !== title && <span className="ml-2 text-sm font-normal text-faint">{title}</span>}
          </p>
          <p className="text-sm break-words text-soft">
            {account.zones.length === 0
              ? 'Keine Zone gefunden, die zu deinen Domains gehört'
              : `${plural(account.zones.length, 'Zone', 'Zonen')}: ${account.zones.slice(0, 12).join(', ')}${account.zones.length > 12 ? ' und weitere' : ''}`}
          </p>
          {healthy ? (
            <p className="text-sm text-faint">{account.lastOkAt ? `Zuletzt erreicht ${ago(account.lastOkAt)}` : 'Noch nicht abgerufen'}</p>
          ) : (
            <p className="text-sm text-fail">{account.lastError}</p>
          )}
        </div>
      </div>
      <div className="flex items-center gap-1 max-sm:pl-[10px] sm:-mr-3">
        <Button look="quiet" onClick={onEdit}>
          Bearbeiten
        </Button>
        <Confirm
          trigger={
            <Button look="quiet" busy={remove.isPending}>
              Trennen
            </Button>
          }
          title={`${account.name} trennen?`}
          text="Relais löscht die gespeicherten Zugangsdaten. An deinen DNS-Einträgen ändert sich nichts. Den Token löschst du am besten auch beim Anbieter."
          action="Trennen"
          onConfirm={() => remove.mutateAsync(undefined).then(() => notify('Verbindung getrennt', account.name), complain)}
        />
      </div>
    </li>
  )
}

export function DnsPanel() {
  const [target, setTarget] = useState<Connecting | null>(null)
  const accounts = useApi<{ accounts: DnsAccount[] }>('dns/accounts')
  return (
    <section className="max-w-3xl">
      <h2 className="text-lg font-medium">DNS-Anbieter</h2>
      <p className="mt-1 max-w-prose text-soft">
        Mit einem verbundenen Anbieter siehst du die ganze Zone deiner Domains, kannst Einträge ändern und fehlende mit einem Klick
        eintragen. Relais zeigt dir jede Änderung, bevor sie gespeichert wird.
      </p>
      <div className="mt-7">
        <Loaded query={accounts}>
          {(data) =>
            data.accounts.length === 0 ? (
              <Empty title="Noch kein Anbieter verbunden">
                Unterstützt werden{' '}
                {Object.values(DNS_PROVIDERS)
                  .map((entry) => entry.title)
                  .toSorted((a, b) => a.localeCompare(b, 'de'))
                  .join(', ')}
                .
              </Empty>
            ) : (
              <ul className="border-t border-line">
                {data.accounts.map((account) => (
                  <Account key={account.id} account={account} onEdit={() => setTarget({ account })} />
                ))}
              </ul>
            )
          }
        </Loaded>
        <Button className="mt-5" icon={<Plus size={14} />} onClick={() => setTarget({ provider: null })}>
          Anbieter verbinden
        </Button>
        <p className="mt-6 max-w-prose text-sm text-faint">
          Die Zugangsdaten liegen verschlüsselt in der Datenbank von Relais und werden nirgends wieder angezeigt.
        </p>
      </div>
      <ConnectDialog target={target} onClose={() => setTarget(null)} />
    </section>
  )
}
