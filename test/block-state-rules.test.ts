import { describe, expect, it } from '@effect/vitest'
import * as FastCheck from 'fast-check'
import { Effect, Option, Result, Schema } from 'effect'
import {
  BlockAxis,
  BlockId,
  BlockStateAgeSchema,
  BlockStateStageSchema,
  adjacentBlockPosition,
  blockIdOf,
  blockPosition,
  DeltaTimeSecs,
  defaultBlockState,
  type BlockFace,
  type BlockPosition,
  type BlockStateValues,
  type BlockType,
} from '@nerima-games/mc-kernel'
import { END_PORTAL_FRAME_OFFSETS, type ChunkStoreApi } from '@nerima-games/mc-worldgen'
import {
  BlockObservationSchema,
  EndPortalEyesObservationSchema,
  BlockStateRandomRollSchema,
  BoneMealCropStagesSchema,
  CropGrowthSpeedLevelSchema,
  StairHitHeightSchema,
  applyBlockStateRule,
  blockStateWorldPortForChunkStore,
  cropAgeAfterBoneMeal,
  cropAgeAfterRandomTick,
  cropGrowthProbability,
  doorOpenAfterToggle,
  doorPlacementState,
  netherWartAgeAfterRandomTick,
  observeBlockState,
  observeEndPortalEyes,
  saplingStageAfterBoneMeal,
  saplingStageAfterGrowthAttempt,
  stairPlacementState,
  type BlockStateEdit,
  type BlockStateCell,
  type BlockStateRead,
  type BlockStateRuleRequest,
  type BlockStateWorldPort,
  type BlockStateWrite,
  type HorizontalBlockStateFacing,
  type SaplingTreeSpaceStatus,
  REDSTONE_COMPONENT_TYPES,
  redstonePlacementFacing,
} from '../src/domain/interactions/block-state-rules.js'
import { makeBlockStateRulesStage } from '../src/stages/block-state-rules-stage.js'
import { FrameServicesLayer } from './support/frame-services.js'
import {
  drainBlockStateRuleResults,
  makeGameplayFrameState,
  requestBlockStateRule,
} from '../src/stages/registration.js'
import { blockPosition as fixtureBlockPosition } from './support/coordinate-fixtures.js'

const position = fixtureBlockPosition(3, 64, -2)
const rollOf = (value: number) => Schema.decodeUnknownSync(BlockStateRandomRollSchema)(value)
const speedOf = (value: number) => Schema.decodeUnknownSync(CropGrowthSpeedLevelSchema)(value)
const stagesOf = (value: number) => Schema.decodeUnknownSync(BoneMealCropStagesSchema)(value)
const hitHeightOf = (value: number) => Schema.decodeUnknownSync(StairHitHeightSchema)(value)
const ageOf = (value: number) => Schema.decodeUnknownSync(BlockStateAgeSchema)(value)
const stageOf = (value: number) => Schema.decodeUnknownSync(BlockStateStageSchema)(value)
const keyOf = (cell: BlockPosition): string => `${cell.x},${cell.y},${cell.z}`
const blockId = (type: BlockType) => Option.getOrThrow(blockIdOf(type))
const stateOf = (type: BlockType): BlockStateValues =>
  Result.getOrThrow(defaultBlockState(blockId(type)))

const memoryWorld = (initial: ReadonlyArray<readonly [BlockPosition, BlockStateCell]>): {
  port: BlockStateWorldPort
  cells: Map<string, BlockStateCell>
  writes: Array<ReadonlyArray<BlockStateEdit>>
} => {
  const cells = new Map(initial.map(([at, cell]) => [keyOf(at), cell]))
  const writes: Array<ReadonlyArray<BlockStateEdit>> = []
  const port: BlockStateWorldPort = {
    read: (at) => Effect.sync(() => ({
      _tag: 'Found',
      cell: cells.get(keyOf(at)) ?? { block: blockId('air'), state: {} },
    })),
    write: (edits) => Effect.sync(() => {
      writes.push(edits)
      for (const edit of edits) cells.set(keyOf(edit.position), { block: edit.block, state: edit.state ?? {} })
      return { _tag: 'Written' }
    }),
  }
  return { port, cells, writes }
}

it.effect('observes grown crops and inserted eyes from the current world state', () => Effect.gen(function* () {
  const center = fixtureBlockPosition(20, 64, 20)
  const frames = END_PORTAL_FRAME_OFFSETS.map(({ dx, dz }) => fixtureBlockPosition(center.x + dx, center.y, center.z + dz))
  const world = memoryWorld([
    [position, { block: blockId('wheat_crop'), state: { age: ageOf(0) } }],
    ...frames.map((frame) => [frame, { block: blockId('end_portal_frame'), state: {} }] as const),
  ])
  yield* applyBlockStateRule(world.port, { requestId: 'grow', position, operation: { _tag: 'CropRandomTick', speedLevel: speedOf(10), roll: rollOf(0) } })
  expect(yield* observeBlockState(world.port, position)).toEqual({ kind: 'crop', age: 1 })
  yield* world.port.write([{ position: frames[0]!, block: blockId('end_portal_frame_filled'), state: {} }])
  expect(yield* observeBlockState(world.port, frames[0])).toEqual({ kind: 'end-frame', eye: true })
  expect(yield* observeEndPortalEyes(world.port, center)).toEqual({ kind: 'complete', eyes: 1 })
  const incomplete: BlockStateWorldPort = { ...world.port, read: (at) => keyOf(at) === keyOf(frames[11]!) ? Effect.succeed({ _tag: 'Unavailable', reason: 'ChunkNotLoaded' }) : world.port.read(at) }
  expect(yield* observeEndPortalEyes(incomplete, center)).toEqual({ kind: 'unloaded' })
}))

it.effect('distinguishes invalid input, unavailable state and non-observable blocks', () => Effect.gen(function* () {
  const world = memoryWorld([[position, { block: blockId('end_portal_frame'), state: {} }]])
  expect(yield* observeBlockState(world.port, null)).toEqual({ kind: 'invalid-input' })
  expect(yield* observeEndPortalEyes(world.port, null)).toEqual({ kind: 'invalid-input' })
  expect(yield* observeEndPortalEyes(world.port, { x: Number.MAX_SAFE_INTEGER, y: 64, z: 0 })).toEqual({ kind: 'out-of-world' })
  expect(yield* observeBlockState(world.port, position)).toEqual({ kind: 'end-frame', eye: false })
  expect(yield* observeBlockState(world.port, fixtureBlockPosition(0, 64, 0))).toEqual({ kind: 'other' })
  world.cells.set(keyOf(position), { block: blockId('wheat_crop'), state: {} })
  expect(yield* observeBlockState(world.port, position)).toEqual({ kind: 'invalid-state' })
  world.cells.set(keyOf(position), { block: blockId('nether_wart_crop'), state: { age: ageOf(3) } })
  expect(yield* observeBlockState(world.port, position)).toEqual({ kind: 'crop', age: 3 })
  world.cells.set(keyOf(position), { block: blockId('nether_wart_crop'), state: { age: ageOf(4) } })
  expect(yield* observeBlockState(world.port, position)).toEqual({ kind: 'invalid-state' })
  for (const [read, expected] of [
    [{ _tag: 'Unsupported', operation: 'readState' }, 'unsupported'],
    [{ _tag: 'Unavailable', reason: 'ChunkNotLoaded' }, 'unloaded'],
    [{ _tag: 'Unavailable', reason: 'OutOfWorld' }, 'out-of-world'],
  ] as const) {
    const port: BlockStateWorldPort = { ...world.port, read: () => Effect.succeed(read) }
    expect(yield* observeBlockState(port, position)).toEqual({ kind: expected })
    expect(yield* observeEndPortalEyes(port, position)).toEqual({ kind: expected })
  }
}))

it.effect('observes the mature and invalid age boundaries for wheat and potatoes', () => Effect.gen(function* () {
  const world = memoryWorld([])
  for (const type of ['wheat_crop', 'potato_crop'] as const) {
    world.cells.set(keyOf(position), { block: blockId(type), state: { age: ageOf(7) } })
    expect(yield* observeBlockState(world.port, position)).toEqual({ kind: 'crop', age: 7 })
    world.cells.set(keyOf(position), { block: blockId(type), state: { age: ageOf(8) } })
    expect(yield* observeBlockState(world.port, position)).toEqual({ kind: 'invalid-state' })
  }
}))

it.effect('decodes every kind returned by the observation functions', () => Effect.gen(function* () {
  const world = memoryWorld([[position, { block: blockId('wheat_crop'), state: { age: ageOf(7) } }]])
  const blocks = [yield* observeBlockState(world.port, position)]
  world.cells.set(keyOf(position), { block: blockId('end_portal_frame'), state: {} })
  blocks.push(yield* observeBlockState(world.port, position))
  world.cells.set(keyOf(position), { block: blockId('air'), state: {} })
  blocks.push(yield* observeBlockState(world.port, position))
  world.cells.set(keyOf(position), { block: blockId('wheat_crop'), state: {} })
  blocks.push(yield* observeBlockState(world.port, position))
  blocks.push(yield* observeBlockState(world.port, null))
  const eyes = [yield* observeEndPortalEyes(world.port, position), yield* observeEndPortalEyes(world.port, null)]
  expect(eyes[0]).toEqual({ kind: 'complete', eyes: 0 })
  for (const read of [
    { _tag: 'Unsupported', operation: 'readState' },
    { _tag: 'Unavailable', reason: 'ChunkNotLoaded' },
    { _tag: 'Unavailable', reason: 'OutOfWorld' },
  ] as const) {
    const port: BlockStateWorldPort = { ...world.port, read: () => Effect.succeed(read) }
    blocks.push(yield* observeBlockState(port, position))
    eyes.push(yield* observeEndPortalEyes(port, position))
  }
  expect(blocks.map(({ kind }) => kind)).toEqual(['crop', 'end-frame', 'other', 'invalid-state', 'invalid-input', 'unsupported', 'unloaded', 'out-of-world'])
  expect(eyes.map(({ kind }) => kind)).toEqual(['complete', 'invalid-input', 'unsupported', 'unloaded', 'out-of-world'])
  for (const observation of blocks) expect(Result.isSuccess(Schema.decodeUnknownResult(BlockObservationSchema)(observation))).toBe(true)
  for (const observation of eyes) expect(Result.isSuccess(Schema.decodeUnknownResult(EndPortalEyesObservationSchema)(observation))).toBe(true)
}))

const scriptedWorld = (
  readings: ReadonlyArray<BlockStateRead>,
  writeResult: BlockStateWrite = { _tag: 'Written' },
): Readonly<{
  port: BlockStateWorldPort
  reads: () => number
  writes: Array<ReadonlyArray<BlockStateEdit>>
}> => {
  let readIndex = 0
  const writes: Array<ReadonlyArray<BlockStateEdit>> = []
  const port: BlockStateWorldPort = {
    read: () => Effect.sync(() => readings[readIndex++] ?? { _tag: 'Unavailable', reason: 'ChunkNotLoaded' }),
    write: (edits) => Effect.sync(() => {
      writes.push(edits)
      return writeResult
    }),
  }
  return { port, reads: () => readIndex, writes }
}

