import { describe, expect, it } from '@effect/vitest'
import { Option } from 'effect'
import { blockIdOf, type BlockPosition } from '@nerima-games/mc-kernel'
import type { BlockReading } from '@nerima-games/mc-worldgen'
import { isSuccessfulBlockUse, resolveBlockUse } from '../src/domain/interactions/use-block'
import { blockPosition } from './support/coordinate-fixtures'

const POSITION: BlockPosition = blockPosition(1, 64, 1)
const LEVER_ID = Option.getOrThrow(blockIdOf('lever'))
const DOOR_ID = Option.getOrThrow(blockIdOf('door'))
const DIRT_ID = Option.getOrThrow(blockIdOf('dirt'))

describe('resolveBlockUse', () => {
  it('toggles a lever', () => {
    const reading: BlockReading = { _tag: 'Block', block: LEVER_ID }

    expect(resolveBlockUse(POSITION, reading)).toStrictEqual({
      _tag: 'ToggleLever',
      position: POSITION,
    })
  })

  it('routes repeaters and comparators to their state rules', () => {
    for (const [type, tag] of [['repeater', 'CycleRepeaterDelay'], ['comparator', 'ToggleComparatorMode']] as const) {
      const outcome = resolveBlockUse(POSITION, { _tag: 'Block', block: Option.getOrThrow(blockIdOf(type)) })
      expect(outcome).toStrictEqual({ _tag: tag, position: POSITION })
      expect(isSuccessfulBlockUse(outcome)).toBe(true)
    }
  })

  it('routes doors through the state toggle rule', () => {
    expect(resolveBlockUse(POSITION, { _tag: 'Block', block: DOOR_ID })).toStrictEqual({
      _tag: 'ToggleDoor',
      position: POSITION,
    })
    expect(resolveBlockUse(POSITION, {
      _tag: 'Block',
      block: Option.getOrThrow(blockIdOf('door_open')),
    })).toStrictEqual({ _tag: 'ToggleDoor', position: POSITION })
  })

  it('refuses a block that is not a lever, naming what it found', () => {
    const reading: BlockReading = { _tag: 'Block', block: DIRT_ID }

    expect(resolveBlockUse(POSITION, reading)).toStrictEqual({
      _tag: 'NotLever',
      position: POSITION,
      existing: DIRT_ID,
    })
  })

  it('reports ChunkNotLoaded rather than treating an unresident cell as not-a-lever', () => {
    const reading: BlockReading = { _tag: 'ChunkNotLoaded' }

    expect(resolveBlockUse(POSITION, reading)).toStrictEqual({
      _tag: 'ChunkNotLoaded',
      position: POSITION,
    })
  })

  it('reports OutOfWorld rather than treating a cell beyond the build limit as not-a-lever', () => {
    const reading: BlockReading = { _tag: 'OutOfWorld' }

    expect(resolveBlockUse(POSITION, reading)).toStrictEqual({
      _tag: 'OutOfWorld',
      position: POSITION,
    })
  })
})

describe('resolveBlockUse on a crafting table', () => {
  it('opens the table', () => {
    const block = Option.getOrThrow(blockIdOf('crafting_table'))
    const outcome = resolveBlockUse(POSITION, { _tag: 'Block', block })

    expect(outcome).toStrictEqual({ _tag: 'OpenCraftingTable', position: POSITION })
    expect(isSuccessfulBlockUse(outcome)).toBe(true)
  })
})

describe('isSuccessfulBlockUse', () => {
  it('is true for lever and door toggles', () => {
    expect(isSuccessfulBlockUse({ _tag: 'ToggleLever', position: POSITION })).toBe(true)
    expect(isSuccessfulBlockUse({ _tag: 'ToggleDoor', position: POSITION })).toBe(true)
    expect(
      isSuccessfulBlockUse({ _tag: 'NotLever', position: POSITION, existing: DIRT_ID }),
    ).toBe(false)
    expect(isSuccessfulBlockUse({ _tag: 'ChunkNotLoaded', position: POSITION })).toBe(false)
    expect(isSuccessfulBlockUse({ _tag: 'OutOfWorld', position: POSITION })).toBe(false)
  })
})
