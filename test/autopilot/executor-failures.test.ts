import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, BlockId, RandomSeed, blockIdOf, blockPosition } from '@nerima-games/mc-kernel'
import { craftGrid, itemStack, ReplicatedOwnerUnknown } from '@nerima-games/mc-sim'
import { Effect, Option, Result } from 'effect'
import { executeHeadless } from '../../apps/progression-bot/headless-executor.js'
import { runProgressionBot } from '../../apps/progression-bot/main.js'
import { appendDroppedItemSpawns, DroppedItemOwnerSnapshotSchema, droppedItemSpawnMetadataFromStack } from '../../src/domain/entities/dropped-item.js'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { GoalStageId } from '../../src/domain/goal-catalog.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_DROPPED_ITEMS_OWNER_ID, GAMEPLAY_PLAYER_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { position } from '../support/coordinate-fixtures.js'

const target = blockPosition(BlockAxis(2), BlockAxis(65), BlockAxis(2))
const setup = Effect.gen(function* () {
  const log = Option.getOrThrow(blockIdOf('oak_log'))
  const stone = Option.getOrThrow(blockIdOf('stone'))
  const world = yield* makeInMemoryWorld<MobBehaviour>({
    world: { blocks: new Map([['2,65,2', log], ['2,63,4', stone]]), loaded: ['0,0'] },
    spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 },
  })
  const stores = { forDimension: () => world.chunkStore }
  const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), stores)
  return { world, stores, runtime }
})

describe('headless executor failures', () => {
  it.effect('rejects unsupported actions and absent blocks', () => Effect.gen(function* () {
    const { runtime, stores } = yield* setup
    const grid = Result.getOrThrow(craftGrid(1, 1, ['oak_log']))
    expect(yield* executeHeadless(runtime, stores, { _tag: 'Craft', grid })).toEqual({ _tag: 'Failed', reason: 'MissingItems' })
    expect(yield* executeHeadless(runtime, stores, { _tag: 'UseItem' })).toEqual({ _tag: 'Failed', reason: 'MissingItems' })
    expect(yield* executeHeadless(runtime, stores, { _tag: 'Break', target: blockPosition(BlockAxis(3), BlockAxis(65), BlockAxis(2)) })).toEqual({ _tag: 'Failed', reason: 'Unavailable' })
  }))

  it.effect('reports timeout when the target remains intact', () => Effect.gen(function* () {
    const { runtime, stores, world } = yield* setup
    const bedrock = Option.getOrThrow(blockIdOf('bedrock'))
    yield* world.chunkStore.setBlock(target, bedrock)
    expect(yield* executeHeadless(runtime, stores, { _tag: 'Break', target })).toEqual({ _tag: 'TimedOut' })
    expect(yield* world.chunkStore.getBlock(target)).toMatchObject({ _tag: 'Block', block: bedrock })
  }))

  it.effect('retains tick failure through the bot decision', () => Effect.gen(function* () {
    const { runtime, stores } = yield* setup
    const cause = new ReplicatedOwnerUnknown({ ownerId: GAMEPLAY_PLAYER_OWNER_ID })
    const broken = { ...runtime, tick: () => Effect.fail(cause) }
    const expected = { _tag: 'Failed', reason: 'Blocked', cause }
    expect(yield* executeHeadless(broken, stores, { _tag: 'Break', target })).toEqual(expected)
    expect(yield* runProgressionBot(broken, stores, { start: GoalStageId('logs'), end: GoalStageId('logs') }, RandomSeed(42))).toMatchObject({ _tag: 'GaveUp', reason: 'ActionFailed', outcome: expected })
  }))

  it.effect('retains failures from player and drop snapshots', () => Effect.gen(function* () {
    const { runtime, stores, world } = yield* setup
    const cause = new ReplicatedOwnerUnknown({ ownerId: GAMEPLAY_PLAYER_OWNER_ID })
    const playerFailure = { ...runtime, coordinator: { ...runtime.coordinator, snapshot: () => Effect.fail(cause) } }
    expect(yield* executeHeadless(playerFailure, stores, { _tag: 'Break', target })).toEqual({ _tag: 'Failed', reason: 'Unavailable', cause })
    const dropFailure = { ...runtime, coordinator: { ...runtime.coordinator, snapshot: (owner: Parameters<typeof runtime.coordinator.snapshot>[0], schema: Parameters<typeof runtime.coordinator.snapshot>[1]) => owner === GAMEPLAY_DROPPED_ITEMS_OWNER_ID ? Effect.fail(cause) : runtime.coordinator.snapshot(owner, schema) }, tick: () => Effect.asVoid(world.chunkStore.setBlock(target, BlockId(0))) }
    expect(yield* executeHeadless(dropFailure, stores, { _tag: 'Break', target })).toEqual({ _tag: 'Failed', reason: 'Unavailable', cause })
  }))

  it.effect('retains the failure of the pickup tick', () => Effect.gen(function* () {
    const { runtime, stores, world } = yield* setup
    const cause = new ReplicatedOwnerUnknown({ ownerId: GAMEPLAY_PLAYER_OWNER_ID })
    const drops = yield* runtime.coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema)
    const stack = Result.getOrThrow(itemStack('oak_log', 1))
    const metadata = Result.getOrThrow(droppedItemSpawnMetadataFromStack(stack, null))
    const state = Result.getOrThrow(appendDroppedItemSpawns(drops.state, [{ item: stack.item, count: stack.count, at: position(2.5, 64, 4.5), dimension: 'overworld', ...metadata }], drops.revision))
    yield* runtime.coordinator.commit({ expectedRevision: drops.revision, expectedDimensions: [], changes: [{ ownerId: GAMEPLAY_DROPPED_ITEMS_OWNER_ID, state }] })
    const broken = { ...runtime, tick: (input: Parameters<typeof runtime.tick>[0]) => input.mine ? Effect.asVoid(world.chunkStore.setBlock(target, BlockId(0))) : Effect.fail(cause) }
    expect(yield* executeHeadless(broken, stores, { _tag: 'Break', target })).toEqual({ _tag: 'Failed', reason: 'Blocked', cause })
  }))
})
