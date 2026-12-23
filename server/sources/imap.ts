import { ImapFlow } from 'imapflow'
import PostalMime, { type Attachment, type Email } from 'postal-mime'
import { parseDeliveryStatus, parseFeedback, readReports, type ParsedReport, type ReturnedMail } from '../parsers/reports.ts'

export interface ImapAccess {
  host: string
  port: number
  secure: boolean
  user: string
  password: string
  insecure: boolean
}

export interface IntakeResult {
  reports: ParsedReport[]
  returned: ReturnedMail[]
}

const REPORT_FILE = /\.(xml|xml\.gz|gz|zip|json|json\.gz)$/i
const REPORT_TYPE = /^(application\/(gzip|x-gzip|zip|x-zip-compressed|xml|tlsrpt\+gzip|tlsrpt\+json|json)|text\/xml)$/i

function bytesOf(attachment: Attachment): Uint8Array {
  const { content } = attachment
  if (typeof content === 'string') return new TextEncoder().encode(content)
  return content instanceof Uint8Array ? content : new Uint8Array(content)
}

const textOf = (attachment: Attachment | undefined) => (attachment ? new TextDecoder().decode(bytesOf(attachment)) : '')

export function openImap(access: ImapAccess): ImapFlow {
  const client = new ImapFlow({
    host: access.host,
    port: access.port,
    secure: access.secure,
    ...(access.secure ? {} : { doSTARTTLS: true }),
    auth: { user: access.user, pass: access.password },
    logger: false,
    connectionTimeout: 15_000,
    ...(access.insecure ? { tls: { rejectUnauthorized: false } } : {}),
  })
  client.on('error', () => {})
  return client
}

export function parseMail(source: Uint8Array | string): Promise<Email> {
  return PostalMime.parse(source, { forceRfc822Attachments: true, attachmentEncoding: 'arraybuffer' })
}

export async function readIntake(source: Uint8Array | string): Promise<IntakeResult> {
  const mail = await parseMail(source)
  const find = (...types: string[]) => mail.attachments.find((attachment) => types.includes(attachment.mimeType.toLowerCase()))
  const original = textOf(find('message/rfc822', 'text/rfc822-headers', 'message/global', 'message/global-headers'))
  const status = find('message/delivery-status', 'message/global-delivery-status')
  if (status) return { reports: [], returned: parseDeliveryStatus(textOf(status), original) }
  const feedback = find('message/feedback-report')
  if (feedback) return { reports: [], returned: parseFeedback(textOf(feedback), original) }
  const reports: ParsedReport[] = []
  for (const attachment of mail.attachments) {
    if (!REPORT_FILE.test(attachment.filename ?? '') && !REPORT_TYPE.test(attachment.mimeType)) continue
    try {
      reports.push(...readReports(attachment.filename ?? 'report', bytesOf(attachment)))
    } catch {
      continue
    }
  }
  return { reports, returned: [] }
}
