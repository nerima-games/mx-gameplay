import { PositionAxis } from '@nerima-games/mc-kernel'
import { PlayerServiceSnapshotSchema } from '@nerima-games/mc-sim'
import { Effect } from 'effect'
import type { GameplayStageCommitServices } from '../../src/stages/registration-core'

type PlayerCommit = Pick<GameplayStageCommitServices, 'coordinator' | 'playerOwnerId'>
type CoordinatorError = Effect.Error<ReturnType<PlayerCommit['coordinator']['commit' | 'snapshot']>>

const OUT_OF_THE_SHEET = 2

/** Walks the player out of the portal for one frame and back to the same spot. */
export const stepOutOfPortalAndBack = <E, R>(
  { coordinator, playerOwnerId }: PlayerCommit,
  frame: Effect.Effect<unknown, E, R>,
): Effect.Effect<void, E | CoordinatorError, R> =>
  Effect.gen(function* () {
    const inside = (yield* coordinator.snapshot(playerOwnerId, PlayerServiceSnapshotSchema)).state.pose
    const stand = (pose: typeof inside) =>
      Effect.flatMap(coordinator.revision, (expectedRevision) =>
        coordinator.commit({
          expectedRevision,
          expectedDimensions: [],
          changes: [{ ownerId: playerOwnerId, state: { pose } }],
        }))
    const { feetPosition } = inside
    yield* stand({
      ...inside,
      feetPosition: { ...feetPosition, z: PositionAxis(feetPosition.z + OUT_OF_THE_SHEET) },
    })
    yield* frame
    yield* stand(inside)
  })
