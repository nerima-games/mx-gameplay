import { GAME_MODE_PROPERTIES, type GameMode, type PositionAxis } from '@nerima-games/mc-kernel'
import { Brand, Result } from 'effect'
import type { Damage } from './death-cause.js'

export const VOID_DAMAGE_CADENCE_SECS = 0.5
export const VOID_DAMAGE_AMOUNT = 4
/** A player takes void damage only while their feet are strictly below this height. */
export const VOID_DAMAGE_BELOW_Y = -64

/** Absolute simulation time in seconds. */
export type VoidDamageElapsedSecs = number & Brand.Brand<'VoidDamageElapsedSecs'>
export const VoidDamageElapsedSecs: Brand.Constructor<VoidDamageElapsedSecs> = Brand.nominal<VoidDamageElapsedSecs>()

export type VoidDamageExposure = Readonly<{
  feetY: PositionAxis
  gameMode: GameMode
}>

export type VoidDamageState = Readonly<{
  lastDamageElapsedSecs: VoidDamageElapsedSecs | undefined
}>

export type VoidDamageStep = Readonly<{
  state: VoidDamageState
  damages: ReadonlyArray<Damage>
}>

export type VoidDamageFailure = Readonly<{
  _tag: 'InvalidVoidDamageInput'
  field: 'exposure.feetY' | 'state.lastDamageElapsedSecs' | 'simulationElapsedSecs'
}>

export const INITIAL_VOID_DAMAGE_STATE: VoidDamageState = { lastDamageElapsedSecs: undefined }

const invalid = (field: VoidDamageFailure['field']): Result.Result<VoidDamageStep, VoidDamageFailure> =>
  Result.fail({ _tag: 'InvalidVoidDamageInput', field })

const isElapsedSecs = (value: number): boolean => Number.isFinite(value) && value >= 0

/**
 * Resolve void damage at an absolute simulation time.
 *
 * Entering the void hits at once, then at most once per cadence. Leaving it, or
 * entering a mode that takes no damage, resets the cycle.
 */
export const resolveVoidDamage = (
  state: VoidDamageState,
  exposure: VoidDamageExposure,
  simulationElapsedSecs: VoidDamageElapsedSecs,
): Result.Result<VoidDamageStep, VoidDamageFailure> => {
  if (!Number.isFinite(exposure.feetY)) return invalid('exposure.feetY')
  if (!isElapsedSecs(simulationElapsedSecs)) return invalid('simulationElapsedSecs')
  const last = state.lastDamageElapsedSecs
  if (last !== undefined && !isElapsedSecs(last)) return invalid('state.lastDamageElapsedSecs')

  if (exposure.feetY >= VOID_DAMAGE_BELOW_Y || !GAME_MODE_PROPERTIES[exposure.gameMode].takesDamage) {
    return Result.succeed({ state: INITIAL_VOID_DAMAGE_STATE, damages: [] })
  }

  // A rewound clock starts a new cycle, as environmental contact damage does.
  const withinCadence = last !== undefined &&
    simulationElapsedSecs >= last &&
    simulationElapsedSecs - last < VOID_DAMAGE_CADENCE_SECS
  if (withinCadence) return Result.succeed({ state, damages: [] })

  return Result.succeed({
    state: { lastDamageElapsedSecs: simulationElapsedSecs },
    damages: [{ amount: VOID_DAMAGE_AMOUNT, cause: 'void' }],
  })
}
