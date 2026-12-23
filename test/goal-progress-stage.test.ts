import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, blockPosition, DeltaTimeSecs, EntityId, RandomSeed, StackCount } from '@nerima-games/mc-kernel'
import { HungerPoints, itemStack, PlayerStorageSnapshotSchema, ReplicatedOwnerUnknown, type WorldCommitCoordinatorApi } from '@nerima-games/mc-sim'
import { Effect, Ref, Result, Schema } from 'effect'
import { makeInMemoryWorld } from '../src/domain/in-memory-world.js'
import { ExperienceOrbVitalsOwnerSnapshotSchema } from '../src/domain/entities/xp-orb.js'
import type { MobBehaviour } from '../src/domain/entities/mob-frame.js'
import { makeHeadlessRuntime } from '../src/headless/runtime.js'
import { GAMEPLAY_END_DRAGON_OWNER_ID, GAMEPLAY_ENTITIES_OWNER_ID, GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID, GAMEPLAY_VITALS_OWNER_ID } from '../src/stages/gameplay-owner-registrations.js'
import { getGoalProgressView, GoalProgressViewSchema } from '../src/stages/goal-observation.js'
import { makeGoalProgressStage } from '../src/stages/goal-progress-stage.js'
import { drainItemUseResults, requestFoodUse } from '../src/stages/registration-core.js'
import { FrameServicesLayer } from './support/frame-services.js'
import { emptySlots } from './support/inventory-service-double.js'

const idle = { movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false }

