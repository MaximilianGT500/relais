import { QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './app.css'
import { SessionGate } from './app/session.tsx'
import { queries } from './lib/api.ts'
import { router } from './router.tsx'
import { TipProvider } from './ui/controls.tsx'
import { Toasts } from './ui/overlay.tsx'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queries}>
      <TipProvider delay={300}>
        <Toasts>
          <SessionGate>
            <RouterProvider router={router} />
          </SessionGate>
        </Toasts>
      </TipProvider>
    </QueryClientProvider>
  </StrictMode>,
)
