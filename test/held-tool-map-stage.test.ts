import { describe, expect, it } from '@effect/vitest'
import { AIR_BLOCK_ID, BlockAxis, DeltaTimeSecs, MapId, PositionAxis, WorldRevisionSchema } from '@nerima-games/mc-kernel'
import { MapLedgerSchema, PlayerServiceSnapshotSchema, PlayerStorageSnapshotSchema, ReplicatedOwnerUnknown, WorldRevisionConflict, itemStack, makeMapService, makeReplicatedOwnerId, makeTimeService, type WorldCommitCoordinatorApi } from '@nerima-games/mc-sim'
import { Effect, Ref, Result, Schema } from 'effect'
import type { MobBehaviour } from '../src/domain/entities/mob-frame.js'
import { GAMEPLAY_MAPS_OWNER_ID, gameplayOwnerRegistrations } from '../src/stages/gameplay-owner-registrations.js'
import { requestUseEmptyMap } from '../src/index.js'
import { drainItemUseResults, makeGameplayFrameStateForOwner } from '../src/stages/registration-core.js'
import { gameplayStages } from '../src/stages/registration.js'
import { setPlayerDead } from '../src/stages/registration.js'
import { GAMEPLAY_STAGE_IDS } from '../src/stages/stage-ids.js'
import { world } from './support/chunk-store-double.js'
import { makeEntityManagerDouble } from './support/entity-manager-double.js'
import { FrameServicesLayer } from './support/frame-services.js'
import { emptySlots, makeInventoryDouble } from './support/inventory-service-double.js'
import { SPAWN_POSE } from './support/player-service-double.js'
import { makeGameplayCommitServices, makeTransactionalChunkStoreDouble } from './support/transactional-stage-doubles.js'

type Fault = 'no-commit' | 'missing-service' | 'missing-owner' | 'invalid-plan' | 'terminal-commit' | 'storage-fail' | 'stale' | 'ledger-schema' | 'merge-conflict'
  | 'explore-service' | 'explore-owner' | 'explore-plan' | 'explore-terminal' | 'explore-conflict' | 'explore-stale' | 'explore-schema' | 'explore-storage' | 'explore-notfound' | 'explore-seed'
