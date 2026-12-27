import { describe, expect, it } from '@effect/vitest'
import { AIR_BLOCK_ID, DeltaTimeSecs, EntityId, EntityKind, WorldRevisionSchema, blockIdOf } from '@nerima-games/mc-kernel'
import { DomainEventBus, PlayerStorageSnapshotSchema, TNT_REPLICATED_OWNER_ID, TntServiceSnapshotSchema, WorldCommitChunkStoreUnavailable, WorldCommitCoordinator, WorldRevisionConflict, makeProjectileService, makeTntService, type WorldCommitCoordinatorApi } from '@nerima-games/mc-sim'
import { Effect, Option, Ref, Schema, Stream } from 'effect'
import { cellKey, makeInMemoryWorld } from '../src/domain/in-memory-world.js'
import type { MobBehaviour } from '../src/domain/entities/mob-frame.js'
import { settleNetherPortals } from '../src/domain/interactions/portal-settlement.js'
import { GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema } from '../src/stages/gameplay-owner-registrations.js'
import { gameplayStages, makeGameplayFrameState, requestBlockBreak } from '../src/stages/registration.js'
import { blockPosition } from './support/coordinate-fixtures.js'
import { makeGameplayCommitServices } from './support/transactional-stage-doubles.js'
import { runFrame } from './support/frame-runner.js'

const portal = Option.getOrThrow(blockIdOf('nether_portal'))
const obsidian = Option.getOrThrow(blockIdOf('obsidian'))
const origin = blockPosition(8, 64, 8)

const fixture = () => Effect.gen(function* () {
  const blocks = new Map<string, typeof portal>()
  for (const x of [8, 9]) {
    for (let y = 64; y < 67; y += 1) if (x !== 8 || y !== 64) blocks.set(cellKey(blockPosition(x, y, 8)), portal)
    for (const y of [63, 67]) blocks.set(cellKey(blockPosition(x, y, 8)), obsidian)
  }
  for (const x of [7, 10]) for (let y = 64; y < 67; y += 1) blocks.set(cellKey(blockPosition(x, y, 8)), obsidian)
  const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] } })
  const state = yield* makeGameplayFrameState
  const commit = yield* makeGameplayCommitServices(world.chunkStore, world.inventory, {
    playerPose: yield* world.player.pose, dimension: yield* world.player.dimension,
  })
  yield* Ref.set(state.portalCandidates, new Map([['overworld', [origin, blockPosition(9, 64, 8)]]]))
  return { world, state, commit }
})

