import { describe, expect, it } from '@effect/vitest'
import {
  DeltaTimeSecs,
  StackCount,
  blockIdOf,
} from '@nerima-games/mc-kernel'
import {
  CropSnapshotSchema,
  DomainEventBus,
  POTATO_MATURITY_SECS,
  PlayerStorageSnapshotSchema,
  TNT_REPLICATED_OWNER_ID,
  WorldCommitCoordinator,
  makeBrewingService,
  makeFishingService,
  makeProjectileService,
  makeTntService,
  makeTimeService,
  itemStack as makeItemStack,
  type DomainEventBusApi,
} from '@nerima-games/mc-sim'
import { Effect, Option, Result, Stream } from 'effect'
import {
  GAMEPLAY_BREWING_OWNER_ID,
  GAMEPLAY_CROPS_OWNER_ID,
  GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
  GAMEPLAY_FISHING_OWNER_ID,
  GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
  GAMEPLAY_VITALS_OWNER_ID,
} from '../../src/stages/gameplay-owner-registrations'
import {
  drainItemUseResults,
  gameplayStages,
  makeGameplayFrameStateForOwner,
  requestBoneMeal,
  requestCropPlanting,
  requestPotatoHarvest,
  requestPotatoPlanting,
  requestSoilTill,
} from '../../src/stages/registration'
import { DroppedItemOwnerSnapshotSchema } from '../../src/domain/entities/dropped-item'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame'
import { makeEntityManagerDouble } from '../support/entity-manager-double'
import { emptySlots, makeInventoryDouble } from '../support/inventory-service-double'
import { makePlayerServiceDouble } from '../support/player-service-double'
import { runFrame } from '../support/frame-runner'
import { blockPosition } from '../support/coordinate-fixtures'
import { makeGameplayCommitServices, makeTransactionalChunkStoreDouble } from '../support/transactional-stage-doubles'
import { world } from '../support/chunk-store-double'

const soil = blockPosition(8, 64, 8)
const crop = blockPosition(8, 65, 8)
const DIRT = Option.getOrThrow(blockIdOf('dirt'))
const FARMLAND = Option.getOrThrow(blockIdOf('farmland'))
const POTATO_CROP = Option.getOrThrow(blockIdOf('potato_crop'))
const SOUL_SAND = Option.getOrThrow(blockIdOf('soul_sand'))
const WHEAT_CROP = Option.getOrThrow(blockIdOf('wheat_crop'))
const NETHER_WART_CROP = Option.getOrThrow(blockIdOf('nether_wart_crop'))

const itemStack = (item: Parameters<typeof makeItemStack>[0]) =>
  Result.getOrThrow(makeItemStack(item, StackCount(1)))

const makeScenario = (soilId = DIRT) =>
  Effect.gen(function* () {
    const store = yield* makeTransactionalChunkStoreDouble(world([[soil, soilId]]), ['0,0'])
    const roster = yield* makeEntityManagerDouble<MobBehaviour>()
    const slots = [...emptySlots()]
    slots[0] = itemStack('wooden_hoe')
    slots[1] = itemStack('potato')
    slots[2] = itemStack('bone_meal')
    slots[3] = itemStack('wheat_seeds')
    slots[4] = itemStack('nether_wart')
    const inventory = yield* makeInventoryDouble(slots)
    const player = yield* makePlayerServiceDouble()
    const time = yield* makeTimeService()
    const commitServices = yield* makeGameplayCommitServices(store.api, inventory.api)
    const eventBus: DomainEventBusApi = { publish: () => Effect.void, events: Stream.empty }
    const fishingService = yield* makeFishingService(GAMEPLAY_FISHING_OWNER_ID).pipe(
      Effect.provideService(WorldCommitCoordinator, commitServices.coordinator),
      Effect.provideService(DomainEventBus, eventBus),
    )
    const projectileService = yield* makeProjectileService().pipe(
      Effect.provideService(WorldCommitCoordinator, commitServices.coordinator),
      Effect.provideService(DomainEventBus, eventBus),
    )
    const brewingService = yield* makeBrewingService(GAMEPLAY_BREWING_OWNER_ID)
    const tntService = yield* makeTntService(TNT_REPLICATED_OWNER_ID).pipe(
      Effect.provideService(WorldCommitCoordinator, commitServices.coordinator),
    )
    const commit = { ...commitServices, fishingService, projectileService, brewingService, tntService, eventBus }
    const state = yield* makeGameplayFrameStateForOwner({
      coordinator: commit.coordinator,
      vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID,
    })

    return {
      store,
      state,
      commit,
      stages: gameplayStages(state, store.api, roster.api, inventory.api, player.api, time, undefined, {}, commit),
    }
  })

