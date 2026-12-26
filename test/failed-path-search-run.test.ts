import { describe, expect, it } from '@effect/vitest'
import { Effect } from 'effect'
import { vi } from 'vitest'

const counter = vi.hoisted(() => ({ searches: 0 }))
vi.mock('@nerima-games/mc-sim', async (importOriginal) => {
  const original = await importOriginal<typeof import('@nerima-games/mc-sim')>()
  return {
    ...original,
    stepMobMovementsForTick: (...args: Parameters<typeof original.stepMobMovementsForTick>) => {
      const result = original.stepMobMovementsForTick(...args)
      if (result._tag === 'MobMovementCompleted') counter.searches += Number(result.searchesPerformed)
      return result
    },
  }
})

import { runNight } from './support/failed-path-search-run.js'

const searched = (remember: boolean) => Effect.gen(function* () {
  const before = counter.searches
  const run = yield* runNight(1, 600, remember)
  return { ...run, searches: counter.searches - before }
})

describe('skipping a failed path search in a headless run', () => {
  it.effect('leaves every tick of a run from day into night unchanged', () => Effect.gen(function* () {
    const kept = yield* searched(true)
    const cleared = yield* searched(false)
    expect(kept.trace).toStrictEqual(cleared.trace)
    expect(kept.dayTicks).toBeGreaterThan(0)
    expect(kept.nightTicks).toBeGreaterThan(0)
    expect(kept.kinds).toContain('zombie')
    expect(kept.remembered).toBeGreaterThan(0)
    expect(kept.searches).toBeLessThan(cleared.searches)
  }), 300_000)
})
