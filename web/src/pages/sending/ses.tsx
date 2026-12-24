import { t } from '../../lib/i18n.ts'
import { Snippet } from '../settings/form.tsx'

const allow = (actions: string[], resource = '*') => ({ Effect: 'Allow', Action: actions, Resource: resource })

const READ = [
  'ses:GetAccount',
  'ses:GetSendStatistics',
  'ses:ListEmailIdentities',
  'ses:GetEmailIdentity',
  'ses:ListConfigurationSets',
  'ses:GetConfigurationSetEventDestinations',
  'ses:ListSuppressedDestinations',
  'ses:PutSuppressedDestination',
  'ses:DeleteSuppressedDestination',
  'cloudwatch:GetMetricData',
]
const WRITE = ['ses:CreateEmailIdentity', 'ses:PutEmailIdentityMailFromAttributes', 'ses:SendRawEmail']
const QUEUE = ['sqs:ReceiveMessage', 'sqs:DeleteMessage']

const policyOf = (queue: boolean) =>
  JSON.stringify(
    {
      Version: '2012-10-17',
      Statement: [allow(READ), allow(WRITE), ...(queue ? [allow(QUEUE, 'arn:aws:sqs:REGION:KONTO:WARTESCHLANGE')] : [])],
    },
    null,
    2,
  )

export function SesRights({ queue }: { queue: boolean }) {
  return (
    <details className="group text-sm">
      <summary className="w-fit cursor-pointer font-medium select-none">{t`Rechte für den IAM-Benutzer`}</summary>
      <p className="mt-2 mb-3 text-soft">{t`Gib ihm nur diese Richtlinie. Den zweiten Abschnitt brauchst du, um Domains aus Relais heraus in SES anzulegen und den Zugang als Versandweg zu benutzen.`}</p>
      <Snippet text={policyOf(queue)} />
    </details>
  )
}
