import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, InterpolationFraction, RandomSeed, SimulationTick, StackCount, blockIdOf, blockPosition, type BlockId } from '@nerima-games/mc-kernel'
import { itemStack, type TimeServiceApi } from '@nerima-games/mc-sim'
import { END_PORTAL_BLOCK, resolveNetherTravel, type ChunkStoreRegistryApi } from '@nerima-games/mc-worldgen'
import { Effect, Option, Ref, Result } from 'effect'
import { parseRunSeedArgs, reportRun } from '../apps/progression-bot/entrypoints/run-seed.js'
import { END_ARRIVAL_ORIGIN } from '../src/domain/end-portal-travel.js'
import type { MobBehaviour } from '../src/domain/entities/mob-frame.js'
import { GoalStageId } from '../src/domain/goal-catalog.js'
import { makeInMemoryWorld } from '../src/domain/in-memory-world.js'
import { makeHeadlessRuntime, type HeadlessRuntime } from '../src/headless/runtime.js'
import { ChunkRadius, loadTerrainAround, withTerrainStreaming } from '../src/headless/streaming.js'
import { position } from './support/coordinate-fixtures.js'
import { emptySlots } from './support/inventory-service-double.js'

const idle = { movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false }

/** A stone floor whose top is y=64 by default, spanning chunks 0 to 2 along x. */
const floor = (top = 64): ReadonlyMap<string, BlockId> => {
  const stone = Option.getOrThrow(blockIdOf('stone'))
  const blocks = new Map<string, BlockId>()
  for (let x = 0; x < 48; x += 1) for (let z = 4; z <= 12; z += 1) blocks.set(`${x},${top - 1},${z}`, stone)
  return blocks
}

const openFloor = (x: number, y: number, top = 64) => Effect.gen(function* () {
  const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: floor(top), loaded: [] }, spawnPose: { feetPosition: position(x, y, 8.5), yawRadians: 0, pitchRadians: 0 } })
  const stores = { forDimension: () => world.chunkStore }
  const runtime = withTerrainStreaming(yield* makeHeadlessRuntime(world, RandomSeed(42), stores), stores, { radius: ChunkRadius(3) })
  return { runtime, store: world.chunkStore }
})

describe('terrain streaming', () => {
  it.effect('walks into a neighbouring chunk nobody had loaded', () => Effect.gen(function* () {
    const { runtime, store } = yield* openFloor(14.5, 64)
    const loaded = Effect.map(store.loadedCoords, (coords) => coords.map((coord) => `${coord.cx},${coord.cz}`))
    yield* runtime.tick(idle)
    expect(yield* loaded).not.toContain('4,0')
    const east = { ...idle, movement: { forward: 1, strafe: 0 }, viewpoint: { yawRadians: -Math.PI / 2, pitchRadians: 0 } }
    for (let tick = 0; tick < 40; tick += 1) yield* runtime.tick(east)
    expect((yield* runtime.observe).pose.feetPosition.x).toBeGreaterThan(18)
    expect(yield* loaded).toContain('4,0')
  }))

  it.effect('loads the 7x7 chunks of the nether on the tick after travelling there', () => Effect.gen(function* () {
    const overworld = yield* makeInMemoryWorld<MobBehaviour>({ spawnPose: { feetPosition: position(8, 64, 8), yawRadians: 0, pitchRadians: 0 } })
    const nether = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: new Map(), loaded: [] } })
    const stores = { forDimension: (dimension: string) => dimension === 'nether' ? nether.chunkStore : overworld.chunkStore }
    const runtime = withTerrainStreaming(yield* makeHeadlessRuntime(overworld, RandomSeed(42), stores), stores, { radius: ChunkRadius(3) })
    const sourcePosition = blockPosition(BlockAxis(8), BlockAxis(64), BlockAxis(8))
    yield* Ref.set(runtime.state.portalTravels, [{ sourceDimension: 'overworld', sourcePosition, plan: resolveNetherTravel('overworld', sourcePosition, []) }])
    yield* runtime.tick(idle)
    expect((yield* nether.chunkStore.loadedCoords).length).toBeLessThan(49)
    yield* runtime.tick(idle)
    const loaded = new Set((yield* nether.chunkStore.loadedCoords).map((coord) => `${coord.cx},${coord.cz}`))
    for (let cx = -3; cx <= 3; cx += 1) for (let cz = -3; cz <= 3; cz += 1) expect(loaded).toContain(`${cx},${cz}`)
  }))

  it.effect('takes 2 damage once from a 5 block fall and none from a 3 block fall', () => Effect.gen(function* () {
    // The physics measures the drop from 65 to 62 as a hair over three blocks.
    for (const [top, height, health] of [[64, 5, 18], [64, 3, 20], [62, 3, 20]] as const) {
      const { runtime } = yield* openFloor(8.5, top + height, top)
      // Read on the landing tick: natural regeneration heals the damage again within a second.
      for (let tick = 0; tick < 40 && !(yield* runtime.observe).grounded; tick += 1) yield* runtime.tick(idle)
      expect((yield* runtime.observe).pose.feetPosition.y).toBeCloseTo(top, 3)
      expect((yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints).toBe(health)
      yield* runtime.tick(idle)
      expect((yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints).toBeGreaterThanOrEqual(health)
    }
  }))
})

