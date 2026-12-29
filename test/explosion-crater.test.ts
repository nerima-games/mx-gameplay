import { describe, expect, it } from '@effect/vitest'
import { Effect, Option } from 'effect'
import { PositionAxis, blockIdOf, position, type BlockType, type Position } from '@nerima-games/mc-kernel'
import { blockPosition } from './support/coordinate-fixtures'
import { runBlast } from './support/blast-resolution-fixture'

const center = position(PositionAxis(8.5), PositionAxis(64.5), PositionAxis(8.5))

describe('explosion block planning', () => {
  it.effect('destroys stone while never writing bedrock or obsidian', () => Effect.gen(function* () {
    const stone = blockPosition(8, 64, 8)
    const bedrock = blockPosition(9, 64, 8)
    const obsidian = blockPosition(8, 65, 8)
    const id = (type: BlockType) => Option.getOrThrow(blockIdOf(type))
    const { store, writes, result } = yield* runBlast([[stone, id('stone')], [bedrock, id('bedrock')], [obsidian, id('obsidian')]], ['0,0'], 4)
    expect(yield* store.blockAt(stone)).toBe(Option.getOrThrow(blockIdOf('air')))
    expect(yield* store.blockAt(bedrock)).toBe(id('bedrock'))
    expect(yield* store.blockAt(obsidian)).toBe(id('obsidian'))
    expect(writes).not.toContainEqual(bedrock)
    expect(writes).not.toContainEqual(obsidian)
    expect(result.disturbed).toContain('8,64,8')
    expect(result.disturbed).not.toContain('9,64,8')
    expect(result.disturbed).not.toContain('8,65,8')
  }))

  it.effect('never writes a cell in an unloaded chunk', () => Effect.gen(function* () {
    const target = blockPosition(16, 64, 8)
    const nearby = blockPosition(15, 63, 8)
    const dirt = Option.getOrThrow(blockIdOf('dirt'))
    const { writes, result } = yield* runBlast([[target, dirt], [nearby, dirt]], ['0,0'], 4, position(PositionAxis(15.5), PositionAxis(64.5), PositionAxis(8.5)))
    expect(writes).toContainEqual(nearby)
    expect(writes.every((cell) => cell.x < 16)).toBe(true)
    expect(result.disturbed).not.toContain('16,64,8')
  }))

  it.effect('rejects infinite power before reading or writing the world', () => Effect.gen(function* () {
    const { store, writes, result } = yield* runBlast([], ['0,0'], Infinity)
    expect((yield* store.calls).reads).toBe(0)
    expect(writes).toStrictEqual([])
    expect(result.disturbed).toStrictEqual([])
  }))

  it.effect('rejects NaN power before reading or writing the world', () => Effect.gen(function* () {
    const { store, writes, result } = yield* runBlast([], ['0,0'], NaN)
    expect((yield* store.calls).reads).toBe(0)
    expect(writes).toStrictEqual([])
    expect(result.disturbed).toStrictEqual([])
  }))

  it.effect('does not write out-of-world cells', () => Effect.gen(function* () {
    const at = position(PositionAxis(8.5), PositionAxis(0.5), PositionAxis(8.5))
    const ground = blockPosition(8, 0, 8)
    const { writes } = yield* runBlast([[ground, Option.getOrThrow(blockIdOf('dirt'))]], ['0,0'], 4, at)
    expect(writes).toContainEqual(ground)
    expect(writes.every(({ y }) => y >= 0)).toBe(true)
  }))

  it.effect('does not read or write for negative or zero power', () => Effect.gen(function* () {
    for (const power of [0, -3]) {
      const { store, writes, result } = yield* runBlast([], ['0,0'], power)
      expect((yield* store.calls).reads).toBe(0)
      expect(writes).toStrictEqual([])
      expect(result.disturbed).toStrictEqual([])
    }
  }))

  it.effect('does not access blocks for each non-finite center coordinate', () => Effect.gen(function* () {
    for (const at of [{ ...center, x: NaN }, { ...center, y: Infinity }, { ...center, z: NaN }]) {
      const { store, writes } = yield* runBlast([], ['0,0'], 4, at as Position)
      expect((yield* store.calls).reads).toBe(0)
      expect(writes).toStrictEqual([])
    }
  }))

  it.effect('does not access blocks when blast reach exceeds safe integer bounds', () => Effect.gen(function* () {
    const at = position(PositionAxis(Number.MAX_SAFE_INTEGER), PositionAxis(64), PositionAxis(8))
    const { store, writes } = yield* runBlast([], ['0,0'], 4, at)
    expect((yield* store.calls).reads).toBe(0)
    expect(writes).toStrictEqual([])
  }))
})
