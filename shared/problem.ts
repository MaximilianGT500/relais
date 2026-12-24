import { createSpeech, type Text } from './speech.ts'

const german = createSpeech('de')

export class Problem extends Error {
  readonly text: Text

  constructor(text: Text, options?: ErrorOptions) {
    super(german.say(text), options)
    this.text = text
  }
}

export const textOf = (error: Error): Text => (error instanceof Problem ? error.text : error.message)
