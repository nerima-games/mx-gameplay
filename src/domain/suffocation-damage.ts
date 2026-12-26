import {
  capabilityOfBlockId,
  GAME_MODE_PROPERTIES,
  propertyOfBlockId,
  type BlockId,
  type GameMode,
} from '@nerima-games/mc-kernel'
import { Brand, Result } from 'effect'
import { DamageCadenceSecs, withinDamageCadence } from './damage-cadence.js'
import type { Damage } from './death-cause.js'

/** Java Edition deals 1 every tick, and a hurt entity takes the next equal hit 10 ticks later. */
export const SUFFOCATION_DAMAGE_CADENCE_SECS = 0.5
export const SUFFOCATION_DAMAGE_AMOUNT = 1
/** Half the side of the square around the eyes that Java Edition tests: 0.8 of a 0.6 wide player. */
export const SUFFOCATION_EYE_HALF_WIDTH = 0.24

/** Absolute simulation time in seconds. */
export type SuffocationDamageElapsedSecs = number & Brand.Brand<'SuffocationDamageElapsedSecs'>
export const SuffocationDamageElapsedSecs: Brand.Constructor<SuffocationDamageElapsedSecs> =
  Brand.nominal<SuffocationDamageElapsedSecs>()

export type SuffocationExposure = Readonly<{
  /** The blocks of every loaded cell the square around the eyes touches. */
  eyeBlocks: ReadonlyArray<BlockId>
  gameMode: GameMode
}>

export type SuffocationDamageState = Readonly<{
  lastDamageElapsedSecs: SuffocationDamageElapsedSecs | undefined
}>

export type SuffocationDamageStep = Readonly<{
  state: SuffocationDamageState
  damages: ReadonlyArray<Damage>
}>

export type SuffocationDamageFailure = Readonly<{
  _tag: 'InvalidSuffocationDamageInput'
  field: 'exposure.eyeBlocks' | 'state.lastDamageElapsedSecs' | 'simulationElapsedSecs'
}>

export const INITIAL_SUFFOCATION_DAMAGE_STATE: SuffocationDamageState = { lastDamageElapsedSecs: undefined }

const invalid = (
  field: SuffocationDamageFailure['field'],
): Result.Result<SuffocationDamageStep, SuffocationDamageFailure> =>
  Result.fail({ _tag: 'InvalidSuffocationDamageInput', field })

const isElapsedSecs = (value: number): boolean => Number.isFinite(value) && value >= 0

const suffocates = (block: BlockId): Result.Result<boolean, unknown> =>
  Result.flatMap(capabilityOfBlockId(block, 'suffocates'), (blocksBreath) =>
    Result.map(propertyOfBlockId(block, 'collisionShape'), (shape) => blocksBreath && shape === 'full'))

/**
 * Resolve suffocation at an absolute simulation time.
 *
 * Entering a wall hits at once, then at most once per cadence. Leaving it, or
 * entering a mode that takes no damage, resets the cycle.
 */
export const resolveSuffocationDamage = (
  state: SuffocationDamageState,
  exposure: SuffocationExposure,
  simulationElapsedSecs: SuffocationDamageElapsedSecs,
): Result.Result<SuffocationDamageStep, SuffocationDamageFailure> => {
  if (!isElapsedSecs(simulationElapsedSecs)) return invalid('simulationElapsedSecs')
  const last = state.lastDamageElapsedSecs
  if (last !== undefined && !isElapsedSecs(last)) return invalid('state.lastDamageElapsedSecs')
  const walls = Result.all(exposure.eyeBlocks.map(suffocates))
  if (Result.isFailure(walls)) return invalid('exposure.eyeBlocks')

  if (!walls.success.includes(true) || !GAME_MODE_PROPERTIES[exposure.gameMode].takesDamage) {
    return Result.succeed({ state: INITIAL_SUFFOCATION_DAMAGE_STATE, damages: [] })
  }
  if (withinDamageCadence(last, simulationElapsedSecs, DamageCadenceSecs(SUFFOCATION_DAMAGE_CADENCE_SECS))) {
    return Result.succeed({ state, damages: [] })
  }
  return Result.succeed({
    state: { lastDamageElapsedSecs: simulationElapsedSecs },
    damages: [{ amount: SUFFOCATION_DAMAGE_AMOUNT, cause: 'suffocation' }],
  })
}
