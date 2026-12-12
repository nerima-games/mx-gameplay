import { monotonicSecs, type Dimension } from '@nerima-games/mc-kernel'
import {
  cameraPoseOf, PlayerServiceSnapshotSchema,
  type PlayerPose, type PlayerServiceApi, type WorldCommitCoordinatorApi,
} from '@nerima-games/mc-sim'
import { Effect } from 'effect'
import { makeInMemoryPlayer } from '../domain/in-memory-player.js'
import { GAMEPLAY_PLAYER_OWNER_ID } from '../stages/gameplay-owner-registrations.js'

export const makeOwnerPlayer = (coordinator: WorldCommitCoordinatorApi): PlayerServiceApi => {
  const ownerSnapshot = coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
  const committed = Effect.orDie(ownerSnapshot)
  const pose = Effect.map(committed, ({ state }): PlayerPose => ({
    feetPosition: {
      x: state.pose.feetPosition.x, y: state.pose.feetPosition.y, z: state.pose.feetPosition.z,
    },
    yawRadians: state.pose.yawRadians,
    pitchRadians: state.pose.pitchRadians,
  }))
  const write = <A, E>(operation: (player: PlayerServiceApi) => Effect.Effect<A, E>): Effect.Effect<A, E> =>
    Effect.gen(function* () {
      const snapshot = yield* committed
      const current = snapshot.state.pose
      const player = yield* Effect.orDie(makeInMemoryPlayer({
        feetPosition: { x: current.feetPosition.x, y: current.feetPosition.y, z: current.feetPosition.z },
        yawRadians: current.yawRadians, pitchRadians: current.pitchRadians,
      }, current.feetPosition.dimension))
      const result = yield* operation(player)
      const [nextPose, dimension] = yield* Effect.all([player.pose, player.dimension])
      yield* Effect.orDie(coordinator.commit({
        expectedRevision: snapshot.revision,
        expectedDimensions: [],
        changes: [{ ownerId: GAMEPLAY_PLAYER_OWNER_ID, state: playerState(nextPose, dimension) }],
      }))
      return result
    })
  return {
    pose,
    dimension: Effect.map(committed, ({ state }) => state.pose.feetPosition.dimension),
    look: (yaw, pitch) => write((player) => player.look(yaw, pitch)),
    moveTo: (feet) => write((player) => player.moveTo(feet)),
    setDimension: (dimension) => write((player) => player.setDimension(dimension)),
    cameraPose: Effect.flatMap(monotonicSecs, (now) => Effect.flatMap(pose, (current) => Effect.fromResult(cameraPoseOf(current, now)))),
    restore: (nextPose, dimension) => write((player) => player.restore(nextPose, dimension)),
    snapshot: ownerSnapshot,
    replicatedCandidate: Effect.map(committed, ({ state }) => state),
    submitReplicatedCandidate: (expectedRevision, expectedDimensionRevision) =>
      Effect.flatMap(ownerSnapshot, ({ state }) => coordinator.commit({
        expectedRevision,
        expectedDimensions: [{ dimension: state.pose.feetPosition.dimension, expectedRevision: expectedDimensionRevision }],
        changes: [{ ownerId: GAMEPLAY_PLAYER_OWNER_ID, state }],
      })),
    reset: write((player) => player.reset),
  }
}

const playerState = (pose: PlayerPose, dimension: Dimension) => ({
  pose: { feetPosition: { dimension, ...pose.feetPosition }, yawRadians: pose.yawRadians, pitchRadians: pose.pitchRadians },
})
