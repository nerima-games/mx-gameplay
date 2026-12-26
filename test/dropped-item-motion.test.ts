import { describe, expect, it } from '@effect/vitest'
import { Effect, Option, Ref, Result, Schema, Stream } from 'effect'
import { AIR_BLOCK_ID, DeltaTimeSecs, StackCount, blockIdOf, type ItemType, enchantmentsComponent, itemComponents, BlockId, WorldRevisionSchema, textComponent, RepairCost, MaxStackSize, type BlockPosition } from '@nerima-games/mc-kernel'
import {
  DomainEventBus,
  EntityId,
  PlayerStorageSnapshotSchema,
  TimeService,
  ReplicatedOwnerUnknown,
  emptyPlayerStorage,
  makeReplicatedOwnerId,
  WorldCommitCoordinator,
  itemStack,
  makeTimeService,
  type ItemStack,
  type PlayerStorage,
  storageFromInventory,
  durability,
  type PlayerPose,
  type WorldCommitCoordinatorApi,
} from '@nerima-games/mc-sim'
import { ChunkStore, type Dimension } from '@nerima-games/mc-worldgen'
import {
  drainDroppedItemPickupExecutions,
  drainDroppedItemMotionEvents,
  drainDroppedItemMergeEvents,
  type DroppedItemMerge,
  makeGameplayFrameStateForOwner,
  requestDropSelectedItem,
  requestDroppedItemPickup,
} from '../src/index.js'
import { entityManagerTag } from '../src/stages/registration-core.js'
import { makeGameplayStagesWithState } from '../src/stages/gameplay-stage-composition.js'
import { GAMEPLAY_STAGE_IDS } from '../src/stages/stage-ids.js'
import {
  GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
  GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
  GAMEPLAY_VITALS_OWNER_ID,
  GameplayEntityRosterSchema,
  gameplayOwnerRegistrations,
} from '../src/stages/gameplay-owner-registrations.js'
import {
  DroppedItemOwnerSnapshotSchema,
  DroppedItemMotionEventSchema,
  droppedItemOwnerRegistration,
  droppedItemPickupOwnerRegistrations,
  droppedItemSpawnMetadataFromStack,
  appendDroppedItemSpawns,
  spawnDroppedItem,
  pickupDroppedItems,
  droppedItemMetadataFromBehaviour,
  type DroppedItemSpawn,
  type DroppedItemOwnerSnapshot,
} from '../src/domain/entities/dropped-item.js'
import { isDroppedItemBehaviour } from '../src/domain/entities/mob-frame.js'
import type { MobBehaviour } from '../src/domain/entities/mob-frame.js'
import { world } from './support/chunk-store-double.js'
import { makeEntityManagerDouble } from './support/entity-manager-double.js'
import { emptySlots, makeInventoryDouble } from './support/inventory-service-double.js'
import { injectRawBlockId, makeGameplayCommitServices, makeTransactionalChunkStoreDouble } from './support/transactional-stage-doubles.js'
import { runFrame } from './support/frame-runner.js'
import { blockPosition, position } from './support/coordinate-fixtures.js'

const pose: PlayerPose = {
  feetPosition: position(8, 64, 8),
  yawRadians: 0,
  pitchRadians: 0,
}

const thrownRecord = (
  id: string,
  at: ReturnType<typeof position>,
  velocity: Readonly<{ x: number; y: number; z: number }>,
  dimension: Dimension = 'overworld',
): DroppedItemOwnerSnapshot['items'][number] => ({
  id: EntityId(id), feetPosition: at, dimension, velocity,
  behaviour: { _tag: 'DroppedItem', item: 'stone', count: StackCount(1), durability: null },
})

const makeSlice = (options: Readonly<{
  pose?: PlayerPose
  held?: ItemStack
  drops?: DroppedItemOwnerSnapshot
  blocks?: ReturnType<typeof world>
  loaded?: ReadonlyArray<string>
  slots?: ReturnType<typeof emptySlots>
  storage?: PlayerStorage
  coordinator?: (coordinator: WorldCommitCoordinatorApi) => WorldCommitCoordinatorApi
}> = {}) => Effect.gen(function* () {
  const store = yield* makeTransactionalChunkStoreDouble(
    options.blocks === undefined ? world([]) : options.blocks,
    options.loaded === undefined ? ['0,0'] : options.loaded,
  )
  const slots = [...emptySlots()]
  slots[27] = options.held === undefined ? Result.getOrThrow(itemStack('stone', 3)) : options.held
  const inventory = yield* makeInventoryDouble(options.slots === undefined ? slots : options.slots)
  const roster = yield* makeEntityManagerDouble<MobBehaviour>()
  const time = yield* makeTimeService()
  const commit = yield* makeGameplayCommitServices(store.api, inventory.api, {
    playerPose: options.pose === undefined ? pose : options.pose,
    ...(options.drops === undefined ? {} : { droppedItems: options.drops }),
    ...(options.storage === undefined ? {} : { playerStorage: options.storage }),
  })
  const coordinator = options.coordinator === undefined ? commit.coordinator : options.coordinator(commit.coordinator)
  const state = yield* makeGameplayFrameStateForOwner({
    coordinator,
    vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID,
  })
  const stages = yield* makeGameplayStagesWithState(state).pipe(
    Effect.provideService(ChunkStore, store.api),
    Effect.provideService(entityManagerTag<MobBehaviour>(), roster.api),
    Effect.provideService(TimeService, time),
    Effect.provideService(WorldCommitCoordinator, coordinator),
    Effect.provideService(DomainEventBus, { publish: () => Effect.void, events: Stream.empty }),
  )
  const interactions = stages.filter((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)
  const entities = stages.filter((stage) => stage.id === GAMEPLAY_STAGE_IDS.entities)
  expect(interactions).toHaveLength(1)
  expect(entities).toHaveLength(1)
  return {
    state,
    store: store.api,
    storeCalls: store.calls,
    runInteractions: () => runFrame(interactions),
    drop: () => Effect.andThen(
      requestDropSelectedItem(state, 'throw', 'one', { mode: 'survival', slotIndex: 27 }),
      runFrame(interactions),
    ),
    step: (seconds = 0.05) => runFrame(entities, DeltaTimeSecs(seconds)),
    snapshot: () => commit.coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema),
    // Initial state drops stored pickup ticks, so tests that need a delay seed it within the session.
    seed: (items: DroppedItemOwnerSnapshot['items']) => Effect.flatMap(commit.coordinator.revision, (revision) =>
      commit.coordinator.commit({
        expectedRevision: revision, expectedDimensions: [],
        changes: [{ ownerId: GAMEPLAY_DROPPED_ITEMS_OWNER_ID, state: { items } }],
      })),
    storage: () => commit.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema),
  }
})

describe('persisted thrown-item owner validation', () => {
  for (const invalidLimit of [0, -1, Number.NaN]) {
    it(`returns a typed append failure for invalid component limit ${invalidLimit} before splitting`, () => {
      const metadata = Result.getOrThrow(droppedItemSpawnMetadataFromStack(Result.getOrThrow(itemStack('stone', 1)), null))
      const at = position(8, 65, 8)
      const revision = Schema.decodeUnknownSync(WorldRevisionSchema)(0)
      expect(Result.isSuccess(appendDroppedItemSpawns({ items: [] }, [{ item: 'stone', count: 1, at, ...metadata }], revision))).toBe(true)
      const result: unknown = Reflect.apply(appendDroppedItemSpawns, undefined, [
        { items: [] },
        [{ item: 'stone', count: 1, at, ...metadata, itemComponents: { ...metadata.itemComponents, maxStackSize: invalidLimit } }],
        revision,
      ])
      expect(Result.isResult(result)).toBe(true)
      if (!Result.isResult(result) || Result.isSuccess(result)) throw new Error('invalid component limit was accepted')
      expect(Schema.is(Schema.Struct({ _tag: Schema.Literal('SchemaError') }))(result.failure)).toBe(true)
    })
  }

  const metadata = Result.getOrThrow(droppedItemSpawnMetadataFromStack(Result.getOrThrow(itemStack('stone', 1)), null))
  const record = {
    id: EntityId('persisted-throw'),
    feetPosition: position(8, 65, 8),
    dimension: 'overworld',
    velocity: { x: 1, y: 2, z: 3 },
    behaviour: { _tag: 'DroppedItem', item: 'stone', count: StackCount(1), durability: null, ...metadata },
  }
  const { dimension: _dimension, ...withoutDimension } = record
  const cases: ReadonlyArray<Readonly<{ name: string; record: unknown }>> = [
    { name: 'velocity without dimension', record: withoutDimension },
    {
      name: 'duplicate customName in the component remainder',
      record: { ...record, behaviour: { ...record.behaviour, itemComponents: { ...metadata.itemComponents, customName: 'duplicate' } } },
    },
    {
      name: 'duplicate enchantments in the component remainder',
      record: { ...record, behaviour: { ...record.behaviour, itemComponents: { ...metadata.itemComponents, enchantments: {} } } },
    },
    {
      name: 'unknown component fields',
      record: { ...record, behaviour: { ...record.behaviour, itemComponents: { ...metadata.itemComponents, unexpected: true } } },
    },
    { name: 'explicit undefined velocity', record: { ...record, velocity: undefined } },
    { name: 'explicit undefined dimension', record: { ...record, dimension: undefined } },
    { name: 'a parallel root stack', record: { ...record, stack: Result.getOrThrow(itemStack('stone', 1)) } },
    { name: 'a count above the global maximum', record: { ...record, behaviour: { ...record.behaviour, count: 100 } } },
  ]
  for (const scenario of cases) {
    it(`rejects ${scenario.name} without substituting defaults`, () => {
      expect(Result.isSuccess(Schema.decodeUnknownResult(DroppedItemOwnerSnapshotSchema)({ items: [record] }))).toBe(true)
      const decoded = Schema.decodeUnknownResult(DroppedItemOwnerSnapshotSchema)({ items: [scenario.record] })
      expect(Result.isFailure(decoded)).toBe(true)
      if (Result.isSuccess(decoded)) throw new Error('malformed persisted throw was accepted')
      expect(decoded.failure._tag).toBe('SchemaError')
    })
  }
})

