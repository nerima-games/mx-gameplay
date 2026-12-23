import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, blockIdOf, blockPosition, chunkCoordOfBlock, EntityHealthPoints, EntityKind, InterpolationFraction, RandomSeed, StackCount, type Dimension } from '@nerima-games/mc-kernel'
import { emptyFurnaceState, itemStack, PlayerServiceSnapshotSchema } from '@nerima-games/mc-sim'
import { END_PORTAL_BLOCK, END_PORTAL_FRAME_OFFSETS, endPortalCenterForStronghold, nearestStrongholdSite, NoiseSeed, STRONGHOLD_FLOOR_Y } from '@nerima-games/mc-worldgen'
import { Effect, Option, Ref, Result, Schema } from 'effect'
import type { MobBehaviour } from '../src/domain/entities/mob-frame.js'
import { GoalStageId } from '../src/domain/goal-catalog.js'
import { makeInMemoryWorld, type InMemoryWorldOptions } from '../src/domain/in-memory-world.js'
import { makeHeadlessRuntime, type HeadlessRuntime } from '../src/headless/runtime.js'
import { GAMEPLAY_PLAYER_OWNER_ID } from '../src/stages/gameplay-owner-registrations.js'
import { position } from './support/coordinate-fixtures.js'
import { emptySlots } from './support/inventory-service-double.js'

const idle = { movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false }
const selected = { _tag: 'Inventory', slotIndex: 0 } as const
const id = (name: Parameters<typeof blockIdOf>[0]) => Option.getOrThrow(blockIdOf(name))
const at = (x: number, y: number, z: number) => ({
  feetPosition: position(x, y, z), yawRadians: 0, pitchRadians: 0,
})

const setup = (options: InMemoryWorldOptions, worldSeed?: NoiseSeed) => Effect.gen(function* () {
  const world = yield* makeInMemoryWorld<MobBehaviour>(options)
  const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore }, worldSeed === undefined ? undefined : { worldSeed })
  return { world, runtime }
})

const reached = (runtime: HeadlessRuntime, stage: string) => Effect.map(Ref.get(runtime.state.goalProgress),
  (progress) => Object.values(progress).some((stages) => stages?.has(GoalStageId(stage)) === true))

/** Moves the player without physics, so a test controls exactly where the next tick observes them. */
const stand = (runtime: HeadlessRuntime, x: number, y: number, z: number, dimension: Dimension) => Effect.gen(function* () {
  const player = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
  const state = Schema.decodeUnknownSync(PlayerServiceSnapshotSchema)({ pose: { ...player.state.pose, feetPosition: { x, y, z, dimension } } })
  yield* runtime.coordinator.commit({ expectedRevision: player.revision, expectedDimensions: [], changes: [{ ownerId: GAMEPLAY_PLAYER_OWNER_ID, state }] })
})

const floor = (y: number): Array<[string, ReturnType<typeof id>]> => {
  const blocks: Array<[string, ReturnType<typeof id>]> = []
  for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) blocks.push([`${x},${y},${z}`, id('stone')])
  return blocks
}

