import { describe, expect, it } from '@effect/vitest'
import { PositionAxis, RandomSeed, SimulationTick, blockIdOf, position } from '@nerima-games/mc-kernel'
import { PlayerStorageSnapshotSchema, timeOfDay } from '@nerima-games/mc-sim'
import { Effect, Option, Ref, Result } from 'effect'
import { makeGoalWatch } from '../scripts/balance/goal-watch.js'
import type { TimedGoal } from '../scripts/balance/progression.js'
import { takeMined } from '../scripts/balance/take-mined.js'
import { dayPhase } from '../src/domain/day-night.js'
import type { MobBehaviour } from '../src/domain/entities/mob-frame.js'
import { makeInMemoryWorld } from '../src/domain/in-memory-world.js'
import { makeHeadlessRuntime, type HeadlessRuntime } from '../src/headless/runtime.js'
import { GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../src/stages/gameplay-owner-registrations.js'

const stone = Option.getOrThrow(blockIdOf('stone'))
const log = Option.getOrThrow(blockIdOf('oak_log'))
const idle = { movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false } as const

/** 7200 is where a new world starts: morning. */
const open = (clock = 7200, withLog = false) => Effect.gen(function* () {
  const blocks = new Map<string, typeof stone>([['2,63,4', stone]])
  if (withLog) blocks.set('2,65,3', log)
  const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, spawnPose: { feetPosition: position(PositionAxis(2.5), PositionAxis(64), PositionAxis(4.5)), yawRadians: 0, pitchRadians: 0 } })
  yield* world.time.restore({ ticks: clock, dayLengthTicks: 24000 })
  return yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
})

const storageWith = (runtime: HeadlessRuntime, item: 'oak_log' | 'spruce_log' | 'jungle_log' | 'acacia_log' | 'wooden_pickaxe' | 'stone_pickaxe' | 'cooked_beef' | 'cooked_porkchop' | 'cooked_chicken' | 'cooked_mutton' | 'iron_ingot' | 'bed') => Effect.gen(function* () {
  const { state } = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
  return { ...state, inventory: { ...state.inventory, slots: state.inventory.slots.map((slot, index) => index === 0 ? { item, count: 1 } as unknown as typeof slot : slot) } }
})

const dying = (runtime: HeadlessRuntime, atTick: number): HeadlessRuntime => Object.create(runtime, {
  tick: {
    value: (input: typeof idle) => Effect.gen(function* () {
      yield* runtime.tick(input)
      if ((yield* runtime.observe).tick === atTick) yield* runtime.state.survivalHunger.damage({ amount: 20, cause: 'generic' })
    }),
  },
})

const hit = (tag: 'HostileContact' | 'Explosion' | 'FireContact', amount: number) => ({ _tag: tag, damage: { amount, cause: 'generic' } }) as never

/** Runs one tick at a time, landing the given damage events during each. */
const damaging = (runtime: HeadlessRuntime, events: ReadonlyArray<never>): HeadlessRuntime => Object.create(runtime, {
  tick: {
    value: (input: typeof idle) => Effect.andThen(runtime.tick(input), Ref.update(runtime.state.playerDamages, (before) => [...before, ...events])),
  },
})

