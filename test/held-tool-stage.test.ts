import { describe, expect, it } from '@effect/vitest'
import { DeltaTimeSecs, EntityHealthPoints, EntityId, SimulationTick } from '@nerima-games/mc-kernel'
import { makeBrewingService, makeTimeService, PlayerStorageSnapshotSchema, SPAWN_VITALS } from '@nerima-games/mc-sim'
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
import { itemStack } from '@nerima-games/mc-sim'

describe('held tool stage', () => {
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
})
