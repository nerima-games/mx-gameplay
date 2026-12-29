import { describe, expect, it } from '@effect/vitest'
import {
  DeltaTimeSecs,
  EntityHealthPoints,
  EntitySerial,
  PositionAxis,
  SimulationTickSchema,
  WorldRevisionSchema,
  AIR_BLOCK_ID,
  StackCount,
  enchantmentsComponent,
  itemComponents,
  position,
} from '@nerima-games/mc-kernel'
import {
  DomainEventBus,
  DamageAmount,
  EntityId,
  PlayerServiceSnapshotSchema,
  PlayerStorageSnapshotSchema,
  TNT_REPLICATED_OWNER_ID,
  TntServiceSnapshotSchema,
  TimeService,
  WorldCommitCoordinator,
  makeReplicatedOwnerId,
  type ReplicatedOwnerUnknown,
  type ReplicatedSnapshot,
  durability,
  emptyPlayerStorage,
  equipmentItem,
  itemStack,
  makeTimeService,
  planExplosion,
  withInventory,
  type DomainEventBusApi,
  type ReplicatedOwnerId,
  type WorldCommitCoordinatorApi,
} from '@nerima-games/mc-sim'
import { ChunkStore } from '@nerima-games/mc-worldgen'
import { Effect, Layer, Ref, Result, Schema, Stream } from 'effect'
import {
  drawRolls,
  rollAt,
} from '../src/domain/frame-rolls.js'
import { SPAWN_SEARCH_ROLLS } from '../src/domain/entities/mob-spawn-search.js'
import {
  ExperienceOrbOwnerSnapshotSchema,
  ExperienceOrbVitalsOwnerSnapshotSchema,
} from '../src/domain/entities/xp-orb.js'
import { DroppedItemOwnerSnapshotSchema } from '../src/domain/entities/dropped-item.js'
import {
  CREEPER_KIND,
  hostileMobSnapshot,
} from '../src/domain/entities/mob-frame.js'
import { ZOMBIE_KIND } from '../src/domain/mob/hostile-combat.js'
import { TNT_EXPLOSION_POWER } from '../src/domain/mob/explosion.js'
import { prepareArmorHit } from '../src/domain/combat/armor.js'
import { MOB_DROP_TABLES } from '../src/domain/mob/mob-drop.js'
import { type MobBehaviour } from '../src/domain/entities/mob-frame.js'
import { SkyLightLevel } from '../src/domain/mob/hostile-spawn.js'
import {
  applyStatusEffect,
  emptyStatusEffectState,
  statusEffectModifiers,
  StatusEffectStateSchema,
  type StatusEffectState,
} from '../src/domain/status-effect.js'
import { makeGameplayStagesWithState } from '../src/stages/gameplay-stage-composition.js'
import { GAMEPLAY_STAGE_IDS } from '../src/stages/stage-ids.js'
import {
  GAMEPLAY_ENTITIES_OWNER_ID,
  GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
  GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID,
  GAMEPLAY_PLAYER_OWNER_ID,
  GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
  GAMEPLAY_STATUS_EFFECTS_OWNER_ID,
  GAMEPLAY_VITALS_OWNER_ID,
  GameplayEntityRosterSchema,
} from '../src/stages/gameplay-owner-registrations.js'
import {
  makeGameplayFrameStateForOwner,
  drainPlayerDeathDrops,
  drainDroppedItemMergeEvents,
  drainDroppedItemPickupExecutions,
  drainExperienceOrbAbsorptionExecutions,
  requestDroppedItemPickup,
  requestMobSpawn,
  requestExperienceOrbAbsorption,
  gameplayStages,
} from '../src/stages/registration.js'
import { drainGameplayUnsupportedOperations, entityManagerTag, type GameplayStageCommitServices } from '../src/stages/registration-core.js'
import { emptyWorldStoreLayer, STONE, world } from './support/chunk-store-double.js'
import { emptyRosterLayer } from './support/entity-manager-double.js'
import { emptyInventoryLayer } from './support/inventory-service-double.js'
import {
  gameplayCommitServicesLayer,
  makeTransactionalChunkStoreDouble,
} from './support/transactional-stage-doubles.js'
import { runFrame } from './support/frame-runner.js'
import { expectTenTickPickupDelay } from './support/pickup-delay.js'

const eventBus: DomainEventBusApi = {
  publish: () => Effect.void,
  events: Stream.empty,
}

const productionWorld = Layer.provideMerge(
  gameplayCommitServicesLayer,
  Layer.mergeAll(
    emptyWorldStoreLayer,
    emptyRosterLayer,
    Layer.effect(TimeService, makeTimeService()),
    emptyInventoryLayer,
    Layer.succeed(DomainEventBus, eventBus),
  ),
)

const productionWorldWithStore = <E>(storeLayer: Layer.Layer<ChunkStore, E>) => Layer.provideMerge(
  gameplayCommitServicesLayer,
  Layer.mergeAll(
    storeLayer,
    emptyRosterLayer,
    Layer.effect(TimeService, makeTimeService()),
    emptyInventoryLayer,
    Layer.succeed(DomainEventBus, eventBus),
  ),
)

const productionTntWorld = productionWorldWithStore(Layer.effect(
  ChunkStore,
  Effect.map(
    makeTransactionalChunkStoreDouble(world([]), ['0,0']),
    (store) => store.api,
  ),
))

const enchantedHelmetStorage = (
  enchantmentId: 'minecraft:unbreaking' | 'minecraft:thorns',
  currentDurability = 100,
) => {
  const enchantments = enchantmentId === 'minecraft:unbreaking'
    ? Result.getOrThrow(enchantmentsComponent({ 'minecraft:unbreaking': 1 }))
    : Result.getOrThrow(enchantmentsComponent({ 'minecraft:thorns': 1 }))
  const components = Result.getOrThrow(itemComponents('iron_helmet', { enchantments }))
  const helmet = Result.getOrThrow(equipmentItem(
    Result.getOrThrow(itemStack('iron_helmet', StackCount(1), { components })),
    Result.getOrThrow(durability(currentDurability, 165)),
  ))
  const storage = emptyPlayerStorage()
  return {
    ...storage,
    equipment: {
      ...storage.equipment,
      slots: { ...storage.equipment.slots, head: helmet },
    },
  }
}

const vanishingCurseStorage = () => {
  const curse = Result.getOrThrow(enchantmentsComponent({ 'minecraft:vanishing_curse': 1 }))
  const components = Result.getOrThrow(itemComponents('iron_helmet', { enchantments: curse }))
  const helmet = Result.getOrThrow(equipmentItem(
    Result.getOrThrow(itemStack('iron_helmet', StackCount(1), { components })),
    Result.getOrThrow(durability(165, 165)),
  ))
  const bread = Result.getOrThrow(itemStack('bread', StackCount(2)))
  const mending = Result.getOrThrow(enchantmentsComponent({ 'minecraft:mending': 1 }))
  const pickaxeComponents = Result.getOrThrow(itemComponents('diamond_pickaxe', { enchantments: mending }))
  const pickaxe = Result.getOrThrow(itemStack('diamond_pickaxe', StackCount(1), { components: pickaxeComponents }))
  const emptyStorage = emptyPlayerStorage()
  const storage = Result.getOrThrow(withInventory(emptyStorage, {
    slots: [bread, pickaxe, ...emptyStorage.inventory.slots.slice(2)],
  }))
  return {
    ...storage,
    equipment: {
      ...storage.equipment,
      slots: { ...storage.equipment.slots, head: helmet },
    },
  }
}

// prepareHostileAttack fails with the string 'invalid-damage-state' for a damage-immunity tick in the future.
const hostileDamageExecutionFailure = {
  _tag: 'Failed',
  operation: 'EntityExecution',
  subject: 'Entities',
  error: { _tag: 'EntitiesStageExecutionFailure', failureTag: 'string' },
}

const outOfRangeEnchantmentStorage = () => {
  const storage = emptyPlayerStorage()
  const enchantments = Result.getOrThrow(enchantmentsComponent({ 'minecraft:sharpness': 6 }))
  const components = Result.getOrThrow(itemComponents('diamond_sword', { enchantments }))
  const sword = Result.getOrThrow(itemStack('diamond_sword', StackCount(1), { components }))
  return Result.getOrThrow(withInventory(storage, {
    slots: [sword, ...storage.inventory.slots.slice(1)],
  }))
}

