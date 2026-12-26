import { generatedDimensionChunkSource, NoiseSeed, resolveNetherTravel } from '@nerima-games/mc-worldgen'
import { runProgressionBot } from '../apps/progression-bot/main.js'
import { GoalStageId } from '../src/domain/goal-catalog.js'

import { makeGeneratedWorld, makeInMemoryWorld } from '../src/domain/in-memory-world.js'
import { makeHeadlessPortalHandler } from '../src/headless/portal.js'
import { makeOwnerPlayer } from '../src/headless/owner-player.js'
import { itemStack, PlayerServiceSnapshotSchema, PlayerStorageSnapshotSchema } from '@nerima-games/mc-sim'
import { GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../src/stages/gameplay-owner-registrations.js'
import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, RandomSeed, StackCount, blockIdOf, blockPosition, blockTypeOfId, type ItemType } from '@nerima-games/mc-kernel'
import { Effect, Option, Ref, Result } from 'effect'
import type { MobBehaviour } from '../src/domain/entities/mob-frame.js'
import { makeHeadlessRuntime } from '../src/headless/runtime.js'
import { position } from './support/coordinate-fixtures.js'
import { emptySlots } from './support/inventory-service-double.js'
import { stepOutOfPortalAndBack } from './support/portal-walk.js'

const cell = (x: number, y: number, z: number) => blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z))
const idle = { movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false }

describe('headless portal arrival', () => {
  it.effect('materializes the destination portal after a travel event', () => Effect.gen(function* () {
    const source = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: new Map(), loaded: ['0,0'] }, spawnPose: { feetPosition: position(8, 64, 8), yawRadians: 0, pitchRadians: 0 } })
    const destination = yield* makeGeneratedWorld<MobBehaviour>({
      seed: 42,
      chunkSource: generatedDimensionChunkSource(NoiseSeed(42), 'nether'),
      spawnX: 0.5,
      spawnZ: 0.5,
    })
    const runtime = yield* makeHeadlessRuntime(source, RandomSeed(42), { forDimension: (dimension) => dimension === 'nether' ? destination.chunkStore : source.chunkStore })
    const sourcePosition = cell(8, 64, 8)
    const plan = resolveNetherTravel('overworld', sourcePosition, [])
    yield* Ref.set(runtime.state.portalTravels, [{ sourceDimension: 'overworld', sourcePosition, plan }])
    yield* runtime.tick(idle)
    const reading = yield* destination.chunkStore.getBlock(plan.destination)
    expect((yield* runtime.observe).pose.feetPosition).toEqual(position(1, 64, 1))
    expect(reading._tag).toBe('Block')
    if (reading._tag === 'Block') expect(Result.getOrThrow(blockTypeOfId(reading.block))).toBe('nether_portal')
  }))
})

describe('portal travel fixture', () => {
  it.effect('帰りの出発は fixture（門が固体のため歩いて入れない。W4-KRN-PORTAL 待ち）', () => Effect.gen(function* () {
    const portal = Option.getOrThrow(blockIdOf('nether_portal'))
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const source = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: new Map([['8,64,8', portal], ['8,65,8', portal], ['8,63,8', stone]]), loaded: ['0,0'] }, spawnPose: { feetPosition: position(8.5, 64, 8.5), yawRadians: 0, pitchRadians: 0 } })
    const destination = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: new Map(), loaded: [] } })
    const runtime = yield* makeHeadlessRuntime(source, RandomSeed(42), { forDimension: (dimension) => dimension === 'nether' ? destination.chunkStore : source.chunkStore })
    for (let tick = 0; tick < 82; tick += 1) yield* runtime.tick(idle)
    const nether = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
    expect(nether.state.pose.feetPosition.dimension).toBe('nether')
    expect((yield* Ref.get(runtime.state.portalCandidates)).get('overworld')).toEqual([cell(8, 64, 8)])
    expect((yield* Ref.get(runtime.state.portalCandidates)).get('nether')).toEqual([cell(1, 64, 1)])
    expect(yield* destination.chunkStore.getBlock(cell(1, 64, 1))).toMatchObject({ _tag: 'Block', block: portal })
    // Return departure uses a fixture because the portal is solid; W4-KRN-PORTAL will fix walking.
    yield* runtime.coordinator.commit({ expectedRevision: nether.revision, expectedDimensions: [], changes: [{ ownerId: GAMEPLAY_PLAYER_OWNER_ID, state: { pose: { ...nether.state.pose, feetPosition: { dimension: 'nether', x: 1, y: 64, z: 1 } } } }] })
    yield* stepOutOfPortalAndBack({ coordinator: runtime.coordinator, playerOwnerId: GAMEPLAY_PLAYER_OWNER_ID }, runtime.tick(idle))
    for (let tick = 0; tick < 164; tick += 1) yield* runtime.tick(idle)
    const returned = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
    expect(returned.state.pose.feetPosition).toMatchObject({ dimension: 'overworld', x: 8, y: 64, z: 8 })
    expect((yield* Ref.get(runtime.state.portalCandidates)).get('overworld')).toEqual([cell(8, 64, 8)])
    expect((yield* Ref.get(runtime.state.portalCandidates)).get('nether')).toEqual([cell(1, 64, 1)])
    expect(yield* source.chunkStore.getBlock(cell(8, 64, 8))).toMatchObject({ _tag: 'Block', block: portal })
    expect(yield* source.chunkStore.getBlock(cell(7, 64, 8))).toMatchObject({ _tag: 'Block', block: 0 })
    expect(yield* destination.chunkStore.getBlock(cell(1, 64, 1))).toMatchObject({ _tag: 'Block', block: portal })
  }))
})

