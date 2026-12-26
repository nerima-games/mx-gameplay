import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, EntityHealthPoints, EntityId, EntityKind, PositionAxis, RandomSeed, StackCount, WorldPositionSchema, blockIdOf, blockPosition, type BlockId, type ItemType } from '@nerima-games/mc-kernel'
import { itemStack, PlayerServiceSnapshotSchema, PlayerStorageSnapshotSchema, storageFromInventory } from '@nerima-games/mc-sim'
import { END_PORTAL_BLOCK, END_PORTAL_FRAME_OFFSETS, NoiseSeed, STRONGHOLD_REGION_SIZE, endPortalCenterForStronghold, nearestStrongholdSite, planStrongholdForRegion } from '@nerima-games/mc-worldgen'
import { Effect, Option, Result, Schema } from 'effect'
import { inventoryGoals } from '../../src/stages/goal-observation.js'
import { executeHeadless } from '../../apps/progression-bot/headless-executor.js'
import { runProgressionBot } from '../../apps/progression-bot/main.js'
import { decideAutopilot, startAutopilot, type AutopilotMemory } from '../../src/autopilot/decide.js'
import { startExploration } from '../../src/autopilot/explore.js'
import { observeForAutopilot, type AutopilotObservation } from '../../src/autopilot/observation.js'
import { STRONGHOLD_SEARCH_LIMIT, decideGroupD } from '../../src/autopilot/stages/d.js'
import { END_ARRIVAL_ORIGIN } from '../../src/domain/end-portal-travel.js'
import { hostileMobSnapshot, type MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { GoalStageId } from '../../src/domain/goal-catalog.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { position } from '../support/coordinate-fixtures.js'
import { emptySlots } from '../support/inventory-service-double.js'

const block = (name: Parameters<typeof blockIdOf>[0], x: number, y: number, z: number) => ({ position: blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z)), block: Option.getOrThrow(blockIdOf(name)) })
const worldPosition = (x: number, y: number, z: number, dimension: 'overworld' | 'nether' | 'end' = 'overworld') => Schema.decodeUnknownSync(WorldPositionSchema)({ x, y, z, dimension })
const memory = (end: string, extra: Partial<AutopilotMemory> = {}): AutopilotMemory => ({ ...startAutopilot({ start: GoalStageId(end), end: GoalStageId(end) }, RandomSeed(1)), ...extra })
const stock = (items: ReadonlyArray<readonly [ItemType, number]>) => {
  const slots = [...emptySlots()]
  items.forEach(([item, count], index) => { slots[index] = Result.getOrThrow(itemStack(item, StackCount(count))) })
  return storageFromInventory({ slots })
}
const baseObservation = Effect.gen(function* () {
  const world = yield* makeInMemoryWorld<MobBehaviour>({ spawnPose: { feetPosition: position(2.5, 64, 6.5), yawRadians: 0, pitchRadians: 0 } })
  const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), { forDimension: () => world.chunkStore })
  const frame = yield* runtime.observe
  const player = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
  const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
  const vitals = (yield* runtime.state.survivalHunger.snapshot).vitals
  return yield* observeForAutopilot({ tick: frame.tick, pose: player.state.pose, storage: storage.state, vitals, time: frame.time, goals: {}, entities: [], getBlock: world.chunkStore.getBlock })
})
const inDimension = (observation: AutopilotObservation, dimension: 'overworld' | 'nether' | 'end'): AutopilotObservation => ({
  ...observation,
  pose: { ...observation.pose, feetPosition: worldPosition(observation.pose.feetPosition.x, observation.pose.feetPosition.y, observation.pose.feetPosition.z, dimension) },
})

