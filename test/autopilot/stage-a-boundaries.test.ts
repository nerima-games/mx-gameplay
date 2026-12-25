import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, EntityId, RandomSeed, StackCount, WorldPositionSchema, blockIdOf, blockPosition, type ItemType } from '@nerima-games/mc-kernel'
import { EntityKind, PlayerServiceSnapshotSchema, PlayerStorageSnapshotSchema, itemStack, storageFromInventory } from '@nerima-games/mc-sim'
import { Effect, Option, Result, Schema } from 'effect'
import { startAutopilot } from '../../src/autopilot/decide.js'
import { startExploration } from '../../src/autopilot/explore.js'
import { observeForAutopilot, type AutopilotObservation } from '../../src/autopilot/observation.js'
import { decideGroupA } from '../../src/autopilot/stages/a.js'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { GoalStageId } from '../../src/domain/goal-catalog.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { emptySlots } from '../support/inventory-service-double.js'
import { position } from '../support/coordinate-fixtures.js'

describe('group A decisions at observation boundaries', () => {
  it.effect('preserves missing resources, observation limits, and completed evidence', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 } })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), { forDimension: () => world.chunkStore })
    const frame = yield* runtime.observe
    const player = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
    const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    const vitals = (yield* runtime.state.survivalHunger.snapshot).vitals
    const base = yield* observeForAutopilot({ tick: frame.tick, pose: player.state.pose, storage: storage.state, vitals, time: frame.time, goals: {}, entities: [], getBlock: world.chunkStore.getBlock })
    const memory = (end: string) => startAutopilot({ start: GoalStageId(end), end: GoalStageId(end) }, RandomSeed(1))
    const observation = (items: ReadonlyArray<ItemType>, blocks: AutopilotObservation['blocks'] = []): AutopilotObservation => {
      const slots = [...emptySlots()]
      items.forEach((item, index) => { slots[index] = Result.getOrThrow(itemStack(item, StackCount(1))) })
      return { ...base, storage: storageFromInventory({ slots }), blocks }
    }
    const block = (name: 'stone' | 'oak_log' | 'furnace' | 'crafting_table', x: number, y: number, z: number) => ({ position: blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z)), block: Option.getOrThrow(blockIdOf(name)) })
    const furnace = block('furnace', 2, 64, 3)
    const table = block('crafting_table', 2, 64, 3)
    const selected = { _tag: 'Inventory' as const, slotIndex: 0 }
    expect(decideGroupA({ ...memory('eat-meat'), eating: { item: 'cooked_beef', count: StackCount(1) } }, observation(['cooked_beef']))).toMatchObject({ _tag: 'GaveUp' })
    expect(decideGroupA(memory('eat-meat'), observation(['cooked_beef']))).toMatchObject({ _tag: 'GaveUp', reason: 'NoWalkableFloor' })
    expect(decideGroupA({ ...memory('cook-meat'), selected }, observation(['furnace']))).toMatchObject({ _tag: 'GaveUp', reason: 'NoPlacementSpace' })
    expect(decideGroupA({ ...memory('cook-meat'), selected }, observation(['furnace'], [block('stone', 2, 63, 4), block('stone', 2, 63, 3), block('stone', 2, 64, 3)]))).toMatchObject({ _tag: 'GaveUp', reason: 'NoPlacementSpace' })
    expect(decideGroupA({ ...memory('cook-meat'), smeltPhase: 'fuel' }, observation([], [furnace]))).toMatchObject({ _tag: 'GaveUp', reason: 'NoFuel' })
    expect(decideGroupA(memory('cook-meat'), observation([], [furnace]))).toMatchObject({ _tag: 'GaveUp', reason: 'NoVisibleAnimal' })
    const animal = { id: EntityId('cow'), kind: EntityKind('cow'), position: Schema.decodeUnknownSync(WorldPositionSchema)({ x: 3, y: 64, z: 4, dimension: 'overworld' }) }
    const weapons = { ...observation(['wooden_sword', 'stone_sword']), entities: [animal] }
    expect(decideGroupA(memory('raw-meat'), weapons)).toMatchObject({ _tag: 'Continue', intent: { _tag: 'Select', location: { _tag: 'Inventory', slotIndex: 1 } } })
    expect(decideGroupA({ ...memory('raw-meat'), selected: { _tag: 'Inventory', slotIndex: 1 } }, weapons)).toMatchObject({ _tag: 'Continue', intent: { _tag: 'Attack', target: animal.id } })
    expect(decideGroupA(memory('cook-meat'), { ...weapons, blocks: [furnace] })).toMatchObject({ _tag: 'Continue', intent: { _tag: 'Select', location: { _tag: 'Inventory', slotIndex: 1 } } })
    expect(decideGroupA(memory('animal'), { ...observation([]), entities: [animal] })).toMatchObject({ _tag: 'Finished' })
    const strayed = { ...observation([], [furnace]), entities: [{ ...animal, position: Schema.decodeUnknownSync(WorldPositionSchema)({ x: 2.5, y: 64, z: 2.5, dimension: 'overworld' }) }] }
    for (const end of ['raw-meat', 'cook-meat']) {
      expect(decideGroupA(memory(end), strayed)).toMatchObject({ _tag: 'Continue', intent: { _tag: 'Walk', destination: { x: 2.5, y: 64, z: 3.25 } } })
      expect(decideGroupA({ ...memory(end), exploration: startExploration(strayed) }, strayed)).toMatchObject({ _tag: 'Continue', intent: { _tag: 'Attack', target: animal.id } })
    }
    expect(decideGroupA(memory('raw-meat'), observation(['beef']))).toMatchObject({ _tag: 'Finished' })
    expect(decideGroupA(memory('stone-pickaxe'), observation(['wooden_pickaxe', 'oak_log'], [table]))).toMatchObject({ _tag: 'Continue', intent: { _tag: 'Craft' } })
    expect(decideGroupA({ ...memory('cobblestone'), selected }, observation(['wooden_pickaxe']))).toMatchObject({ _tag: 'GaveUp', reason: 'NoVisibleStone' })
    expect(decideGroupA({ ...memory('wooden-pickaxe'), selected }, observation(['crafting_table']))).toMatchObject({ _tag: 'GaveUp', reason: 'NoPlacementSpace' })
    expect(decideGroupA(memory('wooden-pickaxe'), observation([], [table]))).toMatchObject({ _tag: 'GaveUp', reason: 'NoVisibleLog' })
    expect(decideGroupA({ ...memory('wooden-pickaxe'), selected }, observation(['crafting_table'], [block('stone', 1, 63, 3), block('stone', 1, 64, 4)]))).toMatchObject({ _tag: 'Continue', intent: { _tag: 'Place' } })
    const near = block('oak_log', 2, 65, 3), far = block('oak_log', 2, 65, 1)
    expect(decideGroupA(memory('crafting-table'), observation([], [far, near]))).toMatchObject({ _tag: 'Continue', intent: { _tag: 'Break', target: near.position } })
    expect(decideGroupA(memory('crafting-table'), observation([]))).toMatchObject({ _tag: 'GaveUp', reason: 'NoVisibleLog' })
    expect(decideGroupA(memory('crafting-table'), observation(['oak_log'], [table]))).toMatchObject({ _tag: 'Continue', intent: { _tag: 'Craft' } })
  }))
})
