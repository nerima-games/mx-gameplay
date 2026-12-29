import { describe, expect, it } from 'vitest'
import { Effect, Option, Result } from 'effect'
import { PositionAxis, blockIdOf, position, type BlockType, type Position } from '@nerima-games/mc-kernel'
import { explosionBlockOf, planExplosion, type ExplosionBlockPosition, type ExplosionBlockReader } from '@nerima-games/mc-sim'
import { explosionReadPositions } from '../src/domain/interactions/blast-blocks'

const center = position(PositionAxis(8.5), PositionAxis(64.5), PositionAxis(8.5))
const air = { kind: 'air' as const }
const block = (type: BlockType) => Result.getOrThrow(explosionBlockOf(Option.getOrThrow(blockIdOf(type)), { blueSkull: false }))
const key = ({ x, y, z }: ExplosionBlockPosition) => `${String(x)},${String(y)},${String(z)}`
const plan = (blocks: ExplosionBlockReader, radius = 4, at = center) =>
  planExplosion({ center: at, radius, seed: 3, blocks, entities: [] })

describe('explosion block planning', () => {
  it('reads the gameplay blast bounds through the edge of the ray reach', async () => {
    const cells = await Effect.runPromise(explosionReadPositions(center, 3))
    expect(cells).toContainEqual({ x: 3, y: 64, z: 8 })
    expect(cells).toContainEqual({ x: 13, y: 64, z: 8 })
    expect(cells).not.toContainEqual({ x: 2, y: 64, z: 8 })
  })
  it('destroys stone while preserving bedrock and obsidian', () => {
    const cells = new Map([['8,64,8', block('stone')], ['9,64,8', block('bedrock')], ['8,65,8', block('obsidian')]])
    const result = Result.getOrThrow(plan((cell) => cells.get(key(cell)) ?? air))
    expect(result.destroyedBlocks).toContainEqual({ x: 8, y: 64, z: 8 })
    expect(result.destroyedBlocks).not.toContainEqual({ x: 9, y: 64, z: 8 })
    expect(result.destroyedBlocks).not.toContainEqual({ x: 8, y: 65, z: 8 })
  })

  it('never destroys a cell in an unloaded chunk', () => {
    expect(Result.getOrThrow(plan(() => undefined)).destroyedBlocks).toStrictEqual([])
  })

  it('rejects infinite power before reading the world', () => {
    let reads = 0
    expect(Result.isFailure(plan(() => { reads += 1; return air }, Infinity))).toBe(true)
    expect(reads).toBe(0)
  })

  it('rejects NaN power before reading the world', () => {
    let reads = 0
    expect(Result.isFailure(plan(() => { reads += 1; return air }, NaN))).toBe(true)
    expect(reads).toBe(0)
  })

  it('does not destroy out-of-world cells', () => {
    const at = position(PositionAxis(8.5), PositionAxis(0.5), PositionAxis(8.5))
    const result = Result.getOrThrow(plan(({ y }) => y < 0 ? undefined : block('dirt'), 4, at))
    expect(result.destroyedBlocks.length).toBeGreaterThan(0)
    expect(result.destroyedBlocks.every(({ y }) => y >= 0)).toBe(true)
  })

  it('rejects negative power and leaves zero-power blocks intact', () => {
    expect(Result.getOrThrow(plan(() => block('dirt'), 0)).destroyedBlocks).toStrictEqual([])
    expect(Result.isFailure(plan(() => air, -3))).toBe(true)
  })

  it('rejects each non-finite center coordinate', () => {
    for (const at of [{ ...center, x: NaN }, { ...center, y: Infinity }, { ...center, z: NaN }]) {
      expect(Result.isFailure(plan(() => air, 4, at as Position))).toBe(true)
    }
  })

  it('rejects coordinates whose blast reach exceeds safe integer bounds', () => {
    const at = position(PositionAxis(Number.MAX_SAFE_INTEGER), PositionAxis(64), PositionAxis(8))
    expect(Result.isFailure(plan(() => air, 4, at))).toBe(true)
  })
})
