import { expect, it } from 'vitest'
import { NonNegativeTickCount, RandomSeed } from '@nerima-games/mc-kernel'
import { Effect } from 'effect'
import { runProgressionBot } from '../apps/progression-bot/main.js'
import { startAutopilot, type AutopilotMemory } from '../src/autopilot/decide.js'
import { decideBed, decideGroupB } from '../src/autopilot/stages/b.js'
import type { MobBehaviour } from '../src/domain/entities/mob-frame.js'
import { GoalStageId } from '../src/domain/goal-catalog.js'
import { makeInMemoryWorld } from '../src/domain/in-memory-world.js'
import { makeHeadlessRuntime, type HeadlessRuntime } from '../src/headless/runtime.js'

it('reports the action memory before a multi-tick action is interrupted', async () => {
  const seen: AutopilotMemory[] = []
  class Interrupted {}
  const result = await Effect.runPromise(Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>()
    const stores = { forDimension: () => world.chunkStore }
    const real = yield* makeHeadlessRuntime(world, RandomSeed(0), stores)
    let ticks = 0
    const runtime: HeadlessRuntime = Object.create(real, { tick: { value: (input: Parameters<HeadlessRuntime['tick']>[0]) => Effect.gen(function* () {
      yield* real.tick(input)
      ticks += 1
      if (ticks === 2) return yield* Effect.die(new Interrupted())
    }), enumerable: true } })
    const objective = { start: GoalStageId('logs'), end: GoalStageId('logs') }
    return yield* runProgressionBot(runtime, stores, objective, RandomSeed(0), undefined, {
      decide: (memory) => ({ _tag: 'Continue', memory: { ...memory, smeltPhase: 'collect' }, intent: { _tag: 'Wait', ticks: NonNegativeTickCount(10) } }),
      onAction: (memory) => { seen.push(memory) },
    }).pipe(Effect.catchDefect((defect) => defect instanceof Interrupted ? Effect.succeed('interrupted' as const) : Effect.die(defect)))
  }))
  expect(result).toBe('interrupted')
  expect(seen).toHaveLength(1)
  expect(seen[0]?.smeltPhase).toBe('collect')
})

it('searches for wool without a torch only in the balance bed objective', async () => {
  const result = await Effect.runPromise(Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>()
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(0), stores)
    const objective = { start: GoalStageId('shelter-or-bed'), end: GoalStageId('shelter-or-bed') }
    const stopped = yield* runProgressionBot(runtime, stores, objective, RandomSeed(0), () => true)
    if (stopped._tag !== 'Stopped') throw new Error('expected the first observation')
    const memory = startAutopilot(objective, RandomSeed(0))
    return { bed: decideBed(memory, stopped.observation), normal: decideGroupB(memory, stopped.observation) }
  }))
  expect(result.bed).toMatchObject({ _tag: 'GaveUp', reason: 'NoVisibleAnimal' })
  expect(result.normal).toMatchObject({ _tag: 'GaveUp', reason: 'NoVisibleLog' })
})
