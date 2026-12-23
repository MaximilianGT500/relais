import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { HttpResult } from '../server/lib/http.ts'
import { Gate } from '../server/sources/gate.ts'

const answer = (status: number): HttpResult => ({ status, text: '', headers: {} })
const denial = ({ status }: HttpResult) => (status === 401 ? 'Schlüssel falsch' : null)

function server(status: () => number) {
  const state = { calls: 0, active: 0, most: 0 }
  const attempt = async () => {
    state.calls++
    state.active++
    state.most = Math.max(state.most, state.active)
    await new Promise((resolve) => setTimeout(resolve, 5))
    state.active--
    return answer(status())
  }
  return { state, attempt }
}

test('ein falscher Schlüssel führt zu genau einer Anfrage, auch wenn viele gleichzeitig starten', async () => {
  const gate = new Gate()
  const { state, attempt } = server(() => 401)
  const results = await Promise.allSettled(Array.from({ length: 16 }, () => gate.pass(attempt, denial)))
  assert.ok(results.every((result) => result.status === 'rejected' && result.reason.message === 'Schlüssel falsch'))
  assert.equal(state.calls, 1)
  await assert.rejects(gate.pass(attempt, denial), /Schlüssel falsch/)
  assert.equal(state.calls, 1)
})

test('mit richtigem Schlüssel läuft nach der ersten Antwort alles parallel', async () => {
  const gate = new Gate()
  const { state, attempt } = server(() => 200)
  await Promise.all(Array.from({ length: 16 }, () => gate.pass(attempt, denial)))
  assert.equal(state.calls, 16)
  assert.equal(state.most, 15)
})

test('ein neuer Versuch auf Wunsch hebt die Pause auf', async () => {
  let status = 401
  const gate = new Gate()
  const { attempt } = server(() => status)
  await assert.rejects(gate.pass(attempt, denial))
  status = 200
  await assert.rejects(gate.pass(attempt, denial))
  gate.retry()
  assert.equal((await gate.pass(attempt, denial)).status, 200)
})

test('ein Netzwerkfehler ist kein falscher Schlüssel', async () => {
  const gate = new Gate()
  await assert.rejects(
    gate.pass(() => Promise.reject(new Error('Verbindung abgelehnt')), denial),
    /Verbindung abgelehnt/,
  )
  assert.equal((await gate.pass(async () => answer(200), denial)).status, 200)
})
