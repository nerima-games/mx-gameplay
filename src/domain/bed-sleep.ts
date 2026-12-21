import type { TimeServiceApi } from '@nerima-games/mc-sim'
import { InterpolationFraction, PositionAxis, position } from '@nerima-games/mc-kernel'
import type { BlockPosition, Position } from '@nerima-games/mc-kernel'
import type { PlayerServiceApi } from '@nerima-games/mc-sim'
import type { Dimension } from '@nerima-games/mc-worldgen'
import { Brand, Effect, Result } from 'effect'
import { DAWN_FRACTION, isNight, type DayNightInputFailure } from './day-night.js'
import type { Weather } from './weather.js'

export type SleepRejectionReason =
  | 'wrong-dimension'
  | 'too-far'
  | 'obstructed'
  | 'danger-nearby'
  | 'not-night-or-thunder'

export type RespawnLocation = {
  readonly dimension: 'overworld'
  readonly position: Position
}

export type BedSleepInput = {
  readonly bedPosition: BlockPosition
  readonly withinReach: boolean
  readonly obstructed: boolean
  readonly dangerNearby: boolean
  readonly dimension: Dimension
  readonly timeOfDay: number
  readonly weather: Weather
}

export type BedSleepRequest = Omit<BedSleepInput, 'dimension' | 'timeOfDay'>

export type BedSleepDecision =
  | {
      readonly _tag: 'SleepAccepted'
      readonly morningTimeOfDay: typeof DAWN_FRACTION
      readonly respawnLocation: RespawnLocation
    }
  | {
      readonly _tag: 'SleepRejected'
      readonly reason: SleepRejectionReason
    }

export type BedSleepPlayer = Pick<PlayerServiceApi, 'dimension'>
export type BedSleepTime = Pick<TimeServiceApi, 'timeOfDay' | 'setTimeOfDay'>

/** Decide whether a bed may be used without mutating player or world state. */
export const resolveBedSleep = (
  input: BedSleepInput,
): Result.Result<BedSleepDecision, DayNightInputFailure> => {
  if (input.dimension !== 'overworld') {
    return Result.succeed({ _tag: 'SleepRejected', reason: 'wrong-dimension' })
  }
  if (!input.withinReach) {
    return Result.succeed({ _tag: 'SleepRejected', reason: 'too-far' })
  }
  if (input.obstructed) {
    return Result.succeed({ _tag: 'SleepRejected', reason: 'obstructed' })
  }
  if (input.dangerNearby) {
    return Result.succeed({ _tag: 'SleepRejected', reason: 'danger-nearby' })
  }
  const night = isNight(input.timeOfDay)
  if (Result.isFailure(night)) return Result.fail(night.failure)
  if (!night.success && input.weather !== 'thunder') {
    return Result.succeed({ _tag: 'SleepRejected', reason: 'not-night-or-thunder' })
  }

  return Result.succeed({
    _tag: 'SleepAccepted',
    morningTimeOfDay: DAWN_FRACTION,
    respawnLocation: {
      dimension: 'overworld',
      position: position(
        PositionAxis(input.bedPosition.x),
        PositionAxis(input.bedPosition.y + 1),
        PositionAxis(input.bedPosition.z),
      ),
    },
  })
}

/** Read authoritative state and advance the clock only after sleep is accepted. */
export const attemptBedSleep = (
  player: BedSleepPlayer,
  time: BedSleepTime,
  request: BedSleepRequest,
): Effect.Effect<BedSleepDecision, Brand.BrandError | DayNightInputFailure> =>
  Effect.gen(function* () {
    const [dimension, timeOfDay] = yield* Effect.all([player.dimension, time.timeOfDay])
    const decision = yield* Effect.fromResult(resolveBedSleep({ ...request, dimension, timeOfDay }))

    if (decision._tag === 'SleepAccepted') {
      yield* time.setTimeOfDay(InterpolationFraction(decision.morningTimeOfDay))
    }

    return decision
  })

/**
 * The multiplayer half of sleeping: `resolveBedSleep` gates one player's OWN
 * attempt, and everything below tracks the ROSTER of players currently in bed
 * to decide when the night is skipped for everyone — Java Edition requires a
 * ratio of the server's players to be sleeping, not merely one, and gives
 * latecomers a short grace period before the skip actually happens. Multiple
 * `enterSleep` calls for the same player replace rather than duplicate the
 * entry, so a host driving this from repeated per-frame input never grows an
 * unbounded roster.
 */
export type SleepLocation = {
  readonly dimension: 'overworld'
  readonly position: Position
  readonly bedPosition: BlockPosition
}

