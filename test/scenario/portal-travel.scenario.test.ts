import { describe, expect, it } from '@effect/vitest'
import { DeltaTimeSecs, BlockAxis, BlockId, PositionAxis, blockPosition, blockIdOf, type BlockPosition } from '@nerima-games/mc-kernel'
import { makeTimeService, PlayerServiceSnapshotSchema, WorldCommitEmptyRequest, type PlayerPose } from '@nerima-games/mc-sim'
import { END_PORTAL_BLOCK, type Dimension } from '@nerima-games/mc-worldgen'
import { Effect, Option, Ref } from 'effect'
import {
  drainEndPortalTravels,
  drainPortalTravels,
  gameplayStages,
  makeGameplayFrameState,
  requestBlockMining,
} from '../../src/stages/registration'
import type { GameplayStageCommitServices } from '../../src/stages/registration-core'
import { makeGameplayCommitServices, makeTransactionalChunkStoreDouble } from '../support/transactional-stage-doubles'
import { world } from '../support/chunk-store-double'
import { makeEntityManagerDouble } from '../support/entity-manager-double'
import { runFrames } from '../support/frame-runner'
import { stepOutOfPortalAndBack } from '../support/portal-walk'
import { makeInventoryDouble } from '../support/inventory-service-double'
import { SPAWN_POSE } from '../support/player-service-double'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame'
import { END_ARRIVAL_ORIGIN } from '../../src/domain/end-portal-travel'
import { PORTAL_ACTIVATION_SECS, PORTAL_REENTRY_COOLDOWN_SECS } from '../../src/domain/portal-dwell'

const atBlockPosition = (x: number, y: number, z: number): BlockPosition =>
  blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z))

const playerPoseAt = (cell: BlockPosition): PlayerPose => ({
  ...SPAWN_POSE,
  feetPosition: {
    x: PositionAxis(cell.x),
    y: PositionAxis(cell.y),
    z: PositionAxis(cell.z),
  },
})

const makePortalScenario = (
  blocks: ReadonlyArray<readonly [BlockPosition, BlockId]>,
  initialCell: BlockPosition,
  initialDimension: Dimension,
  wrapCommit: (commit: GameplayStageCommitServices) => GameplayStageCommitServices = (commit) => commit,
) =>
  Effect.gen(function* () {
    const store = yield* makeTransactionalChunkStoreDouble(world(blocks), ['0,0'])
    const roster = yield* makeEntityManagerDouble<MobBehaviour>()
    const inventory = yield* makeInventoryDouble()
    const commit = wrapCommit(yield* makeGameplayCommitServices(store.api, inventory.api, {
      playerPose: playerPoseAt(initialCell),
      dimension: initialDimension,
    }))
    const time = yield* makeTimeService()
    const state = yield* makeGameplayFrameState
    const stages = gameplayStages(
      state,
      store.api,
      roster.api,
      inventory.api,
      undefined,
      time,
      undefined,
      {},
      commit,
    )

    return { commit, state, stages }
  })

const snapshot = (commit: GameplayStageCommitServices) =>
  commit.coordinator.snapshot(commit.playerOwnerId, PlayerServiceSnapshotSchema)