const above = (at: BlockPosition): BlockPosition => blockPosition(
  BlockAxis(at.x),
  BlockAxis(at.y + 1),
  BlockAxis(at.z),
)

const UNREGISTERED_BLOCK = BlockId(65_535)
const unregisteredCell: BlockStateCell = { block: UNREGISTERED_BLOCK, state: {} }
const unregisteredBlockAt = (at: BlockPosition) => ({
  _tag: 'BlockTypeDecodeFailed',
  position: at,
  block: UNREGISTERED_BLOCK,
  failure: { _tag: 'UnregisteredBlockId' },
}) as const

const doorCell = (
  half: 'lower' | 'upper',
  block: 'door' | 'door_open' = 'door',
  state: BlockStateValues = { facing: 'north', hinge: 'left', half, open: false },
): BlockStateCell => ({ block: blockId(block), state })

const applyRuleAt = (
  port: BlockStateWorldPort,
  operation: BlockStateRuleRequest['operation'],
  at: BlockPosition = position,
) => applyBlockStateRule(port, { requestId: 'test-rule', position: at, operation })

const runRuleAtRegisteredStage = (
  port: BlockStateWorldPort,
  operation: BlockStateRuleRequest['operation'],
  at: BlockPosition = position,
  requestId = 'registered-state-rule',
) => Effect.gen(function* () {
  const state = yield* makeGameplayFrameState
  const world = { forDimension: () => port }
  const stage = makeBlockStateRulesStage(state, world)
  yield* requestBlockStateRule(state, 'overworld', { requestId, position: at, operation })
  yield* stage.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))
  return yield* drainBlockStateRuleResults(state)
})

const offset = (at: BlockPosition, x: number, y = 0, z = 0): BlockPosition => blockPosition(
  BlockAxis(at.x + x),
  BlockAxis(at.y + y),
  BlockAxis(at.z + z),
)

const step = (at: BlockPosition, facing: HorizontalBlockStateFacing): BlockPosition =>
  Result.getOrThrow(adjacentBlockPosition(at, facing))

const stairCell = (
  facing: HorizontalBlockStateFacing,
  half: 'top' | 'bottom',
  shape: BlockStateValues['shape'] = 'straight',
  block: 'oak_stairs' | 'purpur_stairs' = 'oak_stairs',
  extra: Partial<BlockStateValues> = {},
): BlockStateCell => ({
  block: blockId(block),
  state: { ...stateOf(block), ...extra, facing, half, shape },
})

