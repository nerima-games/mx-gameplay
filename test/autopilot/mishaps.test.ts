import { describe, expect, it } from '@effect/vitest'
import { blockIdOf, type BlockIdSchema, EntityHealthPoints, EntityKind, InterpolationFraction, RandomSeed, StackCount } from '@nerima-games/mc-kernel'
import { itemStack, PlayerStorageSnapshotSchema, timeOfDay } from '@nerima-games/mc-sim'
import { Effect, Option, Result } from 'effect'
import { runFullRun } from '../../apps/progression-bot/full-run.js'
import { runProgressionBot } from '../../apps/progression-bot/main.js'
import { decideStrike } from '../../src/autopilot/chores.js'
import { startAutopilot } from '../../src/autopilot/decide.js'
import { hostileMobSnapshot, initialBehaviourOfKind, type MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { GoalStageId } from '../../src/domain/goal-catalog.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime, type HeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_ENTITIES_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID, GameplayEntityRosterSchema } from '../../src/stages/gameplay-owner-registrations.js'
import { blockPosition, position } from '../support/coordinate-fixtures.js'
import { enterMob } from '../support/late-mob.js'

type BlockName = Parameters<typeof blockIdOf>[0]
type Stacks = ReadonlyArray<readonly [Parameters<typeof itemStack>[0], number]>

const block = (name: BlockName) => Option.getOrThrow(blockIdOf(name))
const items = (stacks: Stacks) => stacks.map(([item, count]) => Result.getOrThrow(itemStack(item, StackCount(count))))
const still = { movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false }
const stage = (end: string) => ({ start: GoalStageId(end), end: GoalStageId(end) })

/** Ground of one kind up to the feet over 32 by 32 blocks, but for the cells given. */
const ground = (name: BlockName, inventory: Stacks, cells: ReadonlyArray<readonly [string, BlockName]> = []) => Effect.gen(function* () {
  const blocks = new Map<string, typeof BlockIdSchema.Type>()
  for (let x = -16; x < 16; x += 1) for (let z = -16; z < 16; z += 1) for (let y = 54; y <= 63; y += 1) blocks.set(`${x},${y},${z}`, block(name))
  for (const [cell, kind] of cells) blocks.set(cell, block(kind))
  const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0', '-1,0', '0,-1', '-1,-1'] }, inventory: items(inventory), spawnPose: { feetPosition: position(0.5, 64, 0.5), yawRadians: 0, pitchRadians: 0 } })
  const stores = { forDimension: () => world.chunkStore }
  const real = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
  yield* real.tick(still)
  return { world, stores, real }
})

const vitalsOf = (runtime: HeadlessRuntime) => Effect.map(runtime.state.survivalHunger.snapshot, (hunger) => hunger.vitals)
const held = (runtime: HeadlessRuntime) => Effect.map(runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema), ({ state }) => state.inventory.slots)
const mobs = (runtime: HeadlessRuntime) => Effect.map(runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema), ({ state }) => state.entities)

const give = (runtime: HeadlessRuntime, stack: Stacks[number]) => Effect.gen(function* () {
  const { revision, state } = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
  const free = state.inventory.slots.indexOf(undefined)
  const slots = state.inventory.slots.map((slot, index) => index === free ? items([stack])[0] : slot)
  yield* runtime.coordinator.commit({ expectedRevision: revision, expectedDimensions: [], changes: [{ ownerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID, state: { ...state, inventory: { ...state.inventory, slots } } }] })
})

/** Sprint until no more than this is left of the hunger bar, and then take this much harm. */
const wear = (runtime: HeadlessRuntime, hunger: number, harm: number) => Effect.gen(function* () {
  for (let report = 0; report < 80 && (yield* vitalsOf(runtime)).hungerPoints > hunger; report += 1) {
    yield* runtime.state.survivalHunger.submit({ _tag: 'sprint', distance: 40 })
    for (let tick = 0; tick < 10; tick += 1) yield* runtime.tick(still)
  }
  if (harm > 0) yield* runtime.state.survivalHunger.damage({ amount: harm, cause: 'generic' })
  expect(yield* vitalsOf(runtime)).toMatchObject({ hungerPoints: hunger, healthPoints: 20 - harm })
})

