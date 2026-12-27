import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, blockPosition, EntityHealthPoints, RandomSeed, StackCount, blockIdOf, type BlockId, type ItemType } from '@nerima-games/mc-kernel'
import { EntityKind, itemStack, PlayerStorageSnapshotSchema } from '@nerima-games/mc-sim'
import type { ChunkStoreRegistryApi } from '@nerima-games/mc-worldgen'
import { Effect, Option, Result } from 'effect'
import { runFullRun } from '../../apps/progression-bot/full-run.js'
import { runProgressionBot } from '../../apps/progression-bot/main.js'
import { decideWallIn } from '../../src/autopilot/chores.js'
import { initialBehaviourOfKind, type MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { GoalStageId } from '../../src/domain/goal-catalog.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime, type HeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { position } from '../support/coordinate-fixtures.js'
import { emptySlots } from '../support/inventory-service-double.js'
import { enterMob } from '../support/late-mob.js'

type Stacks = ReadonlyArray<readonly [ItemType, number]>
/** Two that shoot on the same tick hurt once between them, so each `enters` on a tick of its own. */
type Shooter = Readonly<{ kind: string; x: number; y?: number; z: number; enters?: number }>

const cobblestone: Stacks = [['stone_pickaxe', 1], ['cobblestone', 16], ['cooked_beef', 8]]
const through = GoalStageId('stone-pickaxe')
const still = { movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false }
/** Longer than anything here takes to heal. */
const TICK_LIMIT = 3000

/** Open ground with the player hurt in the middle of it and whoever shoots standing off. */
const underFire = (dimension: 'overworld' | 'nether', shooters: ReadonlyArray<Shooter>, items: Stacks, { healthPoints = 12, x: spawnX = 8.2, cells }: Readonly<{ healthPoints?: number; x?: number; cells?: (blocks: Map<string, BlockId>, rock: BlockId) => void }> = {}) => Effect.gen(function* () {
  const blocks = new Map<string, BlockId>()
  const rock = Option.getOrThrow(blockIdOf(dimension === 'nether' ? 'netherrack' : 'stone'))
  for (let x = -16; x < 32; x += 1) for (let z = -16; z < 32; z += 1) for (let y = 60; y <= 63; y += 1) blocks.set(`${x},${y},${z}`, rock)
  cells?.(blocks, rock)
  const slots = [...emptySlots()]
  items.forEach(([item, count], index) => { slots[index] = Result.getOrThrow(itemStack(item, StackCount(count))) })
  const loaded = [-1, 0, 1].flatMap((x) => [-1, 0, 1].map((z) => `${x},${z}`))
  const world = yield* makeInMemoryWorld<MobBehaviour>({ dimension, world: { blocks, loaded }, inventory: slots, spawnPose: { feetPosition: position(spawnX, 64, 8.5), yawRadians: 0, pitchRadians: 0 } })
  const inputOf = ({ kind, x, y = 64, z }: Shooter) => ({ kind: EntityKind(kind), feetPosition: position(x, y, z), healthPoints: EntityHealthPoints(20), behaviour: initialBehaviourOfKind(EntityKind(kind)) })
  for (const shooter of shooters) if (shooter.enters === undefined) yield* world.entities.spawn(inputOf(shooter))
  const stores = { forDimension: () => world.chunkStore }
  const real = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
  const seen = { ticks: 0, lowest: 20 }
  const healthOf = Effect.map(real.state.survivalHunger.snapshot, ({ vitals }) => vitals.healthPoints)
  const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
    yield* real.tick(input)
    seen.ticks += 1
    for (const shooter of shooters) if (shooter.enters === seen.ticks) yield* enterMob(world, real, inputOf(shooter), dimension)
    const now = yield* Effect.orDie(healthOf)
    seen.lowest = Math.min(seen.lowest, now)
    if (now <= 0) return yield* Effect.die(new Error(`dead after ${seen.ticks} ticks`))
    if (seen.ticks > TICK_LIMIT) return yield* Effect.die(new Error(`still at it with ${now} health left`))
  })
  yield* real.state.survivalHunger.damage({ amount: 20 - healthPoints, cause: 'generic' })
  yield* real.tick(still)
  const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick, enumerable: true } })
  return { runtime, stores, seen, healthOf }
})

