import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readCatalog, sameSlots, textsInCode, TRANSLATED } from '../scripts/texts.ts'

const texts = textsInCode()

for (const language of TRANSLATED)
  test(`${language}: jeder Text ist übersetzt und behält seine Platzhalter`, () => {
    const catalog = readCatalog(language)
    assert.deepEqual(
      [...texts.keys()].filter((key) => !catalog[key]),
      [],
      'ohne Übersetzung, siehe npm run texts',
    )
    assert.deepEqual(
      Object.keys(catalog).filter((key) => !texts.has(key)),
      [],
      'nicht mehr im Code, siehe npm run texts',
    )
    assert.deepEqual(
      Object.entries(catalog).filter(([key, text]) => !sameSlots(key, text)),
      [],
      'andere Platzhalter als im Original',
    )
  })