const vanishingOnlyStorage = () => {
  const enchantments = Result.getOrThrow(enchantmentsComponent({ 'minecraft:vanishing_curse': 1 }))
  const components = Result.getOrThrow(itemComponents('diamond_pickaxe', { enchantments }))
  const pickaxe = Result.getOrThrow(itemStack('diamond_pickaxe', StackCount(1), { components }))
  const storage = emptyPlayerStorage()
  return Result.getOrThrow(withInventory(storage, {
    slots: [pickaxe, ...storage.inventory.slots.slice(1)],
  }))
}

const zombieRoster = (health: number) => Schema.decodeUnknownSync(GameplayEntityRosterSchema)({
  entities: [{
    id: EntityId('test:thorns-target'),
    kind: ZOMBIE_KIND,
    feetPosition: position(PositionAxis(1), PositionAxis(64), PositionAxis(0)),
    healthPoints: EntityHealthPoints(health),
    behaviour: hostileMobSnapshot(undefined),
    dimension: 'overworld',
  }],
  nextSerial: EntitySerial(1),
})

const makeProductionScenario = (options: Readonly<{
  storage: ReturnType<typeof emptyPlayerStorage>
  statusEffects: StatusEffectState
  zombieHealth: number
  mobRoster?: Schema.Schema.Type<typeof GameplayEntityRosterSchema>
  tnt?: Schema.Schema.Type<typeof TntServiceSnapshotSchema>
  wrapCoordinator?: (coordinator: WorldCommitCoordinatorApi) => WorldCommitCoordinatorApi
}>) => Effect.gen(function* () {
  const coordinator = yield* WorldCommitCoordinator
  const state = yield* makeGameplayFrameStateForOwner({
    coordinator,
    vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID,
  })
  const storageSnapshot = yield* coordinator.snapshot(
    GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
    PlayerStorageSnapshotSchema,
  )
  const playerSnapshot = yield* coordinator.snapshot(
    GAMEPLAY_PLAYER_OWNER_ID,
    PlayerServiceSnapshotSchema,
  )
  const player = Schema.decodeUnknownSync(PlayerServiceSnapshotSchema)({
    ...playerSnapshot.state,
    pose: {
      ...playerSnapshot.state.pose,
      feetPosition: {
        ...playerSnapshot.state.pose.feetPosition,
        ...position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      },
    },
  })
  const roster = options.mobRoster ?? zombieRoster(options.zombieHealth)
  yield* coordinator.commit({
    expectedRevision: storageSnapshot.revision,
    expectedDimensions: [],
    changes: [
      { ownerId: GAMEPLAY_PLAYER_OWNER_ID, state: player },
      { ownerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID, state: options.storage },
      { ownerId: GAMEPLAY_ENTITIES_OWNER_ID, state: roster },
      { ownerId: GAMEPLAY_STATUS_EFFECTS_OWNER_ID, state: options.statusEffects },
      ...(options.tnt === undefined ? [] : [{ ownerId: TNT_REPLICATED_OWNER_ID, state: options.tnt }]),
    ],
  })
  const stages = yield* makeGameplayStagesWithState(state).pipe(
    Effect.provideService(WorldCommitCoordinator, options.wrapCoordinator?.(coordinator) ?? coordinator),
  )
  return { coordinator, stages, state }
})

const withSnapshotRevision = (
  coordinator: WorldCommitCoordinatorApi,
  ownerId: ReplicatedOwnerId,
  skip = 0,
): WorldCommitCoordinatorApi => {
  let injected = false
  let remaining = skip
  const snapshot: WorldCommitCoordinatorApi['snapshot'] = <Codec extends Schema.Codec<any, any>>(
    requestedOwnerId: ReplicatedOwnerId,
    schema: Codec,
  ): Effect.Effect<
    ReplicatedSnapshot<Codec>,
    Schema.SchemaError | ReplicatedOwnerUnknown,
    Schema.Codec.DecodingServices<Codec>
  > => Effect.gen(function* () {
    const observed = yield* coordinator.snapshot(requestedOwnerId, schema)
    if (requestedOwnerId !== ownerId || injected) return observed
    if (remaining > 0) { remaining -= 1; return observed }
    injected = true
    const currentRevision = yield* coordinator.revision
    return {
      ...observed,
      revision: Schema.decodeUnknownSync(WorldRevisionSchema)(currentRevision + 1),
    }
  })
  return { ...coordinator, snapshot }
}

const withCommitConflict = (coordinator: WorldCommitCoordinatorApi): WorldCommitCoordinatorApi => {
  let interleaved = false
  const commit: WorldCommitCoordinatorApi['commit'] = (request) => Effect.gen(function* () {
    if (!interleaved && request.changes.some(({ ownerId }) => ownerId === GAMEPLAY_PLAYER_STORAGE_OWNER_ID)) {
      interleaved = true
      const statusEffects = yield* coordinator.snapshot(
        GAMEPLAY_STATUS_EFFECTS_OWNER_ID,
        StatusEffectStateSchema,
      )
      const updated = Result.getOrThrow(applyStatusEffect(statusEffects.state, {
        type: 'speed',
        durationSecs: 1,
      }))
      yield* coordinator.commit({
        expectedRevision: statusEffects.revision,
        expectedDimensions: [],
        changes: [{ ownerId: GAMEPLAY_STATUS_EFFECTS_OWNER_ID, state: updated.state }],
      })
    }
    return yield* coordinator.commit(request)
  })
  return { ...coordinator, commit }
}

const withSnapshotFailure = (
  coordinator: WorldCommitCoordinatorApi,
  ownerId: ReplicatedOwnerId,
): WorldCommitCoordinatorApi => {
  const unavailableOwnerId = makeReplicatedOwnerId('coverage:unavailable-snapshot-owner')
  const snapshot: WorldCommitCoordinatorApi['snapshot'] = <Codec extends Schema.Codec<any, any>>(
    requestedOwnerId: ReplicatedOwnerId,
    schema: Codec,
  ): Effect.Effect<
    ReplicatedSnapshot<Codec>,
    Schema.SchemaError | ReplicatedOwnerUnknown,
    Schema.Codec.DecodingServices<Codec>
  > => coordinator.snapshot(requestedOwnerId === ownerId ? unavailableOwnerId : requestedOwnerId, schema)
  return { ...coordinator, snapshot }
}

const makeDeadPlayerEntityScenario = (
  storage: ReturnType<typeof emptyPlayerStorage>,
  options: Readonly<{
    droppedItemsOwnerId?: ReplicatedOwnerId | null
    wrapCoordinator?: (coordinator: WorldCommitCoordinatorApi) => WorldCommitCoordinatorApi
  }> = {},
) => Effect.gen(function* () {
  const coordinator = yield* WorldCommitCoordinator
  const state = yield* makeGameplayFrameStateForOwner({ coordinator, vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID })
  const [storageSnapshot, vitalsSnapshot] = yield* Effect.all([
    coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema),
    coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema),
  ])
  yield* coordinator.commit({
    expectedRevision: storageSnapshot.revision,
    expectedDimensions: [],
    changes: [
      { ownerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID, state: storage },
      { ownerId: GAMEPLAY_VITALS_OWNER_ID, state: {
        vitals: { ...vitalsSnapshot.state.vitals, healthPoints: EntityHealthPoints(0) },
      } },
    ],
  })
  const store = yield* ChunkStore
  const roster = yield* entityManagerTag<MobBehaviour>()
  const time = yield* TimeService
  const commit: GameplayStageCommitServices = {
    coordinator: options.wrapCoordinator?.(coordinator) ?? coordinator,
    playerOwnerId: GAMEPLAY_PLAYER_OWNER_ID,
    playerStorageOwnerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
    vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID,
    entitiesOwnerId: GAMEPLAY_ENTITIES_OWNER_ID,
    ...(options.droppedItemsOwnerId === null
      ? {}
      : { droppedItemsOwnerId: options.droppedItemsOwnerId ?? GAMEPLAY_DROPPED_ITEMS_OWNER_ID }),
  }
  const stages = gameplayStages(
    state,
    store,
    roster,
    undefined,
    undefined,
    time,
    undefined,
    { mobSimulation: false },
    commit,
  )
    .filter(({ id }) => id === GAMEPLAY_STAGE_IDS.entities)
  return { coordinator, state, stages }
})