describe('public roster dropped-item metadata', () => {
  it.effect('preserves styled tool components and wear through direct spawn and legacy roster pickup', () =>
    Effect.gen(function* () {
      const customName = Result.getOrThrow(textComponent({ text: 'Roster keepsake', color: 'gold' }))
      const enchantments = Result.getOrThrow(enchantmentsComponent({ 'minecraft:mending': 1 }))
      const components = Result.getOrThrow(itemComponents('diamond_pickaxe', { customName, enchantments, repairCost: RepairCost(9) }))
      const held = Result.getOrThrow(itemStack('diamond_pickaxe', 1, { components }))
      const wear = Result.getOrThrow(durability(37, 1561))
      const metadata = Result.getOrThrow(droppedItemSpawnMetadataFromStack(held, wear))
      const roster = yield* makeEntityManagerDouble<MobBehaviour>()
      const inventory = yield* makeInventoryDouble()
      const entity = yield* spawnDroppedItem(roster.api, {
        item: held.item, count: held.count, at: position(8, 65, 8), durability: wear, ...metadata,
      })
      expect(isDroppedItemBehaviour(entity.behaviour)).toBe(true)
      expect(droppedItemMetadataFromBehaviour(entity.behaviour)).toMatchObject({
        customName, itemComponents: metadata.itemComponents,
        enchantedItem: { enchantments: [{ id: 'mending', level: 1 }] },
      })
      yield* pickupDroppedItems(roster.api, inventory.api, position(8, 65, 8), 2, 40)
      const after = yield* inventory.api.storageSnapshot
      expect(after.inventory.slots[0]).toEqual(held)
      expect(after.inventoryDurability[0]).toEqual(wear)
      expect(yield* roster.api.entities).toEqual([])
    }),
  )

  it.effect('preserves a legal ninety-nine component stack through direct spawn and legacy roster pickup', () =>
    Effect.gen(function* () {
      const customName = Result.getOrThrow(textComponent({ text: 'Roster stack', bold: true }))
      const components = Result.getOrThrow(itemComponents('stone', { customName, maxStackSize: MaxStackSize(99) }))
      const held = Result.getOrThrow(itemStack('stone', 99, { components }))
      const roster = yield* makeEntityManagerDouble<MobBehaviour>()
      const inventory = yield* makeInventoryDouble()
      yield* spawnDroppedItem(roster.api, {
        item: held.item, count: held.count, at: position(8, 65, 8),
        ...Result.getOrThrow(droppedItemSpawnMetadataFromStack(held, null)),
      })
      yield* pickupDroppedItems(roster.api, inventory.api, position(8, 65, 8), 2, 40)
      expect((yield* inventory.api.storageSnapshot).inventory.slots[0]).toEqual(held)
      expect(yield* roster.api.entities).toEqual([])
    }),
  )

  for (const field of ['undefined', 'customName', 'enchantments']) {
    it.effect(`rejects malformed direct-spawn remainder ${field} with a typed failure before spawning`, () =>
      Effect.gen(function* () {
        const held = Result.getOrThrow(itemStack('stone', 1))
        const valid: DroppedItemSpawn = { item: 'stone', count: 1, at: position(8, 65, 8),
          ...Result.getOrThrow(droppedItemSpawnMetadataFromStack(held, null)),
        }
        const control = yield* makeEntityManagerDouble<MobBehaviour>()
        yield* spawnDroppedItem(control.api, valid)
        expect(yield* control.api.entities).toHaveLength(1)
        const invalid: DroppedItemSpawn = { item: 'stone', count: 1, at: position(8, 65, 8),
          ...Result.getOrThrow(droppedItemSpawnMetadataFromStack(held, null)),
        }
        if (field === 'undefined') expect(Reflect.set(invalid, 'itemComponents', undefined)).toBe(true)
        else {
          if (invalid.itemComponents === undefined) throw new Error('component fixture is absent')
          expect(Reflect.set(invalid.itemComponents, field, field === 'customName' ? 'duplicate' : {})).toBe(true)
        }
        const roster = yield* makeEntityManagerDouble<MobBehaviour>()
        const result = yield* Effect.result(spawnDroppedItem(roster.api, invalid))
        expect(Result.isFailure(result)).toBe(true)
        if (Result.isSuccess(result)) throw new Error('invalid direct-spawn metadata was accepted')
        expect(result.failure._tag).toBe(field === 'undefined' ? 'InvalidDroppedItemSpawnField' : 'SchemaError')
        expect(yield* roster.api.entities).toEqual([])
      }),
    )
  }

  for (const field of ['customName', 'enchantments', 'maxStackSize']) {
    it(`rejects malformed behaviour remainder ${field} at the mob and roster boundary`, () => {
      const metadata = Result.getOrThrow(droppedItemSpawnMetadataFromStack(Result.getOrThrow(itemStack('stone', 1)), null))
      const behaviour = { _tag: 'DroppedItem', item: 'stone', count: 1, durability: null, ...metadata }
      expect(isDroppedItemBehaviour(behaviour)).toBe(true)
      const invalid = { ...behaviour, itemComponents: { ...metadata.itemComponents } }
      expect(Reflect.set(invalid.itemComponents, field, field === 'customName' ? 'duplicate' : field === 'enchantments' ? {} : 0)).toBe(true)
      expect(isDroppedItemBehaviour(invalid)).toBe(false)
    })
  }

  it.effect('rejects explicit undefined remainder in a persisted roster while accepting the corresponding entity', () =>
    Effect.gen(function* () {
      const roster = yield* makeEntityManagerDouble<MobBehaviour>()
      const held = Result.getOrThrow(itemStack('stone', 1))
      yield* spawnDroppedItem(roster.api, { item: 'stone', count: 1, at: position(8, 65, 8),
        ...Result.getOrThrow(droppedItemSpawnMetadataFromStack(held, null)),
      })
      const runtime = yield* roster.api.snapshot
      const snapshot = { ...runtime, entities: runtime.entities.map((entity) => ({ ...entity, dimension: 'overworld' })) }
      yield* Schema.decodeUnknownEffect(GameplayEntityRosterSchema)(snapshot)
      const first = snapshot.entities[0]
      if (first === undefined) throw new Error('roster fixture is absent')
      const invalid = { ...snapshot, entities: [{ ...first, behaviour: { ...first.behaviour, itemComponents: undefined } }] }
      expect(Result.isFailure(Schema.decodeUnknownResult(GameplayEntityRosterSchema)(invalid))).toBe(true)
    }),
  )
})

