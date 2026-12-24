import './clock.ts'
import './feed.ts'
import './demo.css'
import { isLanguage } from '@shared/speech.ts'
import { useTransport } from '../../web/src/lib/api.ts'
import { preferred, remember, speak } from '../../web/src/lib/i18n.ts'
import { replay } from './replay.ts'

async function open() {
  const asked = new URLSearchParams(location.search).get('lang')
  if (isLanguage(asked)) {
    remember(asked)
    history.replaceState(null, '', `${location.pathname}${location.hash}`)
  }
  await speak(isLanguage(asked) ? asked : preferred(null, 'de'))
  useTransport(replay)
  const { begin } = await import('./begin.ts')
  begin()
}

void open()
