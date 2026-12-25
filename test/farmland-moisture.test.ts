import { describe, expect, it } from '@effect/vitest'
import { blockIdOf, type BlockPosition, type BlockType } from '@nerima-games/mc-kernel'
import { Effect, Option } from 'effect'
import { openChunkWindow } from '../src/domain/chunk-window.js'
import { farmlandMoistureUnder } from '../src/domain/interactions/farmland-moisture.js'
import { world } from './support/chunk-store-double.js'
import { blockPosition, chunkCoord } from './support/coordinate-fixtures.js'
import { makeTransactionalChunkStoreDouble } from './support/transactional-stage-doubles.js'

const moistureAt = (crop: BlockPosition, blocks: ReadonlyArray<readonly [BlockPosition, BlockType]>) =>
  Effect.gen(function* () {
    const store = yield* makeTransactionalChunkStoreDouble(
      world(blocks.map(([at, type]) => [at, Option.getOrThrow(blockIdOf(type))] as const)),
      ['0,0'],
    )
    return farmlandMoistureUnder(yield* openChunkWindow(store.api, [chunkCoord(0, 0)]), crop)
  })

const crop = blockPosition(8, 64, 8)
const soil = [blockPosition(8, 63, 8), 'farmland'] as const

describe('farmlandMoistureUnder', () => {
  it.effect.each([
    { name: 'water four blocks away', blocks: [soil, [blockPosition(12, 63, 4), 'water']], expected: 'hydrated' },
    { name: 'water one block up', blocks: [soil, [blockPosition(8, 64, 11), 'water']], expected: 'hydrated' },
    { name: 'water five blocks away', blocks: [soil, [blockPosition(13, 63, 8), 'water']], expected: 'dry' },
    { name: 'water below the soil', blocks: [soil, [blockPosition(8, 62, 8), 'water']], expected: 'dry' },
    { name: 'soil that is not farmland', blocks: [[blockPosition(8, 63, 8), 'soul_sand'], [blockPosition(9, 63, 8), 'water']], expected: 'dry' },
  ] as const)('is $expected with $name', ({ blocks, expected }) => Effect.gen(function* () {
    expect(yield* moistureAt(crop, blocks)).toBe(expected)
  }))

  it.effect('does not call farmland dry while part of its reach is unloaded', () => Effect.gen(function* () {
    const edge = blockPosition(1, 64, 8)
    expect(yield* moistureAt(edge, [[blockPosition(1, 63, 8), 'farmland']])).toBe('unknown')
    expect(yield* moistureAt(edge, [[blockPosition(1, 63, 8), 'farmland'], [blockPosition(5, 63, 8), 'water']])).toBe('hydrated')
    expect(yield* moistureAt(blockPosition(20, 64, 8), [])).toBe('unknown')
  }))
})