describe('goal watch', () => {
  const items: ReadonlyArray<readonly [TimedGoal, Parameters<typeof storageWith>[1]]> = [
    ['first-log', 'oak_log'], ['wooden-pickaxe', 'wooden_pickaxe'], ['stone-tools', 'stone_pickaxe'],
    ['first-log', 'spruce_log'], ['first-log', 'jungle_log'], ['first-log', 'acacia_log'],
    ['first-cooked-food', 'cooked_beef'], ['first-cooked-food', 'cooked_porkchop'], ['first-cooked-food', 'cooked_chicken'], ['first-cooked-food', 'cooked_mutton'],
    ['first-iron', 'iron_ingot'], ['bed', 'bed'],
  ]

  it.effect('records each item goal from an observation made between two ticks, and keeps the first tick', () => Effect.gen(function* () {
    for (const [expected, item] of items) {
      const runtime = yield* open()
      const watch = yield* makeGoalWatch(runtime)
      const storage = yield* storageWith(runtime, item)
      watch.observe({ tick: SimulationTick(7), storage })
      watch.observe({ tick: SimulationTick(9), storage })
      const { goals } = yield* watch.report('stage: reason')
      for (const [goal, observation] of Object.entries(goals)) {
        if (goal === expected) expect(observation, item).toEqual({ status: 'observed', value: 7 })
        else expect(observation.status, `${item} must not reach ${goal}`).not.toBe('observed')
      }
    }
  }))

  it.effect('records an item at the end of the tick that produced it', () => Effect.gen(function* () {
    const watch = yield* makeGoalWatch(yield* open(7200, true))
    let acquired: number | undefined
    for (let step = 0; step < 120 && acquired === undefined; step += 1) {
      yield* takeMined(watch.runtime, { x: 2, y: 65, z: 3 })
      yield* watch.runtime.tick({ ...idle, mine: true, viewpoint: { yawRadians: 0, pitchRadians: 0 } })
      const storage = yield* watch.runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
      if (storage.state.inventory.slots.some((slot) => slot?.item === 'oak_log')) acquired = (yield* watch.runtime.observe).tick
    }
    expect(acquired).toBeDefined()
    for (let step = 0; step < 3; step += 1) yield* watch.runtime.tick(idle)
    expect((yield* watch.report('stage: reason')).goals['first-log']).toEqual({ status: 'observed', value: acquired })
  }))

  it.effect('records the tick night begins', () => Effect.gen(function* () {
    const watch = yield* makeGoalWatch(yield* open(17999))
    for (let step = 0; step < 4; step += 1) yield* watch.runtime.tick(idle)
    expect((yield* watch.report('stage: reason')).goals['first-night']).toEqual({ status: 'observed', value: 2 })
  }))

  it.effect('names the stopped stage for goals missing at the end of a living trial', () => Effect.gen(function* () {
    const watch = yield* makeGoalWatch(yield* open())
    yield* watch.runtime.tick(idle)
    const result = yield* watch.report('animal: NoVisibleAnimal')
    expect(result.goals['first-cooked-food']).toEqual({ status: 'exploration-failed', reason: 'animal: NoVisibleAnimal' })
    expect(result.goals['first-night']).toEqual({ status: 'unobserved', reason: 'night did not begin' })
    expect(result.damageBeforeDusk).toEqual({ status: 'partial', value: 0, reason: 'animal: NoVisibleAnimal' })
  }))

  it.effect('counts hostile and explosion damage up to, but not on, the tick dusk begins', () => Effect.gen(function* () {
    const runtime = yield* open(16796)
    const events = [hit('HostileContact', 1), hit('Explosion', 1), hit('HostileContact', 0), hit('FireContact', 1)]
    const watch = yield* makeGoalWatch(damaging(runtime, events))
    let daytimeTicks = 0
    for (let step = 0; step < 8; step += 1) {
      yield* watch.runtime.tick(idle)
      const phase = Result.getOrThrow(dayPhase(timeOfDay((yield* runtime.observe).time)))
      if (phase !== 'dusk' && phase !== 'night') daytimeTicks += 1
    }
    expect(daytimeTicks).toBeGreaterThan(0)
    expect(daytimeTicks).toBeLessThan(8)
    expect((yield* watch.report('stage: reason')).damageBeforeDusk).toEqual({ status: 'observed', value: 2 * daytimeTicks })
  }))

  it.effect('does not report damage for a watch that starts after dusk', () => Effect.gen(function* () {
    const watch = yield* makeGoalWatch(yield* open(17000))
    yield* watch.runtime.tick(idle)
    expect((yield* watch.report('stage: reason')).damageBeforeDusk).toEqual({ status: 'unobserved', reason: 'observation started after dusk' })
  }))

  it.effect('keeps what was reached before a death by day and counts nothing after it', () => Effect.gen(function* () {
    const runtime = yield* open()
    const watch = yield* makeGoalWatch(dying(damaging(runtime, [hit('HostileContact', 1)]), 2))
    watch.observe({ tick: SimulationTick(0), storage: yield* storageWith(runtime, 'oak_log') })
    for (let step = 0; step < 4; step += 1) yield* watch.runtime.tick(idle)
    watch.observe({ tick: SimulationTick(4), storage: yield* storageWith(runtime, 'bed') })
    const result = yield* watch.report('stage: reason')
    expect(result.goals['first-log']).toEqual({ status: 'observed', value: 0 })
    expect(result.goals.bed).toEqual({ status: 'death', reason: 'player died before dusk' })
    expect(result.goals['first-night']).toEqual({ status: 'death', reason: 'player died before dusk' })
    expect(result.damageBeforeDusk).toEqual({ status: 'partial', value: 2, reason: 'player died before dusk' })
  }))

  it.effect('leaves a death after dusk out of the daytime goals and damage', () => Effect.gen(function* () {
    const watch = yield* makeGoalWatch(dying(yield* open(17000), 2))
    for (let step = 0; step < 3; step += 1) yield* watch.runtime.tick(idle)
    const result = yield* watch.report('stage: reason')
    expect(result.goals['stone-tools']).toEqual({ status: 'exploration-failed', reason: 'stage: reason' })
    expect(result.goals['first-night']).toEqual({ status: 'unobserved', reason: 'night did not begin' })
  }))
})
