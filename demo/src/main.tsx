import './clock.ts'
import './feed.ts'
import './frame.ts'
import './demo.css'
import { QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { PAGES } from '../../web/src/app/nav.ts'
import { SessionGate } from '../../web/src/app/session.tsx'
import { queries, useTransport } from '../../web/src/lib/api.ts'
import { router } from '../../web/src/router.tsx'
import { TipProvider } from '../../web/src/ui/controls.tsx'
import { Toasts } from '../../web/src/ui/overlay.tsx'
import { replay } from './replay.ts'

const HOME = 'uebersicht'
const pathOf = (hash: string) => {
  const name = hash.replace(/^#/, '')
  return PAGES.some((page) => page.to === `/${name}`) ? `/${name}` : '/'
}
const nameOf = (path: string) => path.slice(1) || HOME

useTransport(replay)

const history = createMemoryHistory({ initialEntries: [pathOf(location.hash)] })

history.subscribe(() => {
  const name = nameOf(history.location.pathname)
  if (location.hash !== `#${name}` && !(location.hash === '' && name === HOME)) location.hash = name
})
addEventListener('hashchange', () => {
  const path = pathOf(location.hash)
  if (path !== history.location.pathname) void router.navigate({ to: path })
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queries}>
      <TipProvider delay={300}>
        <Toasts>
          <SessionGate>
            <RouterProvider router={router} history={history} />
          </SessionGate>
        </Toasts>
      </TipProvider>
    </QueryClientProvider>
  </StrictMode>,
)
