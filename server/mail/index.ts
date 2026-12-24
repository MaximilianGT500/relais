import type { SettingsStore } from '../settings.ts'
import { MailcowClient } from './mailcow.ts'
import { StalwartClient } from './stalwart.ts'
import type { MailServer } from './types.ts'

export function openMailServer(settings: SettingsStore): MailServer {
  return settings.get('general').server === 'stalwart'
    ? new StalwartClient(settings.get('stalwart'))
    : new MailcowClient(settings.get('mailcow'))
}

export const SERVER_SNAPSHOTS = [
  'aliases',
  'bans',
  'containers',
  'domains',
  'host',
  'mailboxes',
  'quarantine',
  'queue',
  'routes',
  'server.hostname',
  'server.policy',
  'server.writable',
]