describe('mishaps of the runs on real terrain', () => {
  it.effect('strikes the spider in front when the blow at the one beside it would land there', () => Effect.gen(function* () {
    const { world, stores, real } = yield* ground('stone', [['stone_sword', 1]], [['1,64,1', 'stone']])
    const enter = (x: number, y: number, z: number) => enterMob(world, real, { kind: EntityKind('spider'), feetPosition: position(x, y, z), healthPoints: EntityHealthPoints(16), behaviour: hostileMobSnapshot(undefined) })
    const beside = yield* enter(1.5, 64, 0.5)
    const front = yield* enter(1.6, 65, 1)
    let decided: string | undefined
    const strike = decideStrike([EntityKind('spider')])
    yield* runProgressionBot(real, stores, stage('logs'), RandomSeed(1), undefined, { memory: startAutopilot(stage('logs'), RandomSeed(1)), distant: true, decide: (memory, seen, outcome) => {
      const decision = strike(memory, seen, outcome)
      if (decision._tag === 'Continue' && decision.intent._tag === 'Attack') decided = decision.intent.target
      return decision
    } })
    expect(decided).toBe(front)
    const left = yield* mobs(real)
    expect(left.find(({ id }) => id === beside)?.healthPoints).toBe(16)
    expect(left.find(({ id }) => id === front)?.healthPoints ?? 0).toBeLessThan(16)
  }))

  it.effect('eats while it waits for the morning', () => Effect.gen(function* () {
    const { world, stores, real } = yield* ground('dirt', [['stone_pickaxe', 1], ['stone_sword', 1], ['dirt', 16], ['cooked_beef', 4]])
    yield* world.time.setTimeOfDay(InterpolationFraction(0.8))
    let sheltered: number | undefined
    let starved = false
    let ticks = 0
    const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
      yield* real.tick(input)
      ticks += 1
      if (sheltered === undefined) return
      const { hungerPoints } = yield* Effect.orDie(vitalsOf(real))
      starved ||= hungerPoints <= 13
      if (!starved && ticks % 10 === 0) yield* Effect.orDie(real.state.survivalHunger.submit({ _tag: 'sprint', distance: 40 }))
      // The rest of the night is skipped.
      if (ticks - sheltered > 1500 && timeOfDay(yield* world.time.snapshot) > 0.76) yield* world.time.setTimeOfDay(InterpolationFraction(0.24))
    })
    const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick, enumerable: true } })
    expect(yield* runFullRun(runtime, stores, RandomSeed(1), { through: 'first-night', note: ({ type }) => { if (type === 'shelter') sheltered ??= ticks } })).toEqual({ _tag: 'Finished' })
    expect(starved).toBe(true)
    expect((yield* vitalsOf(real)).hungerPoints).toBeGreaterThanOrEqual(18)
  }))

  it.effect('goes for something to eat, hurt and with nothing at hand, before it digs on', () => Effect.gen(function* () {
    const { world, stores, real } = yield* ground('stone', [['wooden_pickaxe', 1], ['stone_sword', 1], ['crafting_table', 1], ['stick', 8], ['furnace', 1], ['coal', 8]])
    yield* wear(real, 15, 9)
    for (const [x, z] of [[-8, -8], [-10, -6], [-6, -10], [-9, -10], [-11, -9], [-7, -6]] as const) yield* enterMob(world, real, { kind: EntityKind('cow'), feetPosition: position(x + 0.5, 64, z + 0.5), healthPoints: EntityHealthPoints(10), behaviour: initialBehaviourOfKind(EntityKind('cow')) })
    expect(yield* runFullRun(real, stores, RandomSeed(1), { through: GoalStageId('stone-pickaxe') })).toEqual({ _tag: 'Finished' })
    expect((yield* vitalsOf(real)).hungerPoints).toBeGreaterThanOrEqual(18)
    expect((yield* held(real)).some((slot) => slot?.item === 'cooked_beef')).toBe(true)
  }))

  it.effect('throws stone away when the pack is too full to make anything', () => Effect.gen(function* () {
    const kept: Stacks = [['wooden_pickaxe', 1], ['stone_sword', 1], ['crafting_table', 1], ['oak_log', 4], ['cooked_beef', 5], ['iron_ingot', 3], ['flint', 1], ['gravel', 9]]
    const rock = Array.from({ length: 36 - kept.length }, (_, index) => [index % 2 === 0 ? 'cobblestone' : 'deepslate', 64] as const)
    const { stores, real } = yield* ground('stone', [...kept, ...rock])
    expect(yield* runFullRun(real, stores, RandomSeed(1), { through: GoalStageId('stone-pickaxe') })).toEqual({ _tag: 'Finished' })
    const slots = yield* held(real)
    const count = (item: string) => slots.reduce((sum, slot) => sum + (slot?.item === item ? slot.count : 0), 0)
    expect(count('stone_pickaxe')).toBe(1)
    expect(count('cobblestone')).toBeGreaterThanOrEqual(61)
    for (const [item, least] of kept) if (item !== 'oak_log' && item !== 'crafting_table') expect(count(item), item).toBeGreaterThanOrEqual(least)
  }))

  it.effect('does not dig in to heal after a meal on the way down a staircase', () => Effect.gen(function* () {
    const soil: Array<readonly [string, BlockName]> = []
    for (let x = -16; x < 16; x += 1) for (let z = -16; z < 16; z += 1) for (let y = 59; y <= 63; y += 1) soil.push([`${x},${y},${z}`, 'dirt'])
    const { stores, real } = yield* ground('stone', [['wooden_pickaxe', 1], ['stone_sword', 1], ['crafting_table', 1], ['stick', 8], ['dirt', 8]], soil)
    yield* wear(real, 18, 10)
    let fed = false
    let ate = false
    const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
      yield* real.tick(input)
      if ((yield* real.observe).pose.feetPosition.y > 61.5 || ate) return
      if (!fed) yield* Effect.orDie(give(real, ['cooked_beef', 4]))
      fed = true
      const { hungerPoints } = yield* Effect.orDie(vitalsOf(real))
      ate = hungerPoints > 18
      if (hungerPoints === 18) yield* Effect.orDie(real.state.survivalHunger.submit({ _tag: 'sprint', distance: 40 }))
    })
    const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick, enumerable: true } })
    expect(yield* runFullRun(runtime, stores, RandomSeed(1), { through: GoalStageId('stone-pickaxe') })).toEqual({ _tag: 'Finished' })
    expect(ate).toBe(true)
    expect((yield* vitalsOf(real)).healthPoints).toBeLessThan(18)
  }))

  it.effect('goes straight on after a meal when it is hardly hurt', () => Effect.gen(function* () {
    const { world, stores, real } = yield* ground('stone', [['stone_pickaxe', 1], ['cooked_beef', 6], ['cobblestone', 8]])
    for (let x = -3; x <= 3; x += 1) for (let z = 1; z <= 5; z += 1) for (let y = 64; y <= 67; y += 1) yield* world.chunkStore.setBlock(blockPosition(x, y, z), block('stone'))
    yield* wear(real, 14, 4)
    const before = (yield* real.observe).tick
    expect(yield* runFullRun(real, stores, RandomSeed(1), { through: GoalStageId('stone-pickaxe') })).toEqual({ _tag: 'Finished' })
    expect((yield* vitalsOf(real)).hungerPoints).toBeGreaterThanOrEqual(18)
    expect((yield* real.observe).tick - before).toBeLessThan(100)
  }))
})