describe('held-item throwing through entity frame processing', () => {
  it.effect('retains an item with a typed lifetime failure for a bounded long frame', () =>
    Effect.gen(function* () {
      const drop = thrownRecord('bounded-lifetime', position(8, 65, 8), { x: 0, y: 976, z: 0 })
      const slice = yield* makeSlice({ drops: { items: [drop] } })
      yield* slice.step(61)
      expect((yield* slice.snapshot()).state.items).toEqual([drop])
      expect(yield* Ref.get(slice.state.operationFailures)).toContainEqual(expect.objectContaining({
        requestId: drop.id, operation: 'CandidateBuild',
        error: { _tag: 'DroppedItemMotionFailure', reason: 'lifetime' },
      }))
      expect(yield* drainDroppedItemMotionEvents(slice.state)).toEqual([])
    }),
  )

  it.effect('slows a thrown stack in water and lifts it instead of letting it sink', () =>
    Effect.gen(function* () {
      const drop = thrownRecord('water-drag', position(8.5, 65.5, 8.5), { x: 2, y: 2, z: 0 })
      const slice = yield* makeSlice({
        drops: { items: [drop] },
        blocks: world([[blockPosition(8, 65, 8), Option.getOrThrow(blockIdOf('water'))]]),
      })
      yield* slice.step()
      const after = (yield* slice.snapshot()).state.items[0]
      expect(after?.feetPosition.x).toBeCloseTo(8.6)
      expect(after?.velocity?.x).toBeCloseTo(1.6)
      expect(after?.velocity?.y).toBeCloseTo(1.68)
      expect(after?.behaviour.count).toBe(1)
    }),
  )

  it.effect('brings an item that fell into water back up and leaves it floating at the surface', () =>
    Effect.gen(function* () {
      const stone = Option.getOrThrow(blockIdOf('stone'))
      const water = Option.getOrThrow(blockIdOf('water'))
      const slice = yield* makeSlice({
        drops: { items: [thrownRecord('floating', position(8.5, 64.72, 8.5), { x: 0, y: 0, z: 0 })] },
        blocks: world([
          [blockPosition(8, 61, 8), stone], [blockPosition(8, 62, 8), water], [blockPosition(8, 63, 8), water],
        ]),
      })
      let lowest = Number.POSITIVE_INFINITY
      for (let tick = 0; tick < 200; tick += 1) {
        yield* slice.step()
        const height = (yield* slice.snapshot()).state.items[0]?.feetPosition.y
        lowest = Math.min(lowest, height === undefined ? lowest : height)
      }
      const floating = yield* slice.snapshot()
      expect(lowest).toBeLessThan(63.5)
      expect(floating.state.items[0]?.feetPosition.y).toBeCloseTo(63.79)
      expect(floating.state.items[0]?.velocity).toEqual({ x: 0, y: 0, z: 0 })
      yield* slice.step()
      expect(yield* slice.snapshot()).toEqual(floating)
      expect(yield* Ref.get(slice.state.operationFailures)).toEqual([])
    }),
  )

  it.effect('continues healthy motion when one persisted item exceeds its segment budget', () =>
    Effect.gen(function* () {
      const invalid = thrownRecord('invalid-batch-item', position(8, 65, 8), { x: 1e6, y: 0, z: 0 })
      const healthy = thrownRecord('valid-batch-item', position(8, 65, 8), { x: 2, y: 2, z: 0 })
      const slice = yield* makeSlice({ drops: { items: [invalid, healthy] } })
      yield* slice.step()
      const after = (yield* slice.snapshot()).state.items
      expect(after[0]).toEqual(invalid)
      expect(after[1]?.feetPosition.x).toBeGreaterThan(healthy.feetPosition.x)
      expect(yield* Ref.get(slice.state.operationFailures)).toContainEqual(expect.objectContaining({
        requestId: invalid.id,
        error: { _tag: 'DroppedItemMotionFailure', reason: 'SegmentBudgetExceeded' },
      }))
    }),
  )

  it.effect('falls below build height and despawns in the void with one committed typed event', () =>
    Effect.gen(function* () {
      const falling = thrownRecord('void-item', position(8, -63.9, 8), { x: 0, y: 0, z: 0 })
      const healthy = thrownRecord('healthy-void-batch', position(8, 65, 8), { x: 2, y: 2, z: 0 })
      const slice = yield* makeSlice({ drops: { items: [falling, healthy] } })
      yield* slice.step()
      const belowBuildHeight = (yield* slice.snapshot()).state.items[0]
      expect(belowBuildHeight?.feetPosition.y).toBeLessThan(0)
      expect(belowBuildHeight?.feetPosition.y).toBeGreaterThan(-64)
      expect(yield* drainDroppedItemMotionEvents(slice.state)).toEqual([])
      yield* slice.step()
      expect((yield* slice.snapshot()).state.items.map(({ id }) => id)).toEqual([healthy.id])
      const events = yield* drainDroppedItemMotionEvents(slice.state)
      expect(events).toEqual([{
        _tag: 'DroppedItemDespawned', entityId: falling.id, dimension: 'overworld', reason: 'Void',
      }])
      expect(events.map((event) => Result.isSuccess(Schema.decodeUnknownResult(DroppedItemMotionEventSchema)(event)))).toEqual([true])
      yield* slice.step()
      expect(yield* drainDroppedItemMotionEvents(slice.state)).toEqual([])
      expect(yield* Ref.get(slice.state.operationFailures)).toEqual([])
    }),
  )

  it.effect('retains a void item and publishes no despawn event when the owner commit fails', () =>
    Effect.gen(function* () {
      const falling = thrownRecord('void-commit-rejected', position(8, -65, 8), { x: 0, y: 0, z: 0 })
      const slice = yield* makeSlice({
        drops: { items: [falling] },
        coordinator: (coordinator) => ({
          ...coordinator,
          commit: (request) => coordinator.commit({
            ...request, expectedRevision: Schema.decodeUnknownSync(WorldRevisionSchema)(999),
          }),
        }),
      })
      yield* slice.step()
      expect((yield* slice.snapshot()).state.items).toEqual([falling])
      expect(yield* drainDroppedItemMotionEvents(slice.state)).toEqual([])
      expect(yield* Ref.get(slice.state.operationFailures)).toContainEqual(expect.objectContaining({
        subject: 'DroppedItem', operation: 'WorldCommit', error: expect.objectContaining({ _tag: 'WorldRevisionConflict' }),
      }))
    }),
  )

  it.effect('preserves styled names, enchantments, other components and wear through a dropped-owner JSON roundtrip and pickup', () =>
    Effect.gen(function* () {
      const customName = Result.getOrThrow(textComponent({ text: 'Keepsake', color: 'gold', italic: false }))
      const enchantments = Result.getOrThrow(enchantmentsComponent({ 'minecraft:mending': 1 }))
      const components = Result.getOrThrow(itemComponents('diamond_pickaxe', { customName, enchantments, repairCost: RepairCost(7) }))
      const held = Result.getOrThrow(itemStack('diamond_pickaxe', 1, { components }))
      const slots = [...emptySlots()]
      slots[27] = held
      const storage = storageFromInventory({ slots })
      const wear = [...storage.inventoryDurability]
      wear[27] = Result.getOrThrow(durability(37, 1561))
      const slice = yield* makeSlice({ held, pose: { ...pose, yawRadians: 0.2, pitchRadians: 0.1 }, storage: { ...storage, inventoryDurability: wear } })
      const before = (yield* slice.storage()).state.inventoryDurability[27]
      yield* slice.drop()
      const dropped = (yield* slice.snapshot()).state
      expect(dropped.items[0]?.behaviour.customName).toEqual(customName)
      expect(dropped.items[0]?.behaviour.enchantments).toEqual([{ id: 'mending', level: 1 }])
      expect(dropped.items[0]?.behaviour.itemComponents?.repairCost).toBe(7)
      const restored = Schema.decodeUnknownSync(DroppedItemOwnerSnapshotSchema)(
        JSON.parse(JSON.stringify(Schema.encodeSync(DroppedItemOwnerSnapshotSchema)(dropped))),
      )
      expect(restored).toEqual(dropped)
      const resumed = yield* makeSlice({ drops: restored, slots: emptySlots() })
      const first = restored.items[0]
      if (first === undefined) throw new Error('persisted metadata drop is missing')
      yield* requestDroppedItemPickup(resumed.state, {
        actor: EntityId('styled-picker'), tick: 1, currentFrame: 40, position: first.feetPosition, radius: 2,
      })
      yield* resumed.step(0)
      const after = (yield* resumed.storage()).state
      expect(after.inventory.slots[0]).toEqual(held)
      expect(after.inventoryDurability[0]).toEqual(before)
      expect((yield* resumed.snapshot()).state.items).toEqual([])
    }),
  )

  it.effect('preserves a legal component stack of ninety-nine in one entity through drop and pickup', () =>
    Effect.gen(function* () {
      const components = Result.getOrThrow(itemComponents('stone', { maxStackSize: MaxStackSize(99) }))
      const held = Result.getOrThrow(itemStack('stone', 99, { components }))
      const slice = yield* makeSlice({ held })
      yield* requestDropSelectedItem(slice.state, 'whole-99', 'stack', { mode: 'survival', slotIndex: 27 })
      yield* slice.runInteractions()
      const drops = (yield* slice.snapshot()).state.items
      expect(drops).toHaveLength(1)
      expect(drops[0]?.behaviour.count).toBe(99)
      expect(drops[0]?.behaviour.itemComponents?.maxStackSize).toBe(99)
      expect((yield* slice.storage()).state.inventory.slots[27]).toBeUndefined()
      const first = drops[0]
      if (first === undefined) throw new Error('ninety-nine item stack was not dropped')
      yield* requestDroppedItemPickup(slice.state, {
        actor: EntityId('large-stack-picker'), tick: 1, currentFrame: 40, position: first.feetPosition, radius: 2,
      })
      yield* slice.step(0)
      expect((yield* slice.storage()).state.inventory.slots[0]).toEqual(held)
      expect((yield* slice.snapshot()).state.items).toEqual([])
    }),
  )

  const overBudgetSegments = [
    { name: 'huge X velocity', at: position(8, 65, 8), velocity: { x: 1e6, y: 0, z: 0 } },
    { name: 'huge Y velocity', at: position(8, 65, 8), velocity: { x: 0, y: 1e6, z: 0 } },
    { name: 'huge Z velocity', at: position(8, 65, 8), velocity: { x: 0, y: 0, z: 1e6 } },
    { name: 'unsafe starting cell', at: position(1e16, 65, 8), velocity: { x: 0, y: 0, z: 0 } },
    { name: 'unsafe ending cell', at: position(Number.MAX_SAFE_INTEGER - 1, 65, 8), velocity: { x: 64, y: 0, z: 0 } },
    { name: 'seventeen-cell span', at: position(8, 65, 8), velocity: { x: 340, y: 0, z: 0 } },
  ]
  for (const scenario of overBudgetSegments) {
    it.effect(`rejects ${scenario.name} before querying chunks or changing the stored stack`, () =>
      Effect.gen(function* () {
        const drop = thrownRecord('over-budget-motion', scenario.at, scenario.velocity)
        const slice = yield* makeSlice({ drops: { items: [drop] } })
        yield* Ref.set(slice.state.passiveInitialSpawnPending, false)
        const ownerBefore = yield* slice.snapshot()
        const worldBefore = yield* slice.storeCalls
        yield* slice.step()
        const ownerAfter = yield* slice.snapshot()
        expect(ownerAfter.state).toEqual(ownerBefore.state)
        expect(ownerAfter.revision).toBe(ownerBefore.revision)
        expect(yield* slice.storeCalls).toEqual(worldBefore)
        expect(yield* Ref.get(slice.state.operationFailures)).toContainEqual(expect.objectContaining({
          subject: 'DroppedItem', operation: 'CandidateBuild',
          error: { _tag: 'DroppedItemMotionFailure', reason: 'SegmentBudgetExceeded' },
        }))
      }),
    )
  }

  it.effect('allows an exact sixteen-cell segment and advances through its loaded chunks', () =>
    Effect.gen(function* () {
      const drop = thrownRecord('maximum-budget-motion', position(8, 65, 8), { x: 320, y: 0, z: 0 })
      const slice = yield* makeSlice({ drops: { items: [drop] }, loaded: ['0,0', '1,0'] })
      yield* Ref.set(slice.state.passiveInitialSpawnPending, false)
      const before = yield* slice.storeCalls
      yield* slice.step()
      expect((yield* slice.snapshot()).state.items[0]?.feetPosition.x).toBeCloseTo(24)
      expect((yield* slice.storeCalls).peeks).toBeGreaterThan(before.peeks)
      expect(yield* Ref.get(slice.state.operationFailures)).toEqual([])
    }),
  )

  it.effect('retains a component-bearing root stack after a partial pickup into a nearly full inventory', () =>
    Effect.gen(function* () {
      const customName = Result.getOrThrow(textComponent({ text: 'Named stone' }))
      const components = Result.getOrThrow(itemComponents('stone', { customName }))
      const stored = Result.getOrThrow(itemStack('stone', 63, { components }))
      const dropped = Result.getOrThrow(itemStack('stone', 64, { components }))
      const slots = emptySlots().map(() => Result.getOrThrow(itemStack('dirt', 64)))
      slots[0] = stored
      const drops: DroppedItemOwnerSnapshot = { items: [{
        id: EntityId('partial-component-stack'),
        feetPosition: position(8, 65, 8),
        dimension: 'overworld',
        behaviour: { _tag: 'DroppedItem', item: 'stone', count: StackCount(64), durability: null,
          ...Result.getOrThrow(droppedItemSpawnMetadataFromStack(dropped, null)),
        },
      }] }
      const slice = yield* makeSlice({ slots, drops })
      yield* requestDroppedItemPickup(slice.state, {
        actor: EntityId('partial-picker'), tick: 1, currentFrame: 40,
        position: position(8, 65, 8), radius: 2,
      })
      yield* slice.step(0)
      expect((yield* slice.storage()).state.inventory.slots[0])
        .toEqual(Result.getOrThrow(itemStack('stone', 64, { components })))
      const remainder = (yield* slice.snapshot()).state.items[0]
      expect(remainder?.behaviour.count).toBe(63)
      expect(remainder?.behaviour.customName).toEqual(customName)
      expect(remainder?.behaviour.itemComponents).toEqual(Result.getOrThrow(droppedItemSpawnMetadataFromStack(dropped, null)).itemComponents)
      expect(remainder).toBeDefined()
      if (remainder === undefined) throw new Error('partial pickup lost its remainder')
      expect(Object.hasOwn(remainder, 'stack')).toBe(false)
      expect(yield* drainDroppedItemPickupExecutions(slice.state)).toMatchObject([{
        outcome: { _tag: 'Completed', result: [{ accepted: 1 }] },
      }])
    }),
  )

  it.effect('keeps legacy and other-dimension records unchanged while advancing an active thrown item', () =>
    Effect.gen(function* () {
      const legacy: DroppedItemOwnerSnapshot['items'][number] = {
        id: EntityId('mixed-legacy'),
        feetPosition: position(8, 65, 8),
        behaviour: { _tag: 'DroppedItem', item: 'stone', count: StackCount(1), durability: null },
      }
      const remote = thrownRecord('mixed-nether', position(8, 65, 8), { x: 1, y: 2, z: 3 }, 'nether')
      const active = thrownRecord('mixed-active', position(8, 65, 8), { x: 1, y: 2, z: 3 })
      const slice = yield* makeSlice({ drops: { items: [legacy, remote, active] } })
      yield* slice.step()
      const after = (yield* slice.snapshot()).state.items
      expect(after[0]).toEqual(legacy)
      expect(after[1]).toEqual(remote)
      expect(after[2]?.feetPosition).not.toEqual(active.feetPosition)
      expect(after[2]?.behaviour.count).toBe(1)
    }),
  )

  it.effect('does not commit a motion update when every thrown item belongs to another dimension', () =>
    Effect.gen(function* () {
      const remote = thrownRecord('only-nether', position(8, 65, 8), { x: 1, y: 2, z: 3 }, 'nether')
      const slice = yield* makeSlice({ drops: { items: [remote] } })
      const before = yield* slice.snapshot()
      yield* slice.step()
      const after = yield* slice.snapshot()
      expect(after.state).toEqual(before.state)
      expect(after.revision).toBe(before.revision)
      expect(yield* Ref.get(slice.state.operationFailures)).toEqual([])
    }),
  )

  it.effect('rejects inconsistent player and dropped-owner revisions without changing a thrown item', () =>
    Effect.gen(function* () {
      const drop = thrownRecord('stale-motion-owner', position(8, 65, 8), { x: 1, y: 2, z: 3 })
      const slice = yield* makeSlice({
        drops: { items: [drop] },
        coordinator: (coordinator) => ({
          ...coordinator,
          snapshot: (ownerId, schema) => Effect.flatMap(coordinator.revision, (revision) =>
            Effect.map(coordinator.snapshot(ownerId, schema), (snapshot) =>
              ownerId === GAMEPLAY_DROPPED_ITEMS_OWNER_ID ? {
                ...snapshot,
                revision: Schema.decodeUnknownSync(WorldRevisionSchema)(revision + 1),
              } : snapshot)),

        }),
      })
      yield* slice.step()
      expect((yield* slice.snapshot()).state.items).toEqual([drop])
      expect(yield* Ref.get(slice.state.operationFailures)).toContainEqual(expect.objectContaining({
        subject: 'DroppedItem', operation: 'OwnerSnapshot',
        error: expect.objectContaining({ _tag: 'WorldRevisionConflict' }),
      }))
    }),
  )

  it.effect('pauses motion and reports a typed world-data fault for a corrupt block cell', () =>
    Effect.gen(function* () {
      const drop = thrownRecord('corrupt-cell-motion', position(8.5, 65.5, 8.5), { x: 1, y: 2, z: 3 })
      const slice = yield* makeSlice({ drops: { items: [drop] } })
      yield* injectRawBlockId(slice.store, blockPosition(8, 65, 8), BlockId(60_000))
      yield* slice.step()
      expect((yield* slice.snapshot()).state.items).toEqual([drop])
      expect((yield* Ref.get(slice.state.entityStageFaults)).pending).toContainEqual(expect.objectContaining({
        _tag: 'EntityWorldDataFault', source: 'DroppedItemMotion',
      }))
    }),
  )

  it.effect('pauses a thrown item when its swept path crosses an unloaded cell', () =>
    Effect.gen(function* () {
      const drop = thrownRecord('unloaded-motion', position(8, 65, 8), { x: 1, y: 2, z: 3 })
      const slice = yield* makeSlice({ drops: { items: [drop] }, loaded: [] })
      const before = yield* slice.snapshot()
      yield* slice.step()
      const after = yield* slice.snapshot()
      expect(after.state).toEqual(before.state)
      expect(after.revision).toBe(before.revision)
    }),
  )

  it.effect('keeps an item above the build height moving without stalling healthy items', () =>
    Effect.gen(function* () {
      const high = thrownRecord('above-build-height', position(8, 255.9, 8), { x: 0, y: 10, z: 0 })
      const healthy = thrownRecord('healthy-batch-item', position(8, 65, 8), { x: 2, y: 2, z: 0 })
      const slice = yield* makeSlice({ drops: { items: [high, healthy] } })
      yield* slice.step()
      const after = (yield* slice.snapshot()).state.items
      expect(after[0]?.feetPosition.y).toBeGreaterThan(256)
      expect(after[1]?.feetPosition.x).toBeGreaterThan(healthy.feetPosition.x)
      expect(after.map((drop) => drop.behaviour.count)).toEqual([1, 1])
      expect(yield* Ref.get(slice.state.operationFailures)).toEqual([])
      expect(yield* drainDroppedItemMotionEvents(slice.state)).toEqual([])
    }),
  )

  const STONE = Option.getOrThrow(blockIdOf('stone'))
  const buried = thrownRecord('embedded-motion', position(8.5, 64.5, 8.5), { x: 6, y: 0, z: 0 })
  const around = (x: number, y: number, z: number) => [
    blockPosition(x, y, z), blockPosition(x - 1, y, z), blockPosition(x + 1, y, z),
    blockPosition(x, y, z - 1), blockPosition(x, y, z + 1), blockPosition(x, y + 1, z), blockPosition(x, y - 1, z),
  ]
  const stoneAt = (positions: ReadonlyArray<BlockPosition>) => world(positions.map((at) => [at, STONE] as const))
  const groundCells = Array.from({ length: 25 }, (_, index) => blockPosition(6 + index % 5, 63, 6 + Math.floor(index / 5)))

  it.effect('moves an item out of a block placed on it and records no failure', () =>
    Effect.gen(function* () {
      const slice = yield* makeSlice({
        drops: { items: [buried] },
        blocks: stoneAt([...groundCells, blockPosition(8, 64, 8)]),
      })
      yield* slice.step()
      const freed = (yield* slice.snapshot()).state.items[0]
      expect(freed?.feetPosition).toEqual(position(8.5, 64.5, 7.999))
      expect(freed?.velocity).toEqual({ x: 0, y: 0, z: 0 })
      expect(freed?.behaviour).toEqual(buried.behaviour)
      for (let tick = 1; tick < 200; tick += 1) yield* slice.step()
      const rested = (yield* slice.snapshot()).state.items
      expect(rested).toHaveLength(1)
      expect(rested[0]?.feetPosition.y).toBeCloseTo(64, 1)
      expect(yield* Ref.get(slice.state.operationFailures)).toEqual([])
    }),
  )

  it.effect('leaves the block through the nearest open face', () =>
    Effect.gen(function* () {
      const nearTop = { ...buried, feetPosition: position(8.5, 64.9, 8.5) }
      const slice = yield* makeSlice({ drops: { items: [nearTop] }, blocks: stoneAt([blockPosition(8, 64, 8)]) })
      yield* slice.step()
      expect((yield* slice.snapshot()).state.items[0]?.feetPosition).toEqual(position(8.5, 65.001, 8.5))
    }),
  )

  it.effect('holds a fully enclosed item still without a failure or a repeated commit', () =>
    Effect.gen(function* () {
      const slice = yield* makeSlice({ drops: { items: [buried] }, blocks: stoneAt(around(8, 64, 8)) })
      yield* slice.step()
      const held = yield* slice.snapshot()
      expect(held.state.items).toEqual([{ ...buried, velocity: { x: 0, y: 0, z: 0 } }])
      for (let tick = 1; tick < 200; tick += 1) yield* slice.step()
      expect((yield* slice.snapshot()).revision).toBe(held.revision)
      expect(yield* Ref.get(slice.state.operationFailures)).toEqual([])
    }),
  )

  it.effect('does not push an embedded item into an unloaded cell', () =>
    Effect.gen(function* () {
      const edge = { ...buried, feetPosition: position(8.5, 64.5, 0.5) }
      const slice = yield* makeSlice({
        drops: { items: [edge] },
        blocks: stoneAt(around(8, 64, 0).filter(({ z }) => z >= 0)),
      })
      yield* slice.step()
      expect((yield* slice.snapshot()).state.items[0]?.feetPosition).toEqual(edge.feetPosition)
      expect(yield* Ref.get(slice.state.operationFailures)).toEqual([])
    }),
  )

  it.effect('pauses an embedded item and reports the corrupt neighbouring cell once', () =>
    Effect.gen(function* () {
      const slice = yield* makeSlice({
        drops: { items: [buried] },
        blocks: stoneAt([blockPosition(8, 64, 8)]),
      })
      yield* injectRawBlockId(slice.store, blockPosition(8, 64, 7), BlockId(60_000))
      yield* slice.step()
      yield* slice.step()
      expect((yield* slice.snapshot()).state.items).toEqual([buried])
      expect((yield* Ref.get(slice.state.entityStageFaults)).pending).toEqual([expect.objectContaining({
        _tag: 'EntityWorldDataFault', source: 'DroppedItemMotion',
      })])
      expect(yield* Ref.get(slice.state.operationFailures)).toEqual([])
    }),
  )

  it.effect('rests a fully enclosed item and lets it fall again once the block is gone', () =>
    Effect.gen(function* () {
      const drop = buried
      const slice = yield* makeSlice({ drops: { items: [drop] }, blocks: stoneAt(around(8, 64, 8)) })
      yield* slice.step()
      const resting = yield* slice.snapshot()
      expect(resting.state.items).toEqual([{ ...drop, velocity: { x: 0, y: 0, z: 0 } }])
      yield* slice.step()
      expect((yield* slice.snapshot()).revision).toBe(resting.revision)
      expect(yield* Ref.get(slice.state.operationFailures)).toEqual([])

      yield* slice.store.setBlock(blockPosition(8, 64, 8), AIR_BLOCK_ID)
      yield* slice.step()
      expect((yield* slice.snapshot()).state.items[0]?.feetPosition.y).toBeLessThan(drop.feetPosition.y)
    }),
  )

  it.effect('stops normal velocity at an X-facing wall while retaining the stack and tangential velocity', () =>
    Effect.gen(function* () {
      const drop = thrownRecord('x-wall-motion', position(8, 65.5, 8.5), { x: -6, y: 2, z: 1 })
      const slice = yield* makeSlice({
        drops: { items: [drop] },
        blocks: world([[blockPosition(7, 65, 8), Option.getOrThrow(blockIdOf('stone'))]]),
      })
      yield* slice.step()
      const after = (yield* slice.snapshot()).state.items[0]
      expect(after?.velocity?.x).toBe(0)
      expect(after?.velocity?.z).toBe(0.98)
      expect(after?.feetPosition.x).toBeGreaterThan(8)
      expect(after?.behaviour.count).toBe(1)
    }),
  )

  const directions: ReadonlyArray<Readonly<{
    name: string
    yaw: number
    pitch: number
    x: number
    z: number
  }>> = [
    { name: 'north', yaw: 0, pitch: 0, x: 0, z: -6 },
    { name: 'west', yaw: Math.PI / 2, pitch: 0, x: -6, z: 0 },
    { name: 'south', yaw: Math.PI, pitch: 0, x: 0, z: 6 },
    { name: 'upward', yaw: 0, pitch: Math.PI / 6, x: 0, z: -6 * Math.cos(Math.PI / 6) },
  ]
  for (const direction of directions) {
    it.effect(`throws ${direction.name} from the player's current look and advances the owner position`, () =>
      Effect.gen(function* () {
        const slice = yield* makeSlice({
          pose: { ...pose, yawRadians: direction.yaw, pitchRadians: direction.pitch },
        })
        yield* slice.drop()
        const before = (yield* slice.snapshot()).state.items[0]
        expect(before).toBeDefined()
        if (before === undefined) throw new Error('drop request produced no entity')
        expect(before.feetPosition).toEqual(position(8, 65.32, 8))
        expect(before.velocity?.x).toBeCloseTo(direction.x)
        expect(before.velocity?.z).toBeCloseTo(direction.z)
        expect(before.velocity?.y).toBeCloseTo(2 + Math.sin(direction.pitch) * 6)
        expect(before.dimension).toBe('overworld')
        expect(Object.hasOwn(before, 'stack')).toBe(false)
        expect(before.behaviour.itemComponents).toEqual(Result.getOrThrow(droppedItemSpawnMetadataFromStack(Result.getOrThrow(itemStack('stone', 1)), null)).itemComponents)
        yield* slice.step()
        const after = (yield* slice.snapshot()).state.items[0]
        expect(after).toBeDefined()
        if (after === undefined) throw new Error('entity frame lost the dropped stack')
        expect(after.id).toBe(before.id)
        expect(after.behaviour.count).toBe(1)
        expect(after.feetPosition.y).toBeGreaterThan(before.feetPosition.y)
        if (direction.x < -1) expect(after.feetPosition.x).toBeLessThan(before.feetPosition.x)
        if (direction.z < -1) expect(after.feetPosition.z).toBeLessThan(before.feetPosition.z)
        if (direction.z > 1) expect(after.feetPosition.z).toBeGreaterThan(before.feetPosition.z)
        expect(yield* Ref.get(slice.state.operationFailures)).toEqual([])
      }),
    )
  }

  it.effect('preserves component-bearing tool metadata and durability through drop and pickup', () =>
    Effect.gen(function* () {
      const enchantments = Result.getOrThrow(enchantmentsComponent({ 'minecraft:mending': 1 }))
      const components = Result.getOrThrow(itemComponents('diamond_pickaxe', { enchantments }))
      const held = Result.getOrThrow(itemStack('diamond_pickaxe', 1, { components }))
      const slots = [...emptySlots()]
      slots[27] = held
      const storage = storageFromInventory({ slots })
      const wear = [...storage.inventoryDurability]
      wear[27] = Result.getOrThrow(durability(37, 1561))
      const slice = yield* makeSlice({ held, pose: { ...pose, yawRadians: 0.2, pitchRadians: 0.1 }, storage: { ...storage, inventoryDurability: wear } })
      const before = (yield* slice.storage()).state.inventoryDurability[27]
      yield* slice.drop()
      const drop = (yield* slice.snapshot()).state.items[0]
      expect(drop).toBeDefined()
      if (drop === undefined) throw new Error('component-bearing drop is missing')
      expect(Object.hasOwn(drop, 'stack')).toBe(false)
      expect(drop.behaviour.enchantments).toEqual([{ id: 'mending', level: 1 }])
      expect(drop.behaviour.durability).toEqual(before)
      yield* requestDroppedItemPickup(slice.state, {
        actor: EntityId('metadata-picker'), tick: 1,
        position: drop.feetPosition, radius: 2, currentFrame: 40,
      })
      yield* slice.step(0)
      const after = (yield* slice.storage()).state
      expect(after.inventory.slots.find((stored) => stored !== undefined)).toEqual(held)
      const returnedIndex = after.inventory.slots.findIndex((stored) => stored?.item === 'diamond_pickaxe')
      expect(after.inventoryDurability[returnedIndex]).toEqual(before)
      expect((yield* slice.snapshot()).state.items).toEqual([])
    }),
  )

  it.effect('restores velocity and stack metadata from the dropped owner snapshot before the next frame', () =>
    Effect.gen(function* () {
      const slice = yield* makeSlice({ pose: { ...pose, yawRadians: 0.2, pitchRadians: 0.1 } })
      yield* slice.drop()
      yield* slice.step()
      const saved = (yield* slice.snapshot()).state
      const restored = Schema.decodeUnknownSync(DroppedItemOwnerSnapshotSchema)(
        JSON.parse(JSON.stringify(Schema.encodeSync(DroppedItemOwnerSnapshotSchema)(saved))),
      )
      expect(restored).toEqual(saved)
      const resumed = yield* makeSlice({ drops: restored })
      yield* resumed.step()
      const next = (yield* resumed.snapshot()).state.items[0]
      const previous = saved.items[0]
      expect(next).toBeDefined()
      expect(previous).toBeDefined()
      if (next === undefined || previous === undefined) throw new Error('persisted drop is missing')
      expect(next.id).toBe(previous.id)
      expect(next.feetPosition.z).toBeLessThan(previous.feetPosition.z)
      expect(next.behaviour.itemComponents).toEqual(previous.behaviour.itemComponents)
      // A new session restarts the tick counter, so the saved pickup tick (40) is discarded on restore.
      expect(previous.behaviour.eligibleFromFrame).toBe(40)
      const { eligibleFromFrame: _discarded, ...withoutDelay } = previous.behaviour
      expect(next.behaviour).toEqual(withoutDelay)
    }),
  )

  it.effect('prevents pickup until the existing frame delay expires, then collects exactly once', () =>
    Effect.gen(function* () {
      const slice = yield* makeSlice()
      yield* slice.drop()
      const drop = (yield* slice.snapshot()).state.items[0]
      expect(drop).toBeDefined()
      if (drop === undefined) throw new Error('drop request produced no entity')
      const eligible = drop.behaviour.eligibleFromFrame
      expect(eligible).toBe(40)
      if (eligible === undefined) throw new Error('throw has no pickup delay')
      const pickup = {
        actor: EntityId('throw-picker'),
        tick: 1,
        position: drop.feetPosition,
        radius: 2,
      }
      yield* Ref.set(slice.state.tickCount, eligible - 1)
      yield* requestDroppedItemPickup(slice.state, pickup)
      yield* slice.step(0)
      expect((yield* slice.snapshot()).state.items).toHaveLength(1)
      expect((yield* slice.storage()).state.inventory.slots[27]?.count).toBe(2)
      expect(yield* drainDroppedItemPickupExecutions(slice.state)).toMatchObject([{
        outcome: { _tag: 'Completed', result: [] },
      }])
      yield* Ref.set(slice.state.tickCount, eligible)
      yield* requestDroppedItemPickup(slice.state, { ...pickup, tick: 2 })
      yield* slice.step(0)
      expect((yield* slice.snapshot()).state.items).toEqual([])
      const total = (yield* slice.storage()).state.inventory.slots.reduce(
        (sum, stored) => sum + (stored === undefined ? 0 : stored.count), 0,
      )
      expect(total).toBe(3)
      expect(yield* drainDroppedItemPickupExecutions(slice.state)).toMatchObject([{
        outcome: { _tag: 'Completed', result: [{ accepted: 1 }] },
      }])
      yield* requestDroppedItemPickup(slice.state, { ...pickup, tick: 3, currentFrame: eligible + 1 })
      yield* slice.step(0)
      expect((yield* slice.snapshot()).state.items).toEqual([])
      expect((yield* slice.storage()).state.inventory.slots.reduce(
        (sum, stored) => sum + (stored === undefined ? 0 : stored.count), 0,
      )).toBe(3)
    }),
  )

  it.effect('stops against a side wall and continues falling without losing its stack', () =>
    Effect.gen(function* () {
      const slice = yield* makeSlice({
        blocks: world([[blockPosition(8, 65, 7), Option.getOrThrow(blockIdOf('stone'))]]),
      })
      yield* slice.drop()
      yield* slice.step()
      const stopped = (yield* slice.snapshot()).state.items[0]
      expect(stopped).toBeDefined()
      if (stopped === undefined) throw new Error('colliding drop is missing')
      expect(stopped.feetPosition.z).toBeGreaterThanOrEqual(8)
      expect(stopped.behaviour.count).toBe(1)
      for (let frame = 0; frame < 10; frame += 1) yield* slice.step()
      const falling = (yield* slice.snapshot()).state.items[0]
      expect(falling).toBeDefined()
      if (falling === undefined) throw new Error('colliding drop lost its stack')
      expect(falling.feetPosition.z).toBeGreaterThanOrEqual(8)
      expect(falling.feetPosition.y).toBeLessThan(stopped.feetPosition.y)
      expect(falling.behaviour.count).toBe(1)
    }),
  )

  it.effect('drops a newly spawned stationary item onto a floor', () =>
    Effect.gen(function* () {
      const drops = Result.getOrThrow(appendDroppedItemSpawns({ items: [] }, [{
        item: 'stone', count: 1, at: position(8.5, 66, 8.5), dimension: 'overworld',
      }], Schema.decodeUnknownSync(WorldRevisionSchema)(0)))
      const slice = yield* makeSlice({ drops,
        blocks: world([[blockPosition(8, 63, 8), Option.getOrThrow(blockIdOf('stone'))]]) })
      yield* slice.step()
      expect((yield* slice.snapshot()).state.items[0]?.feetPosition.y).toBeLessThan(66)
      for (let frame = 0; frame < 25; frame += 1) yield* slice.step()
      const landed = (yield* slice.snapshot()).state.items[0]
      expect(landed?.feetPosition.y).toBeCloseTo(64.001)
      expect(landed?.velocity?.y).toBe(0)
      expect(landed?.behaviour).toMatchObject({ item: 'stone', count: 1 })
      expect(yield* Ref.get(slice.state.operationFailures)).toEqual([])
    }),
  )

  it.effect('settles an item already on a floor with zero vertical velocity after gravity contact', () =>
    Effect.gen(function* () {
      const drops: DroppedItemOwnerSnapshot = {
        items: [{
          id: EntityId('floor-initial-contact'),
          feetPosition: position(8.5, 64, 8.5),
          dimension: 'overworld',
          velocity: { x: 0, y: 0, z: 0 },
                  behaviour: { _tag: 'DroppedItem', item: 'stone', count: StackCount(1), durability: null },
        }],
      }
      const slice = yield* makeSlice({
        drops,
        blocks: world([[blockPosition(8, 63, 8), Option.getOrThrow(blockIdOf('stone'))]]),
      })
      yield* slice.step()
      const resting = (yield* slice.snapshot()).state.items[0]
      expect(resting).toBeDefined()
      if (resting === undefined) throw new Error('initial floor contact lost its stack')
      expect(resting.feetPosition.y).toBeGreaterThanOrEqual(64)
      expect(resting.velocity).toEqual({ x: 0, y: 0, z: 0 })
      for (let frame = 0; frame < 10; frame += 1) yield* slice.step()
      expect((yield* slice.snapshot()).state.items[0]).toEqual(resting)
      expect(yield* Ref.get(slice.state.operationFailures)).toEqual([])
    }),
  )

  it.effect('recovers the touched wall face instead of an unrelated swept box sharing its coordinate', () =>
    Effect.gen(function* () {
      const drops: DroppedItemOwnerSnapshot = {
        items: [{
          id: EntityId('wall-face-disambiguation'),
          feetPosition: position(8 + 1e-10, 64.5, 8),
          dimension: 'overworld',
          velocity: { x: -6, y: 2, z: -20 },
                  behaviour: { _tag: 'DroppedItem', item: 'stone', count: StackCount(1), durability: null },
        }],
      }
      const slice = yield* makeSlice({
        drops,
        blocks: world([
          [blockPosition(7, 64, 6), Option.getOrThrow(blockIdOf('stone'))],
          [blockPosition(8, 64, 7), Option.getOrThrow(blockIdOf('stone'))],
        ]),
      })
      yield* slice.step(0.2)
      const bounced = (yield* slice.snapshot()).state.items[0]
      expect(bounced).toBeDefined()
      if (bounced === undefined) throw new Error('wall contact lost its stack')
      expect(bounced.velocity?.x).toBeLessThan(0)
      expect(bounced.velocity?.z).toBe(0)
      expect(bounced.feetPosition.z).toBeGreaterThan(8)
      expect(yield* Ref.get(slice.state.operationFailures)).toEqual([])
    }),
  )

  it.effect('uses ordinary stone ground friction without reflecting vertical velocity', () =>
    Effect.gen(function* () {
      const drop = thrownRecord('ground-friction', position(8.5, 64, 8.5), { x: 4, y: 0, z: 0 })
      const slice = yield* makeSlice({
        drops: { items: [drop] },
        blocks: world([[blockPosition(8, 63, 8), Option.getOrThrow(blockIdOf('stone'))]]),
      })
      yield* slice.step()
      const after = (yield* slice.snapshot()).state.items[0]
      expect(after?.velocity?.x).toBeCloseTo(2.352)
      expect(after?.velocity?.y).toBe(0)
      expect(after?.feetPosition.y).toBeGreaterThanOrEqual(64)
    }),
  )

  it.effect('uses the contacted ice surface at a voxel seam instead of reading the adjacent stone cell', () =>
    Effect.gen(function* () {
      const drop = thrownRecord('surface-provenance', position(8.5, 64.1, 8.5), { x: 10, y: -1.2, z: 0 })
      const slice = yield* makeSlice({
        drops: { items: [drop] },
        blocks: world([
          [blockPosition(8, 63, 8), Option.getOrThrow(blockIdOf('ice'))],
          [blockPosition(9, 63, 8), Option.getOrThrow(blockIdOf('stone'))],
        ]),
      })
      yield* slice.step()
      const after = (yield* slice.snapshot()).state.items[0]
      expect(after?.feetPosition.x).toBeCloseTo(9)
      expect(after?.velocity?.x).toBeCloseTo(9.604)
      expect(after?.velocity?.y).toBe(0)
    }),
  )

  it.effect('uses the supported ice slipperiness instead of ordinary ground friction', () =>
    Effect.gen(function* () {
      const drop = thrownRecord('ice-friction', position(8.5, 64, 8.5), { x: 4, y: 0, z: 0 })
      const slice = yield* makeSlice({
        drops: { items: [drop] },
        blocks: world([[blockPosition(8, 63, 8), Option.getOrThrow(blockIdOf('ice'))]]),
      })
      yield* slice.step()
      const after = (yield* slice.snapshot()).state.items[0]
      expect(after?.velocity?.x).toBeCloseTo(3.8416)
      expect(after?.velocity?.y).toBe(0)
    }),
  )

  it.effect('resumes gravity when the block supporting a stationary thrown item is removed', () =>
    Effect.gen(function* () {
      const drop = thrownRecord('support-removal', position(8.5, 64, 8.5), { x: 0, y: 0, z: 0 })
      const slice = yield* makeSlice({
        drops: { items: [drop] },
        blocks: world([[blockPosition(8, 63, 8), Option.getOrThrow(blockIdOf('stone'))]]),
      })
      yield* slice.step()
      const resting = (yield* slice.snapshot()).state.items[0]
      expect(resting?.velocity).toEqual({ x: 0, y: 0, z: 0 })
      if (resting === undefined) throw new Error('stationary throw is missing')
      yield* slice.store.setBlock(blockPosition(8, 63, 8), Option.getOrThrow(blockIdOf('air')))
      yield* slice.step()
      const falling = (yield* slice.snapshot()).state.items[0]
      expect(falling?.feetPosition.y).toBeLessThan(resting.feetPosition.y)
      expect(falling?.velocity?.y).toBeLessThan(0)
      expect(falling?.behaviour.count).toBe(1)
    }),
  )

  it.effect('lands on a solid floor and settles without dropping the stack through it', () =>
    Effect.gen(function* () {
      const floor = world(Array.from(
        { length: 16 },
        (_, z): readonly [BlockPosition, BlockId] =>
          [blockPosition(8, 63, z), Option.getOrThrow(blockIdOf('stone'))],
      ))
      const slice = yield* makeSlice({ blocks: floor })
      yield* slice.drop()
      for (let frame = 0; frame < 80; frame += 1) yield* slice.step()
      const resting = (yield* slice.snapshot()).state.items[0]
      expect(resting).toBeDefined()
      if (resting === undefined) throw new Error('landed drop is missing')
      expect(resting.feetPosition.y).toBeCloseTo(64)
      expect(resting.behaviour.count).toBe(1)
      for (let frame = 0; frame < 10; frame += 1) yield* slice.step()
      expect((yield* slice.snapshot()).state.items[0]?.feetPosition).toEqual(resting.feetPosition)
    }),
  )

  it.effect('REGRESSION: two real throws that land side by side merge into one stack with the later pickup delay', () =>
    Effect.gen(function* () {
      // Same floor as the landing test above.
      const floor = world(Array.from(
        { length: 16 },
        (_, z): readonly [BlockPosition, BlockId] =>
          [blockPosition(8, 63, z), Option.getOrThrow(blockIdOf('stone'))],
      ))
      const slice = yield* makeSlice({ blocks: floor })
      yield* slice.drop()
      // A later tick gives the second throw a later pickup delay (50 instead of 40).
      yield* Ref.set(slice.state.tickCount, 10)
      yield* slice.drop()
      expect((yield* slice.snapshot()).state.items).toHaveLength(2)
      // Both throws leave the same pose with the same velocity, so they fly and land together.
      // The landing test rests within 80 frames, with a speed far below 1e-6 on every axis,
      // so 80 is a safe bound; the loop stops at the first frame that merged.
      let frames = 0
      while ((yield* slice.snapshot()).state.items.length > 1 && frames < 80) {
        yield* slice.step()
        frames += 1
      }
      const { items } = (yield* slice.snapshot()).state
      expect(items).toHaveLength(1)
      expect(items[0]?.behaviour).toMatchObject({ item: 'stone', count: 2, eligibleFromFrame: 50 })
      expect(items[0]?.feetPosition.y).toBeCloseTo(64)
      expect(yield* Ref.get(slice.state.operationFailures)).toEqual([])
    }),
  )

  it.effect('keeps a preexisting drop without throw velocity at its original position', () =>
    Effect.gen(function* () {
      const drops: DroppedItemOwnerSnapshot = {
        items: [{
          id: EntityId('legacy-drop'),
          feetPosition: position(8, 65, 8),
          behaviour: { _tag: 'DroppedItem', item: 'stone', count: StackCount(2), durability: null },
        }],
      }
      const slice = yield* makeSlice({ drops })
      yield* slice.step()
      yield* slice.step()
      expect((yield* slice.snapshot()).state).toEqual(drops)
    }),
  )
})

