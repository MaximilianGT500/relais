import { AlertDialog } from '@base-ui/react/alert-dialog'
import { Dialog as BaseDialog } from '@base-ui/react/dialog'
import { Toast as BaseToast } from '@base-ui/react/toast'
import { X } from 'lucide-react'
import { useRef, useState, type ReactElement, type ReactNode } from 'react'
import { t } from '../lib/i18n.ts'
import { Button } from './controls.tsx'
import { cx } from './cx.ts'

const BACKDROP = 'fixed inset-0 z-40 bg-black/70 transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0'

export function Drawer({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: ReactNode }) {
  const body = useRef<HTMLDivElement>(null)
  return (
    <BaseDialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <BaseDialog.Portal>
        <BaseDialog.Backdrop className={BACKDROP} />
        <BaseDialog.Popup
          initialFocus={body}
          data-sheet="drawer"
          className="fixed inset-y-0 right-0 z-50 flex w-full max-w-[760px] flex-col border-l border-edge bg-black outline-hidden transition-transform duration-250 ease-out data-ending-style:translate-x-full data-starting-style:translate-x-full"
        >
          <div className="flex h-14 shrink-0 items-center gap-4 border-b border-line px-5 sm:px-8">
            <BaseDialog.Title className="mr-auto text-sm font-medium text-soft">{title}</BaseDialog.Title>
            <BaseDialog.Close render={<Button look="quiet" aria-label={t`Schließen`} icon={<X size={16} />} />} />
          </div>
          <div ref={body} tabIndex={-1} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-16 outline-hidden sm:px-8">
            {children}
          </div>
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  )
}

export function Dialog({
  open,
  onClose,
  title,
  children,
  width = 'max-w-lg',
}: {
  open: boolean
  onClose: () => void
  title: string
  children: ReactNode
  width?: string
}) {
  return (
    <BaseDialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <BaseDialog.Portal>
        <BaseDialog.Backdrop className={BACKDROP} />
        <BaseDialog.Popup
          data-sheet="dialog"
          className={cx(
            'fixed top-1/2 left-1/2 z-50 max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg border border-edge bg-sheet p-6 outline-hidden transition-[opacity,scale] duration-150 data-ending-style:opacity-0 data-starting-style:scale-[0.98] data-starting-style:opacity-0',
            width,
          )}
        >
          <div className="mb-5 flex items-start justify-between gap-4">
            <BaseDialog.Title className="text-lg font-medium">{title}</BaseDialog.Title>
            <BaseDialog.Close render={<Button look="quiet" aria-label={t`Schließen`} icon={<X size={16} />} className="-mt-1 -mr-2" />} />
          </div>
          {children}
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  )
}

export function Confirm({
  trigger,
  title,
  text,
  action,
  onConfirm,
}: {
  trigger: ReactElement
  title: string
  text: ReactNode
  action: string
  onConfirm: () => Promise<unknown> | void
}) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  return (
    <AlertDialog.Root open={open} onOpenChange={setOpen}>
      <AlertDialog.Trigger render={trigger} />
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className={BACKDROP} />
        <AlertDialog.Popup className="fixed top-1/2 left-1/2 z-50 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-lg border border-edge bg-sheet p-6 outline-hidden transition-[opacity,scale] duration-150 data-ending-style:opacity-0 data-starting-style:scale-[0.98] data-starting-style:opacity-0">
          <AlertDialog.Title className="text-lg font-medium">{title}</AlertDialog.Title>
          <AlertDialog.Description className="mt-2 text-soft">{text}</AlertDialog.Description>
          <div className="mt-6 flex justify-end gap-2">
            <AlertDialog.Close render={<Button look="quiet">{t`Abbrechen`}</Button>} />
            <Button
              look="danger"
              busy={busy}
              onClick={async () => {
                setBusy(true)
                try {
                  await onConfirm()
                  setOpen(false)
                } catch {
                  setOpen(false)
                } finally {
                  setBusy(false)
                }
              }}
            >
              {action}
            </Button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  )
}

interface ToastData {
  tone?: 'fail' | 'ok'
  action?: { label: string; run: () => void }
}

export const toasts = BaseToast.createToastManager<ToastData>()

export function notify(title: string, description?: string, data: ToastData = {}) {
  toasts.add({ title, ...(description ? { description } : {}), data, timeout: data.tone === 'fail' ? 9000 : 5000 })
}

export const complain = (error: Error) => notify(t`Das hat nicht geklappt`, error.message, { tone: 'fail' })

function ToastList() {
  const { toasts: items } = BaseToast.useToastManager<ToastData>()
  return items.map((toast) => (
    <BaseToast.Root
      key={toast.id}
      toast={toast}
      swipeDirection={['right', 'down']}
      className="absolute right-0 bottom-0 z-[calc(1000-var(--toast-index))] w-full rounded-lg border border-edge bg-sheet shadow-2xl shadow-black transition-[transform,opacity] duration-300 ease-out [transform:translateX(var(--toast-swipe-movement-x))_translateY(calc(var(--toast-offset-y)*-1+var(--toast-index)*-10px+var(--toast-swipe-movement-y)))] data-ending-style:opacity-0 data-limited:opacity-0 data-starting-style:[transform:translateY(120%)]"
    >
      <BaseToast.Content className="flex items-start gap-3 p-4">
        <div className="min-w-0 flex-1">
          <BaseToast.Title className={cx('text-sm font-medium', toast.data?.tone === 'fail' && 'text-fail')} />
          <BaseToast.Description className="mt-0.5 text-sm break-words text-soft" />
          {toast.data?.action && (
            <button
              type="button"
              className="mt-2 text-sm font-medium underline underline-offset-4"
              onClick={() => {
                toast.data?.action?.run()
                toasts.close(toast.id)
              }}
            >
              {toast.data.action.label}
            </button>
          )}
        </div>
        <BaseToast.Close render={<Button look="quiet" aria-label={t`Schließen`} icon={<X size={14} />} className="-mt-1.5 -mr-1.5" />} />
      </BaseToast.Content>
    </BaseToast.Root>
  ))
}

export function Toasts({ children }: { children: ReactNode }) {
  return (
    <BaseToast.Provider toastManager={toasts} limit={3}>
      {children}
      <BaseToast.Portal>
        <BaseToast.Viewport
          aria-label={t`Meldungen`}
          className="fixed right-4 bottom-4 z-60 w-[calc(100vw-2rem)] max-xl:drawer:bottom-20 sm:right-6 sm:bottom-6 sm:w-96 xl:sheet:right-auto xl:sheet:left-6"
        >
          <ToastList />
        </BaseToast.Viewport>
      </BaseToast.Portal>
    </BaseToast.Provider>
  )
}
