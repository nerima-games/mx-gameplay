import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, blockIdOf, BlockId, BlockIdSchema, blockPosition, EntityHealthPoints, EntityKind, InterpolationFraction, RandomSeed, StackCount } from '@nerima-games/mc-kernel'
import { itemStack, PlayerStorageSnapshotSchema, timeOfDay } from '@nerima-games/mc-sim'
import { Effect, Option, Result } from 'effect'
import { runFullRun } from '../../apps/progression-bot/full-run.js'
import { hostileMobSnapshot, type MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { GoalStageId } from '../../src/domain/goal-catalog.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime, type HeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_ENTITIES_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID, GameplayEntityRosterSchema } from '../../src/stages/gameplay-owner-registrations.js'
import { position } from '../support/coordinate-fixtures.js'

type BlockName = Parameters<typeof blockIdOf>[0]
type Stacks = ReadonlyArray<readonly [Parameters<typeof itemStack>[0], number]>

const block = (name: BlockName) => Option.getOrThrow(blockIdOf(name))
const items = (stacks: Stacks) => stacks.map(([item, count]) => Result.getOrThrow(itemStack(item, StackCount(count))))
const still = { movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false }
const start = position(8.5, 64, 8.5)

/** Ground of one kind up to the feet, with one zombie to come, and count of what it does to the player before it is struck itself. */
const encounter = (ground: BlockName, inventory: Stacks, timeOfDayAtStart?: number) => Effect.gen(function* () {
  const blocks = new Map<string, typeof BlockIdSchema.Type>()
  for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) for (let y = 54; y <= 63; y += 1) blocks.set(`${x},${y},${z}`, block(ground))
  const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, inventory: items(inventory), spawnPose: { feetPosition: start, yawRadians: 0, pitchRadians: 0 } })
  if (timeOfDayAtStart !== undefined) yield* world.time.setTimeOfDay(InterpolationFraction(timeOfDayAtStart))
  const stores = { forDimension: () => world.chunkStore }
  const real = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
  const met = { ticks: 0, blows: 0, struck: false }
  let zombie: Readonly<{ id: string; health: number }> | undefined
  let health = 20
  const comes = (at: Readonly<{ x: number; y: number; z: number }>) => Effect.gen(function* () {
    const { id } = yield* world.entities.spawn({ kind: EntityKind('zombie'), feetPosition: position(at.x, at.y, at.z), healthPoints: EntityHealthPoints(20), behaviour: hostileMobSnapshot(undefined) })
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

const through = GoalStageId('stone-pickaxe')
const tools: Stacks = [['wooden_pickaxe', 1], ['crafting_table', 1], ['stick', 8], ['stone_sword', 1]]

describe('dangers met on the way', () => {
  it.effect('strikes at a zombie that comes while it goes back up a staircase', () => Effect.gen(function* () {
    const { stores, real, met, comes, watch, come } = yield* encounter('dirt', tools)
    let since = -1
    const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
      // Held up while the zombie is about, as by a passage still to be cut.
      yield* real.tick(come() && !met.struck ? { ...input, movement: still.movement } : input)
      yield* watch
      const { x, y, z } = (yield* real.observe).pose.feetPosition
      if (since < 0 && y < 60.5) {
        since = 0
        yield* Effect.orDie(real.state.survivalHunger.damage({ amount: 3, cause: 'generic' }))
      } else if (since >= 0 && (since += 1) === 4) yield* comes({ x: x - 1, y: y + 1, z })
      if (met.struck && !given) { given = true; yield* give(real, ['cobblestone', 3]) }
    })
    let given = false
    const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick, enumerable: true } })
    expect(yield* runFullRun(runtime, stores, RandomSeed(1), { through })).toEqual({ _tag: 'Finished' })
    expect(met.struck).toBe(true)
    expect(met.blows).toBeLessThanOrEqual(1)
  }))

  it.effect('strikes again as soon as one it could not hit has come round the corner', () => Effect.gen(function* () {
    const { world, stores, real, met, comes, watch } = yield* encounter('stone', tools)
    const corner = [64, 65].map((y) => blockPosition(BlockAxis(9), BlockAxis(y), BlockAxis(8)))
    for (const cell of corner) yield* world.chunkStore.setBlock(cell, block('obsidian'))
    yield* comes({ x: 10.5, y: 64, z: 8.5 })
    const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
      yield* real.tick(met.struck ? input : { ...input, movement: still.movement })
      yield* watch
      if (met.ticks <= 6) { const r = (yield* Effect.orDie(real.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema))).state.entities; console.log('CORNER', met.ticks, met.struck, JSON.stringify(input.movement), JSON.stringify(r.map((e) => [e.id, e.healthPoints, e.feetPosition.x, e.feetPosition.y]))) }
      if (met.ticks === 5) for (const cell of corner) yield* Effect.orDie(world.chunkStore.setBlock(cell, BlockId(0)))
    })
    const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick, enumerable: true } })
    expect(yield* runFullRun(runtime, stores, RandomSeed(1), { through })).toEqual({ _tag: 'Finished' })
    expect(met.struck).toBe(true)
    expect(met.ticks).toBeGreaterThan(5)
    expect(met.ticks).toBeLessThan(40)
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
    const vitals = Effect.map(real.state.survivalHunger.snapshot, (hunger) => hunger.vitals)
    // Sprinting empties the saturation and then the hunger bar.
    for (let report = 0; report < 40 && (yield* vitals).hungerPoints > 15; report += 1) {
      yield* real.state.survivalHunger.submit({ _tag: 'sprint', distance: 40 })
      for (let tick = 0; tick < 10; tick += 1) yield* real.tick(still)
    }
    yield* real.state.survivalHunger.damage({ amount: 9, cause: 'generic' })
    expect(yield* vitals).toMatchObject({ hungerPoints: 15, healthPoints: 11 })
    expect(yield* runFullRun(real, stores, RandomSeed(1), { through })).toEqual({ _tag: 'Finished' })
    expect((yield* vitals).hungerPoints).toBeGreaterThanOrEqual(18)
    const { state } = yield* real.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    expect(state.inventory.slots.flatMap((slot) => slot === undefined ? [] : [[slot.item, slot.count]])).toEqual(expect.arrayContaining([['chicken', 1], ['beef', 2], ['mutton', 1]]))
  }))
})
