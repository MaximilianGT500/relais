import { t } from '../../web/src/lib/i18n.ts'
import { notify } from '../../web/src/ui/overlay.tsx'

function submitWithoutFormPermission() {
  addEventListener('click', (event) => {
    const button = (event.target as Element | null)?.closest('button')
    if (!button || button.type !== 'submit' || button.disabled || !button.form) return
    event.preventDefault()
    const { form } = button
    if (form.reportValidity()) form.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter: button }))
  })
}

function explainMissingDownloads() {
  const open = HTMLAnchorElement.prototype.click
  HTMLAnchorElement.prototype.click = function click() {
    if (this.hasAttribute('download')) notify(t`Das ist nur eine Demo`, t`Downloads gibt es erst in deiner eigenen Installation.`)
    else open.call(this)
  }
}

submitWithoutFormPermission()
explainMissingDownloads()
