import { BlockAxis, InterpolationFraction, PositionAxis, blockPosition, blockTypeOfId, position, type BlockPosition } from '@nerima-games/mc-kernel'
import { PlayerServiceSnapshotSchema, type TimeServiceApi, type WorldCommitCoordinatorApi } from '@nerima-games/mc-sim'
import type { ChunkStoreRegistryApi } from '@nerima-games/mc-worldgen'
import { Effect, Ref, Result } from 'effect'
import { advanceSleep, enterSleep, initialSleepRuntimeState, isDangerNearby, resolveBedSleep, type BedSleepDecision } from '../domain/bed-sleep.js'
import { DAWN_FRACTION } from '../domain/day-night.js'
import { HOSTILE_KINDS } from '../domain/entities/mob-frame.js'
import { entityWorldBlockDataAt } from '../domain/entities/entity-world-cell.js'
import { withinBlockReach } from '../domain/interactions/block-reach.js'
import type { WeatherState } from '../domain/weather.js'
import { GAMEPLAY_ENTITIES_OWNER_ID, GAMEPLAY_PLAYER_OWNER_ID, GameplayEntityRosterSchema } from '../stages/gameplay-owner-registrations.js'
import type { HeadlessInput } from './runtime.js'

/** `SleepAccepted` and `SleepRejected` come from the sleep rules; the other tags are this port's own refusals. */
export type HeadlessSleepResult = BedSleepDecision | { readonly _tag: 'NotABed' | 'Interrupted' } | { readonly _tag: 'Failed'; readonly cause: unknown }
export type HeadlessBedPort = Readonly<{ sleep: (bedPosition: BlockPosition) => Effect.Effect<HeadlessSleepResult> }>

type BedPortDependencies = Readonly<{
  coordinator: WorldCommitCoordinatorApi
  stores: ChunkStoreRegistryApi
  time: Pick<TimeServiceApi, 'timeOfDay' | 'setTimeOfDay'>
  weather: Ref.Ref<WeatherState>
  tick: (input: HeadlessInput) => Effect.Effect<void, unknown>
}>

const PLAYER_ID = 'headless-player'
const TICK_SECS = 1 / 20
const SLEEP_DELAY_SECS = 2
const idle: HeadlessInput = { movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false }

/**
 * Sleep in a bed the way the host does: judge the attempt, wait out the grace period tick by tick,
 * and move the clock to dawn only when the wait finishes with no hostile near the bed.
 */
export const makeHeadlessBedPort = (dependencies: BedPortDependencies): HeadlessBedPort => {
  const hostilesNear = (bed: ReturnType<typeof position>, dimension: string) => Effect.gen(function* () {
    const roster = yield* dependencies.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
    const hostiles = roster.state.entities.filter((entity) => entity.dimension === dimension && HOSTILE_KINDS.includes(entity.kind)).map((entity) => entity.feetPosition)
    return isDangerNearby(bed, hostiles)
  })
  const sleep = (bedPosition: BlockPosition): Effect.Effect<HeadlessSleepResult> => Effect.gen(function* () {
    const player = yield* dependencies.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
    const feet = player.state.pose.feetPosition
    const reading = yield* dependencies.stores.forDimension(feet.dimension).getBlock(bedPosition)
    if (reading._tag !== 'Block') return { _tag: 'Failed', cause: reading } as const
    if (Result.getOrUndefined(blockTypeOfId(reading.block)) !== 'bed') return { _tag: 'NotABed' } as const
    const above = blockPosition(bedPosition.x, yield* Effect.fromResult(BlockAxis.result(bedPosition.y + 1)), bedPosition.z)
    const overhead = yield* dependencies.stores.forDimension(feet.dimension).getBlock(above)
    if (overhead._tag !== 'Block') return { _tag: 'Failed', cause: overhead } as const
    const overheadData = yield* Effect.fromResult(entityWorldBlockDataAt(above, overhead.block))
    const bed = position(PositionAxis(bedPosition.x + 0.5), PositionAxis(bedPosition.y), PositionAxis(bedPosition.z + 0.5))
    const decision = yield* Effect.fromResult(resolveBedSleep({
      bedPosition, withinReach: withinBlockReach(feet, bedPosition), obstructed: !overheadData.capabilities.passable,
      dangerNearby: yield* hostilesNear(bed, feet.dimension), dimension: feet.dimension,
      timeOfDay: yield* dependencies.time.timeOfDay, weather: (yield* Ref.get(dependencies.weather)).weather,
    }))
    if (decision._tag !== 'SleepAccepted') return decision
    let state = enterSleep(initialSleepRuntimeState(), PLAYER_ID, { dimension: 'overworld', position: decision.respawnLocation.position, bedPosition })
    for (;;) {
      yield* dependencies.tick(idle)
      if (yield* hostilesNear(bed, feet.dimension)) return { _tag: 'Interrupted' } as const
      const advance = yield* Effect.fromResult(advanceSleep(state, TICK_SECS, 1, 1, SLEEP_DELAY_SECS))
      state = advance.state
      if (advance.skipToMorning) {
        yield* dependencies.time.setTimeOfDay(InterpolationFraction(DAWN_FRACTION))
        return decision
      }
    }
  }).pipe(Effect.catch((cause) => Effect.succeed({ _tag: 'Failed', cause } as const)))
  return { sleep }
}
