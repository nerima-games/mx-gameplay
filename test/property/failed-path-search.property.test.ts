import { describe, expect, it } from '@effect/vitest'
import { Effect } from 'effect'
import fc from 'fast-check'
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

import type { MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { blockPosition, chunkCoord } from '../support/coordinate-fixtures.js'
import { AIR_ID, STONE_ID, lockstep, rosterOf } from '../support/failed-path-search.js'

const COLUMNS = ['0,0', '1,0'] as const
const x = fc.integer({ min: 0, max: 31 })
const z = fc.integer({ min: 0, max: 15 })
const feet = fc.record({ x, y: fc.constant(64), z })
const goal = fc.record({ x, y: fc.integer({ min: 63, max: 66 }), z })
const mob = fc.record({ kind: fc.constantFrom('pig', 'zombie', 'spider'), feet, goal })
/** Walls are lines, so that they often close an area off. */
const wall = fc.record({ alongZ: fc.boolean(), at: fc.integer({ min: 2, max: 13 }), height: fc.integer({ min: 1, max: 3 }) })
const operation = fc.oneof(
  { weight: 4, arbitrary: fc.constant({ tag: 'wait' as const }) },
  { weight: 3, arbitrary: fc.record({ tag: fc.constant('block' as const), x, y: fc.integer({ min: 63, max: 66 }), z, solid: fc.boolean() }) },
  { weight: 1, arbitrary: fc.record({ tag: fc.constant('chunk' as const), column: fc.constantFrom(0, 1), load: fc.boolean() }) },
  { weight: 1, arbitrary: fc.record({ tag: fc.constant('goal' as const), mob: fc.nat({ max: 11 }), goal }) },
  { weight: 1, arbitrary: fc.record({ tag: fc.constant('window' as const), columns: fc.constantFrom([0], [1], [0, 1]) }) },
)

const terrain = (walls: ReadonlyArray<{ alongZ: boolean; at: number; height: number }>) => {
  const blocks = new Map<string, typeof STONE_ID>()
  for (let bx = 0; bx < 32; bx += 1) for (let bz = 0; bz < 16; bz += 1) blocks.set(`${bx},63,${bz}`, STONE_ID)
  for (const { alongZ, at, height } of walls) {
    for (let along = 0; along < (alongZ ? 16 : 32); along += 1) {
      for (let y = 64; y < 64 + height; y += 1) blocks.set(alongZ ? `${at},${y},${along}` : `${along},${y},${at}`, STONE_ID)
    }
  }
  return blocks
}

describe('skipping a failed path search (property)', () => {
  it('never changes the roster or the faults, whatever happens to the world', async () => {
    let skipped = 0
    await fc.assert(
      fc.asyncProperty(
        fc.array(wall, { maxLength: 3 }),
        fc.array(mob, { minLength: 1, maxLength: 12 }),
        fc.array(operation, { minLength: 1, maxLength: 12 }),
        (walls, mobs, operations) => Effect.runPromise(Effect.gen(function* () {
          const { chunkStore } = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: terrain(walls), loaded: [...COLUMNS] } })
          const run = lockstep(chunkStore, rosterOf(mobs), counter)
          let columns: ReadonlyArray<number> = [0, 1]
          for (const next of [{ tag: 'wait' as const }, ...operations]) {
            if (next.tag === 'block') yield* chunkStore.setBlock(blockPosition(next.x, next.y, next.z), next.solid ? STONE_ID : AIR_ID)
            if (next.tag === 'chunk') {
              yield* next.load ? chunkStore.load(chunkCoord(next.column, 0)) : chunkStore.unload(chunkCoord(next.column, 0))
            }
            if (next.tag === 'goal') run.retarget(next.mob % mobs.length, next.goal)
            if (next.tag === 'window') columns = next.columns
            const searches = yield* run.step(columns.map((column) => chunkCoord(column, 0)))
            skipped += searches.without - searches.withRecords
          }
        })),
      ),
      { numRuns: 40 },
    )
    expect(skipped).toBeGreaterThan(0)
  }, 120_000)
})