describe('portal arrival failures', () => {
  it.effect('propagates and latches arrival failures through runtime ticks', () => Effect.gen(function* () {
    const source = yield* makeInMemoryWorld<MobBehaviour>()
    const target = yield* makeInMemoryWorld<MobBehaviour>()
    const broken = { ...target.chunkStore, load: () => Effect.die('load failure') }
    const stores = { forDimension: (dimension: string) => dimension === 'nether' ? broken : source.chunkStore }
    const runtime = yield* makeHeadlessRuntime(source, RandomSeed(42), stores)
    const sourcePosition = cell(8, 64, 8)
    const travel = { sourceDimension: 'overworld' as const, sourcePosition, plan: resolveNetherTravel('overworld', sourcePosition, []) }
    yield* Ref.set(runtime.state.portalTravels, [travel])
    expect(yield* Effect.result(runtime.tick(idle))).toMatchObject({ _tag: 'Failure', failure: { _tag: 'HeadlessPortalArrivalFailure', travel } })
    expect(yield* Effect.result(runtime.tick(idle))).toMatchObject({ _tag: 'Failure', failure: { _tag: 'HeadlessPortalArrivalFailure', travel } })
  }))
  it.effect('fails without registering candidates when destination loading fails', () => Effect.gen(function* () {
    const source = yield* makeInMemoryWorld<MobBehaviour>()
    const target = yield* makeInMemoryWorld<MobBehaviour>()
    const broken = { ...target.chunkStore, load: () => Effect.die('load failure') }
    const stores = { forDimension: (dimension: string) => dimension === 'nether' ? broken : source.chunkStore }
    const runtime = yield* makeHeadlessRuntime(source, RandomSeed(42), stores)
    const travel = { sourceDimension: 'overworld' as const, sourcePosition: cell(8, 64, 8), plan: resolveNetherTravel('overworld', cell(8, 64, 8), []) }
    const handler = makeHeadlessPortalHandler({ state: runtime.state, stores, coordinator: runtime.coordinator, player: makeOwnerPlayer(runtime.coordinator) })
    yield* Ref.set(runtime.state.portalTravels, [travel])
    const result = yield* Effect.result(handler.apply(3))
    expect(result).toMatchObject({ _tag: 'Failure', failure: { _tag: 'HeadlessPortalArrivalFailure', travel } })
    expect((yield* Ref.get(runtime.state.portalCandidates)).size).toBe(0)
    expect(yield* Effect.result(handler.apply(3))).toMatchObject({ _tag: 'Failure', failure: { _tag: 'HeadlessPortalArrivalFailure' } })
  }))
})

