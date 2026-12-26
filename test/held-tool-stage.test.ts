import { describe, expect, it } from '@effect/vitest'
import { DeltaTimeSecs, EntityHealthPoints, EntityId, SimulationTick } from '@nerima-games/mc-kernel'
import { makeBrewingService, makeTimeService, PlayerStorageSnapshotSchema, ReplicatedOwnerUnknown, SPAWN_VITALS, type WorldCommitCoordinatorApi } from '@nerima-games/mc-sim'
import { Effect, Ref, Result, Stream } from 'effect'
import { ExperienceOrbVitalsOwnerSnapshotSchema } from '../src/domain/entities/xp-orb.js'
import type { MobBehaviour } from '../src/domain/entities/mob-frame.js'
import { gameplayStages, makeGameplayFrameStateForOwner, useBrewingPotion } from '../src/stages/registration.js'
import { GAMEPLAY_STAGE_IDS } from '../src/stages/stage-ids.js'
import { FrameServicesLayer } from './support/frame-services.js'
import { world } from './support/chunk-store-double.js'
import { makeEntityManagerDouble } from './support/entity-manager-double.js'
import { emptySlots, makeInventoryDouble } from './support/inventory-service-double.js'
import { SPAWN_POSE } from './support/player-service-double.js'
import { makeGameplayCommitServices, makeTransactionalChunkStoreDouble } from './support/transactional-stage-doubles.js'
import { equipmentItem, itemStack } from '@nerima-games/mc-sim'
import { getSpyglassUse, setUseHeld } from '../src/index.js'
import { setPlayerDead } from '../src/stages/registration.js'

const spyglassHarness = Effect.gen(function* () {
  const slots = [...emptySlots()]
  slots[27] = Result.getOrThrow(itemStack('spyglass', 1))
  slots[28] = Result.getOrThrow(itemStack('spyglass', 1))
  const store = yield* makeTransactionalChunkStoreDouble(world([]), ['0,0'])
  const roster = yield* makeEntityManagerDouble<MobBehaviour>()
  const inventory = yield* makeInventoryDouble(slots)
  const time = yield* makeTimeService()
  const commit = yield* makeGameplayCommitServices(store.api, inventory.api, { playerPose: SPAWN_POSE })
  const state = yield* makeGameplayFrameStateForOwner({ coordinator: commit.coordinator, vitalsOwnerId: commit.vitalsOwnerId! })
  const stage = gameplayStages(state, store.api, roster.api, inventory.api, undefined, time, undefined, {}, commit)
    .find((entry) => entry.id === GAMEPLAY_STAGE_IDS.interactions)!
  const frame = () => stage.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))
  return { state, commit, frame }
})

