import { describe, expect, it } from '@effect/vitest'
import { AIR_BLOCK_ID, BlockId, blockIdOf, type BlockType } from '@nerima-games/mc-kernel'
import { Brand, Option, Result } from 'effect'
import {
  INITIAL_SUFFOCATION_DAMAGE_STATE,
  SuffocationDamageElapsedSecs,
  resolveSuffocationDamage,
  type SuffocationDamageState,
  type SuffocationExposure,
} from '../src/index'

const block = (type: BlockType): BlockId => Option.getOrThrow(blockIdOf(type))
const inside = (...eyeBlocks: ReadonlyArray<BlockId>): SuffocationExposure => ({ eyeBlocks, gameMode: 'survival' })
const buried = inside(block('stone'))
const hit = [{ amount: 1, cause: 'suffocation' }]

const step = (state: SuffocationDamageState, exposure: SuffocationExposure, secs: number) =>
  Result.getOrThrow(resolveSuffocationDamage(state, exposure, SuffocationDamageElapsedSecs(secs)))

describe('suffocation damage', () => {
  it('hits when any cell around the eyes is a full solid block', () => {
    expect(step(INITIAL_SUFFOCATION_DAMAGE_STATE, buried, 1).damages).toStrictEqual(hit)
    expect(step(INITIAL_SUFFOCATION_DAMAGE_STATE, inside(AIR_BLOCK_ID, block('sand')), 1).damages).toStrictEqual(hit)
  })

  it.each(['air', 'water', 'glass', 'fire', 'torch', 'cactus'] as const)('lets the player breathe in %s', (type) => {
    expect(step(INITIAL_SUFFOCATION_DAMAGE_STATE, inside(block(type)), 1))
      .toStrictEqual({ state: INITIAL_SUFFOCATION_DAMAGE_STATE, damages: [] })
  })

  it('lets the player breathe when no cell around the eyes is loaded', () => {
    expect(step(INITIAL_SUFFOCATION_DAMAGE_STATE, inside(), 1).damages).toStrictEqual([])
  })

  it('hits on entry and then at most once per half second', () => {
    const entered = step(INITIAL_SUFFOCATION_DAMAGE_STATE, buried, 10)
    expect(step(entered.state, buried, 10.499)).toStrictEqual({ state: entered.state, damages: [] })
    expect(step(entered.state, buried, 10.5).damages).toStrictEqual(hit)
    expect(step(entered.state, buried, 60).damages).toStrictEqual(hit)
  })

  it('restarts the cycle after leaving the wall and after a clock rewind', () => {
    const entered = step(INITIAL_SUFFOCATION_DAMAGE_STATE, buried, 10)
    const left = step(entered.state, inside(AIR_BLOCK_ID), 10.1)
    expect(left).toStrictEqual({ state: INITIAL_SUFFOCATION_DAMAGE_STATE, damages: [] })
    expect(step(left.state, buried, 10.2).damages).toStrictEqual(hit)
    expect(step(entered.state, buried, 1).damages).toStrictEqual(hit)
  })

  it.each(['creative', 'spectator'] as const)('never damages a %s player', (gameMode) => {
    const entered = step(INITIAL_SUFFOCATION_DAMAGE_STATE, buried, 10)
    expect(step(entered.state, { ...buried, gameMode }, 20))
      .toStrictEqual({ state: INITIAL_SUFFOCATION_DAMAGE_STATE, damages: [] })
  })

  it('rejects an invalid block id and non-finite or negative times', () => {
    const fieldOf = (state: SuffocationDamageState, exposure: SuffocationExposure, secs: number) =>
      Result.match(resolveSuffocationDamage(state, exposure, SuffocationDamageElapsedSecs(secs)), {
        onFailure: (failure) => failure.field,
        onSuccess: () => undefined,
      })

    expect(fieldOf(INITIAL_SUFFOCATION_DAMAGE_STATE, inside(Brand.nominal<BlockId>()(-1)), 1)).toBe('exposure.eyeBlocks')
    expect(fieldOf(INITIAL_SUFFOCATION_DAMAGE_STATE, buried, Number.NaN)).toBe('simulationElapsedSecs')
    expect(fieldOf({ lastDamageElapsedSecs: SuffocationDamageElapsedSecs(-1) }, buried, 1)).toBe('state.lastDamageElapsedSecs')
  })
})
