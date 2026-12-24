import { createSpeech, type Text } from '@shared/speech.ts'

const german = createSpeech('de')

export const speechOf = () => german
export const tell = (text: Text) => german.say(text)