describe('goal progress stage', () => {
  it.effect('retains a completed inventory stage after the items leave storage', () => Effect.gen(function* () {
    const slots = [...emptySlots()]
    slots[0] = Result.getOrThrow(itemStack('oak_log', StackCount(3)))
    const world = yield* makeInMemoryWorld<MobBehaviour>({ inventory: slots })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    expect((yield* getGoalProgressView(runtime.state, 'goal.1')).completed).toEqual([])
    for (const invalid of ['goal.unknown', 'constructor', '__proto__', 'toString', 'hasOwnProperty', null]) {
      const result = yield* Effect.result(getGoalProgressView(runtime.state, invalid))
      expect(Result.isFailure(result)).toBe(true)
      if (Result.isFailure(result)) expect(result.failure).toBeInstanceOf(Schema.SchemaError)
    }
    yield* runtime.tick(idle)
    const observed = yield* getGoalProgressView(runtime.state, 'goal.1')
    expect(observed.completed).toContain('logs')
    expect(Result.isSuccess(Schema.decodeUnknownResult(GoalProgressViewSchema)(observed))).toBe(true)
    const snapshot = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    yield* runtime.coordinator.commit({ expectedRevision: snapshot.revision, expectedDimensions: [], changes: [{
      ownerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      state: { ...snapshot.state, inventory: { ...snapshot.state.inventory, slots: emptySlots() } },
    }] })
    yield* runtime.tick(idle)
    expect((yield* getGoalProgressView(runtime.state, 'goal.1')).completed).toContain('logs')
    expect(Result.isFailure(yield* Effect.result(getGoalProgressView(runtime.state, null)))).toBe(true)
  }))

  it.effect('retains an observed food event after the host drains results', () => Effect.gen(function* () {
    const slots = [...emptySlots()]
    slots[0] = Result.getOrThrow(itemStack('cooked_beef', StackCount(1)))
    const world = yield* makeInMemoryWorld<MobBehaviour>({ inventory: slots })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    const snapshot = yield* runtime.coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema)
    const vitals = { ...snapshot.state.vitals, hungerPoints: HungerPoints(10) }
    yield* runtime.coordinator.commit({ expectedRevision: snapshot.revision, expectedDimensions: [], changes: [
      { ownerId: GAMEPLAY_VITALS_OWNER_ID, state: { ...snapshot.state, vitals } },
    ] })
    yield* requestFoodUse(runtime.state, 'goal-eat-meat', 'cooked_beef', vitals, { _tag: 'Inventory', slotIndex: 0 })
    yield* runtime.tick(idle)
    expect(yield* drainItemUseResults(runtime.state)).toMatchObject([{ action: 'EatFood', success: true }])
    expect((yield* getGoalProgressView(runtime.state, 'goal.3')).completed).toContain('eat-meat')
    yield* runtime.tick(idle)
    expect(yield* drainItemUseResults(runtime.state)).toEqual([])
    expect((yield* getGoalProgressView(runtime.state, 'goal.3')).completed).toContain('eat-meat')
  }))

  it.effect('completes the open-crafting-table stage when a crafting table is used', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({})
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    yield* runtime.tick(idle)
    expect((yield* getGoalProgressView(runtime.state, 'goal.1')).completed).not.toContain('open-crafting-table')
    yield* Ref.set(runtime.state.blockUseResults, [{
      requestId: 'goal-open-table',
      success: true,
      outcome: { _tag: 'OpenCraftingTable' as const, position: blockPosition(BlockAxis(0), BlockAxis(64), BlockAxis(0)) },
    }])
    yield* runtime.tick(idle)
    expect((yield* getGoalProgressView(runtime.state, 'goal.1')).completed).toContain('open-crafting-table')
  }))

  it.effect('records a failed encounter owner read without losing inventory progress', () => Effect.gen(function* () {
    const slots = [...emptySlots()]
    slots[0] = Result.getOrThrow(itemStack('oak_log', StackCount(2)))
    slots[1] = Result.getOrThrow(itemStack('oak_log', StackCount(1)))
    const world = yield* makeInMemoryWorld<MobBehaviour>({ inventory: slots })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    const snapshot: WorldCommitCoordinatorApi['snapshot'] = (owner, schema) => owner === GAMEPLAY_END_DRAGON_OWNER_ID
      ? Effect.fail(new ReplicatedOwnerUnknown({ ownerId: owner }))
      : runtime.coordinator.snapshot(owner, schema)
    const stage = makeGoalProgressStage({
      state: runtime.state, store: world.chunkStore, roster: world.entities, time: world.time, options: {}, vehicles: undefined, blockStateWorld: undefined,
      commit: { coordinator: { ...runtime.coordinator, snapshot }, playerOwnerId: GAMEPLAY_PLAYER_OWNER_ID, playerStorageOwnerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID },
    })
    yield* stage.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))
    expect((yield* getGoalProgressView(runtime.state, 'goal.1')).completed).toContain('logs')
    expect(yield* Ref.get(runtime.state.operationFailures)).toContainEqual(expect.objectContaining({ operation: 'OwnerSnapshot', requestId: 'goal-progress-dragon' }))
  }))

  it.effect('records a failed player or entity owner read instead of observing the surroundings', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>()
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    for (const failing of [GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_ENTITIES_OWNER_ID]) {
      const snapshot: WorldCommitCoordinatorApi['snapshot'] = (owner, schema) => owner === failing
        ? Effect.fail(new ReplicatedOwnerUnknown({ ownerId: owner }))
        : runtime.coordinator.snapshot(owner, schema)
      const stage = makeGoalProgressStage({
        state: runtime.state, store: world.chunkStore, roster: world.entities, time: world.time, options: {}, vehicles: undefined, blockStateWorld: undefined,
        commit: { coordinator: { ...runtime.coordinator, snapshot }, playerOwnerId: GAMEPLAY_PLAYER_OWNER_ID, playerStorageOwnerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID, entitiesOwnerId: GAMEPLAY_ENTITIES_OWNER_ID },
      })
      yield* stage.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))
    }
    const failures = yield* Ref.get(runtime.state.operationFailures)
    expect(failures).toContainEqual(expect.objectContaining({ operation: 'OwnerSnapshot', requestId: 'goal-progress-player' }))
    expect(failures).toContainEqual(expect.objectContaining({ operation: 'OwnerSnapshot', requestId: 'goal-progress-animals' }))
  }))

  it.effect('observes destroyed crystals and dragon defeat from the encounter owner', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>()
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    const id = EntityId('crystal')
    expect(yield* runtime.state.enderDragonEncounter.registerEndCrystals([{ id, position: { dimension: 'end', x: 0, y: 70, z: 0 }, caged: false }])).toEqual({ _tag: 'Applied' })
    expect(yield* runtime.state.enderDragonEncounter.destroyEndCrystal(id)).toEqual({ _tag: 'Applied' })
    yield* runtime.state.enderDragonEncounter.damageByPlayer(200)
    yield* runtime.tick(idle)
    expect((yield* getGoalProgressView(runtime.state, 'goal.11')).completed).toEqual(expect.arrayContaining(['destroy-crystal', 'defeat-dragon']))
  }))
})
