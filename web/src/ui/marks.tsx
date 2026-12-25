import type { ReactNode, SVGProps } from 'react'
import { STATUSES, type Status } from '@shared/status.ts'
import type { CheckState, Severity } from '@shared/types.ts'
import { say, t } from '../lib/i18n.ts'
import { cx } from './cx.ts'

type Tone = 'ok' | 'wait' | 'fail' | 'off'

export const TONE_TEXT: Record<Tone, string> = { ok: 'text-good', wait: 'text-wait', fail: 'text-fail', off: 'text-faint' }

function Mark({ children, className, ...props }: SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 12 12"
      width="12"
      height="12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      aria-hidden="true"
      className={cx('shrink-0', className)}
      {...props}
    >
      {children}
    </svg>
  )
}

const SHAPES: Record<Status, ReactNode> = {
  delivered: <circle cx="6" cy="6" r="4" fill="currentColor" stroke="none" />,
  relayed: (
    <>
      <circle cx="6" cy="6" r="4.25" />
      <circle cx="6" cy="6" r="1.6" fill="currentColor" stroke="none" />
    </>
  ),
  queued: <circle cx="6" cy="6" r="4.25" />,
  deferred: (
    <>
      <circle cx="6" cy="6" r="4.75" />
      <path d="M6 3.6V6l1.7 1.3" />
    </>
  ),
  held: <path d="M4.25 2.75v6.5M7.75 2.75v6.5" />,
  bounced: <path d="m2.75 2.75 6.5 6.5M9.25 2.75l-6.5 6.5" strokeWidth="1.9" />,
  expired: (
    <>
      <circle cx="6" cy="6" r="4.75" />
      <path d="m4.4 4.4 3.2 3.2M7.6 4.4 4.4 7.6" />
    </>
  ),
  rejected: <path d="M2.5 6h7" strokeWidth="1.9" />,
  postponed: (
    <>
      <path d="M6 1.75a4.25 4.25 0 0 1 0 8.5" />
      <path d="M6 10.25a4.25 4.25 0 0 1 0-8.5" strokeDasharray="1.4 2.4" />
    </>
  ),
  deleted: <path d="m3 9 6-6" />,
  lost: <circle cx="6" cy="6" r="4.25" strokeDasharray="1.4 2.4" />,
}

export function StatusMark({ status, label = true, className }: { status: Status; label?: boolean; className?: string }) {
  const { title, tone } = STATUSES[status]
  return (
    <span className={cx('inline-flex items-center gap-2 whitespace-nowrap', className)}>
      <span className={TONE_TEXT[tone]}>
        <Mark>{SHAPES[status]}</Mark>
      </span>
      {label ? (
        <span className={tone === 'off' ? 'text-soft' : undefined}>{say(title)}</span>
      ) : (
        <span className="sr-only">{say(title)}</span>
      )}
    </span>
  )
}

export function ComplaintMark() {
  return (
    <Mark className="text-fail">
      <path d="M3 10.25V2h6.25L7.5 4.5l1.75 2.5H3" />
    </Mark>
  )
}

const CHECKS: Record<CheckState, { shape: ReactNode; tone: string; title: string }> = {
  ok: { shape: <path d="m2.25 6.4 2.5 2.5 5-5.6" />, tone: 'text-good', title: t`In Ordnung` },
  warn: {
    shape: <path d="M6 1.6 11 10.4H1zM6 5v2.2M6 8.9v.01" strokeWidth="1.3" strokeLinejoin="round" />,
    tone: 'text-wait',
    title: t`Hinweis`,
  },
  fail: { shape: <path d="m2.75 2.75 6.5 6.5M9.25 2.75l-6.5 6.5" strokeWidth="1.9" />, tone: 'text-fail', title: t`Fehler` },
  info: { shape: <circle cx="6" cy="6" r="1.6" fill="currentColor" stroke="none" />, tone: 'text-faint', title: t`Freiwillig` },
  unknown: { shape: <circle cx="6" cy="6" r="4.25" strokeDasharray="1.4 2.4" />, tone: 'text-faint', title: t`Nicht geprüft` },
}

export function CheckMark({ state, className }: { state: CheckState; className?: string }) {
  const { shape, tone, title } = CHECKS[state]
  return (
    <span className={cx('inline-flex', tone, className)}>
      <Mark>{shape}</Mark>
      <span className="sr-only">{title}</span>
    </span>
  )
}

export const checkTitle = (state: CheckState) => CHECKS[state].title

const SEVERITIES: Record<Severity, { shape: ReactNode; tone: string; title: string }> = {
  critical: {
    shape: <rect x="2" y="2" width="8" height="8" rx="1" fill="currentColor" stroke="none" transform="rotate(45 6 6)" />,
    tone: 'text-fail',
    title: t`Kritisch`,
  },
  warning: { shape: <path d="M6 1.8 10.9 10.2H1.1z" fill="currentColor" stroke="none" />, tone: 'text-wait', title: t`Warnung` },
  info: { shape: <circle cx="6" cy="6" r="3.25" fill="currentColor" stroke="none" />, tone: 'text-soft', title: t`Hinweis` },
}

export function SeverityMark({ severity, label = false }: { severity: Severity; label?: boolean }) {
  const { shape, tone, title } = SEVERITIES[severity]
  return (
    <span className="inline-flex items-center gap-2 whitespace-nowrap">
      <span className={tone}>
        <Mark>{shape}</Mark>
      </span>
      {label ? title : <span className="sr-only">{title}</span>}
    </span>
  )
}

export const severityTitle = (severity: Severity) => SEVERITIES[severity].title

export function Dot({ tone, inline = false }: { tone: Tone; inline?: boolean }) {
  return (
    <span className={cx(TONE_TEXT[tone], inline && 'relative top-0.5')}>
      <Mark>
        <circle cx="6" cy="6" r="3" fill="currentColor" stroke="none" />
      </Mark>
    </span>
  )
}

export function Logo({ size = 20 }: { size?: number }) {
  return (
    <svg viewBox="0 0 20 20" width={size} height={size} aria-hidden="true">
      <path d="M9.25 1.5a7.75 7.75 0 0 0 0 15.5z" fill="currentColor" />
      <path d="M10.75 3a7.75 7.75 0 0 1 0 15.5z" fill="currentColor" fillOpacity=".5" />
    </svg>
  )
}
