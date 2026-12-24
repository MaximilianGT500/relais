import assert from 'node:assert/strict'
import { test } from 'node:test'
import { boundsOf, compact, fillSeries, totals } from '../server/stats.ts'
import { openRelais } from './helpers.ts'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const NOW = Date.UTC(2026, 11, 23, 12, 30)

test('beim Verdichten alter Werte geht keine Zustellung verloren', async () => {
  const relais = await openRelais()
  const { db } = relais.ctx
  for (let age = 0; age < 200; age++) {
    for (const [status, n] of [
      ['delivered', 7],
      ['bounced', 2],
    ] as const) {
      for (const offset of [0, 5, 10, 130]) {
        const ts = NOW - age * DAY - offset * 60_000
        await db.run(
          "INSERT INTO stats (ts, direction, source, provider, domain, status, category, n, delay_sum) VALUES (?, 'out', 'mailcow', 'google', 'example.com', ?, '', ?, ?)",
          [ts, status, n, n * 1.5],
        )
      }
    }
  }
  const before = await totals(db, 0, NOW + DAY)
  const rows = (await db.value<number>('SELECT count(*) FROM stats'))!
  await compact(db, NOW)
  assert.deepEqual(await totals(db, 0, NOW + DAY), before)
  assert.ok((await db.value<number>('SELECT count(*) FROM stats'))! < rows / 2)
  await compact(db, NOW)
  assert.deepEqual(await totals(db, 0, NOW + DAY), before)
  await relais.close()
})

test('alte Messwerte bleiben als Stundenmittel erhalten', async () => {
  const relais = await openRelais()
  const { db, gauges } = relais.ctx
  const old = NOW - 20 * DAY - 30 * 60_000
  for (const minute of [3, 23, 43]) await gauges.record('host.disk', minute, '', old + minute * 60_000)
  await gauges.record('host.disk', 50, '', NOW - DAY)
  await compact(db, NOW)
  await compact(db, NOW)
  assert.deepEqual(
    (await db.all<{ ts: number; value: number }>('SELECT ts, value FROM gauges ORDER BY ts')).map(({ ts, value }) => [ts, value]),
    [
      [old, 23],
      [NOW - DAY, 50],
    ],
  )
  await relais.close()
})

test('jede Zeitreihe ist lückenlos und verliert keine Werte', () => {
  for (const range of ['1h', '6h', '24h', '7d', '30d', '90d', '1y'] as const) {
    const bounds = boundsOf(range, NOW)
    const values = Array.from({ length: 50 }, (_, index) => ({
      ts: bounds.from + ((bounds.to - bounds.from) / 50) * index,
      name: 'delivered',
      value: 1,
    }))
    const series = fillSeries(bounds, ['delivered', 'bounced'], values)
    assert.equal(series.length, Math.round((bounds.to - bounds.from) / bounds.step), range)
    assert.equal(
      series.reduce((sum, point) => sum + point.delivered!, 0),
      50,
      range,
    )
    assert.equal(
      series.reduce((sum, point) => sum + point.bounced!, 0),
      0,
      range,
    )
  }
})
