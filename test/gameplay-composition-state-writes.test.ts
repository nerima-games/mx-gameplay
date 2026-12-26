import { describe, expect, it } from '@effect/vitest'
import { Effect, Layer, Option, Ref, Result, Schema, Stream } from 'effect'
import {
  AIR_BLOCK_ID,
  BlockId,
  DimensionIdSchema,
  DeltaTimeSecs,
  DimensionRevisionSchema,
  WorldIdSchema,
  WorldRevisionSchema,
  WorldWritePort,
  WorldWriteBatchSchema,
  WorldWriteInvalidBatch,
  defaultBlockState,
  blockIdOf,
  blockPositionKeyOf,
  validateWorldWriteBatch,
} from '@nerima-games/mc-kernel'
import type { BlockPosition, BlockType, BlockStateValues, Dimension, WorldRevision, WorldWriteBatch, WorldWriteCommit } from '@nerima-games/mc-kernel'
import { ChunkStore, LightQueueUnderflowError, type ChunkStoreApi } from '@nerima-games/mc-worldgen'
import {
  DomainEventBus,
  TimeService,
  WorldCommitCoordinator,
  WorldRevisionConflict,
  makeReplicatedOwnerId,
  makeTimeService,
  itemStack as makeItemStack,
  CropSnapshotSchema,
  type DomainEventBusApi,
  type ReplicatedOwnerCandidate,
  type WorldCommitCoordinatorApi,
} from '@nerima-games/mc-sim'
import {
  StairHitHeightSchema,
  type BlockStateCell,
  type BlockStateEdit,
  type BlockStateWorldPort,
} from '../src/domain/interactions/block-state-rules.js'
import { GameplayBlockStateWorld } from '../src/stages/gameplay-block-state-world.js'
import type { GameplayBlockStateWorldApi } from '../src/stages/gameplay-block-state-world.js'
import { makeGameplayComposition } from '../src/stages/gameplay-composition.js'
import {
  GAMEPLAY_CROPS_OWNER_ID,
  GAMEPLAY_PLAYER_OWNER_ID,
  GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
  GAMEPLAY_ENTITIES_OWNER_ID,
} from '../src/stages/gameplay-owner-registrations.js'
import {
  drainGameplayEntityStageFaults,
  requestBlockPlacement,
  requestBlockPlacementCommand,
  requestBlockUse,
  drainBlockPlacementResults,
  drainBlockUseResults,
  drainItemUseResults,
  requestBoneMeal,
  setPlayerDead,
  requestTargetedBlockPlacement,
  requestTargetedBlockUse,
} from '../src/stages/registration.js'
import type { GameplayTargetingSnapshotContext } from '../src/stages/registration-core.js'
import { blockKey, world } from './support/chunk-store-double.js'
import { makeEntityManagerDouble } from './support/entity-manager-double.js'
import { emptySlots, makeInventoryDouble } from './support/inventory-service-double.js'
import { makeGameplayCommitServices, makeTransactionalChunkStoreDouble } from './support/transactional-stage-doubles.js'
import {
  position as fixturePosition,
  blockPosition as fixtureBlockPosition,
  chunkCoord as fixtureChunkCoord,
} from './support/coordinate-fixtures.js'
import { FRAME_DELTA, runFrames } from './support/frame-runner.js'
import { GAMEPLAY_STAGE_IDS } from '../src/stages/stage-ids.js'
import type { CropSnapshot, Slot } from '@nerima-games/mc-sim'
import type { MobBehaviour } from '../src/domain/entities/mob-frame.js'

const AIMING_POSE = {
  feetPosition: fixturePosition(0.5, 0, 2.5),
  yawRadians: 0,
  pitchRadians: 0,
}

const blockId = (type: BlockType) => Option.getOrThrow(blockIdOf(type))
const cell = (type: BlockType, state: BlockStateValues): BlockStateCell => ({ block: blockId(type), state })

const stateFor = (type: BlockType): BlockStateValues =>
  Result.getOrThrow(defaultBlockState(blockId(type)))

type AdapterWrite = Readonly<{
  dimension: Dimension
  ownerChanges?: ReadonlyArray<ReplicatedOwnerCandidate>
  expectedWorldRevision?: WorldRevision
  edits: ReadonlyArray<BlockStateEdit>
}>

const makeStateWorld = (
  store: import('@nerima-games/mc-worldgen').ChunkStoreApi,
  coordinator: WorldCommitCoordinatorApi,
  initial: ReadonlyArray<readonly [BlockPosition, BlockStateCell]>,
  portOverrides: Partial<Pick<BlockStateWorldPort, 'read' | 'write'>> = {},
) => {
  const cells = new Map(initial.map(([position, value]) => [blockKey(position), value]))
  const batches: Array<WorldWriteBatch> = []
  const adapterWrites: Array<AdapterWrite> = []
  let worldRevision = Schema.decodeUnknownSync(WorldRevisionSchema)(0)
  let dimensionRevision = Schema.decodeUnknownSync(DimensionRevisionSchema)(0)

  const c7Port: WorldWritePort['Service'] = {
    applyBatch: (batch) => Effect.gen(function* () {
      const decoded = Schema.decodeUnknownSync(WorldWriteBatchSchema)(batch)
      batches.push(decoded)
      expect(Result.isSuccess(validateWorldWriteBatch(decoded))).toBe(true)
      for (const edit of decoded.edits) {
        const stateless = Object.keys(Result.getOrThrow(defaultBlockState(edit.block))).length === 0
        expect(edit.state === undefined).toBe(stateless)
        cells.set(blockKey(edit.position), { block: edit.block, state: edit.state ?? {} })
        yield* store.setBlock(edit.position, edit.block).pipe(
          Effect.catchTags({
            BlockStateCodecFailure: () => Effect.fail(Schema.decodeUnknownSync(WorldWriteInvalidBatch)({
              _tag: 'WorldWriteInvalidBatch',
              reason: 'invalid-block-state',
              position: edit.position,
            })),
            // The port has no light error, and this double never queues enough
            // light updates to underflow; reaching this is a fixture defect.
            LightQueueUnderflowError: (error) => Effect.die(error),
          }),
        )
      }
      worldRevision = Schema.decodeUnknownSync(WorldRevisionSchema)(Number(worldRevision) + 1)
      dimensionRevision = Schema.decodeUnknownSync(DimensionRevisionSchema)(Number(dimensionRevision) + 1)
      const committed: WorldWriteCommit = { worldRevision, dimensionRevision }
      return committed
    }),
  }

  const api: GameplayBlockStateWorldApi = {
    forDimension: (dimension, ownerChanges, expectedWorldRevision): BlockStateWorldPort => ({
      read: portOverrides.read ?? ((position) => Effect.succeed({
        _tag: 'Found',
        cell: cells.get(blockKey(position)) ?? { block: AIR_BLOCK_ID, state: stateFor('air') },
      })),
      write: portOverrides.write ?? ((edits) => Effect.gen(function* () {
        adapterWrites.push({
          dimension,
          ...(ownerChanges === undefined ? {} : { ownerChanges }),
          ...(expectedWorldRevision === undefined ? {} : { expectedWorldRevision }),
          edits,
        })
        const currentRevision = yield* coordinator.revision
        const expectedRevision = expectedWorldRevision ?? currentRevision
        if (expectedRevision !== currentRevision) return { _tag: 'Unsupported' as const, operation: 'writeState' as const }
        if (ownerChanges !== undefined) {
          yield* Effect.orDie(coordinator.commit({ expectedRevision, expectedDimensions: [], changes: ownerChanges }))
        }
        const batch: WorldWriteBatch = {
          world: Schema.decodeUnknownSync(WorldIdSchema)('gp1-composition-test'),
          expectedWorldRevision: expectedRevision,
          dimension: Schema.decodeUnknownSync(DimensionIdSchema)(dimension),
          expectedDimensionRevision: dimensionRevision,
          edits,
        }
        return yield* Effect.match(c7Port.applyBatch(batch), {
          onFailure: () => ({ _tag: 'Unsupported' as const, operation: 'writeState' as const }),
          onSuccess: () => ({ _tag: 'Written' as const }),
        })
      })),
    }),
  }

  return { api, cells, batches, adapterWrites }
}