const stationaryRecord = (
  id: string,
  at: ReturnType<typeof position>,
  count: number,
  // `dimension` defaults to the overworld; `null` builds a record without one.
  extra: Readonly<{ item?: ItemType; eligibleFromFrame?: number; dimension?: Dimension | null }> = {},
): DroppedItemOwnerSnapshot['items'][number] => ({
  id: EntityId(id),
  feetPosition: at,
  ...(extra.dimension === null ? {} : { dimension: extra.dimension === undefined ? 'overworld' : extra.dimension }),
  behaviour: {
    _tag: 'DroppedItem', item: extra.item === undefined ? 'stone' : extra.item, count: StackCount(count), durability: null,
    ...(extra.eligibleFromFrame === undefined ? {} : { eligibleFromFrame: extra.eligibleFromFrame }),
  },
})

const totalCount = (items: DroppedItemOwnerSnapshot['items']): number =>
  items.reduce((sum, { behaviour }) => sum + behaviour.count, 0)

describe('dropped item merge pass', () => {
  it.effect('publishes merge identities only after a successful commit', () => Effect.gen(function* () {
    const drops = { items: [stationaryRecord('old', position(8, 65, 8), 63), stationaryRecord('death', position(8.1, 65, 8), 5)] }
    const success = yield* makeSlice({ drops })
    yield* success.step(0)
    expect(yield* drainDroppedItemMergeEvents(success.state)).toEqual([
      { sourceId: EntityId('death'), targetId: EntityId('old'), sourceRemaining: true },
    ])
    expect(yield* drainDroppedItemMergeEvents(success.state)).toEqual([])
    const failed = yield* makeSlice({ drops, coordinator: (coordinator) => ({
      ...coordinator,
      commit: (request) => coordinator.commit({ ...request, expectedRevision: Schema.decodeUnknownSync(WorldRevisionSchema)(999) }),
    }) })
    yield* failed.step(0)
    expect(yield* drainDroppedItemMergeEvents(failed.state)).toEqual([])
    expect((yield* failed.snapshot()).state.items).toEqual(drops.items)
  }))

  it.effect('reports multiple sources in commit order', () => Effect.gen(function* () {
    const slice = yield* makeSlice({ drops: { items: [
      stationaryRecord('old', position(8, 65, 8), 1),
      stationaryRecord('death-a', position(8.1, 65, 8), 2),
      stationaryRecord('death-b', position(8.2, 65, 8), 3),
    ] } })
    yield* slice.step(0)
    const events: ReadonlyArray<DroppedItemMerge> = yield* drainDroppedItemMergeEvents(slice.state)
    expect(events).toEqual([
      { sourceId: EntityId('death-a'), targetId: EntityId('old'), sourceRemaining: false },
      { sourceId: EntityId('death-b'), targetId: EntityId('old'), sourceRemaining: false },
    ])
    expect((yield* slice.snapshot()).state.items.map(({ id, behaviour }) => [id, behaviour.count])).toEqual([[EntityId('old'), 6]])
  }))

  it.effect('reports one source split between two targets', () => Effect.gen(function* () {
    const slice = yield* makeSlice({ drops: { items: [
      stationaryRecord('old-a', position(8, 65, 8), 63),
      stationaryRecord('old-b', position(9.4, 65, 8), 60),
      stationaryRecord('death', position(8.7, 65, 8), 5),
    ] } })
    yield* slice.step(0)
    expect(yield* drainDroppedItemMergeEvents(slice.state)).toEqual([
      { sourceId: EntityId('death'), targetId: EntityId('old-a'), sourceRemaining: true },
      { sourceId: EntityId('death'), targetId: EntityId('old-b'), sourceRemaining: false },
    ])
    expect((yield* slice.snapshot()).state.items.map(({ id, behaviour }) => [id, behaviour.count])).toEqual([
      [EntityId('old-a'), 64], [EntityId('old-b'), 64],
    ])
  }))

  it.effect('reports consecutive merges across ticks', () => Effect.gen(function* () {
    const slice = yield* makeSlice({ drops: { items: [
      stationaryRecord('old', position(8, 65, 8), 63),
      stationaryRecord('death', position(8.1, 65, 8), 5),
    ] } })
    yield* slice.step(0)
    expect(yield* drainDroppedItemMergeEvents(slice.state)).toEqual([
      { sourceId: EntityId('death'), targetId: EntityId('old'), sourceRemaining: true },
    ])
    const afterFirst = (yield* slice.snapshot()).state.items
    yield* slice.seed([stationaryRecord('new-target', position(8.1, 65, 8), 60), ...afterFirst])
    yield* slice.step(0)
    expect(yield* drainDroppedItemMergeEvents(slice.state)).toEqual([
      { sourceId: EntityId('old'), targetId: EntityId('new-target'), sourceRemaining: true },
      { sourceId: EntityId('death'), targetId: EntityId('old'), sourceRemaining: false },
    ])
    expect((yield* slice.snapshot()).state.items.map(({ id, behaviour }) => [id, behaviour.count])).toEqual([
      [EntityId('new-target'), 64], [EntityId('old'), 64],
    ])
    yield* slice.step(0)
    expect(yield* drainDroppedItemMergeEvents(slice.state)).toEqual([])
  }))

  it.effect('reports a merged target becoming the source of the next merge', () => Effect.gen(function* () {
    const slice = yield* makeSlice({ drops: { items: [
      stationaryRecord('old', position(8, 65, 8), 2),
      stationaryRecord('death', position(8.1, 65, 8), 3),
    ] } })
    yield* slice.step(0)
    expect(yield* drainDroppedItemMergeEvents(slice.state)).toEqual([
      { sourceId: EntityId('death'), targetId: EntityId('old'), sourceRemaining: false },
    ])
    const afterFirst = (yield* slice.snapshot()).state.items
    yield* slice.seed([stationaryRecord('new-target', position(8.1, 65, 8), 1), ...afterFirst])
    yield* slice.step(0)
    expect(yield* drainDroppedItemMergeEvents(slice.state)).toEqual([
      { sourceId: EntityId('old'), targetId: EntityId('new-target'), sourceRemaining: false },
    ])
    expect((yield* slice.snapshot()).state.items.map(({ id, behaviour }) => [id, behaviour.count])).toEqual([
      [EntityId('new-target'), 6],
    ])
  }))

  it.effect('publishes pickup for the merged target', () => Effect.gen(function* () {
    const slice = yield* makeSlice({ drops: { items: [
      stationaryRecord('old', position(8, 65, 8), 2),
      stationaryRecord('death', position(8.1, 65, 8), 3),
    ] } })
    yield* slice.step(0)
    expect(yield* drainDroppedItemMergeEvents(slice.state)).toEqual([
      { sourceId: EntityId('death'), targetId: EntityId('old'), sourceRemaining: false },
    ])
    yield* requestDroppedItemPickup(slice.state, {
      actor: EntityId('merge-picker'), tick: 1, currentFrame: 40, position: position(8, 65, 8), radius: 2,
    })
    yield* slice.step(0)
    expect((yield* slice.snapshot()).state.items).toEqual([])
    expect(yield* drainDroppedItemPickupExecutions(slice.state)).toMatchObject([{
      outcome: { _tag: 'Completed', result: [{ source: EntityId('old'), accepted: 5,
        event: { _tag: 'ItemPickedUp', source: { _tag: 'DroppedItem', id: EntityId('old') } } }] },
    }])
    expect(yield* drainDroppedItemMergeEvents(slice.state)).toEqual([])
  }))

  it.effect('publishes despawn for the merged target', () => Effect.gen(function* () {
    const slice = yield* makeSlice({ drops: { items: [
      stationaryRecord('old', position(8, 65, 8), 2),
      stationaryRecord('death', position(8.1, 65, 8), 3),
    ] } })
    yield* slice.step(0)
    expect(yield* drainDroppedItemMergeEvents(slice.state)).toEqual([
      { sourceId: EntityId('death'), targetId: EntityId('old'), sourceRemaining: false },
    ])
    const merged = (yield* slice.snapshot()).state.items[0]
    if (merged === undefined) throw new Error('merged target missing')
    yield* slice.seed([{ ...merged, feetPosition: position(8, -65, 8), velocity: { x: 0, y: 0, z: 0 } }])
    yield* slice.step()
    expect((yield* slice.snapshot()).state.items).toEqual([])
    expect(yield* drainDroppedItemMotionEvents(slice.state)).toEqual([
      { _tag: 'DroppedItemDespawned', entityId: EntityId('old'), dimension: 'overworld', reason: 'Void' },
    ])
    expect(yield* drainDroppedItemMergeEvents(slice.state)).toEqual([])
  }))

  it.effect('REGRESSION: two identical drops 0.5 blocks apart merge in one tick instead of piling up', () =>
    Effect.gen(function* () {
      const first = stationaryRecord('merge-a', position(8, 65, 8), 3)
      const second = stationaryRecord('merge-b', position(8.5, 65, 8), 4)
      const slice = yield* makeSlice({ drops: { items: [first, second] } })
      const before = yield* slice.snapshot()
      yield* slice.step()
      const after = yield* slice.snapshot()
      expect(after.state.items).toHaveLength(1)
      expect(after.state.items[0]).toMatchObject({ id: first.id, behaviour: { item: 'stone', count: 7 } })
      expect(after.state.items[0]?.feetPosition.x).toBeCloseTo(8 + 0.5 * 4 / 7)
      expect(totalCount(after.state.items)).toBe(totalCount(before.state.items))
      expect(after.revision).toBe(before.revision + 1)
      expect(Result.isSuccess(Schema.decodeUnknownResult(DroppedItemOwnerSnapshotSchema)(after.state))).toBe(true)
      expect(yield* Ref.get(slice.state.operationFailures)).toEqual([])
      yield* slice.step()
      expect((yield* slice.snapshot()).revision).toBe(after.revision)
    }),
  )

  it.effect('leaves the overflow of a merge at the stack limit as its own schema-valid record', () =>
    Effect.gen(function* () {
      const slice = yield* makeSlice({
        drops: { items: [
          stationaryRecord('overflow-a', position(8, 65, 8), 60),
          stationaryRecord('overflow-b', position(8.25, 65, 8), 10),
        ] },
      })
      yield* slice.step()
      const { items } = (yield* slice.snapshot()).state
      expect(items.map(({ id, behaviour }) => [id, behaviour.count])).toEqual([
        [EntityId('overflow-a'), 64], [EntityId('overflow-b'), 6],
      ])
      expect(yield* Ref.get(slice.state.operationFailures)).toEqual([])
    }),
  )

  it.effect('does not commit when nothing is close enough, identical, or stationary', () =>
    Effect.gen(function* () {
      const slice = yield* makeSlice({
        drops: { items: [
          stationaryRecord('apart-a', position(8, 65, 8), 1),
          stationaryRecord('apart-b', position(9.5, 65, 8), 1),
          stationaryRecord('other-item', position(8.1, 65, 8), 1, { item: 'stick' }),
          stationaryRecord('other-dimension', position(8.2, 65, 8), 1, { dimension: 'nether' }),
          thrownRecord('flying', position(8.3, 65, 8), { x: 1, y: 0, z: 0 }),
        ] },
      })
      const before = yield* slice.snapshot()
      yield* slice.step(0)
      const after = yield* slice.snapshot()
      expect(after.revision).toBe(before.revision)
      expect(after.state).toEqual(before.state)
    }),
  )

  it.effect('keeps the later pickup delay on the merged record and honours it', () =>
    Effect.gen(function* () {
      const slice = yield* makeSlice()
      yield* slice.seed([
        stationaryRecord('delay-a', position(8, 64, 8), 3, { eligibleFromFrame: 5 }),
        stationaryRecord('delay-b', position(8.2, 64, 8), 4, { eligibleFromFrame: 40 }),
      ])
      yield* slice.step(0)
      const merged = (yield* slice.snapshot()).state.items
      expect(merged).toHaveLength(1)
      expect(merged[0]?.behaviour).toMatchObject({ count: 7, eligibleFromFrame: 40 })
      const pickup = { actor: EntityId('merge-picker'), tick: 1, position: position(8, 64, 8), radius: 2 }
      yield* Ref.set(slice.state.tickCount, 39)
      yield* requestDroppedItemPickup(slice.state, pickup)
      yield* slice.step(0)
      expect((yield* slice.snapshot()).state.items).toHaveLength(1)
      yield* Ref.set(slice.state.tickCount, 40)
      yield* requestDroppedItemPickup(slice.state, { ...pickup, tick: 2 })
      yield* slice.step(0)
      expect((yield* slice.snapshot()).state.items).toEqual([])
    }),
  )

  it.effect('settles a queued pickup before merging, so a merge cannot hand over a delayed stack', () =>
    Effect.gen(function* () {
      const slice = yield* makeSlice()
      yield* slice.seed([
        stationaryRecord('order-a', position(8, 64, 8), 3),
        stationaryRecord('order-b', position(8.2, 64, 8), 4, { eligibleFromFrame: 40 }),
      ])
      const stoneBefore = (yield* slice.storage()).state.inventory.slots[27]?.count ?? 0
      yield* requestDroppedItemPickup(slice.state, {
        actor: EntityId('order-picker'), tick: 1, position: position(8, 64, 8), radius: 2,
      })
      yield* slice.step(0)
      expect((yield* slice.storage()).state.inventory.slots[27]?.count).toBe(stoneBefore + 3)
      const remaining = (yield* slice.snapshot()).state.items
      expect(remaining.map(({ id, behaviour }) => [id, behaviour.count])).toEqual([[EntityId('order-b'), 4]])
    }),
  )

  it.effect('REGRESSION: merges two landed thrown stacks through the stage and keeps the later pickup delay', () =>
    Effect.gen(function* () {
      const slice = yield* makeSlice()
      const resting = (id: string, x: number, eligibleFromFrame: number): DroppedItemOwnerSnapshot['items'][number] => ({
        ...thrownRecord(id, position(x, 64, 8), { x: 0, y: 0, z: 0 }),
        behaviour: { _tag: 'DroppedItem', item: 'stone', count: StackCount(1), durability: null, eligibleFromFrame },
      })
      yield* slice.seed([resting('landed-a', 8, 50), resting('landed-b', 8.5, 70)])
      yield* slice.step(0)
      const { items } = (yield* slice.snapshot()).state
      expect(items).toHaveLength(1)
      expect(items[0]).toMatchObject({
        id: EntityId('landed-a'), velocity: { x: 0, y: 0, z: 0 },
        behaviour: { count: 2, eligibleFromFrame: 70 },
      })
      expect(yield* Ref.get(slice.state.operationFailures)).toEqual([])
    }),
  )

  it.effect('never merges a thrown item that is still moving into a stationary stack', () =>
    Effect.gen(function* () {
      const slice = yield* makeSlice({
        drops: { items: [
          stationaryRecord('resting', position(8, 65, 8), 2, { dimension: 'overworld' }),
          thrownRecord('moving', position(8.1, 65, 8), { x: 1, y: 0, z: 0 }),
        ] },
      })
      yield* slice.step()
      expect((yield* slice.snapshot()).state.items.map(({ id }) => id)).toEqual([
        EntityId('resting'), EntityId('moving'),
      ])
    }),
  )

  it.effect('records a typed failure and keeps the owner when the merge snapshot fails', () =>
    Effect.gen(function* () {
      let droppedSnapshots = 0
      const slice = yield* makeSlice({
        drops: { items: [
          stationaryRecord('snapshot-a', position(8, 65, 8), 1),
          stationaryRecord('snapshot-b', position(8.1, 65, 8), 1),
        ] },
        coordinator: (coordinator) => ({
          ...coordinator,
          snapshot: (ownerId, schema) => {
            if (ownerId === GAMEPLAY_DROPPED_ITEMS_OWNER_ID) droppedSnapshots += 1
            // The motion pass reads the owner first; the merge pass is the second read.
            return ownerId === GAMEPLAY_DROPPED_ITEMS_OWNER_ID && droppedSnapshots === 2
              ? Effect.fail(new ReplicatedOwnerUnknown({ ownerId }))
              : coordinator.snapshot(ownerId, schema)
          },
        }),
      })
      yield* slice.step()
      expect(droppedSnapshots).toBeGreaterThanOrEqual(2)
      expect(yield* Ref.get(slice.state.operationFailures)).toContainEqual(expect.objectContaining({
        subject: 'DroppedItem', operation: 'OwnerSnapshot', error: expect.objectContaining({ _tag: 'ReplicatedOwnerUnknown' }),
      }))
      expect((yield* slice.snapshot()).state.items).toHaveLength(2)
    }),
  )

  it.effect('records a typed failure and keeps both stacks when the merge commit is rejected', () =>
    Effect.gen(function* () {
      const slice = yield* makeSlice({
        drops: { items: [
          stationaryRecord('commit-a', position(8, 65, 8), 1),
          stationaryRecord('commit-b', position(8.1, 65, 8), 1),
        ] },
        coordinator: (coordinator) => ({
          ...coordinator,
          commit: (request) => coordinator.commit({
            ...request, expectedRevision: Schema.decodeUnknownSync(WorldRevisionSchema)(999),
          }),
        }),
      })
      yield* slice.step()
      expect((yield* slice.snapshot()).state.items).toHaveLength(2)
      expect(yield* Ref.get(slice.state.operationFailures)).toContainEqual(expect.objectContaining({
        subject: 'DroppedItem', operation: 'WorldCommit', error: expect.objectContaining({ _tag: 'WorldRevisionConflict' }),
      }))
    }),
  )
})

