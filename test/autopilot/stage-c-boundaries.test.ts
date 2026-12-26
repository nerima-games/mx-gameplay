import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, EntityId, NonNegativeTickCount, RandomSeed, StackCount, WorldPositionSchema, blockIdOf, blockPosition, type ItemType } from '@nerima-games/mc-kernel'
import { EntityKind, itemStack, storageFromInventory, PlayerServiceSnapshotSchema, PlayerStorageSnapshotSchema } from '@nerima-games/mc-sim'
import { Effect, Option, Result, Schema } from 'effect'
import { inventoryGoals } from '../../src/stages/goal-observation.js'
import { decideAutopilot, startAutopilot } from '../../src/autopilot/decide.js'
import { AutopilotObservationSchema, observeForAutopilot } from '../../src/autopilot/observation.js'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { initialAnimalState, initialEcosystemMobState } from '../../src/domain/mob/mob-ecosystem.js'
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

describe('Nether decision boundaries', () => {
  it('counts logs of all represented species together', () => {
    expect(inventoryGoals(stock([['oak_log', 1], ['spruce_log', 2], ['jungle_log', 3], ['acacia_log', 4]]))).toMatchObject({ logs: 10 })
  })
  it('maps Nether inventory signals', () => {
    expect(inventoryGoals(stock([['blaze_rod', 6], ['blaze_powder', 2], ['ender_pearl', 12]]))).toMatchObject({ blazeRods: 6, blazePowder: 2, enderPearls: 12 })
  })
  it.effect('uses Nether thresholds and prerequisites', () => Effect.gen(function* () {
    const base = yield* setup
    const pose = { ...base.pose, feetPosition: Schema.decodeUnknownSync(WorldPositionSchema)({ ...base.pose.feetPosition, dimension: 'nether' }) }
    const nether = { ...base, pose, blocks: [], entities: [] }
    for (const [end, item, amount] of [['defeat-blaze', 'blaze_rod', 1], ['blaze-rods', 'blaze_rod', 7], ['blaze-powder', 'blaze_powder', 1], ['ender-pearls', 'ender_pearl', 13]] as const) {
      expect(decideAutopilot(memory(end), { ...nether, storage: stock([[item, amount]]) }, undefined)).toMatchObject({ _tag: 'Finished' })
      expect(decideAutopilot(memory(end), { ...nether, storage: stock(amount === 1 ? [] : [[item, amount - 1]]) }, undefined)).toMatchObject({ _tag: 'GaveUp', reason: 'NoVisibleMob' })
    }
    expect(decideAutopilot(memory('blaze-powder'), { ...nether, storage: stock([['blaze_rod', 1]]) }, undefined)).toMatchObject({ intent: { _tag: 'Craft' } })
    for (const end of ['defeat-blaze', 'blaze-rods', 'blaze-powder']) {
      expect(decideAutopilot(memory(end), { ...base, blocks: [block('nether_portal', 2, 64, 5)], storage: stock([]) }, undefined)).toMatchObject({ _tag: 'Continue' })
    }
  }))
  it.effect('requires a fortress in the Nether and reports missing mobs', () => Effect.gen(function* () {
    const base = yield* setup
    const pose = { ...base.pose, feetPosition: Schema.decodeUnknownSync(WorldPositionSchema)({ ...base.pose.feetPosition, dimension: 'nether' }) }
    const nether = { ...base, pose, blocks: [], entities: [] }
    expect(decideAutopilot(memory('nether-fortress'), nether, undefined)).toMatchObject({ _tag: 'GaveUp', reason: 'NoVisibleFortress' })
    for (const end of ['defeat-blaze', 'blaze-rods', 'blaze-powder', 'ender-pearls']) {
      expect(decideAutopilot(memory(end), nether, undefined)).toMatchObject({ _tag: 'GaveUp', reason: 'NoVisibleMob' })
    }
    expect(decideAutopilot(memory('nether-fortress'), { ...base, blocks: [block('nether_brick', 2, 64, 4), block('nether_portal', 2, 64, 5)] }, undefined)).toMatchObject({ _tag: 'Continue' })
  }))
})