describe('held tool stage', () => {
  it.effect('uses storage slot 0 instead of slot 27', () => Effect.gen(function* () {
    const { state, commit, frame } = yield* spyglassHarness
    const current = yield* commit.coordinator.snapshot(commit.playerStorageOwnerId, PlayerStorageSnapshotSchema)
    const slots = [...current.state.inventory.slots]
    slots[0] = Result.getOrThrow(itemStack('spyglass', 1))
    slots[27] = Result.getOrThrow(itemStack('stone', 1))
    yield* commit.coordinator.commit({ expectedRevision: current.revision, expectedDimensions: [], changes: [{
      ownerId: commit.playerStorageOwnerId, state: { ...current.state, inventory: { slots } },
    }] })
    yield* Ref.set(state.selectedHotbarSlot, 0)
    yield* setUseHeld(state, true)
    yield* frame()
    expect(yield* getSpyglassUse(state)).toStrictEqual({ active: true })
    yield* Ref.set(state.selectedHotbarSlot, 27)
    yield* frame()
    expect(yield* getSpyglassUse(state)).toStrictEqual({ active: false })
  }))
  it.effect('press activates a held spyglass', () => Effect.gen(function* () {
    const { state, frame } = yield* spyglassHarness
    yield* Ref.set(state.selectedHotbarSlot, 27)
    yield* setUseHeld(state, true)
    yield* frame()
    expect(yield* getSpyglassUse(state)).toStrictEqual({ active: true })
  }))

  it.effect('release stops an active spyglass', () => Effect.gen(function* () {
    const { state, frame } = yield* spyglassHarness
    yield* Ref.set(state.selectedHotbarSlot, 27)
    yield* setUseHeld(state, true)
    yield* frame()
    yield* setUseHeld(state, false)
    yield* frame()
    expect(yield* getSpyglassUse(state)).toStrictEqual({ active: false })
  }))

  it.effect('changing selected slot stops an active spyglass', () => Effect.gen(function* () {
    const { state, frame } = yield* spyglassHarness
    yield* Ref.set(state.selectedHotbarSlot, 27)
    yield* setUseHeld(state, true)
    yield* frame()
    yield* Ref.set(state.selectedHotbarSlot, 28)
    yield* frame()
    expect(yield* getSpyglassUse(state)).toStrictEqual({ active: false })
  }))

  it.effect('removing the selected spyglass stops use', () => Effect.gen(function* () {
    const { state, commit, frame } = yield* spyglassHarness
    yield* Ref.set(state.selectedHotbarSlot, 27)
    yield* setUseHeld(state, true)
    yield* frame()
    const storage = yield* commit.coordinator.snapshot(commit.playerStorageOwnerId, PlayerStorageSnapshotSchema)
    const slots = [...storage.state.inventory.slots]
    slots[27] = undefined
    yield* commit.coordinator.commit({ expectedRevision: storage.revision, expectedDimensions: [],
      changes: [{ ownerId: commit.playerStorageOwnerId, state: { ...storage.state, inventory: { ...storage.state.inventory, slots } } }] })
    yield* frame()
    expect(yield* getSpyglassUse(state)).toStrictEqual({ active: false })
  }))

  it.effect('death cancels use even when a press is queued', () => Effect.gen(function* () {
    const { state, frame } = yield* spyglassHarness
    yield* Ref.set(state.selectedHotbarSlot, 27)
    yield* setUseHeld(state, true)
    yield* frame()
    yield* setPlayerDead(state, true)
    yield* setUseHeld(state, true)
    yield* frame()
    expect(yield* getSpyglassUse(state)).toStrictEqual({ active: false })
  }))

  it.effect('press with no selected slot does not activate', () => Effect.gen(function* () {
    const { state, frame } = yield* spyglassHarness
    yield* setUseHeld(state, true)
    yield* frame()
    expect(yield* getSpyglassUse(state)).toStrictEqual({ active: false })
  }))

  it.effect('press with an empty selected slot does not activate', () => Effect.gen(function* () {
    const { state, frame } = yield* spyglassHarness
    yield* Ref.set(state.selectedHotbarSlot, 29)
    yield* setUseHeld(state, true)
    yield* frame()
    expect(yield* getSpyglassUse(state)).toStrictEqual({ active: false })
  }))

  it.effect('storage read failure stops an active spyglass', () => Effect.gen(function* () {
    const slots = [...emptySlots()]
    slots[27] = Result.getOrThrow(itemStack('spyglass', 1))
    const store = yield* makeTransactionalChunkStoreDouble(world([]), ['0,0'])
    const roster = yield* makeEntityManagerDouble<MobBehaviour>()
    const inventory = yield* makeInventoryDouble(slots)
    const time = yield* makeTimeService()
    const commit = yield* makeGameplayCommitServices(store.api, inventory.api, { playerPose: SPAWN_POSE })
    const state = yield* makeGameplayFrameStateForOwner({ coordinator: commit.coordinator, vitalsOwnerId: commit.vitalsOwnerId! })
    const failStorage = yield* Ref.make(false)
    const coordinator: WorldCommitCoordinatorApi = { ...commit.coordinator,
      snapshot: (ownerId, schema) => Effect.gen(function* () {
        if (ownerId === commit.playerStorageOwnerId && (yield* Ref.get(failStorage))) {
          return yield* Effect.fail(new ReplicatedOwnerUnknown({ ownerId }))
        }
        return yield* commit.coordinator.snapshot(ownerId, schema)
      }),
    }
    const stage = gameplayStages(state, store.api, roster.api, inventory.api, undefined, time, undefined, {}, { ...commit, coordinator })
      .find((entry) => entry.id === GAMEPLAY_STAGE_IDS.interactions)!
    const frame = () => stage.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))
    yield* Ref.set(state.selectedHotbarSlot, 27)
    yield* setUseHeld(state, true)
    yield* frame()
    expect((yield* getSpyglassUse(state)).active).toBe(true)
    yield* Ref.set(failStorage, true)
    yield* frame()
    expect((yield* getSpyglassUse(state)).active).toBe(false)
    expect(yield* Ref.get(state.operationFailures)).toHaveLength(1)
  }))
  it.effect('processes spyglass presses, release, slot changes and death in the interaction stage', () => Effect.gen(function* () {
    const slots = [...emptySlots()]
    slots[27] = Result.getOrThrow(itemStack('spyglass', 1))
    slots[28] = Result.getOrThrow(itemStack('spyglass', 1))
    const store = yield* makeTransactionalChunkStoreDouble(world([]), ['0,0'])
    const roster = yield* makeEntityManagerDouble<MobBehaviour>()
    const inventory = yield* makeInventoryDouble(slots)
    const time = yield* makeTimeService()
    const commit = yield* makeGameplayCommitServices(store.api, inventory.api, { playerPose: SPAWN_POSE })
    const state = yield* makeGameplayFrameStateForOwner({ coordinator: commit.coordinator, vitalsOwnerId: commit.vitalsOwnerId! })
    const stage = gameplayStages(state, store.api, roster.api, inventory.api, undefined, time, undefined, {}, commit)
      .find((entry) => entry.id === GAMEPLAY_STAGE_IDS.interactions)!
    const frame = () => stage.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))
    yield* setUseHeld(state, true)
    yield* frame()
    expect((yield* getSpyglassUse(state)).active).toBe(false)
    yield* Ref.set(state.selectedHotbarSlot, 27)
    yield* setUseHeld(state, true)
    yield* frame()
    expect((yield* getSpyglassUse(state)).active).toBe(true)
    yield* setUseHeld(state, false)
    yield* frame()
    expect((yield* getSpyglassUse(state)).active).toBe(false)
    yield* setUseHeld(state, true)
    yield* frame()
    yield* Ref.set(state.selectedHotbarSlot, 28)
    yield* frame()
    expect((yield* getSpyglassUse(state)).active).toBe(false)
    yield* setUseHeld(state, true)
    yield* frame()
    expect((yield* getSpyglassUse(state)).active).toBe(true)
    const storage = yield* commit.coordinator.snapshot(commit.playerStorageOwnerId, PlayerStorageSnapshotSchema)
    const changedSlots = [...storage.state.inventory.slots]
    changedSlots[28] = undefined
    yield* commit.coordinator.commit({
      expectedRevision: storage.revision,
      expectedDimensions: [],
      changes: [{ ownerId: commit.playerStorageOwnerId, state: { ...storage.state, inventory: { ...storage.state.inventory, slots: changedSlots } } }],
    })
    yield* frame()
    expect((yield* getSpyglassUse(state)).active).toBe(false)
    yield* Ref.set(state.selectedHotbarSlot, 27)
    yield* setUseHeld(state, true)
    yield* setUseHeld(state, false)
    yield* frame()
    expect((yield* getSpyglassUse(state)).active).toBe(false)
    yield* setUseHeld(state, true)
    yield* frame()
    expect((yield* getSpyglassUse(state)).active).toBe(true)
    yield* setPlayerDead(state, true)
    yield* frame()
    expect((yield* getSpyglassUse(state)).active).toBe(false)
  }))

  it.effect('raises an offhand shield while use is held and lowers it on release or death', () => Effect.gen(function* () {
    const { state, commit } = yield* spyglassHarness
    const store = yield* makeTransactionalChunkStoreDouble(world([]), ['0,0'])
    const roster = yield* makeEntityManagerDouble<MobBehaviour>()
    const inventory = yield* makeInventoryDouble([...emptySlots()])
    const time = yield* makeTimeService()
    const stage = gameplayStages(state, store.api, roster.api, inventory.api, undefined, time, undefined, {}, commit)
      .find((entry) => entry.id === GAMEPLAY_STAGE_IDS.interactions)!
    const frame = () => stage.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))
    const intents = Ref.getAndSet(state.pendingShieldBlocking, [])

    yield* setUseHeld(state, true)
    yield* setUseHeld(state, false)
    yield* frame()
    expect(yield* intents).toStrictEqual([])

    const storage = yield* commit.coordinator.snapshot(commit.playerStorageOwnerId, PlayerStorageSnapshotSchema)
    const offhand = Result.getOrThrow(equipmentItem(Result.getOrThrow(itemStack('shield', 1))))
    yield* commit.coordinator.commit({ expectedRevision: storage.revision, expectedDimensions: [], changes: [{
      ownerId: commit.playerStorageOwnerId,
      state: { ...storage.state, equipment: { ...storage.state.equipment, slots: { ...storage.state.equipment.slots, offhand } } },
    }] })
    const raised = { actor: EntityId('mx-gameplay:player-avatar'), raisedAt: SimulationTick(0) }
    yield* Ref.set(state.shieldBlocking, raised)
    yield* setUseHeld(state, true)
    yield* setUseHeld(state, false)
    yield* frame()
    expect(yield* intents).toStrictEqual([])
    yield* Ref.set(state.shieldBlocking, null)

    yield* setUseHeld(state, true)
    yield* setUseHeld(state, false)
    yield* frame()
    expect((yield* intents).map(({ blocking }) => blocking)).toStrictEqual([true, false])

    yield* setUseHeld(state, true)
    yield* frame()
    expect((yield* intents).map(({ blocking }) => blocking)).toStrictEqual([true])
    const unreadableVitals = { ...state, survivalHunger: { ...state.survivalHunger,
      snapshot: Effect.fail(new ReplicatedOwnerUnknown({ ownerId: commit.vitalsOwnerId! })) } }
    const failingStage = gameplayStages(unreadableVitals, store.api, roster.api, inventory.api, undefined, time, undefined, {}, commit)
      .find((entry) => entry.id === GAMEPLAY_STAGE_IDS.interactions)!
    yield* setUseHeld(state, false)
    yield* failingStage.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))
    expect((yield* intents).map(({ blocking }) => blocking)).toStrictEqual([false])

    yield* setUseHeld(state, true)
    yield* frame()
    expect((yield* intents).map(({ blocking }) => blocking)).toStrictEqual([true])
    yield* frame()
    expect(yield* intents).toStrictEqual([])
    yield* setPlayerDead(state, true)
    yield* frame()
    expect((yield* intents).map(({ blocking }) => blocking)).toStrictEqual([false])
  }))

  it.effect('uses the spyglass and leaves the offhand shield down', () => Effect.gen(function* () {
    const { state, commit, frame } = yield* spyglassHarness
    const storage = yield* commit.coordinator.snapshot(commit.playerStorageOwnerId, PlayerStorageSnapshotSchema)
    const offhand = Result.getOrThrow(equipmentItem(Result.getOrThrow(itemStack('shield', 1))))
    yield* commit.coordinator.commit({ expectedRevision: storage.revision, expectedDimensions: [], changes: [{
      ownerId: commit.playerStorageOwnerId,
      state: { ...storage.state, equipment: { ...storage.state.equipment, slots: { ...storage.state.equipment.slots, offhand } } },
    }] })
    yield* Ref.set(state.selectedHotbarSlot, 27)
    yield* setUseHeld(state, true)
    yield* frame()
    expect(yield* getSpyglassUse(state)).toStrictEqual({ active: true })
    expect(yield* Ref.get(state.pendingShieldBlocking)).toStrictEqual([])

    yield* setUseHeld(state, false)
    yield* Ref.set(state.selectedHotbarSlot, 29)
    yield* setUseHeld(state, true)
    yield* frame()
    expect((yield* Ref.get(state.pendingShieldBlocking)).map(({ blocking }) => blocking)).toStrictEqual([true])
  }))

  it.effect('reports a storage read failure when use is pressed', () => Effect.gen(function* () {
    const { state, commit } = yield* spyglassHarness
    const store = yield* makeTransactionalChunkStoreDouble(world([]), ['0,0'])
    const roster = yield* makeEntityManagerDouble<MobBehaviour>()
    const inventory = yield* makeInventoryDouble([...emptySlots()])
    const time = yield* makeTimeService()
    const coordinator: WorldCommitCoordinatorApi = { ...commit.coordinator,
      snapshot: (ownerId, schema) => ownerId === commit.playerStorageOwnerId
        ? Effect.fail(new ReplicatedOwnerUnknown({ ownerId }))
        : commit.coordinator.snapshot(ownerId, schema),
    }
    const stage = gameplayStages(state, store.api, roster.api, inventory.api, undefined, time, undefined, {}, { ...commit, coordinator })
      .find((entry) => entry.id === GAMEPLAY_STAGE_IDS.interactions)!
    yield* setUseHeld(state, true)
    yield* stage.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))
    expect(yield* Ref.get(state.pendingShieldBlocking)).toStrictEqual([])
    expect(yield* Ref.get(state.operationFailures)).toMatchObject([{ operation: 'OwnerSnapshot', subject: 'ItemUse' }])
  }))

  it.effect('commits instant potion healing with consumption', () => Effect.gen(function* () {
    const slots = [...emptySlots()]
    slots[0] = Result.getOrThrow(itemStack('potion_of_healing', 1))
    const store = yield* makeTransactionalChunkStoreDouble(world([]), ['0,0'])
    const roster = yield* makeEntityManagerDouble<MobBehaviour>()
    const inventory = yield* makeInventoryDouble(slots)
    const time = yield* makeTimeService()
    const commit = yield* makeGameplayCommitServices(store.api, inventory.api, {
      playerPose: SPAWN_POSE, vitals: { ...SPAWN_VITALS, healthPoints: EntityHealthPoints(10) },
    })
    const state = yield* makeGameplayFrameStateForOwner({ coordinator: commit.coordinator, vitalsOwnerId: commit.vitalsOwnerId! })
    const brewingService = yield* makeBrewingService(commit.brewingOwnerId!)
    const events = yield* Ref.make(0)
    const eventBus = { publish: () => Ref.update(events, (count) => count + 1), events: Stream.empty }
    const stages = gameplayStages(state, store.api, roster.api, inventory.api, undefined, time, undefined, {}, { ...commit, brewingService, eventBus })
    const stage = stages.find((entry) => entry.id === GAMEPLAY_STAGE_IDS.interactions)!
    const revision = yield* commit.coordinator.revision
    expect((yield* commit.coordinator.snapshot(commit.vitalsOwnerId!, ExperienceOrbVitalsOwnerSnapshotSchema)).state.vitals.healthPoints).toBe(10)
    yield* useBrewingPotion(state, { requestId: 'heal', actor: EntityId('player'), tick: SimulationTick(0), slotIndex: 0 })
    yield* stage.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))
    const vitals = yield* commit.coordinator.snapshot(commit.vitalsOwnerId!, ExperienceOrbVitalsOwnerSnapshotSchema)
    const storage = yield* commit.coordinator.snapshot(commit.playerStorageOwnerId, PlayerStorageSnapshotSchema)
    expect(vitals.state.vitals.healthPoints).toBe(14)
    expect(storage.state.inventory.slots[0]?.item).toBe('glass_bottle')
    expect(yield* commit.coordinator.revision).toBe(revision + 1)
    expect(yield* Ref.get(events)).toBe(1)
  }))

  for (const fault of ['missing-owner', 'snapshot-failure', 'revision-conflict'] as const) {
    it.effect(`does not consume a healing potion on ${fault}`, () => Effect.gen(function* () {
      const slots = [...emptySlots()]
      slots[0] = Result.getOrThrow(itemStack('potion_of_healing', 1))
      const store = yield* makeTransactionalChunkStoreDouble(world([]), ['0,0'])
      const roster = yield* makeEntityManagerDouble<MobBehaviour>()
      const inventory = yield* makeInventoryDouble(slots)
      const time = yield* makeTimeService()
      const commit = yield* makeGameplayCommitServices(store.api, inventory.api, {
        playerPose: SPAWN_POSE, vitals: { ...SPAWN_VITALS, healthPoints: EntityHealthPoints(10) },
      })
      const vitalsOwnerId = commit.vitalsOwnerId!
      const coordinator: WorldCommitCoordinatorApi = {
        ...commit.coordinator,
        observe: (ownerId, schema, reads) => Effect.gen(function* () {
          if (ownerId === vitalsOwnerId && fault === 'snapshot-failure') {
            return yield* Effect.fail(new ReplicatedOwnerUnknown({ ownerId }))
          }
          if (ownerId === vitalsOwnerId && fault === 'revision-conflict') {
            const storage = yield* commit.coordinator.snapshot(commit.playerStorageOwnerId, PlayerStorageSnapshotSchema)
            yield* commit.coordinator.commit({ expectedRevision: storage.revision, expectedDimensions: [],
              changes: [{ ownerId: commit.playerStorageOwnerId, state: storage.state }] }).pipe(Effect.orDie)
          }
          return yield* commit.coordinator.observe(ownerId, schema, reads)
        }),
      }
      const state = yield* makeGameplayFrameStateForOwner({ coordinator, vitalsOwnerId })
      const brewingService = yield* makeBrewingService(commit.brewingOwnerId!)
      const eventBus = { publish: () => Effect.void, events: Stream.empty }
      const { vitalsOwnerId: _vitalsOwnerId, ...withoutVitals } = commit
      const stageCommit = fault === 'missing-owner'
        ? { ...withoutVitals, coordinator, brewingService, eventBus }
        : { ...commit, coordinator, brewingService, eventBus }
      const stage = gameplayStages(state, store.api, roster.api, inventory.api, undefined, time, undefined, {}, stageCommit)
        .find((entry) => entry.id === GAMEPLAY_STAGE_IDS.interactions)!
      yield* useBrewingPotion(state, { requestId: 'heal-failure', actor: EntityId('player'), tick: SimulationTick(0), slotIndex: 0 })
      yield* stage.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))
      const vitals = yield* commit.coordinator.snapshot(vitalsOwnerId, ExperienceOrbVitalsOwnerSnapshotSchema)
      const storage = yield* commit.coordinator.snapshot(commit.playerStorageOwnerId, PlayerStorageSnapshotSchema)
      expect(vitals.state.vitals.healthPoints).toBe(10)
      expect(storage.state.inventory.slots[0]?.item).toBe('potion_of_healing')
      expect(yield* Ref.get(state.itemUseResults)).toStrictEqual([])
      if (fault === 'revision-conflict') expect(yield* Ref.get(state.pendingItemUses)).toHaveLength(1)
    }))
  }
})
