import { expect, it, vi } from 'vitest'
import { Effect } from 'effect'
import { ChunkAxis, chunkCoord } from '@nerima-games/mc-kernel'
import { exposedPolicy, simulateSeed } from '../scripts/balance/simulator.js'

const ROUTE_TICKS = 220

vi.mock('../src/domain/in-memory-world.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/domain/in-memory-world.js')>()
  return {
    ...actual,
    makeGeneratedWorld: (options: Parameters<typeof actual.makeGeneratedWorld>[0]) =>
      Effect.map(actual.makeGeneratedWorld(options), (generated) => ({
        ...generated,
        chunkStore: {
          ...generated.chunkStore,
          load: () => generated.chunkStore.load(chunkCoord(ChunkAxis(0), ChunkAxis(0))),
        },
      })),
  }
})

vi.mock('../scripts/balance/gameplay-harness.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../scripts/balance/gameplay-harness.js')>()
  const runBalanceHarness: typeof actual.runBalanceHarness = (runtime, seed, runEffect, run) =>
    actual.runBalanceHarness(runtime, seed, runEffect, (harness) => {
      let remaining = ROUTE_TICKS
      return run({
        ...harness,
        step: (count) => Effect.suspend(() => {
          remaining = count > remaining ? 0 : remaining - count
          return remaining === 0 ? Effect.void : harness.step(count)
        }),
      })
    })
  return { ...actual, runBalanceHarness }
})

it('walks to a generated tree and keeps the first log it mines', async () => {
  const result = await simulateSeed(12, exposedPolicy, Effect.runPromise)
  expect(result.status === 'simulated' && result.observations.firstLog).toMatchObject({ status: 'observed' })
})