describe('cover from those that shoot from afar', () => {
  it.effect.each([
    { from: 'a ghast', shooters: [{ kind: 'ghast', x: 20.5, z: 8.5 }] },
    { from: 'three ghasts on three sides', shooters: [{ kind: 'ghast', x: 20.5, z: 8.5 }, { kind: 'ghast', x: 8.5, z: -5.5, enters: 20 }, { kind: 'ghast', x: -8.5, y: 66, z: 20.5, enters: 40 }] },
  ])('heals behind blocks put up in the open in the nether, in sight of $from', ({ shooters }) => Effect.gen(function* () {
    const { runtime, stores, seen, healthOf } = yield* underFire('nether', shooters, cobblestone)
    expect(yield* runFullRun(runtime, stores, RandomSeed(1), { through })).toEqual({ _tag: 'Finished' })
    expect(yield* healthOf).toBeGreaterThanOrEqual(18)
    expect(seen.lowest).toBe(12)
  }))

  it.effect('heals behind blocks put up in the open, in sight of a witch, before it goes on with its work', () => Effect.gen(function* () {
    const { runtime, stores, seen } = yield* underFire('overworld', [{ kind: 'witch', x: 21.5, z: 8.5 }], [['dirt', 16], ['cooked_beef', 8]], { healthPoints: 7, cells: (blocks) => { for (const [x, z] of [[8, -4], [8, 20]]) for (let y = 64; y < 68; y += 1) blocks.set(`${x},${y},${z}`, Option.getOrThrow(blockIdOf('oak_log'))) } })
    expect(yield* runFullRun(runtime, stores, RandomSeed(1), { through })).toEqual({ _tag: 'Finished' })
    expect(seen.lowest).toBeGreaterThanOrEqual(1)
  }))

  const ghast: ReadonlyArray<Shooter> = [{ kind: 'ghast', x: 20.5, z: 8.5 }]
  const held = (runtime: HeadlessRuntime) => Effect.map(runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema), ({ state }) => state.inventory.slots.reduce((sum, slot) => sum + (slot?.item === 'cobblestone' ? slot.count : 0), 0))

  const beside = [[9, 8], [7, 8], [8, 9], [8, 7]] as const
  const standing = (stores: ChunkStoreRegistryApi) => Effect.map(Effect.forEach(beside, ([x, z]) => stores.forDimension('nether').getBlock(blockPosition(BlockAxis(x), BlockAxis(65), BlockAxis(z)))), (seen) => seen.map((read) => read._tag === 'Block' && read.block !== 0))

  it.effect('takes down the side away from whoever shot, and leaves the others up', () => Effect.gen(function* () {
    const { runtime, stores } = yield* underFire('nether', ghast, cobblestone)
    expect(yield* runProgressionBot(runtime, stores, { start: through, end: through }, RandomSeed(1), undefined, { decide: decideWallIn(), distant: true })).toMatchObject({ _tag: 'Finished' })
    expect(yield* standing(stores)).toEqual([true, false, true, true])
  }))

  it.effect('closes itself in again with what the one side that is open takes, and a block for the one shot out of it', () => Effect.gen(function* () {
    const { runtime, stores, seen, healthOf } = yield* underFire('nether', ghast, [['stone_pickaxe', 1], ['cobblestone', 3], ['cooked_beef', 8]], { x: 8.5, cells: (blocks, rock) => { for (const [x, z] of beside.slice(1)) for (const y of [64, 65]) blocks.set(`${x},${y},${z}`, rock) } })
    expect(yield* runProgressionBot(runtime, stores, { start: through, end: through }, RandomSeed(1), undefined, { decide: decideWallIn(), distant: true })).toMatchObject({ _tag: 'Finished' })
    expect(yield* healthOf).toBeGreaterThanOrEqual(18)
    expect(seen.lowest).toBe(12)
  }))

  it.effect('heals behind three sides where the fourth is over a drop that nothing can be laid in', () => Effect.gen(function* () {
    const { runtime, stores, healthOf } = yield* underFire('nether', ghast, cobblestone, { x: 8.5, cells: (blocks) => { for (const key of [...blocks.keys()]) if (Number(key.split(',')[0]) < 8) blocks.delete(key) } })
    expect(yield* runProgressionBot(runtime, stores, { start: through, end: through }, RandomSeed(1), undefined, { decide: decideWallIn(), distant: true })).toMatchObject({ _tag: 'Finished' })
    expect(yield* healthOf).toBeGreaterThanOrEqual(18)
  }))

  it.effect('heals where there is rock on every side already, and leaves that alone', () => Effect.gen(function* () {
    const { runtime, stores, healthOf } = yield* underFire('nether', ghast, cobblestone, { x: 8.5, cells: (blocks, rock) => { for (const [x, z] of [[7, 8], [9, 8], [8, 7], [8, 9]]) for (const y of [64, 65]) blocks.set(`${x},${y},${z}`, rock) } })
    expect(yield* runProgressionBot(runtime, stores, { start: through, end: through }, RandomSeed(1), undefined, { decide: decideWallIn(), distant: true })).toMatchObject({ _tag: 'Finished' })
    expect(yield* healthOf).toBeGreaterThanOrEqual(18)
    expect(yield* held(runtime)).toBe(16)
  }))
})
