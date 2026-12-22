import { describe, expect, it } from '@effect/vitest'
import { PositionAxis } from '@nerima-games/mc-kernel'
import { Result } from 'effect'
import {
  INITIAL_VOID_DAMAGE_STATE,
  VoidDamageElapsedSecs,
  resolveVoidDamage,
  type VoidDamageExposure,
  type VoidDamageState,
} from '../src/index'

const below: VoidDamageExposure = { feetY: PositionAxis(-65), gameMode: 'survival' }
const hit = [{ amount: 4, cause: 'void' }]

const step = (state: VoidDamageState, exposure: VoidDamageExposure, secs: number) =>
  Result.getOrThrow(resolveVoidDamage(state, exposure, VoidDamageElapsedSecs(secs)))

describe('void damage', () => {
  it('damages only strictly below y -64', () => {
    expect(step(INITIAL_VOID_DAMAGE_STATE, { feetY: PositionAxis(-64), gameMode: 'survival' }, 1).damages).toStrictEqual([])
    expect(step(INITIAL_VOID_DAMAGE_STATE, { feetY: PositionAxis(-64.001), gameMode: 'survival' }, 1).damages).toStrictEqual(hit)
  })

  it('hits on entry and then at most once per half second', () => {
    const entered = step(INITIAL_VOID_DAMAGE_STATE, below, 10)
    expect(entered.damages).toStrictEqual(hit)
    expect(step(entered.state, below, 10.499).damages).toStrictEqual([])
    expect(step(entered.state, below, 10.5).damages).toStrictEqual(hit)
    expect(step(entered.state, below, 60).damages).toStrictEqual(hit)
  })

  it('restarts the cycle after leaving the void and after a clock rewind', () => {
    const entered = step(INITIAL_VOID_DAMAGE_STATE, below, 10)
    const left = step(entered.state, { feetY: PositionAxis(0), gameMode: 'survival' }, 10.1)
    expect(left).toStrictEqual({ state: INITIAL_VOID_DAMAGE_STATE, damages: [] })
    expect(step(left.state, below, 10.2).damages).toStrictEqual(hit)
    expect(step(entered.state, below, 1).damages).toStrictEqual(hit)
  })

  it.each(['creative', 'spectator'] as const)('never damages a %s player', (gameMode) => {
    const entered = step(INITIAL_VOID_DAMAGE_STATE, below, 10)
    expect(step(entered.state, { feetY: PositionAxis(-200), gameMode }, 20))
      .toStrictEqual({ state: INITIAL_VOID_DAMAGE_STATE, damages: [] })
  })

  it('rejects non-finite or negative inputs', () => {
    const fieldOf = (state: VoidDamageState, exposure: VoidDamageExposure, secs: number) =>
      Result.match(resolveVoidDamage(state, exposure, VoidDamageElapsedSecs(secs)), {
        onFailure: (failure) => failure.field,
        onSuccess: () => undefined,
      })

    expect(fieldOf(INITIAL_VOID_DAMAGE_STATE, { feetY: Number.NaN as PositionAxis, gameMode: 'survival' }, 1)).toBe('exposure.feetY')
    expect(fieldOf(INITIAL_VOID_DAMAGE_STATE, below, -1)).toBe('simulationElapsedSecs')
    expect(fieldOf({ lastDamageElapsedSecs: VoidDamageElapsedSecs(Number.NaN) }, below, 1)).toBe('state.lastDamageElapsedSecs')
  })
})
