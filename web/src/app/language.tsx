import { LANGUAGES, LANGUAGE_IDS, type Language } from '@shared/speech.ts'
import { send } from '../lib/api.ts'
import { remember, speech, t } from '../lib/i18n.ts'
import { Select } from '../ui/controls.tsx'
import { complain } from '../ui/overlay.tsx'

export const LANGUAGE_OPTIONS = LANGUAGE_IDS.map((value) => ({ value, label: LANGUAGES[value].title }))

async function change(language: Language, own: boolean) {
  if (own) await send('PUT', 'account/language', { language })
  remember(language)
  location.reload()
}

export function LanguageSelect({ own = false, quiet = false, className }: { own?: boolean; quiet?: boolean; className?: string }) {
  return (
    <Select
      label={t`Sprache`}
      quiet={quiet}
      className={className ?? ''}
      value={speech.language}
      options={LANGUAGE_OPTIONS}
      onChange={(language) => void change(language, own).catch(complain)}
    />
  )
}
