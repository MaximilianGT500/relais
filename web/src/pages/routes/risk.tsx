import { useGo } from '../../lib/search.ts'
import { ApiError } from '../../lib/api.ts'
import { t } from '../../lib/i18n.ts'
import { Button } from '../../ui/controls.tsx'
import { Dialog } from '../../ui/overlay.tsx'

export interface Risk {
  message: string
  domain: string
  known: boolean
  service: number
}

export function riskOf(problem: Error): Risk | null {
  if (!(problem instanceof ApiError) || problem.status !== 409) return null
  const body = problem.body as { risk?: Omit<Risk, 'message'> } | null
  return body?.risk ? { message: problem.message, ...body.risk } : null
}

export function RiskDialog({ risk, onForce, onClose }: { risk: Risk | null; onForce: () => void; onClose: () => void }) {
  const go = useGo()
  return (
    <Dialog open={risk !== null} onClose={onClose} title={t`Diese E-Mails würden abgelehnt`}>
      {risk && (
        <>
          <p className="text-soft">
            {risk.message}{' '}
            {risk.known
              ? t`Meistens fehlen noch die DNS-Einträge, die der Dienst zur Bestätigung braucht.`
              : t`Lege die Domain zuerst dort an, danach kannst du den Versandweg umstellen.`}
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-end gap-2">
            <Button
              look="danger"
              className="mr-auto"
              onClick={() => {
                onClose()
                onForce()
              }}
            >{t`Trotzdem umstellen`}</Button>
            <Button look="quiet" onClick={onClose}>{t`Abbrechen`}</Button>
            <Button
              look="solid"
              onClick={() =>
                risk.known ? go('/domains', { domain: risk.domain }) : go(`/versand/${risk.service}`, { view: 'add', domain: risk.domain })
              }
            >
              {risk.known ? t`Einträge ansehen` : t`Domain anlegen`}
            </Button>
          </div>
        </>
      )}
    </Dialog>
  )
}