describe('portal settlement failure boundaries', () => {
  it.effect('settles overlapping blast origins when all neighboring cells were already observed', () => Effect.gen(function* () {
    const { world, state, commit } = yield* fixture()
    const origins = []
    for (let x = 5; x <= 12; x += 1) for (let y = 61; y <= 69; y += 1) for (let z = 5; z <= 11; z += 1) {
      const position = blockPosition(x, y, z)
      const reading = yield* world.chunkStore.getBlock(position)
      if (reading._tag === 'Block' && reading.block === AIR_BLOCK_ID) origins.push(position)
    }
    yield* settleNetherPortals(commit.coordinator, commit.playerStorageOwnerId, state.portalCandidates, 'overworld', origins)
    expect(yield* world.chunkStore.getBlock(blockPosition(9, 64, 8))).toMatchObject({ _tag: 'Block', block: AIR_BLOCK_ID })
    expect(yield* world.chunkStore.getBlock(blockPosition(7, 65, 8))).toMatchObject({ _tag: 'Block', block: obsidian })
  }))

  it.effect('handles a portal at the largest representable block coordinate', () => Effect.gen(function* () {
    const edge = Number.MAX_SAFE_INTEGER
    const source = blockPosition(edge, 63, 8)
    const cell = blockPosition(edge, 64, 8)
    const blocks = new Map([
      [cellKey(cell), portal],
      [cellKey(blockPosition(edge, 65, 8)), obsidian],
      [cellKey(blockPosition(edge - 1, 64, 8)), obsidian],
    ])
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: [`${Math.floor(edge / 16)},0`] } })
    const state = yield* makeGameplayFrameState
    const commit = yield* makeGameplayCommitServices(world.chunkStore, world.inventory, {
      playerPose: yield* world.player.pose, dimension: yield* world.player.dimension,
    })
    yield* settleNetherPortals(commit.coordinator, commit.playerStorageOwnerId, state.portalCandidates, 'overworld', [source])
    expect(yield* world.chunkStore.getBlock(cell)).toMatchObject({ _tag: 'Block', block: AIR_BLOCK_ID })
  }))

  it.effect('treats cells outside the world as unsupported', () => Effect.gen(function* () {
    const cell = blockPosition(8, 0, 8)
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: new Map([[cellKey(cell), portal]]), loaded: ['0,0'] } })
    const state = yield* makeGameplayFrameState
    const commit = yield* makeGameplayCommitServices(world.chunkStore, world.inventory, {
      playerPose: yield* world.player.pose, dimension: yield* world.player.dimension,
    })
    yield* settleNetherPortals(commit.coordinator, commit.playerStorageOwnerId, state.portalCandidates, 'overworld', [blockPosition(7, 0, 8)])
    expect(yield* world.chunkStore.getBlock(cell)).toMatchObject({ _tag: 'Block', block: AIR_BLOCK_ID })
  }))

  it.effect('rejects a malformed portal larger than the settlement bound without partial writes', () => Effect.gen(function* () {
    const blocks = new Map<string, typeof portal>()
    for (let x = 1; x <= 130; x += 1) {
      for (let y = 64; y < 85; y += 1) blocks.set(cellKey(blockPosition(x, y, 8)), portal)
      for (const y of [63, 85]) blocks.set(cellKey(blockPosition(x, y, 8)), obsidian)
    }
    for (let y = 64; y < 85; y += 1) {
      if (y !== 74) blocks.set(cellKey(blockPosition(0, y, 8)), obsidian)
      blocks.set(cellKey(blockPosition(131, y, 8)), obsidian)
    }
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: Array.from({ length: 9 }, (_, x) => `${x},0`) } })
    const state = yield* makeGameplayFrameState
    const commit = yield* makeGameplayCommitServices(world.chunkStore, world.inventory, {
      playerPose: yield* world.player.pose, dimension: yield* world.player.dimension,
    })
    const result = yield* Effect.result(settleNetherPortals(commit.coordinator, commit.playerStorageOwnerId, state.portalCandidates, 'overworld', [blockPosition(0, 74, 8)]))
    expect(result).toMatchObject({ _tag: 'Failure', failure: { _tag: 'PortalSettlementLimitExceeded' } })
    expect(yield* world.chunkStore.getBlock(blockPosition(1, 74, 8))).toMatchObject({ _tag: 'Block', block: portal })
  }))

  it.effect('rejects a changed world revision before writing portal blocks', () => Effect.gen(function* () {
    const { world, state, commit } = yield* fixture()
    const base = commit.coordinator
    const owner = yield* base.snapshot(commit.playerStorageOwnerId, PlayerStorageSnapshotSchema)
    let changed = false
    const observe: WorldCommitCoordinatorApi['observe'] = (ownerId, schema, reads) => Effect.gen(function* () {
      if (!changed) {
        changed = true
        yield* Effect.orDie(base.commit({ expectedRevision: owner.revision, expectedDimensions: [], changes: [{ ownerId: commit.playerStorageOwnerId, state: owner.state }] }))
      }
      return yield* base.observe(ownerId, schema, reads)
    })
    const result = yield* Effect.result(settleNetherPortals({ ...base, observe }, commit.playerStorageOwnerId, state.portalCandidates, 'overworld', [origin]))
    expect(result).toMatchObject({ _tag: 'Failure', failure: { _tag: 'WorldRevisionConflict' } })
    expect(yield* world.chunkStore.getBlock(blockPosition(9, 64, 8))).toMatchObject({ _tag: 'Block', block: portal })
    expect((yield* Ref.get(state.portalCandidates)).get('overworld')).toEqual([blockPosition(9, 64, 8)])
  }))

  it.effect('does not remove intact candidates when the portal write fails', () => Effect.gen(function* () {
    const { world, state, commit } = yield* fixture()
    const base = commit.coordinator
    const reject: WorldCommitCoordinatorApi['commit'] = (request) => Effect.fail(new WorldRevisionConflict({
      expected: request.expectedRevision,
      actual: Schema.decodeUnknownSync(WorldRevisionSchema)(request.expectedRevision + 1),
    }))
    const result = yield* Effect.result(settleNetherPortals({ ...base, commit: reject }, commit.playerStorageOwnerId, state.portalCandidates, 'overworld', [origin]))
    expect(result).toMatchObject({ _tag: 'Failure', failure: { _tag: 'WorldRevisionConflict' } })
    expect(yield* world.chunkStore.getBlock(blockPosition(9, 64, 8))).toMatchObject({ _tag: 'Block', block: portal })
    expect((yield* Ref.get(state.portalCandidates)).get('overworld')).toEqual([blockPosition(9, 64, 8)])
    expect(yield* world.chunkStore.getBlock(origin)).toMatchObject({ _tag: 'Block', block: AIR_BLOCK_ID })
  }))

  it.effect('rejects an incomplete observation rather than treating it as air', () => Effect.gen(function* () {
    const { world, state, commit } = yield* fixture()
    const base = commit.coordinator
    const observe: WorldCommitCoordinatorApi['observe'] = (ownerId, schema, reads) => base.observe(ownerId, schema, reads).pipe(
      Effect.map((snapshot) => 'blocks' in snapshot ? { ...snapshot, blocks: snapshot.blocks.slice(1) } : snapshot),
    )
    const result = yield* Effect.result(settleNetherPortals({ ...base, observe }, commit.playerStorageOwnerId, state.portalCandidates, 'overworld', [origin]))
    expect(result).toMatchObject({ _tag: 'Failure', failure: { _tag: 'PortalSettlementIncomplete' } })
    expect(yield* world.chunkStore.getBlock(blockPosition(9, 64, 8))).toMatchObject({ _tag: 'Block', block: portal })
  }))

  it.effect('records a mining settlement failure after the frame removal commits', () => Effect.gen(function* () {
    const { world, state, commit } = yield* fixture()
    const base = commit.coordinator
    let frameRemoved = false
    const write: WorldCommitCoordinatorApi['commit'] = (request) => base.commit(request).pipe(Effect.tap(() => Effect.sync(() => {
      if (request.blockWrite?.edits.some(({ position }) => position.x === 7 && position.y === 65 && position.z === 8)) frameRemoved = true
    })))
    const observe: WorldCommitCoordinatorApi['observe'] = (ownerId, schema, reads) => frameRemoved
      ? Effect.fail(new WorldCommitChunkStoreUnavailable({ dimension: 'overworld' }))
      : base.observe(ownerId, schema, reads)
    const stages = gameplayStages(state, world.chunkStore, world.entities, world.inventory, world.player, world.time, undefined, {}, {
      ...commit, coordinator: { ...base, commit: write, observe },
    })
    yield* requestBlockBreak(state, blockPosition(7, 65, 8))
    yield* runFrame(stages)
    expect(yield* world.chunkStore.getBlock(blockPosition(7, 65, 8))).toMatchObject({ _tag: 'Block', block: AIR_BLOCK_ID })
    expect(yield* Ref.get(state.operationFailures)).toContainEqual(expect.objectContaining({
      operation: 'WorldCommit', subject: 'Mining', error: expect.objectContaining({ _tag: 'WorldCommitChunkStoreUnavailable' }),
    }))
  }))

  it.effect('records a TNT settlement failure after detonation commits', () => Effect.gen(function* () {
    const { world, state, commit } = yield* fixture()
    const base = commit.coordinator
    const snapshot = yield* base.snapshot(TNT_REPLICATED_OWNER_ID, TntServiceSnapshotSchema)
    yield* base.commit({ expectedRevision: snapshot.revision, expectedDimensions: [], changes: [{
      ownerId: TNT_REPLICATED_OWNER_ID,
      state: { tnts: [{ id: EntityId('test:portal-tnt-failure'), dimension: 'overworld', center: { x: 8, y: 64, z: 10 }, state: { kind: 'primed', remainingFuseSecs: 0 } }] },
    }] })
    const service = yield* makeTntService(TNT_REPLICATED_OWNER_ID).pipe(Effect.provideService(WorldCommitCoordinator, base))
    let detonated = false
    const tntService = { ...service, commitDetonation: (...args: Parameters<typeof service.commitDetonation>) => service.commitDetonation(...args).pipe(
      Effect.tap(() => Effect.sync(() => { detonated = true })),
    ) }
    const observe: WorldCommitCoordinatorApi['observe'] = (ownerId, schema, reads) => detonated
      ? Effect.fail(new WorldCommitChunkStoreUnavailable({ dimension: 'overworld' }))
      : base.observe(ownerId, schema, reads)
    const stages = gameplayStages(state, world.chunkStore, world.entities, world.inventory, world.player, world.time, undefined, {}, {
      ...commit, coordinator: { ...base, observe }, tntService,
    })
    yield* runFrame(stages, DeltaTimeSecs(0.05))
    expect(detonated).toBe(true)
    expect(yield* Ref.get(state.operationFailures)).toContainEqual(expect.objectContaining({
      operation: 'WorldCommit', subject: 'Tnt', error: expect.objectContaining({ _tag: 'WorldCommitChunkStoreUnavailable' }),
    }))
  }))

  it.effect('records an explosion settlement failure after the blast commits', () => Effect.gen(function* () {
    const { world, state, commit } = yield* fixture()
    const base = commit.coordinator
    const roster = yield* base.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
    yield* base.commit({ expectedRevision: roster.revision, expectedDimensions: [], changes: [{ ownerId: GAMEPLAY_ENTITIES_OWNER_ID, state: {
      ...roster.state,
      pendingMobProjectileImpacts: [{ id: 'mx-gameplay:mob:ghast-fireball:test:failure', source: EntityId('test:ghast'), kind: EntityKind('ghast'),
        hit: { kind: 'entity', entityId: EntityId('mx-gameplay:player-avatar'), point: { dimension: 'overworld', x: 9, y: 65, z: 8 } } }],
    } }] })
    const projectileService = yield* makeProjectileService().pipe(
      Effect.provideService(WorldCommitCoordinator, base),
      Effect.provideService(DomainEventBus, { publish: () => Effect.void, events: Stream.empty }),
    )
    let blasted = false
    const write: WorldCommitCoordinatorApi['commit'] = (request) => base.commit(request).pipe(Effect.tap(() => Effect.sync(() => {
      if (request.blockWrite?.edits.some(({ position }) => position.x === 9 && position.y === 65 && position.z === 8)) blasted = true
    })))
    const observe: WorldCommitCoordinatorApi['observe'] = (ownerId, schema, reads) => blasted
      ? Effect.fail(new WorldCommitChunkStoreUnavailable({ dimension: 'overworld' }))
      : base.observe(ownerId, schema, reads)
    const stages = gameplayStages(state, world.chunkStore, world.entities, world.inventory, world.player, world.time, undefined, {}, {
      ...commit, coordinator: { ...base, commit: write, observe }, projectileService,
    })
    yield* runFrame(stages, DeltaTimeSecs(0.05))
    expect(blasted).toBe(true)
    expect(yield* Ref.get(state.operationFailures)).toContainEqual(expect.objectContaining({
      operation: 'WorldCommit', subject: 'Entities', error: expect.objectContaining({ _tag: 'WorldCommitChunkStoreUnavailable' }),
    }))
  }))
})