const lone = (blocks: ReadonlyArray<readonly [string, Parameters<typeof blockIdOf>[0]]>) => Effect.gen(function* () {
  const all = new Map(floor())
  for (const [key, name] of blocks) all.set(key, Option.getOrThrow(blockIdOf(name)))
  const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: all, loaded: [] }, spawnPose: { feetPosition: position(8.5, 64, 8.5), yawRadians: 0, pitchRadians: 0 } })
  const stores = { forDimension: () => world.chunkStore }
  // The bot observes before its first tick, so the terrain has to be resident already.
  yield* loadTerrainAround(world.chunkStore, position(8.5, 64, 8.5), ChunkRadius(3))
  const runtime = withTerrainStreaming(yield* makeHeadlessRuntime(world, RandomSeed(42), stores), stores, { radius: ChunkRadius(3) })
  return { world, stores, runtime }
})

const report = (maxTicks: number) => Effect.gen(function* () {
  const { world, stores, runtime } = yield* lone([['10,64,8', 'oak_log'], ['10,65,8', 'oak_log'], ['10,66,8', 'oak_log']])
  const records: Array<Readonly<Record<string, unknown>>> = []
  yield* reportRun(runtime, stores, world.time, { seed: 42, objective: GoalStageId('logs'), maxTicks }, (record) => { records.push(record) })
  return { records, ticks: (yield* runtime.observe).tick }
})

const stone = Option.getOrThrow(blockIdOf('stone'))

const reportOf = (runtime: HeadlessRuntime, stores: ChunkStoreRegistryApi, time: TimeServiceApi, objective: string) => Effect.gen(function* () {
  const records: Array<Readonly<Record<string, unknown>>> = []
  yield* reportRun(runtime, stores, time, { seed: 42, objective: GoalStageId(objective), maxTicks: 100 }, (record) => { records.push(record) })
  return records
})

