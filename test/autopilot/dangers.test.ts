import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, blockIdOf, BlockId, BlockIdSchema, blockPosition, EntityHealthPoints, EntityKind, InterpolationFraction, RandomSeed, StackCount } from '@nerima-games/mc-kernel'
import { itemStack, PlayerStorageSnapshotSchema, timeOfDay } from '@nerima-games/mc-sim'
import { Deferred, Effect, Option, Result } from 'effect'
import { runFullRun } from '../../apps/progression-bot/full-run.js'
import { hostileMobSnapshot, type MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { GoalStageId } from '../../src/domain/goal-catalog.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime, type HeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_ENTITIES_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID, GameplayEntityRosterSchema } from '../../src/stages/gameplay-owner-registrations.js'
import { position } from '../support/coordinate-fixtures.js'
import { enterMob } from '../support/late-mob.js'

type BlockName = Parameters<typeof blockIdOf>[0]
type Stacks = ReadonlyArray<readonly [Parameters<typeof itemStack>[0], number]>

const block = (name: BlockName) => Option.getOrThrow(blockIdOf(name))
const items = (stacks: Stacks) => stacks.map(([item, count]) => Result.getOrThrow(itemStack(item, StackCount(count))))
const still = { movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false }

/** Ground of one kind up to the feet, with one zombie to come, and count of what it does to the player before it is struck itself. */
const encounter = (ground: BlockName, inventory: Stacks, timeOfDayAtStart?: number, x = 8.5) => Effect.gen(function* () {
  const blocks = new Map<string, typeof BlockIdSchema.Type>()
  for (let bx = 0; bx < 16; bx += 1) for (let bz = 0; bz < 16; bz += 1) for (let by = 54; by <= 63; by += 1) blocks.set(`${bx},${by},${bz}`, block(ground))
  const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, inventory: items(inventory), spawnPose: { feetPosition: position(x, 64, 8.5), yawRadians: 0, pitchRadians: 0 } })
  if (timeOfDayAtStart !== undefined) yield* world.time.setTimeOfDay(InterpolationFraction(timeOfDayAtStart))
  const stores = { forDimension: () => world.chunkStore }
  const real = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
  const met = { ticks: 0, blows: 0, struck: false }
  let zombie: Readonly<{ id: string; health: number }> | undefined
  let health = 20
  const comes = (at: Readonly<{ x: number; y: number; z: number }>) => Effect.gen(function* () {
    const id = yield* enterMob(world, real, { kind: EntityKind('zombie'), feetPosition: position(at.x, at.y, at.z), healthPoints: EntityHealthPoints(20), behaviour: hostileMobSnapshot(undefined) })
    zombie = { id, health: 20 }
    health = (yield* real.state.survivalHunger.snapshot).vitals.healthPoints
  })
  /** Look at both after a tick. */
  const watch = Effect.gen(function* () {
    if (zombie === undefined || met.struck) return
    const { id, health: before } = zombie
    met.ticks += 1
    const now = (yield* real.state.survivalHunger.snapshot).vitals.healthPoints
    if (health - now >= 2) met.blows += 1
    health = now
    const left = (yield* Effect.orDie(real.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema))).state.entities.find((entity) => entity.id === id)?.healthPoints ?? 0
    // Daylight burns it a point at a time; a sword takes more at once.
    met.struck = before - left >= 4
    zombie = { id, health: left }
  })
  return { world, stores, real, met, comes, watch, come: () => zombie !== undefined }
})

const give = (runtime: HeadlessRuntime, stack: Stacks[number]) => Effect.orDie(Effect.gen(function* () {
  const { revision, state } = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
  const free = state.inventory.slots.indexOf(undefined)
  const slots = state.inventory.slots.map((slot, index) => index === free ? items([stack])[0] : slot)
  yield* runtime.coordinator.commit({ expectedRevision: revision, expectedDimensions: [], changes: [{ ownerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID, state: { ...state, inventory: { ...state.inventory, slots } } }] })
}))

const vitalsOf = (runtime: HeadlessRuntime) => Effect.map(runtime.state.survivalHunger.snapshot, (hunger) => hunger.vitals)

