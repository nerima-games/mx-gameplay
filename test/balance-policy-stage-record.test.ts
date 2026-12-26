import { expect, it } from '@effect/vitest'
import { BlockAxis, RandomSeed, StackCount, blockIdOf, blockPosition, chunkCoordOfBlock } from '@nerima-games/mc-kernel'
import { PlayerStorageSnapshotSchema, itemStack } from '@nerima-games/mc-sim'
import { Effect, Option, Ref, Result } from 'effect'
import { makeGoalWatch } from '../scripts/balance/goal-watch.js'
import type { Observation } from '../scripts/balance/progression.js'
import type { MobBehaviour } from '../src/domain/entities/mob-frame.js'
import { GoalStageId, type GoalProgress } from '../src/domain/goal-catalog.js'
import { makeInMemoryWorld } from '../src/domain/in-memory-world.js'
import { makeHeadlessRuntime } from '../src/headless/runtime.js'
import { GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../src/stages/gameplay-owner-registrations.js'
import { position } from './support/coordinate-fixtures.js'
import { emptySlots } from './support/inventory-service-double.js'

const idle = { movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false }
const assertStageRecord = (goal: Observation<number>, progress: GoalProgress, stage: string): void => {
  if (goal.status === 'observed') expect(Object.values(progress).some((done) => done?.has(GoalStageId(stage)) === true), stage).toBe(true)
}

for (const [item, goal, stage] of [['stone_pickaxe', 'stone-tools', 'stone-pickaxe'], ['bed', 'bed', 'shelter-or-bed']] as const) {
  it.effect(`matches the ${goal} inventory tick with ${stage} progress`, () => Effect.gen(function* () {
    const slots = [...emptySlots()]
    slots[0] = Result.getOrThrow(itemStack(item, StackCount(1)))
    const world = yield* makeInMemoryWorld<MobBehaviour>({ inventory: slots })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    yield* runtime.tick(idle)
    const watch = yield* makeGoalWatch(runtime)
    const observation = (yield* watch.report('stopped')).goals[goal]
    const progress = yield* Ref.get(runtime.state.goalProgress)
    expect(observation).toEqual({ status: 'observed', value: (yield* runtime.observe).tick })
    assertStageRecord(observation, progress, stage)
    expect(() => assertStageRecord(observation, {}, stage)).toThrow()
  }))
}

for (const [input, goal, stage] of [['beef', 'first-cooked-food', 'cook-meat'], ['raw_iron', 'first-iron', 'smelt-iron']] as const) {
  it.effect(`matches the ${goal} inventory tick with ${stage} progress`, () => Effect.gen(function* () {
    const furnace = blockPosition(BlockAxis(2), BlockAxis(64), BlockAxis(3))
    const blocks = new Map([['2,64,3', Option.getOrThrow(blockIdOf('furnace'))], ['2,63,4', Option.getOrThrow(blockIdOf('stone'))]])
    const slots = [...emptySlots()]
    slots[0] = Result.getOrThrow(itemStack(input, StackCount(1)))
    slots[1] = Result.getOrThrow(itemStack('coal', StackCount(1)))
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, inventory: slots, spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 } })
    yield* world.chunkStore.load(chunkCoordOfBlock(furnace))
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    const watch = yield* makeGoalWatch(runtime)
    expect((yield* runtime.furnace.operate({ _tag: 'Smelt', station: furnace, operation: { _tag: 'InsertInput', item: input, count: StackCount(1) } }))._tag).toBe('Transferred')
    expect((yield* runtime.furnace.operate({ _tag: 'Smelt', station: furnace, operation: { _tag: 'InsertFuel', item: 'coal', count: StackCount(1) } }))._tag).toBe('Transferred')
    for (let tick = 0; tick < 210; tick += 1) yield* watch.runtime.tick(idle)
    expect((yield* runtime.furnace.operate({ _tag: 'Smelt', station: furnace, operation: { _tag: 'CollectOutput' } }))._tag).toBe('Collected')
    const tick = (yield* runtime.observe).tick
    const storage = (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state
    watch.observe({ tick, storage })
    const observation = (yield* watch.report('stopped')).goals[goal]
    const progress = yield* Ref.get(runtime.state.goalProgress)
    expect(observation).toEqual({ status: 'observed', value: tick })
    assertStageRecord(observation, progress, stage)
    expect(() => assertStageRecord(observation, {}, stage)).toThrow()
  }))
}
