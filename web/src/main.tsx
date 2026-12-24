import type { SessionInfo } from '@shared/types.ts'
import './app.css'
import { get, queries } from './lib/api.ts'
import { preferred, speak } from './lib/i18n.ts'

const session = await get<SessionInfo>('session').catch(() => null)
if (session) queries.setQueryData(['session', {}], session)
await speak(preferred(session?.user?.language, session?.language ?? 'de'))

const { start } = await import('./start.tsx')
start()
