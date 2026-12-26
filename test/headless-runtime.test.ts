import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, BlockId, EntityHealthPoints, EntityKind, RandomSeed, StackCount, WorldIdSchema, blockIdOf, blockPosition, defaultBlockState, enchantmentsComponent, itemComponents } from '@nerima-games/mc-kernel'
import { Effect, Option, Ref, Result, Schema } from 'effect'
import { WorldCommitCoordinator, PlayerStorageSnapshotSchema, CropSnapshotSchema, durability, equipmentItem, itemStack, makeWorldCommitCoordinator } from '@nerima-games/mc-sim'
import { vi } from 'vitest'

const headlessStageRosters = vi.hoisted(() => new WeakMap<object, ReadonlyArray<{ readonly id: string }>>())
const headlessStageRuns = vi.hoisted(() => new WeakMap<object, Array<{ id: string; store: object }>>())
vi.mock('../src/stages/gameplay-stages.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/stages/gameplay-stages.js')>()
  return {
    ...original,
    gameplayStages: (...args: Parameters<typeof original.gameplayStages>) => {
      const stages = original.gameplayStages(...args)
      headlessStageRosters.set(args[0], stages)
      return stages.map((stage) => ({
        ...stage,
        run: (...runArgs: Parameters<typeof stage.run>) => {
          const runs = headlessStageRuns.get(args[0]) ?? []
          runs.push({ id: stage.id, store: args[1] })
          headlessStageRuns.set(args[0], runs)
          return stage.run(...runArgs)
        },
      }))
    },
  }
})
vi.mock('@nerima-games/mc-sim', async (importOriginal) => {
  const original = await importOriginal<typeof import('@nerima-games/mc-sim')>()
  return {
    ...original,
    simStages: (...args: Parameters<typeof original.simStages>) => {
      const stages = original.simStages(...args)
      headlessStageRosters.set(args[0], stages)
      return stages
    },
  }
})
import { GAMEPLAY_OWNER_REGISTRATIONS, GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID, GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema, GAMEPLAY_CROPS_OWNER_ID } from '../src/stages/gameplay-owner-registrations.js'
import { makeOwnerPlayer } from '../src/headless/owner-player.js'
import { runtimeBlockStateWorld } from '../src/headless/world.js'
import { makeInMemoryWorld } from '../src/domain/in-memory-world.js'
import { hostileMobSnapshot, initialBehaviourOfKind, type MobBehaviour } from '../src/domain/entities/mob-frame.js'
import { ZOMBIE_KIND } from '../src/domain/mob/hostile-combat.js'
import { getGoalProgressView, makeHeadlessRuntime, requestBlockMining, requestEnderPearlThrow, requestTargetedBlockBreak, requestBoneMeal } from '../src/index.js'
import { position as fixturePosition } from './support/coordinate-fixtures.js'
import { FrameServicesLayer } from './support/frame-services.js'
import { injectRawBlockId } from './support/transactional-stage-doubles.js'
import hostMovement from './fixtures/headless/host-movement.json'
import { PORTAL_ACTIVATION_SECS } from '../src/domain/portal-dwell.js'
import { isNight } from '../src/domain/day-night.js'

const stone = Option.getOrThrow(blockIdOf('stone'))
const spawnPose = { feetPosition: fixturePosition(2.5, 66, 4.5), yawRadians: 0, pitchRadians: 0 }
const contents = () => {
  const blocks = new Map<string, typeof stone>()
  for (let x = 0; x < 8; x += 1) {
    for (let z = 0; z < 8; z += 1) blocks.set(`${x},63,${z}`, stone)
  }
  for (let x = 0; x < 8; x += 1) {
    for (let y = 64; y < 68; y += 1) blocks.set(`${x},${y},1`, stone)
  }
  return { blocks, loaded: ['0,0'] }
}
const input = { movement: { forward: 1, strafe: 0 }, jump: false, sneak: false, sprint: false }

