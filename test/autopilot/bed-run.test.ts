import { describe, expect, it } from '@effect/vitest'
import { EntityHealthPoints, InterpolationFraction, RandomSeed, StackCount, blockIdOf, type BlockId, type ItemType } from '@nerima-games/mc-kernel'
import { EntityKind, itemStack, PlayerStorageSnapshotSchema, timeOfDay } from '@nerima-games/mc-sim'
import { Effect, Option, Result } from 'effect'
import { runFullRun, type RunElement } from '../../apps/progression-bot/full-run.js'
import { hostileMobSnapshot, type MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { GoalStageId } from '../../src/domain/goal-catalog.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime, type HeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { position } from '../support/coordinate-fixtures.js'

type Stacks = ReadonlyArray<readonly [ItemType, number]>
const id = (name: Parameters<typeof blockIdOf>[0]) => Option.getOrThrow(blockIdOf(name))

/** One run over flat dirt that starts at a time of day, with what it noted, what it holds at the end and how long it took. */
const run = (items: Stacks, startsAt: number, through: RunElement, { sheep = 0, walled = false } = {}) => Effect.gen(function* () {
  const blocks = new Map<string, BlockId>()
  for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) for (let y = 56; y <= 63; y += 1) blocks.set(`${x},${y},${z}`, id('dirt'))
  if (walled) for (let x = 11; x <= 13; x += 1) for (let z = 7; z <= 9; z += 1) for (let y = 63; y <= 66; y += 1) if (x !== 12 || z !== 8 || y === 63 || y === 66) blocks.set(`${x},${y},${z}`, id('obsidian'))
  const world = yield* makeInMemoryWorld<MobBehaviour>({
    world: { blocks, loaded: ['0,0'] },
    inventory: items.map(([item, count]) => Result.getOrThrow(itemStack(item, StackCount(count)))),
    spawnPose: { feetPosition: position(6.5, 64, 8.5), yawRadians: 0, pitchRadians: 0 },
  })
  yield* world.time.setTimeOfDay(InterpolationFraction(startsAt))
  for (let index = 0; index < sheep; index += 1) yield* world.entities.spawn({ kind: EntityKind('sheep'), feetPosition: position(6.5, 64, 7.3), healthPoints: EntityHealthPoints(8), behaviour: hostileMobSnapshot(undefined) })
  if (walled) yield* world.entities.spawn({ kind: EntityKind('zombie'), feetPosition: position(12.5, 64, 8.5), healthPoints: EntityHealthPoints(20), behaviour: hostileMobSnapshot(undefined) })
  const stores = { forDimension: () => world.chunkStore }
  const real = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
  const notes: Array<unknown> = []
  // Most of a night in a shelter is skipped.
  const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
    yield* real.tick(input)
    if (notes.includes('shelter') && timeOfDay(yield* world.time.snapshot) > 0.76) yield* world.time.setTimeOfDay(InterpolationFraction(0.249))
  })
  const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick, enumerable: true } })
  const result = yield* runFullRun(runtime, stores, RandomSeed(1), { through, note: ({ type }) => { notes.push(type) } })
  const { slots } = (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state.inventory
  const held = (item: ItemType) => slots.reduce((sum, slot) => sum + (slot?.item === item ? slot.count : 0), 0)
  return { result, notes, held, ticks: (yield* runtime.observe).tick }
})

const tools: Stacks = [['stone_pickaxe', 1], ['stone_sword', 1], ['cooked_beef', 8], ['dirt', 16]]

describe('nights in a bed', () => {
  it.effect('sleeps through the night and takes the bed along', () => Effect.gen(function* () {
    const { result, notes, held, ticks } = yield* run([...tools, ['bed', 1]], 0.74, 'first-night')
    expect(result).toEqual({ _tag: 'Finished' })
    expect(notes).not.toContain('shelter')
    expect(held('bed')).toBe(1)
    expect(ticks).toBeLessThan(1000)
  }))

  it.effect('makes the bed first when it has the wool', () => Effect.gen(function* () {
    const { result, notes, held } = yield* run([...tools, ['wool', 3], ['oak_log', 2]], 0.74, 'first-night')
    expect(result).toEqual({ _tag: 'Finished' })
    expect(notes).not.toContain('shelter')
    expect([held('bed'), held('wool')]).toEqual([1, 0])
  }))

  it.effect('digs a shelter when a mob near by leaves it no sleep, and takes the bed along', () => Effect.gen(function* () {
    const { result, notes, held } = yield* run([...tools, ['bed', 1]], 0.7501, 'first-night', { walled: true })
    expect(result).toEqual({ _tag: 'Finished' })
    expect(notes).toContain('shelter')
    expect(held('bed')).toBe(1)
  }))

  it.effect('goes for wool on the first day without coal for a torch', () => Effect.gen(function* () {
    const { result, held } = yield* run([...tools, ['crafting_table', 1], ['oak_log', 16]], 0.4, GoalStageId('shelter-or-bed'), { sheep: 3 })
    expect(result).toEqual({ _tag: 'Finished' })
    expect([held('bed'), held('torch')]).toEqual([1, 0])
  }))
})
