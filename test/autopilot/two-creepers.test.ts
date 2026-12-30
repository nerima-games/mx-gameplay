import { describe, expect, it } from '@effect/vitest'
import { blockIdOf, blockPosition, blockTypeOfId, BlockAxis, EntityHealthPoints, EntityKind, RandomSeed, type BlockId } from '@nerima-games/mc-kernel'
import { Effect, Option, Result } from 'effect'
import { mobsInSight } from '../../apps/progression-bot/blows.js'
import { runProgressionBot } from '../../apps/progression-bot/main.js'
import { CREEPER_DISTANCE, walkHeadless, type WalkTimeoutReason } from '../../apps/progression-bot/walk.js'
import { decideFlee } from '../../src/autopilot/chores.js'
import { ExplorationDistance } from '../../src/autopilot/explore.js'
import { GoalStageId } from '../../src/domain/goal-catalog.js'
import { hostileMobSnapshot, type MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime, type HeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema } from '../../src/stages/gameplay-owner-registrations.js'
import { position } from '../support/coordinate-fixtures.js'

describe('fleeing between two visible creepers', () => {
  it.effect('continues walking away from an already visible creeper', () => Effect.gen(function* () {
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const blocks = new Map<string, BlockId>()
    for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) blocks.set(`${x},63,${z}`, stone)
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, spawnPose: { feetPosition: position(8.5, 64, 8.5), yawRadians: 0, pitchRadians: 0 } })
    yield* world.entities.spawn({ kind: EntityKind('creeper'), feetPosition: position(8.5, 64, 4.5), healthPoints: EntityHealthPoints(20), behaviour: hostileMobSnapshot(undefined) })
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(206), stores)
    yield* runtime.tick({ movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false })
    const reasons: WalkTimeoutReason[] = []
    const outcome = yield* walkHeadless(runtime, stores, { _tag: 'Walk', destination: position(8.5, 64, 12.5) }, (reason) => reasons.push(reason))
    expect(outcome._tag).toBe('Completed')
    expect(reasons).not.toContain('creeper')
  }))
  it.effect('checks for an approaching creeper before completing a short walk', () => Effect.gen(function* () {
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const blocks = new Map<string, BlockId>()
    for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) blocks.set(`${x},63,${z}`, stone)
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, spawnPose: { feetPosition: position(8.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 } })
    const creeper = yield* world.entities.spawn({ kind: EntityKind('creeper'), feetPosition: position(8.5, 64, 9.5), healthPoints: EntityHealthPoints(20), behaviour: hostileMobSnapshot(undefined) })
    const stores = { forDimension: () => world.chunkStore }
    const real = yield* makeHeadlessRuntime(world, RandomSeed(206), stores)
    yield* real.tick({ movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false })
    let moved = false
    const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
      yield* real.tick(input)
      if (!moved) {
        moved = true
        const { revision, state } = yield* real.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
        yield* real.coordinator.commit({ expectedRevision: revision, expectedDimensions: [], changes: [{ ownerId: GAMEPLAY_ENTITIES_OWNER_ID, state: { ...state, entities: state.entities.map((entity) => entity.id === creeper.id ? { ...entity, feetPosition: position(8.5, 64, 7.5) } : entity) } }] })
      }
    })
    const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick, enumerable: true } })
    const reasons: WalkTimeoutReason[] = []
    const outcome = yield* walkHeadless(runtime, stores, { _tag: 'Walk', destination: position(8.5, 64, 5) }, (reason) => reasons.push(reason))
    expect(outcome._tag).toBe('TimedOut')
    expect(reasons).toContain('creeper')
  }))
  it.effect('walks sideways instead of repeatedly stopping between them', () => Effect.gen(function* () {
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const blocks = new Map<string, BlockId>()
    for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) blocks.set(`${x},63,${z}`, stone)
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, spawnPose: { feetPosition: position(8.5, 64, 8.5), yawRadians: 0, pitchRadians: 0 } })
    for (const z of [5.5, 11.5]) yield* world.entities.spawn({ kind: EntityKind('creeper'), feetPosition: position(8.5, 64, z), healthPoints: EntityHealthPoints(20), behaviour: hostileMobSnapshot(undefined) })
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(206), stores)
    const end = GoalStageId('cook-meat')
    const reasons: WalkTimeoutReason[] = []
    const result = yield* runProgressionBot(runtime, stores, { start: end, end }, RandomSeed(206), (observation) => Math.abs(observation.pose.feetPosition.x - 8.5) > 2 || observation.tick > 150, {
      decide: decideFlee([EntityKind('creeper')], ExplorationDistance(17), [], true),
      distant: true,
      onWalk: ({ timeoutReason }) => { if (timeoutReason !== undefined) reasons.push(timeoutReason) },
    })
    expect(result._tag).toBe('Stopped')
    if (result._tag !== 'Stopped') throw new Error('Expected the bot to stop')
    expect(Math.abs(result.observation.pose.feetPosition.x - 8.5)).toBeGreaterThan(2)
    expect(reasons).not.toContain('creeper')
  }))
  it.effect.each(['stone', 'water'] as const)('stops walking towards the one ahead on %s', (ground) => Effect.gen(function* () {
    const blocks = new Map<string, BlockId>()
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const water = Option.getOrThrow(blockIdOf('water'))
    for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) {
      blocks.set(`${x},63,${z}`, stone)
      if (ground === 'water') blocks.set(`${x},64,${z}`, water)
    }
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, spawnPose: { feetPosition: position(8.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 } })
    const behind = yield* world.entities.spawn({ kind: EntityKind('creeper'), feetPosition: position(8.5, 64, 1.5), healthPoints: EntityHealthPoints(20), behaviour: hostileMobSnapshot(undefined) })
    const ahead = yield* world.entities.spawn({ kind: EntityKind('creeper'), feetPosition: position(8.5, 64, 9.5), healthPoints: EntityHealthPoints(20), behaviour: hostileMobSnapshot(undefined) })
    const stores = { forDimension: () => world.chunkStore }
    const real = yield* makeHeadlessRuntime(world, RandomSeed(206), stores)
    const still = { movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false }
    yield* real.tick(still)
    const seen = yield* mobsInSight(real, stores, [EntityKind('creeper')], CREEPER_DISTANCE)
    expect(seen).toContain(behind.id)
    expect(seen).toContain(ahead.id)
    let ticks = 0
    let supported = 0
    const samples: Array<{ tick: number; seen: ReadonlyArray<string>; grounded: boolean; water: boolean }> = []
    const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
      const frame = yield* real.observe
      if (frame.grounded || (ground === 'water' && input.jump)) supported += 1
      if (ticks % 5 === 0) {
        const { x, y, z } = frame.pose.feetPosition
        const feet = yield* world.chunkStore.getBlock(blockPosition(BlockAxis(Math.floor(x)), BlockAxis(Math.floor(y + 0.001)), BlockAxis(Math.floor(z))))
        const inWater = feet._tag === 'Block' && Result.getOrUndefined(blockTypeOfId(feet.block)) === 'water'
        samples.push({ tick: ticks, seen: yield* mobsInSight(real, stores, [EntityKind('creeper')], CREEPER_DISTANCE), grounded: frame.grounded, water: inWater })
      }
      ticks += 1
      yield* real.tick(input)
    })
    const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick, enumerable: true } })
    const reasons: WalkTimeoutReason[] = []
    const outcome = yield* walkHeadless(runtime, stores, { _tag: 'Walk', destination: position(8.5, 64, 12.5) }, (reason) => reasons.push(reason))
    expect(outcome._tag).toBe('TimedOut')
    expect(reasons).toContain('creeper')
    expect(supported).toBeGreaterThan(5)
    expect(samples[0]?.water).toBe(ground === 'water')
    expect(samples.filter((sample) => sample.seen.includes(ahead.id) && (sample.grounded || sample.water)).length).toBeGreaterThan(1)
  }))
})
