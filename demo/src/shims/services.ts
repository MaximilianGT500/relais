import type { ServiceType } from '@shared/services.ts'
import { brevo } from '../../../server/services/brevo.ts'
import type { ServiceConfig, ServiceDriver } from '../../../server/services/driver.ts'
import { scaleway } from '../../../server/services/scaleway.ts'
import { ses } from '../../../server/services/ses.ts'
import { InputError, OFFLINE } from './http.ts'

const DRIVERS: Partial<Record<ServiceType, (config: ServiceConfig, endpoint?: string) => ServiceDriver>> = { ses, brevo, scaleway }

export function openDriver(type: ServiceType, config: ServiceConfig): ServiceDriver {
  const open = config.endpoint ? DRIVERS[type] : undefined
  if (open) return open(config, config.endpoint)
  return { account: () => Promise.reject(new InputError(OFFLINE)) }
}
