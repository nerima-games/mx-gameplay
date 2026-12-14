import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, EntityId, RandomSeed, WorldPositionSchema, blockIdOf, blockPosition } from '@nerima-games/mc-kernel'
import { PlayerStorageSnapshotSchema } from '@nerima-games/mc-sim'
import { Effect, Option, Schema } from 'effect'
import { runProgressionBot } from '../../apps/progression-bot/main.js'
import { decideAutopilot, startAutopilot } from '../../src/autopilot/decide.js'
import { observeForAutopilot } from '../../src/autopilot/observation.js'
import { PlayerServiceSnapshotSchema } from '@nerima-games/mc-sim'
import { GAMEPLAY_PLAYER_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { GoalStageId } from '../../src/domain/goal-catalog.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { position } from '../support/coordinate-fixtures.js'

describe('progression bot', () => {
  it.effect('observes and mines three logs without item grants or position replacement', () => Effect.gen(function* () {
    const log = Option.getOrThrow(blockIdOf('oak_log'))
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks: new Map([['2,65,2', log], ['2,65,1', log], ['2,65,0', log], ['2,63,4', stone]]), loaded: ['0,0'] },
      spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 },
    })
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), stores)
    const start = (yield* runtime.observe).pose.feetPosition
    const result = yield* runProgressionBot(runtime, stores, { start: GoalStageId('logs'), end: GoalStageId('logs') }, RandomSeed(42))
    expect(result._tag).toBe('Finished')
    expect((yield* runtime.observe).pose.feetPosition).toEqual(start)
    for (const z of [2, 1, 0]) expect(yield* world.chunkStore.getBlock(blockPosition(BlockAxis(2), BlockAxis(65), BlockAxis(z)))).toMatchObject({ _tag: 'Block', block: 0 })
    const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    expect(storage.state.inventory.slots.filter((slot) => slot?.item === 'oak_log').reduce((sum, slot) => sum + (slot?.count ?? 0), 0)).toBe(3)
  }))

  it.effect('does not observe a log hidden behind a wall and retains action failure', () => Effect.gen(function* () {
    const log = Option.getOrThrow(blockIdOf('oak_log'))
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks: new Map([['2,65,1', log], ['2,65,2', stone], ['2,63,4', stone]]), loaded: ['0,0'] },
      spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 },
    })
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), stores)
    const player = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
    const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    const frame = yield* runtime.observe
    const vitals = (yield* runtime.state.survivalHunger.snapshot).vitals
    const observation = yield* observeForAutopilot({ tick: frame.tick, pose: player.state.pose, storage: storage.state, vitals, time: frame.time, goals: {}, entities: [], getBlock: world.chunkStore.getBlock })
    expect(observation.blocks.some((block) => block.block === log)).toBe(false)
    const entity = (id: string, x: number, z: number, dimension: 'overworld' | 'nether', y = 65) => ({ id: EntityId(id), position: Schema.decodeUnknownSync(WorldPositionSchema)({ x, y, z, dimension }) })
    const entities = [entity('visible', 3, 4, 'overworld'), entity('hidden', 2.5, 1, 'overworld'), entity('far', 15, 4, 'overworld'), entity('other', 3, 4, 'nether'), entity('near-boundary', 7.4, 4.5, 'overworld', 65.62), entity('outside-boundary', 7.6, 4.5, 'overworld', 65.62)]
    const withEntities = yield* observeForAutopilot({ tick: frame.tick, pose: player.state.pose, storage: storage.state, vitals, time: frame.time, goals: {}, entities, getBlock: world.chunkStore.getBlock })
    expect(withEntities.entities.map((item) => item.id)).toEqual([EntityId('visible'), EntityId('near-boundary')])
    const memory = startAutopilot({ start: GoalStageId('logs'), end: GoalStageId('logs') }, RandomSeed(42))
    const cause = { kind: 'original failure' }
    expect(decideAutopilot(memory, observation, { _tag: 'Failed', reason: 'Blocked', cause })).toMatchObject({ _tag: 'GaveUp', reason: 'ActionFailed', outcome: { _tag: 'Failed', reason: 'Blocked', cause } })
    expect(decideAutopilot(memory, observation, undefined)).toMatchObject({ _tag: 'GaveUp', reason: 'NoVisibleLog' })
    const unsupported = startAutopilot({ start: GoalStageId('planks'), end: GoalStageId('planks') }, RandomSeed(42))
    expect(decideAutopilot(unsupported, observation, undefined)).toMatchObject({ _tag: 'GaveUp', reason: 'UnsupportedObjective' })
  }))
})