describe('goal observations', () => {
  it.effect('sees a living food animal within 16 blocks and nothing else', () => Effect.gen(function* () {
    const { world } = yield* setup({ world: { blocks: new Map(floor(63)), loaded: ['0,0'] }, spawnPose: at(1.5, 64, 1.5) })
    yield* world.chunkStore.load(chunkCoordOfBlock(blockPosition(BlockAxis(1), BlockAxis(63), BlockAxis(1))))
    for (const [kind, x] of [['zombie', 3.5], ['cow', 30.5]] as const) {
      yield* world.entities.spawn({ kind: EntityKind(kind), feetPosition: position(x, 64, 1.5), healthPoints: EntityHealthPoints(10), behaviour: undefined })
    }
    const near = yield* setup({ world: { blocks: new Map(floor(63)), loaded: ['0,0'] }, spawnPose: at(1.5, 64, 1.5) })
    yield* near.world.entities.spawn({ kind: EntityKind('sheep'), feetPosition: position(9.5, 64, 1.5), healthPoints: EntityHealthPoints(8), behaviour: undefined })
    const seeing = yield* makeHeadlessRuntime(near.world, RandomSeed(42), { forDimension: () => near.world.chunkStore })
    const blind = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    yield* blind.tick(idle)
    yield* seeing.tick(idle)
    expect(yield* reached(blind, 'animal')).toBe(false)
    expect(yield* reached(seeing, 'animal')).toBe(true)
  }))

  it.effect('completes morning only at a daytime that follows a night', () => Effect.gen(function* () {
    const { world, runtime } = yield* setup({ spawnPose: at(1.5, 64, 1.5) })
    yield* world.time.setTimeOfDay(InterpolationFraction(0.5))
    yield* runtime.tick(idle)
    expect(yield* reached(runtime, 'morning')).toBe(false)
    yield* world.time.setTimeOfDay(InterpolationFraction(0.8))
    yield* runtime.tick(idle)
    expect(yield* reached(runtime, 'morning')).toBe(false)
    yield* world.time.setTimeOfDay(InterpolationFraction(0.3))
    yield* runtime.tick(idle)
    expect(yield* reached(runtime, 'morning')).toBe(true)
  }))

  for (const [input, stage] of [['beef', 'cook-meat'], ['raw_iron', 'smelt-iron']] as const) {
    it.effect(`completes ${stage} when the furnace produces the item, before it is collected`, () => Effect.gen(function* () {
      const station = blockPosition(BlockAxis(2), BlockAxis(64), BlockAxis(3))
      const slots = [...emptySlots()]
      slots[0] = Result.getOrThrow(itemStack(input, StackCount(1)))
      slots[1] = Result.getOrThrow(itemStack('coal', StackCount(1)))
      const { world, runtime } = yield* setup({ world: { blocks: new Map([...floor(63), ['2,64,3', id('furnace')]]), loaded: ['0,0'] }, inventory: slots, spawnPose: at(2.5, 64, 4.5) })
      yield* world.chunkStore.load(chunkCoordOfBlock(station))
      expect((yield* runtime.furnace.operate({ _tag: 'Smelt', station, operation: { _tag: 'InsertInput', item: input, count: StackCount(1) } }))._tag).toBe('Transferred')
      expect((yield* runtime.furnace.operate({ _tag: 'Smelt', station, operation: { _tag: 'InsertFuel', item: 'coal', count: StackCount(1) } }))._tag).toBe('Transferred')
      for (let tick = 0; tick < 100; tick += 1) yield* runtime.tick(idle)
      expect(yield* reached(runtime, stage)).toBe(false)
      for (let tick = 0; tick < 110; tick += 1) yield* runtime.tick(idle)
      expect(yield* reached(runtime, stage)).toBe(true)
      expect(yield* reached(runtime, stage === 'cook-meat' ? 'smelt-iron' : 'cook-meat')).toBe(false)
    }))
  }

  it.effect('completes cook-meat from a host furnace advance that smelted something', () => Effect.gen(function* () {
    const { runtime } = yield* setup({ spawnPose: at(1.5, 64, 1.5) })
    const output = Result.getOrThrow(itemStack('cooked_porkchop', StackCount(1)))
    const state = { ...Result.getOrThrow(emptyFurnaceState()), output }
    const result = (smeltedCount: number) => ({
      action: 'AdvanceFurnace' as const, requestId: 'goal-advance', success: true,
      plan: { before: state, after: state, advancedSecs: 1, deferredSecs: 0, smeltedCount, fuelConsumed: 0 },
    })
    yield* Ref.set(runtime.state.itemUseResults, [result(0)])
    yield* runtime.tick(idle)
    expect(yield* reached(runtime, 'cook-meat')).toBe(false)
    yield* Ref.set(runtime.state.itemUseResults, [result(1)])
    yield* runtime.tick(idle)
    expect(yield* reached(runtime, 'cook-meat')).toBe(true)
  }))

  it.effect('finds a fortress only between a nether brick floor and roof in the Nether', () => Effect.gen(function* () {
    const brick = id('nether_brick')
    const blocks = new Map([['1,63,1', brick], ['5,63,1', brick], ['5,67,1', brick], ['9,63,1', brick], ['9,67,1', brick]])
    const { world, runtime } = yield* setup({ world: { blocks, loaded: ['0,0'] }, dimension: 'nether', spawnPose: at(1.5, 64, 1.5) })
    yield* world.chunkStore.load(chunkCoordOfBlock(blockPosition(BlockAxis(1), BlockAxis(63), BlockAxis(1))))
    yield* runtime.tick(idle)
    expect(yield* reached(runtime, 'nether-fortress')).toBe(false)
    yield* stand(runtime, 9.5, 64, 1.5, 'overworld')
    yield* runtime.tick(idle)
    expect(yield* reached(runtime, 'nether-fortress')).toBe(false)
    yield* stand(runtime, 5.5, 64, 1.5, 'nether')
    yield* runtime.tick(idle)
    expect(yield* reached(runtime, 'nether-fortress')).toBe(true)
  }))

  it.effect('finds a stronghold from room height beside its portal frame', () => Effect.gen(function* () {
    const y = STRONGHOLD_FLOOR_Y + 1
    const blocks = new Map([...floor(y - 1), [`8,${y},8`, END_PORTAL_BLOCK.FRAME_EMPTY]])
    const { world, runtime } = yield* setup({ world: { blocks, loaded: ['0,0'] }, spawnPose: at(1.5, y, 1.5) })
    yield* world.chunkStore.load(chunkCoordOfBlock(blockPosition(BlockAxis(8), BlockAxis(y), BlockAxis(8))))
    yield* runtime.tick(idle)
    expect(yield* reached(runtime, 'stronghold')).toBe(false)
    yield* stand(runtime, 4.5, 64, 4.5, 'overworld')
    yield* runtime.tick(idle)
    expect(yield* reached(runtime, 'stronghold')).toBe(false)
    yield* stand(runtime, 4.5, y, 4.5, 'overworld')
    yield* runtime.tick(idle)
    expect(yield* reached(runtime, 'stronghold')).toBe(true)
  }))

  it.effect('completes throw-eye and insert-eye from the eyes the End port spends', () => Effect.gen(function* () {
    const seed = NoiseSeed(42)
    const center = endPortalCenterForStronghold(Option.getOrThrow(nearestStrongholdSite(seed, BlockAxis(0), BlockAxis(0))))
    const offset = END_PORTAL_FRAME_OFFSETS[0]!
    const frame = blockPosition(BlockAxis(center.x + offset.dx), BlockAxis(center.y), BlockAxis(center.z + offset.dz))
    const slots = [...emptySlots()]
    slots[0] = Result.getOrThrow(itemStack('eye_of_ender', StackCount(2)))
    const { world, runtime } = yield* setup({ world: { blocks: new Map([[`${frame.x},${frame.y},${frame.z}`, END_PORTAL_BLOCK.FRAME_EMPTY]]), loaded: [] }, inventory: slots, spawnPose: at(center.x, center.y, center.z) }, seed)
    yield* world.chunkStore.load(chunkCoordOfBlock(frame))
    expect(yield* runtime.end.insertEye(frame, selected)).toEqual({ kind: 'Completed' })
    yield* runtime.tick(idle)
    expect(yield* reached(runtime, 'insert-eye')).toBe(true)
    expect(yield* reached(runtime, 'throw-eye')).toBe(false)
    expect(yield* runtime.end.throwEye(selected)).toEqual({ kind: 'Completed' })
    yield* runtime.tick(idle)
    expect(yield* reached(runtime, 'throw-eye')).toBe(true)
  }))
})
