import type { ServiceType } from '../../shared/services.ts'
import { brevo } from './brevo.ts'
import type { ServiceConfig, ServiceDriver } from './driver.ts'
import { mailersend } from './mailersend.ts'
import { mailgun } from './mailgun.ts'
import { mailjet } from './mailjet.ts'
import { postmark } from './postmark.ts'
import { resend } from './resend.ts'
import { scaleway } from './scaleway.ts'
import { sendgrid } from './sendgrid.ts'
import { ses } from './ses.ts'
import { smtp2go } from './smtp2go.ts'
import { sparkpost } from './sparkpost.ts'

const DRIVERS: Record<ServiceType, (config: ServiceConfig, endpoint?: string) => ServiceDriver> = {
  ses,
  brevo,
  scaleway,
  mailgun,
  mailjet,
  postmark,
  sendgrid,
  resend,
  smtp2go,
  mailersend,
  sparkpost,
}

export const openDriver = (type: ServiceType, config: ServiceConfig): ServiceDriver => DRIVERS[type](config, config.endpoint || undefined)