export type SleepingPlayer = {
  readonly playerId: string
  readonly location: SleepLocation
  readonly elapsedSecs: number
}

export type SleepRuntimeState = {
  readonly sleepers: ReadonlyArray<SleepingPlayer>
}

export type SleepAdvance = {
  readonly state: SleepRuntimeState
  readonly skipToMorning: boolean
}

export const initialSleepRuntimeState = (): SleepRuntimeState => ({ sleepers: [] })

export const enterSleep = (
  state: SleepRuntimeState,
  playerId: string,
  location: SleepLocation,
): SleepRuntimeState => ({
  sleepers: [
    ...state.sleepers.filter((sleeper) => sleeper.playerId !== playerId),
    { playerId, location, elapsedSecs: 0 },
  ],
})

export const leaveSleep = (state: SleepRuntimeState, playerId: string): SleepRuntimeState => ({
  sleepers: state.sleepers.filter((sleeper) => sleeper.playerId !== playerId),
})

/**
 * Drops any sleeper who disconnected or whose bed is gone — the two ways a
 * roster entry can go stale between frames without an explicit `leaveSleep`.
 */
export const reconcileSleepers = (
  state: SleepRuntimeState,
  connectedSurvivalPlayerIds: ReadonlySet<string>,
  bedExists: (location: SleepLocation) => boolean,
): SleepRuntimeState => ({
  sleepers: state.sleepers.filter(
    (sleeper) => connectedSurvivalPlayerIds.has(sleeper.playerId) && bedExists(sleeper.location),
  ),
})

/** How many of `connectedPlayers` must be sleeping, `ratio` rounded up and floored at one. */
export const requiredSleeperCount = (
  connectedPlayers: number,
  ratio: number,
): Result.Result<number, 'invalid-sleep-ratio'> => Number.isFinite(ratio)
  ? Result.succeed(Math.max(1, Math.ceil(connectedPlayers * Math.min(1, Math.max(0, ratio)))))
  : Result.fail('invalid-sleep-ratio')

/** Parses a `playersSleepingPercentage` value; missing values default to all players. */
export const sleepRatioFromPercentage = (
  value: string | null,
): Result.Result<number, 'invalid-sleep-percentage'> => {
  if (value === null) return Result.succeed(1)
  if (typeof value !== 'string' || value.trim() === '') return Result.fail('invalid-sleep-percentage')
  const percentage = Number(value)
  return Number.isFinite(percentage)
    ? Result.succeed(Math.min(100, Math.max(0, percentage)) / 100)
    : Result.fail('invalid-sleep-percentage')
}

/**
 * Ages every sleeper by `deltaSecs` and decides whether the night skips this
 * frame: enough of the connected players must be in bed AND at least one of
 * them must have waited out `delaySecs`, so a lone early sleeper cannot skip
 * the night alone and a ratio met for a single instant does not skip it
 * before anyone has actually waited.
 */
export const advanceSleep = (
  state: SleepRuntimeState,
  deltaSecs: number,
  connectedSurvivalPlayers: number,
  requiredRatio: number,
  delaySecs: number,
): Result.Result<SleepAdvance, 'invalid-sleep-ratio' | 'invalid-sleep-delta'> => {
  if (!Number.isFinite(deltaSecs) || deltaSecs < 0) return Result.fail('invalid-sleep-delta')
  const required = requiredSleeperCount(connectedSurvivalPlayers, requiredRatio)
  if (Result.isFailure(required)) return Result.fail(required.failure)
  const sleepers = state.sleepers.map((sleeper) => ({
    ...sleeper,
    elapsedSecs: sleeper.elapsedSecs + deltaSecs,
  }))
  const enoughPlayers = sleepers.length >= required.success
  const waitedLongEnough = sleepers.some((sleeper) => sleeper.elapsedSecs >= delaySecs)
  return Result.succeed({
    state: { sleepers },
    skipToMorning: enoughPlayers && waitedLongEnough,
  })
}

/** A respawn point is only valid while its bed still exists. */
export const validRespawnLocation = (
  location: SleepLocation | null,
  bedExists: (location: SleepLocation) => boolean,
): SleepLocation | null => location !== null && bedExists(location) ? location : null

/** Vanilla refuses to let a player sleep with a hostile mob standing near the bed. */
export const isDangerNearby = (
  bedPosition: Position,
  hostiles: ReadonlyArray<Position>,
  horizontalRadius = 8,
  verticalRadius = 5,
): boolean => hostiles.some((hostile) =>
  Math.abs(hostile.y - bedPosition.y) <= verticalRadius
  && Math.hypot(hostile.x - bedPosition.x, hostile.z - bedPosition.z) <= horizontalRadius,
)
