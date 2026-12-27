import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, blockIdOf, BlockIdSchema, EntityHealthPoints, type EntityId, EntityKind, InterpolationFraction, NonNegativeTickCount, RandomSeed, StackCount } from '@nerima-games/mc-kernel'
import { damageAt, itemStack, PlayerStorageSnapshotSchema, ReplicatedPlayerPoseSchema, timeOfDay } from '@nerima-games/mc-sim'
import { Deferred, Effect, Option, Result, Schema } from 'effect'
import { interruptOf, RUN_ELEMENTS, runFullRun } from '../../apps/progression-bot/full-run.js'
import { executeHeadless } from '../../apps/progression-bot/headless-executor.js'
import { makeBotSession, runProgressionBot } from '../../apps/progression-bot/main.js'
import { decideIronArmor, decideSparePickaxe, decideStockMeat, keepStairs, nextElementMemory, resumeElement } from '../../src/autopilot/chores.js'
import { startAutopilot, type AutopilotMemory } from '../../src/autopilot/decide.js'
import { ExplorationCount, ExplorationKey, startExploration } from '../../src/autopilot/explore.js'
import type { AutopilotObservation } from '../../src/autopilot/observation.js'
import { hostileMobSnapshot, initialBehaviourOfKind, type MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { GoalStageId } from '../../src/domain/goal-catalog.js'
import { mintEntityId } from '../../src/domain/in-memory-entity-manager.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime, type HeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_ENTITIES_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID, GameplayEntityRosterSchema } from '../../src/stages/gameplay-owner-registrations.js'
import { position } from '../support/coordinate-fixtures.js'
import { enterMob } from '../support/late-mob.js'

const block = (name: Parameters<typeof blockIdOf>[0]) => Option.getOrThrow(blockIdOf(name))
const items = (stacks: ReadonlyArray<readonly [Parameters<typeof itemStack>[0], number]>) => stacks.map(([item, count]) => Result.getOrThrow(itemStack(item, StackCount(count))))

const ground = (name: Parameters<typeof blockIdOf>[0]) => {
  const blocks = new Map<string, typeof BlockIdSchema.Type>()
  for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) for (let y = 58; y <= 63; y += 1) blocks.set(`${x},${y},${z}`, block(name))
  return blocks
}

const countOf = (runtime: HeadlessRuntime, item: string) => Effect.map(
  runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema),
  (storage) => storage.state.inventory.slots.reduce((sum, slot) => sum + (slot?.item === item ? slot.count : 0), 0),
)

const cookMeat = { start: GoalStageId('cook-meat'), end: GoalStageId('cook-meat') }

