import { expect, it } from 'vitest'
import { collectPolicyShard, runWithSeedDeadline, SEED_DEADLINE_MS } from '../scripts/balance/policy-run.js'
import { Effect } from 'effect'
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

it('reports a deadline as timeout and interrupts the running effect', async () => {
  let interrupted = false
  const result = await runWithSeedDeadline((signal) => new Promise<never>((_resolve, reject) => {
    signal.addEventListener('abort', () => { interrupted = true; reject(new Error('interrupted')) })
  }), 5)
  expect(result).toEqual({ status: 'timeout' })
  expect(interrupted).toBe(true)
})

it('interrupts a running Effect at the deadline', async () => {
  const result = await runWithSeedDeadline((signal) => Effect.runPromise(Effect.never, { signal }), 5)
  expect(result).toEqual({ status: 'timeout' })
})

it('preserves an early failure instead of reporting a timeout', async () => {
  await expect(runWithSeedDeadline(async () => { throw new Error('runtime failed') }, 1000)).rejects.toThrow('runtime failed')
})

it('keeps the seed deadline at fifteen minutes', () => {
  expect(SEED_DEADLINE_MS).toBe(900_000)
})

it('reports timeout when a run resolves after its abort signal', async () => {
  const result = await runWithSeedDeadline((signal) => new Promise<string>((resolve) => {
    signal.addEventListener('abort', () => { resolve('late') })
  }), 5)
  expect(result).toEqual({ status: 'timeout' })
})
