import './frame.ts'
import { createMemoryHistory } from '@tanstack/react-router'
import { PAGES } from '../../web/src/app/nav.ts'
import { router } from '../../web/src/router.tsx'
import { start } from '../../web/src/start.tsx'

const HOME = 'uebersicht'
const nameOf = (path: string) => path.slice(1) || HOME

function pathOf(hash: string): string {
  const name = hash.replace(/^#/, '')
  return PAGES.some((page) => page.to === `/${name.split('/')[0]}`) ? `/${name}` : '/'
}

export function begin() {
  const history = createMemoryHistory({ initialEntries: [pathOf(location.hash)] })
  history.subscribe(() => {
    const name = nameOf(history.location.pathname)
    if (location.hash !== `#${name}` && !(location.hash === '' && name === HOME)) location.hash = name
  })
  addEventListener('hashchange', () => {
    const path = pathOf(location.hash)
    if (path !== history.location.pathname) void router.navigate({ to: path })
  })
  start(history)
}