describe('block state rules', () => {
  it.effect('request brands accept exactly their documented ranges', () =>
    Effect.sync(() => {
      const accepts = <A>(schema: Schema.Codec<A, number>, value: number): boolean =>
        Result.isSuccess(Schema.decodeUnknownResult(schema)(value))
      const cases: ReadonlyArray<Readonly<{
        name: string
        schema: Schema.Codec<unknown, number>
        accepted: ReadonlyArray<number>
        rejected: ReadonlyArray<number>
      }>> = [
        {
          name: 'BlockStateRandomRoll',
          schema: BlockStateRandomRollSchema,
          accepted: [0, 0.5, 1 - Number.EPSILON / 2],
          rejected: [-0.01, 1, Number.NaN, Number.POSITIVE_INFINITY],
        },
        {
          name: 'CropGrowthSpeedLevel',
          schema: CropGrowthSpeedLevelSchema,
          accepted: [1, 2.5, 10],
          rejected: [0.99, 10.01, 0, Number.NaN],
        },
        {
          name: 'BoneMealCropStages',
          schema: BoneMealCropStagesSchema,
          accepted: [2, 3, 5],
          rejected: [1, 2.5, 6, Number.NaN],
        },
        {
          name: 'StairHitHeight',
          schema: StairHitHeightSchema,
          accepted: [0, 0.5, 1],
          rejected: [-0.01, 1.01, Number.NaN, Number.POSITIVE_INFINITY],
        },
      ]
      for (const { name, schema, accepted, rejected } of cases) {
        expect({ name, accepted: accepted.map((value) => accepts(schema, value)) })
          .toStrictEqual({ name, accepted: accepted.map(() => true) })
        expect({ name, rejected: rejected.map((value) => accepts(schema, value)) })
          .toStrictEqual({ name, rejected: rejected.map(() => false) })
      }
    }),
  )

  it.effect('crop random tick probability follows the wiki speed-level expression', () =>
    Effect.sync(() => {
      FastCheck.assert(FastCheck.property(
        FastCheck.integer({ min: 10, max: 100 }).map((tenths) => speedOf(tenths / 10)),
        FastCheck.integer({ min: 0, max: 999 }).map((thousandths) => rollOf(thousandths / 1000)),
        (speedLevel, roll) => {
          const expectedProbability = 1 / (Math.floor(25 / speedLevel) + 1)
          const transition = cropAgeAfterRandomTick(ageOf(2), ageOf(7), speedLevel, roll)
          expect(cropGrowthProbability(speedLevel)).toBe(expectedProbability)
          expect(transition).toStrictEqual(roll < expectedProbability
            ? { _tag: 'Grew', age: 3 }
            : { _tag: 'NoChange', reason: 'growthMiss' })
        },
      ))
    }),
  )

  it.effect('crop growth stays within age bounds and rejects an age above the maximum', () =>
    Effect.sync(() => {
      expect(cropAgeAfterRandomTick(ageOf(7), ageOf(7), speedOf(10), rollOf(0))).toStrictEqual({ _tag: 'NoChange', reason: 'mature' })
      expect(cropAgeAfterRandomTick(ageOf(8), ageOf(7), speedOf(10), rollOf(0))).toStrictEqual({ _tag: 'InvalidInput' })
      expect(cropAgeAfterRandomTick(ageOf(0), ageOf(7), speedOf(10), rollOf(0))).toStrictEqual({ _tag: 'Grew', age: 1 })
      expect(cropAgeAfterRandomTick(ageOf(0), ageOf(7), speedOf(1), rollOf(1 / (Math.floor(25 / 1) + 1))))
        .toStrictEqual({ _tag: 'NoChange', reason: 'growthMiss' })
    }),
  )

  it.effect('nether wart grows on a fixed 10% random-tick chance independent of crop speed', () =>
    Effect.gen(function* () {
      const expectedChance = 10 / 100
      FastCheck.assert(FastCheck.property(
        FastCheck.integer({ min: 0, max: 2 }).map(ageOf),
        FastCheck.integer({ min: 0, max: 9999 }).map((value) => rollOf(value / 10000)),
        (age, roll) => {
          expect(netherWartAgeAfterRandomTick(age, roll)).toStrictEqual(roll < expectedChance
            ? { _tag: 'Grew', age: age + 1 }
            : { _tag: 'NoChange', reason: 'growthMiss' })
        },
      ))
      expect(netherWartAgeAfterRandomTick(ageOf(0), rollOf(0.099))).toStrictEqual({ _tag: 'Grew', age: 1 })
      expect(netherWartAgeAfterRandomTick(ageOf(0), rollOf(0.1))).toStrictEqual({ _tag: 'NoChange', reason: 'growthMiss' })
      expect(netherWartAgeAfterRandomTick(ageOf(3), rollOf(0))).toStrictEqual({ _tag: 'NoChange', reason: 'mature' })
      expect(netherWartAgeAfterRandomTick(ageOf(4), rollOf(0))).toStrictEqual({ _tag: 'InvalidInput' })

      const netherWartWorld = memoryWorld([[position, {
        block: blockId('nether_wart_crop'),
        state: { age: 0 },
      }]])
      expect(yield* applyBlockStateRule(netherWartWorld.port, {
        requestId: 'nether-wart-random-tick',
        position,
        operation: { _tag: 'CropRandomTick', roll: rollOf(0.05) },
      })).toMatchObject({ _tag: 'Applied' })
      expect(netherWartWorld.cells.get(keyOf(position))?.state.age).toBe(1)

      const slowSpeedWorld = memoryWorld([[position, {
        block: blockId('nether_wart_crop'),
        state: { age: 0 },
      }]])
      expect(yield* applyBlockStateRule(slowSpeedWorld.port, {
        requestId: 'nether-wart-random-tick-with-slow-speed',
        position,
        operation: { _tag: 'CropRandomTick', speedLevel: speedOf(1), roll: rollOf(0.05) },
      })).toMatchObject({ _tag: 'Applied' })
      expect(slowSpeedWorld.cells.get(keyOf(position))?.state.age).toBe(1)

      const fastSpeedWorld = memoryWorld([[position, {
        block: blockId('nether_wart_crop'),
        state: { age: 0 },
      }]])
      expect(yield* applyBlockStateRule(fastSpeedWorld.port, {
        requestId: 'nether-wart-random-tick-with-fast-speed',
        position,
        operation: { _tag: 'CropRandomTick', speedLevel: speedOf(10), roll: rollOf(0.2) },
      })).toMatchObject({ _tag: 'NoChange', reason: 'growthMiss' })
      expect(fastSpeedWorld.cells.get(keyOf(position))?.state.age).toBe(0)
    }),
  )

  it.effect('crop random ticks distinguish unavailable reads, non-crops, and invalid cell data', () =>
    Effect.gen(function* () {
      const unavailable = scriptedWorld([{ _tag: 'Unavailable', reason: 'ChunkNotLoaded' }])
      expect(yield* applyRuleAt(unavailable.port, {
        _tag: 'CropRandomTick', speedLevel: speedOf(10), roll: rollOf(0),
      })).toStrictEqual({ _tag: 'Unavailable', position, reason: 'ChunkNotLoaded' })

      const unknownBlock = memoryWorld([[position, unregisteredCell]])
      expect(yield* applyRuleAt(unknownBlock.port, {
        _tag: 'CropRandomTick', speedLevel: speedOf(10), roll: rollOf(0),
      })).toStrictEqual(unregisteredBlockAt(position))
      expect(unknownBlock.writes).toHaveLength(0)

      const stone = memoryWorld([[position, { block: blockId('stone'), state: {} }]])
      expect(yield* applyRuleAt(stone.port, {
        _tag: 'CropRandomTick', speedLevel: speedOf(10), roll: rollOf(0),
      })).toStrictEqual({ _tag: 'NotApplicable', block: 'stone' })

      const missingAge = memoryWorld([[position, { block: blockId('wheat_crop'), state: {} }]])
      expect(yield* applyRuleAt(missingAge.port, {
        _tag: 'CropRandomTick', speedLevel: speedOf(10), roll: rollOf(0),
      })).toStrictEqual({ _tag: 'InvalidState', position })

      const missingSpeed = memoryWorld([[position, { block: blockId('wheat_crop'), state: { age: 0 } }]])
      expect(yield* applyRuleAt(missingSpeed.port, { _tag: 'CropRandomTick', roll: rollOf(0) })).toStrictEqual({
        _tag: 'InvalidInput', reason: 'cropSpeedLevel',
      })

      const invalidAge = memoryWorld([[position, { block: blockId('wheat_crop'), state: { age: 8 } }]])
      expect(yield* applyRuleAt(invalidAge.port, {
        _tag: 'CropRandomTick', speedLevel: speedOf(10), roll: rollOf(0),
      })).toStrictEqual({ _tag: 'InvalidInput', reason: 'cropAge' })
    }),
  )

  it.effect('bone meal advances crop age by 2–5 stages and clamps at maturity', () =>
    Effect.sync(() => {
      FastCheck.assert(FastCheck.property(
        FastCheck.integer({ min: 0, max: 7 }).map(ageOf),
        FastCheck.integer({ min: 2, max: 5 }).map(stagesOf),
        (age, stages) => {
          const transition = cropAgeAfterBoneMeal(age, ageOf(7), stages)
          expect(transition).toStrictEqual(age === 7
            ? { _tag: 'NoChange', reason: 'mature' }
            : { _tag: 'Grew', age: Math.min(7, age + stages) })
        },
      ))
      expect(cropAgeAfterBoneMeal(ageOf(8), ageOf(7), stagesOf(2))).toStrictEqual({ _tag: 'InvalidInput' })
      expect(cropAgeAfterBoneMeal(ageOf(2), ageOf(3), stagesOf(5))).toStrictEqual({ _tag: 'Grew', age: 3 })
    }),
  )

  it.effect('door toggle inverts open state and preserves the two-half state', () =>
    Effect.gen(function* () {
      FastCheck.assert(FastCheck.property(FastCheck.boolean(), (open) => {
        expect(doorOpenAfterToggle(open)).toBe(!open)
      }))
      const bottom = doorPlacementState('east', 'right', 'lower')
      const top = doorPlacementState('east', 'right', 'upper')
      const world = memoryWorld([
        [position, { block: blockId('door'), state: bottom }],
        [above(position), { block: blockId('door'), state: top }],
      ])
      const request = { requestId: 'door-toggle', position, operation: { _tag: 'ToggleDoor' } } as const
      expect(yield* applyBlockStateRule(world.port, request)).toMatchObject({ _tag: 'Applied' })
      expect(world.cells.get(keyOf(position))?.state.open).toBe(true)
      expect(world.cells.get(keyOf(above(position)))?.state).toMatchObject({ half: 'upper', open: true })
      expect(yield* applyBlockStateRule(world.port, request)).toMatchObject({ _tag: 'Applied' })
      expect(world.cells.get(keyOf(position))?.state.open).toBe(false)
      expect(world.cells.get(keyOf(above(position)))?.state.open).toBe(false)

      const malformedPair = memoryWorld([
        [position, { block: blockId('door'), state: bottom }],
        [above(position), { block: blockId('door'), state: { facing: 'east', hinge: 'right' } }],
      ])
      expect(yield* applyBlockStateRule(malformedPair.port, request)).toStrictEqual({
        _tag: 'InvalidState', position: above(position),
      })
    }),
  )

  it.effect('door toggle rejects non-doors, unavailable halves, and malformed paired states', () =>
    Effect.gen(function* () {
      const upperPosition = above(position)
      const toggleAt = (port: BlockStateWorldPort, at = position) => applyBlockStateRule(port, {
        requestId: 'toggle-door-validation', position: at, operation: { _tag: 'ToggleDoor' },
      })
      const stone = blockId('stone')

      const nonDoor = memoryWorld([[position, { block: stone, state: {} }]])
      expect(yield* toggleAt(nonDoor.port)).toStrictEqual({ _tag: 'NotApplicable', block: 'stone' })

      const invalidHalf = memoryWorld([[position, doorCell('lower', 'door', {
        facing: 'north', hinge: 'left', half: 'top',
      })]])
      expect(yield* toggleAt(invalidHalf.port)).toStrictEqual({ _tag: 'InvalidState', position })

      const upperBoundary = fixtureBlockPosition(3, Number.MAX_SAFE_INTEGER, -2)
      const boundaryDoor = memoryWorld([[upperBoundary, doorCell('lower')]])
      expect(yield* toggleAt(boundaryDoor.port, upperBoundary)).toStrictEqual({
        _tag: 'InvalidState', position: upperBoundary,
      })

      const unavailableSecondRead = scriptedWorld([
        { _tag: 'Found', cell: doorCell('lower') },
        { _tag: 'Unavailable', reason: 'ChunkNotLoaded' },
      ])
      expect(yield* toggleAt(unavailableSecondRead.port)).toStrictEqual({
        _tag: 'Unavailable', position: upperPosition, reason: 'ChunkNotLoaded',
      })

      const wrongBlock = memoryWorld([
        [position, doorCell('lower')],
        [upperPosition, { block: stone, state: {} }],
      ])
      expect(yield* toggleAt(wrongBlock.port)).toStrictEqual({ _tag: 'InvalidState', position: upperPosition })

      const wrongHalf = memoryWorld([
        [position, doorCell('lower')],
        [upperPosition, doorCell('lower')],
      ])
      expect(yield* toggleAt(wrongHalf.port)).toStrictEqual({ _tag: 'InvalidState', position: upperPosition })

      const invalidLowerStates: ReadonlyArray<BlockStateValues> = [
        { half: 'lower', hinge: 'left' },
        { half: 'lower', facing: 'north' },
        { half: 'lower', facing: 'up', hinge: 'left' },
        { half: 'lower', facing: 'down', hinge: 'left' },
      ]
      for (const state of invalidLowerStates) {
        const paired = memoryWorld([
          [position, { block: blockId('door'), state }],
          [upperPosition, { block: blockId('door'), state: { ...state, half: 'upper' } }],
        ])
        expect(yield* toggleAt(paired.port)).toStrictEqual({ _tag: 'InvalidState', position })
      }

      const wrongFacing = memoryWorld([
        [position, doorCell('lower')],
        [upperPosition, doorCell('upper', 'door', { facing: 'south', hinge: 'left', half: 'upper' })],
      ])
      expect(yield* toggleAt(wrongFacing.port)).toStrictEqual({ _tag: 'InvalidState', position: upperPosition })

      const wrongHinge = memoryWorld([
        [position, doorCell('lower')],
        [upperPosition, doorCell('upper', 'door', { facing: 'north', hinge: 'right', half: 'upper' })],
      ])
      expect(yield* toggleAt(wrongHinge.port)).toStrictEqual({ _tag: 'InvalidState', position: upperPosition })

      const openedDoor = memoryWorld([
        [position, doorCell('lower', 'door_open', { facing: 'east', hinge: 'right', half: 'lower', open: false })],
        [upperPosition, doorCell('upper', 'door_open', { facing: 'east', hinge: 'right', half: 'upper', open: false })],
      ])
      expect(yield* toggleAt(openedDoor.port, upperPosition)).toMatchObject({ _tag: 'Applied' })
      expect(openedDoor.cells.get(keyOf(position))?.state.open).toBe(false)
      expect(openedDoor.cells.get(keyOf(upperPosition))?.state.open).toBe(false)
      expect(openedDoor.cells.get(keyOf(position))?.block).toBe(blockId('door'))
      expect(openedDoor.cells.get(keyOf(upperPosition))?.block).toBe(blockId('door'))
    }),
  )

  it.effect('door placement writes both halves with the requested facing and hinge', () =>
    Effect.gen(function* () {
      const facings: ReadonlyArray<HorizontalBlockStateFacing> = ['north', 'east', 'south', 'west']
      const hinges = ['left', 'right'] as const
      const halves = ['lower', 'upper'] as const
      FastCheck.assert(FastCheck.property(
        FastCheck.constantFrom(...facings),
        FastCheck.constantFrom(...hinges),
        FastCheck.constantFrom(...halves),
        (facing, hinge, half) => {
          expect(doorPlacementState(facing, hinge, half)).toStrictEqual({
            facing, hinge, half, open: false, powered: false,
          })
        },
      ))
      const world = memoryWorld([])
      const outcome = yield* applyBlockStateRule(world.port, {
        requestId: 'door-place',
        position,
        operation: { _tag: 'PlaceDoor', facing: 'south', hinge: 'left' },
      })
      expect(outcome).toMatchObject({ _tag: 'Applied' })
      expect(world.cells.get(keyOf(position))?.state).toMatchObject({
        facing: 'south', hinge: 'left', half: 'lower', open: false,
      })
      expect(world.cells.get(keyOf(above(position)))?.state).toMatchObject({
        facing: 'south', hinge: 'left', half: 'upper', open: false,
      })
    }),
  )

  it.effect('bed placement writes the foot here and the head in the cell ahead', () =>
    Effect.gen(function* () {
      for (const facing of ['north', 'east', 'south', 'west'] as const) {
        const head = step(position, facing)
        const world = memoryWorld([[head, { block: blockId('water'), state: stateOf('water') }]])

        expect(yield* applyRuleAt(world.port, { _tag: 'PlaceBed', facing }), facing).toMatchObject({ _tag: 'Applied' })
        expect(world.writes, facing).toStrictEqual([[
          { position, block: blockId('bed'), state: { facing, occupied: false, part: 'foot' } },
          { position: head, block: blockId('bed'), state: { facing, occupied: false, part: 'head' } },
        ]])
      }
    }),
  )

  it.effect('bed placement writes nothing without two free, readable cells', () =>
    Effect.gen(function* () {
      const placeBed = { _tag: 'PlaceBed', facing: 'east' } as const
      const head = step(position, 'east')
      const stone = { block: blockId('stone'), state: stateOf('stone') }
      for (const cells of [[[position, stone]], [[head, stone]]] as const) {
        const world = memoryWorld(cells)
        expect(yield* applyRuleAt(world.port, placeBed)).toStrictEqual({ _tag: 'InvalidState', position })
        expect(world.writes).toHaveLength(0)
      }

      const world = memoryWorld([])
      for (const missing of [position, head]) {
        const port: BlockStateWorldPort = {
          ...world.port,
          read: (at) => keyOf(at) === keyOf(missing)
            ? Effect.succeed({ _tag: 'Unavailable', reason: 'ChunkNotLoaded' })
            : world.port.read(at),
        }
        expect(yield* applyRuleAt(port, placeBed)).toStrictEqual({
          _tag: 'Unavailable', position: missing, reason: 'ChunkNotLoaded',
        })
      }
      expect(world.writes).toHaveLength(0)
    }),
  )

  it.effect('door placement rejects overflow, occupied cells, failed reads, and unsupported writes', () =>
    Effect.gen(function* () {
      const upperPosition = above(position)
      const placeAt = (port: BlockStateWorldPort, at = position) => applyBlockStateRule(port, {
        requestId: 'place-door-validation',
        position: at,
        operation: { _tag: 'PlaceDoor', facing: 'east', hinge: 'right' },
      })
      const air = { block: blockId('air'), state: stateOf('air') }
      const stone = { block: blockId('stone'), state: stateOf('stone') }

      const upperBoundary = fixtureBlockPosition(3, Number.MAX_SAFE_INTEGER, -2)
      expect(yield* placeAt(memoryWorld([]).port, upperBoundary)).toStrictEqual({
        _tag: 'InvalidState', position: upperBoundary,
      })

      const unavailableLower = scriptedWorld([{ _tag: 'Unavailable', reason: 'OutOfWorld' }])
      expect(yield* placeAt(unavailableLower.port)).toStrictEqual({
        _tag: 'Unavailable', position, reason: 'OutOfWorld',
      })

      const unsupportedUpperRead = scriptedWorld([
        { _tag: 'Found', cell: air },
        { _tag: 'Unsupported', operation: 'readState' },
      ])
      expect(yield* placeAt(unsupportedUpperRead.port)).toStrictEqual({
        _tag: 'Unsupported', operation: 'readState', position: upperPosition,
      })

      const occupiedLower = memoryWorld([[position, stone], [upperPosition, air]])
      expect(yield* placeAt(occupiedLower.port)).toStrictEqual({ _tag: 'InvalidState', position })

      const occupiedUpper = memoryWorld([[position, air], [upperPosition, stone]])
      expect(yield* placeAt(occupiedUpper.port)).toStrictEqual({ _tag: 'InvalidState', position })

      const unsupportedWrite = scriptedWorld([
        { _tag: 'Found', cell: air },
        { _tag: 'Found', cell: air },
      ], { _tag: 'Unsupported', operation: 'writeState' })
      expect(yield* placeAt(unsupportedWrite.port)).toStrictEqual({
        _tag: 'Unsupported', operation: 'writeState', position,
      })
    }),
  )

  it.effect('stair halves follow the clicked face and fixed side-height cases', () =>
    Effect.sync(() => {
      const facings: ReadonlyArray<HorizontalBlockStateFacing> = ['north', 'east', 'south', 'west']
      const placements: ReadonlyArray<Readonly<{
        hitFace: BlockFace
        hitY: number
        half: 'top' | 'bottom'
      }>> = [
        { hitFace: 'up', hitY: 0, half: 'bottom' },
        { hitFace: 'up', hitY: 0.99, half: 'bottom' },
        { hitFace: 'down', hitY: 0, half: 'top' },
        { hitFace: 'down', hitY: 0.99, half: 'top' },
        { hitFace: 'north', hitY: 0.49, half: 'bottom' },
        { hitFace: 'north', hitY: 0.5, half: 'bottom' },
        { hitFace: 'north', hitY: 0.51, half: 'top' },
        { hitFace: 'south', hitY: 0.49, half: 'bottom' },
        { hitFace: 'south', hitY: 0.5, half: 'bottom' },
        { hitFace: 'south', hitY: 0.51, half: 'top' },
        { hitFace: 'east', hitY: 0.49, half: 'bottom' },
        { hitFace: 'east', hitY: 0.5, half: 'bottom' },
        { hitFace: 'east', hitY: 0.51, half: 'top' },
        { hitFace: 'west', hitY: 0.49, half: 'bottom' },
        { hitFace: 'west', hitY: 0.5, half: 'bottom' },
        { hitFace: 'west', hitY: 0.51, half: 'top' },
      ]
      for (const facing of facings) {
        for (const { hitFace, hitY, half } of placements) {
          expect(stairPlacementState(facing, hitFace, hitHeightOf(hitY))).toStrictEqual({
            facing,
            half,
          })
        }
      }
    }),
  )

  it.effect('the registered stage derives all four stair values from vanilla corner rules', () =>
    Effect.gen(function* () {
      const north = offset(position, 0, 0, -1)
      const south = offset(position, 0, 0, 1)
      const cases: ReadonlyArray<Readonly<{
        name: string
        neighbors: ReadonlyArray<readonly [BlockPosition, BlockStateCell]>
        expectedShape: 'straight' | 'outer_left' | 'outer_right' | 'inner_left' | 'inner_right'
      }>> = [
        { name: 'front left', neighbors: [[north, stairCell('west', 'bottom')]], expectedShape: 'outer_left' },
        { name: 'front right', neighbors: [[north, stairCell('east', 'bottom')]], expectedShape: 'outer_right' },
        { name: 'back left', neighbors: [[south, stairCell('west', 'bottom')]], expectedShape: 'inner_left' },
        { name: 'back right', neighbors: [[south, stairCell('east', 'bottom')]], expectedShape: 'inner_right' },
        {
          name: 'front outer shape precedes a back inner shape',
          neighbors: [
            [north, stairCell('west', 'bottom')],
            [south, stairCell('east', 'bottom')],
          ],
          expectedShape: 'outer_left',
        },
        { name: 'opposite half does not make a corner', neighbors: [[north, stairCell('west', 'top')]], expectedShape: 'straight' },
      ]

      for (const testCase of cases) {
        const world = memoryWorld(testCase.neighbors)
        const results = yield* runRuleAtRegisteredStage(world.port, {
          _tag: 'PlaceStairs', block: 'oak_stairs', facing: 'north', hitFace: 'up', hitY: hitHeightOf(0.5),
        }, position, `place-stairs-${testCase.name}`)
        expect(results, testCase.name).toMatchObject([{ outcome: { _tag: 'Applied' } }])
        expect(world.cells.get(keyOf(position))?.state, testCase.name).toMatchObject({
          facing: 'north', half: 'bottom', shape: testCase.expectedShape, waterlogged: false,
        })
      }

      const rotatedOuterLeftCases: ReadonlyArray<Readonly<{
        facing: HorizontalBlockStateFacing
        candidateFacing: HorizontalBlockStateFacing
      }>> = [
        { facing: 'east', candidateFacing: 'north' },
        { facing: 'south', candidateFacing: 'east' },
        { facing: 'west', candidateFacing: 'south' },
      ]
      for (const testCase of rotatedOuterLeftCases) {
        const world = memoryWorld([[step(position, testCase.facing), stairCell(testCase.candidateFacing, 'bottom')]])
        const results = yield* runRuleAtRegisteredStage(world.port, {
          _tag: 'PlaceStairs', block: 'purpur_stairs', facing: testCase.facing, hitFace: 'up', hitY: hitHeightOf(0.5),
        }, position, `place-stairs-${testCase.facing}-outer-left`)
        expect(results).toMatchObject([{ outcome: { _tag: 'Applied' } }])
        expect(world.cells.get(keyOf(position))?.state).toMatchObject({
          facing: testCase.facing, half: 'bottom', shape: 'outer_left', waterlogged: false,
        })
      }

      const frontBlocked = memoryWorld([
        [north, stairCell('west', 'bottom')],
        [offset(position, 1), stairCell('north', 'bottom')],
        [south, stairCell('west', 'bottom')],
      ])
      const blockedResults = yield* runRuleAtRegisteredStage(frontBlocked.port, {
        _tag: 'PlaceStairs', block: 'oak_stairs', facing: 'north', hitFace: 'up', hitY: hitHeightOf(0.5),
      }, position, 'place-stairs-front-blocked')
      expect(blockedResults).toMatchObject([{ outcome: { _tag: 'Applied' } }])
      expect(frontBlocked.cells.get(keyOf(position))?.state.shape).toBe('inner_left')

      const oppositeHalfBlocker = memoryWorld([
        [north, stairCell('west', 'bottom')],
        [offset(position, 1), stairCell('north', 'top')],
      ])
      const oppositeBlockerResults = yield* runRuleAtRegisteredStage(oppositeHalfBlocker.port, {
        _tag: 'PlaceStairs', block: 'oak_stairs', facing: 'north', hitFace: 'up', hitY: hitHeightOf(0.5),
      }, position, 'place-stairs-opposite-half-blocker')
      expect(oppositeBlockerResults).toMatchObject([{ outcome: { _tag: 'Applied' } }])
      expect(oppositeHalfBlocker.cells.get(keyOf(position))?.state.shape).toBe('outer_left')

      const backBlocked = memoryWorld([
        [south, stairCell('east', 'bottom')],
        [offset(position, 1), stairCell('north', 'bottom')],
      ])
      const backBlockedResults = yield* runRuleAtRegisteredStage(backBlocked.port, {
        _tag: 'PlaceStairs', block: 'oak_stairs', facing: 'north', hitFace: 'up', hitY: hitHeightOf(0.5),
      }, position, 'place-stairs-back-blocked')
      expect(backBlockedResults).toMatchObject([{ outcome: { _tag: 'Applied' } }])
      expect(backBlocked.cells.get(keyOf(position))?.state.shape).toBe('straight')
    }),
  )

  it.effect('source water waterlogs placed stairs while flowing water does not', () =>
    Effect.gen(function* () {
      for (const testCase of [
        { level: 0, waterlogged: true },
        { level: 6, waterlogged: false },
      ] as const) {
        const world = memoryWorld([[position, { block: blockId('water'), state: { level: testCase.level } }]])
        const results = yield* runRuleAtRegisteredStage(world.port, {
          _tag: 'PlaceStairs', block: 'purpur_stairs', facing: 'west', hitFace: 'up', hitY: hitHeightOf(0.5),
        }, position, `place-waterlogged-${testCase.level}`)
        expect(results).toMatchObject([{ outcome: { _tag: 'Applied' } }])
        expect(world.cells.get(keyOf(position))?.state).toMatchObject({
          facing: 'west', half: 'bottom', shape: 'straight', waterlogged: testCase.waterlogged,
        })
      }
    }),
  )

  it.effect('placing a stair refreshes a same-half adjacent stair in one write and preserves its waterlogged state', () =>
    Effect.gen(function* () {
      const oldStair = offset(position, 0, 0, 1)
      const world = memoryWorld([[oldStair, stairCell('north', 'bottom', 'straight', 'oak_stairs', { waterlogged: true })]])
      const results = yield* runRuleAtRegisteredStage(world.port, {
        _tag: 'PlaceStairs', block: 'purpur_stairs', facing: 'east', hitFace: 'up', hitY: hitHeightOf(0.5),
      }, position, 'place-next-to-stair')

      expect(results).toMatchObject([{ outcome: { _tag: 'Applied' } }])
      expect(world.cells.get(keyOf(position))?.state).toMatchObject({
        facing: 'east', half: 'bottom', shape: 'straight', waterlogged: false,
      })
      expect(world.cells.get(keyOf(oldStair))?.state).toMatchObject({
        facing: 'north', half: 'bottom', shape: 'outer_right', waterlogged: true,
      })
      expect(world.writes).toHaveLength(1)
      expect(world.writes[0]?.map(({ position: editPosition }) => keyOf(editPosition))).toStrictEqual([
        keyOf(position), keyOf(oldStair),
      ])
    }),
  )

  it.effect('refreshing after a stair removal restores straight shape and preserves its other state', () =>
    Effect.gen(function* () {
      const oldStair = offset(position, 0, 0, 1)
      const world = memoryWorld([[oldStair, stairCell('north', 'bottom', 'outer_right', 'oak_stairs', { waterlogged: true })]])
      const results = yield* runRuleAtRegisteredStage(world.port, {
        _tag: 'RefreshStairShapes',
      }, position, 'remove-neighbor-stair')
      expect(results).toMatchObject([{ outcome: { _tag: 'Applied' } }])
      expect(world.cells.get(keyOf(oldStair))?.state).toMatchObject({
        facing: 'north', half: 'bottom', shape: 'straight', waterlogged: true,
      })
      expect(world.writes).toHaveLength(1)

      const noStairs = memoryWorld([])
      expect(yield* runRuleAtRegisteredStage(noStairs.port, {
        _tag: 'RefreshStairShapes',
      }, position, 'refresh-without-stairs')).toStrictEqual([{
        requestId: 'refresh-without-stairs',
        outcome: { _tag: 'NoChange', reason: 'unchanged' },
      }])
      expect(noStairs.writes).toHaveLength(0)
    }),
  )

  it.effect('stair rules return typed results for state-port failures', () =>
    Effect.gen(function* () {
      const placeOperation = {
        _tag: 'PlaceStairs', block: 'oak_stairs', facing: 'north', hitFace: 'up', hitY: hitHeightOf(0.5),
      } as const
      const unsupportedTarget = scriptedWorld([{ _tag: 'Unsupported', operation: 'readState' }])
      expect(yield* runRuleAtRegisteredStage(unsupportedTarget.port, placeOperation, position, 'stairs-read-unsupported'))
        .toStrictEqual([{ requestId: 'stairs-read-unsupported', outcome: {
          _tag: 'Unsupported', operation: 'readState', position,
        } }])
      const unavailableTarget = scriptedWorld([{ _tag: 'Unavailable', reason: 'OutOfWorld' }])
      expect(yield* runRuleAtRegisteredStage(unavailableTarget.port, placeOperation, position, 'stairs-read-unavailable'))
        .toStrictEqual([{ requestId: 'stairs-read-unavailable', outcome: {
          _tag: 'Unavailable', position, reason: 'OutOfWorld',
        } }])

      const north = offset(position, 0, 0, -1)
      const unsupportedCandidate = scriptedWorld([
        { _tag: 'Found', cell: { block: blockId('air'), state: {} } },
        { _tag: 'Unsupported', operation: 'readState' },
      ])
      expect(yield* runRuleAtRegisteredStage(unsupportedCandidate.port, placeOperation, position, 'stairs-candidate-unsupported'))
        .toStrictEqual([{ requestId: 'stairs-candidate-unsupported', outcome: {
          _tag: 'Unsupported', operation: 'readState', position: north,
        } }])

      const south = offset(position, 0, 0, 1)
      const unsupportedBackCandidate = scriptedWorld([
        { _tag: 'Found', cell: { block: blockId('air'), state: {} } },
        { _tag: 'Found', cell: { block: blockId('air'), state: {} } },
        { _tag: 'Unsupported', operation: 'readState' },
      ])
      expect(yield* runRuleAtRegisteredStage(unsupportedBackCandidate.port, placeOperation, position, 'stairs-back-unsupported'))
        .toStrictEqual([{ requestId: 'stairs-back-unsupported', outcome: {
          _tag: 'Unsupported', operation: 'readState', position: south,
        } }])

      const east = offset(position, 1)
      const unsupportedCheckedSide = scriptedWorld([
        { _tag: 'Found', cell: { block: blockId('air'), state: {} } },
        { _tag: 'Found', cell: stairCell('west', 'bottom') },
        { _tag: 'Unsupported', operation: 'readState' },
      ])
      expect(yield* runRuleAtRegisteredStage(unsupportedCheckedSide.port, placeOperation, position, 'stairs-side-unsupported'))
        .toStrictEqual([{ requestId: 'stairs-side-unsupported', outcome: {
          _tag: 'Unsupported', operation: 'readState', position: east,
        } }])

      const malformedCandidate = memoryWorld([[north, {
        block: blockId('oak_stairs'), state: { facing: 'up', half: 'bottom' },
      }]])
      expect(yield* runRuleAtRegisteredStage(malformedCandidate.port, placeOperation, position, 'stairs-invalid-neighbor'))
        .toStrictEqual([{ requestId: 'stairs-invalid-neighbor', outcome: { _tag: 'InvalidState', position: north } }])

      const malformedBlocker = memoryWorld([
        [north, stairCell('west', 'bottom')],
        [east, { block: blockId('oak_stairs'), state: { facing: 'up', half: 'bottom' } }],
      ])
      expect(yield* runRuleAtRegisteredStage(malformedBlocker.port, placeOperation, position, 'stairs-invalid-blocker'))
        .toStrictEqual([{ requestId: 'stairs-invalid-blocker', outcome: { _tag: 'InvalidState', position: east } }])

      const malformedAdjacent = memoryWorld([[east, {
        block: blockId('purpur_stairs'), state: { facing: 'north' },
      }]])
      expect(yield* runRuleAtRegisteredStage(malformedAdjacent.port, placeOperation, position, 'stairs-invalid-adjacent'))
        .toStrictEqual([{ requestId: 'stairs-invalid-adjacent', outcome: { _tag: 'InvalidState', position: east } }])

      const edge = blockPosition(BlockAxis(Number.MAX_SAFE_INTEGER), BlockAxis(64), BlockAxis(0))
      const edgeCandidate = yield* runRuleAtRegisteredStage(memoryWorld([]).port, {
        ...placeOperation, facing: 'east',
      }, edge, 'stairs-edge-candidate')
      expect(edgeCandidate).toStrictEqual([{ requestId: 'stairs-edge-candidate', outcome: { _tag: 'InvalidState', position: edge } }])

      const edgeNorth = step(edge, 'north')
      const edgeCheckedSide = memoryWorld([[edgeNorth, stairCell('west', 'bottom')]])
      expect(yield* runRuleAtRegisteredStage(edgeCheckedSide.port, placeOperation, edge, 'stairs-edge-checked-side'))
        .toStrictEqual([{ requestId: 'stairs-edge-checked-side', outcome: { _tag: 'InvalidState', position: edge } }])

      const edgeNeighborScan = yield* runRuleAtRegisteredStage(memoryWorld([]).port, placeOperation, edge, 'stairs-edge-neighbor-scan')
      expect(edgeNeighborScan).toStrictEqual([{ requestId: 'stairs-edge-neighbor-scan', outcome: { _tag: 'InvalidState', position: edge } }])

      const eastStair = step(position, 'east')
      const diagonal = step(eastStair, 'north')
      const stairWithUnreadableShapeCandidate = memoryWorld([[eastStair, stairCell('north', 'bottom')]])
      const unreadableShapePort: BlockStateWorldPort = {
        ...stairWithUnreadableShapeCandidate.port,
        read: (at) => keyOf(at) === keyOf(diagonal)
          ? Effect.succeed({ _tag: 'Unsupported', operation: 'readState' })
          : stairWithUnreadableShapeCandidate.port.read(at),
      }
      expect(yield* runRuleAtRegisteredStage(unreadableShapePort, placeOperation, position, 'stairs-neighbor-shape-unsupported'))
        .toStrictEqual([{ requestId: 'stairs-neighbor-shape-unsupported', outcome: {
          _tag: 'Unsupported', operation: 'readState', position: diagonal,
        } }])

      const occupiedTarget = memoryWorld([[position, { block: blockId('stone'), state: {} }]])
      expect(yield* runRuleAtRegisteredStage(occupiedTarget.port, placeOperation, position, 'stairs-occupied-target'))
        .toStrictEqual([{ requestId: 'stairs-occupied-target', outcome: { _tag: 'InvalidState', position } }])

      const unsupportedWrite = memoryWorld([])
      const noWritePort: BlockStateWorldPort = {
        ...unsupportedWrite.port,
        write: () => Effect.succeed({ _tag: 'Unsupported', operation: 'writeState' }),
      }
      expect(yield* runRuleAtRegisteredStage(noWritePort, placeOperation, position, 'stairs-write-unsupported'))
        .toStrictEqual([{ requestId: 'stairs-write-unsupported', outcome: {
          _tag: 'Unsupported', operation: 'writeState', position,
        } }])

      const refreshReadFailure = scriptedWorld([{ _tag: 'Unavailable', reason: 'ChunkNotLoaded' }])
      expect(yield* runRuleAtRegisteredStage(refreshReadFailure.port, {
        _tag: 'RefreshStairShapes',
      }, position, 'stairs-refresh-read-unavailable')).toStrictEqual([{ requestId: 'stairs-refresh-read-unavailable', outcome: {
        _tag: 'Unavailable', position: offset(position, 0, 0, -1), reason: 'ChunkNotLoaded',
      } }])

      const refreshWriteFailure = memoryWorld([[south, stairCell('north', 'bottom', 'outer_right')]])
      const noRefreshWritePort: BlockStateWorldPort = {
        ...refreshWriteFailure.port,
        write: () => Effect.succeed({ _tag: 'Unsupported', operation: 'writeState' }),
      }
      expect(yield* runRuleAtRegisteredStage(noRefreshWritePort, {
        _tag: 'RefreshStairShapes',
      }, position, 'stairs-refresh-write-unsupported')).toStrictEqual([{ requestId: 'stairs-refresh-write-unsupported', outcome: {
        _tag: 'Unsupported', operation: 'writeState', position,
      } }])
    }),
  )

  it.effect('sapling stages advance once before tree placement, and bone meal succeeds 45% of the time', () =>
    Effect.sync(() => {
      const treeSpaceCases = [
        { treeSpace: { _tag: 'Available' }, expected: { _tag: 'TreeRequired' } },
        { treeSpace: { _tag: 'Blocked' }, expected: { _tag: 'NoChange', reason: 'blocked' } },
        { treeSpace: { _tag: 'OutOfWorld' }, expected: { _tag: 'NoChange', reason: 'outOfWorld' } },
        { treeSpace: { _tag: 'ChunkNotLoaded' }, expected: { _tag: 'NoChange', reason: 'chunkNotLoaded' } },
      ] as const satisfies ReadonlyArray<Readonly<{ treeSpace: SaplingTreeSpaceStatus; expected: object }>>
      FastCheck.assert(FastCheck.property(
        FastCheck.integer({ min: 0, max: 1 }).map(stageOf),
        FastCheck.integer({ min: 0, max: 9999 }).map((value) => rollOf(value / 10000)),
        FastCheck.constantFrom(...treeSpaceCases),
        (stage, roll, treeSpaceCase) => {
          const chance = 1 / 7
          const expected = treeSpaceCase.treeSpace._tag === 'OutOfWorld' || treeSpaceCase.treeSpace._tag === 'ChunkNotLoaded'
            ? treeSpaceCase.expected
            : roll >= chance
              ? { _tag: 'NoChange', reason: 'growthMiss' }
              : stage === 0
                ? { _tag: 'Advanced', stage: 1 }
                : treeSpaceCase.expected
          expect(saplingStageAfterGrowthAttempt(stage, roll, treeSpaceCase.treeSpace)).toStrictEqual(expected)
        },
      ))
      FastCheck.assert(FastCheck.property(
        FastCheck.integer({ min: 0, max: 1 }).map(stageOf),
        FastCheck.integer({ min: 0, max: 9999 }).map((value) => rollOf(value / 10000)),
        FastCheck.boolean(),
        (stage, roll, treeSpaceAvailable) => {
          const expected = roll >= 0.45
            ? { _tag: 'NoChange', reason: 'growthMiss' }
            : stage === 0
              ? { _tag: 'Advanced', stage: 1 }
              : treeSpaceAvailable
                ? { _tag: 'TreeRequired' }
                : { _tag: 'NoChange', reason: 'blocked' }
          expect(saplingStageAfterBoneMeal(stage, roll, treeSpaceAvailable)).toStrictEqual(expected)
        },
      ))
      const naturalGrowthChance = 1 / 7
      expect(saplingStageAfterGrowthAttempt(stageOf(0), rollOf(naturalGrowthChance - Number.EPSILON), { _tag: 'Available' }))
        .toStrictEqual({ _tag: 'Advanced', stage: 1 })
      expect(saplingStageAfterGrowthAttempt(stageOf(0), rollOf(naturalGrowthChance), { _tag: 'Available' }))
        .toStrictEqual({ _tag: 'NoChange', reason: 'growthMiss' })
      expect(saplingStageAfterBoneMeal(stageOf(0), rollOf(0.4499), true)).toStrictEqual({ _tag: 'Advanced', stage: 1 })
      expect(saplingStageAfterBoneMeal(stageOf(0), rollOf(0.45), true)).toStrictEqual({ _tag: 'NoChange', reason: 'growthMiss' })
      expect(saplingStageAfterGrowthAttempt(stageOf(1), rollOf(0), { _tag: 'Blocked' })).toStrictEqual({ _tag: 'NoChange', reason: 'blocked' })
      expect(saplingStageAfterGrowthAttempt(stageOf(1), rollOf(0), { _tag: 'OutOfWorld' })).toStrictEqual({ _tag: 'NoChange', reason: 'outOfWorld' })
      expect(saplingStageAfterGrowthAttempt(stageOf(1), rollOf(0), { _tag: 'ChunkNotLoaded' })).toStrictEqual({ _tag: 'NoChange', reason: 'chunkNotLoaded' })
      expect(saplingStageAfterGrowthAttempt(stageOf(0), rollOf(0), { _tag: 'OutOfWorld' })).toStrictEqual({ _tag: 'NoChange', reason: 'outOfWorld' })
      expect(saplingStageAfterGrowthAttempt(stageOf(0), rollOf(0), { _tag: 'ChunkNotLoaded' })).toStrictEqual({ _tag: 'NoChange', reason: 'chunkNotLoaded' })
      expect(saplingStageAfterGrowthAttempt(stageOf(1), rollOf(0), { _tag: 'Available' })).toStrictEqual({ _tag: 'TreeRequired' })
    }),
  )

  it.effect('the state port advances crops and saplings, rejects nether wart bone meal, and grows plants on grass', () =>
    Effect.gen(function* () {
      const netherWartPosition = fixtureBlockPosition(3, 64, -3)
      const world = memoryWorld([
        [position, { block: blockId('wheat_crop'), state: { age: 0 } }],
        [fixtureBlockPosition(4, 64, -2), { block: blockId('sapling'), state: { stage: 0 } }],
        [fixtureBlockPosition(5, 64, -2), { block: blockId('grass_block'), state: stateOf('grass_block') }],
        [netherWartPosition, { block: blockId('nether_wart_crop'), state: { age: 0 } }],
      ])
      const cropOutcome = yield* applyBlockStateRule(world.port, {
        requestId: 'crop-tick', position,
        operation: { _tag: 'CropRandomTick', speedLevel: speedOf(10), roll: rollOf(0) },
      })
      expect(cropOutcome).toMatchObject({ _tag: 'Applied' })
      expect(world.cells.get(keyOf(position))?.state.age).toBe(1)

      const saplingPosition = fixtureBlockPosition(4, 64, -2)
      const saplingOutcome = yield* applyBlockStateRule(world.port, {
        requestId: 'sapling-tick', position: saplingPosition,
        operation: { _tag: 'SaplingGrowthAttempt', roll: rollOf(0), treeSpace: { _tag: 'Available' } },
      })
      expect(saplingOutcome).toMatchObject({ _tag: 'Applied' })
      expect(world.cells.get(keyOf(saplingPosition))?.state.stage).toBe(1)

      expect(yield* applyBlockStateRule(world.port, {
        requestId: 'nether-wart-bone-meal', position: netherWartPosition,
        operation: { _tag: 'BoneMeal', cropStages: stagesOf(2), saplingRoll: rollOf(0), treeSpaceAvailable: true },
      })).toStrictEqual({ _tag: 'NotApplicable', block: 'nether_wart_crop' })
      expect(world.cells.get(keyOf(netherWartPosition))?.state.age).toBe(0)

      const grassPosition = fixtureBlockPosition(5, 64, -2)
      const grassOutcome = yield* applyBlockStateRule(world.port, {
        requestId: 'grass-bone-meal', position: grassPosition,
        operation: { _tag: 'BoneMeal', cropStages: stagesOf(2), saplingRoll: rollOf(0), treeSpaceAvailable: true },
      })
      expect(grassOutcome).toStrictEqual({
        _tag: 'Applied',
        edits: [{ position: fixtureBlockPosition(5, 65, -2), block: blockId('tall_grass'), state: stateOf('tall_grass') }],
      })
    }),
  )

  it.effect('sapling growth attempts report every state transition through the rule port', () =>
    Effect.gen(function* () {
      const saplingAtStage = (stage: 0 | 1) => memoryWorld([[position, {
        block: blockId('sapling'), state: { stage },
      }]])

      const growthMiss = saplingAtStage(0)
      expect(yield* applyRuleAt(growthMiss.port, {
        _tag: 'SaplingGrowthAttempt', roll: rollOf(1 / 7), treeSpace: { _tag: 'Available' },
      })).toStrictEqual({ _tag: 'NoChange', reason: 'growthMiss' })

      const blockedAtStageOne = saplingAtStage(1)
      expect(yield* applyRuleAt(blockedAtStageOne.port, {
        _tag: 'SaplingGrowthAttempt', roll: rollOf(0), treeSpace: { _tag: 'Blocked' },
      })).toStrictEqual({ _tag: 'NoChange', reason: 'blocked' })

      const treeRequired = saplingAtStage(1)
      expect(yield* applyRuleAt(treeRequired.port, {
        _tag: 'SaplingGrowthAttempt', roll: rollOf(0), treeSpace: { _tag: 'Available' },
      })).toMatchObject({ _tag: 'Applied' })
      expect(treeRequired.cells.get(keyOf(position))?.block).toBe(blockId('oak_log'))

      const missingStage = memoryWorld([[position, { block: blockId('sapling'), state: {} }]])
      expect(yield* applyRuleAt(missingStage.port, {
        _tag: 'SaplingGrowthAttempt', roll: rollOf(0), treeSpace: { _tag: 'Available' },
      })).toStrictEqual({ _tag: 'InvalidState', position })

      const notSapling = memoryWorld([[position, { block: blockId('stone'), state: {} }]])
      expect(yield* applyRuleAt(notSapling.port, {
        _tag: 'SaplingGrowthAttempt', roll: rollOf(0), treeSpace: { _tag: 'Available' },
      })).toStrictEqual({ _tag: 'NotApplicable', block: 'stone' })

      const unknownBlock = memoryWorld([[position, unregisteredCell]])
      expect(yield* applyRuleAt(unknownBlock.port, {
        _tag: 'SaplingGrowthAttempt', roll: rollOf(0), treeSpace: { _tag: 'Available' },
      })).toStrictEqual(unregisteredBlockAt(position))
      expect(unknownBlock.writes).toHaveLength(0)

      const blockDecodeFailure = memoryWorld([[position, { block: blockId('sapling'), state: { stage: 1 } }]])
      expect(yield* applyRuleAt(blockDecodeFailure.port, {
        _tag: 'SaplingGrowthAttempt',
        roll: rollOf(0),
        treeSpace: {
          _tag: 'BlockTypeDecodeFailed',
          position,
          block: BlockId(65_535),
          failure: { _tag: 'UnregisteredBlockId' },
        },
      })).toStrictEqual({
        _tag: 'BlockTypeDecodeFailed',
        position,
        block: BlockId(65_535),
        failure: { _tag: 'UnregisteredBlockId' },
      })

      const unreadable = scriptedWorld([{ _tag: 'Unavailable', reason: 'ChunkNotLoaded' }])
      expect(yield* applyRuleAt(unreadable.port, {
        _tag: 'SaplingGrowthAttempt', roll: rollOf(0), treeSpace: { _tag: 'Available' },
      })).toStrictEqual({ _tag: 'Unavailable', position, reason: 'ChunkNotLoaded' })
    }),
  )

  describe('growing an oak', () => {
    const over = (rise: number, dx = 0, dz = 0) => fixtureBlockPosition(position.x + dx, position.y + rise, position.z + dz)
    const sapling = [position, { block: blockId('sapling'), state: { stage: stageOf(1) } }] as const
    const grow = (port: BlockStateWorldPort, saplingRoll = 0) =>
      applyRuleAt(port, { _tag: 'BoneMeal', cropStages: stagesOf(2), saplingRoll: rollOf(saplingRoll), treeSpaceAvailable: true })

    it.effect('replaces the sapling with a trunk of four to six logs under one layer of leaves', () => Effect.gen(function* () {
      for (const [roll, height] of [[0, 4], [0.2, 5], [0.44, 6]] as const) {
        const { port, cells, writes } = memoryWorld([sapling])
        expect(yield* grow(port, roll)).toMatchObject({ _tag: 'Applied' })
        const of = (type: BlockType) => [...cells].filter(([, { block }]) => block === blockId(type)).map(([key]) => key)
        expect(of('oak_log')).toEqual(Array.from({ length: height }, (_, rise) => keyOf(over(rise))))
        expect(of('oak_leaves')).toHaveLength(20)
        expect(of('oak_leaves')).toContain(keyOf(over(height - 1, 2, 1)))
        expect(of('oak_leaves')).not.toContain(keyOf(over(height - 1, 2, 2)))
        expect(writes).toHaveLength(1)
      }
    }))

    it.effect('grows through leaves and leaves other blocks beside the crown alone', () => Effect.gen(function* () {
      const { port, cells } = memoryWorld([
        sapling,
        [over(2), { block: blockId('oak_leaves'), state: stateOf('oak_leaves') }],
        [over(3, 1), { block: blockId('stone'), state: {} }],
      ])
      expect(yield* grow(port)).toMatchObject({ _tag: 'Applied' })
      expect(cells.get(keyOf(over(2)))?.block).toBe(blockId('oak_log'))
      expect(cells.get(keyOf(over(3, 1)))?.block).toBe(blockId('stone'))
    }))

    it.effect('grows through each new species of leaves', () => Effect.gen(function* () {
      for (const type of ['spruce_leaves', 'jungle_leaves', 'acacia_leaves'] as const) {
        const { port, cells } = memoryWorld([sapling, [over(2), { block: blockId(type), state: stateOf(type) }]])
        expect(yield* grow(port)).toMatchObject({ _tag: 'Applied' })
        expect(cells.get(keyOf(over(2)))?.block).toBe(blockId('oak_log'))
      }
    }))

    it.effect('does not grow into a block, an unloaded chunk or the top of the world', () => Effect.gen(function* () {
      const blocked = memoryWorld([sapling, [over(3), { block: blockId('stone'), state: {} }]])
      expect(yield* grow(blocked.port)).toStrictEqual({ _tag: 'NoChange', reason: 'blocked' })
      expect(blocked.writes).toHaveLength(0)

      const unknown = memoryWorld([sapling, [over(1), unregisteredCell]])
      expect(yield* grow(unknown.port)).toStrictEqual(unregisteredBlockAt(over(1)))

      for (const [hidden, reading, reason] of [
        [over(3, 2, 1), 'ChunkNotLoaded', 'chunkNotLoaded'],
        [over(3), 'OutOfWorld', 'outOfWorld'],
      ] as const) {
        const { port, writes } = memoryWorld([sapling])
        const partial: BlockStateWorldPort = {
          ...port,
          read: (at) => keyOf(at) === keyOf(hidden) ? Effect.succeed({ _tag: 'Unavailable', reason: reading }) : port.read(at),
        }
        expect(yield* grow(partial)).toStrictEqual({ _tag: 'NoChange', reason })
        expect(writes).toHaveLength(0)
      }
    }))
  })

  it.effect('bone meal on grass brings up grass and flowers on free grass blocks near it', () => Effect.gen(function* () {
    const grass = { block: blockId('grass_block'), state: stateOf('grass_block') }
    const field = Array.from({ length: 81 }, (_, index) =>
      [fixtureBlockPosition(position.x + index % 9 - 4, position.y + (index % 9 > 6 ? 1 : 0), position.z + Math.floor(index / 9) - 4), grass] as const)
    const grown = new Set<BlockType>()
    for (const roll of [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7]) {
      const { port, cells } = memoryWorld(field)
      const outcome = yield* applyRuleAt(port, {
        _tag: 'BoneMeal', cropStages: stagesOf(2), saplingRoll: rollOf(roll), treeSpaceAvailable: true,
      })
      expect(outcome._tag).toBe('Applied')
      if (outcome._tag !== 'Applied') continue
      expect(cells.get(keyOf(fixtureBlockPosition(position.x, position.y + 1, position.z)))?.block).toBe(blockId('tall_grass'))
      for (const edit of outcome.edits) {
        expect(Math.max(Math.abs(edit.position.x - position.x), Math.abs(edit.position.z - position.z))).toBeLessThanOrEqual(3)
        const ground = fixtureBlockPosition(edit.position.x, edit.position.y - 1, edit.position.z)
        expect(cells.get(keyOf(ground))?.block).toBe(blockId('grass_block'))
        for (const type of ['tall_grass', 'dandelion', 'poppy'] as const) if (edit.block === blockId(type)) grown.add(type)
      }
    }
    expect([...grown].sort()).toEqual(['dandelion', 'poppy', 'tall_grass'])

    const covered = memoryWorld([[position, grass], [fixtureBlockPosition(position.x, position.y + 1, position.z), { block: blockId('stone'), state: {} }]])
    expect(yield* applyRuleAt(covered.port, {
      _tag: 'BoneMeal', cropStages: stagesOf(2), saplingRoll: rollOf(0), treeSpaceAvailable: true,
    })).toStrictEqual({ _tag: 'NoChange', reason: 'blocked' })
  }))

  it.effect('bone meal handles supported crop and sapling states', () =>
    Effect.gen(function* () {
      const applyBoneMealAt = (port: BlockStateWorldPort, cropStages = stagesOf(2), saplingRoll = rollOf(0)) =>
        applyRuleAt(port, {
          _tag: 'BoneMeal', cropStages, saplingRoll, treeSpaceAvailable: true,
        })

      const unavailable = scriptedWorld([{ _tag: 'Unavailable', reason: 'OutOfWorld' }])
      expect(yield* applyBoneMealAt(unavailable.port)).toStrictEqual({
        _tag: 'Unavailable', position, reason: 'OutOfWorld',
      })

      const missingSaplingStage = memoryWorld([[position, { block: blockId('sapling'), state: {} }]])
      expect(yield* applyBoneMealAt(missingSaplingStage.port)).toStrictEqual({ _tag: 'InvalidState', position })

      const advancedSapling = memoryWorld([[position, { block: blockId('sapling'), state: { stage: 0 } }]])
      expect(yield* applyBoneMealAt(advancedSapling.port)).toMatchObject({ _tag: 'Applied' })
      expect(advancedSapling.cells.get(keyOf(position))?.state.stage).toBe(1)

      const missedSapling = memoryWorld([[position, { block: blockId('sapling'), state: { stage: 1 } }]])
      expect(yield* applyRuleAt(missedSapling.port, {
        _tag: 'BoneMeal', cropStages: stagesOf(2), saplingRoll: rollOf(0.45), treeSpaceAvailable: true,
      })).toStrictEqual({ _tag: 'NoChange', reason: 'growthMiss' })

      const blockedSapling = memoryWorld([[position, { block: blockId('sapling'), state: { stage: 1 } }]])
      expect(yield* applyRuleAt(blockedSapling.port, {
        _tag: 'BoneMeal', cropStages: stagesOf(2), saplingRoll: rollOf(0), treeSpaceAvailable: false,
      })).toStrictEqual({ _tag: 'NoChange', reason: 'blocked' })

      const treeRequiredSapling = memoryWorld([[position, { block: blockId('sapling'), state: { stage: 1 } }]])
      expect(yield* applyBoneMealAt(treeRequiredSapling.port)).toMatchObject({ _tag: 'Applied' })
      expect(treeRequiredSapling.cells.get(keyOf(position))?.block).toBe(blockId('oak_log'))

      const missingCropAge = memoryWorld([[position, { block: blockId('wheat_crop'), state: {} }]])
      expect(yield* applyBoneMealAt(missingCropAge.port)).toStrictEqual({ _tag: 'InvalidState', position })

      const invalidCropAge = memoryWorld([[position, { block: blockId('wheat_crop'), state: { age: 8 } }]])
      expect(yield* applyBoneMealAt(invalidCropAge.port)).toStrictEqual({
        _tag: 'InvalidInput', reason: 'cropAge',
      })

      const matureCrop = memoryWorld([[position, { block: blockId('wheat_crop'), state: { age: 7 } }]])
      expect(yield* applyBoneMealAt(matureCrop.port)).toStrictEqual({ _tag: 'NoChange', reason: 'mature' })

      const grownCrop = memoryWorld([[position, { block: blockId('wheat_crop'), state: { age: 0 } }]])
      expect(yield* applyRuleAt(grownCrop.port, {
        _tag: 'BoneMeal', cropStages: stagesOf(3), saplingRoll: rollOf(0), treeSpaceAvailable: false,
      })).toMatchObject({ _tag: 'Applied' })
      expect(grownCrop.cells.get(keyOf(position))?.state.age).toBe(3)

      const unknownBlock = memoryWorld([[position, unregisteredCell]])
      expect(yield* applyBoneMealAt(unknownBlock.port)).toStrictEqual(unregisteredBlockAt(position))
      expect(unknownBlock.writes).toHaveLength(0)
    }),
  )

  it.effect('door and stair rules report an unregistered block id read instead of treating it as a non-matching block', () =>
    Effect.gen(function* () {
      const upperPosition = above(position)
      const toggleAt = (port: BlockStateWorldPort, at = position) =>
        applyRuleAt(port, { _tag: 'ToggleDoor' }, at)
      const expectNoWrite = (
        world: Readonly<{ writes: ReadonlyArray<ReadonlyArray<BlockStateEdit>> }>,
        name: string,
      ) => expect(world.writes, name).toHaveLength(0)

      const unknownLowerDoor = memoryWorld([[position, unregisteredCell]])
      expect(yield* toggleAt(unknownLowerDoor.port)).toStrictEqual(unregisteredBlockAt(position))
      expectNoWrite(unknownLowerDoor, 'toggle lower')

      const unknownUpperPartner = memoryWorld([[position, doorCell('lower')], [upperPosition, unregisteredCell]])
      expect(yield* toggleAt(unknownUpperPartner.port)).toStrictEqual(unregisteredBlockAt(upperPosition))
      expectNoWrite(unknownUpperPartner, 'toggle upper partner')

      const unknownLowerPartner = memoryWorld([[position, unregisteredCell], [upperPosition, doorCell('upper')]])
      expect(yield* toggleAt(unknownLowerPartner.port, upperPosition)).toStrictEqual(unregisteredBlockAt(position))
      expectNoWrite(unknownLowerPartner, 'toggle lower partner')

      const placeDoor = { _tag: 'PlaceDoor', facing: 'east', hinge: 'right' } as const
      const unknownDoorTarget = memoryWorld([[position, unregisteredCell]])
      expect(yield* applyRuleAt(unknownDoorTarget.port, placeDoor)).toStrictEqual(unregisteredBlockAt(position))
      expectNoWrite(unknownDoorTarget, 'place door lower')

      const unknownDoorUpper = memoryWorld([[upperPosition, unregisteredCell]])
      expect(yield* applyRuleAt(unknownDoorUpper.port, placeDoor)).toStrictEqual(unregisteredBlockAt(upperPosition))
      expectNoWrite(unknownDoorUpper, 'place door upper')

      const placeStairs = {
        _tag: 'PlaceStairs', block: 'oak_stairs', facing: 'north', hitFace: 'up', hitY: hitHeightOf(0.5),
      } as const
      const north = step(position, 'north')
      const east = step(position, 'east')
      const stairCases: ReadonlyArray<Readonly<{
        name: string
        cells: ReadonlyArray<readonly [BlockPosition, BlockStateCell]>
        failedAt: BlockPosition
      }>> = [
        { name: 'target', cells: [[position, unregisteredCell]], failedAt: position },
        { name: 'front corner candidate', cells: [[north, unregisteredCell]], failedAt: north },
        {
          name: 'corner checked side',
          cells: [[north, stairCell('west', 'bottom')], [east, unregisteredCell]],
          failedAt: east,
        },
        { name: 'adjacent stair scan', cells: [[east, unregisteredCell]], failedAt: east },
      ]
      for (const testCase of stairCases) {
        const world = memoryWorld(testCase.cells)
        expect(yield* applyRuleAt(world.port, placeStairs), testCase.name)
          .toStrictEqual(unregisteredBlockAt(testCase.failedAt))
        expectNoWrite(world, `place stairs ${testCase.name}`)
      }

      const unknownRefreshNeighbor = memoryWorld([[north, unregisteredCell]])
      expect(yield* applyRuleAt(unknownRefreshNeighbor.port, { _tag: 'RefreshStairShapes' }))
        .toStrictEqual(unregisteredBlockAt(north))
      expectNoWrite(unknownRefreshNeighbor, 'refresh neighbor')

      const diagonal = step(east, 'north')
      const unknownRefreshShapeCandidate = memoryWorld([[east, stairCell('north', 'bottom')], [diagonal, unregisteredCell]])
      expect(yield* applyRuleAt(unknownRefreshShapeCandidate.port, { _tag: 'RefreshStairShapes' }))
        .toStrictEqual(unregisteredBlockAt(diagonal))
      expectNoWrite(unknownRefreshShapeCandidate, 'refresh neighbor shape candidate')
    }),
  )

  it.effect('the registered stage reports a typed missing-port failure instead of installing an unsupported adapter', () =>
    Effect.gen(function* () {
      const state = yield* makeGameplayFrameState
      const stage = makeBlockStateRulesStage(state, undefined)
      yield* requestBlockStateRule(state, 'overworld', {
        requestId: 'door-unsupported',
        position,
        operation: { _tag: 'ToggleDoor' },
      })
      yield* requestBlockStateRule(state, 'overworld', {
        requestId: 'door-place-unsupported',
        position,
        operation: { _tag: 'PlaceDoor', facing: 'north', hinge: 'left' },
      })
      yield* requestBlockStateRule(state, 'overworld', {
        requestId: 'stair-place-unsupported',
        position,
        operation: { _tag: 'PlaceStairs', block: 'oak_stairs', facing: 'east', hitFace: 'up', hitY: hitHeightOf(0.5) },
      })
      yield* requestBlockStateRule(state, 'overworld', {
        requestId: 'crop-tick-unsupported',
        position,
        operation: { _tag: 'CropRandomTick', speedLevel: speedOf(10), roll: rollOf(0) },
      })
      yield* requestBlockStateRule(state, 'overworld', {
        requestId: 'sapling-tick-unsupported',
        position,
        operation: { _tag: 'SaplingGrowthAttempt', roll: rollOf(0), treeSpace: { _tag: 'Available' } },
      })
      yield* requestBlockStateRule(state, 'overworld', {
        requestId: 'bone-meal-unsupported',
        position,
        operation: { _tag: 'BoneMeal', cropStages: stagesOf(2), saplingRoll: rollOf(0), treeSpaceAvailable: true },
      })
      yield* stage.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))
      expect(yield* drainBlockStateRuleResults(state)).toStrictEqual([{
        requestId: 'door-unsupported',
        outcome: { _tag: 'PortUnavailable', position },
      }, {
        requestId: 'door-place-unsupported',
        outcome: { _tag: 'PortUnavailable', position },
      }, {
        requestId: 'stair-place-unsupported',
        outcome: { _tag: 'PortUnavailable', position },
      }, {
        requestId: 'crop-tick-unsupported',
        outcome: { _tag: 'PortUnavailable', position },
      }, {
        requestId: 'sapling-tick-unsupported',
        outcome: { _tag: 'PortUnavailable', position },
      }, {
        requestId: 'bone-meal-unsupported',
        outcome: { _tag: 'PortUnavailable', position },
      }])
    }),
  )

  it.effect('the worldgen adapter exposes the missing write as a typed result', () =>
    Effect.gen(function* () {
      const store = {
        getBlock: () => Effect.succeed({ _tag: 'Block', block: blockId('oak_stairs') } as const),
      } as unknown as ChunkStoreApi
      const port = blockStateWorldPortForChunkStore(store)
      expect(yield* port.read(position)).toStrictEqual({
        _tag: 'Unsupported', operation: 'readState', block: blockId('oak_stairs'),
      })
      expect(yield* port.write([{ position, block: blockId('oak_stairs'), state: stateOf('oak_stairs') }]))
        .toStrictEqual({ _tag: 'Unsupported', operation: 'writeState' })
    }),
  )

  it.effect('the worldgen adapter reports an unloaded read as unavailable', () =>
    Effect.gen(function* () {
      const store = {
        getBlock: () => Effect.succeed({ _tag: 'ChunkNotLoaded' } as const),
      } as unknown as ChunkStoreApi
      expect(yield* blockStateWorldPortForChunkStore(store).read(position))
        .toStrictEqual({ _tag: 'Unavailable', reason: 'ChunkNotLoaded' })
    }),
  )

  it.effect('the registered state stage reports an out-of-world read as unavailable', () =>
    Effect.gen(function* () {
      const state = yield* makeGameplayFrameState
      const port: BlockStateWorldPort = {
        read: () => Effect.succeed({ _tag: 'Unavailable', reason: 'OutOfWorld' }),
        write: () => Effect.succeed({ _tag: 'Written' }),
      }
      const stage = makeBlockStateRulesStage(state, { forDimension: () => port })
      yield* requestBlockStateRule(state, 'overworld', {
        requestId: 'out-of-world-state-read',
        position,
        operation: { _tag: 'ToggleDoor' },
      })

      yield* stage.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* drainBlockStateRuleResults(state)).toStrictEqual([{
        requestId: 'out-of-world-state-read',
        outcome: { _tag: 'Unavailable', position, reason: 'OutOfWorld' },
      }])
    }),
  )
})