const SEED = 42
const strongholdSetupWith = (inventory: ReadonlyArray<readonly [ItemType, number]>) => Effect.gen(function* () {
  const site = Option.getOrThrow(nearestStrongholdSite(NoiseSeed(SEED), BlockAxis(0), BlockAxis(0)))
  const center = endPortalCenterForStronghold(site)
  const blocks = new Map<string, BlockId>()
  for (let x = center.x - 40; x <= center.x + 40; x += 1) for (let z = center.z - 12; z <= center.z + 40; z += 1) blocks.set(`${x},5,${z}`, Option.getOrThrow(blockIdOf('stone')))
  for (const offset of END_PORTAL_FRAME_OFFSETS) blocks.set(`${center.x + offset.dx},${center.y},${center.z + offset.dz}`, END_PORTAL_BLOCK.FRAME_EMPTY)
  const loaded: string[] = []
  for (let cx = Math.floor((center.x - 40) / 16); cx <= Math.floor((center.x + 40) / 16); cx += 1) for (let cz = Math.floor((center.z - 12) / 16); cz <= Math.floor((center.z + 40) / 16); cz += 1) loaded.push(`${cx},${cz}`)
  const slots = [...emptySlots()]
  inventory.forEach(([item, count], index) => { slots[index] = Result.getOrThrow(itemStack(item, StackCount(count))) })
  const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded }, inventory: slots, spawnPose: { feetPosition: position(center.x + 0.5, 6, center.z + 30.5), yawRadians: 0, pitchRadians: 0 } })
  const end = yield* makeInMemoryWorld<MobBehaviour>({ dimension: 'end' })
  const stores = { forDimension: (dimension: string) => dimension === 'end' ? end.chunkStore : world.chunkStore }
  const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores, { worldSeed: NoiseSeed(SEED) })
  return { center, world, end, stores, runtime }
})

const strongholdSetup = strongholdSetupWith([['eye_of_ender', 13]])