describe('portal arrival partial states', () => {
  it.effect('reports read, block commit, and player restore failures at their actual boundaries', () => Effect.gen(function* () {
    for (const phase of ['read', 'commit', 'restore'] as const) {
      const source = yield* makeInMemoryWorld<MobBehaviour>()
      const target = yield* makeInMemoryWorld<MobBehaviour>()
      const broken = phase === 'read' ? { ...target.chunkStore, getBlock: () => Effect.die('read failure') } : target.chunkStore
      const stores = { forDimension: (dimension: string) => dimension === 'nether' ? broken : source.chunkStore }
      const runtime = yield* makeHeadlessRuntime(source, RandomSeed(42), stores)
      const original = runtime.coordinator
      const coordinator = phase === 'commit' ? { ...original, commit: (request: Parameters<typeof original.commit>[0]) => request.blockWrite === undefined ? original.commit(request) : Effect.die('commit failure') } : original
      const originalPlayer = makeOwnerPlayer(original)
      const player = phase === 'restore' ? { ...originalPlayer, restore: () => Effect.die('restore failure') } : originalPlayer
      const sourcePosition = cell(8, 64, 8)
      const destination = cell(1, 64, 1)
      const plan = resolveNetherTravel('overworld', sourcePosition, phase === 'read' ? [destination] : [])
      const travel = { sourceDimension: 'overworld' as const, sourcePosition, plan }
      const handler = makeHeadlessPortalHandler({ state: runtime.state, stores, coordinator, player })
      yield* Ref.set(runtime.state.portalTravels, [travel])
      expect(yield* Effect.result(handler.apply(3))).toMatchObject({ _tag: 'Failure', failure: { _tag: 'HeadlessPortalArrivalFailure', travel } })
      expect((yield* Ref.get(runtime.state.portalCandidates)).size).toBe(phase === 'restore' ? 2 : 0)
      const reading = yield* target.chunkStore.getBlock(destination)
      expect(reading).toMatchObject({ _tag: 'Block', block: phase === 'restore' ? Option.getOrThrow(blockIdOf('nether_portal')) : 0 })
    }
  }))
})

