import { expect, it } from '@effect/vitest'
import { flushProbe, recordProbe, resetProbe } from '../scripts/balance/e7-probe.js'

it('keeps the last 5000 diagnostic records in order', () => {
  resetProbe()
  for (let tick = 0; tick < 5002; tick += 1) recordProbe({ tick })
  const records: Readonly<Record<string, unknown>>[] = []
  flushProbe((record) => { records.push(record) })
  expect(records).toHaveLength(5000)
  expect(records[0]).toEqual({ tick: 2 })
  expect(records.at(-1)).toEqual({ tick: 5001 })
  const after: Readonly<Record<string, unknown>>[] = []
  flushProbe((record) => { after.push(record) })
  expect(after).toEqual([])
})
