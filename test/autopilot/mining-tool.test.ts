import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, RandomSeed, blockIdOf, blockPosition } from '@nerima-games/mc-kernel'
import { HOTBAR_START, PlayerStorageSnapshotSchema } from '@nerima-games/mc-sim'
import { Effect, Option } from 'effect'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { getMiningProgressFraction, requestBlockMining } from '../../src/stages/registration-core.js'
import { position } from '../support/coordinate-fixtures.js'
import { executeHeadless, makeExecutorState } from '../../apps/progression-bot/headless-executor.js'

const idle = { movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false }

describe('headless mining tool', () => {
  it.effect('uses the requested slot only when supplied to the mining operation', () => Effect.gen(function* () {
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const target = blockPosition(BlockAxis(2), BlockAxis(65), BlockAxis(2))
    const make = (hotbar = false) => Effect.gen(function* () {
      const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: new Map([['2,65,2', stone], ['2,63,4', stone]]), loaded: ['0,0'] }, spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 } })
      yield* world.inventory.add('wooden_pickaxe', 1)
      if (hotbar) yield* world.inventory.moveStack(0, HOTBAR_START)
      const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), { forDimension: () => world.chunkStore })
      const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
      const slotIndex = storage.state.inventory.slots.findIndex((slot) => slot?.item === 'wooden_pickaxe')
      expect(slotIndex).toBeGreaterThanOrEqual(0)
      return { runtime, slotIndex, world }
    })
    const hand = yield* make()
    yield* hand.runtime.tick({ ...idle, mine: true, viewpoint: { yawRadians: 0, pitchRadians: 0.056 } })
    const handProgress = yield* getMiningProgressFraction(hand.runtime.state)
    expect(hand.slotIndex).toBeLessThan(HOTBAR_START)
    expect((yield* hand.world.inventory.moveStack(hand.slotIndex, HOTBAR_START))._tag).toBe('Moved')
    const actualStorage = yield* hand.runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    expect(actualStorage.state.inventory.slots[hand.slotIndex]?.item).toBe('wooden_pickaxe')
    expect(actualStorage.state.inventory.slots[HOTBAR_START]).toBeUndefined()
    expect(yield* executeHeadless(hand.runtime, { forDimension: () => hand.world.chunkStore }, { _tag: 'Select', location: { _tag: 'Inventory', slotIndex: hand.slotIndex } }, makeExecutorState())).toEqual({ _tag: 'Completed', selected: { _tag: 'Inventory', slotIndex: HOTBAR_START } })
    const tool = yield* make()
    yield* requestBlockMining(tool.runtime.state, { position: target, dimension: 'overworld', toolLocation: { _tag: 'Inventory', slotIndex: tool.slotIndex } })
    yield* tool.runtime.tick(idle)
    const toolProgress = yield* getMiningProgressFraction(tool.runtime.state)
    expect(handProgress).toBeGreaterThan(0)
    expect(toolProgress).toBeGreaterThan(handProgress)
    const bot = yield* make(true)
    const stores = { forDimension: () => bot.world.chunkStore }
    const selected = makeExecutorState()
    const location = { _tag: 'Inventory' as const, slotIndex: bot.slotIndex }
    expect(yield* executeHeadless(bot.runtime, stores, { _tag: 'Select', location }, selected)).toEqual({ _tag: 'Completed', selected: location })
    expect(yield* executeHeadless(bot.runtime, stores, { _tag: 'Select', location: { _tag: 'Inventory', slotIndex: -1 } }, selected)).toEqual({ _tag: 'Failed', reason: 'Unavailable' })
    expect(yield* executeHeadless(bot.runtime, stores, { _tag: 'Break', target }, selected)).toEqual({ _tag: 'Completed' })
    expect((yield* bot.runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state.inventory.slots.some((slot) => slot?.item === 'cobblestone')).toBe(true)
  }))
})