describe('dropped item initial state of a new session', () => {
  const stale = 1_000_000
  const owners = {
    playerStorage: makeReplicatedOwnerId('initial-state-player-storage'),
    droppedItems: makeReplicatedOwnerId('initial-state-dropped-items'),
  }
  const delayed = stationaryRecord('stale-delay', position(8, 64, 8), 2, { eligibleFromFrame: stale })
  const undelayed = stationaryRecord('no-delay', position(20, 64, 8), 1)
  const hasDelay = ({ behaviour }: DroppedItemOwnerSnapshot['items'][number]) => Object.hasOwn(behaviour, 'eligibleFromFrame')

  it('REGRESSION: droppedItemOwnerRegistration discards a stored pickup tick and leaves other records identical', () => {
    const registration = Result.getOrThrow(droppedItemOwnerRegistration(owners.droppedItems, { items: [delayed, undelayed] }))
    expect(registration.initialState.items.map(hasDelay)).toEqual([false, false])
    expect(registration.initialState.items[0]?.behaviour).toMatchObject({ item: 'stone', count: 2, durability: null })
    expect(registration.initialState.items[1]).toEqual(
      Schema.decodeUnknownSync(DroppedItemOwnerSnapshotSchema)({ items: [undelayed] }).items[0],
    )
  })

  it('REGRESSION: the pickup owner registrations discard a stored pickup tick too', () => {
    const [, dropped] = Result.getOrThrow(droppedItemPickupOwnerRegistrations(
      owners, emptyPlayerStorage(), { items: [delayed] },
    ))
    expect(dropped.initialState.items.map(hasDelay)).toEqual([false])
  })

  it('REGRESSION: gameplay owner registrations discard a stored pickup tick and leave the empty default alone', () => {
    const droppedState = (registrations: ReadonlyArray<{ ownerId: unknown; initialState: unknown }>) =>
      Schema.decodeUnknownSync(DroppedItemOwnerSnapshotSchema)(
        registrations.find(({ ownerId }) => ownerId === GAMEPLAY_DROPPED_ITEMS_OWNER_ID)?.initialState,
      )
    const seeded = Result.getOrThrow(gameplayOwnerRegistrations({ droppedItems: { items: [delayed, undelayed] } }))
    expect(droppedState(seeded).items.map(hasDelay)).toEqual([false, false])
    expect(droppedState(Result.getOrThrow(gameplayOwnerRegistrations({}))).items).toEqual([])
    expect(droppedState(gameplayOwnerRegistrations()).items).toEqual([])
  })

  it.effect('REGRESSION: an item restored with a stale pickup tick is pickable on the first tick of the new session', () =>
    Effect.gen(function* () {
      const slice = yield* makeSlice({ drops: { items: [delayed] } })
      expect(yield* Ref.get(slice.state.tickCount)).toBe(0)
      expect((yield* slice.snapshot()).state.items.map(hasDelay)).toEqual([false])
      const stoneBefore = (yield* slice.storage()).state.inventory.slots[27]?.count ?? 0
      yield* requestDroppedItemPickup(slice.state, {
        actor: EntityId('restored-picker'), tick: 1, position: position(8, 64, 8), radius: 2,
      })
      yield* slice.step(0)
      expect((yield* slice.snapshot()).state.items).toEqual([])
      expect((yield* slice.storage()).state.inventory.slots[27]?.count).toBe(stoneBefore + 2)
    }),
  )

  it.effect('keeps the 40-tick delay of an item thrown in the same session next to a restored item', () =>
    Effect.gen(function* () {
      const slice = yield* makeSlice({ drops: { items: [delayed] } })
      yield* slice.drop()
      const { items } = (yield* slice.snapshot()).state
      expect(items.find(({ id }) => id === delayed.id)).toBeDefined()
      expect(hasDelay(items.find(({ id }) => id === delayed.id) ?? delayed)).toBe(false)
      const thrown = items.find(({ id }) => id !== delayed.id)
      expect(thrown?.behaviour.eligibleFromFrame).toBe(40)
    }),
  )
})