const eventBus: DomainEventBusApi = {
  publish: () => Effect.void,
  events: Stream.empty,
}

const makeProductionComposition = (
  initial: ReadonlyArray<readonly [BlockPosition, BlockStateCell]>,
  slots: ReadonlyArray<Slot | undefined> = emptySlots(),
  crops: CropSnapshot = { crops: [] },
  portOverrides: Partial<Pick<BlockStateWorldPort, 'read' | 'write'>> = {},
  storeOverrides: Partial<Pick<ChunkStoreApi, 'getBlock' | 'getBlockWithState' | 'getLight' | 'peek'>> = {},
  coordinatorOverride?: (coordinator: WorldCommitCoordinatorApi) => WorldCommitCoordinatorApi,
  playerPose: typeof AIMING_POSE = AIMING_POSE,
) => Effect.gen(function* () {
  const initialBlocks = world(initial.map(([position, value]) => [position, value.block] as const))
  const store = yield* makeTransactionalChunkStoreDouble(initialBlocks, ['0,0'])
  const storeApi: ChunkStoreApi = { ...store.api, ...storeOverrides }
  const roster = yield* makeEntityManagerDouble<MobBehaviour>()
  const inventory = yield* makeInventoryDouble(slots)
  const time = yield* makeTimeService()
  const commit = yield* makeGameplayCommitServices(storeApi, inventory.api, {
    playerPose,
    crops,
  })
  const coordinator = coordinatorOverride?.(commit.coordinator) ?? commit.coordinator
  const stateWorld = makeStateWorld(storeApi, coordinator, initial, portOverrides)
  const services = Layer.mergeAll(
    Layer.succeed(ChunkStore, storeApi),
    roster.layer,
    Layer.succeed(TimeService, time),
    Layer.succeed(WorldCommitCoordinator, coordinator),
    Layer.succeed(DomainEventBus, eventBus),
    Layer.succeed(GameplayBlockStateWorld, stateWorld.api),
  )
  const composition = yield* Effect.provide(makeGameplayComposition, services)
  const targeting: GameplayTargetingSnapshotContext = {
    coordinator,
    playerOwnerId: GAMEPLAY_PLAYER_OWNER_ID,
    entitiesOwnerId: GAMEPLAY_ENTITIES_OWNER_ID,
  }
  return { ...composition, commit, store: { ...store, api: storeApi }, inventory, stateWorld, targeting }
})

