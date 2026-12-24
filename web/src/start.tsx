import { QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { SessionGate } from './app/session.tsx'
import { queries } from './lib/api.ts'
import { router } from './router.tsx'
import { TipProvider } from './ui/controls.tsx'
import { Toasts } from './ui/overlay.tsx'

export function start(history?: Parameters<typeof RouterProvider>[0]['history']) {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <QueryClientProvider client={queries}>
        <TipProvider delay={300}>
          <Toasts>
            <SessionGate>
              <RouterProvider router={router} {...(history ? { history } : {})} />
            </SessionGate>
          </Toasts>
        </TipProvider>
      </QueryClientProvider>
    </StrictMode>,
  )
}
