import { describe, expect, it } from '@effect/vitest'
import { EntityHealthPoints, RandomSeed, blockIdOf, type BlockId } from '@nerima-games/mc-kernel'
import { EntityKind, PlayerStorageSnapshotSchema } from '@nerima-games/mc-sim'
import { Effect, Option, Ref, Result } from 'effect'
import { runProgressionBot } from '../../apps/progression-bot/main.js'
import { inventoryGoals } from '../../src/stages/goal-observation.js'
import { isNight, NIGHT_START_FRACTION } from '../../src/domain/day-night.js'
import { hostileMobSnapshot, type MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { GoalStageId } from '../../src/domain/goal-catalog.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_ENTITIES_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID, GameplayEntityRosterSchema } from '../../src/stages/gameplay-owner-registrations.js'
import { position } from '../support/coordinate-fixtures.js'
import { expectToMoveOnlyAfterPrey, recordDecisions } from '../support/recorded-decisions.js'

type BlockName = Parameters<typeof blockIdOf>[0]
type Layout = Readonly<{ coal?: boolean; sheep?: number }>

/** A floor, five logs, an optional coal ore and optional still sheep standing together within pickup range; nothing is granted to the player. */
const makeNight = (layout: Layout = {}) => Effect.gen(function* () {
  const id = (name: BlockName) => Option.getOrThrow(blockIdOf(name))
  const blocks = new Map<string, BlockId>()
  for (let x = 0; x <= 6; x += 1) for (let z = 0; z <= 6; z += 1) blocks.set(`${x},63,${z}`, id('stone'))
  for (const [x, z] of [[2, 2], [2, 1], [2, 0], [1, 2], [3, 2]] as const) blocks.set(`${x},65,${z}`, id('oak_log'))
  if (layout.coal !== false) blocks.set('5,64,4', id('coal_ore'))
  const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 } })
  const sheep = []
  for (let index = 0; index < (layout.sheep ?? 3); index += 1) sheep.push(yield* world.entities.spawn({ kind: EntityKind('sheep'), feetPosition: position(2.5, 64, 3.3), healthPoints: EntityHealthPoints(8), behaviour: hostileMobSnapshot(undefined) }))
  const stores = { forDimension: () => world.chunkStore }
  const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), stores)
  return { world, stores, runtime, sheep }
})

const items = (storage: typeof PlayerStorageSnapshotSchema.Type, item: string) => storage.inventory.slots.reduce((sum, slot) => sum + (slot?.item === item ? slot.count : 0), 0)

describe('first night, bed route', () => {
  it.effect('makes a torch from coal ore without any grant', () => Effect.gen(function* () {
    const { runtime, stores } = yield* makeNight()
    const start = (yield* runtime.observe).pose.feetPosition
    const result = yield* runProgressionBot(runtime, stores, { start: GoalStageId('logs'), end: GoalStageId('torch') }, RandomSeed(42))
    expect(result, JSON.stringify(result)).toMatchObject({ _tag: 'Finished' })
    expect((yield* runtime.observe).pose.feetPosition).toEqual(start)
    const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    expect(inventoryGoals(storage.state)).toMatchObject({ torch: 4 })
  }))

  it.effect('crafts a bed from the wool of three sheep', () => Effect.gen(function* () {
    const { runtime, stores, sheep } = yield* makeNight()
    const result = yield* runProgressionBot(runtime, stores, { start: GoalStageId('logs'), end: GoalStageId('shelter-or-bed') }, RandomSeed(42))
    expect(result, JSON.stringify(result)).toMatchObject({ _tag: 'Finished' })
    const roster = yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
    for (const animal of sheep) expect(roster.state.entities.some((entity) => entity.id === animal.id)).toBe(false)
    const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    expect(inventoryGoals(storage.state)).toMatchObject({ bed: 1 })
    expect(items(storage.state, 'wool')).toBe(0)
  }))

  it.effect('sleeps through the first night and reaches dawn without waiting out the dark', () => Effect.gen(function* () {
    const { runtime, stores, world } = yield* makeNight()
    // Keeps the simulated wait for dusk within the default test timeout.
    yield* world.time.restore({ ticks: 12_000, dayLengthTicks: 24_000 })
    const { steps, decide } = recordDecisions()
    const dayLength = (yield* runtime.observe).time.dayLengthTicks
    let nightEnteredAt: number | undefined
    const watched = { ...runtime, tick: (input: Parameters<typeof runtime.tick>[0]) => Effect.tap(runtime.tick(input), () => Effect.gen(function* () {
      if (nightEnteredAt === undefined && (yield* runtime.observe).time.ticks > Math.round(NIGHT_START_FRACTION * dayLength)) nightEnteredAt = yield* Ref.get(runtime.state.tickCount)
    })) }
    const result = yield* runProgressionBot(watched, stores, { start: GoalStageId('logs'), end: GoalStageId('morning') }, RandomSeed(42), undefined, { decide })
    expect(result, JSON.stringify(result)).toMatchObject({ _tag: 'Finished' })
    expectToMoveOnlyAfterPrey(steps)
    expect(Result.getOrThrow(isNight((yield* runtime.observe).time.ticks / dayLength))).toBe(false)
    expect(nightEnteredAt).toBeDefined()
    expect((yield* Ref.get(runtime.state.tickCount)) - (nightEnteredAt ?? 0)).toBeLessThan(1000)
  }))

  it.effect('gives up without coal ore in sight', () => Effect.gen(function* () {
    const { runtime, stores } = yield* makeNight({ coal: false })
    const result = yield* runProgressionBot(runtime, stores, { start: GoalStageId('logs'), end: GoalStageId('torch') }, RandomSeed(42))
    expect(result).toMatchObject({ _tag: 'GaveUp', reason: 'NoVisibleOre' })
  }))

  it.effect('gives up without sheep in sight', () => Effect.gen(function* () {
    const { runtime, stores } = yield* makeNight({ sheep: 0 })
    const result = yield* runProgressionBot(runtime, stores, { start: GoalStageId('logs'), end: GoalStageId('shelter-or-bed') }, RandomSeed(42))
    expect(result).toMatchObject({ _tag: 'GaveUp', reason: 'NoVisibleAnimal' })
  }))
})
