import type { Phrase, Value } from '../../shared/speech.ts'

export const plural = (n: number, one: string, many: string): Phrase => ({ n, one, many })
export const percent = (share: number, digits = 1): Phrase => ({ share, digits })
export const duration = (ms: number): Phrase => ({ ms })
export const ago = (ms: number): Phrase => ({ ms, form: 'ago' })
export const ahead = (ms: number): Phrase => ({ ms, form: 'ahead' })
export const joined = (list: Value[], by?: string): Phrase => ({ list, ...(by ? { by } : {}) })
