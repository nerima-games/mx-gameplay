import { describe, expect, it } from '@effect/vitest'
import { blockIdOf, defaultBlockState, type BlockPosition, type BlockType } from '@nerima-games/mc-kernel'
import { Effect, Option, Result, Schema } from 'effect'
import {
  BlockStateRandomRollSchema,
  type BlockStateCell,
  type BlockStateWorldPort,
} from '../src/domain/interactions/block-state-rules.js'
import { plantGrowthEdits } from '../src/domain/interactions/plant-growth.js'
import { blockPosition } from './support/coordinate-fixtures.js'

type Placed = readonly [BlockPosition, BlockType, BlockStateCell['state']?]

const RANDOM_TICK = 60 / 4096
const blockId = (type: BlockType) => Option.getOrThrow(blockIdOf(type))
const stateOf = (type: BlockType) => Result.getOrThrow(defaultBlockState(blockId(type)))
const rollOf = (roll: number) => Schema.decodeUnknownSync(BlockStateRandomRollSchema)(roll)
const keyOf = ({ x, y, z }: BlockPosition) => `${x},${y},${z}`

const portWith = (blocks: ReadonlyArray<Placed>): BlockStateWorldPort => {
  const cells = new Map(blocks.map(([at, type, state]) => [keyOf(at), { block: blockId(type), state: state ?? stateOf(type) }]))
  return {
    read: (at) => Effect.succeed({ _tag: 'Found', cell: cells.get(keyOf(at)) ?? { block: blockId('air'), state: {} } }),
    write: () => Effect.die('growth is planned, not written'),
  }
}

const at = blockPosition(4, 64, 4)
const above = blockPosition(4, 65, 4)
const grownAt = (blocks: ReadonlyArray<Placed>, roll = 0, from = at) =>
  Effect.map(plantGrowthEdits(portWith(blocks), from, rollOf(roll)), (edits) => edits.map(({ position, block }) => [position, block]))

const sand: Placed = [blockPosition(4, 63, 4), 'sand']
const shore: Placed = [blockPosition(4, 63, 5), 'water']

describe('plantGrowthEdits on column plants', () => {
  it.effect('adds one block and restarts the age of the old tip', () => Effect.gen(function* () {
    const edits = yield* plantGrowthEdits(portWith([sand, shore, [at, 'sugar_cane', { age: 9 }]]), at, rollOf(0))
    expect(edits).toEqual([
      { position: above, block: blockId('sugar_cane'), state: stateOf('sugar_cane') },
      { position: at, block: blockId('sugar_cane'), state: { age: 0 } },
    ])
  }))

  it.effect('waits longer the younger the tip is', () => Effect.gen(function* () {
    const cane = (age: number | undefined): ReadonlyArray<Placed> =>
      [sand, shore, [at, 'sugar_cane', age === undefined ? {} : { age } as BlockStateCell['state']]]
    expect(yield* grownAt(cane(15), RANDOM_TICK * 0.99)).toHaveLength(2)
    expect(yield* grownAt(cane(15), RANDOM_TICK)).toEqual([])
    expect(yield* grownAt(cane(0), RANDOM_TICK / 17)).toHaveLength(2)
    expect(yield* grownAt(cane(0), RANDOM_TICK / 15)).toEqual([])
    expect(yield* grownAt(cane(undefined), RANDOM_TICK / 15)).toEqual([])
  }))

  it.effect.each([
    { name: 'a block sits on it', plant: 'sugar_cane', blocks: [sand, shore, [above, 'stone']] },
    { name: 'the shore is dry', plant: 'sugar_cane', blocks: [sand] },
    { name: 'the new cactus would touch a block', plant: 'cactus', blocks: [sand, [blockPosition(5, 65, 4), 'stone']] },
    { name: 'it is not a plant', plant: 'stone', blocks: [sand, shore] },
  ] as const)('does not grow when $name', ({ plant, blocks }) => Effect.gen(function* () {
    expect(yield* grownAt([...blocks, [at, plant]])).toEqual([])
  }))

  it.effect('stops at three blocks', () => Effect.gen(function* () {
    const second: ReadonlyArray<Placed> = [sand, [at, 'cactus'], [above, 'cactus']]
    const third = blockPosition(4, 66, 4)
    expect(yield* grownAt(second, 0, above)).toContainEqual([third, blockId('cactus')])
    expect(yield* grownAt([...second, [third, 'cactus']], 0, third)).toEqual([])
  }))

  it.effect('leaves a plant it cannot read alone', () => Effect.gen(function* () {
    const port: BlockStateWorldPort = {
      ...portWith([]),
      read: () => Effect.succeed({ _tag: 'Unavailable', reason: 'ChunkNotLoaded' }),
    }
    expect(yield* plantGrowthEdits(port, at, rollOf(0))).toEqual([])
  }))
})

describe('plantGrowthEdits on mushrooms', () => {
  const corner = blockPosition(0, 64, 0)
  const floor = [blockPosition(0, 63, 0), 'dirt'] as const

  it.effect('spreads to a free supported cell within four blocks', () => Effect.gen(function* () {
    expect(yield* grownAt([floor, [at, 'red_mushroom']])).toEqual([[corner, blockId('red_mushroom')]])
  }))

  it.effect('spreads at one random tick in twenty-five', () => Effect.gen(function* () {
    expect(yield* grownAt([floor, [at, 'red_mushroom']], RANDOM_TICK / 24)).toEqual([])
  }))

  it.effect.each([
    { name: 'the cell is taken', blocks: [floor, [corner, 'stone']] },
    { name: 'nothing is under the cell', blocks: [] },
    {
      name: 'five of its kind stand near',
      blocks: [floor, ...[5, 6, 7, 8].map((x) => [blockPosition(x, 64, 4), 'red_mushroom'] as const)],
    },
  ] as const)('does not spread when $name', ({ blocks }) => Effect.gen(function* () {
    expect(yield* grownAt([...blocks, [at, 'red_mushroom']])).toEqual([])
  }))

  it.effect('does not spread over ground it cannot read', () => Effect.gen(function* () {
    const port = portWith([[at, 'red_mushroom']])
    const blind: BlockStateWorldPort = {
      ...port,
      read: (position) => position.y === 63
        ? Effect.succeed({ _tag: 'Unavailable', reason: 'ChunkNotLoaded' })
        : port.read(position),
    }
    expect(yield* plantGrowthEdits(blind, at, rollOf(0))).toEqual([])
  }))
})