describe('chores', () => {
  it.effect('cooks one piece for the stage and then the rest of the stock in one load', () => Effect.gen(function* () {
    const blocks = ground('stone')
    blocks.set('9,64,8', block('furnace'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, inventory: items([['beef', 8], ['coal', 4]]), spawnPose: { feetPosition: position(8.5, 64, 8.5), yawRadians: 0, pitchRadians: 0 } })
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    const session = makeBotSession()
    const first = yield* runProgressionBot(runtime, stores, cookMeat, RandomSeed(1), undefined, { session })
    expect(first).toMatchObject({ _tag: 'Finished' })
    expect(yield* countOf(runtime, 'cooked_beef')).toBe(1)
    const next = nextElementMemory(first.memory, cookMeat)
    expect(next.smeltPhase).toBeUndefined()
    const second = yield* runProgressionBot(runtime, stores, cookMeat, RandomSeed(1), undefined, { session, memory: next, decide: decideStockMeat })
    expect(second).toMatchObject({ _tag: 'Finished' })
    expect(yield* countOf(runtime, 'cooked_beef')).toBe(8)
  }))

  it.effect('still cooks the meat when one furnace action fails', () => Effect.gen(function* () {
    const blocks = ground('stone')
    blocks.set('9,64,8', block('furnace'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, inventory: items([['beef', 1], ['coal', 2]]), spawnPose: { feetPosition: position(8.5, 64, 8.5), yawRadians: 0, pitchRadians: 0 } })
    const stores = { forDimension: () => world.chunkStore }
    const real = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    let calls = 0
    const furnace: HeadlessRuntime['furnace'] = { ...real.furnace, operate: (intent) => (calls += 1) === 2 ? Effect.succeed({ _tag: 'NoRoom' } as never) : real.furnace.operate(intent) }
    const runtime: HeadlessRuntime = Object.create(real, { furnace: { value: furnace, enumerable: true } })
    const pose = Schema.decodeUnknownSync(ReplicatedPlayerPoseSchema)({ feetPosition: { x: 8.5, y: 64, z: 8.5, dimension: 'overworld' }, yawRadians: 0, pitchRadians: 0 })
    const start = { pose, tick: (yield* real.observe).tick }
    const memory = { ...startAutopilot(cookMeat, RandomSeed(1)), exploration: startExploration(start) }
    const result = yield* runProgressionBot(runtime, stores, cookMeat, RandomSeed(1), (seen) => seen.tick > 2000, { memory })
    expect(result).toMatchObject({ _tag: 'Finished' })
    expect(yield* countOf(runtime, 'cooked_beef')).toBe(1)
    expect(calls).toBeGreaterThan(3)
  }))

  it.effect.each([
    { makes: 'the chestplate and leggings', carried: ['iron_helmet', 'iron_boots'] },
    { makes: 'the helmet and boots', carried: ['iron_chestplate', 'iron_leggings'] },
  ] as const)('comes to wear a whole suit of iron, making $makes out of ore, wood and stone', ({ carried }) => Effect.gen(function* () {
    const blocks = ground('stone')
    for (const [x, z] of [[6, 6], [6, 8], [6, 10], [8, 6], [8, 10], [10, 6], [10, 8], [10, 10]] as const) for (let y = 63; y <= 66; y += 1) blocks.set(`${x},${y},${z}`, block('iron_ore'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, inventory: items([['stone_pickaxe', 1], ['crafting_table', 1], ['oak_log', 12], ['cobblestone', 16], ['coal', 8], [carried[0], 1], [carried[1], 1]]), spawnPose: { feetPosition: position(8.5, 64, 8.5), yawRadians: 0, pitchRadians: 0 } })
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    const iron = { start: GoalStageId('iron-pickaxe'), end: GoalStageId('iron-pickaxe') }
    const pose = Schema.decodeUnknownSync(ReplicatedPlayerPoseSchema)({ feetPosition: { x: 8.5, y: 64, z: 8.5, dimension: 'overworld' }, yawRadians: 0, pitchRadians: 0 })
    const memory = { ...startAutopilot(iron, RandomSeed(1)), exploration: startExploration({ pose, tick: (yield* runtime.observe).tick }) }
    const result = yield* runProgressionBot(runtime, stores, iron, RandomSeed(1), (seen) => seen.tick > 9000, { memory, decide: decideIronArmor })
    expect(result).toMatchObject({ _tag: 'Finished' })
    const { equipment } = (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state
    expect(equipment.slots).toMatchObject({ head: { item: 'iron_helmet' }, chest: { item: 'iron_chestplate' }, legs: { item: 'iron_leggings' }, feet: { item: 'iron_boots' } })
  }))

  it.effect('keeps the staircase across an interruption, so a night underground stays ignored', () => Effect.gen(function* () {
    const pose = Schema.decodeUnknownSync(ReplicatedPlayerPoseSchema)({ feetPosition: { x: 8.5, y: 20, z: 8.5, dimension: 'overworld' }, yawRadians: 0, pitchRadians: 0 })
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: new Map(), loaded: ['0,0'] } })
    const real = yield* makeHeadlessRuntime(world, RandomSeed(1), { forDimension: () => world.chunkStore })
    yield* world.time.setTimeOfDay(InterpolationFraction(0.8))
    yield* real.tick({ movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false })
    const frame = yield* real.observe
    const observation = { pose, time: frame.time, vitals: { healthPoints: 20, hungerPoints: 20 }, entities: [], storage: { inventory: { slots: [] } } } as unknown as AutopilotObservation
    const stonePickaxe = { start: GoalStageId('stone-pickaxe'), end: GoalStageId('stone-pickaxe') }
    const stairs = { top: BlockAxis(64), heading: 0 as const, refused: ExplorationCount(0) }
    const exploration = { ...startExploration({ pose, tick: frame.tick }), stairs, visited: [ExplorationKey('seen')] }
    const interrupted = { ...startAutopilot(stonePickaxe, RandomSeed(1)), exploration }
    const resumed = nextElementMemory(resumeElement(interrupted, nextElementMemory(interrupted, cookMeat)), stonePickaxe)
    expect(resumed.exploration?.stairs).toEqual(stairs)
    expect(resumed.exploration?.visited).toEqual(['seen'])
    expect(interruptOf(observation, resumed)).toBeUndefined()
    expect(interruptOf(observation, nextElementMemory(interrupted, cookMeat))).toBe('night')
  }))

  it.effect('eats before going on when hungry', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks: ground('stone'), loaded: ['0,0'] },
      inventory: items([['stone_pickaxe', 1], ['cooked_beef', 8]]),
      spawnPose: { feetPosition: position(8.5, 64, 8.5), yawRadians: 0, pitchRadians: 0 },
    })
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    // Sprinting empties the saturation and then the hunger bar; one report of it counts only so far.
    for (let report = 0; report < 2; report += 1) {
      yield* runtime.state.survivalHunger.submit({ _tag: 'sprint', distance: 400 })
      for (let tick = 0; tick < 50; tick += 1) yield* runtime.tick({ movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false })
    }
    expect((yield* runtime.state.survivalHunger.snapshot).vitals.hungerPoints).toBeLessThanOrEqual(14)
    expect(yield* runFullRun(runtime, stores, RandomSeed(1), { through: GoalStageId('stone-pickaxe') })).toEqual({ _tag: 'Finished' })
    expect((yield* runtime.state.survivalHunger.snapshot).vitals.hungerPoints).toBeGreaterThanOrEqual(18)
  }))

  for (const [name, startsAt] of [['before night', 0.71], ['after night has begun', 0.8]] as const) it.effect(`passes the first night in a shelter on flat dirt with no sheep, and climbs out, starting ${name}`, () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks: ground('dirt'), loaded: ['0,0'] },
      inventory: items([['stone_pickaxe', 1], ['stone_sword', 1], ['dirt', 16], ['cooked_beef', 1]]),
      spawnPose: { feetPosition: position(8.5, 64, 8.5), yawRadians: 0, pitchRadians: 0 },
    })
    yield* world.time.setTimeOfDay(InterpolationFraction(startsAt))
    const stores = { forDimension: () => world.chunkStore }
    const real = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    const records: Array<Readonly<Record<string, unknown>>> = []
    // Most of the night is skipped; nothing happens in a closed shelter.
    const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
      yield* real.tick(input)
      const fraction = timeOfDay(yield* world.time.snapshot)
      if (fraction > 0.76 && (startsAt < 0.76 || records.some((record) => record['type'] === 'shelter'))) yield* world.time.setTimeOfDay(InterpolationFraction(0.24))
    })
    const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick, enumerable: true } })
    const result = yield* runFullRun(runtime, stores, RandomSeed(1), { through: 'first-night', note: (record) => { records.push(record) } })
    expect(result, JSON.stringify(result)).toEqual({ _tag: 'Finished' })
    expect(records.map((record) => record['type'])).toContain('shelter')
    expect((yield* runtime.observe).pose.feetPosition.y).toBeGreaterThanOrEqual(64)
    expect((yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints).toBe(20)
  }))

  it.effect('makes another pickaxe down a shaft when the one in use has ten blocks left', () => Effect.gen(function* () {
    const blocks = new Map<string, typeof BlockIdSchema.Type>()
    for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) for (let y = 20; y <= 30; y += 1) blocks.set(`${x},${y},${z}`, block('stone'))
    for (const y of [24, 25]) blocks.delete(`8,${y},8`)
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks, loaded: ['0,0'] },
      inventory: items([['stone_pickaxe', 1], ['cobblestone', 3], ['oak_log', 2]]),
      spawnPose: { feetPosition: position(8.5, 24, 8.5), yawRadians: 0, pitchRadians: 0 },
    })
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    const held = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    const worn = damageAt(held.state, { _tag: 'Inventory', slotIndex: held.state.inventory.slots.findIndex((slot) => slot?.item === 'stone_pickaxe') }, 116).storage
    yield* runtime.coordinator.commit({ expectedRevision: held.revision, expectedDimensions: [], changes: [{ ownerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID, state: worn }] })
    const iron = { start: GoalStageId('iron-pickaxe'), end: GoalStageId('iron-pickaxe') }
    const frame = yield* runtime.observe
    const pose = Schema.decodeUnknownSync(ReplicatedPlayerPoseSchema)({ feetPosition: { x: 8.5, y: 24, z: 8.5, dimension: 'overworld' }, yawRadians: 0, pitchRadians: 0 })
    let memory: AutopilotMemory = { ...startAutopilot(iron, RandomSeed(1)), exploration: { ...startExploration({ pose, tick: frame.tick }), stairs: { top: BlockAxis(64), heading: 0, refused: ExplorationCount(0) } } }
    const session = makeBotSession()
    let interrupt: ReturnType<typeof interruptOf>
    // Cutting on with the pickaxe wears it down until the run asks for a new one.
    const cut = yield* runProgressionBot(runtime, stores, iron, RandomSeed(1), (seen, current) => (interrupt = interruptOf(seen, current)) !== undefined || seen.tick > 5000, { memory, session, decide: (current) => ({ _tag: 'GaveUp', memory: current, reason: 'NoVisibleOre' }) })
    expect(cut._tag).toBe('Stopped')
    expect(interrupt).toBe('tool')
    memory = keepStairs(cut.memory, nextElementMemory(cut.memory, iron))
    const made = yield* runProgressionBot(runtime, stores, iron, RandomSeed(1), undefined, { memory, session, decide: decideSparePickaxe })
    expect(made).toMatchObject({ _tag: 'Finished' })
    expect(yield* countOf(runtime, 'stone_pickaxe')).toBe(2)
    expect(interruptOf({ ...(cut as Extract<typeof cut, { _tag: 'Stopped' }>).observation, storage: (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state }, made.memory)).toBeUndefined()
  }))

  it.effect('strikes back at a zombie met on the way to a stone pickaxe', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks: ground('stone'), loaded: ['0,0'] },
      inventory: items([['wooden_pickaxe', 1], ['stone_sword', 1], ['crafting_table', 1], ['stick', 8]]),
      spawnPose: { feetPosition: position(8.5, 64, 8.5), yawRadians: 0, pitchRadians: 0 },
    })
    const zombie = yield* world.entities.spawn({ kind: EntityKind('zombie'), feetPosition: position(10.5, 64, 8.5), healthPoints: EntityHealthPoints(20), behaviour: hostileMobSnapshot(undefined) })
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    expect(yield* runFullRun(runtime, stores, RandomSeed(1), { through: GoalStageId('stone-pickaxe') })).toEqual({ _tag: 'Finished' })
    const roster = yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
    expect(roster.state.entities.map((entity) => entity.id)).not.toContain(zombie.id)
    expect((yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints).toBeGreaterThan(8)
  }))

  it.effect('leaves the pickaxe it is making to strike at a zombie that comes', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks: ground('dirt'), loaded: ['0,0'] },
      inventory: items([['stone_pickaxe', 1], ['wooden_pickaxe', 1], ['crafting_table', 1], ['stick', 8], ['wooden_sword', 1]]),
      spawnPose: { feetPosition: position(8.5, 64, 8.5), yawRadians: 0, pitchRadians: 0 },
    })
    const stores = { forDimension: () => world.chunkStore }
    const real = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    const storage = real.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    const roster = real.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
    // Ten blocks are left in the better pickaxe.
    const held = yield* storage
    yield* real.coordinator.commit({ expectedRevision: held.revision, expectedDimensions: [], changes: [{ ownerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID, state: damageAt(held.state, { _tag: 'Inventory', slotIndex: held.state.inventory.slots.findIndex((slot) => slot?.item === 'stone_pickaxe') }, 121).storage }] })
    /** Down the staircase, enough stone for a pickaxe and a sword comes to hand. */
    const find = Effect.gen(function* () {
      const { revision, state } = yield* storage
      const free = state.inventory.slots.indexOf(undefined)
      const slots = state.inventory.slots.map((slot, index) => index === free ? items([['cobblestone', 5]])[0] : slot)
      yield* real.coordinator.commit({ expectedRevision: revision, expectedDimensions: [], changes: [{ ownerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID, state: { ...state, inventory: { ...state.inventory, slots } } }] })
    })
    const events: Array<string> = []
    let zombie: EntityId | undefined
    let before = 20
    const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
      yield* real.tick(input)
      const feet = (yield* real.observe).pose.feetPosition
      if (events.length === 0 && feet.y < 63.5) { events.push('found'); yield* Effect.orDie(find) }
      if (events.length === 1 && (yield* countOf(real, 'crafting_table')) === 0) {
        events.push('met')
        zombie = yield* enterMob(world, real, { kind: EntityKind('zombie'), feetPosition: position(feet.x - 1, Math.round(feet.y) + 1, feet.z), healthPoints: EntityHealthPoints(20), behaviour: hostileMobSnapshot(undefined) })
      }
      const health = zombie === undefined ? 20 : (yield* Effect.orDie(roster)).state.entities.find(({ id }) => id === zombie)?.healthPoints ?? 0
      if ((yield* countOf(real, 'stone_pickaxe')) > 1 && !events.includes('made')) events.push('made')
      // Daylight burns it a point at a time; a sword takes more at once.
      if (before - health >= 2 && !events.includes('struck')) events.push('struck')
      before = health
    })
    const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick, enumerable: true } })
    expect(yield* runFullRun(runtime, stores, RandomSeed(1), { through: GoalStageId('stone-sword') })).toEqual({ _tag: 'Finished' })
    yield* runtime.tick({ movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false })
    expect(events.slice(0, 3)).toEqual(['found', 'met', 'struck'])
  }))

  it.effect('goes back to the table a creeper drove it from and finishes the spare pickaxe', () => Effect.gen(function* () {
    const blocks = new Map<string, typeof BlockIdSchema.Type>()
    // The staircase comes out into a cave, too wide to shut a creeper out of.
    for (let x = 0; x < 16; x += 1) for (let z = 0; z < 48; z += 1) for (let y = 52; y <= 63; y += 1) if (y < 61 || y > 62 || x < 10 || x > 14 || z < 2 || z > 45) blocks.set(`${x},${y},${z}`, block('dirt'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks, loaded: ['0,0', '0,1', '0,2'] },
      inventory: items([['stone_pickaxe', 1], ['wooden_pickaxe', 1], ['stone_sword', 1], ['cooked_beef', 32], ['bed', 1], ['crafting_table', 1], ['oak_log', 32]]),
      spawnPose: { feetPosition: position(7.5, 64, 12.5), yawRadians: 0, pitchRadians: 0 },
    })
    yield* world.time.setTimeOfDay(InterpolationFraction(0.8))
    const stores = { forDimension: () => world.chunkStore }
    const real = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    const storage = real.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    const roster = real.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
    /** Far from any tree the wood has run out, and ten blocks are left in the better pickaxe. */
    const runOut = Effect.gen(function* () {
      const { revision, state } = yield* storage
      const left = items([['cobblestone', 3], ['stick', 2], ['crafting_table', 1]])
      const slots = state.inventory.slots.map((slot, index) => state.inventoryDurability[index] === null && slot?.item !== 'cooked_beef' ? left.shift() : slot)
      const slotIndex = slots.findIndex((slot) => slot?.item === 'stone_pickaxe')
      yield* real.coordinator.commit({ expectedRevision: revision, expectedDimensions: [], changes: [{ ownerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID, state: damageAt({ ...state, inventory: { ...state.inventory, slots } }, { _tag: 'Inventory', slotIndex }, 121).storage }] })
    })
    const events: Array<string> = []
    let creeper: EntityId | undefined
    let table = { x: 0, z: 0 }
    let deadline = Infinity
    const over = yield* Deferred.make<void>()
    const tick: HeadlessRuntime['tick'] = (input) => Effect.orDie(Effect.gen(function* () {
      yield* real.tick(input)
      const { pose: { feetPosition: feet }, tick: now } = yield* real.observe
      if (events.length === 0 && feet.x > 10 && feet.y < 61.5) {
        events.push('run out')
        yield* runOut
      } else if (events.length === 1 && (yield* countOf(real, 'crafting_table')) === 0) {
        events.push('met')
        table = feet
        creeper = yield* enterMob(world, real, { kind: EntityKind('creeper'), feetPosition: position(feet.x + 2, 61, feet.z - 4), healthPoints: EntityHealthPoints(20), behaviour: initialBehaviourOfKind(EntityKind('creeper')) })
        // What enters now is first seen a tick later, and by then the pickaxe would be made.
        yield* real.tick({ movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false })
      } else if (events.length === 2 && Math.hypot(feet.x - table.x, feet.z - table.z) > 6) {
        events.push('away')
        deadline = now + 400
        const { revision, state } = yield* roster
        yield* real.coordinator.commit({ expectedRevision: revision, expectedDimensions: [], changes: [{ ownerId: GAMEPLAY_ENTITIES_OWNER_ID, state: { ...state, entities: state.entities.filter(({ id }) => id !== creeper) } }] })
      } else if (events.length === 3 && ((yield* countOf(real, 'stone_pickaxe')) > 1 || now > deadline)) {
        events.push(now > deadline ? 'given up' : 'made')
        yield* Deferred.succeed(over, undefined)
      }
    }))
    const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick, enumerable: true } })
    yield* Effect.raceFirst(runFullRun(runtime, stores, RandomSeed(1), { through: GoalStageId('iron-pickaxe') }), Deferred.await(over))
    expect(events).toEqual(['run out', 'met', 'away', 'made'])
  }))

  it.effect('ends the run when no shelter can be made, even on a staircase', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks: ground('dirt'), loaded: ['0,0'] },
      inventory: items([['wooden_pickaxe', 1], ['crafting_table', 1], ['stick', 8]]),
      spawnPose: { feetPosition: position(8.5, 64, 8.5), yawRadians: 0, pitchRadians: 0 },
    })
    const stores = { forDimension: () => world.chunkStore }
    const real = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    let sheltering = false
    // Night falls on the first step down, and what comes for the player ends the digging of the shelter.
    const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
      yield* real.tick(input)
      if ((yield* real.observe).pose.feetPosition.y < 64) yield* world.time.setTimeOfDay(InterpolationFraction(0.8))
      if (sheltering) yield* real.state.survivalHunger.damage({ amount: 20, cause: 'generic' })
    })
    const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick, enumerable: true } })
    const result = yield* runFullRun(runtime, stores, RandomSeed(1), {
      through: GoalStageId('stone-pickaxe'),
      watch: (seen) => { sheltering ||= seen.pose.feetPosition.y < 64 && timeOfDay(seen.time) > 0.75 },
    })
    expect(result).toEqual({ _tag: 'GaveUp', reason: 'player died while constructing shelter', element: 'stone-pickaxe' })
  }))

  it.effect.each([
    { name: 'a zombie that came', kind: 'zombie', at: position(6.5, 64, 8.5), after: 190, suit: [], well: [] },
    { name: 'a zombie villager that dropped in on it, dressed in iron,', kind: 'zombie_villager', at: position(8.5, 66, 8.5), after: 60, suit: ['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots'], well: ['7,64,8', '7,65,8', '8,64,7', '8,65,7', '8,64,9', '8,65,9'] },
  ] as const)('takes the meat out of the furnace after striking down $name while it cooked', ({ kind, at, after, suit, well }) => Effect.gen(function* () {
    const blocks = ground('stone')
    blocks.set('9,64,8', block('furnace'))
    for (const cell of well) blocks.set(cell, block('stone'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks, loaded: ['0,0'] },
      inventory: items([['stone_pickaxe', 1], ['stone_sword', 1], ['beef', 1], ['coal', 2], ...suit.map((item) => [item, 1] as const)]),
      spawnPose: { feetPosition: position(8.5, 64, 8.5), yawRadians: 0, pitchRadians: 0 },
    })
    const stores = { forDimension: () => world.chunkStore }
    const real = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    for (const piece of suit.keys()) expect((yield* executeHeadless(real, stores, { _tag: 'Equip', location: { _tag: 'Inventory', slotIndex: 4 + piece } }))._tag).toBe('Completed')
    let cooking = -1
    const furnace: HeadlessRuntime['furnace'] = { ...real.furnace, operate: (intent) => { cooking += 1; return real.furnace.operate(intent) } }
    const zombie = { kind: EntityKind(kind), feetPosition: at, healthPoints: EntityHealthPoints(20), behaviour: initialBehaviourOfKind(EntityKind(kind)) }
    const roster = real.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
    const arrive = Effect.gen(function* () {
      const { revision, state } = yield* roster
      const id = mintEntityId(zombie.kind, state.nextSerial)
      const entities = [...state.entities, { ...zombie, id, dimension: 'overworld' }]
      yield* real.coordinator.commit({ expectedRevision: revision, expectedDimensions: [], changes: [{ ownerId: GAMEPLAY_ENTITIES_OWNER_ID, state: { ...state, entities, nextSerial: state.nextSerial + 1 } }] })
      return id
    })
    let ticks = 0
    let visitor: EntityId | undefined
    let health: number = zombie.healthPoints
    let struck = false
    let blows = 0
    let left = 20
    const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
      yield* real.tick(input)
      const { healthPoints } = (yield* Effect.orDie(real.state.survivalHunger.snapshot)).vitals
      if (healthPoints < left) blows += 1
      left = healthPoints
      if (cooking >= 1 && (ticks += 1) === after) visitor = yield* Effect.orDie(arrive)
      const now = (yield* Effect.orDie(roster)).state.entities.find(({ id }) => id === visitor)?.healthPoints
      // Daylight burns it a point at a time; a sword takes more at once.
      struck ||= now !== undefined && health - now >= 4
      health = now ?? health
    })
    const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick, enumerable: true }, furnace: { value: furnace, enumerable: true } })
    expect(yield* runFullRun(runtime, stores, RandomSeed(1), { through: GoalStageId('cook-meat') })).toEqual({ _tag: 'Finished' })
    expect(yield* countOf(runtime, 'cooked_beef')).toBe(1)
    expect(struck).toBe(true)
    expect(blows).toBeLessThanOrEqual(3)
    expect((yield* roster).state.entities.map((entity) => entity.id)).not.toContain(visitor)
  }))

  /** Beside a furnace, struck in each of the ticks given, counted from the first. */
  const kitchen = (blowsAt: ReadonlyArray<number>, loss = 3) => Effect.gen(function* () {
    const blocks = ground('stone')
    blocks.set('9,64,8', block('furnace'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks, loaded: ['0,0'] },
      inventory: items([['beef', 1], ['coal', 1]]),
      spawnPose: { feetPosition: position(8.5, 64, 8.5), yawRadians: 0, pitchRadians: 0 },
    })
    const stores = { forDimension: () => world.chunkStore }
    const real = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    let ticks = 0
    const used: Array<number> = []
    const tick: HeadlessRuntime['tick'] = (input) => Effect.tap(real.tick(input), () => Effect.sync(() => { ticks += 1 }))
    const furnace: HeadlessRuntime['furnace'] = { ...real.furnace, operate: (intent) => { used.push(ticks); return real.furnace.operate(intent) } }
    const snapshot = Effect.map(real.state.survivalHunger.snapshot, (hunger) => ({ ...hunger, vitals: { ...hunger.vitals, healthPoints: 20 - loss * blowsAt.filter((at) => at <= ticks).length } }) as typeof hunger)
    const survivalHunger: typeof real.state.survivalHunger = Object.create(real.state.survivalHunger, { snapshot: { value: snapshot, enumerable: true } })
    const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick, enumerable: true }, furnace: { value: furnace, enumerable: true }, state: { value: { ...real.state, survivalHunger }, enumerable: true } })
    return { runtime, stores, used, ticks: () => ticks }
  })

  it.effect.each([[[4], 'TimedOut', 4], [[5], 'Completed', 5], [[], 'Completed', 5]] as const)('with blows at %j a wait of five ticks ends as %s', ([blowsAt, ended, after]) => Effect.gen(function* () {
    const { runtime, stores, ticks } = yield* kitchen(blowsAt)
    expect((yield* executeHeadless(runtime, stores, { _tag: 'Wait', ticks: NonNegativeTickCount(5) }))._tag).toBe(ended)
    expect(ticks()).toBe(after)
  }))

  it.effect('waits on through what hunger takes', () => Effect.gen(function* () {
    const { runtime, stores, ticks } = yield* kitchen([2], 1)
    expect((yield* executeHeadless(runtime, stores, { _tag: 'Wait', ticks: NonNegativeTickCount(5) }))._tag).toBe('Completed')
    expect(ticks()).toBe(5)
  }))

  /** Wait next to a mob, in iron, and tell how the wait ended and what each loss of health was. */
  const waitBeside = (kind: string, suit: ReadonlyArray<Parameters<typeof itemStack>[0]>, options: Readonly<{ walled?: boolean; starving?: boolean }> = {}) => Effect.gen(function* () {
    const blocks = ground('stone')
    if (options.walled === true) for (let z = 0; z < 16; z += 1) for (let y = 64; y <= 67; y += 1) blocks.set(`10,${y},${z}`, block('stone'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, inventory: items(suit.map((item) => [item, 1])), spawnPose: { feetPosition: position(8.5, 64, 8.5), yawRadians: 0, pitchRadians: 0 } })
    const stores = { forDimension: () => world.chunkStore }
    const real = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    for (const [slotIndex] of suit.entries()) expect((yield* executeHeadless(real, stores, { _tag: 'Equip', location: { _tag: 'Inventory', slotIndex } }))._tag).toBe('Completed')
    yield* enterMob(world, real, { kind: EntityKind(kind), feetPosition: position(12.5, 64, 8.5), healthPoints: EntityHealthPoints(20), behaviour: initialBehaviourOfKind(EntityKind(kind)) })
    let ticks = 0
    // Hunger takes one at a time.
    const snapshot = options.starving === true ? Effect.map(real.state.survivalHunger.snapshot, (hunger) => ({ ...hunger, vitals: { ...hunger.vitals, healthPoints: ticks < 30 ? 20 : 19 } }) as typeof hunger) : real.state.survivalHunger.snapshot
    const survivalHunger: typeof real.state.survivalHunger = Object.create(real.state.survivalHunger, { snapshot: { value: snapshot, enumerable: true } })
    const losses: Array<number> = []
    let before = 20
    const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
      yield* real.tick(input)
      ticks += 1
      const { healthPoints } = (yield* Effect.orDie(snapshot)).vitals
      if (healthPoints < before) losses.push(before - healthPoints)
      before = healthPoints
    })
    const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick, enumerable: true }, state: { value: { ...real.state, survivalHunger }, enumerable: true } })
    const { _tag: ended } = yield* executeHeadless(runtime, stores, { _tag: 'Wait', ticks: NonNegativeTickCount(120) })
    return { ended, losses }
  })

  it.effect.each([
    { worn: 'two pieces', suit: ['iron_chestplate', 'iron_leggings'] },
    { worn: 'a whole suit', suit: ['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots'] },
  ] as const)('ends a wait at the first blow, however little of it comes through $worn of iron', ({ suit }) => Effect.gen(function* () {
    const { ended, losses } = yield* waitBeside('zombie_villager', suit)
    expect(losses).toHaveLength(1)
    expect(losses[0]).toBeLessThan(2)
    expect(ended).toBe('TimedOut')
  }))

  it.effect.each([
    { beside: 'a cow', kind: 'cow', walled: false },
    { beside: 'a zombie out of sight behind a wall', kind: 'zombie', walled: true },
  ])('waits on through what hunger takes beside $beside', ({ kind, walled }) => Effect.gen(function* () {
    expect(yield* waitBeside(kind, [], { walled, starving: true })).toEqual({ ended: 'Completed', losses: [1] })
  }))

  it.effect.each([[[]], [[50]], [[50, 120, 190]]] as const)('leaves the meat in the furnace until it is done without the exploring layer, with blows at %j', ([blowsAt]) => Effect.gen(function* () {
    const { runtime, stores, used } = yield* kitchen(blowsAt)
    expect((yield* runProgressionBot(runtime, stores, cookMeat, RandomSeed(1)))._tag).toBe('Finished')
    expect(yield* countOf(runtime, 'cooked_beef')).toBe(1)
    expect(used).toHaveLength(3)
    expect(used[2]! - used[1]!).toBe(201)
  }))

  it.effect('waits for the furnace again when a run stopped by a blow is taken up from its memory', () => Effect.gen(function* () {
    const { runtime, stores, used } = yield* kitchen([50, 120])
    const stopped = yield* runProgressionBot(runtime, stores, cookMeat, RandomSeed(1), (observation) => observation.vitals.healthPoints < 17)
    expect(stopped).toMatchObject({ _tag: 'Stopped', memory: { smeltPhase: 'wait' } })
    expect((yield* runProgressionBot(runtime, stores, cookMeat, RandomSeed(1), undefined, { memory: stopped.memory }))._tag).toBe('Finished')
    expect(yield* countOf(runtime, 'cooked_beef')).toBe(1)
    expect(used).toHaveLength(3)
  }))

  it.effect('ends the run when an interruption comes back over and over within one tick', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks: ground('stone'), loaded: ['0,0'] },
      inventory: items([['cooked_beef', 1]]),
      spawnPose: { feetPosition: position(8.5, 64, 8.5), yawRadians: 0, pitchRadians: 0 },
    })
    const stores = { forDimension: () => world.chunkStore }
    const real = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    // Hungry whenever the run looks whether to go on, and fed again once it goes to eat.
    let reads = 0
    const snapshot = Effect.map(real.state.survivalHunger.snapshot, (hunger) => ({ ...hunger, vitals: { ...hunger.vitals, hungerPoints: reads++ % 2 === 1 ? 14 : 20 } }) as typeof hunger)
    const survivalHunger: typeof real.state.survivalHunger = Object.create(real.state.survivalHunger, { snapshot: { value: snapshot, enumerable: true } })
    const runtime: HeadlessRuntime = Object.create(real, { state: { value: { ...real.state, survivalHunger }, enumerable: true } })
    expect(yield* runFullRun(runtime, stores, RandomSeed(1), { through: GoalStageId('stone-pickaxe') })).toEqual({ _tag: 'GaveUp', reason: 'interrupted over and over without a tick going by', element: 'stone-pickaxe' })
  }))

  it.effect.each([[39, 'interrupted over and over without a tick going by'], [40, 'driven back over and over']] as const)('after %i heavy blows ends the run as %s', ([heavyBlows, reason]) => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks: ground('stone'), loaded: ['0,0'] },
      inventory: items([['cooked_beef', 1]]),
      spawnPose: { feetPosition: position(8.5, 64, 8.5), yawRadians: 0, pitchRadians: 0 },
    })
    const stores = { forDimension: () => world.chunkStore }
    const real = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    let ticks = 0
    const tick: HeadlessRuntime['tick'] = (input) => Effect.tap(real.tick(input), () => Effect.sync(() => { ticks += 1 }))
    // Struck in every other tick and healed in between, until it is hungry at every other look.
    let reads = 0
    const snapshot = Effect.map(real.state.survivalHunger.snapshot, (hunger) => ({ ...hunger, vitals: { ...hunger.vitals, healthPoints: ticks % 2 === 1 && ticks < heavyBlows * 2 ? 13 : 20, hungerPoints: ticks >= 80 && reads++ % 2 === 1 ? 14 : 20 } }) as typeof hunger)
    const survivalHunger: typeof real.state.survivalHunger = Object.create(real.state.survivalHunger, { snapshot: { value: snapshot, enumerable: true } })
    const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick, enumerable: true }, state: { value: { ...real.state, survivalHunger }, enumerable: true } })
    expect(yield* runFullRun(runtime, stores, RandomSeed(1), { through: GoalStageId('stone-pickaxe') })).toEqual({ _tag: 'GaveUp', reason, element: 'stone-pickaxe' })
  }))

  it('fetches water after the bucket is made and before going down for lava', () => {
    const at = (element: string) => RUN_ELEMENTS.findIndex((candidate) => candidate === element)
    expect(at('bucket')).toBeLessThan(at('fetch-water'))
    expect(at('fetch-water')).toBeLessThan(at('obsidian'))
    expect(at('stock-nether-meat')).toBe(at('enter-nether') - 1)
    // The climb for water is made in armor.
    expect(at('iron-armor')).toBeGreaterThan(at('bucket'))
    expect(at('iron-armor')).toBeLessThan(at('fetch-water'))
    // Wood is gathered on the surface, whether or not the first evening left time for it.
    expect(RUN_ELEMENTS.lastIndexOf('pack')).toBeGreaterThan(at('first-night'))
    expect(RUN_ELEMENTS.lastIndexOf('pack')).toBeLessThan(at('iron-pickaxe'))
  })
})