describe('the registered production composition reaches the C7 state writer', () => {
  it.effect('opens and closes a targeted door through the ordered interactions and state-rule stages', () =>
    Effect.gen(function* () {
      const lower = fixtureBlockPosition(0, 1, 0)
      const upper = fixtureBlockPosition(0, 2, 0)
      const lowerCell = cell('door', { facing: 'north', hinge: 'left', half: 'lower', open: false, powered: false })
      const upperCell = cell('door', { facing: 'north', hinge: 'left', half: 'upper', open: false, powered: false })
      const composition = yield* makeProductionComposition([[lower, lowerCell], [upper, upperCell]])
      const interactions = composition.stages.findIndex((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)
      const stateRules = composition.stages.findIndex((stage) => stage.id === GAMEPLAY_STAGE_IDS.blockStateRules)
      expect(interactions).toBeGreaterThanOrEqual(0)
      expect(stateRules).toBeGreaterThan(interactions)

      const opened = yield* requestTargetedBlockUse(composition.state, composition.store.api, composition.targeting, 'door-open', 'door')
      expect(Option.isSome(opened)).toBe(true)
      yield* runFrames(composition.stages, 1, FRAME_DELTA)
      yield* requestTargetedBlockUse(composition.state, composition.store.api, composition.targeting, 'door-close', 'door')
      yield* runFrames(composition.stages, 1, FRAME_DELTA)

      expect(composition.stateWorld.batches).toHaveLength(2)
      expect(composition.stateWorld.batches.map((batch) => batch.edits.map((edit) => edit.state?.open))).toStrictEqual([
        [true, true],
        [false, false],
      ])
      expect(composition.stateWorld.cells.get(blockKey(lower))?.state.open).toBe(false)
      expect(composition.stateWorld.cells.get(blockKey(upper))?.state.open).toBe(false)
    }),
  )

  it.effect('returns a typed door-use failure when the production player snapshot is unavailable', () =>
    Effect.gen(function* () {
      const lower = fixtureBlockPosition(0, 1, 0)
      const upper = fixtureBlockPosition(0, 2, 0)
      const stonePosition = fixtureBlockPosition(1, 1, 0)
      const missingPlayer = makeReplicatedOwnerId('gp1:missing-player-snapshot')
      let failNextPlayerSnapshot = false
      const composition = yield* makeProductionComposition(
        [
          [lower, cell('door', { facing: 'north', hinge: 'left', half: 'lower', open: false, powered: false })],
          [upper, cell('door', { facing: 'north', hinge: 'left', half: 'upper', open: false, powered: false })],
          [stonePosition, cell('stone', stateFor('stone'))],
        ],
        emptySlots(),
        { crops: [] },
        {},
        {},
        (coordinator) => ({
          ...coordinator,
          snapshot: (ownerId, schema) => {
            if (ownerId === GAMEPLAY_PLAYER_OWNER_ID && failNextPlayerSnapshot) {
              failNextPlayerSnapshot = false
              return coordinator.snapshot(missingPlayer, schema)
            }
            return coordinator.snapshot(ownerId, schema)
          },
        }),
      )
      yield* requestBlockUse(composition.state, 'door-without-player-snapshot', lower)
      yield* requestBlockUse(composition.state, 'stone-without-player-snapshot', stonePosition)

      failNextPlayerSnapshot = true
      yield* runFrames(composition.stages, 1, DeltaTimeSecs(0))

      expect(yield* drainBlockUseResults(composition.state)).toStrictEqual([{
        requestId: 'door-without-player-snapshot',
        success: false,
        outcome: 'PlayerStateUnavailable',
      }, {
        requestId: 'stone-without-player-snapshot',
        success: false,
        outcome: {
          _tag: 'NotLever',
          position: stonePosition,
          existing: blockId('stone'),
        },
      }])
      expect(yield* Ref.get(composition.state.pendingBlockUses)).toStrictEqual([])
      expect(composition.stateWorld.batches).toHaveLength(0)

      yield* setPlayerDead(composition.state, true)
      yield* requestBlockUse(composition.state, 'dead-door-without-player-snapshot', lower)
      failNextPlayerSnapshot = true
      yield* runFrames(composition.stages, 1, DeltaTimeSecs(0))

      expect(yield* drainBlockUseResults(composition.state)).toStrictEqual([{
        requestId: 'dead-door-without-player-snapshot',
        success: false,
        outcome: 'PlayerDead',
      }])
      expect(yield* Ref.get(composition.state.pendingBlockUses)).toStrictEqual([])
      expect(composition.stateWorld.batches).toHaveLength(0)
    }),
  )

  it.effect('places a targeted door as a two-cell stateful C7 edit', () =>
    Effect.gen(function* () {
      const support = fixtureBlockPosition(0, 1, 0)
      const lower = fixtureBlockPosition(0, 1, 1)
      const upper = fixtureBlockPosition(0, 2, 1)
      const slots = [...emptySlots()]
      slots[0] = Result.getOrThrow(makeItemStack('door', 1))
      const composition = yield* makeProductionComposition([
        [support, cell('stone', stateFor('stone'))],
      ], slots)

      const target = yield* requestTargetedBlockPlacement(
        composition.state,
        composition.store.api,
        composition.targeting,
        'door',
      )
      expect(Option.getOrUndefined(target)?.adjacentPosition).toStrictEqual(lower)
      yield* runFrames(composition.stages, 1, FRAME_DELTA)

      const [batch] = composition.stateWorld.batches
      expect(composition.stateWorld.batches).toHaveLength(1)
      expect(batch?.edits).toHaveLength(2)
      expect(batch?.edits).toMatchObject([
        { position: lower, block: blockId('door'), state: { facing: 'north', hinge: 'left', half: 'lower', open: false } },
        { position: upper, block: blockId('door'), state: { facing: 'north', hinge: 'left', half: 'upper', open: false } },
      ])
      expect(yield* Ref.get(composition.state.consumedItems)).toStrictEqual(['door'])
    }),
  )

  it.effect('places a targeted bed over two cells for one item', () =>
    Effect.gen(function* () {
      const support = fixtureBlockPosition(0, 1, 0)
      const foot = fixtureBlockPosition(0, 1, 1)
      const beyond = fixtureBlockPosition(1, 1, 1)
      const slots = [...emptySlots()]
      slots[0] = Result.getOrThrow(makeItemStack('bed', 1))
      const composition = yield* makeProductionComposition([[support, cell('stone', stateFor('stone'))]], slots)
      yield* requestBlockPlacementCommand(composition.state, {
        requestId: 'bed-placement',
        positionKey: blockPositionKeyOf(foot),
        heldItem: 'bed',
        targeting: { facing: 'east', hitFace: 'south', hitY: Schema.decodeUnknownSync(StairHitHeightSchema)(0.5) },
      })
      yield* runFrames(composition.stages, 1, FRAME_DELTA)

      expect(composition.stateWorld.batches.map(({ edits }) => edits)).toMatchObject([[
        { position: foot, block: blockId('bed'), state: { facing: 'east', part: 'foot' } },
        { position: beyond, block: blockId('bed'), state: { facing: 'east', part: 'head' } },
      ]])
      expect(yield* drainBlockPlacementResults(composition.state)).toMatchObject([
        { success: true, consumed: true, outcome: { _tag: 'Placed', alsoPlaced: [beyond] } },
      ])
      expect(yield* Ref.get(composition.state.consumedItems)).toStrictEqual(['bed'])
    }),
  )

  it.effect('writes a creative door placement through C7 without an inventory owner candidate', () =>
    Effect.gen(function* () {
      const support = fixtureBlockPosition(0, 1, 0)
      const lower = fixtureBlockPosition(0, 1, 1)
      const upper = fixtureBlockPosition(0, 2, 1)
      const composition = yield* makeProductionComposition([[support, cell('stone', stateFor('stone'))]])
      yield* requestBlockPlacementCommand(composition.state, {
        requestId: 'creative-door-placement',
        positionKey: blockPositionKeyOf(lower),
        heldItem: 'door',
        mode: 'creative',
        targeting: { facing: 'north', hitFace: 'south', hitY: Schema.decodeUnknownSync(StairHitHeightSchema)(0.62) },
      })
      yield* runFrames(composition.stages, 1, FRAME_DELTA)

      expect(composition.stateWorld.batches).toHaveLength(1)
      expect(composition.stateWorld.batches[0]?.edits).toMatchObject([
        { position: lower, block: blockId('door'), state: { half: 'lower', facing: 'north' } },
        { position: upper, block: blockId('door'), state: { half: 'upper', facing: 'north' } },
      ])
      expect(composition.stateWorld.adapterWrites[0]?.ownerChanges).toBeUndefined()
      expect(yield* Ref.get(composition.state.consumedItems)).toStrictEqual([])
    }),
  )

  it.effect('writes the facing of a placed redstone component through the state port', () =>
    Effect.gen(function* () {
      const slots = [...emptySlots()]
      slots[0] = Result.getOrThrow(makeItemStack('repeater', 1))
      const composition = yield* makeProductionComposition([
        [fixtureBlockPosition(0, 1, 0), cell('stone', {})],
      ], slots)

      yield* requestTargetedBlockPlacement(composition.state, composition.store.api, composition.targeting, 'repeater')
      yield* runFrames(composition.stages, 1, FRAME_DELTA)

      expect(composition.stateWorld.batches[0]?.edits).toMatchObject([
        { block: blockId('repeater'), state: { facing: 'north', delay: 1 } },
      ])
    }),
  )

  it.effect('turns the front of a placed container toward the player and spends the item', () =>
    Effect.gen(function* () {
      for (const [quarterTurns, facing] of [[0, 'south'], [1, 'east'], [2, 'north'], [3, 'west']] as const) {
        for (const item of ['furnace', 'smoker', 'blast_furnace', 'chest', 'ender_chest'] as const) {
          const slots = [...emptySlots()]
          slots[0] = Result.getOrThrow(makeItemStack(item, 1))
          const support = fixtureBlockPosition(8, 1, 8)
          const composition = yield* makeProductionComposition([
            [support, cell('stone', {})],
          ], slots, { crops: [] }, {}, {}, undefined, {
            feetPosition: fixturePosition(
              8.5 + 2 * Math.sin(quarterTurns * Math.PI / 2),
              0,
              8.5 + 2 * Math.cos(quarterTurns * Math.PI / 2),
            ),
            yawRadians: quarterTurns * Math.PI / 2,
            pitchRadians: 0,
          })

          yield* requestTargetedBlockPlacement(composition.state, composition.store.api, composition.targeting, item)
          yield* runFrames(composition.stages, 1, FRAME_DELTA)

          const target = fixtureBlockPosition(8 + Math.round(Math.sin(quarterTurns * Math.PI / 2)), 1, 8 + Math.round(Math.cos(quarterTurns * Math.PI / 2)))
          expect(yield* composition.store.api.getBlockWithState(target), `${item} ${facing}`).toMatchObject(
            { _tag: 'Block', block: blockId(item), state: { ...stateFor(item), facing } },
          )
          expect(yield* Ref.get(composition.state.consumedItems)).toStrictEqual([item])
        }
      }
    }),
  )

  it.effect('places a container on the next frame after another commit wins the race', () =>
    Effect.gen(function* () {
      const slots = [...emptySlots()]
      slots[0] = Result.getOrThrow(makeItemStack('furnace', 1))
      let conflicts = 1
      const composition = yield* makeProductionComposition([
        [fixtureBlockPosition(8, 1, 8), cell('stone', {})],
      ], slots, { crops: [] }, {}, {}, (coordinator) => ({
        ...coordinator,
        commit: (request) => {
          if (conflicts === 0 || request.blockWrite === undefined) return coordinator.commit(request)
          conflicts -= 1
          return Effect.fail(new WorldRevisionConflict({
            expected: request.expectedRevision,
            actual: request.expectedRevision,
          }))
        },
      }), { feetPosition: fixturePosition(10.5, 0, 8.5), yawRadians: Math.PI / 2, pitchRadians: 0 })
      const target = fixtureBlockPosition(9, 1, 8)

      yield* requestTargetedBlockPlacement(composition.state, composition.store.api, composition.targeting, 'furnace')
      yield* runFrames(composition.stages, 1, FRAME_DELTA)
      expect(conflicts).toBe(0)
      expect(yield* composition.store.api.getBlock(target)).not.toMatchObject({ block: blockId('furnace') })
      expect(yield* Ref.get(composition.state.consumedItems)).toStrictEqual([])

      yield* runFrames(composition.stages, 1, FRAME_DELTA)
      expect(yield* composition.store.api.getBlockWithState(target)).toMatchObject({
        block: blockId('furnace'),
        state: { facing: 'east' },
      })
      expect(yield* Ref.get(composition.state.consumedItems)).toStrictEqual(['furnace'])
    }),
  )

  it.effect('still places a container that was requested without an aim', () =>
    Effect.gen(function* () {
      const target = fixtureBlockPosition(4, 1, 4)
      const slots = [...emptySlots()]
      slots[0] = Result.getOrThrow(makeItemStack('furnace', 1))
      const composition = yield* makeProductionComposition([
        [fixtureBlockPosition(4, 0, 4), cell('stone', {})],
      ], slots)

      yield* requestBlockPlacement(composition.state, { positionKey: blockPositionKeyOf(target), heldItem: 'furnace' })
      yield* runFrames(composition.stages, 1, FRAME_DELTA)

      expect(yield* composition.store.api.getBlock(target)).toMatchObject({ _tag: 'Block', block: blockId('furnace') })
      expect(yield* Ref.get(composition.state.consumedItems)).toStrictEqual(['furnace'])
    }),
  )

  it.effect('places kelp and seagrass in a water source, and refuses flowing water and dry land', () =>
    Effect.gen(function* () {
      const source = fixtureBlockPosition(4, 1, 4)
      const flowing = fixtureBlockPosition(8, 1, 4)
      const land = fixtureBlockPosition(4, 1, 8)
      for (const heldItem of ['kelp', 'seagrass'] as const) {
        const slots = [...emptySlots()]
        slots[0] = Result.getOrThrow(makeItemStack(heldItem, 3))
        const composition = yield* makeProductionComposition(
          [source, flowing, land].map((position) =>
            [fixtureBlockPosition(position.x, 0, position.z), cell('stone', {})] as const),
          slots,
        )
        yield* composition.store.api.setBlock(source, blockId('water'), { level: 0 })
        yield* composition.store.api.setBlock(flowing, blockId('water'), { level: 1 })

        for (const [requestId, position] of [['source', source], ['flowing', flowing], ['land', land]] as const) {
          yield* requestBlockPlacementCommand(composition.state, {
            requestId, positionKey: blockPositionKeyOf(position), heldItem,
          })
        }
        yield* runFrames(composition.stages, 1, FRAME_DELTA)

        expect(yield* drainBlockPlacementResults(composition.state)).toMatchObject([
          { requestId: 'source', success: true, outcome: { _tag: 'Placed' } },
          { requestId: 'flowing', success: false, consumed: false, outcome: { _tag: 'NotInWaterSource' } },
          { requestId: 'land', success: false, consumed: false, outcome: { _tag: 'NotInWaterSource' } },
        ])
        expect(yield* composition.store.api.getBlock(source)).toMatchObject({ block: blockId(heldItem) })
        expect(yield* composition.store.api.getBlock(flowing)).toMatchObject({ block: blockId('water') })
        expect(yield* composition.store.api.getBlock(land)).toMatchObject({ block: AIR_BLOCK_ID })
        expect(yield* Ref.get(composition.state.consumedItems)).toStrictEqual([heldItem])
      }
    }),
  )

  it.effect('reports an unreadable water state as a world data fault and keeps the plant', () =>
    Effect.gen(function* () {
      const target = fixtureBlockPosition(4, 1, 4)
      const reason = { _tag: 'BlockStateCodecFailure', reason: 'invalid-state' } as const
      const slots = [...emptySlots()]
      slots[0] = Result.getOrThrow(makeItemStack('kelp', 1))
      const composition = yield* makeProductionComposition(
        [[target, cell('water', { level: 0 })]],
        slots,
        { crops: [] },
        {},
        { getBlockWithState: () => Effect.fail(reason) },
      )

      yield* requestBlockPlacementCommand(composition.state, {
        requestId: 'unreadable', positionKey: blockPositionKeyOf(target), heldItem: 'kelp',
      })
      yield* runFrames(composition.stages, 1, FRAME_DELTA)

      expect(yield* drainBlockPlacementResults(composition.state)).toMatchObject([
        { requestId: 'unreadable', success: false, consumed: false, outcome: { _tag: 'WorldDataFailed', reason } },
      ])
      expect(yield* drainGameplayEntityStageFaults(composition.state)).toStrictEqual([{
        _tag: 'WorldDataFailure', source: 'ItemUse', operation: 'ReadBlockState', position: target, reason,
      }])
      expect(yield* composition.store.api.getBlock(target)).toMatchObject({ block: blockId('water') })
      expect(yield* Ref.get(composition.state.consumedItems)).toStrictEqual([])
    }),
  )

  it.effect('places a stair from the aimed block and updates the existing neighbor in the same C7 batch', () =>
    Effect.gen(function* () {
      const neighbor = fixtureBlockPosition(0, 1, 0)
      const affectedNeighbor = fixtureBlockPosition(-1, 1, 1)
      const placed = fixtureBlockPosition(0, 1, 1)
      const neighborCell = cell('oak_stairs', {
        facing: 'west', half: 'top', shape: 'straight', waterlogged: false,
      })
      const affectedNeighborCell = cell('oak_stairs', {
        facing: 'east', half: 'top', shape: 'straight', waterlogged: false,
      })
      const slots = [...emptySlots()]
      slots[0] = Result.getOrThrow(makeItemStack('oak_stairs', 1))
      const composition = yield* makeProductionComposition([
        [neighbor, neighborCell],
        [affectedNeighbor, affectedNeighborCell],
      ], slots)

      const target = yield* requestTargetedBlockPlacement(
        composition.state,
        composition.store.api,
        composition.targeting,
        'oak_stairs',
      )
      expect(Option.getOrUndefined(target)?.adjacentPosition).toStrictEqual(placed)
      yield* runFrames(composition.stages, 1, FRAME_DELTA)

      const [batch] = composition.stateWorld.batches
      expect(composition.stateWorld.batches).toHaveLength(1)
      expect(batch?.edits).toHaveLength(2)
      expect(batch?.edits.find((edit) => blockKey(edit.position) === blockKey(placed))).toMatchObject({
        block: blockId('oak_stairs'),
        state: { facing: 'north', half: 'top', shape: 'outer_left', waterlogged: false },
      })
      expect(batch?.edits.find((edit) => blockKey(edit.position) === blockKey(affectedNeighbor))).toMatchObject({
        state: { facing: 'east', half: 'top', shape: 'outer_left', waterlogged: false },
      })
      expect(batch?.edits.find((edit) => blockKey(edit.position) === blockKey(neighbor))).toBeUndefined()
      expect(composition.stateWorld.cells.get(blockKey(affectedNeighbor))?.state).toMatchObject({
        facing: 'east', half: 'top', shape: 'outer_left', waterlogged: false,
      })
      expect(composition.stateWorld.adapterWrites[0]?.ownerChanges?.map(({ ownerId }) => ownerId))
        .toContain(GAMEPLAY_PLAYER_STORAGE_OWNER_ID)
      expect(yield* Ref.get(composition.state.consumedItems)).toStrictEqual(['oak_stairs'])
    }),
  )

  it.effect('projects CropOwner time to crop age once and attempts sapling growth from interactions ticks', () =>
    Effect.gen(function* () {
      const cropPosition = fixtureBlockPosition(2, 64, 2)
      const wartPosition = fixtureBlockPosition(3, 64, 2)
      const crop = {
        dimension: 'overworld' as const,
        position: cropPosition,
        crop: 'wheat_crop' as const,
        growthSecs: 0,
      }
      const wart = {
        dimension: 'overworld' as const,
        position: wartPosition,
        crop: 'nether_wart_crop' as const,
        growthSecs: 0,
      }
      const cropComposition = yield* makeProductionComposition([
        [cropPosition, cell('wheat_crop', stateFor('wheat_crop'))],
        [wartPosition, cell('nether_wart_crop', stateFor('nether_wart_crop'))],
      ], emptySlots(), { crops: [crop, wart] })
      yield* runFrames(cropComposition.stages, 1, DeltaTimeSecs(160))

      expect(cropComposition.stateWorld.batches).toHaveLength(3)
      expect(cropComposition.stateWorld.batches.flatMap((batch) => batch.edits)).toMatchObject([
        { position: cropPosition, block: blockId('wheat_crop'), state: { age: 1 } },
        { position: cropPosition, block: blockId('wheat_crop'), state: { age: 2 } },
        { position: wartPosition, block: blockId('nether_wart_crop'), state: { age: 1 } },
      ])
      const cropOwnerWrites = cropComposition.stateWorld.adapterWrites.flatMap((write) =>
        write.ownerChanges?.filter(({ ownerId }) => ownerId === GAMEPLAY_CROPS_OWNER_ID) ?? [],
      )
      expect(cropOwnerWrites).toHaveLength(1)
      expect(cropOwnerWrites[0]?.state).toMatchObject({
        crops: [
          { dimension: 'overworld', position: cropPosition, crop: 'wheat_crop', growthSecs: 160 },
          { dimension: 'overworld', position: wartPosition, crop: 'nether_wart_crop', growthSecs: 160 },
        ],
      })
      yield* runFrames(cropComposition.stages, 1, DeltaTimeSecs(0))
      expect(cropComposition.stateWorld.batches).toHaveLength(3)
      expect(cropComposition.stateWorld.adapterWrites.flatMap((write) =>
        write.ownerChanges?.filter(({ ownerId }) => ownerId === GAMEPLAY_CROPS_OWNER_ID) ?? [],
      )).toHaveLength(1)

      const saplingPosition = fixtureBlockPosition(4, 64, 4)
      const saplingComposition = yield* makeProductionComposition([
        [saplingPosition, cell('sapling', stateFor('sapling'))],
      ])
      yield* Ref.set(saplingComposition.state.rollSeed, 1)
      yield* runFrames(saplingComposition.stages, 1, DeltaTimeSecs(1))
      expect(saplingComposition.stateWorld.cells.get(blockKey(saplingPosition))?.state.stage).toBe(1)
      expect(saplingComposition.stateWorld.batches.flatMap((batch) => batch.edits).filter((edit) =>
        blockKey(edit.position) === blockKey(saplingPosition),
      )).toHaveLength(1)
      yield* runFrames(saplingComposition.stages, 1, DeltaTimeSecs(1))
      expect(saplingComposition.stateWorld.cells.get(blockKey(saplingPosition))?.state.stage).toBe(1)
      expect(saplingComposition.stateWorld.batches.flatMap((batch) => batch.edits).filter((edit) =>
        blockKey(edit.position) === blockKey(saplingPosition),
      )).toHaveLength(1)
      expect(yield* Ref.get(saplingComposition.state.blockStateRuleResults)).toMatchObject([
        { outcome: { _tag: 'Applied', edits: [{ state: { stage: 1 } }] } },
        { outcome: { _tag: 'NoChange', reason: 'growthMiss' } },
      ])
      yield* saplingComposition.store.api.unload(fixtureChunkCoord(0, 0))
      yield* runFrames(saplingComposition.stages, 1, DeltaTimeSecs(1))
      expect(saplingComposition.stateWorld.batches).toHaveLength(1)
    }),
  )

  it.effect('keeps CropOwner as the clock when state projection races an unload or cannot write', () =>
    Effect.gen(function* () {
      const position = fixtureBlockPosition(2, 64, 2)
      const crop = { dimension: 'overworld' as const, position, crop: 'wheat_crop' as const, growthSecs: 0 }
      let reads = 0
      const recovered = yield* makeProductionComposition(
        [[position, cell('wheat_crop', stateFor('wheat_crop'))]],
        emptySlots(),
        { crops: [crop] },
        {
          read: () => Effect.sync(() => {
            reads += 1
            return reads === 1
              ? { _tag: 'Unavailable' as const, reason: 'ChunkNotLoaded' as const }
              : { _tag: 'Found' as const, cell: cell('wheat_crop', { age: 0 }) }
          }),
        },
      )
      yield* runFrames(recovered.stages, 1, DeltaTimeSecs(69))

      expect(reads).toBe(2)
      expect(recovered.stateWorld.batches.flatMap((batch) => batch.edits)).toMatchObject([
        { position, state: { age: 1 } },
      ])
      expect(recovered.stateWorld.adapterWrites[0]?.ownerChanges?.map(({ ownerId }) => ownerId))
        .toContain(GAMEPLAY_CROPS_OWNER_ID)
      expect(yield* Ref.get(recovered.state.blockStateRuleResults)).toMatchObject([
        { outcome: { _tag: 'Applied', edits: [{ state: { age: 1 } }] } },
      ])

      const rejectedWrite = yield* makeProductionComposition(
        [[position, cell('wheat_crop', stateFor('wheat_crop'))]],
        emptySlots(),
        { crops: [crop] },
        { write: () => Effect.succeed({ _tag: 'Unsupported' as const, operation: 'writeState' as const }) },
      )
      yield* runFrames(rejectedWrite.stages, 1, DeltaTimeSecs(69))

      expect(rejectedWrite.stateWorld.batches).toHaveLength(0)
      expect(yield* Ref.get(rejectedWrite.state.blockStateRuleResults)).toMatchObject([
        { outcome: { _tag: 'Unsupported', operation: 'writeState', position } },
      ])
      const owner = yield* rejectedWrite.commit.coordinator.snapshot(GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema)
      expect(owner.state.crops).toMatchObject([{ growthSecs: 69 }])

      const unavailableRead = yield* makeProductionComposition(
        [[position, cell('wheat_crop', stateFor('wheat_crop'))]],
        emptySlots(),
        { crops: [crop] },
        { read: () => Effect.succeed({ _tag: 'Unavailable' as const, reason: 'ChunkNotLoaded' as const }) },
      )
      yield* runFrames(unavailableRead.stages, 1, DeltaTimeSecs(69))

      expect(unavailableRead.stateWorld.batches).toHaveLength(0)
      expect(yield* Ref.get(unavailableRead.state.blockStateRuleResults)).toMatchObject([
        { outcome: { _tag: 'Unavailable', reason: 'ChunkNotLoaded', position } },
      ])
      const unavailableOwner = yield* unavailableRead.commit.coordinator.snapshot(GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema)
      expect(unavailableOwner.state.crops).toMatchObject([{ growthSecs: 69 }])

      const missingAge = yield* makeProductionComposition(
        [[position, cell('wheat_crop', stateFor('wheat_crop'))]],
        emptySlots(),
        { crops: [crop] },
        { read: () => Effect.succeed({ _tag: 'Found' as const, cell: cell('wheat_crop', {}) }) },
      )
      yield* runFrames(missingAge.stages, 1, DeltaTimeSecs(69))

      expect(missingAge.stateWorld.batches).toHaveLength(0)
      expect(yield* Ref.get(missingAge.state.blockStateRuleResults)).toMatchObject([
        { outcome: { _tag: 'InvalidState', position } },
      ])
      const missingAgeOwner = yield* missingAge.commit.coordinator.snapshot(GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema)
      expect(missingAgeOwner.state.crops).toMatchObject([{ growthSecs: 69 }])
    }),
  )

  it.effect('does not rewrite a crop whose state age already matches its mature CropOwner clock', () =>
    Effect.gen(function* () {
      const position = fixtureBlockPosition(2, 64, 2)
      const mature = { dimension: 'overworld' as const, position, crop: 'wheat_crop' as const, growthSecs: 480 }
      const composition = yield* makeProductionComposition(
        [[position, cell('wheat_crop', { ...stateFor('wheat_crop'), age: 7 })]],
        emptySlots(),
        { crops: [mature] },
      )
      yield* runFrames(composition.stages, 1, DeltaTimeSecs(1))

      expect(composition.stateWorld.batches).toHaveLength(0)
      expect(yield* Ref.get(composition.state.blockStateRuleResults)).toStrictEqual([])
    }),
  )

  it.effect('skips saplings when light is unavailable or below the growth threshold', () =>
    Effect.gen(function* () {
      const first = fixtureBlockPosition(4, 64, 4)
      const second = fixtureBlockPosition(5, 64, 4)
      let reads = 0
      const composition = yield* makeProductionComposition([
        [first, cell('sapling', stateFor('sapling'))],
        [second, cell('sapling', stateFor('sapling'))],
      ], emptySlots(), { crops: [] }, {}, {
        getLight: () => Effect.sync(() => {
          reads += 1
          return reads === 1
            ? { _tag: 'ChunkNotLoaded' as const }
            : { _tag: 'Light' as const, sky: 8, block: 0 }
        }),
      })
      yield* runFrames(composition.stages, 1, DeltaTimeSecs(1))

      expect(reads).toBe(2)
      expect(composition.stateWorld.batches).toHaveLength(0)
      expect(yield* Ref.get(composition.state.blockStateRuleResults)).toStrictEqual([])
    }),
  )

  it.effect('records a failed sapling light read once as a SaplingGrowth fault and leaves the sapling unchanged', () =>
    Effect.gen(function* () {
      const position = fixtureBlockPosition(4, 64, 4)
      const reason = new LightQueueUnderflowError({ index: 4 })
      let reads = 0
      const composition = yield* makeProductionComposition(
        [[position, cell('sapling', stateFor('sapling'))]],
        emptySlots(),
        { crops: [] },
        {},
        {
          getLight: () => Effect.suspend(() => {
            reads += 1
            return Effect.fail(reason)
          }),
        },
      )
      yield* runFrames(composition.stages, 2, DeltaTimeSecs(1))

      expect(reads).toBe(2)
      expect(yield* drainGameplayEntityStageFaults(composition.state)).toStrictEqual([{
        _tag: 'WorldDataFailure',
        source: 'SaplingGrowth',
        operation: 'ReadLight',
        position,
        reason,
      }])
      expect(composition.stateWorld.batches).toHaveLength(0)
      expect(yield* Ref.get(composition.state.blockStateRuleResults)).toStrictEqual([])
      expect(composition.stateWorld.cells.get(blockKey(position))?.state.stage).toBe(0)
    }),
  )

  it.effect('checks the vertical world boundary before attempting sapling tree growth', () =>
    Effect.gen(function* () {
      const topSapling = fixtureBlockPosition(4, 255, 4)
      const nearTopSapling = fixtureBlockPosition(5, 254, 4)
      const composition = yield* makeProductionComposition(
        [
          [topSapling, cell('sapling', { stage: 1 })],
          [nearTopSapling, cell('sapling', { stage: 1 })],
        ],
        emptySlots(),
        { crops: [] },
        {},
        { getLight: () => Effect.succeed({ _tag: 'Light', sky: 15, block: 0 }) },
      )
      yield* Ref.set(composition.state.rollSeed, 1)
      yield* runFrames(composition.stages, 1, DeltaTimeSecs(1))

      expect(yield* Ref.get(composition.state.blockStateRuleResults)).toMatchObject([
        { outcome: { _tag: 'NoChange', reason: 'outOfWorld' } },
        { outcome: { _tag: 'NoChange', reason: 'outOfWorld' } },
      ])
      expect(composition.stateWorld.batches).toHaveLength(0)
      expect(composition.stateWorld.cells.get(blockKey(topSapling))?.state.stage).toBe(1)
      expect(composition.stateWorld.cells.get(blockKey(nearTopSapling))?.state.stage).toBe(1)
    }),
  )

  it.effect('discards an indexed sapling chunk when a concurrent peek observes it unloaded', () =>
    Effect.gen(function* () {
      const position = fixtureBlockPosition(4, 64, 4)
      const composition = yield* makeProductionComposition(
        [[position, cell('sapling', stateFor('sapling'))]],
        emptySlots(),
        { crops: [] },
        {},
        { peek: () => Effect.succeed(undefined) },
      )
      yield* runFrames(composition.stages, 1, DeltaTimeSecs(1))

      expect(composition.stateWorld.batches).toHaveLength(0)
      expect(yield* Ref.get(composition.state.blockStateRuleResults)).toStrictEqual([])
    }),
  )

  it.effect('keeps sapling growth untried when a tree-space read reports an unloaded chunk', () =>
    Effect.gen(function* () {
      const saplingPosition = fixtureBlockPosition(4, 64, 4)
      const composition = yield* makeProductionComposition(
        [[saplingPosition, cell('sapling', { stage: 1 })]],
        emptySlots(),
        { crops: [] },
        {},
        {
          getBlock: () => Effect.succeed({ _tag: 'ChunkNotLoaded' as const }),
          getLight: () => Effect.succeed({ _tag: 'Light', sky: 15, block: 0 }),
        },
      )
      yield* Ref.set(composition.state.rollSeed, 1)
      yield* runFrames(composition.stages, 1, DeltaTimeSecs(1))

      expect(yield* Ref.get(composition.state.blockStateRuleResults)).toMatchObject([
        { outcome: { _tag: 'NoChange', reason: 'chunkNotLoaded' } },
      ])
      expect(composition.stateWorld.batches).toHaveLength(0)
      expect(composition.stateWorld.cells.get(blockKey(saplingPosition))?.state.stage).toBe(1)
    }),
  )

  it.effect('reports an unregistered block id from a tree-space read through the registered stage', () =>
    Effect.gen(function* () {
      const unregisteredSapling = fixtureBlockPosition(5, 64, 4)
      const unregisteredSpace = fixtureBlockPosition(5, 65, 4)
      const unregisteredBlock = BlockId(65_535)
      const composition = yield* makeProductionComposition(
        [
          [unregisteredSapling, cell('sapling', { stage: 1 })],
        ],
        emptySlots(),
        { crops: [] },
        {},
        {
          getBlock: (position) => {
            if (position.x === 5 && position.y === 65) {
              return Effect.succeed({ _tag: 'Block', block: unregisteredBlock })
            }
            return Effect.succeed({ _tag: 'Block', block: AIR_BLOCK_ID })
          },
          getLight: () => Effect.succeed({ _tag: 'Light', sky: 15, block: 0 }),
        },
      )
      yield* runFrames(composition.stages, 1, DeltaTimeSecs(1))

      expect(yield* Ref.get(composition.state.blockStateRuleResults)).toMatchObject([
        {
          outcome: {
            _tag: 'BlockTypeDecodeFailed',
            position: unregisteredSpace,
            block: unregisteredBlock,
            failure: { _tag: 'UnregisteredBlockId' },
          },
        },
      ])
      expect(composition.stateWorld.batches).toHaveLength(0)
      expect(composition.stateWorld.cells.get(blockKey(unregisteredSapling))?.state.stage).toBe(1)
    }),
  )

  it.effect('distinguishes blocked tree space from an unloaded second tree cell', () =>
    Effect.gen(function* () {
      const blockedSapling = fixtureBlockPosition(4, 64, 4)
      const unloadedSapling = fixtureBlockPosition(5, 64, 4)
      const composition = yield* makeProductionComposition(
        [
          [blockedSapling, cell('sapling', { stage: 1 })],
          [unloadedSapling, cell('sapling', { stage: 1 })],
        ],
        emptySlots(),
        { crops: [] },
        {},
        {
          getBlock: (position) => {
            if (position.x === 4 && position.y === 65) {
              return Effect.succeed({ _tag: 'Block', block: blockId('stone') })
            }
            if (position.x === 5 && position.y === 65) {
              return Effect.succeed({ _tag: 'Block', block: AIR_BLOCK_ID })
            }
            if (position.x === 5 && position.y === 66) return Effect.succeed({ _tag: 'ChunkNotLoaded' })
            return Effect.succeed({ _tag: 'Block', block: AIR_BLOCK_ID })
          },
          getLight: () => Effect.succeed({ _tag: 'Light', sky: 15, block: 0 }),
        },
      )
      yield* Ref.set(composition.state.rollSeed, 1)
      yield* runFrames(composition.stages, 1, DeltaTimeSecs(1))

      expect(yield* Ref.get(composition.state.blockStateRuleResults)).toMatchObject([
        { outcome: { _tag: 'NoChange', reason: 'blocked' } },
        { outcome: { _tag: 'NoChange', reason: 'chunkNotLoaded' } },
      ])
      expect(composition.stateWorld.batches).toHaveLength(0)
      expect(composition.stateWorld.cells.get(blockKey(blockedSapling))?.state.stage).toBe(1)
      expect(composition.stateWorld.cells.get(blockKey(unloadedSapling))?.state.stage).toBe(1)
    }),
  )

  const DARK = { getLight: () => Effect.succeed({ _tag: 'Light' as const, sky: 0, block: 0 }) }
  const typeAt = (
    composition: Effect.Success<ReturnType<typeof makeProductionComposition>>,
    position: BlockPosition,
  ): BlockId | undefined => composition.stateWorld.cells.get(blockKey(position))?.block

  for (const { plant, support, beside } of [
    { plant: 'sugar_cane', support: 'sand', beside: 'water' },
    { plant: 'cactus', support: 'sand', beside: 'sand' },
  ] as const) {
    it.effect(`grows ${plant} by one block at its random tick`, () =>
      Effect.gen(function* () {
        const base = fixtureBlockPosition(4, 64, 4)
        const above = fixtureBlockPosition(4, 65, 4)
        const composition = yield* makeProductionComposition([
          [fixtureBlockPosition(4, 63, 4), cell(support, stateFor(support))],
          [fixtureBlockPosition(5, 63, 4), cell(beside, stateFor(beside))],
          [base, cell(plant, { age: 15 })],
        ])
        yield* Ref.set(composition.state.rollSeed, 1)
        yield* runFrames(composition.stages, 1, DeltaTimeSecs(1))

        expect(typeAt(composition, above)).toBe(blockId(plant))
        expect(composition.stateWorld.cells.get(blockKey(above))?.state.age).toBe(0)
        expect(composition.stateWorld.cells.get(blockKey(base))?.state.age).toBe(0)
      }),
    )
  }

  it.effect('spreads a mushroom to a dark supported cell nearby', () =>
    Effect.gen(function* () {
      const mushroom = fixtureBlockPosition(8, 64, 8)
      const floor = Array.from({ length: 256 }, (_, index) =>
        [fixtureBlockPosition(index % 16, 63, Math.floor(index / 16)), cell('dirt', stateFor('dirt'))] as const)
      const composition = yield* makeProductionComposition(
        [...floor, [mushroom, cell('brown_mushroom', stateFor('brown_mushroom'))]],
        emptySlots(),
        { crops: [] },
        {},
        DARK,
      )
      yield* Ref.set(composition.state.rollSeed, 1)
      yield* runFrames(composition.stages, 1, DeltaTimeSecs(1))

      const mushrooms = [...composition.stateWorld.cells.values()].filter(({ block }) => block === blockId('brown_mushroom'))
      expect(mushrooms).toHaveLength(2)
    }),
  )

  it.effect('keeps a mushroom from spreading into light, and records light it cannot read', () =>
    Effect.gen(function* () {
      const reason = new LightQueueUnderflowError({ index: 4 })
      const floor = Array.from({ length: 256 }, (_, index) =>
        [fixtureBlockPosition(index % 16, 63, Math.floor(index / 16)), cell('dirt', stateFor('dirt'))] as const)
      const run = (getLight: ChunkStoreApi['getLight']) => Effect.gen(function* () {
        const composition = yield* makeProductionComposition(
          [...floor, [fixtureBlockPosition(8, 64, 8), cell('brown_mushroom', stateFor('brown_mushroom'))]],
          emptySlots(), { crops: [] }, {}, { getLight },
        )
        yield* Ref.set(composition.state.rollSeed, 1)
        yield* runFrames(composition.stages, 1, DeltaTimeSecs(1))
        expect(composition.stateWorld.batches).toHaveLength(0)
        return yield* drainGameplayEntityStageFaults(composition.state)
      })
      expect(yield* run(() => Effect.succeed({ _tag: 'Light', sky: 15, block: 0 }))).toStrictEqual([])
      expect(yield* run(() => Effect.fail(reason))).toMatchObject([
        { _tag: 'WorldDataFailure', source: 'SaplingGrowth', operation: 'ReadLight', reason },
      ])
    }),
  )

  it.effect('reports a plant whose growth the world refuses', () =>
    Effect.gen(function* () {
      const cactus = fixtureBlockPosition(4, 64, 4)
      const composition = yield* makeProductionComposition(
        [[fixtureBlockPosition(4, 63, 4), cell('sand', stateFor('sand'))], [cactus, cell('cactus', { age: 15 })]],
        emptySlots(),
        { crops: [] },
        { write: () => Effect.succeed({ _tag: 'Unsupported', operation: 'writeState' }) },
      )
      yield* Ref.set(composition.state.rollSeed, 1)
      yield* runFrames(composition.stages, 1, DeltaTimeSecs(2))

      expect(yield* Ref.get(composition.state.blockStateRuleResults)).toStrictEqual([{
        requestId: 'plant-growth:4:64:4:0',
        outcome: { _tag: 'Unsupported', operation: 'writeState', position: cactus },
      }])
    }),
  )

  it.effect('keeps the bone meal when it does not change the sapling, and says why', () =>
    Effect.gen(function* () {
      const position = fixtureBlockPosition(4, 64, 4)
      const boneMeal = [Result.getOrThrow(makeItemStack('bone_meal', 1)), ...emptySlots().slice(1)]
      for (const { slots, port, outcome } of [
        { slots: boneMeal, port: {}, outcome: { _tag: 'noGrowth', at: position, block: 'sapling' } },
        { slots: emptySlots(), port: {}, outcome: { _tag: 'noGrowth', at: position, block: 'sapling' } },
        {
          slots: boneMeal,
          port: { read: () => Effect.succeed({ _tag: 'Unavailable' as const, reason: 'ChunkNotLoaded' as const }) },
          outcome: { _tag: 'stateUnavailable', at: position, reason: 'ChunkNotLoaded' },
        },
        {
          slots: boneMeal,
          port: { read: () => Effect.succeed({ _tag: 'Unsupported' as const, operation: 'readState' as const }) },
          outcome: { _tag: 'stateUnsupported', at: position, block: 'sapling', operation: 'readState' },
        },
        {
          slots: boneMeal,
          port: {
            read: () => Effect.succeed({ _tag: 'Found' as const, cell: cell('sapling', stateFor('sapling')) }),
            write: () => Effect.succeed({ _tag: 'Unsupported' as const, operation: 'writeState' as const }),
          },
          outcome: { _tag: 'stateUnsupported', at: position, block: 'sapling', operation: 'writeState' },
        },
      ]) {
        const composition = yield* makeProductionComposition([
          [position, cell('sapling', { stage: 1 })],
          [fixtureBlockPosition(4, 65, 4), cell('stone', stateFor('stone'))],
        ], slots, { crops: [] }, port)
        yield* Ref.set(composition.state.rollSeed, 1)
        yield* requestBoneMeal(composition.state, 'sapling', position)
        yield* runFrames(composition.stages, 1, DeltaTimeSecs(0))

        expect(yield* drainItemUseResults(composition.state)).toStrictEqual([{
          action: 'ApplyBoneMeal', requestId: 'sapling', heldItem: 'bone_meal', success: false, consumedCount: 0, outcome,
        }])
        expect(composition.stateWorld.batches).toHaveLength(0)
      }
    }),
  )

  it.effect('grows crops on farmland near water faster than crops far from it', () =>
    Effect.gen(function* () {
      const [near, far] = [fixtureBlockPosition(4, 64, 4), fixtureBlockPosition(14, 64, 4)]
      const composition = yield* makeProductionComposition(
        [
          [fixtureBlockPosition(0, 63, 4), cell('water', stateFor('water'))],
          ...[near, far].flatMap((position) => [
            [fixtureBlockPosition(position.x, 63, position.z), cell('farmland', stateFor('farmland'))] as const,
            [position, cell('potato_crop', { age: 0 })] as const,
          ]),
        ],
        emptySlots(),
        Schema.decodeUnknownSync(CropSnapshotSchema)({
          crops: [near, far].map((position) => ({ dimension: 'overworld', position, crop: 'potato_crop', growthSecs: 0 })),
        }),
      )
      yield* runFrames(composition.stages, 12, DeltaTimeSecs(8))

      const { crops } = (yield* composition.commit.coordinator.snapshot(GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema)).state
      const [nearSecs, farSecs] = [near, far].map(({ x }) => crops.find(({ position }) => position.x === x)?.growthSecs ?? 0)
      expect(farSecs).toBeCloseTo(96, 9)
      expect(nearSecs).toBeGreaterThan(Number(farSecs) * 1.2)
    }),
  )
})