describe('portal travel through gameplay stages', () => {
  const frameSeconds = 0.1
  const delta = DeltaTimeSecs(frameSeconds)
  const framesFor = (seconds: number) => Math.ceil(seconds / frameSeconds)
  const activationFrames = framesFor(PORTAL_ACTIVATION_SECS) + 1
  const cooldownFrames = framesFor(PORTAL_REENTRY_COOLDOWN_SECS)
  const cooldownProbeFrames = Math.max(0, cooldownFrames - 1)
  const framesAfterCooldownProbe = cooldownFrames - cooldownProbeFrames + framesFor(PORTAL_ACTIVATION_SECS)

  it.effect('cancels mining when portal travel changes the player dimension', () =>
    Effect.gen(function* () {
      const portal = atBlockPosition(8, 64, 8)
      const target = atBlockPosition(9, 64, 8)
      const netherPortal = Option.getOrThrow(blockIdOf('nether_portal'))
      const dirt = Option.getOrThrow(blockIdOf('dirt'))
      const { commit, state, stages } = yield* makePortalScenario(
        [[portal, netherPortal], [target, dirt]], portal, 'overworld',
      )
      yield* Ref.set(state.portalDwell, { _tag: 'Standing', dwelledSecs: PORTAL_ACTIVATION_SECS - frameSeconds })
      yield* requestBlockMining(state, { position: target, dimension: 'overworld' })
      yield* runFrames(stages, 1, delta)
      expect((yield* snapshot(commit)).state.pose.feetPosition.dimension).toBe('nether')
      expect(yield* Ref.get(state.miningProgress)).toBeNull()
      expect(yield* Ref.get(state.pendingBreaks)).toEqual([])
    }),
  )

  it.effect('leaves a player who stays in the arrival portal in the Nether', () =>
    Effect.gen(function* () {
      const overworldCell = atBlockPosition(8, 64, 8)
      const netherCell = atBlockPosition(1, 64, 1)
      const netherPortal = Option.getOrThrow(blockIdOf('nether_portal'))
      const { commit, state, stages } = yield* makePortalScenario(
        [[overworldCell, netherPortal], [netherCell, netherPortal]],
        overworldCell,
        'overworld',
      )

      yield* runFrames(stages, activationFrames, delta)
      expect(yield* drainPortalTravels(state)).toHaveLength(1)

      yield* runFrames(stages, framesFor(30), delta)

      expect((yield* snapshot(commit)).state.pose.feetPosition).toStrictEqual({ dimension: 'nether', x: 1, y: 64, z: 1 })
      expect(yield* drainPortalTravels(state)).toStrictEqual([])
    }),
  )

  it.effect('crosses a Nether portal both ways and waits out cooldown before returning', () =>
    Effect.gen(function* () {
      const overworldCell = atBlockPosition(8, 64, 8)
      const netherCell = atBlockPosition(1, 64, 1)
      const netherPortal = Option.getOrElse(blockIdOf('nether_portal'), () => BlockId(118))
      const { commit, state, stages } = yield* makePortalScenario(
        [[overworldCell, netherPortal], [netherCell, netherPortal]],
        overworldCell,
        'overworld',
      )

      const before = yield* snapshot(commit)
      expect(before.state.pose.feetPosition).toStrictEqual({ dimension: 'overworld', x: 8, y: 64, z: 8 })

      yield* runFrames(stages, activationFrames, delta)

      const nether = yield* snapshot(commit)
      expect(nether.state.pose.feetPosition).toStrictEqual({ dimension: 'nether', x: 1, y: 64, z: 1 })
      const [outbound] = yield* drainPortalTravels(state)
      expect(outbound?.sourceDimension).toBe('overworld')
      expect(outbound?.sourcePosition).toStrictEqual(overworldCell)
      expect(outbound?.plan.toDimension).toBe('nether')
      expect(outbound?.plan.destination).toStrictEqual(netherCell)

      yield* stepOutOfPortalAndBack(commit, runFrames(stages, 1, delta))
      yield* runFrames(stages, cooldownProbeFrames, delta)

      const cooling = yield* snapshot(commit)
      expect(cooling.state.pose.feetPosition).toStrictEqual({ dimension: 'nether', x: 1, y: 64, z: 1 })
      expect(yield* drainPortalTravels(state)).toStrictEqual([])

      yield* runFrames(stages, framesAfterCooldownProbe, delta)

      const returned = yield* snapshot(commit)
      expect(returned.state.pose.feetPosition).toStrictEqual({ dimension: 'overworld', x: 8, y: 64, z: 8 })
      const [inbound] = yield* drainPortalTravels(state)
      expect(inbound?.sourceDimension).toBe('nether')
      expect(inbound?.sourcePosition).toStrictEqual(netherCell)
      expect(inbound?.plan.toDimension).toBe('overworld')
      expect(inbound?.plan.destination).toStrictEqual(overworldCell)
    }),
  )

  it.effect('tries again without leaving the portal when the travel commit fails', () =>
    Effect.gen(function* () {
      const cell = atBlockPosition(8, 64, 8)
      const rejected = yield* Ref.make(0)
      const { commit, state, stages } = yield* makePortalScenario(
        [[cell, Option.getOrThrow(blockIdOf('nether_portal'))]],
        cell,
        'overworld',
        (services) => ({
          ...services,
          coordinator: {
            ...services.coordinator,
            commit: (request) => Effect.gen(function* () {
              const movesPlayer = request.changes.some(({ ownerId }) => ownerId === services.playerOwnerId)
              if (!movesPlayer || (yield* Ref.get(rejected)) > 0) return yield* services.coordinator.commit(request)
              yield* Ref.update(rejected, (count) => count + 1)
              return yield* Effect.fail(new WorldCommitEmptyRequest())
            }),
          },
        }),
      )

      yield* runFrames(stages, activationFrames, delta)
      expect(yield* Ref.get(rejected)).toBe(1)
      expect((yield* snapshot(commit)).state.pose.feetPosition.dimension).toBe('overworld')
      expect(yield* drainPortalTravels(state)).toStrictEqual([])

      yield* runFrames(stages, cooldownFrames + activationFrames, delta)
      expect((yield* snapshot(commit)).state.pose.feetPosition.dimension).toBe('nether')
      expect(yield* drainPortalTravels(state)).toHaveLength(1)
    }),
  )

  it.effect('crosses an End portal out and back after the re-entry cooldown', () =>
    Effect.gen(function* () {
      const overworldCell = atBlockPosition(0, 64, 0)
      const endArrivalCell = atBlockPosition(0, END_ARRIVAL_ORIGIN.y + 1, 0)
      // The stage consumes an active portal block; frame filling is not wired to a gameplay stage.
      const { commit, state, stages } = yield* makePortalScenario(
        [
          [overworldCell, END_PORTAL_BLOCK.PORTAL],
          [endArrivalCell, END_PORTAL_BLOCK.PORTAL],
        ],
        overworldCell,
        'overworld',
      )

      yield* runFrames(stages, activationFrames, delta)

      const end = yield* snapshot(commit)
      expect(end.state.pose.feetPosition).toStrictEqual({ dimension: 'end', x: 0, y: END_ARRIVAL_ORIGIN.y + 1, z: 0 })
      const [outbound] = yield* drainEndPortalTravels(state)
      expect(outbound?.sourceDimension).toBe('overworld')
      expect(outbound?.toDimension).toBe('end')
      expect(outbound?.destination).toStrictEqual(endArrivalCell)
      expect(outbound?.arrival?.platform).toHaveLength(25)

      yield* stepOutOfPortalAndBack(commit, runFrames(stages, 1, delta))
      yield* runFrames(stages, cooldownProbeFrames, delta)

      const cooling = yield* snapshot(commit)
      expect(cooling.state.pose.feetPosition).toStrictEqual({ dimension: 'end', x: 0, y: END_ARRIVAL_ORIGIN.y + 1, z: 0 })
      expect(yield* drainEndPortalTravels(state)).toStrictEqual([])

      yield* runFrames(stages, framesAfterCooldownProbe, delta)

      const overworld = yield* snapshot(commit)
      expect(overworld.state.pose.feetPosition).toStrictEqual({ dimension: 'overworld', x: 0, y: 64, z: 0 })
      const [inbound] = yield* drainEndPortalTravels(state)
      expect(inbound?.sourceDimension).toBe('end')
      expect(inbound?.toDimension).toBe('overworld')
      expect(inbound?.destination).toStrictEqual(overworldCell)
      expect(inbound?.arrival).toBeUndefined()
    }),
  )
})