describe('fighting in a crowd', () => {
  const crowd = (mobs: ReadonlyArray<readonly [id: string, kind: string, x: number, z: number, y?: number]>) => Effect.map(setup, (base) => ({
    ...base, storage: stock([]), blocks: [],
    entities: mobs.map(([id, kind, x, z, y = 64]) => ({ id: EntityId(id), kind: EntityKind(kind), position: Schema.decodeUnknownSync(WorldPositionSchema)({ x, y, z, dimension: 'overworld' }) })),
  }))
  const pearls = memory('ender-pearls')

  it.effect('strikes over a baby standing in front of the target', () => Effect.gen(function* () {
    const base = yield* crowd([['cover', 'cow', 2.5, 5.9, 64.7], ['aimed', 'enderman', 2.5, 5.5]])
    const observation = { ...base, entities: base.entities.map((entity) => entity.id === EntityId('cover')
      ? { ...entity, behaviour: { ...initialEcosystemMobState(), animal: { ...initialAnimalState(), growthTicks: NonNegativeTickCount(1) } } }
      : entity) }
    const decoded = Schema.decodeUnknownSync(AutopilotObservationSchema)(observation)
    expect(decideAutopilot(pearls, decoded, undefined)).toMatchObject({ intent: { _tag: 'Attack', target: 'aimed' } })
  }))

  it.effect('goes once around an enderman that another one covers, then strikes', () => Effect.gen(function* () {
    const covered = yield* crowd([['aimed', 'enderman', 1.36, 6.5], ['cover', 'enderman', 1.37, 6.2]])
    const around = decideAutopilot(pearls, covered, undefined)
    expect(around).toMatchObject({ _tag: 'Continue', intent: { _tag: 'Walk', destination: { y: 64 } } })
    if (around._tag !== 'Continue' || around.intent._tag !== 'Walk') return
    const { x, z } = around.intent.destination
    expect(x).toBeCloseTo(1.36 - 0.01 / Math.hypot(0.01, 0.3) * 0.75)
    expect(z).toBeCloseTo(6.5 + 0.3 / Math.hypot(0.01, 0.3) * 0.75)
    const arrived = { ...covered, pose: { ...covered.pose, feetPosition: { ...covered.pose.feetPosition, x, z } } }
    const struck = decideAutopilot(around.memory, arrived, { _tag: 'Completed' })
    expect(struck).toMatchObject({ _tag: 'Continue', intent: { _tag: 'Attack', target: 'aimed' } })
    expect(struck.memory).toEqual(pearls)
    expect(decideAutopilot(around.memory, covered, { _tag: 'Completed' })).toMatchObject({ _tag: 'Continue', intent: { _tag: 'Attack', target: 'aimed' } })
  }))
  it.effect('goes around rather than strike the blaze that covers an enderman', () => Effect.gen(function* () {
    const covered = yield* crowd([['cover', 'blaze', 2.5, 5.9], ['aimed', 'enderman', 2.5, 5.5]])
    expect(decideAutopilot(pearls, covered, undefined)).toMatchObject({ _tag: 'Continue', intent: { _tag: 'Walk', destination: { x: 2.5, y: 64, z: 4.75 } } })
  }))
  it.effect('strikes an enderman in the clear before going around a covered one', () => Effect.gen(function* () {
    const mixed = yield* crowd([['aimed', 'enderman', 1.36, 6.5], ['cover', 'enderman', 1.37, 6.2], ['clear', 'enderman', 3.64, 6.5]])
    expect(decideAutopilot(pearls, mixed, undefined)).toMatchObject({ _tag: 'Continue', intent: { _tag: 'Attack', target: 'clear' } })
  }))
  it.effect('has nothing to go around when the mob is above its reach', () => Effect.gen(function* () {
    const above = yield* crowd([['high', 'enderman', 2.5, 5.5, 69]])
    expect(decideAutopilot(pearls, above, undefined)).toMatchObject({ _tag: 'Continue', intent: { _tag: 'Attack', target: 'high' } })
  }))
})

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

