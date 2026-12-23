import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pickFresh, readFresh } from '../server/sources/cursor.ts'

const text = (row: string) => row
const lines = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => `Zeile ${to - index}`)

test('beim ersten Abruf kommt alles, die älteste Zeile zuerst', () => {
  const result = pickFresh(lines(1, 8), null, text)
  assert.deepEqual(result.rows.slice(0, 2), ['Zeile 1', 'Zeile 2'])
  assert.equal(result.rows.length, 8)
})

test('danach kommen nur neue Zeilen', () => {
  const first = pickFresh(lines(1, 20), null, text)
  assert.deepEqual(pickFresh(lines(4, 23), first.anchor, text).rows, ['Zeile 21', 'Zeile 22', 'Zeile 23'])
  assert.deepEqual(pickFresh(lines(1, 20), first.anchor, text).rows, [])
})

test('gleiche Zeilen hintereinander gehen nicht verloren', () => {
  const before = ['b', 'a', 'a', 'x', 'y', 'z']
  const first = pickFresh(before, null, text)
  const second = pickFresh(['a', 'a', ...before], first.anchor, text)
  assert.deepEqual(second.rows, ['a', 'a'])
})

test('nach einer langen Pause wird mehr geladen, bis der Anschluss gefunden ist', async () => {
  const first = pickFresh(lines(1, 50), null, text)
  const asked: number[] = []
  const load = async (count: number) => {
    asked.push(count)
    return lines(1, 400).slice(0, count)
  }
  const result = await readFresh(load, first.anchor, text, [100, 200, 1000])
  assert.deepEqual(asked, [100, 200, 1000])
  assert.equal(result.rows.length, 350)
  assert.equal(result.rows[0], 'Zeile 51')
  assert.equal(result.gap, false)
})

test('eine echte Lücke wird gemeldet', async () => {
  const first = pickFresh(lines(1, 50), null, text)
  const result = await readFresh(async (count) => lines(5000, 9000).slice(0, count), first.anchor, text, [100, 1000])
  assert.equal(result.gap, true)
  assert.equal(result.rows.length, 1000)
})