describe('redstone components', () => {
  it.effect('writes each component with its default state and the chosen facing', () => Effect.gen(function* () {
    for (const block of REDSTONE_COMPONENT_TYPES) {
      const world = memoryWorld([])
      const outcome = yield* applyRuleAt(world.port, { _tag: 'PlaceRedstoneComponent', block, facing: 'east' })
      expect(outcome._tag).toBe('Applied')
      expect(world.cells.get(keyOf(position))).toEqual({
        block: blockId(block),
        state: { ...stateOf(block), facing: 'east' },
      })
    }
  }))

  it.effect('refuses an occupied cell', () => Effect.gen(function* () {
    const world = memoryWorld([[position, { block: blockId('stone'), state: {} }]])
    const outcome = yield* applyRuleAt(world.port, { _tag: 'PlaceRedstoneComponent', block: 'repeater', facing: 'east' })
    expect(outcome._tag).toBe('InvalidState')
    expect(world.writes).toEqual([])
  }))

  it.effect('cycles the repeater delay through four steps', () => Effect.gen(function* () {
    const world = memoryWorld([[position, { block: blockId('repeater'), state: stateOf('repeater') }]])
    const delays: Array<number | undefined> = []
    for (let turn = 0; turn < 4; turn += 1) {
      yield* applyRuleAt(world.port, { _tag: 'CycleRepeaterDelay' })
      delays.push(world.cells.get(keyOf(position))?.state.delay)
    }
    expect(delays).toEqual([2, 3, 4, 1])
  }))

  it.effect('toggles the comparator mode both ways', () => Effect.gen(function* () {
    const world = memoryWorld([[position, { block: blockId('comparator'), state: stateOf('comparator') }]])
    yield* applyRuleAt(world.port, { _tag: 'ToggleComparatorMode' })
    expect(world.cells.get(keyOf(position))?.state.mode).toBe('subtract')
    yield* applyRuleAt(world.port, { _tag: 'ToggleComparatorMode' })
    expect(world.cells.get(keyOf(position))?.state.mode).toBe('compare')
  }))

  it.effect('leaves another block and a stateless cell alone', () => Effect.gen(function* () {
    for (const [tag, block] of [['CycleRepeaterDelay', 'repeater'], ['ToggleComparatorMode', 'comparator']] as const) {
      const other = memoryWorld([[position, { block: blockId('stone'), state: {} }]])
      expect((yield* applyRuleAt(other.port, { _tag: tag }))._tag).toBe('NotApplicable')
      const stateless = memoryWorld([[position, { block: blockId(block), state: {} }]])
      expect((yield* applyRuleAt(stateless.port, { _tag: tag }))._tag).toBe('InvalidState')
      expect(stateless.writes).toEqual([])
    }
  }))

  it('faces components the way mx-redstone reads them', () => {
    const aim = { facing: 'north', hitFace: 'west' } as const
    const facing = (block: (typeof REDSTONE_COMPONENT_TYPES)[number], extra: object = {}) =>
      redstonePlacementFacing(block, { ...aim, ...extra })
    expect(facing('repeater')).toBe('north')
    expect(facing('comparator', { verticalLook: 'down' })).toBe('north')
    expect(facing('observer')).toBe('north')
    expect(facing('observer', { verticalLook: 'up' })).toBe('up')
    for (const block of ['piston', 'sticky_piston', 'dispenser', 'dropper'] as const) {
      expect(facing(block)).toBe('south')
      expect(facing(block, { verticalLook: 'down' })).toBe('up')
    }
    expect(facing('hopper')).toBe('east')
    expect(facing('hopper', { hitFace: 'up' })).toBe('down')
    expect(facing('hopper', { hitFace: 'down' })).toBe('down')
    expect(facing('redstone_wall_torch')).toBe('west')
  })
})

it.effect('reports an unreadable cell for every redstone component rule', () => Effect.gen(function* () {
  const port: BlockStateWorldPort = {
    ...memoryWorld([]).port,
    read: () => Effect.succeed({ _tag: 'Unavailable', reason: 'ChunkNotLoaded' }),
  }
  for (const operation of [
    { _tag: 'PlaceRedstoneComponent', block: 'repeater', facing: 'east' },
    { _tag: 'CycleRepeaterDelay' },
    { _tag: 'ToggleComparatorMode' },
  ] as const) {
    expect(yield* applyRuleAt(port, operation)).toMatchObject({ _tag: 'Unavailable', reason: 'ChunkNotLoaded' })
  }
}))