describe('group C remaining decision branches', () => {
  const frame = (bottom: 'obsidian' | 'stone' | 'none') => [1, 4].flatMap((x) => [64, 65, 66].map((y) => block('obsidian', x, y, 4)))
    .concat([2, 3].map((x) => block('obsidian', x, 67, 4)))
    .concat(bottom === 'none' ? [] : [2, 3].map((x) => block(bottom, x, 63, 4)))
  const floor = [2, 3].flatMap((x) => [5, 6].map((z) => block('stone', x, 63, z)))
  const kit = stock([['flint_and_steel', 1], ['obsidian', 10]])
  it.effect('finishes flint-and-steel when one is already held', () => Effect.gen(function* () {
    const base = yield* setup
    expect(decideAutopilot(memory('flint-and-steel'), { ...base, blocks: [], storage: stock([['flint_and_steel', 1]]) }, undefined)).toMatchObject({ _tag: 'Finished' })
  }))
  it.effect('gives up when gravel has nowhere to be placed', () => Effect.gen(function* () {
    const base = yield* setup
    expect(decideAutopilot(memory('flint-and-steel'), { ...base, blocks: [], storage: stock([['iron_ingot', 1], ['gravel', 1]]) }, undefined)).toMatchObject({ _tag: 'GaveUp', reason: 'NoPlacementSpace' })
  }))
  it.effect('finishes portal-frame when a portal is visible or the player is in the Nether', () => Effect.gen(function* () {
    const base = yield* setup
    expect(decideAutopilot(memory('portal-frame'), { ...base, blocks: [block('nether_portal', 2, 64, 4)] }, undefined)).toMatchObject({ _tag: 'Finished' })
    const pose = { ...base.pose, feetPosition: Schema.decodeUnknownSync(WorldPositionSchema)({ ...base.pose.feetPosition, dimension: 'nether' }) }
    expect(decideAutopilot(memory('portal-frame'), { ...base, pose, blocks: [] }, undefined)).toMatchObject({ _tag: 'Finished' })
  }))
  it.effect('collects obsidian first when the frame needs more than the bag holds', () => Effect.gen(function* () {
    const base = yield* setup
    const blocks = frame('obsidian').filter((b) => !(b.position.x === 2 && b.position.y === 67)).concat([block('stone', 2, 67, 3)], floor)
    const decision = decideAutopilot(memory('portal-frame'), { ...base, blocks, storage: stock([['flint_and_steel', 1]]) }, undefined)
    expect(decision).toMatchObject({ memory: { objective: { end: 'portal-frame' } } })
    expect(decision).not.toMatchObject({ intent: { _tag: 'Place' } })
  }))
  it.effect('breaks a floor cell by hand when no pickaxe is carried', () => Effect.gen(function* () {
    const base = yield* setup
    expect(decideAutopilot(memory('portal-frame'), { ...base, blocks: frame('stone').concat(floor), storage: kit }, undefined)).toMatchObject({ intent: { _tag: 'Break', target: { x: 2, y: 63, z: 4 } } })
  }))
  it.effect('accepts hidden floor cells whether or not a solid lies beneath them', () => Effect.gen(function* () {
    const base = yield* setup
    const under = [2, 3].map((x) => block('stone', x, 62, 4))
    for (const blocks of [frame('none').concat(floor), frame('none').concat(floor, under)]) {
      expect(decideAutopilot(memory('portal-frame'), { ...base, blocks, storage: kit }, undefined)).toMatchObject({ _tag: 'Continue' })
    }
  }))
  it.effect('rejects a site whose floor cells are fluid or hidden above fluid', () => Effect.gen(function* () {
    const base = yield* setup
    const water = [2, 3].map((x) => block('water', x, 62, 4))
    const wet = [2, 3].map((x) => block('water', x, 63, 4))
    for (const blocks of [frame('none').concat(floor, water), frame('none').concat(floor, wet)]) {
      expect(decideAutopilot(memory('portal-frame'), { ...base, blocks, storage: kit }, undefined)).toMatchObject({ _tag: 'GaveUp', reason: 'NoPlacementSpace' })
    }
  }))
})