describe('seed run report', () => {
  it.effect('records a damaging tick inside the diagnostic window', () => Effect.gen(function* () {
    const { world, stores, runtime } = yield* lone([['10,64,8', 'oak_log']])
    const observe = Effect.map(runtime.observe, (frame) => ({ ...frame, tick: SimulationTick(frame.tick + 39000) }))
    const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
      yield* runtime.tick(input)
      yield* runtime.state.survivalHunger.damage({ amount: 20, cause: 'generic' })
    })
    const traced: HeadlessRuntime = Object.create(runtime, { observe: { value: observe }, tick: { value: tick } })
    const records: Array<Readonly<Record<string, unknown>>> = []
    yield* reportRun(traced, stores, world.time, { seed: 42, objective: GoalStageId('logs'), maxTicks: 39001 }, (record) => { records.push(record) })
    expect(records).toContainEqual(expect.objectContaining({ type: 'probe-action', tick: 39000 }))
    expect(records).toContainEqual(expect.objectContaining({ type: 'probe-tick', tick: 39001, healthBefore: 20, direct: expect.arrayContaining([expect.objectContaining({ amount: 20, cause: 'generic' })]) }))
    expect(records.at(-1)).toMatchObject({ type: 'result', outcome: 'Died', tick: 39001 })
  }))

  it.effect('runs no tick past the limit, even in the middle of breaking a block', () => Effect.gen(function* () {
    for (const maxTicks of [1, 7]) {
      const { records, ticks } = yield* report(maxTicks)
      expect(ticks).toBe(maxTicks)
      expect(records.at(-1)).toMatchObject({ type: 'result', outcome: 'TickLimit', tick: maxTicks })
    }
  }))

  it.effect('reports the stages of a run that ends on crafting, including an item used up without a tick', () => Effect.gen(function* () {
    const slots = [...emptySlots()]
    slots[0] = Result.getOrThrow(itemStack('oak_log', StackCount(3)))
    const world = yield* makeInMemoryWorld<MobBehaviour>({ inventory: slots, spawnPose: { feetPosition: position(8.5, 64, 8.5), yawRadians: 0, pitchRadians: 0 } })
    const stores = { forDimension: () => world.chunkStore }
    const records = yield* reportOf(yield* makeHeadlessRuntime(world, RandomSeed(42), stores), stores, world.time, 'crafting-table')
    for (const stage of ['logs', 'planks', 'crafting-table']) expect(records).toContainEqual({ type: 'stage', stage, tick: 0 })
    expect(records.at(-1)).toMatchObject({ outcome: 'Finished', tick: 0 })
  }))

  it.effect('reports enter-end when the run ends by stepping through the stronghold portal', () => Effect.gen(function* () {
    const overworld = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: new Map([['2,64,2', END_PORTAL_BLOCK.PORTAL], ['4,63,2', stone]]), loaded: ['0,0'] }, spawnPose: { feetPosition: position(4.5, 64, 2.5), yawRadians: 0, pitchRadians: 0 } })
    const end = yield* makeInMemoryWorld<MobBehaviour>({ dimension: 'end' })
    const stores = { forDimension: (dimension: string) => dimension === 'end' ? end.chunkStore : overworld.chunkStore }
    const records = yield* reportOf(yield* makeHeadlessRuntime(overworld, RandomSeed(42), stores), stores, overworld.time, 'enter-end')
    expect(records).toContainEqual({ type: 'stage', stage: 'enter-end', tick: 0 })
    expect(records.at(-1)).toMatchObject({ outcome: 'Finished' })
  }))

  it.effect('reports return-portal when the run ends by stepping through the exit portal', () => Effect.gen(function* () {
    const end = yield* makeInMemoryWorld<MobBehaviour>({ dimension: 'end', world: { blocks: new Map([[`2,${END_ARRIVAL_ORIGIN.y},0`, stone]]), loaded: ['-1,-1', '-1,0', '0,-1', '0,0'] }, spawnPose: { feetPosition: position(2.5, END_ARRIVAL_ORIGIN.y + 1, 0.5), yawRadians: 0, pitchRadians: 0 } })
    const overworld = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: new Map([['0,63,0', stone]]), loaded: ['0,0'] } })
    const stores = { forDimension: (dimension: string) => dimension === 'end' ? end.chunkStore : overworld.chunkStore }
    const runtime = yield* makeHeadlessRuntime(end, RandomSeed(42), stores)
    // Kill the dragon and run the tick that materializes the exit portal.
    yield* runtime.state.enderDragonEncounter.restore({ phase: 'perching', phaseTimerSecs: 0, health: 200, rewardEmitted: false })
    yield* runtime.state.enderDragonEncounter.damageByPlayer(200)
    yield* runtime.tick(idle)
    const records = yield* reportOf(runtime, stores, end.time, 'return-portal')
    expect(records.filter((record) => record['stage'] === 'return-portal')).toHaveLength(1)
    expect(records.at(-1)).toMatchObject({ outcome: 'Finished' })
  }))

  it.effect('stops at the limit while waiting in a bed', () => Effect.gen(function* () {
    const { world, stores, runtime } = yield* lone([['9,64,8', 'bed']])
    yield* world.time.setTimeOfDay(InterpolationFraction(0.8))
    const records: Array<Readonly<Record<string, unknown>>> = []
    yield* reportRun(runtime, stores, world.time, { seed: 42, objective: GoalStageId('morning'), maxTicks: 5 }, (record) => { records.push(record) })
    expect(records.at(-1)).toMatchObject({ outcome: 'TickLimit', tick: 5 })
  }))
})

describe('seed run arguments', () => {
  it('defaults the objective to the end of the game', () => {
    expect(parseRunSeedArgs(['--seed', '206', '--max-ticks', '144000'])).toEqual({ seed: 206, objective: 'return-portal', maxTicks: 144000 })
  })

  it('refuses a run without a seed, without a tick limit, or toward an unknown goal', () => {
    expect(() => parseRunSeedArgs(['--max-ticks', '10'])).toThrow('--seed')
    expect(() => parseRunSeedArgs(['--seed', '206'])).toThrow('--max-ticks')
    expect(() => parseRunSeedArgs(['--seed', '206', '--max-ticks', '0'])).toThrow('--max-ticks')
    expect(() => parseRunSeedArgs(['--seed', '206', '--max-ticks', '10', '--objective', 'moon'])).toThrow('--objective')
  })
})