describe('farming through registered gameplay stages', () => {
  it.effect('tills and plants, applies bone meal, then harvests timed growth through frames', () =>
    Effect.gen(function* () {
      const { store, state, commit, stages } = yield* makeScenario()

      yield* requestSoilTill(state, 'till-potato-soil', soil, 'wooden_hoe')
      yield* runFrame(stages)
      expect(yield* store.blockAt(soil)).toBe(FARMLAND)
      expect(yield* drainItemUseResults(state)).toMatchObject([
        { action: 'TillSoil', requestId: 'till-potato-soil', success: true, outcome: { _tag: 'tilled', at: soil } },
      ])

      yield* requestPotatoPlanting(state, 'plant-potato', soil)
      yield* runFrame(stages, DeltaTimeSecs(0))
      expect(yield* store.blockAt(crop)).toBe(POTATO_CROP)
      expect(yield* drainItemUseResults(state)).toMatchObject([
        { action: 'PlantPotato', requestId: 'plant-potato', success: true, consumedCount: 1 },
      ])

      yield* requestBoneMeal(state, 'bone-meal-potato', crop)
      yield* runFrame(stages, DeltaTimeSecs(0))
      expect(yield* drainItemUseResults(state)).toMatchObject([
        {
          action: 'ApplyBoneMeal',
          requestId: 'bone-meal-potato',
          success: true,
          consumedCount: 1,
          outcome: { _tag: 'applied', at: crop },
        },
      ])
      const afterBoneMeal = yield* commit.coordinator.snapshot(GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema)
      expect(afterBoneMeal.state.crops[0]?.growthSecs).toBeGreaterThan(0)

      yield* runFrame(stages, DeltaTimeSecs(POTATO_MATURITY_SECS))
      const mature = yield* commit.coordinator.snapshot(GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema)
      expect(mature.state.crops[0]?.growthSecs).toBe(POTATO_MATURITY_SECS)

      yield* requestPotatoHarvest(state, 'harvest-potato', crop, 0.5)
      yield* runFrame(stages, DeltaTimeSecs(0))
      expect(yield* store.blockAt(soil)).toBe(FARMLAND)
      expect(yield* store.blockAt(crop)).toBeUndefined()
      expect(yield* drainItemUseResults(state)).toMatchObject([
        {
          action: 'HarvestPotato',
          requestId: 'harvest-potato',
          success: true,
          outcome: { _tag: 'drops', drops: [{ item: 'potato', count: 4 }] },
        },
      ])

      const cropOwner = yield* commit.coordinator.snapshot(GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema)
      expect(cropOwner.state.crops).toStrictEqual([])
      const storageOwner = yield* commit.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )
      expect(storageOwner.state.inventory.slots.some((slot) => slot?.item === 'bone_meal')).toBe(false)
      const droppedItems = yield* commit.coordinator.snapshot(
        GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
        DroppedItemOwnerSnapshotSchema,
      )
      expect(droppedItems.state.items).toMatchObject([
        { behaviour: { _tag: 'DroppedItem', item: 'potato', count: 4 } },
      ])
    }),
  )

  it.effect.each([
    { seed: 'wheat_seeds', soilId: FARMLAND, cropId: WHEAT_CROP, crop: 'wheat_crop' },
    { seed: 'nether_wart', soilId: SOUL_SAND, cropId: NETHER_WART_CROP, crop: 'nether_wart_crop' },
  ] as const)('plants $seed on its own soil and consumes one', ({ seed, soilId, cropId, crop: cropName }) =>
    Effect.gen(function* () {
      const { store, state, commit, stages } = yield* makeScenario(soilId)

      yield* requestCropPlanting(state, 'plant-crop', soil, seed)
      yield* runFrame(stages, DeltaTimeSecs(0))

      expect(yield* store.blockAt(crop)).toBe(cropId)
      expect(yield* drainItemUseResults(state)).toMatchObject([
        { action: 'PlantCrop', requestId: 'plant-crop', heldItem: seed, success: true, consumedCount: 1 },
      ])
      const crops = yield* commit.coordinator.snapshot(GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema)
      expect(crops.state.crops).toMatchObject([{ crop: cropName, growthSecs: 0 }])
      const storage = yield* commit.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
      expect(storage.state.inventory.slots.some((slot) => slot?.item === seed)).toBe(false)
    }),
  )
})
