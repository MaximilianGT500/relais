import { Monitor, Moon, Sun } from 'lucide-react'
import { t } from '../lib/i18n.ts'
import { chooseTheme, useTheme, type Theme } from '../lib/theme.ts'
import { Tip } from '../ui/controls.tsx'
import { cx } from '../ui/cx.ts'

const CHOICES: { value: Theme; label: string; Icon: typeof Sun }[] = [
  { value: 'dark', label: t`Dunkel`, Icon: Moon },
  { value: 'light', label: t`Hell`, Icon: Sun },
  { value: 'system', label: t`Wie das Gerät`, Icon: Monitor },
]

export function ThemeSelect({ labels = false, className }: { labels?: boolean; className?: string }) {
  const theme = useTheme()
  return (
    <div role="group" aria-label={t`Darstellung`} className={cx('inline-flex w-fit rounded-md border border-edge p-0.5', className)}>
      {CHOICES.map(({ value, label, Icon }) => {
        const button = (
          <button
            key={value}
            type="button"
            aria-pressed={theme === value}
            aria-label={label}
            onClick={() => chooseTheme(value)}
            className={cx(
              'flex h-7 items-center gap-2 rounded-sm text-sm',
              labels ? 'px-3' : 'w-8 justify-center',
              theme === value ? 'bg-raise font-medium text-ink' : 'text-soft hover:text-ink',
            )}
          >
            <Icon size={14} />
            {labels && label}
          </button>
        )
        return labels ? (
          button
        ) : (
          <Tip key={value} text={label}>
            {button}
          </Tip>
        )
      })}
    </div>
  )
}
