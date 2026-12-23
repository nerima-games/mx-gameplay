import { describe, expect, it } from '@effect/vitest'
import { Effect } from 'effect'
import { vi } from 'vitest'

const counter = vi.hoisted(() => ({ searches: 0 }))
vi.mock('@nerima-games/mc-sim', async (importOriginal) => {
  const original = await importOriginal<typeof import('@nerima-games/mc-sim')>()
  return {
    ...original,
    stepMobMovementsForTick: (...args: Parameters<typeof original.stepMobMovementsForTick>) => {
      const result = original.stepMobMovementsForTick(...args)
      if (result._tag === 'MobMovementCompleted') counter.searches += Number(result.searchesPerformed)
      return result
    },
  }
})

import type { MobBehaviour } from '../src/domain/entities/mob-frame.js'
import { makeInMemoryWorld } from '../src/domain/in-memory-world.js'
import { blockPosition, chunkCoord } from './support/coordinate-fixtures.js'
import { AIR_ID, STONE_ID, lockstep, rosterOf, type Cell } from './support/failed-path-search.js'

const floor = (cxs: ReadonlyArray<number>) => {
  const blocks = new Map<string, typeof STONE_ID>()
  for (const cx of cxs) {
    for (let x = cx * 16; x < cx * 16 + 16; x += 1) {
      for (let z = 0; z < 16; z += 1) blocks.set(`${x},63,${z}`, STONE_ID)
    }
  }
  return blocks
}

/** A two-block ring around (2,64,2): too high to jump until one of its blocks is gone. */
const penned = () => {
  const blocks = floor([0])
  for (let x = 1; x <= 3; x += 1) {
    for (let z = 1; z <= 3; z += 1) {
      if (x === 2 && z === 2) continue
      for (const y of [64, 65]) blocks.set(`${x},${y},${z}`, STONE_ID)
    }
  }
  return blocks
}

const makeStore = (blocks: Map<string, typeof STONE_ID>, loaded: ReadonlyArray<string>) =>
  Effect.map(makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: [...loaded] } }), (world) => world.chunkStore)

const pig = (feet: Cell, goal: Cell) => ({ kind: 'pig', feet, goal })
const xs = (roster: ReturnType<typeof rosterOf>) => roster.entities.map((entity) => entity.feetPosition.x)

describe('skipping a failed path search', () => {
  it.effect('keeps the per-tick search budget, so a capped mob moves on the same ticks', () => Effect.gen(function* () {
    const store = yield* makeStore(floor([0]), ['0,0'])
    const stuck = Array.from({ length: 9 }, (_, index) => pig({ x: index + 1, y: 64, z: 2 }, { x: 8, y: 70, z: 8 }))
    const run = lockstep(store, rosterOf([...stuck, pig({ x: 1, y: 64, z: 12 }, { x: 14, y: 64, z: 12 })]), counter)
    let advanced = 0
    let held = 0
    let skipped = 0
    for (let tick = 0; tick < 20; tick += 1) {
      const before = run.roster().entities[9]!.feetPosition.x
      const searches = yield* run.step([chunkCoord(0, 0)])
      skipped += searches.without - searches.withRecords
      if (run.roster().entities[9]!.feetPosition.x > before) advanced += 1
      else held += 1
    }
    expect(advanced).toBeGreaterThan(0)
    expect(held).toBeGreaterThan(0)
    expect(skipped).toBeGreaterThan(0)
  }))

  it.effect('searches again on the tick after one wall block is broken', () => Effect.gen(function* () {
    const store = yield* makeStore(penned(), ['0,0'])
    const run = lockstep(store, rosterOf([pig({ x: 2, y: 64, z: 2 }, { x: 8, y: 64, z: 2 })]), counter)
    const coords = [chunkCoord(0, 0)]
    expect(yield* run.step(coords)).toEqual({ withRecords: 1, without: 1 })
    // The new mob lands on its first tick, which changes its movement, so one more search runs.
    expect(yield* run.step(coords)).toEqual({ withRecords: 1, without: 1 })
    expect(yield* run.step(coords)).toEqual({ withRecords: 0, without: 1 })
    yield* store.setBlock(blockPosition(3, 65, 2), AIR_ID)
    expect(yield* run.step(coords)).toEqual({ withRecords: 1, without: 1 })
    expect(xs(run.roster())[0]).toBeGreaterThan(2.5)
    expect(run.records().size).toBe(0)
  }))

  it.effect('records the columns of a later mob whose every cell read hit the tick cache', () => Effect.gen(function* () {
    const store = yield* makeStore(penned(), ['0,0'])
    const twin = pig({ x: 2, y: 64, z: 2 }, { x: 8, y: 64, z: 2 })
    const run = lockstep(store, rosterOf([twin, twin]), counter)
    const coords = [chunkCoord(0, 0)]
    yield* run.step(coords)
    yield* run.step(coords)
    expect(yield* run.step(coords)).toEqual({ withRecords: 0, without: 2 })
    yield* store.setBlock(blockPosition(3, 65, 2), AIR_ID)
    expect(yield* run.step(coords)).toEqual({ withRecords: 2, without: 2 })
    for (const x of xs(run.roster())) expect(x).toBeGreaterThan(2.5)
  }))

  it.effect('searches again when a neighbouring column changes, leaves or joins the window', () => Effect.gen(function* () {
    const blocks = floor([0, 1, 4])
    for (let z = 0; z < 16; z += 1) for (const y of [64, 65]) blocks.set(`18,${y},${z}`, STONE_ID)
    const store = yield* makeStore(blocks, ['0,0', '1,0', '4,0'])
    const run = lockstep(store, rosterOf([pig({ x: 14, y: 64, z: 8 }, { x: 20, y: 64, z: 8 })]), counter)
    const both = [chunkCoord(0, 0), chunkCoord(1, 0)]
    const searched = (coords: typeof both) => Effect.map(run.step(coords), (searches) => searches.withRecords)

    expect(yield* searched(both)).toBe(1)
    expect(yield* searched(both)).toBe(1)
    expect(yield* searched(both)).toBe(0)
    // A column the search never read is not part of its record.
    yield* store.setBlock(blockPosition(70, 64, 8), STONE_ID)
    expect(yield* searched(both)).toBe(0)
    expect(yield* searched([chunkCoord(0, 0)])).toBe(1)
    expect(yield* searched(both)).toBe(1)
    yield* store.unload(chunkCoord(1, 0))
    expect(yield* searched(both)).toBe(1)
    expect(yield* searched(both)).toBe(0)
    yield* store.load(chunkCoord(1, 0))
    expect(yield* searched(both)).toBe(1)
    for (const y of [64, 65]) yield* store.setBlock(blockPosition(18, y, 8), AIR_ID)
    expect(yield* searched(both)).toBe(1)
    expect(xs(run.roster())[0]).toBeGreaterThan(14.5)
  }))

  it.effect('always searches through an adapter that does not record its reads', () => Effect.gen(function* () {
    const store = yield* makeStore(penned(), ['0,0'])
    const run = lockstep(store, rosterOf([pig({ x: 2, y: 64, z: 2 }, { x: 8, y: 64, z: 2 })]), counter,
      (adapter) => ({ ...adapter }))
    const coords = [chunkCoord(0, 0)]
    yield* run.step(coords)
    expect(yield* run.step(coords)).toEqual({ withRecords: 1, without: 1 })
    expect(run.records().size).toBe(0)
  }))
})
