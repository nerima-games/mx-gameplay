import { describe, expect, it } from '@effect/vitest'
import { InterpolationFraction, RandomSeed } from '@nerima-games/mc-kernel'
import { isNight } from '@nerima-games/mc-sim'
import { Effect } from 'effect'
import { runProgressionBot } from '../../apps/progression-bot/main.js'
import { forkCondition, makeForkStop, originOf, runShelterPolicy, runToFork } from '../../apps/progression-bot/night-branches.js'
import { startAutopilot } from '../../src/autopilot/decide.js'
import { nightBranchObjective as objective } from '../support/night-branch-fixtures.js'
import { openPlainsWorld } from '../support/plains-flat-source.js'

describe('night branch prefix', () => {
  it.effect('stops before the first decision and checks time and decision boundaries', () => Effect.gen(function* () {
    const world = yield* openPlainsWorld(1, { logs: true })
    const result = yield* runProgressionBot(world.runtime, world.stores, objective, RandomSeed(1), () => true)
    expect(result._tag).toBe('Stopped')
    expect((yield* world.runtime.observe).tick).toBe(0)
    if (result._tag !== 'Stopped') return
    const at = (ticks: number) => ({ ...result.observation, time: { ...result.observation.time, ticks } })
    expect(forkCondition(at(16800))).toBe(false)
    expect(forkCondition(at(16801))).toBe(true)
    expect(isNight(at(18000).time)).toBe(false)
    expect(isNight(at(18001).time)).toBe(true)
    const stop = makeForkStop(3)
    expect([stop.until(result.observation), stop.until(result.observation), stop.until(result.observation), stop.until(result.observation)]).toEqual([false, false, false, true])
    expect(stop.calls()).toBe(4)
  }), 900_000)

  it.effect('checks until before the decision, even when the decision would give up', () => Effect.gen(function* () {
    const world = yield* openPlainsWorld(1)
    const result = yield* runProgressionBot(world.runtime, world.stores, objective, RandomSeed(1), () => true)
    expect(result._tag).toBe('Stopped')
    if (result._tag === 'Stopped') expect(result.memory).toEqual(startAutopilot(objective, RandomSeed(1)))
  }), 900_000)

  it.effect('replays the same prefix and detects a different runtime seed', () => Effect.gen(function* () {
    const a = yield* openPlainsWorld(1, { logs: true })
    const b = yield* openPlainsWorld(1, { logs: true })
    const c = yield* openPlainsWorld(1, { logs: true, runtimeSeed: 2 })
    const first = yield* runToFork(a, objective, RandomSeed(1))
    const second = yield* runToFork(b, objective, RandomSeed(1))
    const third = yield* runToFork(c, objective, RandomSeed(1))
    expect(first._tag).toBe('Forked')
    expect(second._tag).toBe('Forked')
    expect(third._tag).toBe('Forked')
    expect(first.origin).toBe(second.origin)
    expect(first.origin).not.toBe(third.origin)
    const reused = yield* runToFork(a, objective, RandomSeed(1))
    expect(reused).toEqual(first)
  }), 900_000)

  it.effect('reports an exploration failure when no logs are visible', () => Effect.gen(function* () {
    const world = yield* openPlainsWorld(1)
    const result = yield* runToFork(world, objective, RandomSeed(1))
    expect(result._tag).toBe('NoFork')
    if (result._tag === 'NoFork') expect(result.death).toEqual({ status: 'exploration-failed', reason: 'prefix gave up: NoVisibleLog' })
  }), 900_000)

  it.effect('hashes roster and memory independently', () => Effect.sync(() => {
    const memory = startAutopilot(objective, RandomSeed(1))
    const state = { tick: 0, time: {}, pose: {}, storage: {}, vitals: {}, roster: [{ feetPosition: { x: 1, y: 1, z: 1 } }], memory }
    const origin = originOf(RandomSeed(1), state)
    expect(originOf(RandomSeed(1), { ...state, roster: [{ feetPosition: { x: 2, y: 1, z: 1 } }] })).not.toBe(origin)
    expect(originOf(RandomSeed(1), { ...state, memory: { ...memory, seed: RandomSeed(2) } })).not.toBe(origin)
  }))


})

describe('night branches', () => {
  it.effect('digs elsewhere when the column under the player has an open corner', () => Effect.gen(function* () {
    const world = yield* openPlainsWorld(1, { openCorner: true })
    let ticks = 0
    const tick = (input: Parameters<typeof world.runtime.tick>[0]) => Effect.gen(function* () {
      yield* world.runtime.tick(input)
      ticks += 1
      if (ticks === 200) yield* Effect.orDie(world.world.time.setTimeOfDay(InterpolationFraction(0.749)))
      if (ticks === 230) yield* Effect.orDie(world.world.time.setTimeOfDay(InterpolationFraction(0.249)))
    })
    const result = yield* runShelterPolicy({ ...world, runtime: { ...world.runtime, tick } })
    expect(result.shelter?.closedAtEnd).toBe(true)
    expect([result.shelter?.position.x, result.shelter?.position.z]).not.toEqual([0, 0])
    expect(result.nightEnd?.status).toBe('observed')
  }), 900_000)
  it.effect('exposes a reused runtime by its changed fork tick', () => Effect.gen(function* () {
    const world = yield* openPlainsWorld(1, { logs: true })
    const first = yield* runToFork(world, objective, RandomSeed(1))
    yield* world.runtime.tick({ movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false })
    const second = yield* runToFork(world, objective, RandomSeed(1))
    expect(first.tick).toBe(180)
    expect(second.tick).toBeGreaterThan(first.tick)
    expect(second.origin).not.toBe(first.origin)
  }), 900_000)
})