describe('End progression', () => {
  it.effect('defeats the dragon on the End platform and returns through the portal', () => Effect.gen(function* () {
    const obsidian = Option.getOrThrow(blockIdOf('obsidian'))
    const blocks = new Map<string, BlockId>()
    for (let x = -2; x <= 2; x += 1) for (let z = -2; z <= 2; z += 1) blocks.set(`${x},${END_ARRIVAL_ORIGIN.y},${z}`, obsidian)
    const slots = [...emptySlots()]
    slots[0] = Result.getOrThrow(itemStack('diamond_sword', StackCount(1)))
    const end = yield* makeInMemoryWorld<MobBehaviour>({ dimension: 'end', world: { blocks, loaded: ['-1,-1', '-1,0', '0,-1', '0,0'] }, inventory: slots, spawnPose: { feetPosition: position(0, END_ARRIVAL_ORIGIN.y + 1, 0), yawRadians: 0, pitchRadians: 0 } })
    const overworld = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: new Map([['0,63,0', obsidian]]), loaded: ['0,0'] } })
    const stores = { forDimension: (dimension: string) => dimension === 'end' ? end.chunkStore : overworld.chunkStore }
    const runtime = yield* makeHeadlessRuntime(end, RandomSeed(1), stores)
    const result = yield* runProgressionBot(runtime, stores, { start: GoalStageId('return-portal'), end: GoalStageId('return-portal') }, RandomSeed(1), (observation) => observation.tick >= 20_000)
    expect(result._tag, 'dragon fight reached the 20,000 tick limit').not.toBe('Stopped')
    expect(result, JSON.stringify({ result, encounter: yield* runtime.state.enderDragonEncounter.snapshot, player: yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema) })).toMatchObject({ _tag: 'Finished', memory: { end: { dragonDefeated: true } } })
    expect((yield* runtime.state.enderDragonEncounter.snapshot).phase).toBe('dead')
    expect((yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)).state.pose.feetPosition.dimension).toBe('overworld')
    expect(yield* end.chunkStore.getBlock(blockPosition(BlockAxis(0), END_ARRIVAL_ORIGIN.y, BlockAxis(0)))).toMatchObject({ _tag: 'Block', block: END_PORTAL_BLOCK.PORTAL })
  }))
  it.effect('waits after a dragon leaves during aiming and rejects unseen dragons', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ dimension: 'end', spawnPose: { feetPosition: position(0, END_ARRIVAL_ORIGIN.y + 1, 0), yawRadians: 0, pitchRadians: 0 } })
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    const intent = { _tag: 'Attack' as const, target: EntityId('ender-dragon') }
    expect(yield* executeHeadless(runtime, stores, intent)).toEqual({ _tag: 'Failed', reason: 'Unavailable' })
    yield* runtime.state.enderDragonEncounter.restore({ phase: 'perching', phaseTimerSecs: 3.99, health: 200, rewardEmitted: false })
    const before = (yield* runtime.observe).tick
    const result = yield* executeHeadless(runtime, stores, intent)
    expect(result).toEqual({ _tag: 'Completed' })
    expect((yield* runtime.observe).tick - before).toBeGreaterThanOrEqual(20)
    expect((yield* runtime.state.enderDragonEncounter.snapshot)).toMatchObject({ phase: 'charging', health: 200 })
    const base = inDimension(yield* baseObservation, 'end')
    expect(decideAutopilot(memory('defeat-dragon'), { ...base, blocks: [], entities: [] }, result)).toMatchObject({ _tag: 'Continue' })
  }))
  it.effect('keeps out-of-reach attacks against other mobs as failures', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ spawnPose: { feetPosition: position(0, 64, 0), yawRadians: 0, pitchRadians: 0 } })
    const mob = yield* world.entities.spawn({ kind: EntityKind('enderman'), feetPosition: position(0, 64, 6), healthPoints: EntityHealthPoints(40), behaviour: hostileMobSnapshot(undefined) })
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    expect(yield* executeHeadless(runtime, stores, { _tag: 'Attack', target: mob.id })).toEqual({ _tag: 'Failed', reason: 'OutOfReach' })
  }))
  it.effect('throws one eye, follows its bearing and enters the End from 13 eyes', () => Effect.gen(function* () {
    const { center, world, stores, runtime } = yield* strongholdSetup
    const result = yield* runProgressionBot(runtime, stores, { start: GoalStageId('logs'), end: GoalStageId('enter-end') }, RandomSeed(1))
    expect(result, JSON.stringify(result)).toMatchObject({ _tag: 'Finished' })
    const player = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
    expect(player.state.pose.feetPosition.dimension).toBe('end')
    const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    expect(inventoryGoals(storage.state).enderEyes).toBe(0)
    const frames = yield* Effect.forEach(END_PORTAL_FRAME_OFFSETS, (offset) => world.chunkStore.getBlock(blockPosition(BlockAxis(center.x + offset.dx), BlockAxis(center.y), BlockAxis(center.z + offset.dz))))
    expect(frames.every((reading) => reading._tag === 'Block' && reading.block === END_PORTAL_BLOCK.FRAME_FILLED)).toBe(true)
  }))

  it.effect('crosses a second throw with the first and digs down to a buried stronghold past its lava', () => Effect.gen(function* () {
    const site = Option.getOrThrow(nearestStrongholdSite(NoiseSeed(SEED), BlockAxis(0), BlockAxis(0)))
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const surface = 18
    const blocks = new Map<string, BlockId>()
    const low = { x: site.x - 10, z: site.z - 12 }, high = { x: site.x + 10, z: site.z + 30 }
    for (let x = low.x; x <= high.x; x += 1) for (let z = low.z; z <= high.z; z += 1) {
      for (let y = 3; y <= surface; y += 1) blocks.set(`${x},${y},${z}`, stone)
    }
    const plan = Option.getOrThrow(Result.getOrThrow(planStrongholdForRegion(NoiseSeed(SEED), Math.floor(site.x / STRONGHOLD_REGION_SIZE), Math.floor(site.z / STRONGHOLD_REGION_SIZE))))
    for (const placed of plan.blocks) if (Math.abs(placed.x - site.x) <= 6) blocks.set(`${placed.x},${placed.y},${placed.z}`, placed.block)
    const loaded: string[] = []
    for (let cx = Math.floor(low.x / 16); cx <= Math.floor(high.x / 16); cx += 1) for (let cz = Math.floor(low.z / 16); cz <= Math.floor(high.z / 16); cz += 1) loaded.push(`${cx},${cz}`)
    const slots = [...emptySlots()]
    slots[0] = Result.getOrThrow(itemStack('eye_of_ender', StackCount(14)))
    slots[1] = Result.getOrThrow(itemStack('iron_pickaxe', StackCount(1)))
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded }, inventory: slots, spawnPose: { feetPosition: position(site.x + 0.5, surface + 1, site.z + 24.5), yawRadians: 0, pitchRadians: 0 } })
    const end = yield* makeInMemoryWorld<MobBehaviour>({ dimension: 'end' })
    const stores = { forDimension: (dimension: string) => dimension === 'end' ? end.chunkStore : world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores, { worldSeed: NoiseSeed(SEED) })
    const objective = { start: GoalStageId('enter-end'), end: GoalStageId('enter-end') }
    const { pose } = (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)).state
    const first = { origin: { x: PositionAxis(site.x + 40), z: PositionAxis(site.z + 40) }, bearing: { x: PositionAxis(-Math.SQRT1_2), z: PositionAxis(-Math.SQRT1_2) } }
    const explored: AutopilotMemory = { ...startAutopilot(objective, RandomSeed(1)), exploration: { ...startExploration({ pose, tick: (yield* runtime.observe).tick }), stronghold: { first, second: true } } }
    const result = yield* runProgressionBot(runtime, stores, objective, RandomSeed(1), (observation) => observation.tick >= 3000, { memory: explored })
    expect(result, JSON.stringify(result.memory)).toMatchObject({ _tag: 'Finished', memory: { exploration: { stronghold: { center: { x: site.x, z: site.z } } } } })
    const player = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
    expect(player.state.pose.feetPosition.dimension).toBe('end')
    expect((yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints).toBe(20)
  }))

  it.effect('crafts all 13 eyes from pearls and powder before throwing and enters the End', () => Effect.gen(function* () {
    const { center, world, stores, runtime } = yield* strongholdSetupWith([['ender_pearl', 13], ['blaze_powder', 13]])
    const result = yield* runProgressionBot(runtime, stores, { start: GoalStageId('logs'), end: GoalStageId('enter-end') }, RandomSeed(1))
    expect(result, JSON.stringify(result)).toMatchObject({ _tag: 'Finished' })
    const player = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
    expect(player.state.pose.feetPosition.dimension).toBe('end')
    const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    expect(inventoryGoals(storage.state).enderEyes).toBe(0)
    const frames = yield* Effect.forEach(END_PORTAL_FRAME_OFFSETS, (offset) => world.chunkStore.getBlock(blockPosition(BlockAxis(center.x + offset.dx), BlockAxis(center.y), BlockAxis(center.z + offset.dz))))
    expect(frames.every((reading) => reading._tag === 'Block' && reading.block === END_PORTAL_BLOCK.FRAME_FILLED)).toBe(true)
  }))

  it.effect('crafts one missing eye before throwing when the journey starts with 12 eyes', () => Effect.gen(function* () {
    const { center, world, stores, runtime } = yield* strongholdSetupWith([['eye_of_ender', 12], ['ender_pearl', 1], ['blaze_powder', 1]])
    const result = yield* runProgressionBot(runtime, stores, { start: GoalStageId('logs'), end: GoalStageId('enter-end') }, RandomSeed(1))
    expect(result, JSON.stringify(result)).toMatchObject({ _tag: 'Finished' })
    const player = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
    expect(player.state.pose.feetPosition.dimension).toBe('end')
    const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    expect(inventoryGoals(storage.state).enderEyes).toBe(0)
    const frames = yield* Effect.forEach(END_PORTAL_FRAME_OFFSETS, (offset) => world.chunkStore.getBlock(blockPosition(BlockAxis(center.x + offset.dx), BlockAxis(center.y), BlockAxis(center.z + offset.dz))))
    expect(frames.every((reading) => reading._tag === 'Block' && reading.block === END_PORTAL_BLOCK.FRAME_FILLED)).toBe(true)
  }))

  it.effect('leaves the Nether before throwing an eye for enter-end', () => Effect.gen(function* () {
    const portal = Option.getOrThrow(blockIdOf('nether_portal'))
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const slots = [...emptySlots()]
    slots[0] = Result.getOrThrow(itemStack('eye_of_ender', StackCount(13)))
    const nether = yield* makeInMemoryWorld<MobBehaviour>({ dimension: 'nether', world: { blocks: new Map([['1,64,1', portal], ['1,65,1', portal], ['1,63,1', stone]]), loaded: ['0,0'] }, inventory: slots, spawnPose: { feetPosition: position(1.5, 64, 1.5), yawRadians: 0, pitchRadians: 0 } })
    const overworld = yield* makeInMemoryWorld<MobBehaviour>()
    const stores = { forDimension: (dimension: string) => dimension === 'nether' ? nether.chunkStore : overworld.chunkStore }
    const runtime = yield* makeHeadlessRuntime(nether, RandomSeed(1), stores)
    const result = yield* runProgressionBot(runtime, stores, { start: GoalStageId('logs'), end: GoalStageId('enter-end') }, RandomSeed(1), (observation) => observation.pose.feetPosition.dimension === 'overworld')
    expect(result).toMatchObject({ _tag: 'Stopped' })
    const player = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
    expect(player.state.pose.feetPosition.dimension).toBe('overworld')
    const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    expect(inventoryGoals(storage.state).enderEyes).toBe(13)
  }))

  it.effect('crafts eyes of ender from ender pearls and blaze powder', () => Effect.gen(function* () {
    const slots = [...emptySlots()]
    slots[0] = Result.getOrThrow(itemStack('ender_pearl', StackCount(13)))
    slots[1] = Result.getOrThrow(itemStack('blaze_powder', StackCount(13)))
    const world = yield* makeInMemoryWorld<MobBehaviour>({ inventory: slots })
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    const result = yield* runProgressionBot(runtime, stores, { start: GoalStageId('ender-eyes'), end: GoalStageId('ender-eyes') }, RandomSeed(1))
    expect(result, JSON.stringify(result)).toMatchObject({ _tag: 'Finished' })
    const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    expect(inventoryGoals(storage.state).enderEyes).toBe(13)
    expect(inventoryGoals(storage.state).enderPearls).toBe(0)
    expect(inventoryGoals(storage.state).blazePowder).toBe(0)
  }))

  it.effect('returns to the overworld from a Nether portal before making eyes', () => Effect.gen(function* () {
    const portal = Option.getOrThrow(blockIdOf('nether_portal'))
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const slots = [...emptySlots()]
    slots[0] = Result.getOrThrow(itemStack('ender_pearl', StackCount(13)))
    slots[1] = Result.getOrThrow(itemStack('blaze_powder', StackCount(13)))
    const nether = yield* makeInMemoryWorld<MobBehaviour>({ dimension: 'nether', world: { blocks: new Map([['1,64,1', portal], ['1,65,1', portal], ['1,63,1', stone]]), loaded: ['0,0'] }, inventory: slots, spawnPose: { feetPosition: position(1.5, 64, 1.5), yawRadians: 0, pitchRadians: 0 } })
    const overworld = yield* makeInMemoryWorld<MobBehaviour>()
    const stores = { forDimension: (dimension: string) => dimension === 'nether' ? nether.chunkStore : overworld.chunkStore }
    const runtime = yield* makeHeadlessRuntime(nether, RandomSeed(1), stores)
    const result = yield* runProgressionBot(runtime, stores, { start: GoalStageId('logs'), end: GoalStageId('ender-eyes') }, RandomSeed(1))
    expect(result, JSON.stringify(result)).toMatchObject({ _tag: 'Finished' })
    const player = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
    expect(player.state.pose.feetPosition.dimension).toBe('overworld')
    const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    expect(inventoryGoals(storage.state).enderEyes).toBe(13)
  }))
})

