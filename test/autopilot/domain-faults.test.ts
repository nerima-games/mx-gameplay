import { describe, expect, it } from '@effect/vitest'
import { vi } from 'vitest'
import { BlockAxis, RandomSeed, StackCount, blockIdOf, blockPosition } from '@nerima-games/mc-kernel'
import { craftGrid } from '@nerima-games/mc-sim'
import { Effect, Option, Result } from 'effect'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { craftHeadless } from '../../src/headless/crafting.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'
import { position } from '../support/coordinate-fixtures.js'

const faults = vi.hoisted(() => ({ at: '', error: { _tag: 'injected-error' } }))

vi.mock('@nerima-games/mc-sim', async (importOriginal) => {
  const original = await importOriginal<typeof import('@nerima-games/mc-sim')>()
  const { Result: FaultResult } = await import('effect')
  return {
    ...original,
    get STARTER_RECIPES() { return faults.at === 'recipes' ? FaultResult.fail(faults.error) : original.STARTER_RECIPES },
    craftFromGrid: (...args: Parameters<typeof original.craftFromGrid>) => faults.at === 'craft' ? FaultResult.fail(faults.error) : original.craftFromGrid(...args),
    emptyFurnaceState: (...args: Parameters<typeof original.emptyFurnaceState>) => faults.at === 'empty' ? FaultResult.fail(faults.error) : original.emptyFurnaceState(...args),
    matchSmeltingRecipe: (...args: Parameters<typeof original.matchSmeltingRecipe>) => faults.at === 'recipe' ? FaultResult.fail(faults.error) : original.matchSmeltingRecipe(...args),
    withInventory: (...args: Parameters<typeof original.withInventory>) => faults.at === 'inventory' ? FaultResult.fail(faults.error) : original.withInventory(...args),
  }
})

describe('headless domain failures', () => {
  it.effect('retains crafting failures and leaves material available', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>()
    yield* world.inventory.add('oak_log', 1)
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    const grid = Result.getOrThrow(craftGrid(2, 2, ['oak_log', undefined, undefined, undefined]))
    for (const at of ['recipes', 'craft', 'inventory']) {
      faults.at = at
      expect(yield* craftHeadless(runtime, stores, { _tag: 'Craft', grid })).toEqual({ _tag: 'Failed', cause: faults.error })
    }
    faults.at = ''
    expect((yield* craftHeadless(runtime, stores, { _tag: 'Craft', grid }))._tag).toBe('Crafted')
  }))

  it.effect('retains furnace failures and leaves material available', () => Effect.gen(function* () {
    const furnace = Option.getOrThrow(blockIdOf('furnace'))
    const station = blockPosition(BlockAxis(2), BlockAxis(64), BlockAxis(3))
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks: new Map([['2,64,3', furnace]]), loaded: ['0,0'] },
      spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 },
    })
    yield* world.inventory.add('raw_iron', 1)
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    const action = { _tag: 'Smelt' as const, station, operation: { _tag: 'InsertInput' as const, item: 'raw_iron' as const, count: StackCount(1) } }
    for (const at of ['empty', 'recipe', 'inventory']) {
      faults.at = at
      expect(yield* runtime.furnace.operate(action)).toEqual({ _tag: 'Failed', cause: faults.error })
      expect(yield* runtime.furnace.snapshot).toEqual([])
    }
    faults.at = ''
    expect((yield* runtime.furnace.operate(action))._tag).toBe('Transferred')
  }))
})
