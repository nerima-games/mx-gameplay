import { expect, it } from 'vitest'
import { collectPolicyShard } from '../scripts/balance/policy-run.js'
import type { Trial } from '../scripts/balance/progression.js'

it('records exactly the requested half-open range and retains failed states', async () => {
  const seeds: number[] = []
  const result = await collectPolicyShard(7, 10, 'exposed', async (seed) => {
    seeds.push(seed)
    return { seed, status: seed === 8 ? 'failed' : 'measured', observation: { seed } as Trial }
  })
  expect(seeds).toEqual([7, 8, 9])
  expect(result).toMatchObject({ schemaVersion: 1, policy: 'exposed', start: 7, end: 10, complete: true })
  expect(result.trials.map((entry) => entry.status)).toEqual(['measured', 'failed', 'measured'])
  const wrong = await collectPolicyShard(7, 8, 'exposed', async (seed) => ({ seed, status: 'measured', observation: { seed: seed + 1 } as Trial }))
  expect(wrong.complete).toBe(false)
})
