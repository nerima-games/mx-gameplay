import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, RandomSeed, StackCount, blockIdOf, blockPosition, type ItemType } from '@nerima-games/mc-kernel'
import { itemStack, storageFromInventory, PlayerServiceSnapshotSchema, PlayerStorageSnapshotSchema } from '@nerima-games/mc-sim'
import { Effect, Option, Result } from 'effect'
import { decideAutopilot, startAutopilot } from '../../src/autopilot/decide.js'
import { observeForAutopilot } from '../../src/autopilot/observation.js'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { GoalStageId } from '../../src/domain/goal-catalog.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { position } from '../support/coordinate-fixtures.js'
import { emptySlots } from '../support/inventory-service-double.js'

const setup = Effect.gen(function* () {
  const world = yield* makeInMemoryWorld<MobBehaviour>({ spawnPose: { feetPosition: position(2.5, 64, 6.5), yawRadians: 0, pitchRadians: 0 } })
  const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), { forDimension: () => world.chunkStore })
  const frame = yield* runtime.observe
  const player = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
  const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
  const vitals = (yield* runtime.state.survivalHunger.snapshot).vitals
  return yield* observeForAutopilot({ tick: frame.tick, pose: player.state.pose, storage: storage.state, vitals, time: frame.time, goals: {}, entities: [], getBlock: world.chunkStore.getBlock })
})
const block = (name: Parameters<typeof blockIdOf>[0], x: number, y: number, z: number) => ({ position: blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z)), block: Option.getOrThrow(blockIdOf(name)) })
const memory = (end: string) => startAutopilot({ start: GoalStageId(end), end: GoalStageId(end) }, RandomSeed(1))
const stock = (items: ReadonlyArray<readonly [ItemType, number]>) => {
  const slots = [...emptySlots()]
  items.forEach(([item, count], index) => { slots[index] = Result.getOrThrow(itemStack(item, StackCount(count))) })
  return storageFromInventory({ slots })
}

describe('group C decision boundaries', () => {
  it.effect('reports a missing gravel source and missing portal site', () => Effect.gen(function* () {
    const base = yield* setup
    expect(decideAutopilot(memory('flint-and-steel'), { ...base, blocks: [], storage: stock([['iron_ingot', 1]]) }, undefined)).toMatchObject({ _tag: 'GaveUp', reason: 'NoVisibleGravel' })
    expect(decideAutopilot(memory('portal-frame'), { ...base, blocks: [], storage: stock([['obsidian', 10], ['flint_and_steel', 1]]) }, undefined)).toMatchObject({ _tag: 'GaveUp', reason: 'NoPlacementSpace' })
  }))
  it.effect('walks to the lowest visible cell of a lit portal', () => Effect.gen(function* () {
    const base = yield* setup
    const blocks = [block('nether_portal', 2, 65, 4), block('nether_portal', 2, 64, 4)]
    expect(decideAutopilot(memory('enter-nether'), { ...base, blocks }, undefined)).toMatchObject({ intent: { _tag: 'Walk', destination: { x: 2.5, y: 64, z: 4.5 } } })
  }))
})

describe('portal site selection', () => {
  it.effect('uses a wall-backed site when an open floor is closer', () => Effect.gen(function* () {
    const base = yield* setup
    const floor = Array.from({ length: 9 }, (_a, x) => Array.from({ length: 8 }, (_b, z) => block('stone', x, 63, z + 2))).flat()
    const wall = Array.from({ length: 6 }, (_, x) => [64, 65, 66, 67].map((y) => block('stone', x, y, 2))).flat()
    const decision = decideAutopilot(memory('portal-frame'), { ...base, blocks: floor.concat(wall), storage: stock([['obsidian', 10], ['flint_and_steel', 1]]) }, undefined)
    expect(decision).toMatchObject({ intent: { _tag: 'Walk', destination: { x: 2.5, y: 64, z: 5.5 } } })
  }))
})

describe('portal ignition position', () => {
  it.effect('walks inside a completed frame before lighting it', () => Effect.gen(function* () {
    const base = yield* setup
    const obsidian = [1, 4].flatMap((x) => [64, 65, 66].map((y) => block('obsidian', x, y, 4))).concat([2, 3].flatMap((x) => [63, 67].map((y) => block('obsidian', x, y, 4))))
    const floor = [2, 3].flatMap((x) => [5, 6].map((z) => block('stone', x, 63, z)))
    const lit = { ...memory('portal-frame'), selected: { _tag: 'Inventory', slotIndex: 0 } as const }
    const outside = decideAutopilot(lit, { ...base, blocks: obsidian.concat(floor), storage: stock([['flint_and_steel', 1]]) }, undefined)
    expect(outside).toMatchObject({ intent: { _tag: 'Walk', destination: { x: 2.5, y: 64, z: 4.5 } } })
  }))
})