describe('headless runtime', () => {
  it.effect('uses equipped Depth Strider boots when swimming', () => Effect.gen(function* () {
    const run = (level: number) => Effect.gen(function* () {
      const water = Option.getOrThrow(blockIdOf('water'))
      const world = yield* makeInMemoryWorld<MobBehaviour>({
        world: { blocks: new Map([['2,64,4', water], ['2,65,4', water]]), loaded: ['0,0'] },
        spawnPose: { feetPosition: fixturePosition(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 },
      })
      const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
      if (level > 0) {
        const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
        const components = Result.getOrThrow(itemComponents('iron_boots', {
          enchantments: Result.getOrThrow(enchantmentsComponent({ 'minecraft:depth_strider': level })),
        }))
        const boots = Result.getOrThrow(equipmentItem(
          Result.getOrThrow(itemStack('iron_boots', StackCount(1), { components })),
          Result.getOrThrow(durability(195, 195)),
        ))
        yield* runtime.coordinator.commit({ expectedRevision: storage.revision, expectedDimensions: [], changes: [{
          ownerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
          state: { ...storage.state, equipment: { ...storage.state.equipment,
            slots: { ...storage.state.equipment.slots, feet: boots } } },
        }] })
      }
      yield* runtime.tick(input)
      return Math.abs((yield* runtime.observe).velocity.z)
    })
    const plain = yield* run(0)
    const enchanted = yield* run(3)
    expect(plain).toBeCloseTo(0.215, 9)
    expect(enchanted).toBeCloseTo(0.43, 9)
  }))

  it.effect('registers the simulation and gameplay stages in order', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    expect([...(headlessStageRosters.get(runtime.sim) ?? []), ...(headlessStageRosters.get(runtime.state) ?? [])].map((stage) => stage.id)).toEqual([
      'sim:physics', 'gameplay:vehicles', 'gameplay:interactions', 'gameplay:block-state-rules',
      'gameplay:fire', 'gameplay:survival-hunger', 'gameplay:entities', 'gameplay:ender-dragon', 'gameplay:goal-progress',
      'gameplay:fluids', 'gameplay:time-weather',
    ])
  }))

  it.effect('matches the 80-tick host physics fixture from PR #118 and replays the same seed', () => Effect.gen(function* () {
    const run = Effect.gen(function* () {
      const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose })
      const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
      const trace = []
      for (let i = 0; i < 80; i += 1) {
        yield* runtime.tick(input)
        trace.push(yield* runtime.observe)
      }
      return trace
    })
    const first = yield* run
    const second = yield* run
    expect(first).toEqual(second)
    expect(hostMovement.trace).toHaveLength(80)
    expect(first.map(({ pose, time, velocity, grounded }) => ({ pose, time, velocity, grounded }))).toEqual(hostMovement.trace)
    expect(first.map(({ tick }) => tick)).toEqual(Array.from({ length: 80 }, (_, index) => index + 1))
    const last = first.at(-1)
    expect(last).toBeDefined()
    expect(last?.tick).toBe(80)
    expect(last?.grounded).toBe(true)
    expect(last?.pose.feetPosition.y).toBeCloseTo(64)
    expect(last?.pose.feetPosition.z).toBeGreaterThanOrEqual(2.3 - 0.00001)
    expect(last?.pose.feetPosition.z).toBeLessThan(2.4)
  }))

  it.effect('stops at an unloaded chunk boundary', () => Effect.gen(function* () {
    const blocks = new Map<string, typeof stone>()
    for (let x = 0; x < 16; x += 1) {
      for (let z = 0; z < 16; z += 1) blocks.set(`${x},63,${z}`, stone)
    }
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks, loaded: ['0,0'] },
      spawnPose: { feetPosition: fixturePosition(14.5, 64, 8.5), yawRadians: -Math.PI / 2, pitchRadians: 0 },
    })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    for (let i = 0; i < 40; i += 1) yield* runtime.tick(input)
    const result = yield* runtime.observe
    expect(result.pose.feetPosition.x).toBeGreaterThan(15)
    expect(result.pose.feetPosition.x).toBeLessThanOrEqual(15.70001)
    expect(result.grounded).toBe(true)
    expect(result.tick).toBe(40)
  }))

  it.effect('swims with upward input', () => Effect.gen(function* () {
    const water = Option.getOrThrow(blockIdOf('water'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks: new Map([['2,64,4', water], ['2,65,4', water]]), loaded: ['0,0'] },
      spawnPose: { feetPosition: fixturePosition(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 },
    })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    yield* runtime.tick({ ...input, movement: { forward: 0, strafe: 0 }, jump: true })
    const result = yield* runtime.observe
    const expectedVelocity = (4 + 8) * 0.05 * (1 - 2 * 0.05)
    expect(result.pose.feetPosition.y).toBeCloseTo(64 + expectedVelocity * 0.05)
    expect(result.velocity.y).toBeCloseTo(expectedVelocity)
    expect(result.velocity.x).toBe(0)
    expect(result.velocity.z).toBe(0)
    expect(result.tick).toBe(1)
  }))

  it.effect('descends underwater when sneaking and rises without input', () => Effect.gen(function* () {
    const run = (sneak: boolean) => Effect.gen(function* () {
      const water = Option.getOrThrow(blockIdOf('water'))
      const world = yield* makeInMemoryWorld<MobBehaviour>({
        world: { blocks: new Map([['2,63,4', water], ['2,64,4', water], ['2,65,4', water]]), loaded: ['0,0'] },
        spawnPose: { feetPosition: fixturePosition(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 },
      })
      const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
      yield* runtime.tick({ ...input, movement: { forward: 0, strafe: 0 }, sneak })
      return (yield* runtime.observe).velocity.y
    })
    const rising = yield* run(false)
    const descending = yield* run(true)
    expect(rising).toBeGreaterThan(0)
    expect(descending).toBeLessThan(0)
    expect(rising).toBeCloseTo((4 + 8 * (0 - 0)) * 0.05 * (1 - 2 * 0.05))
    expect(descending).toBeCloseTo((4 + 8 * (0 - 1)) * 0.05 * (1 - 2 * 0.05))
  }))

  it.effect('stops at the edge of the floor while sneaking, and falls off it otherwise', () => Effect.gen(function* () {
    const run = (sneak: boolean) => Effect.gen(function* () {
      const world = yield* makeInMemoryWorld<MobBehaviour>({
        world: { blocks: new Map([['2,63,4', stone], ['2,63,3', stone]]), loaded: ['0,0'] },
        spawnPose: { feetPosition: fixturePosition(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 },
      })
      const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
      for (let tick = 0; tick < 60; tick += 1) yield* runtime.tick({ ...input, movement: { forward: 1, strafe: 0 }, sneak })
      const held = (yield* runtime.observe).pose.feetPosition
      for (let tick = 0; tick < 20; tick += 1) yield* runtime.tick({ ...input, movement: { forward: 0, strafe: 0 } })
      return { held, after: (yield* runtime.observe).pose.feetPosition }
    })
    const { held, after } = yield* run(true)
    expect(held.y).toBe(64)
    expect(held.z).toBeLessThan(3)
    expect(held.z).toBeGreaterThan(2.69)
    expect(after.y).toBe(64)
    expect((yield* run(false)).held.y).toBeLessThan(63)
  }))

  it.effect('normalizes forward movement before rotating it underwater', () => Effect.gen(function* () {
    const run = (forward: number) => Effect.gen(function* () {
      const water = Option.getOrThrow(blockIdOf('water'))
      const world = yield* makeInMemoryWorld<MobBehaviour>({
        world: { blocks: new Map([['2,63,4', water], ['2,64,4', water], ['2,65,4', water]]), loaded: ['0,0'] },
        spawnPose: { feetPosition: fixturePosition(2.5, 64, 4.5), yawRadians: Math.PI / 4, pitchRadians: 0 },
      })
      const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
      yield* runtime.tick({ ...input, movement: { forward, strafe: 0 } })
      return (yield* runtime.observe).velocity
    })
    const normalized = yield* run(1)
    const outOfRange = yield* run(2)
    const expected = -Math.sin(Math.PI / 4) * 0.215
    expect(outOfRange.x).toBeCloseTo(expected)
    expect(outOfRange.z).toBeCloseTo(expected)
    expect(outOfRange.x).toBeCloseTo(normalized.x)
    expect(outOfRange.z).toBeCloseTo(normalized.z)
  }))

  it.effect('normalizes non-finite and out-of-range movement on both axes', () => Effect.gen(function* () {
    for (const axis of ['forward', 'strafe'] as const) {
      for (const value of [NaN, Infinity, -Infinity, 2, -2]) {
        const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose })
        const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
        yield* runtime.tick({ ...input, movement: { forward: 0, strafe: 0, [axis]: value } })
        const normalized = yield* Ref.get(runtime.sim.movementIntent)
        expect(normalized[axis]).toBe(Number.isFinite(value) ? Math.sign(value) : 0)
        expect(Number.isFinite((yield* runtime.observe).pose.feetPosition.x)).toBe(true)
      }
    }
  }))

  it.effect('crosses the boundary between two loaded chunks', () => Effect.gen(function* () {
    const blocks = new Map<string, typeof stone>()
    for (let x = 0; x < 32; x += 1) {
      for (let z = 0; z < 16; z += 1) blocks.set(`${x},63,${z}`, stone)
    }
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks, loaded: ['0,0', '1,0'] },
      spawnPose: { feetPosition: fixturePosition(14.5, 64, 8.5), yawRadians: -Math.PI / 2, pitchRadians: 0 },
    })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    for (let i = 0; i < 30; i += 1) yield* runtime.tick(input)
    const crossed = (yield* runtime.observe).pose.feetPosition.x
    expect(crossed).toBeGreaterThan(16)
    for (let i = 0; i < 10; i += 1) yield* runtime.tick(input)
    expect((yield* runtime.observe).pose.feetPosition.x).toBeGreaterThan(crossed)
  }))

  it.effect('applies the viewpoint before movement', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    yield* runtime.tick({ ...input, viewpoint: { yawRadians: Math.PI / 2, pitchRadians: 0.25 } })
    const observed = yield* runtime.observe
    expect(observed.pose.yawRadians).toBeCloseTo(Math.PI / 2)
    expect(observed.pose.pitchRadians).toBeCloseTo(0.25)
    expect(observed.velocity.x).toBeLessThan(0)
    yield* runtime.tick({ ...input, viewpoint: { yawRadians: Math.PI / 2, pitchRadians: 0.25 } })
    expect((yield* runtime.observe).pose.yawRadians).toBeCloseTo(Math.PI / 2)
  }))

  it.effect('respects reach and occlusion when targeting a block', () => Effect.gen(function* () {
    const dirt = Option.getOrThrow(blockIdOf('dirt'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks: new Map([['2,65,-2', dirt]]), loaded: ['0,0', '0,-1'] },
      spawnPose: { feetPosition: fixturePosition(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 },
    })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    const context = { coordinator: runtime.coordinator, playerOwnerId: GAMEPLAY_PLAYER_OWNER_ID, entitiesOwnerId: GAMEPLAY_ENTITIES_OWNER_ID }
    expect(Option.isNone(yield* requestTargetedBlockBreak(runtime.state, world.chunkStore, context))).toBe(true)
    const hidden = blockPosition(BlockAxis(2), BlockAxis(65), BlockAxis(0))
    yield* world.chunkStore.setBlock(hidden, dirt)
    const wall = blockPosition(BlockAxis(2), BlockAxis(65), BlockAxis(2))
    yield* world.chunkStore.setBlock(wall, stone)
    const target = yield* requestTargetedBlockBreak(runtime.state, world.chunkStore, context)
    expect(Option.getOrUndefined(target)?.position).toEqual(wall)
    yield* runtime.tick({ ...input, movement: { forward: 0, strafe: 0 } })
    expect(yield* world.chunkStore.getBlock(hidden)).toEqual({ _tag: 'Block', block: dirt })
    expect(yield* world.chunkStore.getBlock(blockPosition(BlockAxis(2), BlockAxis(65), BlockAxis(-2)))).toEqual({ _tag: 'Block', block: dirt })
  }))

  it.effect('mines only a visible block within reach over time', () => Effect.gen(function* () {
    const dirt = Option.getOrThrow(blockIdOf('dirt'))
    for (const [distance, targetZ, wall, broken] of [[4.4, -1, false, true], [4.6, -1, false, false], [4.4, -1, true, false], [4.4, -10, false, false], [4.4, -10, true, false]] as const) {
      const blocks = new Map<string, typeof stone>([[`2,65,${targetZ}`, dirt]])
      for (let z = -1; z <= 6; z += 1) blocks.set(`2,63,${z}`, stone)
      if (wall) for (let y = 64; y <= 67; y += 1) blocks.set(`2,${y},${targetZ === -10 ? 0 : 2}`, stone)
      const world = yield* makeInMemoryWorld<MobBehaviour>({
        world: { blocks, loaded: ['0,0', '0,-1'] },
        spawnPose: { feetPosition: fixturePosition(2.5, 64, distance), yawRadians: 0, pitchRadians: 0 },
      })
      const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
      const target = blockPosition(BlockAxis(2), BlockAxis(65), BlockAxis(targetZ))
      const mining = { ...input, movement: { forward: 0, strafe: 0 }, mine: true }
      yield* runtime.tick(mining)
      expect(yield* world.chunkStore.getBlock(target)).toEqual({ _tag: 'Block', block: dirt })
      for (let tick = 1; tick < 80; tick += 1) yield* runtime.tick(mining)
      expect(yield* world.chunkStore.getBlock(target)).toEqual({ _tag: 'Block', block: broken ? 0 : dirt })
    }
  }))

  it.effect('rejects non-finite viewpoints and clamps pitch', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    const initial = (yield* runtime.observe).pose
    for (const axis of ['yawRadians', 'pitchRadians'] as const) {
      for (const value of [NaN, Infinity, -Infinity]) {
        const result = yield* Effect.result(runtime.tick({ ...input, viewpoint: { yawRadians: 0, pitchRadians: 0, [axis]: value } }))
        expect(Result.isFailure(result)).toBe(true)
        expect((yield* runtime.observe).pose).toEqual(initial)
      }
    }
    yield* runtime.tick({ ...input, viewpoint: { yawRadians: 0, pitchRadians: 10 } })
    expect((yield* runtime.observe).pose.pitchRadians).toBeCloseTo(Math.PI / 2 - 0.001)
  }))

  it.effect('mines in the current dimension and stops when mine is released', () => Effect.gen(function* () {
    const dirt = Option.getOrThrow(blockIdOf('dirt'))
    const blocks = new Map<string, typeof stone>([['2,65,1', dirt], ['2,63,4', stone]])
    const nether = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks, loaded: ['0,0'] }, dimension: 'nether',
      spawnPose: { feetPosition: fixturePosition(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 },
    })
    const overworld = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] } })
    const runtime = yield* makeHeadlessRuntime(nether, RandomSeed(42), {
      forDimension: (dimension) => dimension === 'nether' ? nether.chunkStore : overworld.chunkStore,
    })
    const mining = { ...input, movement: { forward: 0, strafe: 0 }, mine: true }
    const target = blockPosition(BlockAxis(2), BlockAxis(65), BlockAxis(1))
    yield* runtime.tick(mining)
    yield* runtime.tick({ ...mining, mine: false })
    expect(yield* Ref.get(runtime.state.miningProgress)).toBeNull()
    for (let tick = 0; tick < 80; tick += 1) yield* runtime.tick(mining)
    expect(yield* nether.chunkStore.getBlock(target)).toEqual({ _tag: 'Block', block: 0 })
    expect(yield* overworld.chunkStore.getBlock(target)).toEqual({ _tag: 'Block', block: dirt })
  }))

  it.effect('moves a hostile mob in its dimension and records its damage source', () => Effect.gen(function* () {
    const blocks = new Map<string, typeof stone>()
    for (let x = 0; x < 12; x += 1) for (let z = 0; z < 12; z += 1) blocks.set(`${x},63,${z}`, stone)
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks, loaded: ['0,0'] }, dimension: 'nether',
      spawnPose: { feetPosition: fixturePosition(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 },
    })
    const other = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: new Map(), loaded: [] } })
    const zombie = yield* world.entities.spawn({
      kind: ZOMBIE_KIND, feetPosition: fixturePosition(5.5, 64, 4.5),
      healthPoints: EntityHealthPoints(20), behaviour: hostileMobSnapshot(undefined),
    })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), {
      forDimension: (dimension) => dimension === 'nether' ? world.chunkStore : other.chunkStore,
    })
    for (let tick = 0; tick < 100; tick += 1) yield* runtime.tick({ ...input, movement: { forward: 0, strafe: 0 } })
    const roster = yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
    const moved = roster.state.entities.find((entity) => entity.id === zombie.id)
    expect(moved?.feetPosition.x).toBeLessThan(5.5)
    expect(yield* Ref.get(runtime.state.playerDamages)).toContainEqual(expect.objectContaining({
      _tag: 'HostileContact', source: zombie.id, kind: ZOMBIE_KIND,
    }))
    expect((yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints).toBeLessThan(20)
  }))

  it.effect('keeps a hostile mob and its damage behind a wall', () => Effect.gen(function* () {
    const blocks = new Map<string, typeof stone>()
    for (let x = 0; x < 12; x += 1) for (let z = 0; z < 16; z += 1) blocks.set(`${x},63,${z}`, stone)
    for (let z = 0; z < 16; z += 1) for (let y = 64; y < 68; y += 1) blocks.set(`4,${y},${z}`, stone)
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks, loaded: ['0,0'] },
      spawnPose: { feetPosition: fixturePosition(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 },
    })
    const zombie = yield* world.entities.spawn({
      kind: ZOMBIE_KIND, feetPosition: fixturePosition(5.5, 64, 4.5),
      healthPoints: EntityHealthPoints(20), behaviour: hostileMobSnapshot(undefined),
    })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    for (let tick = 0; tick < 100; tick += 1) yield* runtime.tick({ ...input, movement: { forward: 0, strafe: 0 } })
    const roster = yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
    expect(roster.state.entities.find((entity) => entity.id === zombie.id)?.feetPosition.x).toBeGreaterThan(4)
    expect(yield* Ref.get(runtime.state.playerDamages)).toEqual([])
    expect((yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints).toBe(20)
  }))

  const standBefore = (kind: string, away: number) => Effect.gen(function* () {
    const blocks = new Map<string, typeof stone>()
    for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) blocks.set(`${x},63,${z}`, stone)
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks, loaded: ['0,0'] },
      spawnPose: { feetPosition: fixturePosition(2.5, 64, 8.5), yawRadians: 0, pitchRadians: 0 },
    })
    const shooter = yield* world.entities.spawn({
      kind: EntityKind(kind), feetPosition: fixturePosition(2.5 + away, 64, 8.5),
      healthPoints: EntityHealthPoints(20), behaviour: initialBehaviourOfKind(EntityKind(kind)),
    })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    let lowest = 20
    for (let tick = 0; tick < 130; tick += 1) {
      yield* runtime.tick({ ...input, movement: { forward: 0, strafe: 0 } })
      lowest = Math.min(lowest, (yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints)
    }
    return { runtime, shooter, lowest }
  })

  it.effect.each([
    { kind: 'skeleton', away: 4 },
    { kind: 'blaze', away: 12 },
    { kind: 'ghast', away: 12 },
    { kind: 'shulker', away: 6 },
  ])('is shot by a $kind $away blocks away', ({ kind, away }) => Effect.gen(function* () {
    const { runtime, shooter, lowest } = yield* standBefore(kind, away)
    expect(lowest).toBeLessThan(20)
    expect(yield* Ref.get(runtime.state.playerDamages)).toContainEqual(expect.objectContaining({ source: shooter.id, kind: EntityKind(kind) }))
    expect(yield* Ref.get(runtime.state.unsupportedOperations)).toEqual([])
  }))

  it.effect('is poisoned by a witch 12 blocks away', () => Effect.gen(function* () {
    const { runtime, lowest } = yield* standBefore('witch', 12)
    expect(lowest).toBeLessThan(20)
    expect(yield* Ref.get(runtime.state.unsupportedOperations)).toEqual([])
  }))

  it.effect('advances the clock once across the day boundary', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose })
    yield* world.time.restore({ ticks: 23999, dayLengthTicks: 24000 })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    yield* runtime.tick({ ...input, movement: { forward: 0, strafe: 0 } })
    expect((yield* runtime.observe).time).toEqual({ ticks: 24000, dayLengthTicks: 24000 })
    yield* runtime.tick({ ...input, movement: { forward: 0, strafe: 0 } })
    expect((yield* runtime.observe).time).toEqual({ ticks: 24001, dayLengthTicks: 24000 })
  }))

  it.effect('observes the night window boundaries through the runtime clock', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    const still = { ...input, movement: { forward: 0, strafe: 0 } }
    for (const [before, after, night] of [[17999, 18000, false], [18000, 18001, true], [29998, 29999, true], [29999, 30000, false]] as const) {
      yield* world.time.restore({ ticks: before, dayLengthTicks: 24000 })
      yield* runtime.tick(still)
      const time = (yield* runtime.observe).time
      expect(time.ticks).toBe(after)
      expect(Result.getOrThrow(isNight((time.ticks % time.dayLengthTicks) / time.dayLengthTicks))).toBe(night)
    }
  }))

  it.effect('preserves distinct random seeds', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose })
    const first = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    const second = yield* makeHeadlessRuntime(world, RandomSeed(43), { forDimension: () => world.chunkStore })
    expect((yield* first.observe).seed).toBe(42)
    expect((yield* second.observe).seed).toBe(43)
  }))

  it.effect('keeps wall clock milliseconds integral at tick 162', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    for (let i = 0; i < 163; i += 1) yield* runtime.tick({ ...input, movement: { forward: 0, strafe: 0 } })
    expect((yield* runtime.observe).tick).toBe(163)
  }))

  it.effect('swims when only the feet are in water', () => Effect.gen(function* () {
    const water = Option.getOrThrow(blockIdOf('water'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks: new Map([['2,64,4', water]]), loaded: ['0,0'] },
      spawnPose: { feetPosition: fixturePosition(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 },
    })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    yield* runtime.tick({ ...input, movement: { forward: 0, strafe: 0 } })
    expect((yield* runtime.observe).velocity.y).toBeGreaterThan(0)
  }))

  it.effect('commits advanced weather after a tick', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    yield* Ref.set(runtime.state.weather, { weather: 'clear' as const, remainingSecs: 10 })
    yield* runtime.tick(input)
    expect((yield* Ref.get(runtime.state.weather)).remainingSecs).toBeCloseTo(10 - 0.05)
  }))

  it.effect('uses the host jump speed with gravity', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose: { ...spawnPose, feetPosition: fixturePosition(2.5, 64, 4.5) } })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    yield* runtime.tick({ ...input, movement: { forward: 0, strafe: 0 }, jump: true })
    expect((yield* runtime.observe).velocity.y).toBeCloseTo(5 - 9.82 * 0.05)
  }))

  it.effect('uses the host sprint speed for movement', () => Effect.gen(function* () {
    const run = (sprint: boolean) => Effect.gen(function* () {
      const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose: { ...spawnPose, feetPosition: fixturePosition(2.5, 64, 4.5), yawRadians: -Math.PI / 2 } })
      const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
      for (let i = 0; i < 10; i += 1) yield* runtime.tick({ ...input, sprint })
      return Math.abs((yield* runtime.observe).velocity.x)
    })
    const walking = yield* run(false)
    const sprinting = yield* run(true)
    expect(walking).toBeGreaterThan(0)
    expect(sprinting / walking).toBeCloseTo(5.612 / 4.3)
  }))

  it.effect('does not step over a full block at the host step height', () => Effect.gen(function* () {
    const blocks = new Map<string, typeof stone>()
    for (let x = 0; x < 8; x += 1) for (let z = 0; z < 8; z += 1) blocks.set(`${x},63,${z}`, stone)
    blocks.set('4,64,4', stone)
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks, loaded: ['0,0'] },
      spawnPose: { feetPosition: fixturePosition(2.5, 64, 4.5), yawRadians: -Math.PI / 2, pitchRadians: 0 },
    })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    for (let i = 0; i < 30; i += 1) yield* runtime.tick(input)
    expect((yield* runtime.observe).pose.feetPosition.x).toBeLessThanOrEqual(3.70001)
  }))

  it.effect('retains a physics window until the next tick', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    const x = BlockAxis(2)
    const y = BlockAxis(65)
    const z = BlockAxis(4)
    const before = runtime.physics
    expect(before.resolve.blockPropertiesAt(x, y, z)).toEqual(Result.succeed(null))
    yield* world.chunkStore.setBlock(blockPosition(x, y, z), stone)
    expect(before.resolve.blockPropertiesAt(x, y, z)).toEqual(Result.succeed(null))
    yield* runtime.tick({ ...input, movement: { forward: 0, strafe: 0 } })
    const after = runtime.physics.resolve.blockPropertiesAt(x, y, z)
    expect(Result.isSuccess(after)).toBe(true)
    if (Result.isSuccess(after)) expect(after.success?.collisionShape).toBe('full')
    expect(before.resolve.blockPropertiesAt(x, y, z)).toEqual(Result.succeed(null))
  }))

  it.effect('switches stores on a portal tick and preserves dimension isolation', () => Effect.gen(function* () {
    const portal = Option.getOrThrow(blockIdOf('nether_portal'))
    const dirt = Option.getOrThrow(blockIdOf('dirt'))
    const overworld = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks: new Map([['8,64,8', portal], ['9,64,8', dirt], ['8,63,8', stone]]), loaded: ['0,0'] },
      spawnPose: { feetPosition: fixturePosition(8.5, 64, 8.5), yawRadians: 0, pitchRadians: 0 },
    })
    const nether = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks: new Map([['1,63,1', stone], ['1,64,1', dirt], ['1,65,0', dirt]]), loaded: ['0,0'] },
    })
    const stores = { forDimension: (dimension: 'overworld' | 'nether' | 'end') =>
      dimension === 'overworld' ? overworld.chunkStore : nether.chunkStore }
    const runtime = yield* makeHeadlessRuntime(overworld, RandomSeed(42), stores)
    const target = blockPosition(BlockAxis(9), BlockAxis(64), BlockAxis(8))
    yield* Ref.set(runtime.state.portalDwell, { _tag: 'Standing', dwelledSecs: PORTAL_ACTIVATION_SECS })
    yield* requestBlockMining(runtime.state, { position: target, dimension: 'overworld' })
    yield* runtime.tick({ ...input, movement: { forward: 0, strafe: 0 } })
    expect(yield* makeOwnerPlayer(runtime.coordinator).dimension).toBe('nether')
    expect((yield* getGoalProgressView(runtime.state, 'goal.7')).completed).toContain('enter-nether')
    expect(headlessStageRuns.get(runtime.state)?.map(({ id, store }) => [id, store === overworld.chunkStore ? 'overworld' : 'nether'])).toEqual([
      ['gameplay:vehicles', 'overworld'], ['gameplay:interactions', 'overworld'],
      ['gameplay:block-state-rules', 'nether'], ['gameplay:fire', 'nether'],
      ['gameplay:survival-hunger', 'nether'], ['gameplay:entities', 'nether'],
      ['gameplay:ender-dragon', 'nether'], ['gameplay:goal-progress', 'nether'], ['gameplay:fluids', 'nether'],
      ['gameplay:time-weather', 'nether'],
    ])
    expect(yield* Ref.get(runtime.state.miningProgress)).toBeNull()
    expect(yield* overworld.chunkStore.getBlock(target)).toEqual({ _tag: 'Block', block: dirt })
    const adapter = runtimeBlockStateWorld(stores, runtime.coordinator)
    const destination = blockPosition(BlockAxis(1), BlockAxis(64), BlockAxis(1))
    expect((yield* adapter.forDimension('nether').read(destination))).toMatchObject({ _tag: 'Found', cell: { block: portal } })
    expect((yield* runtime.observe).pose.feetPosition).toEqual(fixturePosition(1, 64, 1))
    expect((yield* adapter.forDimension('overworld').read(destination))).toMatchObject({ _tag: 'Found', cell: { block: 0 } })
    const wheat = Option.getOrThrow(blockIdOf('wheat_crop'))
    const empty = blockPosition(BlockAxis(2), BlockAxis(64), BlockAxis(2))
    expect(yield* adapter.forDimension('nether').write([{ position: empty, block: wheat, state: Result.getOrThrow(defaultBlockState(wheat)) }])).toEqual({ _tag: 'Written' })
    expect(yield* nether.chunkStore.getBlock(empty)).toEqual({ _tag: 'Block', block: wheat })
    expect(yield* overworld.chunkStore.getBlock(empty)).toEqual({ _tag: 'Block', block: 0 })
    const unloaded = blockPosition(BlockAxis(16), BlockAxis(64), BlockAxis(0))
    expect(yield* adapter.forDimension('nether').read(unloaded)).toEqual({ _tag: 'Unavailable', reason: 'ChunkNotLoaded' })
    const collision = runtime.physics.resolve.blockPropertiesAt(BlockAxis(1), BlockAxis(64), BlockAxis(1))
    expect(Result.isSuccess(collision)).toBe(true)
    const aimed = yield* requestTargetedBlockBreak(runtime.state, nether.chunkStore, {
      coordinator: runtime.coordinator, playerOwnerId: GAMEPLAY_PLAYER_OWNER_ID, entitiesOwnerId: GAMEPLAY_ENTITIES_OWNER_ID,
    })
    expect(Option.getOrUndefined(aimed)?.position).toEqual(blockPosition(BlockAxis(1), BlockAxis(65), BlockAxis(0)))
    yield* runtime.tick({ ...input, movement: { forward: 0, strafe: 0 } })
    expect(yield* nether.chunkStore.getBlock(blockPosition(BlockAxis(1), BlockAxis(65), BlockAxis(0)))).toEqual({ _tag: 'Block', block: 0 })
  }))

  it.effect('preserves the portal destination when swimming at the source', () => Effect.gen(function* () {
    const portal = Option.getOrThrow(blockIdOf('nether_portal'))
    const water = Option.getOrThrow(blockIdOf('water'))
    const overworld = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks: new Map([['8,64,8', portal], ['8,65,8', water], ['8,63,8', stone]]), loaded: ['0,0'] },
      spawnPose: { feetPosition: fixturePosition(8.5, 64, 8.5), yawRadians: 0, pitchRadians: 0 },
    })
    const nether = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: new Map(), loaded: ['0,0'] } })
    const runtime = yield* makeHeadlessRuntime(overworld, RandomSeed(42), {
      forDimension: (dimension) => dimension === 'overworld' ? overworld.chunkStore : nether.chunkStore,
    })
    yield* Ref.set(runtime.state.portalDwell, { _tag: 'Standing', dwelledSecs: PORTAL_ACTIVATION_SECS })
    yield* runtime.tick({ ...input, movement: { forward: 0, strafe: 0 } })
    expect(yield* makeOwnerPlayer(runtime.coordinator).dimension).toBe('nether')
    expect((yield* runtime.observe).pose.feetPosition).toEqual(fixturePosition(1, 64, 1))
  }))

  it.effect('loads an unloaded portal destination and creates its portal', () => Effect.gen(function* () {
    const portal = Option.getOrThrow(blockIdOf('nether_portal'))
    const overworld = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks: new Map([['8,64,8', portal], ['8,63,8', stone]]), loaded: ['0,0'] },
      spawnPose: { feetPosition: fixturePosition(8.5, 64, 8.5), yawRadians: 0, pitchRadians: 0 },
    })
    const nether = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: new Map(), loaded: [] } })
    const stores = { forDimension: (dimension: 'overworld' | 'nether' | 'end') =>
      dimension === 'overworld' ? overworld.chunkStore : nether.chunkStore }
    const runtime = yield* makeHeadlessRuntime(overworld, RandomSeed(42), stores)
    yield* Ref.set(runtime.state.portalDwell, { _tag: 'Standing', dwelledSecs: PORTAL_ACTIVATION_SECS })
    yield* runtime.tick({ ...input, movement: { forward: 0, strafe: 0 } })
    expect(yield* makeOwnerPlayer(runtime.coordinator).dimension).toBe('nether')
    const destination = blockPosition(BlockAxis(1), BlockAxis(64), BlockAxis(1))
    expect(yield* runtimeBlockStateWorld(stores, runtime.coordinator).forDimension('nether').read(destination))
      .toEqual({ _tag: 'Found', cell: { block: portal, state: { axis: 'x' } } })
    const collision = runtime.physics.resolve.blockPropertiesAt(destination.x, destination.y, destination.z)
    expect(Result.isSuccess(collision)).toBe(true)
  }))

  it.effect('persists player service operations through the coordinator', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    const player = makeOwnerPlayer(runtime.coordinator)
    yield* player.look(0.5, 0.25)
    expect((yield* player.pose).yawRadians).toBe(0.5)
    yield* player.setDimension('nether')
    expect(yield* player.dimension).toBe('nether')
    yield* player.restore(spawnPose, 'overworld')
    expect(yield* player.pose).toEqual(spawnPose)
    const camera = yield* Effect.provide(player.cameraPose, FrameServicesLayer)
    expect(camera.position).toEqual(fixturePosition(2.5, 67.62, 4.5))
    expect(camera.yawRadians).toBe(0)
    const expected = { pose: { feetPosition: { dimension: 'overworld', ...spawnPose.feetPosition }, yawRadians: 0, pitchRadians: 0 } }
    const snapshot = yield* Effect.provideService(player.snapshot, WorldCommitCoordinator, runtime.coordinator)
    expect(snapshot.state).toEqual(expected)
    expect(yield* player.replicatedCandidate).toEqual(expected)
    const revision = yield* runtime.coordinator.revision
    const dimensionRevision = yield* runtime.coordinator.dimensionRevision('overworld')
    yield* Effect.provideService(player.submitReplicatedCandidate(revision, dimensionRevision), WorldCommitCoordinator, runtime.coordinator)
    yield* player.reset
    expect(yield* player.dimension).toBe('overworld')
  }))

  it.effect('reads and writes block state and rejects stale or unloaded writes', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    const position = blockPosition(BlockAxis(2), BlockAxis(64), BlockAxis(4))
    const unloaded = blockPosition(BlockAxis(16), BlockAxis(64), BlockAxis(4))
    const crop = Option.getOrThrow(blockIdOf('wheat_crop'))
    const state = Result.getOrThrow(defaultBlockState(crop))
    const adapter = runtimeBlockStateWorld({ forDimension: () => world.chunkStore }, runtime.coordinator)
    const revision = yield* runtime.coordinator.revision
    const stale = adapter.forDimension('overworld', [], revision)
    const port = adapter.forDimension('overworld')
    expect((yield* port.read(position))._tag).toBe('Found')
    expect(yield* port.read(unloaded)).toEqual({ _tag: 'Unavailable', reason: 'ChunkNotLoaded' })
    expect(yield* port.write([{ position, block: crop, state }])).toEqual({ _tag: 'Written' })
    expect(yield* stale.write([{ position, block: crop, state }])).toEqual({ _tag: 'Unsupported', operation: 'writeState' })
    expect(yield* port.write([{ position: unloaded, block: crop, state }])).toEqual({ _tag: 'Unsupported', operation: 'writeState' })
    expect((yield* Effect.exit(port.write([])))._tag).toBe('Failure')
    expect((yield* port.read(position))._tag).toBe('Found')
  }))

  it.effect('ages the crop block and consumes the bone meal in one tick', () => Effect.gen(function* () {
    const position = blockPosition(BlockAxis(2), BlockAxis(64), BlockAxis(4))
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose })
    yield* world.chunkStore.setBlock(position, Option.getOrThrow(blockIdOf('wheat_crop')))
    yield* world.inventory.add('bone_meal', 1)
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    yield* runtime.coordinator.commit({ expectedRevision: yield* runtime.coordinator.revision, expectedDimensions: [], changes: [
      { ownerId: GAMEPLAY_CROPS_OWNER_ID, state: Schema.decodeUnknownSync(CropSnapshotSchema)({
        crops: [{ dimension: 'overworld', position, crop: 'wheat_crop', growthSecs: 60 }],
      }) },
    ] })

    yield* requestBoneMeal(runtime.state, 'grow-visible', position)
    yield* runtime.tick({ ...input, movement: { forward: 0, strafe: 0 } })

    const crops = yield* runtime.coordinator.snapshot(GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema)
    const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    const block = yield* world.chunkStore.getBlockWithState(position)
    // 60 to start, 30 from the bone meal and 1/20 from the tick itself.
    expect(crops.state.crops[0]?.growthSecs).toBeCloseTo(90.05, 9)
    expect(storage.state.inventory.slots.some((slot) => slot?.item === 'bone_meal')).toBe(false)
    expect(block._tag === 'Block' ? block.state?.['age'] : undefined).toBe(1)
  }))

  it.effect('grows a sapling into an oak with bone meal and spends only the uses that changed it', () => Effect.gen(function* () {
    const position = blockPosition(BlockAxis(4), BlockAxis(64), BlockAxis(5))
    const sapling = Option.getOrThrow(blockIdOf('sapling'))
    const log = Option.getOrThrow(blockIdOf('oak_log'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose })
    yield* world.chunkStore.setBlock(position, sapling, Result.getOrThrow(defaultBlockState(sapling)))
    yield* world.inventory.add('bone_meal', 64)
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    const boneMeal = runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema).pipe(
      Effect.map(({ state }) => state.inventory.slots.reduce((sum, slot) => sum + (slot?.item === 'bone_meal' ? slot.count : 0), 0)),
    )

    for (let use = 0; use < 20; use += 1) {
      yield* requestBoneMeal(runtime.state, `sapling-${use}`, position)
      yield* runtime.tick({ ...input, movement: { forward: 0, strafe: 0 } })
    }

    for (const height of [0, 1, 2, 3]) {
      const at = blockPosition(position.x, BlockAxis(position.y + height), position.z)
      expect(yield* world.chunkStore.getBlock(at)).toEqual({ _tag: 'Block', block: log })
    }
    // One use advances the sapling and one grows the tree; the misses spend nothing.
    expect(yield* boneMeal).toBe(62)
  }))

  it.effect('brings up plants on grass for one bone meal', () => Effect.gen(function* () {
    const grass = Option.getOrThrow(blockIdOf('grass_block'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose })
    for (const x of [3, 4, 5]) {
      for (const z of [4, 5, 6]) yield* world.chunkStore.setBlock(blockPosition(BlockAxis(x), BlockAxis(63), BlockAxis(z)), grass)
    }
    yield* world.inventory.add('bone_meal', 4)
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })

    yield* requestBoneMeal(runtime.state, 'grass', blockPosition(BlockAxis(4), BlockAxis(63), BlockAxis(5)))
    yield* runtime.tick({ ...input, movement: { forward: 0, strafe: 0 } })

    expect(yield* world.chunkStore.getBlock(blockPosition(BlockAxis(4), BlockAxis(64), BlockAxis(5))))
      .toEqual({ _tag: 'Block', block: Option.getOrThrow(blockIdOf('tall_grass')) })
    const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    expect(storage.state.inventory.slots.find((slot) => slot?.item === 'bone_meal')?.count).toBe(3)
  }))

  it.effect('applies the first drowning damage as two health points', () => Effect.gen(function* () {
    const water = Option.getOrThrow(blockIdOf('water'))
    const blocks = new Map<string, typeof water>()
    for (let y = 0; y < 256; y += 1) blocks.set(`2,${y},4`, water)
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks, loaded: ['0,0'] },
      spawnPose: { feetPosition: fixturePosition(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 },
    })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    let health = 20
    for (let i = 0; i < 330 && health === 20; i += 1) {
      yield* runtime.tick({ ...input, movement: { forward: 0, strafe: 0 } })
      health = (yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints
    }
    expect(health).toBe(18)
  }))

  it.effect('resets velocity after leaving water and applies drowning damage', () => Effect.gen(function* () {
    const water = Option.getOrThrow(blockIdOf('water'))
    const blocks = new Map<string, typeof water>()
    for (let y = 0; y < 256; y += 1) blocks.set(`2,${y},4`, water)
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks, loaded: ['0,0'] },
      spawnPose: { feetPosition: fixturePosition(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 },
    })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    const still = { ...input, movement: { forward: 0, strafe: 0 } }
    for (let i = 0; i < 340; i += 1) yield* runtime.tick(still)
    expect((yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints).toBeLessThan(20)
    const feetY = Math.floor((yield* runtime.observe).pose.feetPosition.y)
    for (let y = feetY; y <= feetY + 2; y += 1) {
      yield* world.chunkStore.setBlock(blockPosition(BlockAxis(2), BlockAxis(y), BlockAxis(4)), stone)
    }
    yield* runtime.tick(still)
    expect(yield* Ref.get(runtime.sim.velocity)).toEqual({ x: 0, y: 0, z: 0 })
  }))

  it.effect('suppresses swimming movement when a pearl teleports the player', () => Effect.gen(function* () {
    const water = Option.getOrThrow(blockIdOf('water'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks: new Map([['2,64,4', water], ['2,65,4', water]]), loaded: ['0,0'] },
      spawnPose: { feetPosition: fixturePosition(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 },
    })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    yield* requestEnderPearlThrow(runtime.state, { requestId: 'pearl', dirX: 0, dirY: 0, dirZ: 1, hitDistance: 2, inventory: { mode: 'creative', slotIndex: 0 } })
    yield* runtime.tick({ ...input, jump: true })
    const result = yield* runtime.observe
    expect(result.pose.feetPosition).toEqual(fixturePosition(2.5, 64, 6.5))
  }))

  it.effect('disables physics after death and accepts sprint input', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    yield* runtime.tick({ ...input, sprint: true })
    const before = yield* runtime.observe
    yield* runtime.state.survivalHunger.damage({ amount: 100, cause: 'generic' })
    yield* runtime.tick(input)
    expect((yield* runtime.observe).pose).toEqual(before.pose)
  }))

  it.effect('retains weather when the weather stage rejects its input', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    const invalid = { weather: 'clear' as const, remainingSecs: -1 }
    yield* Ref.set(runtime.state.weather, invalid)
    yield* runtime.tick(input)
    expect(yield* Ref.get(runtime.state.weather)).toEqual(invalid)
    expect(yield* Ref.get(runtime.state.operationFailures)).toHaveLength(1)
  }))

  it.effect('samples an unregistered block without treating it as solid', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose })
    yield* injectRawBlockId(world.chunkStore, blockPosition(BlockAxis(2), BlockAxis(64), BlockAxis(4)), BlockId(65535))
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    expect(runtime.physics.resolve.blockPropertiesAt(BlockAxis(2), BlockAxis(64), BlockAxis(4))).toEqual(Result.succeed(null))
  }))

  it.effect('rejects a chunk changed between preparation and publication', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose })
    const position = blockPosition(BlockAxis(2), BlockAxis(64), BlockAxis(4))
    const store = world.chunkStore
    const concurrentStore = {
      ...store,
      publish: (prepared: Parameters<typeof store.publish>[0]) => Effect.gen(function* () {
        yield* Effect.orDie(store.setBlock(position, stone))
        return yield* store.publish(prepared)
      }),
    }
    const coordinator = yield* makeWorldCommitCoordinator({
      world: Schema.decodeUnknownSync(WorldIdSchema)('headless-race'),
      owners: GAMEPLAY_OWNER_REGISTRATIONS,
      chunkStores: { forDimension: () => concurrentStore },
    })
    const crop = Option.getOrThrow(blockIdOf('wheat_crop'))
    const state = Result.getOrThrow(defaultBlockState(crop))
    const port = runtimeBlockStateWorld({ forDimension: () => store }, coordinator).forDimension('overworld')
    const result = yield* Effect.exit(port.write([{ position, block: crop, state }]))
    expect(result._tag).toBe('Failure')
    expect((yield* store.getBlock(position))).toEqual({ _tag: 'Block', block: stone })
  }))

  it.effect('treats unloaded cells as solid for collision and empty for environment sampling', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    const x = BlockAxis(16)
    const y = BlockAxis(64)
    const z = BlockAxis(0)
    const collision = runtime.physics.resolve.blockPropertiesAt(x, y, z)
    expect(Result.isSuccess(collision)).toBe(true)
    if (Result.isSuccess(collision)) expect(collision.success?.collisionShape).toBe('full')
    expect(runtime.physics.resolve.environment.blockAt(x, y, z)).toEqual(Result.succeed(null))
  }))
})