/** Hungry and hurt, so that it eats before anything else. Sprinting empties the saturation and then the hunger bar. */
const wear = (runtime: HeadlessRuntime) => Effect.gen(function* () {
  for (let report = 0; report < 40 && (yield* vitalsOf(runtime)).hungerPoints > 15; report += 1) {
    yield* runtime.state.survivalHunger.submit({ _tag: 'sprint', distance: 40 })
    for (let tick = 0; tick < 10; tick += 1) yield* runtime.tick(still)
  }
  yield* runtime.state.survivalHunger.damage({ amount: 9, cause: 'generic' })
  expect(yield* vitalsOf(runtime)).toMatchObject({ hungerPoints: 15, healthPoints: 11 })
})

const through = GoalStageId('stone-pickaxe')
const tools: Stacks = [['wooden_pickaxe', 1], ['crafting_table', 1], ['stick', 8], ['stone_sword', 1]]

describe('dangers met on the way', () => {
  it.effect('strikes at a zombie that comes while it goes back up a staircase', () => Effect.gen(function* () {
    const { stores, real, met, comes, watch, come } = yield* encounter('dirt', tools)
    let lowest: number | undefined
    const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
      // Held up while the zombie is about, as by a passage still to be cut.
      yield* real.tick(come() && !met.struck ? { ...input, movement: still.movement } : input)
      yield* watch
      const { grounded, pose: { feetPosition: { x, y, z } } } = yield* real.observe
      if (lowest === undefined && y < 60.5) yield* Effect.orDie(real.state.survivalHunger.damage({ amount: 3, cause: 'generic' }))
      if (lowest !== undefined || y < 60.5) lowest = Math.min(lowest ?? y, y)
      // One step back up it meets the zombie, on the next.
      if (!come() && grounded && lowest !== undefined && y > lowest + 0.9) yield* comes({ x: x - 1, y: Math.round(y) + 1, z })
      if (met.struck && !given) { given = true; yield* give(real, ['cobblestone', 3]) }
    })
    let given = false
    const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick, enumerable: true } })
    expect(yield* runFullRun(runtime, stores, RandomSeed(1), { through })).toEqual({ _tag: 'Finished' })
    expect(met.struck).toBe(true)
    expect(met.blows).toBeLessThanOrEqual(1)
  }))

  it.effect('strikes again as soon as one it saw but could not hit has come nearer', () => Effect.gen(function* () {
    const { world, stores, real, met, comes, watch } = yield* encounter('stone', tools, undefined, 8.1)
    // Under this the feet of the zombie are in sight, and the rest of it cannot be hit.
    const lintel = blockPosition(BlockAxis(9), BlockAxis(65), BlockAxis(8))
    yield* world.chunkStore.setBlock(lintel, block('obsidian'))
    yield* comes({ x: 10.4, y: 64, z: 8.5 })
    const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
      yield* real.tick(met.struck ? input : { ...input, movement: still.movement })
      yield* watch
      if (met.ticks === 10) yield* Effect.orDie(world.chunkStore.setBlock(lintel, BlockId(0)))
    })
    const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick, enumerable: true } })
    expect(yield* runFullRun(runtime, stores, RandomSeed(1), { through })).toEqual({ _tag: 'Finished' })
    expect(met.struck).toBe(true)
    expect(met.ticks).toBeGreaterThan(10)
    expect(met.ticks).toBeLessThan(40)
  }))

  it.effect('faces a zombie that approaches while the shelter is being dug', () => Effect.gen(function* () {
    const { stores, real, met, comes, watch, come } = yield* encounter('dirt', [['stone_pickaxe', 1], ['stone_sword', 1], ['dirt', 16], ['cooked_beef', 1]], 0.8)
    const interrupts: unknown[] = []
    const over = yield* Deferred.make<void>()
    let ticks = 0
    const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
      yield* real.tick(input)
      yield* watch
      if (!come() && input.viewpoint?.pitchRadians === -Math.PI / 2) {
        const { x, y, z } = (yield* real.observe).pose.feetPosition
        yield* comes({ x: x + 1, y, z })
      }
      ticks += 1
      if (met.struck || met.ticks >= 40 || ticks >= 300) yield* Deferred.succeed(over, undefined)
    })
    const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick, enumerable: true } })
    yield* Effect.raceFirst(runFullRun(runtime, stores, RandomSeed(1), { through: 'first-night', note: (record) => {
      if (record['type'] === 'shelter-interrupt') interrupts.push(record['interrupt'])
    } }), Deferred.await(over))
    expect(interrupts).toContain('strike')
    expect(met.struck).toBe(true)
  }))

  it.effect('strikes at a zombie that gets into the shelter while it waits for the morning', () => Effect.gen(function* () {
    const { world, stores, real, met, comes, watch, come } = yield* encounter('dirt', [['stone_pickaxe', 1], ['stone_sword', 1], ['dirt', 16], ['cooked_beef', 1]], 0.8)
    let sheltered = false
    const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
      yield* real.tick(input)
      yield* watch
      if (sheltered && !come()) {
        const { x, y, z } = (yield* real.observe).pose.feetPosition
        yield* comes({ x: x + 0.2, y, z })
      }
      // The rest of the night is skipped once the fight is on.
      if (met.struck && timeOfDay(yield* world.time.snapshot) > 0.76) yield* world.time.setTimeOfDay(InterpolationFraction(0.24))
    })
    const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick, enumerable: true } })
    expect(yield* runFullRun(runtime, stores, RandomSeed(1), { through: 'first-night', note: ({ type }) => { sheltered ||= type === 'shelter' } })).toEqual({ _tag: 'Finished' })
    expect(met.struck).toBe(true)
    expect(met.blows).toBeLessThanOrEqual(2)
  }))

  it.effect('eats the raw meat it carries when hurt too much to heal without', () => Effect.gen(function* () {
    const { stores, real } = yield* encounter('stone', [['stone_pickaxe', 1], ['chicken', 1], ['beef', 3], ['mutton', 1]])
    const vitals = vitalsOf(real)
    yield* wear(real)
    expect(yield* runFullRun(real, stores, RandomSeed(1), { through })).toEqual({ _tag: 'Finished' })
    expect((yield* vitals).hungerPoints).toBeGreaterThanOrEqual(18)
    const { state } = yield* real.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    expect(state.inventory.slots.flatMap((slot) => slot === undefined ? [] : [[slot.item, slot.count]])).toEqual(expect.arrayContaining([['chicken', 1], ['beef', 2], ['mutton', 1]]))
  }))

  for (const walled of [true, false]) it.effect(walled ? 'hides in the rock beside it until it has healed before it goes on' : 'goes on once it has eaten where there is no rock to hide in', () => Effect.gen(function* () {
    const { world, stores, real } = yield* encounter('stone', [['stone_pickaxe', 1], ['cooked_beef', 6], ['cobblestone', 8]])
    if (walled) for (let x = 5; x <= 11; x += 1) for (let z = 9; z <= 13; z += 1) for (let y = 64; y <= 67; y += 1) yield* world.chunkStore.setBlock(blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z)), block('stone'))
    yield* wear(real)
    const shut: Array<number> = []
    const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
      yield* real.tick(input)
      if ((yield* real.observe).pose.feetPosition.z < 10) return
      const way = yield* Effect.orDie(Effect.forEach([64, 65], (y) => world.chunkStore.getBlock(blockPosition(BlockAxis(8), BlockAxis(y), BlockAxis(9)))))
      if (way.every((found) => found._tag === 'Block' && found.block === block('cobblestone'))) shut.push((yield* vitalsOf(real)).healthPoints)
    })
    const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick, enumerable: true } })
    expect(yield* runFullRun(runtime, stores, RandomSeed(1), { through })).toEqual({ _tag: 'Finished' })
    if (walled) expect(shut.at(-1)).toBeGreaterThanOrEqual(18)
    else expect((yield* vitalsOf(real)).healthPoints).toBeLessThan(18)
  }))
})