describe('group D stage decisions', () => {
  it.effect('needs 13 eyes and falls back to pearls and blaze powder', () => Effect.gen(function* () {
    const base = yield* baseObservation
    expect(decideAutopilot(memory('ender-eyes'), { ...base, storage: stock([['eye_of_ender', 13]]) }, undefined)).toMatchObject({ _tag: 'Finished' })
    const twelve = decideAutopilot(memory('ender-eyes'), { ...base, storage: stock([['eye_of_ender', 12]]) }, undefined)
    expect(twelve).not.toMatchObject({ _tag: 'Finished' })
    expect(decideAutopilot(memory('ender-eyes'), { ...base, storage: stock([]) }, undefined)).toMatchObject({ _tag: 'GaveUp', reason: 'NoVisibleMob' })
    expect(decideAutopilot(memory('ender-eyes'), { ...base, storage: stock([['ender_pearl', 1], ['blaze_rod', 1]]) }, undefined)).toMatchObject({ _tag: 'Continue', intent: { _tag: 'Craft' } })
    expect(decideAutopilot(memory('ender-eyes'), { ...base, storage: stock([['ender_pearl', 1], ['blaze_powder', 1]]) }, undefined)).toMatchObject({ _tag: 'Continue', intent: { _tag: 'Craft' } })
    expect(inventoryGoals(stock([['eye_of_ender', 3]]))).toMatchObject({ enderEyes: 3 })
  }))

  it.effect('remembers the bearing from the feet to a flying eye', () => Effect.gen(function* () {
    const base = yield* baseObservation
    const other = { id: EntityId('blaze-1'), kind: EntityKind('blaze'), position: worldPosition(2.5, 64, 6.5) }
    const overhead = { id: EntityId('eye-1'), kind: EntityKind('eye_of_ender'), position: worldPosition(2.5, 65, 6.5) }
    const close = { id: EntityId('eye-2'), kind: EntityKind('eye_of_ender'), position: worldPosition(2.5, 64, 8.5) }
    const far = { id: EntityId('eye-3'), kind: EntityKind('eye_of_ender'), position: worldPosition(5.5, 64, 10.5) }
    const recorded = decideAutopilot(memory('throw-eye'), { ...base, entities: [other, overhead, far, close] }, undefined)
    expect(recorded).toMatchObject({ _tag: 'Continue', intent: { _tag: 'Wait', ticks: 1 }, memory: { end: { bearing: { x: 0, z: 1 }, origin: { x: 2.5, z: 6.5 } } } })
    expect(decideAutopilot(memory('throw-eye', { end: { bearing: { x: PositionAxis(0), z: PositionAxis(1) } } }), base, undefined)).toMatchObject({ _tag: 'Finished' })
  }))

  it.effect('takes the bearing from where the eye was thrown, however far the feet have slid since', () => Effect.gen(function* () {
    const base = yield* baseObservation
    const { feetPosition } = base.pose
    const earlier = { x: PositionAxis(90), z: PositionAxis(-40) }
    const thrown = decideAutopilot(memory('throw-eye', { selected: { _tag: 'Inventory', slotIndex: 0 }, end: { origin: earlier } }), { ...base, storage: stock([['eye_of_ender', 13]]) }, undefined)
    expect(thrown).toMatchObject({ intent: { _tag: 'UseItem' }, memory: { end: { origin: { x: feetPosition.x, z: feetPosition.z } } } })
    const slid = { ...base, pose: { ...base.pose, feetPosition: { ...feetPosition, x: PositionAxis(feetPosition.x + 0.1) } } }
    const eye = { id: EntityId('eye-1'), kind: EntityKind('eye_of_ender'), position: worldPosition(feetPosition.x, 65, feetPosition.z + 0.24) }
    const recorded = decideAutopilot(thrown.memory, { ...slid, entities: [eye] }, { _tag: 'Completed' })
    expect(recorded.memory.end?.bearing?.x).toBeCloseTo(0, 9)
    expect(recorded.memory.end?.bearing?.z).toBeCloseTo(1, 9)
    expect(recorded.memory.end?.origin).toEqual({ x: feetPosition.x, z: feetPosition.z })
  }))

  it.effect('selects an eye and throws it only when 13 eyes are ready', () => Effect.gen(function* () {
    const base = yield* baseObservation
    const thirteen = stock([['eye_of_ender', 13]])
    expect(decideAutopilot(memory('throw-eye'), { ...base, storage: thirteen }, undefined)).toMatchObject({ intent: { _tag: 'Select', location: { _tag: 'Inventory', slotIndex: 0 } } })
    expect(decideAutopilot(memory('throw-eye', { selected: { _tag: 'Inventory', slotIndex: 0 } }), { ...base, storage: thirteen }, undefined)).toMatchObject({ intent: { _tag: 'UseItem' } })
    expect(decideAutopilot(memory('throw-eye', { selected: { _tag: 'Inventory', slotIndex: 1 } }), { ...base, storage: stock([['eye_of_ender', 13], ['stone', 1]]) }, undefined)).toMatchObject({ intent: { _tag: 'Select', location: { _tag: 'Inventory', slotIndex: 0 } } })
    expect(decideAutopilot(memory('throw-eye'), { ...base, storage: stock([]) }, undefined)).toMatchObject({ _tag: 'GaveUp', reason: 'NoVisibleMob' })
    expect(decideAutopilot(memory('throw-eye'), { ...base, storage: stock([['eye_of_ender', 12], ['ender_pearl', 1], ['blaze_powder', 1]]) }, undefined)).toMatchObject({ _tag: 'Continue', intent: { _tag: 'Craft' } })
  }))

  it.effect('walks along the remembered bearing and gives up at the search limit', () => Effect.gen(function* () {
    const base = yield* baseObservation
    const bearing = { x: PositionAxis(0), z: PositionAxis(-1) }
    const withBearing = memory('stronghold', { end: { bearing, origin: { x: PositionAxis(2.5), z: PositionAxis(6.5) } } })
    expect(decideAutopilot(withBearing, { ...base, blocks: [block('stone', 2, 63, 5)] }, undefined)).toMatchObject({ _tag: 'Continue', intent: { _tag: 'Walk', destination: { x: 2.5, y: 64, z: -17.5 } } })
    expect(decideAutopilot(withBearing, { ...base, blocks: [block('end_portal_frame', 2, 64, 4)] }, undefined)).toMatchObject({ _tag: 'Finished' })
    expect(decideAutopilot(withBearing, { ...base, blocks: [block('end_portal_frame_filled', 2, 64, 4)] }, undefined)).toMatchObject({ _tag: 'Finished' })
    expect(decideAutopilot(memory('stronghold'), { ...base, storage: stock([['eye_of_ender', 13]]) }, undefined)).toMatchObject({ intent: { _tag: 'Select' } })
    const originless = decideAutopilot(memory('stronghold', { end: { bearing } }), base, undefined)
    expect(originless).toMatchObject({ _tag: 'Continue', intent: { _tag: 'Walk' } })
    expect(originless.memory.end?.origin).toEqual({ x: 2.5, z: 6.5 })
    const far = { ...base, pose: { ...base.pose, feetPosition: worldPosition(2.5, 64, 6.5 - 48) } }
    expect(decideGroupD(withBearing, { ...far, blocks: [] }, PositionAxis(48))).toMatchObject({ _tag: 'GaveUp', reason: 'NoVisibleStronghold' })
    const near = { ...base, pose: { ...base.pose, feetPosition: worldPosition(2.5, 64, 6.5 - 47) } }
    expect(decideGroupD(withBearing, { ...near, blocks: [] }, PositionAxis(48))).toMatchObject({ intent: { _tag: 'Walk' } })
    expect(STRONGHOLD_SEARCH_LIMIT).toBe(1152)
  }))

  it.effect('waits in or walks to a visible Nether portal before preparing eyes', () => Effect.gen(function* () {
    const base = yield* baseObservation
    const nether = inDimension(base, 'nether')
    const standing = [block('nether_portal', 2, 64, 6), block('nether_portal', 2, 65, 6)]
    expect(decideAutopilot(memory('ender-eyes'), { ...nether, blocks: standing, storage: stock([['ender_pearl', 1], ['blaze_powder', 1]]) }, undefined)).toMatchObject({ intent: { _tag: 'Wait', ticks: 20 } })
    const nearby = [block('nether_portal', 2, 64, 4), block('nether_portal', 2, 65, 4)]
    expect(decideAutopilot(memory('ender-eyes'), { ...nether, blocks: nearby, storage: stock([['ender_pearl', 1], ['blaze_powder', 1]]) }, undefined)).toMatchObject({ intent: { _tag: 'Walk', destination: { x: 2.5, y: 64, z: 4.5 } } })
    expect(decideAutopilot(memory('ender-eyes'), { ...nether, blocks: [], storage: stock([]) }, undefined)).toMatchObject({ _tag: 'GaveUp', reason: 'NoVisibleMob' })
  }))

  it.effect('leaves the Nether before throwing, searching or using the End portal, whatever the eye count', () => Effect.gen(function* () {
    const base = yield* baseObservation
    const nether = inDimension(base, 'nether')
    const standing = [block('nether_portal', 2, 64, 6), block('nether_portal', 2, 65, 6)]
    for (const end of ['throw-eye', 'stronghold', 'insert-eye', 'enter-end']) {
      expect(decideAutopilot(memory(end), { ...nether, blocks: standing, storage: stock([['eye_of_ender', 13]]) }, undefined)).toMatchObject({ intent: { _tag: 'Wait', ticks: 20 } })
    }
  }))

  it.effect('gives up instead of finishing when the Nether has no visible portal for the next four stages', () => Effect.gen(function* () {
    const base = yield* baseObservation
    const nether = inDimension(base, 'nether')
    for (const end of ['throw-eye', 'stronghold', 'insert-eye', 'enter-end']) {
      expect(decideAutopilot(memory(end), { ...nether, blocks: [], storage: stock([['eye_of_ender', 13]]) }, undefined)).toMatchObject({ _tag: 'GaveUp', reason: 'NoVisibleMob' })
    }
  }))

  it.effect('gathers blaze powder in the Nether instead of returning with a missing powder', () => Effect.gen(function* () {
    const base = yield* baseObservation
    const nether = inDimension(base, 'nether')
    const standing = [block('nether_portal', 2, 64, 6), block('nether_portal', 2, 65, 6)]
    const pearly = stock([['ender_pearl', 13]])
    expect(decideAutopilot(memory('ender-eyes'), { ...nether, blocks: standing, storage: pearly }, undefined)).toMatchObject({ _tag: 'GaveUp', reason: 'NoVisibleMob' })
    const blaze = { id: EntityId('blaze-1'), kind: EntityKind('blaze'), position: worldPosition(2.5, 64, 2.5, 'nether') }
    expect(decideAutopilot(memory('ender-eyes'), { ...nether, blocks: standing, storage: pearly, entities: [blaze] }, undefined)).toMatchObject({ intent: { _tag: 'Walk' } })
    expect(decideAutopilot(memory('ender-eyes'), { ...nether, blocks: standing, storage: stock([['ender_pearl', 13], ['blaze_rod', 1]]) }, undefined)).toMatchObject({ intent: { _tag: 'Craft' } })
    expect(decideAutopilot(memory('ender-eyes'), { ...nether, blocks: [], storage: stock([['eye_of_ender', 13]]) }, undefined)).toMatchObject({ _tag: 'Finished' })
  }))

  it.effect('inserts an eye into the nearest visible empty frame', () => Effect.gen(function* () {
    const base = yield* baseObservation
    const far = block('end_portal_frame', 2, 64, 4)
    const near = block('end_portal_frame', 2, 64, 5)
    const blocks = [far, near]
    expect(decideAutopilot(memory('insert-eye'), { ...base, blocks, storage: stock([['eye_of_ender', 3]]) }, undefined)).toMatchObject({ intent: { _tag: 'Select', location: { _tag: 'Inventory', slotIndex: 0 } } })
    expect(decideAutopilot(memory('insert-eye', { selected: { _tag: 'Inventory', slotIndex: 0 } }), { ...base, blocks, storage: stock([['eye_of_ender', 3]]) }, undefined)).toMatchObject({ intent: { _tag: 'UseBlock', target: near.position } })
    expect(decideAutopilot(memory('insert-eye'), { ...base, blocks, storage: stock([]) }, undefined)).toMatchObject({ _tag: 'GaveUp', reason: 'NoVisibleMob' })
    expect(decideAutopilot(memory('insert-eye'), { ...base, blocks: [block('end_portal', 2, 64, 5)] }, undefined)).toMatchObject({ _tag: 'Finished' })
  }))

  it.effect('circles a filled ring and returns to the stronghold walk without frames', () => Effect.gen(function* () {
    const base = yield* baseObservation
    const ring = END_PORTAL_FRAME_OFFSETS.map((offset) => block('end_portal_frame_filled', 2 + offset.dx, 64, 6 + offset.dz))
    const walking = decideAutopilot(memory('insert-eye'), { ...base, blocks: ring }, undefined)
    expect(walking).toMatchObject({ _tag: 'Continue', intent: { _tag: 'Walk' } })
    expect(walking).toMatchObject({ intent: { destination: { x: 2.5 + Math.cos(Math.PI / 4) * 4, z: 6.5 + Math.sin(Math.PI / 4) * 4 } } })
    const eastward = { ...base, pose: { ...base.pose, feetPosition: { ...base.pose.feetPosition, x: PositionAxis(6.5), z: PositionAxis(7.5) } } }
    expect(decideAutopilot(memory('insert-eye'), { ...eastward, blocks: ring }, undefined)).toMatchObject({ intent: { destination: { x: 2.5 + Math.cos(Math.PI / 4) * 4, z: 6.5 + Math.sin(Math.PI / 4) * 4 } } })
    const withBearing = memory('insert-eye', { end: { bearing: { x: PositionAxis(0), z: PositionAxis(-1) }, origin: { x: PositionAxis(2.5), z: PositionAxis(6.5) } } })
    expect(decideAutopilot(withBearing, { ...base, blocks: [] }, undefined)).toMatchObject({ intent: { _tag: 'Walk', destination: { x: 2.5, y: 64, z: -17.5 } } })
  }))

  it.effect('enters the End only in the End dimension and requires the dragon defeat before returning', () => Effect.gen(function* () {
    const base = yield* baseObservation
    const portal = block('end_portal', 2, 64, 5)
    expect(decideAutopilot(memory('enter-end'), { ...base, blocks: [portal] }, undefined)).toMatchObject({ intent: { _tag: 'UseBlock', target: portal.position } })
    expect(decideAutopilot(memory('enter-end'), inDimension(base, 'end'), undefined)).toMatchObject({ _tag: 'Finished' })
    expect(decideAutopilot(memory('enter-end'), { ...base, blocks: [] }, undefined)).toMatchObject({ _tag: 'GaveUp', reason: 'NoVisibleMob' })
    expect(decideAutopilot(memory('return-portal'), { ...base, blocks: [portal] }, undefined)).toMatchObject({ _tag: 'Continue', intent: { _tag: 'UseBlock', target: portal.position } })
    expect(decideAutopilot(memory('return-portal', { end: { dragonDefeated: true } }), base, undefined)).toMatchObject({ _tag: 'Finished' })
    const end = inDimension(base, 'end')
    expect(decideAutopilot(memory('defeat-dragon'), { ...end, blocks: [] }, undefined)).toMatchObject({ _tag: 'Continue', intent: { _tag: 'Walk' } })
    expect(decideAutopilot(memory('defeat-dragon'), { ...end, blocks: [portal] }, undefined)).toMatchObject({ _tag: 'Finished', memory: { end: { dragonDefeated: true } } })
    expect(decideAutopilot(memory('return-portal', { end: { dragonDefeated: true } }), { ...end, blocks: [] }, undefined)).toMatchObject({ _tag: 'Continue', intent: { _tag: 'Walk' } })
    expect(decideGroupD(memory('destroy-crystal'), base)).toMatchObject({ _tag: 'GaveUp', reason: 'UnsupportedObjective' })
  }))
})