describe('full-composition enchantment coverage', () => {
  it.effect('reports committed player death drops once with their position and dimension', () =>
    Effect.gen(function* () {
      const { coordinator, stages, state } = yield* makeDeadPlayerEntityScenario(vanishingCurseStorage())
      const player = yield* coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
      const oldDrops = yield* coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema)
      const oldId = EntityId('existing-drop')
      yield* coordinator.commit({
        expectedRevision: oldDrops.revision,
        expectedDimensions: [],
        changes: [{ ownerId: GAMEPLAY_DROPPED_ITEMS_OWNER_ID, state: { items: [{
          id: oldId,
          feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
          behaviour: { _tag: 'DroppedItem', item: 'cobblestone', count: StackCount(1), durability: null },
        }] } }],
      })
      yield* runFrame(stages, DeltaTimeSecs(0.25))
      const events = yield* drainPlayerDeathDrops(state)
      expect(events).toHaveLength(1)
      expect(events[0]?.drops).toEqual(expect.arrayContaining([
        expect.objectContaining({ item: 'bread', count: 2 }),
        expect.objectContaining({ item: 'diamond_pickaxe', count: 1 }),
      ]))
      expect(events[0]?.drops).toHaveLength(2)
      expect(events[0]?.drops.map(({ id }) => id)).not.toContain(oldId)
      const committedDrops = yield* coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema)
      expect(events[0]).toStrictEqual({
        position: player.state.pose.feetPosition,
        dimension: player.state.pose.feetPosition.dimension,
        drops: committedDrops.state.items.filter(({ id }) => id !== oldId).map(({ id, feetPosition, behaviour }) => {
          const { _tag, ...stack } = behaviour
          return { id, at: feetPosition, ...stack }
        }),
      })
      yield* runFrame(stages, DeltaTimeSecs(0.25))
      expect(yield* drainPlayerDeathDrops(state)).toStrictEqual([])
    }).pipe(Effect.provide(Layer.orDie(productionWorld))),
  )

  it.effect('reports both death drops before their same-frame merge', () =>
    Effect.gen(function* () {
      const empty = emptyPlayerStorage()
      const bread = Result.getOrThrow(itemStack('bread', StackCount(2)))
      const storage = Result.getOrThrow(withInventory(empty, { slots: [bread, bread, ...empty.inventory.slots.slice(2)] }))
      const { coordinator, stages, state } = yield* makeDeadPlayerEntityScenario(storage)
      yield* runFrame(stages, DeltaTimeSecs(0.25))
      const events = yield* drainPlayerDeathDrops(state)
      const merges = yield* drainDroppedItemMergeEvents(state)
      const current = yield* coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema)
      expect(events[0]?.drops).toHaveLength(2)
      expect(merges).toHaveLength(1)
      expect(events[0]?.drops.map(({ id }) => id)).toEqual(expect.arrayContaining([merges[0]?.sourceId, merges[0]?.targetId]))
      expect(current.state.items).toHaveLength(1)
      expect(current.state.items[0]?.id).toBe(merges[0]?.targetId)
      expect(current.state.items[0]?.behaviour.count).toBe(4)
    }).pipe(Effect.provide(Layer.orDie(productionWorld))),
  )

  it.effect('reports an empty committed death drop', () =>
    Effect.gen(function* () {
      const empty = yield* makeDeadPlayerEntityScenario(vanishingOnlyStorage(), { droppedItemsOwnerId: null })
      yield* runFrame(empty.stages, DeltaTimeSecs(0.25))
      expect(yield* drainPlayerDeathDrops(empty.state)).toMatchObject([{ drops: [] }])
    }).pipe(Effect.provide(Layer.orDie(productionWorld))),
  )

  it.effect('does not report death drops when the commit fails', () =>
    Effect.gen(function* () {
      const { stages, state } = yield* makeDeadPlayerEntityScenario(vanishingCurseStorage(), {
        wrapCoordinator: withCommitConflict,
      })
      yield* runFrame(stages, DeltaTimeSecs(0.25))
      expect(yield* drainPlayerDeathDrops(state)).toStrictEqual([])
    }).pipe(Effect.provide(Layer.orDie(productionWorld))),
  )

  it.effect('drops a dead player inventory through Entities and removes Vanishing Curse gear', () =>
    Effect.gen(function* () {
      const { coordinator, stages, state } = yield* makeProductionScenario({
        storage: vanishingCurseStorage(),
        statusEffects: emptyStatusEffectState(),
        zombieHealth: 20,
      })
      const vitalsBefore = yield* coordinator.snapshot(
        GAMEPLAY_VITALS_OWNER_ID,
        ExperienceOrbVitalsOwnerSnapshotSchema,
      )
      yield* coordinator.commit({
        expectedRevision: vitalsBefore.revision,
        expectedDimensions: [],
        changes: [{
          ownerId: GAMEPLAY_VITALS_OWNER_ID,
          state: {
            vitals: {
              ...vitalsBefore.state.vitals,
              healthPoints: EntityHealthPoints(1),
            },
          },
        }],
      })

      const spawnTicks: Array<number> = []
      for (let frame = 0; frame < 2; frame += 1) {
        const tick = yield* Ref.get(state.tickCount)
        const countBefore = (yield* coordinator.snapshot(
          GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
          DroppedItemOwnerSnapshotSchema,
        )).state.items.length
        yield* runFrame(stages, DeltaTimeSecs(0.25))
        const countAfter = (yield* coordinator.snapshot(
          GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
          DroppedItemOwnerSnapshotSchema,
        )).state.items.length
        if (countBefore === 0 && countAfter > 0) spawnTicks.push(tick)
      }
      expect(spawnTicks).toHaveLength(1)

      const [vitalsAfter, storageAfter, droppedItems] = yield* Effect.all([
        coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema),
        coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema),
        coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema),
      ])
      expect(vitalsAfter.state.vitals.healthPoints).toBe(0)
      expect(storageAfter.state).toStrictEqual(emptyPlayerStorage())
      expect(droppedItems.state.items.map(({ behaviour }) => behaviour.item)).toContain('bread')
      expect(droppedItems.state.items.map(({ behaviour }) => behaviour.item)).toContain('diamond_pickaxe')
      expect(droppedItems.state.items.map(({ behaviour }) => behaviour.item)).not.toContain('iron_helmet')
      expect(droppedItems.state.items.filter(({ behaviour }) => behaviour.item === 'bread')).toHaveLength(1)
      expect(droppedItems.state.items.find(({ behaviour }) => behaviour.item === 'diamond_pickaxe')?.behaviour.enchantments)
        .toStrictEqual([{ id: 'mending', level: 1 }])
      yield* expectTenTickPickupDelay(droppedItems.state, spawnTicks[0] ?? -1, droppedItems.state.items.length, 'overworld')
    }).pipe(Effect.provide(Layer.orDie(productionWorld))),
  )

  it.effect('records invalid death-drop enchantment data and preserves the player storage', () =>
    Effect.gen(function* () {
      const { coordinator, stages, state } = yield* makeProductionScenario({
        storage: outOfRangeEnchantmentStorage(),
        statusEffects: emptyStatusEffectState(),
        zombieHealth: 20,
      })
      const vitalsBefore = yield* coordinator.snapshot(
        GAMEPLAY_VITALS_OWNER_ID,
        ExperienceOrbVitalsOwnerSnapshotSchema,
      )
      yield* coordinator.commit({
        expectedRevision: vitalsBefore.revision,
        expectedDimensions: [],
        changes: [{
          ownerId: GAMEPLAY_VITALS_OWNER_ID,
          state: {
            vitals: {
              ...vitalsBefore.state.vitals,
              healthPoints: EntityHealthPoints(0),
            },
          },
        }],
      })

      yield* runFrame(stages.filter(({ id }) => id === GAMEPLAY_STAGE_IDS.entities), DeltaTimeSecs(0.25))

      const [storage, failures] = yield* Effect.all([
        coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema),
        Ref.get(state.operationFailures),
      ])
      expect(storage.state).toStrictEqual(outOfRangeEnchantmentStorage())
      // Sharpness 6 is above the level-5 maximum, so the death-drop enchantment decode fails.
      expect(failures).toContainEqual({
        _tag: 'Failed',
        operation: 'EntityExecution',
        subject: 'Entities',
        error: { _tag: 'EntitiesStageExecutionFailure', failureTag: 'SchemaError' },
      })
    }).pipe(Effect.provide(Layer.orDie(productionWorld))),
  )

  it.effect('records a death-drop owner snapshot failure and leaves storage intact', () =>
    Effect.gen(function* () {
      const storage = vanishingCurseStorage()
      const { coordinator, stages, state } = yield* makeDeadPlayerEntityScenario(storage, {
        wrapCoordinator: (current) => withSnapshotFailure(current, GAMEPLAY_VITALS_OWNER_ID),
      })

      yield* runFrame(stages, DeltaTimeSecs(0.25))

      const [storageAfter, failures] = yield* Effect.all([
        coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema),
        Ref.get(state.operationFailures),
      ])
      expect(storageAfter.state).toStrictEqual(storage)
      expect(failures).toContainEqual(expect.objectContaining({
        _tag: 'Failed',
        operation: 'OwnerSnapshot',
        subject: 'Player',
        requestId: 'player-death-drops',
      }))
    }).pipe(Effect.provide(Layer.orDie(productionWorld))),
  )

  it.effect('records a death-drop revision conflict when the vitals snapshot is stale', () =>
    Effect.gen(function* () {
      const storage = vanishingCurseStorage()
      const { coordinator, stages, state } = yield* makeDeadPlayerEntityScenario(storage, {
        wrapCoordinator: (current) => withSnapshotRevision(current, GAMEPLAY_VITALS_OWNER_ID),
      })

      yield* runFrame(stages, DeltaTimeSecs(0.25))

      const [storageAfter, failures] = yield* Effect.all([
        coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema),
        Ref.get(state.operationFailures),
      ])
      expect(storageAfter.state).toStrictEqual(storage)
      expect(failures).toContainEqual(expect.objectContaining({
        _tag: 'Failed',
        operation: 'OwnerSnapshot',
        subject: 'Player',
        requestId: 'player-death-drops',
        error: expect.objectContaining({ _tag: 'WorldRevisionConflict' }),
      }))
    }).pipe(Effect.provide(Layer.orDie(productionWorld))),
  )

  it.effect('records a death-drop revision conflict when the storage snapshot is stale', () =>
    Effect.gen(function* () {
      const storage = vanishingCurseStorage()
      const { coordinator, stages, state } = yield* makeDeadPlayerEntityScenario(storage, {
        wrapCoordinator: (current) => withSnapshotRevision(current, GAMEPLAY_PLAYER_STORAGE_OWNER_ID),
      })

      yield* runFrame(stages, DeltaTimeSecs(0.25))

      const [storageAfter, failures] = yield* Effect.all([
        coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema),
        Ref.get(state.operationFailures),
      ])
      expect(storageAfter.state).toStrictEqual(storage)
      expect(failures).toContainEqual(expect.objectContaining({
        _tag: 'Failed',
        operation: 'OwnerSnapshot',
        subject: 'Player',
        requestId: 'player-death-drops',
        error: expect.objectContaining({ _tag: 'WorldRevisionConflict' }),
      }))
    }).pipe(Effect.provide(Layer.orDie(productionWorld))),
  )

  it.effect('clears inventory when Vanishing Curse removes every death drop', () =>
    Effect.gen(function* () {
      const { coordinator, stages, state } = yield* makeDeadPlayerEntityScenario(vanishingOnlyStorage(), {
        droppedItemsOwnerId: null,
      })

      yield* runFrame(stages, DeltaTimeSecs(0.25))

      const [storageAfter, unsupported] = yield* Effect.all([
        coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema),
        drainGameplayUnsupportedOperations(state),
      ])
      expect(storageAfter.state).toStrictEqual(emptyPlayerStorage())
      expect(unsupported).toStrictEqual([])
    }).pipe(Effect.provide(Layer.orDie(productionWorld))),
  )

  it.effect('keeps storage and records unsupported when death drops have no registered owner', () =>
    Effect.gen(function* () {
      const storage = vanishingCurseStorage()
      const { coordinator, stages, state } = yield* makeDeadPlayerEntityScenario(storage, {
        droppedItemsOwnerId: null,
      })

      yield* runFrame(stages, DeltaTimeSecs(0.25))

      const [storageAfter, unsupported] = yield* Effect.all([
        coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema),
        drainGameplayUnsupportedOperations(state),
      ])
      expect(storageAfter.state).toStrictEqual(storage)
      expect(unsupported).toContainEqual(expect.objectContaining({
        _tag: 'Unsupported',
        action: 'MobSimulation',
        reason: 'OwnerRegistrationUnavailable',
      }))
    }).pipe(Effect.provide(Layer.orDie(productionWorld))),
  )

  it.effect('records a dropped-item owner snapshot failure and keeps storage intact', () =>
    Effect.gen(function* () {
      const storage = vanishingCurseStorage()
      const { coordinator, stages, state } = yield* makeDeadPlayerEntityScenario(storage, {
        droppedItemsOwnerId: makeReplicatedOwnerId('coverage:missing-dropped-owner'),
      })

      yield* runFrame(stages, DeltaTimeSecs(0.25))

      const [storageAfter, failures] = yield* Effect.all([
        coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema),
        Ref.get(state.operationFailures),
      ])
      expect(storageAfter.state).toStrictEqual(storage)
      expect(failures).toContainEqual(expect.objectContaining({
        _tag: 'Failed',
        operation: 'OwnerSnapshot',
        subject: 'DroppedItem',
        requestId: 'player-death-drops',
      }))
    }).pipe(Effect.provide(Layer.orDie(productionWorld))),
  )

  it.effect('records a dropped-item revision conflict and keeps storage intact', () =>
    Effect.gen(function* () {
      const storage = vanishingCurseStorage()
      const { coordinator, stages, state } = yield* makeDeadPlayerEntityScenario(storage, {
        wrapCoordinator: (current) => withSnapshotRevision(current, GAMEPLAY_DROPPED_ITEMS_OWNER_ID, 1),
      })

      yield* runFrame(stages, DeltaTimeSecs(0.25))

      const [storageAfter, failures] = yield* Effect.all([
        coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema),
        Ref.get(state.operationFailures),
      ])
      expect(storageAfter.state).toStrictEqual(storage)
      expect(failures).toContainEqual(expect.objectContaining({
        _tag: 'Failed',
        operation: 'OwnerSnapshot',
        subject: 'DroppedItem',
        requestId: 'player-death-drops',
        error: expect.objectContaining({ _tag: 'WorldRevisionConflict' }),
      }))
    }).pipe(Effect.provide(Layer.orDie(productionWorld))),
  )

  it.effect('records a death-drop commit conflict and retains player storage', () =>
    Effect.gen(function* () {
      const storage = vanishingCurseStorage()
      const { coordinator, stages, state } = yield* makeDeadPlayerEntityScenario(storage, {
        wrapCoordinator: withCommitConflict,
      })

      yield* runFrame(stages, DeltaTimeSecs(0.25))

      const [storageAfter, failures, statusEffects] = yield* Effect.all([
        coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema),
        Ref.get(state.operationFailures),
        coordinator.snapshot(GAMEPLAY_STATUS_EFFECTS_OWNER_ID, StatusEffectStateSchema),
      ])
      expect(storageAfter.state).toStrictEqual(storage)
      expect(failures).toContainEqual(expect.objectContaining({
        _tag: 'Failed',
        operation: 'WorldCommit',
        subject: 'Player',
        requestId: 'player-death-drops',
        error: expect.objectContaining({ _tag: 'WorldRevisionConflict' }),
      }))
      expect(statusEffects.state.effects).toContainEqual(expect.objectContaining({ type: 'speed' }))
    }).pipe(Effect.provide(Layer.orDie(productionWorld))),
  )

  it.effect('applies mob-contact damage through active Fire Resistance and Unbreaking armor', () =>
    Effect.gen(function* () {
      const status = Result.getOrThrow(applyStatusEffect(emptyStatusEffectState(), {
        type: 'fire_resistance',
        durationSecs: 20,
      })).state
      const { coordinator, stages, state } = yield* makeProductionScenario({
        storage: enchantedHelmetStorage('minecraft:unbreaking'),
        statusEffects: status,
        zombieHealth: 20,
      })
      const seed = 61
      const armorRollWithoutSpawnSearch = Result.getOrThrow(
        Result.flatMap(drawRolls(seed, 1), (batch) => rollAt(batch, 0)),
      )
      const armorRollAfterInitialPassiveSearch = Result.getOrThrow(
        Result.flatMap(drawRolls(seed, SPAWN_SEARCH_ROLLS + 1), (batch) => rollAt(batch, SPAWN_SEARCH_ROLLS)),
      )
      // Unbreaking I preserves armor on 20% of rolls: 0.4 * 1 / (1 + 1).
      // The frame either performs no search (night) or consumes 65 passive
      // search rolls (day) before this single armor wear roll.
      expect(SPAWN_SEARCH_ROLLS).toBe(65)
      expect(armorRollWithoutSpawnSearch).toBeCloseTo(0.00047740805916367474, 14)
      expect(armorRollAfterInitialPassiveSearch).toBeCloseTo(0.13257778348986887, 14)
      expect(armorRollWithoutSpawnSearch).toBeLessThan(0.2)
      expect(armorRollAfterInitialPassiveSearch).toBeLessThan(0.2)
      yield* Ref.set(state.rollSeed, seed)
      const before = yield* coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema)

      yield* runFrame(stages, DeltaTimeSecs(0.25))

      const [after, storage, damages, modifiers] = yield* Effect.all([
        coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema),
        coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema),
        Ref.get(state.playerDamages),
        Ref.get(state.playerStatusEffectModifiers),
      ])
      expect(modifiers.fireResistance).toBe(true)
      expect(damages).toContainEqual(expect.objectContaining({
        _tag: 'HostileContact',
        damage: expect.objectContaining({ cause: 'mob' }),
      }))
      expect(after.state.vitals.healthPoints).toBeLessThan(before.state.vitals.healthPoints)
      expect(storage.state.equipment.slots.head?.durability?.current).toBe(100)
    }).pipe(Effect.provide(Layer.orDie(productionWorld))),
  )

  it.effect('does not commit mob contact when its status snapshot is stale', () =>
    Effect.gen(function* () {
      const absorption = Result.getOrThrow(applyStatusEffect(emptyStatusEffectState(), {
        type: 'absorption', durationSecs: 20,
      })).state
      const { coordinator, stages, state } = yield* makeProductionScenario({
        storage: emptyPlayerStorage(), statusEffects: absorption, zombieHealth: 20,
        wrapCoordinator: (current) => withSnapshotRevision(current, GAMEPLAY_STATUS_EFFECTS_OWNER_ID),
      })
      const entities = stages.filter(({ id }) => id === GAMEPLAY_STAGE_IDS.entities)
      yield* runFrame(entities, DeltaTimeSecs(0.25))
      expect((yield* coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema)).state.vitals.healthPoints).toBe(20)
      expect((yield* coordinator.snapshot(GAMEPLAY_STATUS_EFFECTS_OWNER_ID, StatusEffectStateSchema)).state.absorptionHealthPoints).toBe(4)
      expect(yield* Ref.get(state.operationFailures)).toContainEqual(expect.objectContaining({
        error: expect.objectContaining({ _tag: 'EntitiesStageExecutionFailure', failureTag: 'WorldRevisionConflict' }),
      }))
    }).pipe(Effect.provide(Layer.orDie(productionWorld))),
  )

  it.effect('consumes absorption after armor and Resistance during mob contact', () =>
    Effect.gen(function* () {
      const absorption = Result.getOrThrow(applyStatusEffect(emptyStatusEffectState(), {
        type: 'absorption', durationSecs: 20,
      })).state
      const status = Result.getOrThrow(applyStatusEffect(absorption, {
        type: 'resistance', durationSecs: 20,
      })).state
      const { coordinator, stages, state } = yield* makeProductionScenario({
        storage: enchantedHelmetStorage('minecraft:unbreaking'),
        statusEffects: status,
        zombieHealth: 20,
      })
      yield* runFrame(stages, DeltaTimeSecs(0.25))
      const [vitals, effects, damages] = yield* Effect.all([
        coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema),
        coordinator.snapshot(GAMEPLAY_STATUS_EFFECTS_OWNER_ID, StatusEffectStateSchema),
        Ref.get(state.playerDamages),
      ])
      const hit = damages.find((event) => event._tag === 'HostileContact')
      if (hit === undefined) throw new Error('mob contact was not emitted')
      expect(hit.damage.amount).toBeCloseTo(2.352)
      expect(vitals.state.vitals.healthPoints).toBe(20)
      expect(effects.state.absorptionHealthPoints).toBeCloseTo(1.648)
    }).pipe(Effect.provide(Layer.orDie(productionWorld))),
  )

  it.effect('applies Resistance V before mob-contact damage reaches player vitals', () =>
    Effect.gen(function* () {
      const resistance = Result.getOrThrow(applyStatusEffect(emptyStatusEffectState(), {
        type: 'resistance',
        durationSecs: 20,
        amplifier: 4,
      })).state
      const { coordinator, stages, state } = yield* makeProductionScenario({
        storage: enchantedHelmetStorage('minecraft:unbreaking'),
        statusEffects: resistance,
        zombieHealth: 20,
      })
      const before = yield* coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema)

      yield* runFrame(stages, DeltaTimeSecs(0.25))

      const [after, storage, modifiers, cooldowns] = yield* Effect.all([
        coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema),
        coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema),
        Ref.get(state.playerStatusEffectModifiers),
        Ref.get(state.hostileContactCooldowns),
      ])
      expect(modifiers.damageTakenMultiplier).toBe(0)
      expect(cooldowns.has(EntityId('test:thorns-target'))).toBe(true)
      expect(after.state.vitals.healthPoints).toBe(before.state.vitals.healthPoints)
      expect(after.state.vitals.lastDamageCause).toBe(before.state.vitals.lastDamageCause)
      expect(storage.state.equipment.slots.head?.durability?.current).toBe(100)
    }).pipe(Effect.provide(Layer.orDie(productionWorld))),
  )

  it.effect('does not commit a TNT blast when its status snapshot is stale', () =>
    Effect.gen(function* () {
      const absorption = Result.getOrThrow(applyStatusEffect(emptyStatusEffectState(), {
        type: 'absorption', durationSecs: 20,
      })).state
      const tnt = Schema.decodeUnknownSync(TntServiceSnapshotSchema)({
        tnts: [{
          id: EntityId('test:stale-tnt'), dimension: 'overworld',
          center: { x: 0, y: 64, z: 0 }, state: { kind: 'primed', remainingFuseSecs: 0.05 },
        }],
      })
      const { coordinator, stages, state } = yield* makeProductionScenario({
        storage: emptyPlayerStorage(), statusEffects: absorption, zombieHealth: 20, tnt,
        wrapCoordinator: (current) => withSnapshotRevision(current, GAMEPLAY_STATUS_EFFECTS_OWNER_ID),
      })
      yield* runFrame(stages.filter(({ id }) => id === GAMEPLAY_STAGE_IDS.entities), DeltaTimeSecs(0.25))
      expect((yield* coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema)).state.vitals.healthPoints).toBe(20)
      expect((yield* coordinator.snapshot(GAMEPLAY_STATUS_EFFECTS_OWNER_ID, StatusEffectStateSchema)).state.absorptionHealthPoints).toBe(4)
      expect((yield* coordinator.snapshot(TNT_REPLICATED_OWNER_ID, TntServiceSnapshotSchema)).state.tnts[0]?.state.kind).toBe('primed')
      expect(yield* Ref.get(state.operationFailures)).toContainEqual(expect.objectContaining({
        error: expect.objectContaining({ _tag: 'EntitiesStageExecutionFailure', failureTag: 'WorldRevisionConflict' }),
      }))
    }).pipe(Effect.provide(Layer.orDie(productionTntWorld))),
  )

  it.effect('consumes absorption when TNT detonates', () =>
    Effect.gen(function* () {
      const storage = enchantedHelmetStorage('minecraft:unbreaking')
      const absorption = Result.getOrThrow(applyStatusEffect(emptyStatusEffectState(), {
        type: 'absorption', durationSecs: 20, amplifier: 50,
      })).state
      const status = Result.getOrThrow(applyStatusEffect(absorption, { type: 'resistance', durationSecs: 20 })).state
      const tnt = Schema.decodeUnknownSync(TntServiceSnapshotSchema)({
        tnts: [{
          id: EntityId('test:absorbed-tnt'), dimension: 'overworld',
          center: { x: 0, y: 64, z: 0 }, state: { kind: 'primed', remainingFuseSecs: 0.05 },
        }],
      })
      const { coordinator, stages, state } = yield* makeProductionScenario({
        storage, statusEffects: status, zombieHealth: 20, tnt,
      })
      yield* runFrame(stages, DeltaTimeSecs(0.25))
      const [vitals, effects, damages] = yield* Effect.all([
        coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema),
        coordinator.snapshot(GAMEPLAY_STATUS_EFFECTS_OWNER_ID, StatusEffectStateSchema),
        Ref.get(state.playerDamages),
      ])
      const modifiers = statusEffectModifiers(status)
      // Same blast plan the TNT service makes: player and TNT at (0, 64, 0) in an
      // all-air world, so exposure is 1 and the raw damage is
      // (0.775 ** 2 + 0.775) / 2 * 7 * 4 + 1 = 20.25875.
      const blastPlan = Result.getOrThrow(planExplosion({
        center: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
        radius: TNT_EXPLOSION_POWER,
        seed: 0,
        blocks: () => ({ resistance: 0, destructible: true }),
        entities: [{
          id: EntityId('test:absorbed-tnt-player'),
          feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
        }],
      }))
      const preMitigation = blastPlan.entityEffects
        .find(({ id }) => id === EntityId('test:absorbed-tnt-player'))?.damage
      if (preMitigation === undefined) throw new Error('the TNT blast did not expose the player')
      // Iron helmet: 2 armor points and 0 toughness give 1 - 0.4 / 25 = 0.984;
      // Resistance I gives 0.8.
      const expectedDamage = Result.getOrThrow(prepareArmorHit(
        storage.equipment,
        { amount: preMitigation, cause: 'explosion' },
        modifiers.damageTakenMultiplier,
      )).damage.amount
      expect(preMitigation).toBeCloseTo(20.25875)
      expect(expectedDamage).toBeCloseTo(15.947688)
      const explosion = damages.find((event) => event._tag === 'Explosion')
      expect(explosion?.damage.amount).toBeCloseTo(expectedDamage)
      expect(vitals.state.vitals.healthPoints).toBe(20)
      expect(effects.state.absorptionHealthPoints).toBeCloseTo(modifiers.absorptionHealthPoints - expectedDamage)
    }).pipe(Effect.provide(Layer.orDie(productionTntWorld))),
  )

  it.effect('suppresses TNT blast damage and emits no Explosion event at Resistance V in the production entity stage', () =>
    Effect.gen(function* () {
      const resistance = Result.getOrThrow(applyStatusEffect(emptyStatusEffectState(), {
        type: 'resistance',
        durationSecs: 20,
        amplifier: 4,
      })).state
      const tnt = Schema.decodeUnknownSync(TntServiceSnapshotSchema)({
        tnts: [{
          id: EntityId('test:resisted-tnt'),
          dimension: 'overworld',
          center: { x: 0, y: 64, z: 0 },
          state: { kind: 'primed', remainingFuseSecs: 0.05 },
        }],
      })
      const { coordinator, stages, state } = yield* makeProductionScenario({
        storage: emptyPlayerStorage(),
        statusEffects: resistance,
        zombieHealth: 20,
        tnt,
      })
      const before = yield* coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema)

      yield* runFrame(stages, DeltaTimeSecs(0.25))

      const [after, tntAfter, modifiers, damages] = yield* Effect.all([
        coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema),
        coordinator.snapshot(TNT_REPLICATED_OWNER_ID, TntServiceSnapshotSchema),
        Ref.get(state.playerStatusEffectModifiers),
        Ref.get(state.playerDamages),
      ])
      expect(tntAfter.state.tnts[0]?.state).toStrictEqual({ kind: 'detonated' })
      expect(modifiers.damageTakenMultiplier).toBe(0)
      expect(after.state.vitals.healthPoints).toBe(before.state.vitals.healthPoints)
      // Resistance V zeroes the damage multiplier, so the blast emits no
      // Explosion event, the same contract as melee, projectile and fire.
      expect(damages.filter(({ _tag }) => _tag === 'Explosion')).toStrictEqual([])
    }).pipe(Effect.provide(Layer.orDie(productionTntWorld))),
  )

  it.effect('faults malformed Thorns drops and continues XP rewards through production stages', () => {
    const table = MOB_DROP_TABLES[ZOMBIE_KIND]
    if (table === undefined) throw new Error('Zombie loot rules must exist.')
    const originalRules = table.rules
    const originalPools = table.pools
    return Effect.gen(function* () {
      yield* Effect.sync(() => {
        if (!Reflect.set(table, 'rules', [{ item: 'rotten_flesh', count: 1000 }])) {
          throw new Error('The test must be able to install malformed loot data.')
        }
        if (!Reflect.set(table, 'pools', [])) {
          throw new Error('The test must be able to clear the zombie loot pools.')
        }
      })
      const { coordinator, stages, state } = yield* makeProductionScenario({
        storage: enchantedHelmetStorage('minecraft:thorns', 1),
        statusEffects: emptyStatusEffectState(),
        zombieHealth: 1,
      })
      const seed = 61
      const thornsRollWithoutSpawnSearch = Result.getOrThrow(
        Result.flatMap(drawRolls(seed, 1), (batch) => rollAt(batch, 0)),
      )
      const thornsRollAfterInitialPassiveSearch = Result.getOrThrow(
        Result.flatMap(drawRolls(seed, SPAWN_SEARCH_ROLLS + 1), (batch) => rollAt(batch, SPAWN_SEARCH_ROLLS)),
      )
      expect(thornsRollWithoutSpawnSearch).toBeLessThan(0.15)
      expect(thornsRollAfterInitialPassiveSearch).toBeLessThan(0.15)
      yield* Ref.set(state.rollSeed, seed)

      yield* runFrame(stages, DeltaTimeSecs(0.25))

      const [faults, roster, storage, droppedItems, orbs] = yield* Effect.all([
        Ref.get(state.operationFailures),
        coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema),
        coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema),
        coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema),
        coordinator.snapshot(GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID, ExperienceOrbOwnerSnapshotSchema),
      ])
      expect(faults).toContainEqual(expect.objectContaining({
        _tag: 'Failed',
        operation: 'CandidateBuild',
        subject: 'DroppedItem',
        requestId: 'test:thorns-target',
        error: { _tag: 'InvalidStack' },
      }))
      expect(roster.state.entities).toStrictEqual([])
      expect(storage.state.equipment.slots.head).toBeNull()
      expect(droppedItems.state.items).toStrictEqual([])
      expect(orbs.state.orbs.reduce(
        (total, orb) => total + Number(orb.value) * (orb.count ?? 1),
        0,
      )).toBe(5)
      expect(orbs.state.orbs.every(({ position: orbPosition }) => orbPosition?.dimension === 'overworld')).toBe(true)
      expect(yield* drainGameplayUnsupportedOperations(state)).toContainEqual(expect.objectContaining({
        _tag: 'Unsupported',
        action: 'MobDrop',
        reason: 'UnsupportedDropItemIds',
        mobKind: ZOMBIE_KIND,
      }))
    }).pipe(
      Effect.ensuring(Effect.sync(() => {
        if (originalPools === undefined) Reflect.deleteProperty(table, 'pools')
        else Reflect.set(table, 'pools', originalPools)
        Reflect.set(table, 'rules', originalRules)
      })),
      Effect.provide(Layer.orDie(productionWorld)),
    )
  })

  it.effect('uses Mending on an inventory pickaxe while collecting an XP orb through production stages', () =>
    Effect.gen(function* () {
      const storage = emptyPlayerStorage()
      const components = Result.getOrThrow(itemComponents('iron_pickaxe', {
        enchantments: Result.getOrThrow(enchantmentsComponent({ 'minecraft:mending': 1 })),
      }))
      const pickaxe = Result.getOrThrow(itemStack('iron_pickaxe', StackCount(1), { components }))
      const inventoryDurability = [...storage.inventoryDurability]
      inventoryDurability[0] = Result.getOrThrow(durability(244, 250))
      const unenchantedHelmet = Result.getOrThrow(equipmentItem(
        Result.getOrThrow(itemStack('iron_helmet', StackCount(1))),
        Result.getOrThrow(durability(150, 165)),
      ))
      const mendingStorage = {
        ...storage,
        inventory: {
          ...storage.inventory,
          slots: [pickaxe, ...storage.inventory.slots.slice(1)],
        },
        inventoryDurability,
        equipment: {
          ...storage.equipment,
          slots: { ...storage.equipment.slots, head: unenchantedHelmet },
        },
      }
      const { coordinator, stages, state } = yield* makeProductionScenario({
        storage: mendingStorage,
        statusEffects: emptyStatusEffectState(),
        zombieHealth: 20,
      })
      const orbSnapshot = yield* coordinator.snapshot(
        GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID,
        ExperienceOrbOwnerSnapshotSchema,
      )
      const orbs = Schema.decodeUnknownSync(ExperienceOrbOwnerSnapshotSchema)({
        orbs: [{
          id: EntityId('test:production-mending-orb'),
          value: 3,
          position: { dimension: 'overworld', x: 1.02, y: 64, z: 0 },
          spawnedAt: 0,
        }],
      })
      yield* coordinator.commit({
        expectedRevision: orbSnapshot.revision,
        expectedDimensions: [],
        changes: [{ ownerId: GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID, state: orbs }],
      })

      yield* Ref.set(state.selectedHotbarSlot, 0)
      yield* runFrame(stages, DeltaTimeSecs(0.05))

      const [storageAfter, vitalsAfter, orbsAfter] = yield* Effect.all([
        coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema),
        coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema),
        coordinator.snapshot(GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID, ExperienceOrbOwnerSnapshotSchema),
      ])
      expect(storageAfter.state.inventoryDurability[0]).toStrictEqual({ current: 250, max: 250 })
      expect(vitalsAfter.state.vitals.totalExperience).toBe(0)
      expect(orbsAfter.state.orbs).toStrictEqual([])
    }).pipe(Effect.provide(Layer.orDie(productionWorld))),
  )

  it.effect('records repeated missing-orb faults and continues to absorb the next orb through production stages', () =>
    Effect.gen(function* () {
      const { coordinator, stages, state } = yield* makeProductionScenario({
        storage: emptyPlayerStorage(),
        statusEffects: emptyStatusEffectState(),
        zombieHealth: 20,
      })
      const orbSnapshot = yield* coordinator.snapshot(
        GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID,
        ExperienceOrbOwnerSnapshotSchema,
      )
      const validOrbId = EntityId('test:production-valid-orb-after-fault')
      const missingOrbId = EntityId('test:production-missing-orb')
      yield* coordinator.commit({
        expectedRevision: orbSnapshot.revision,
        expectedDimensions: [],
        changes: [{
          ownerId: GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID,
          state: Schema.decodeUnknownSync(ExperienceOrbOwnerSnapshotSchema)({
            orbs: [{ id: validOrbId, value: 3, spawnedAt: 0 }],
          }),
        }],
      })
      const request = (orb: EntityId) => ({
        actor: EntityId('test:production-player'),
        orb,
        tick: 1,
        position: { dimension: 'overworld' as const, x: 0, y: 64, z: 0 },
      })
      yield* requestExperienceOrbAbsorption(state, request(missingOrbId))
      yield* requestExperienceOrbAbsorption(state, request(missingOrbId))
      yield* requestExperienceOrbAbsorption(state, request(validOrbId))

      yield* runFrame(stages, DeltaTimeSecs(0))

      const [faults, executions, vitals, orbs] = yield* Effect.all([
        Ref.get(state.operationFailures),
        drainExperienceOrbAbsorptionExecutions(state),
        coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema),
        coordinator.snapshot(GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID, ExperienceOrbOwnerSnapshotSchema),
      ])
      expect(faults).toContainEqual(expect.objectContaining({
        _tag: 'Failed',
        operation: 'PlanBuild',
        subject: 'ExperienceOrb',
        requestId: String(missingOrbId),
        error: expect.objectContaining({ _tag: 'ExperienceOrbUnavailable', reason: 'missing-orb' }),
      }))
      // Each of the two requests for the missing orb records its own failure.
      expect(faults.filter((fault) => fault.requestId === String(missingOrbId))).toHaveLength(2)
      expect(executions.map(({ outcome }) => outcome._tag)).toStrictEqual(['Failed', 'Failed', 'Completed'])
      expect(vitals.state.vitals.totalExperience).toBe(3)
      expect(orbs.state.orbs).toStrictEqual([])
    }).pipe(Effect.provide(Layer.orDie(productionWorld))),
  )

  it.effect('records an invalid pickup request and continues valid dropped-item pickup through production stages', () =>
    Effect.gen(function* () {
      const { coordinator, stages, state } = yield* makeProductionScenario({
        storage: emptyPlayerStorage(),
        statusEffects: emptyStatusEffectState(),
        zombieHealth: 20,
      })
      const droppedSnapshot = yield* coordinator.snapshot(
        GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
        DroppedItemOwnerSnapshotSchema,
      )
      yield* coordinator.commit({
        expectedRevision: droppedSnapshot.revision,
        expectedDimensions: [],
        changes: [{
          ownerId: GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
          state: Schema.decodeUnknownSync(DroppedItemOwnerSnapshotSchema)({
            items: [{
              id: EntityId('test:pickup-after-invalid-request'),
              feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
              behaviour: { _tag: 'DroppedItem', item: 'gunpowder', count: StackCount(1), durability: null },
            }],
          }),
        }],
      })
      const invalidRequest = {
        actor: EntityId('test:invalid-pickup-request'),
        tick: -1,
        position: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      } as unknown as Parameters<typeof requestDroppedItemPickup>[1]
      const validRequest = {
        actor: EntityId('test:valid-pickup-request'),
        tick: 1,
        position: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      }
      yield* requestDroppedItemPickup(state, invalidRequest)
      yield* requestDroppedItemPickup(state, validRequest)

      yield* runFrame(stages, DeltaTimeSecs(0))

      const [faults, executions, storage, droppedItems] = yield* Effect.all([
        Ref.get(state.operationFailures),
        drainDroppedItemPickupExecutions(state),
        coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema),
        coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema),
      ])
      expect(faults).toContainEqual(expect.objectContaining({
        _tag: 'Failed',
        operation: 'PlanBuild',
        subject: 'DroppedItem',
        requestId: String(invalidRequest.actor),
        error: expect.any(Object),
      }))
      expect(executions.map(({ outcome }) => outcome._tag)).toStrictEqual(['Failed', 'Completed'])
      expect(storage.state.inventory.slots.some((slot) => slot?.item === 'gunpowder' && slot.count === 1)).toBe(true)
      expect(droppedItems.state.items).toStrictEqual([])
    }).pipe(Effect.provide(Layer.orDie(productionWorld))),
  )

  it.effect('continues mob contact damage after a valid spawn attempt exhausts the roster serial', () =>
    Effect.gen(function* () {
      const { coordinator, stages, state } = yield* makeProductionScenario({
        storage: emptyPlayerStorage(),
        statusEffects: emptyStatusEffectState(),
        zombieHealth: 20,
      })
      const roster = yield* coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
      yield* coordinator.commit({
        expectedRevision: roster.revision,
        expectedDimensions: [],
        changes: [{
          ownerId: GAMEPLAY_ENTITIES_OWNER_ID,
          state: { ...roster.state, nextSerial: EntitySerial(Number.MAX_SAFE_INTEGER) },
        }],
      })
      const attempt = {
        candidate: {
          groundBlock: STONE,
          footBlock: AIR_BLOCK_ID,
          headBlock: AIR_BLOCK_ID,
          blockLight: 0,
          skyLight: SkyLightLevel(0),
          biome: 'PLAINS' as const,
          timeOfDay: 0.9,
          distanceToPlayerBlocksXZ: 30,
        },
        kind: ZOMBIE_KIND,
        feetPosition: position(PositionAxis(30), PositionAxis(64), PositionAxis(0)),
      }
      yield* requestMobSpawn(state, attempt)
      const vitalsBefore = yield* coordinator.snapshot(
        GAMEPLAY_VITALS_OWNER_ID,
        ExperienceOrbVitalsOwnerSnapshotSchema,
      )

      yield* runFrame(stages, DeltaTimeSecs(0))
      yield* runFrame(stages, DeltaTimeSecs(0))

      const [faults, vitalsAfter, cooldowns, pendingAttempts] = yield* Effect.all([
        Ref.get(state.operationFailures),
        coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema),
        Ref.get(state.hostileContactCooldowns),
        Ref.get(state.spawnAttempts),
      ])
      // The same spawn plan failure on both frames is recorded once.
      expect(faults.filter((fault) =>
        fault.operation === 'PlanBuild' &&
        fault.subject === 'Entities' &&
        typeof fault.error !== 'string' &&
        fault.error._tag === 'EntitySerialExhausted',
      )).toHaveLength(1)
      expect(vitalsAfter.state.vitals.healthPoints).toBeLessThan(vitalsBefore.state.vitals.healthPoints)
      expect(cooldowns.has(EntityId('test:thorns-target'))).toBe(true)
      expect(pendingAttempts).toStrictEqual([attempt])
    }).pipe(Effect.provide(Layer.orDie(productionWorld))),
  )

  it.effect('records an invalid hostile damage state and continues queued XP spawning through production stages', () =>
    Effect.gen(function* () {
      const { coordinator, stages, state } = yield* makeProductionScenario({
        storage: emptyPlayerStorage(),
        statusEffects: emptyStatusEffectState(),
        zombieHealth: 20,
      })
      const futureDamageState = {
        lastDamageTick: Schema.decodeUnknownSync(SimulationTickSchema)(100),
        lastDamageAmount: DamageAmount(1),
      }
      yield* Ref.set(state.damageImmunity, futureDamageState)
      yield* Ref.update(state.mobExperience, (pending) => [...pending, {
        source: EntityId('test:queued-xp-after-damage-fault'),
        kind: ZOMBIE_KIND,
        at: position(PositionAxis(2), PositionAxis(64), PositionAxis(0)),
        amount: 3,
      }])
      const vitalsBefore = yield* coordinator.snapshot(
        GAMEPLAY_VITALS_OWNER_ID,
        ExperienceOrbVitalsOwnerSnapshotSchema,
      )

      yield* runFrame(stages, DeltaTimeSecs(0))
      yield* runFrame(stages, DeltaTimeSecs(0))

      const [faults, vitalsAfter, orbs, immunityAfter, contactCooldowns] = yield* Effect.all([
        Ref.get(state.operationFailures),
        coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema),
        coordinator.snapshot(GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID, ExperienceOrbOwnerSnapshotSchema),
        Ref.get(state.damageImmunity),
        Ref.get(state.hostileContactCooldowns),
      ])
      // A string failure carries no _tag, so the execution-failure tag is its typeof; one per frame.
      expect(faults).toStrictEqual([hostileDamageExecutionFailure, hostileDamageExecutionFailure])
      expect(vitalsAfter.state.vitals).toStrictEqual(vitalsBefore.state.vitals)
      expect(immunityAfter).toStrictEqual(futureDamageState)
      expect(contactCooldowns.has(EntityId('test:thorns-target'))).toBe(false)
      expect(orbs.state.orbs).toContainEqual(expect.objectContaining({
        id: EntityId('mx-gameplay:experience-orb/test:queued-xp-after-damage-fault/0/0/0'),
        value: 3,
      }))
    }).pipe(Effect.provide(Layer.orDie(productionWorld))),
  )

  it.effect('records a creeper blast damage fault and continues the production entity tick', () =>
    Effect.gen(function* () {
      const mobRoster = Schema.decodeUnknownSync(GameplayEntityRosterSchema)({
        entities: [{
          id: EntityId('test:blast-creeper'),
          kind: CREEPER_KIND,
          feetPosition: position(PositionAxis(1), PositionAxis(64), PositionAxis(0)),
          healthPoints: EntityHealthPoints(20),
          behaviour: hostileMobSnapshot({ _tag: 'Lit', burnedSecs: 1.49 }),
          dimension: 'overworld',
        }],
        nextSerial: EntitySerial(1),
      })
      const { coordinator, stages, state } = yield* makeProductionScenario({
        storage: emptyPlayerStorage(),
        statusEffects: emptyStatusEffectState(),
        zombieHealth: 20,
        mobRoster,
      })
      const futureDamageState = {
        lastDamageTick: Schema.decodeUnknownSync(SimulationTickSchema)(100),
        lastDamageAmount: DamageAmount(1),
      }
      yield* Ref.set(state.damageImmunity, futureDamageState)

      yield* runFrame(stages, DeltaTimeSecs(0.02))

      const [faults, roster, vitals] = yield* Effect.all([
        Ref.get(state.operationFailures),
        coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema),
        coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema),
      ])
      expect(faults).toStrictEqual([hostileDamageExecutionFailure])
      expect(roster.state.entities).toStrictEqual([])
      expect(vitals.state.vitals.healthPoints).toBe(20)
    }).pipe(Effect.provide(Layer.orDie(productionWorld))),
  )

  it.effect('records an invalid hostile spawn cadence as an entities stage failure before mob contacts run', () =>
    Effect.gen(function* () {
      const { coordinator, stages, state } = yield* makeProductionScenario({
        storage: emptyPlayerStorage(),
        statusEffects: emptyStatusEffectState(),
        zombieHealth: 20,
      })
      yield* Ref.set(state.lastHostileSpawnTick, Schema.decodeUnknownSync(SimulationTickSchema)(2))
      const vitalsBefore = yield* coordinator.snapshot(
        GAMEPLAY_VITALS_OWNER_ID,
        ExperienceOrbVitalsOwnerSnapshotSchema,
      )

      yield* runFrame(stages, DeltaTimeSecs(0))

      const [faults, vitalsAfter, damages, lastHostileSpawnTick] = yield* Effect.all([
        Ref.get(state.operationFailures),
        coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema),
        Ref.get(state.playerDamages),
        Ref.get(state.lastHostileSpawnTick),
      ])
      expect(faults).toContainEqual(expect.objectContaining({
        _tag: 'Failed',
        operation: 'EntityExecution',
        subject: 'Entities',
        error: { _tag: 'EntitiesStageExecutionFailure', failureTag: 'InvalidSpawnTick' },
      }))
      expect(lastHostileSpawnTick).toBe(2)
      // The spawn cadence check fails the whole entities stage, so contact damage is not resolved this frame.
      expect(damages).toStrictEqual([])
      expect(vitalsAfter.state.vitals.healthPoints).toBe(vitalsBefore.state.vitals.healthPoints)
    }).pipe(Effect.provide(Layer.orDie(productionWorld))),
  )

  it.effect('uses the player dimension for a queued XP event without an explicit dimension', () =>
    Effect.gen(function* () {
      const { coordinator, stages, state } = yield* makeProductionScenario({
        storage: emptyPlayerStorage(),
        statusEffects: emptyStatusEffectState(),
        zombieHealth: 20,
      })
      yield* Ref.update(state.mobExperience, (pending) => [...pending, {
        source: EntityId('test:dimensionless-xp-event'),
        kind: ZOMBIE_KIND,
        at: position(PositionAxis(2), PositionAxis(64), PositionAxis(0)),
        amount: 3,
      }])

      yield* runFrame(stages, DeltaTimeSecs(0))

      const orbs = yield* coordinator.snapshot(
        GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID,
        ExperienceOrbOwnerSnapshotSchema,
      )
      expect(orbs.state.orbs).toHaveLength(1)
      expect(orbs.state.orbs[0]?.position?.dimension).toBe('overworld')
      expect(yield* Ref.get(state.mobExperience)).toStrictEqual([])
    }).pipe(Effect.provide(Layer.orDie(productionWorld))),
  )
})