const harness = (failCommits = false, fullCount?: 1 | 2, fault?: Fault) => Effect.gen(function* () {
  const slots = [...emptySlots()]
  if (fullCount !== undefined) slots.fill(Result.getOrThrow(itemStack('stone', 64)))
  slots[27] = Result.getOrThrow(itemStack('map', fullCount ?? 2))
  const store = yield* makeTransactionalChunkStoreDouble(world([]), ['0,0'])
  const roster = yield* makeEntityManagerDouble<MobBehaviour>()
  const inventory = yield* makeInventoryDouble(slots)
  const time = yield* makeTimeService()
  const commit = yield* makeGameplayCommitServices(store.api, inventory.api, { playerPose: SPAWN_POSE })
  const calls = yield* Ref.make(0)
  const metrics = { columns: 0, plans: 0, commits: 0 }
  const coordinator: WorldCommitCoordinatorApi = failCommits || fault === 'terminal-commit' || fault === 'explore-terminal' || fault === 'explore-conflict' ? {
    ...commit.coordinator,
    commit: (request) => Effect.gen(function* () {
      yield* Ref.update(calls, (count) => count + 1)
      return yield* Effect.fail(failCommits || fault === 'explore-conflict'
        ? new WorldRevisionConflict({ expected: request.expectedRevision, actual: request.expectedRevision })
        : new ReplicatedOwnerUnknown({ ownerId: commit.playerStorageOwnerId }))
    }),
  } : fault === 'storage-fail' || fault === 'stale' || fault === 'ledger-schema' || fault === 'explore-storage' || fault === 'explore-stale' || fault === 'explore-schema' ? {
    ...commit.coordinator,
    snapshot: (ownerId, schema) => {
      if ((fault === 'storage-fail' || fault === 'explore-storage') && ownerId === commit.playerStorageOwnerId) {
        return Effect.fail(new ReplicatedOwnerUnknown({ ownerId }))
      }
      if ((fault === 'ledger-schema' || fault === 'explore-schema') && ownerId === GAMEPLAY_MAPS_OWNER_ID) {
        return Schema.decodeUnknownEffect(Schema.Number)('invalid').pipe(
          Effect.flatMap(() => commit.coordinator.snapshot(ownerId, schema)),
        )
      }
      return commit.coordinator.snapshot(ownerId, schema).pipe(Effect.map((snapshot) =>
        (fault === 'stale' || fault === 'explore-stale') && ownerId === GAMEPLAY_MAPS_OWNER_ID
          ? { ...snapshot, revision: Schema.decodeUnknownSync(WorldRevisionSchema)(999) }
          : snapshot))
    },
  } : commit.coordinator
  const mapService = yield* makeMapService(GAMEPLAY_MAPS_OWNER_ID, {
    readColumn: (_dimension, x, z) => Effect.sync(() => { metrics.columns++; return (x === 0 && z === 0) || (x === 63 && z === 16)
      ? { kind: 'surface' as const, y: BlockAxis(64), block: AIR_BLOCK_ID }
      : { kind: 'unloaded' as const } }),
  }, () => 5)
  if (fault?.startsWith('explore-')) {
    const ledger = yield* commit.coordinator.snapshot(GAMEPLAY_MAPS_OWNER_ID, MapLedgerSchema)
    const storage = yield* commit.coordinator.snapshot(commit.playerStorageOwnerId, PlayerStorageSnapshotSchema)
    const plan = yield* mapService.planCreate({ world: ledger.world, expectedRevision: ledger.revision, expectedDimensions: [], state: ledger.state },
      { dimension: 'overworld', position: SPAWN_POSE.feetPosition })
    const seedSlots = [...storage.state.inventory.slots]
    const filled = Result.getOrThrow(itemStack('filled_map', 1))
    seedSlots[27] = { ...filled, components: { ...filled.components, mapId: fault === 'explore-notfound' ? MapId(2) : plan.result } }
    yield* commit.coordinator.commit({ expectedRevision: ledger.revision, expectedDimensions: [], changes: [
      ...plan.changes, { ownerId: commit.playerStorageOwnerId, state: { ...storage.state, inventory: { slots: seedSlots } } },
    ] })
  }
  const stageMapService = fault === 'invalid-plan'
    ? { ...mapService, planCreate: () => Effect.fail({ kind: 'invalid' as const }) }
    : fault === 'merge-conflict'
      ? { ...mapService, planCreate: (...args: Parameters<typeof mapService.planCreate>) => mapService.planCreate(...args).pipe(
          Effect.map((plan) => ({ ...plan, expectedRevision: Schema.decodeUnknownSync(WorldRevisionSchema)(plan.expectedRevision + 1) })),
        ) }
      : fault === 'explore-plan'
        ? { ...mapService, planExplore: () => Effect.fail({ kind: 'unavailable' as const }) }
        : mapService
  const stageCoordinator: WorldCommitCoordinatorApi = { ...coordinator, commit: (request) => Effect.gen(function* () {
    metrics.commits++
    return yield* coordinator.commit(request)
  }) }
  const observedMapService = { ...stageMapService, planExplore: (...args: Parameters<typeof stageMapService.planExplore>) => {
    metrics.plans++
    return stageMapService.planExplore(...args)
  } }
  const state = yield* makeGameplayFrameStateForOwner({ coordinator: stageCoordinator, vitalsOwnerId: commit.vitalsOwnerId! })
  const stage = gameplayStages(state, store.api, roster.api, inventory.api, undefined, time, undefined, {},
    fault === 'no-commit' ? undefined : { ...commit, coordinator: stageCoordinator,
      mapsOwnerId: fault === 'missing-owner' || fault === 'explore-owner' ? makeReplicatedOwnerId('missing-map-owner') : GAMEPLAY_MAPS_OWNER_ID,
      ...(fault === 'missing-service' || fault === 'explore-service' ? {} : { mapService: observedMapService }) })
    .find((entry) => entry.id === GAMEPLAY_STAGE_IDS.interactions)!
  const frame = () => stage.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))
  const ledger = () => commit.coordinator.snapshot(GAMEPLAY_MAPS_OWNER_ID, MapLedgerSchema)
  const storage = () => commit.coordinator.snapshot(commit.playerStorageOwnerId, PlayerStorageSnapshotSchema)
  return { state, commit, frame, ledger, storage, calls, metrics }
})