describe('dropped item merging across dimensions', () => {
  const at = position(8, 64, 8)
  const spawn = (dimension?: Dimension) => ({
    item: 'stone' as const, count: 3, at, ...(dimension === undefined ? {} : { dimension }),
  })
  const seeded = (drops: ReadonlyArray<ReturnType<typeof spawn>>): DroppedItemOwnerSnapshot =>
    Result.getOrThrow(appendDroppedItemSpawns({ items: [] }, drops, Schema.decodeUnknownSync(WorldRevisionSchema)(0)))

  it('records the spawn dimension on the owner record', () => {
    const { items } = seeded([spawn('nether'), spawn()])
    expect(items.map((item) => item.dimension)).toEqual(['nether', undefined])
    expect(items.map((item) => Object.hasOwn(item, 'dimension'))).toEqual([true, false])
    expect(items.map((item) => item.velocity)).toEqual([{ x: 0, y: 0, z: 0 }, undefined])
  })

  it.effect('REGRESSION: identical drops at the same coordinates in different dimensions stay separate', () =>
    Effect.gen(function* () {
      const slice = yield* makeSlice({ drops: seeded([spawn('overworld'), spawn('nether')]) })
      yield* slice.step()
      const { items } = (yield* slice.snapshot()).state
      expect(items.map((item) => [item.dimension, item.behaviour.count])).toEqual([['overworld', 3], ['nether', 3]])
    }),
  )

  it.effect('REGRESSION: drops without a dimension never merge', () =>
    Effect.gen(function* () {
      const slice = yield* makeSlice({ drops: seeded([spawn(), spawn()]) })
      yield* slice.step()
      expect((yield* slice.snapshot()).state.items.map((item) => item.behaviour.count)).toEqual([3, 3])
    }),
  )

  it.effect('still merges identical drops of the same dimension', () =>
    Effect.gen(function* () {
      const slice = yield* makeSlice({ drops: seeded([spawn('nether'), spawn('nether')]) })
      yield* slice.step()
      const { items } = (yield* slice.snapshot()).state
      expect(items.map((item) => [item.dimension, item.behaviour.count])).toEqual([['nether', 6]])
    }),
  )
})
