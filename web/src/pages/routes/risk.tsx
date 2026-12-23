import { useGo } from '../../lib/search.ts'
import { ApiError } from '../../lib/api.ts'
import { Button } from '../../ui/controls.tsx'
import { Dialog } from '../../ui/overlay.tsx'

export interface Risk {
  message: string
  domain: string
  known: boolean
}

export function riskOf(problem: Error): Risk | null {
  if (!(problem instanceof ApiError) || problem.status !== 409) return null
  const body = problem.body as { risk?: { domain: string; known: boolean } } | null
  return body?.risk ? { message: problem.message, ...body.risk } : null
}

export function RiskDialog({ risk, onForce, onClose }: { risk: Risk | null; onForce: () => void; onClose: () => void }) {
  const go = useGo()
  return (
    <Dialog open={risk !== null} onClose={onClose} title="Diese E-Mails würden abgelehnt">
      {risk && (
        <>
          <p className="text-soft">
            {risk.message}{' '}
            {risk.known
              ? 'Meistens fehlen noch die DNS-Einträge, die SES zur Bestätigung braucht.'
              : 'Lege die Domain zuerst in SES an, danach kannst du den Versandweg umstellen.'}
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-end gap-2">
            <Button
              look="danger"
              className="mr-auto"
              onClick={() => {
                onClose()
                onForce()
              }}
            >
              Trotzdem umstellen
            </Button>
            <Button look="quiet" onClick={onClose}>
              Abbrechen
            </Button>
            <Button
              look="solid"
              onClick={() => (risk.known ? go('/domains', { domain: risk.domain }) : go('/ses', { view: 'add', domain: risk.domain }))}
            >
              {risk.known ? 'Einträge ansehen' : 'In SES anlegen'}
            </Button>
          </div>
        </>
      )}
    </Dialog>
  )
}