describe('held map stage', () => {
  it.effect('creates and explores a map in storage slot 3', () => Effect.gen(function* () {
    const { state, commit, frame, ledger, storage } = yield* harness()
    const current = yield* storage()
    const slots = [...current.state.inventory.slots]
    for (let index = 0; index < 3; index++) slots[index] = Result.getOrThrow(itemStack('stone', 64))
    slots[3] = Result.getOrThrow(itemStack('map', 1))
    slots[27] = undefined
    yield* commit.coordinator.commit({ expectedRevision: current.revision, expectedDimensions: [], changes: [{
      ownerId: commit.playerStorageOwnerId, state: { ...current.state, inventory: { slots } },
    }] })
    yield* requestUseEmptyMap(state, 'create-slot-3', 3)
    yield* frame()
    expect((yield* storage()).state.inventory.slots[3]?.item).toBe('filled_map')
    yield* Ref.set(state.selectedHotbarSlot, 3)
    const before = yield* commit.coordinator.revision
    yield* frame()
    expect(yield* commit.coordinator.revision).toBe(before + 1)
    expect((yield* ledger()).state.maps[0]?.pixels.some((pixel) => pixel === 5)).toBe(true)
    const after = yield* commit.coordinator.revision
    yield* frame()
    expect(yield* commit.coordinator.revision).toBe(after)
  }))
  it.effect('explores once per map pixel while stationary and after movement', () => Effect.gen(function* () {
    const { state, commit, frame, metrics } = yield* harness(false, undefined, 'explore-seed')
    yield* Ref.set(state.selectedHotbarSlot, 27)
    yield* frame()
    const columns = metrics.columns
    expect(columns).toBeGreaterThan(0)
    for (let index = 0; index < 4; index++) yield* frame()
    expect(metrics.columns).toBe(columns)
    expect(metrics.plans).toBe(1)
    const player = yield* commit.coordinator.snapshot(commit.playerOwnerId, PlayerServiceSnapshotSchema)
    yield* commit.coordinator.commit({ expectedRevision: player.revision, expectedDimensions: [], changes: [{
      ownerId: commit.playerOwnerId, state: { ...player.state, pose: { ...player.state.pose,
        feetPosition: { ...player.state.pose.feetPosition, x: PositionAxis(1) } } },
    }] })
    yield* frame()
    expect(metrics.plans).toBe(2)
    expect(metrics.columns).toBeGreaterThan(columns)
  }))

  it.effect('does not explore or record failure in a different dimension', () => Effect.gen(function* () {
    const { state, commit, frame, metrics } = yield* harness(false, undefined, 'explore-seed')
    yield* Ref.set(state.selectedHotbarSlot, 27)
    const player = yield* commit.coordinator.snapshot(commit.playerOwnerId, PlayerServiceSnapshotSchema)
    yield* commit.coordinator.commit({ expectedRevision: player.revision, expectedDimensions: [], changes: [{
      ownerId: commit.playerOwnerId, state: { ...player.state, pose: { ...player.state.pose,
        feetPosition: { ...player.state.pose.feetPosition, dimension: 'nether' } } },
    }] })
    yield* frame()
    expect(metrics.plans).toBe(0)
    expect(metrics.commits).toBe(0)
    expect(yield* Ref.get(state.operationFailures)).toEqual([])
  }))

  it.effect('does not explore a map outside the selected slot', () => Effect.gen(function* () {
    const { state, frame, metrics } = yield* harness(false, undefined, 'explore-seed')
    yield* Ref.set(state.selectedHotbarSlot, 28)
    yield* frame()
    expect(metrics.plans).toBe(0)
    expect(metrics.commits).toBe(0)
  }))

  it.effect('does not explore or use maps while dead', () => Effect.gen(function* () {
    const { state, commit, frame, ledger, storage, metrics } = yield* harness(false, undefined, 'explore-seed')
    const inventory = yield* storage()
    const slots = [...inventory.state.inventory.slots]
    slots[28] = Result.getOrThrow(itemStack('map', 1))
    yield* commit.coordinator.commit({ expectedRevision: inventory.revision, expectedDimensions: [], changes: [{
      ownerId: commit.playerStorageOwnerId, state: { ...inventory.state, inventory: { slots } },
    }] })
    yield* Ref.set(state.selectedHotbarSlot, 27)
    yield* setPlayerDead(state, true)
    const beforeLedger = (yield* ledger()).state
    const beforeStorage = (yield* storage()).state
    const commits = metrics.commits
    yield* requestUseEmptyMap(state, 'dead', 28)
    yield* frame()
    expect(metrics.plans).toBe(0)
    expect(metrics.commits).toBe(commits)
    expect((yield* ledger()).state).toEqual(beforeLedger)
    expect((yield* storage()).state).toEqual(beforeStorage)
  }))

  it.effect('does not commit an exploration plan with no changes', () => Effect.gen(function* () {
    const { state, commit, frame, metrics } = yield* harness(false, undefined, 'explore-seed')
    yield* Ref.set(state.selectedHotbarSlot, 27)
    yield* frame()
    const commits = metrics.commits
    const player = yield* commit.coordinator.snapshot(commit.playerOwnerId, PlayerServiceSnapshotSchema)
    yield* commit.coordinator.commit({ expectedRevision: player.revision, expectedDimensions: [], changes: [{
      ownerId: commit.playerOwnerId, state: { ...player.state, pose: { ...player.state.pose,
        feetPosition: { ...player.state.pose.feetPosition, x: PositionAxis(-1) } } },
    }] })
    yield* frame()
    expect(metrics.plans).toBe(2)
    expect(metrics.commits).toBe(commits)
  }))
  it('rejects an invalid saved map ledger', () => {
    expect(gameplayOwnerRegistrations({ maps: null })).toEqual(Result.fail({ _tag: 'InvalidGameplayOwnerInitialState', field: 'maps' }))
  })

  it.effect('reports a missing empty map without allocating a ledger entry', () => Effect.gen(function* () {
    const { state, frame, ledger } = yield* harness()
    yield* requestUseEmptyMap(state, 'missing', 28)
    yield* frame()
    expect((yield* ledger()).state.nextId).toBe(1)
    expect(yield* drainItemUseResults(state)).toEqual([{ action: 'UseEmptyMap', requestId: 'missing', success: false, outcome: 'MissingItem' }])
  }))

  it.effect('does not explore an empty slot or a filled map without an id', () => Effect.gen(function* () {
    const { state, commit, frame, ledger, storage } = yield* harness()
    const before = yield* ledger()
    yield* Ref.set(state.selectedHotbarSlot, 27)
    yield* frame()
    yield* Ref.set(state.selectedHotbarSlot, 28)
    yield* frame()
    const current = yield* storage()
    const slots = [...current.state.inventory.slots]
    slots[27] = Result.getOrThrow(itemStack('filled_map', 1))
    yield* commit.coordinator.commit({ expectedRevision: current.revision, expectedDimensions: [], changes: [{
      ownerId: commit.playerStorageOwnerId, state: { ...current.state, inventory: { slots } },
    }] })
    yield* Ref.set(state.selectedHotbarSlot, 27)
    yield* frame()
    expect((yield* ledger()).state).toEqual(before.state)
  }))

  for (const fault of ['no-commit', 'missing-service', 'missing-owner', 'invalid-plan', 'terminal-commit', 'storage-fail', 'ledger-schema', 'merge-conflict', 'stale'] as const) {
    it.effect(`preserves storage and the ledger on ${fault}`, () => Effect.gen(function* () {
      const { state, frame, ledger, storage, calls } = yield* harness(false, undefined, fault)
      const beforeInventory = yield* storage()
      const beforeLedger = yield* ledger()
      yield* requestUseEmptyMap(state, fault, 27)
      for (let attempt = 0; attempt < 5; attempt++) yield* frame()
      expect((yield* storage()).state).toEqual(beforeInventory.state)
      expect((yield* ledger()).state).toEqual(beforeLedger.state)
      expect(yield* drainItemUseResults(state)).toEqual([{ action: 'UseEmptyMap', requestId: fault, success: false,
        outcome: fault === 'terminal-commit' || fault === 'stale' || fault === 'merge-conflict' ? 'CommitFailed' : 'Unavailable' }])
      if (fault === 'terminal-commit') expect(yield* Ref.get(calls)).toBe(1)
    }))
  }

  for (const fault of ['explore-service', 'explore-owner', 'explore-plan', 'explore-terminal', 'explore-conflict', 'explore-stale', 'explore-schema', 'explore-storage', 'explore-notfound'] as const) {
    it.effect(`does not change the ledger on ${fault}`, () => Effect.gen(function* () {
      const { state, frame, ledger, calls } = yield* harness(false, undefined, fault)
      const before = yield* ledger()
      yield* Ref.set(state.selectedHotbarSlot, 27)
      yield* frame()
      if (fault === 'explore-service' || fault === 'explore-owner') yield* frame()
      expect((yield* ledger()).state).toEqual(before.state)
      if (fault === 'explore-service' || fault === 'explore-owner') {
        expect((yield* Ref.get(state.unsupportedOperations)).filter((entry) => entry.action === 'ExploreMap')).toEqual([
          { _tag: 'Unsupported', action: 'ExploreMap', reason: 'OwnerRegistrationUnavailable' },
        ])
      } else {
        expect((yield* Ref.get(state.operationFailures)).length).toBeGreaterThan(0)
      }
      if (fault === 'explore-terminal') expect(yield* Ref.get(calls)).toBe(1)
      if (fault === 'explore-conflict') expect(yield* Ref.get(calls)).toBe(4)
    }))
  }
  it.effect('leaves a full inventory and ledger unchanged when multiple empty maps occupy the slot', () => Effect.gen(function* () {
    const { state, frame, ledger, storage } = yield* harness(false, 2)
    const beforeInventory = yield* storage()
    const beforeLedger = yield* ledger()
    yield* requestUseEmptyMap(state, 'full', 27)
    yield* frame()
    expect((yield* storage()).state).toEqual(beforeInventory.state)
    expect((yield* ledger()).state).toEqual(beforeLedger.state)
    expect((yield* ledger()).state.nextId).toBe(1)
    expect(yield* drainItemUseResults(state)).toEqual([{ action: 'UseEmptyMap', requestId: 'full', success: false, outcome: 'InventoryFull' }])
  }))

  it.effect('creates a map in the freed slot when the full inventory contains one empty map', () => Effect.gen(function* () {
    const { state, frame, ledger, storage } = yield* harness(false, 1)
    yield* requestUseEmptyMap(state, 'last', 27)
    yield* frame()
    const item = (yield* storage()).state.inventory.slots[27]
    expect(item?.item).toBe('filled_map')
    expect(item?.components.mapId).toBe(1)
    expect((yield* ledger()).state.nextId).toBe(2)
    expect((yield* ledger()).state.maps).toHaveLength(1)
    expect(yield* drainItemUseResults(state)).toEqual([{ action: 'UseEmptyMap', requestId: 'last', success: true, outcome: 'Created' }])
  }))

  it.effect('commits map creation and consumption together for duplicate request ids', () => Effect.gen(function* () {
    const { state, commit, frame, ledger, storage } = yield* harness()
    const before = yield* commit.coordinator.revision
    yield* requestUseEmptyMap(state, 'same', 27)
    yield* requestUseEmptyMap(state, 'same', 27)
    yield* frame()
    const maps = yield* ledger()
    const inventory = yield* storage()
    expect(maps.state.nextId).toBe(3)
    expect(maps.state.maps.map((map) => map.id)).toEqual([1, 2])
    expect(inventory.state.inventory.slots[27]).toBeUndefined()
    expect(inventory.state.inventory.slots.filter((slot) => slot?.item === 'filled_map').map((slot) => slot?.components.mapId)).toEqual([1, 2])
    expect(yield* commit.coordinator.revision).toBe(before + 2)
    expect(yield* drainItemUseResults(state)).toEqual([
      { action: 'UseEmptyMap', requestId: 'same', success: true, outcome: 'Created' },
      { action: 'UseEmptyMap', requestId: 'same', success: true, outcome: 'Created' },
    ])
  }))

  it.effect('stops retrying after four failed commits without consuming or allocating', () => Effect.gen(function* () {
    const { state, frame, ledger, storage, calls } = yield* harness(true)
    yield* requestUseEmptyMap(state, 'conflict', 27)
    for (let index = 0; index < 5; index++) yield* frame()
    expect(yield* Ref.get(calls)).toBe(4)
    expect((yield* ledger()).state.nextId).toBe(1)
    expect((yield* ledger()).state.maps).toHaveLength(0)
    expect((yield* storage()).state.inventory.slots[27]?.count).toBe(2)
    expect(yield* drainItemUseResults(state)).toEqual([{ action: 'UseEmptyMap', requestId: 'conflict', success: false, outcome: 'CommitFailed' }])
  }))

  it.effect('explores a held map without committing unchanged pixels', () => Effect.gen(function* () {
    const { state, commit, frame, ledger, storage } = yield* harness()
    yield* requestUseEmptyMap(state, 'create', 27)
    yield* frame()
    const current = yield* storage()
    const slots = [...current.state.inventory.slots]
    const index = slots.findIndex((slot) => slot?.item === 'filled_map')
    slots[27] = slots[index]
    slots[index] = undefined
    yield* commit.coordinator.commit({ expectedRevision: current.revision, expectedDimensions: [], changes: [{
      ownerId: commit.playerStorageOwnerId, state: { ...current.state, inventory: { slots } },
    }] })
    yield* Ref.set(state.selectedHotbarSlot, 27)
    const beforeExploration = yield* ledger()
    yield* frame()
    const explored = yield* ledger()
    expect(beforeExploration.state.maps[0]!.pixels.every((pixel) => pixel === 0)).toBe(true)
    expect(explored.state.maps[0]?.pixels.some((pixel) => pixel === 5)).toBe(true)
    const exploredPixels = explored.state.maps[0]!.pixels.filter((pixel) => pixel === 5).length
    const revision = yield* commit.coordinator.revision
    yield* frame()
    expect(yield* commit.coordinator.revision).toBe(revision)
    const player = yield* commit.coordinator.snapshot(commit.playerOwnerId, PlayerServiceSnapshotSchema)
    yield* commit.coordinator.commit({ expectedRevision: player.revision, expectedDimensions: [], changes: [{
      ownerId: commit.playerOwnerId, state: { ...player.state, pose: { ...player.state.pose,
        feetPosition: { ...player.state.pose.feetPosition, x: PositionAxis(2) } } },
    }] })
    yield* frame()
    expect((yield* ledger()).state.maps[0]!.pixels.filter((pixel) => pixel === 5).length).toBeGreaterThan(exploredPixels)
    const playerInOverworld = yield* commit.coordinator.snapshot(commit.playerOwnerId, PlayerServiceSnapshotSchema)
    yield* commit.coordinator.commit({ expectedRevision: playerInOverworld.revision, expectedDimensions: [], changes: [{
      ownerId: commit.playerOwnerId, state: { ...playerInOverworld.state, pose: { ...playerInOverworld.state.pose,
        feetPosition: { ...playerInOverworld.state.pose.feetPosition, dimension: 'nether' } } },
    }] })
    const differentDimension = yield* commit.coordinator.revision
    yield* frame()
    expect(yield* commit.coordinator.revision).toBe(differentDimension)
  }))
})