describe('destination coordinates and landing', () => {
  it.effect('loads destination chunks and scales negative and positive coordinates with floor', () => Effect.gen(function* () {
    for (const [sourceX, expectedX] of [[-129, -17], [-128, -16], [-9, -2], [-1, -1], [0, 0], [7, 0], [8, 1], [127, 15], [128, 16]] as const) {
      const source = yield* makeInMemoryWorld<MobBehaviour>()
      const target = yield* makeInMemoryWorld<MobBehaviour>()
      const stores = { forDimension: (dimension: string) => dimension === 'nether' ? target.chunkStore : source.chunkStore }
      const runtime = yield* makeHeadlessRuntime(source, RandomSeed(42), stores)
      const sourcePosition = cell(sourceX, 64, sourceX)
      const plan = resolveNetherTravel('overworld', sourcePosition, [])
      const handler = makeHeadlessPortalHandler({ state: runtime.state, stores, coordinator: runtime.coordinator, player: makeOwnerPlayer(runtime.coordinator) })
      yield* Ref.set(runtime.state.portalTravels, [{ sourceDimension: 'overworld', sourcePosition, plan }])
      expect((yield* Effect.result(handler.apply(3)))._tag).toBe('Success')
      expect(plan.destination).toMatchObject({ x: expectedX, z: expectedX, y: 64 })
      expect(yield* target.chunkStore.getBlock(cell(expectedX, 64, expectedX))).toMatchObject({ _tag: 'Block', block: Option.getOrThrow(blockIdOf('nether_portal')) })
      expect((yield* Ref.get(runtime.state.portalCandidates)).get('overworld')).toEqual([sourcePosition])
      expect((yield* Ref.get(runtime.state.portalCandidates)).get('nether')).toEqual([plan.destination])
    }
  }))
  it.effect('reuses an existing candidate and applies collision-shape landing rules', () => Effect.gen(function* () {
    for (const scenario of ['open', 'lava', 'wall', 'sealed', 'head', 'low-ceiling', 'fallback', 'ordered'] as const) {
      const stone = Option.getOrThrow(blockIdOf('stone'))
      const lava = Option.getOrThrow(blockIdOf('lava'))
      const blocks = new Map<string, typeof stone>()
      if (scenario === 'lava') { blocks.set('1,64,1', lava); blocks.set('1,65,1', lava) }
      if (scenario === 'wall') for (let y = 63; y <= 66; y += 1) blocks.set(`1,${y},1`, stone)
      if (scenario === 'sealed') for (let y = 30; y <= 99; y += 1) blocks.set(`1,${y},1`, stone)
      if (scenario === 'head') for (const y of [63, 65]) blocks.set(`1,${y},1`, stone)
      if (scenario === 'low-ceiling') for (const y of [64, 66]) blocks.set(`1,${y},1`, stone)
      if (scenario === 'fallback') for (let y = 64; y <= 99; y += 1) blocks.set(`1,${y},1`, stone)
      if (scenario === 'ordered') for (const y of [60, 63, 64, 65, 66]) blocks.set(`1,${y},1`, stone)
      const source = yield* makeInMemoryWorld<MobBehaviour>()
      const target = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: [] } })
      const stores = { forDimension: (dimension: string) => dimension === 'nether' ? target.chunkStore : source.chunkStore }
      const runtime = yield* makeHeadlessRuntime(source, RandomSeed(42), stores)
      const sourcePosition = cell(8, 64, 8), destination = cell(1, 64, 1)
      const plan = resolveNetherTravel('overworld', sourcePosition, [destination])
      const handler = makeHeadlessPortalHandler({ state: runtime.state, stores, coordinator: runtime.coordinator, player: makeOwnerPlayer(runtime.coordinator) })
      yield* Ref.set(runtime.state.portalTravels, [{ sourceDimension: 'overworld', sourcePosition, plan }])
      yield* handler.apply(3)
      const snapshot = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
      expect(snapshot.state.pose.feetPosition.y).toBe(scenario === 'head' ? 66 : ['wall', 'low-ceiling', 'ordered'].includes(scenario) ? 67 : 64)
      const generated = Option.getOrThrow(resolveNetherTravel('overworld', sourcePosition, []).portalToCreate)
      const frameCell = generated.frame.find((framePosition) => framePosition.x !== destination.x && framePosition.y >= destination.y)!
      expect(yield* target.chunkStore.getBlock(frameCell)).toMatchObject({ _tag: 'Block', block: 0 })
      if (scenario === 'lava') expect(yield* target.chunkStore.getBlock(destination)).toMatchObject({ _tag: 'Block', block: lava })
      if (scenario === 'sealed') expect(yield* target.chunkStore.getBlock(destination)).toMatchObject({ _tag: 'Block', block: 0 })
      if (scenario === 'fallback') expect(yield* target.chunkStore.getBlock(cell(1, 63, 1))).toMatchObject({ _tag: 'Block', block: stone })
    }
  }))
  it.effect('fails when a generated frame exceeds the world height', () => Effect.gen(function* () {
    for (const y of [0, 255]) {
      const source = yield* makeInMemoryWorld<MobBehaviour>()
      const target = yield* makeInMemoryWorld<MobBehaviour>()
      const stores = { forDimension: (dimension: string) => dimension === 'nether' ? target.chunkStore : source.chunkStore }
      const runtime = yield* makeHeadlessRuntime(source, RandomSeed(42), stores)
      const sourcePosition = cell(8, y, 8)
      const plan = resolveNetherTravel('overworld', sourcePosition, [])
      const handler = makeHeadlessPortalHandler({ state: runtime.state, stores, coordinator: runtime.coordinator, player: makeOwnerPlayer(runtime.coordinator) })
      yield* Ref.set(runtime.state.portalTravels, [{ sourceDimension: 'overworld', sourcePosition, plan }])
      expect(yield* Effect.result(handler.apply(3))).toMatchObject({ _tag: 'Failure', failure: { _tag: 'HeadlessPortalArrivalFailure' } })
      expect((yield* Ref.get(runtime.state.portalCandidates)).size).toBe(0)
    }
  }))
})
describe('landing failures', () => {
  it.effect('fails for an unreadable cell or a search outside the world', () => Effect.gen(function* () {
    for (const scenario of ['unreadable', 'boundary'] as const) {
      const y = scenario === 'boundary' ? 0 : 64
      const source = yield* makeInMemoryWorld<MobBehaviour>()
      const target = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: new Map([['1,0,1', Option.getOrThrow(blockIdOf('stone'))]]), loaded: [] } })
      const destination = cell(1, y, 1)
      const broken = scenario === 'unreadable' ? { ...target.chunkStore, getBlock: () => Effect.succeed({ _tag: 'ChunkNotLoaded' as const }) } : target.chunkStore
      const stores = { forDimension: (dimension: string) => dimension === 'nether' ? broken : source.chunkStore }
      const runtime = yield* makeHeadlessRuntime(source, RandomSeed(42), stores)
      const sourcePosition = cell(8, y, 8)
      const plan = resolveNetherTravel('overworld', sourcePosition, [destination])
      const handler = makeHeadlessPortalHandler({ state: runtime.state, stores, coordinator: runtime.coordinator, player: makeOwnerPlayer(runtime.coordinator) })
      yield* Ref.set(runtime.state.portalTravels, [{ sourceDimension: 'overworld', sourcePosition, plan }])
      expect(yield* Effect.result(handler.apply(3))).toMatchObject({ _tag: 'Failure', failure: { _tag: 'HeadlessPortalArrivalFailure' } })
      expect((yield* Ref.get(runtime.state.portalCandidates)).size).toBe(0)
    }
  }))
})
describe('portal candidate selection', () => {
  it.effect('the travel stage selects the nearest candidate in the destination dimension', () => Effect.gen(function* () {
    const portal = Option.getOrThrow(blockIdOf('nether_portal'))
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const source = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: new Map([['80,64,80', portal], ['80,65,80', portal], ['80,63,80', stone]]), loaded: ['5,5'] }, spawnPose: { feetPosition: position(80.5, 64, 80.5), yawRadians: 0, pitchRadians: 0 } })
    const target = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: new Map([['11,64,10', portal], ['11,63,10', stone], ['20,64,10', portal]]), loaded: [] } })
    const stores = { forDimension: (dimension: string) => dimension === 'nether' ? target.chunkStore : source.chunkStore }
    const runtime = yield* makeHeadlessRuntime(source, RandomSeed(42), stores)
    yield* Ref.set(runtime.state.portalCandidates, new Map([['overworld', [cell(10, 64, 10)]], ['nether', [cell(20, 64, 10), cell(11, 64, 10)]]]))
    for (let tick = 0; tick < 82; tick += 1) yield* runtime.tick(idle)
    const player = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
    expect(player.state.pose.feetPosition).toMatchObject({ dimension: 'nether', x: 11, y: 64, z: 10 })
    expect(yield* target.chunkStore.getBlock(cell(10, 64, 10))).toMatchObject({ _tag: 'Block', block: 0 })
    expect(yield* target.chunkStore.getBlock(cell(11, 64, 10))).toMatchObject({ _tag: 'Block', block: portal })
  }))
})
describe('hand-built world', () => {
  const inventoryFixture = (phase: 'tools' | 'portal') => {
    const slots = [...emptySlots()]
    const items: ReadonlyArray<readonly [number, ItemType, number]> = phase === 'tools'
      ? [[0, 'bucket', 1], [1, 'diamond_pickaxe', 1], [2, 'stick', 3], [3, 'stone_sword', 1], [4, 'oak_planks', 2], [27, 'wooden_pickaxe', 1], [28, 'stone_pickaxe', 1], [29, 'iron_pickaxe', 1]]
      : [[0, 'water_bucket', 1], [1, 'obsidian', 10], [2, 'stick', 3], [3, 'stone_sword', 1], [4, 'oak_planks', 1], [5, 'flint_and_steel', 1], [27, 'wooden_pickaxe', 1], [28, 'stone_pickaxe', 1], [29, 'iron_pickaxe', 1], [30, 'diamond_pickaxe', 1]]
    for (const [index, item, count] of items) slots[index] = Result.getOrThrow(itemStack(item, StackCount(count)))
    return slots
  }
  const makeBlocks = () => {
    const id = (name: Parameters<typeof blockIdOf>[0]) => Option.getOrThrow(blockIdOf(name))
    const blocks = new Map<string, ReturnType<typeof id>>()
    const put = (name: Parameters<typeof blockIdOf>[0], x: number, y: number, z: number) => { blocks.set([x, y, z].join(','), id(name)) }
    for (let x = 0; x <= 11; x += 1) for (let z = 0; z <= 10; z += 1) for (const y of [62, 63]) put('stone', x, y, z)
    for (let x = 0; x <= 5; x += 1) for (let y = 63; y <= 68; y += 1) put('stone', x, y, 3)
    for (const x of [1, 3]) for (const z of [6, 7, 8]) for (const y of [64, 65]) put('stone', x, y, z)
    for (const y of [64, 65]) put('stone', 2, y, 9)
    for (const x of [2, 3]) for (const y of [66, 67]) for (const z of [7, 8]) put('oak_log', x, y, z)
    for (const z of [7, 8, 9]) for (const y of [64, 65]) put('iron_ore', 2, y, z)
    put('iron_ore', 2, 65, 10)

    for (const x of [4, 5, 6]) put('diamond_ore', x, 64, 8)
    for (const x of [1, 2, 3, 4, 5]) for (const z of [8, 9, 10]) put('lava', x, 63, z)
    for (const x of [3, 4]) put('air', x, 63, 8)
    put('air', 6, 63, 9)
    put('air', 1, 63, 9)
    put('water', 2, 64, 10)
    put('gravel', 5, 64, 6)
    return blocks
  }
  it.effect('手組みの世界。実際の地形（seed 42）での探索は GR3-e: gathers tools', () => Effect.gen(function* () {
    // This world is hand-built; exploration of generated seed 42 terrain belongs to GR3-e.
    const blocks = makeBlocks()
    const source = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, spawnPose: { feetPosition: position(2.5, 64, 6.5), yawRadians: 0, pitchRadians: 0 } })
    const target = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: new Map(), loaded: [] } })
    const stores = { forDimension: (dimension: string) => dimension === 'nether' ? target.chunkStore : source.chunkStore }
    const runtime = yield* makeHeadlessRuntime(source, RandomSeed(42), stores)
    const result = yield* runProgressionBot(runtime, stores, { start: GoalStageId('logs'), end: GoalStageId('enter-nether') }, RandomSeed(42), (observation) => observation.storage.inventory.slots.some((slot) => slot?.item === 'diamond_pickaxe'))
    expect(result, JSON.stringify(result)).toMatchObject({ _tag: 'Stopped' })
    expect((yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state.inventory.slots).toEqual(inventoryFixture('tools'))
  }))
  it.effect('手組みの世界。実際の地形（seed 42）での探索は GR3-e: gathers obsidian and a lighter', () => Effect.gen(function* () {
    // This world is hand-built; exploration of generated seed 42 terrain belongs to GR3-e.
    const blocks = makeBlocks()
    for (const x of [1, 3]) for (const z of [6, 7, 8]) for (const y of [64, 65]) blocks.delete(`${x},${y},${z}`)
    for (const z of [7, 8, 9]) for (const y of [64, 65]) blocks.delete(`2,${y},${z}`)
    for (const x of [4, 5, 6]) blocks.delete(`${x},64,8`)
    blocks.delete('2,66,7')
    blocks.set('1,64,6', Option.getOrThrow(blockIdOf('furnace')))
    blocks.set('0,64,4', Option.getOrThrow(blockIdOf('crafting_table')))
    const source = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, inventory: inventoryFixture('tools'), spawnPose: { feetPosition: position(2.5, 64, 6.5), yawRadians: 0, pitchRadians: 0 } })
    const target = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: new Map(), loaded: [] } })
    const stores = { forDimension: (dimension: string) => dimension === 'nether' ? target.chunkStore : source.chunkStore }
    const runtime = yield* makeHeadlessRuntime(source, RandomSeed(42), stores)
    const result = yield* runProgressionBot(runtime, stores, { start: GoalStageId('enter-nether'), end: GoalStageId('enter-nether') }, RandomSeed(42), (observation) => observation.storage.inventory.slots.some((slot) => slot?.item === 'obsidian' && slot.count >= 10) && observation.storage.inventory.slots.some((slot) => slot?.item === 'flint_and_steel'))
    expect(result, JSON.stringify(result)).toMatchObject({ _tag: 'Stopped' })
    expect((yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state.inventory.slots).toEqual(inventoryFixture('portal'))
  }))
  it.effect('手組みの世界。実際の地形（seed 42）での探索は GR3-e: builds and travels from the inventory fixture', () => Effect.gen(function* () {
    // This world is hand-built; exploration of generated seed 42 terrain belongs to GR3-e.
    const inventory = inventoryFixture('portal')
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const blocks = new Map<string, typeof stone>()
    for (let x = 0; x <= 8; x += 1) for (let z = 0; z <= 9; z += 1) for (const y of [62, 63]) blocks.set(`${x},${y},${z}`, stone)
    for (let x = 0; x <= 5; x += 1) for (let y = 63; y <= 68; y += 1) blocks.set(`${x},${y},3`, stone)
    const source = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, inventory, spawnPose: { feetPosition: position(2.5, 64, 6.5), yawRadians: 0, pitchRadians: 0 } })
    const target = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: new Map(), loaded: [] } })
    const stores = { forDimension: (dimension: string) => dimension === 'nether' ? target.chunkStore : source.chunkStore }
    const runtime = yield* makeHeadlessRuntime(source, RandomSeed(42), stores)
    expect((yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state.inventory.slots).toEqual(inventory)
    const result = yield* runProgressionBot(runtime, stores, { start: GoalStageId('enter-nether'), end: GoalStageId('enter-nether') }, RandomSeed(42))
    expect(result, JSON.stringify(result)).toMatchObject({ _tag: 'Finished' })
    const player = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
    expect(player.state.pose.feetPosition.dimension).toBe('nether')
  }))
})
