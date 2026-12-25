import { describe, expect, it } from '@effect/vitest'
import { blockIdOf, BlockIdSchema, blockTypeOfId, RandomSeed } from '@nerima-games/mc-kernel'
import { itemStack, PlayerStorageSnapshotSchema } from '@nerima-games/mc-sim'
import { Effect, Option, Result } from 'effect'
import { executeHeadless, makeExecutorState } from '../../apps/progression-bot/headless-executor.js'
import { stairStep, type Heading } from '../../src/autopilot/dig.js'
import type { AutopilotOutcome } from '../../src/autopilot/intent.js'
import { observeForAutopilot } from '../../src/autopilot/observation.js'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { blockPosition, position } from '../support/coordinate-fixtures.js'

const block = (name: Parameters<typeof blockIdOf>[0]) => Option.getOrThrow(blockIdOf(name))

/** Solid stone up to y=63 with the player on top, and a stone pickaxe in hand. */
const quarry = (extra: ReadonlyArray<readonly [string, Parameters<typeof blockIdOf>[0]]> = []) => Effect.gen(function* () {
  const blocks = new Map<string, typeof BlockIdSchema.Type>()
  for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) for (let y = 52; y <= 63; y += 1) blocks.set(`${x},${y},${z}`, block('stone'))
  for (const [key, name] of extra) blocks.set(key, block(name))
  const world = yield* makeInMemoryWorld<MobBehaviour>({
    world: { blocks, loaded: ['0,0'] },
    inventory: [Result.getOrThrow(itemStack('stone_pickaxe', 1 as never))],
    spawnPose: { feetPosition: position(4.5, 64, 8.5), yawRadians: 0, pitchRadians: 0 },
  })
  const stores = { forDimension: () => world.chunkStore }
  const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
  // A player that has just spawned reports no ground under it until one tick has run.
  yield* runtime.tick({ movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false })
  const state = makeExecutorState()
  let selected: 'stone_pickaxe' | undefined
  const observe = Effect.gen(function* () {
    const frame = yield* runtime.observe
    const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    return yield* observeForAutopilot({
      tick: frame.tick, pose: { feetPosition: frame.pose.feetPosition, yawRadians: 0, pitchRadians: 0 } as never, storage: storage.state,
      vitals: (yield* runtime.state.survivalHunger.snapshot).vitals, time: frame.time, goals: {}, entities: [], getBlock: world.chunkStore.getBlock,
    })
  })
  /** Take `steps` whole steps one way, reporting where each one ended. */
  const take = (direction: 'down' | 'up', heading: Heading, steps: number) => Effect.gen(function* () {
    const landings: Array<Readonly<{ x: number; y: number; grounded: boolean }>> = []
    let outcome: AutopilotOutcome | undefined
    for (let action = 0; action < steps * 6 && landings.length < steps; action += 1) {
      const step = stairStep(yield* observe, direction, heading, selected)
      if (step._tag !== 'Act') return { landings, refused: true }
      if (step.intent._tag === 'Break') expect((yield* runtime.observe).grounded).toBe(true)
      outcome = yield* executeHeadless(runtime, stores, step.intent, state)
      if (step.intent._tag === 'Select') selected = 'stone_pickaxe'
      if (step.intent._tag !== 'Walk') continue
      expect(outcome._tag).toBe('Completed')
      const after = yield* runtime.observe
      // A walk that ends still hanging over the step above is not a landing yet.
      if (after.grounded) landings.push({ x: after.pose.feetPosition.x, y: after.pose.feetPosition.y, grounded: after.grounded })
    }
    return { landings, refused: false }
  })
  return { world, take, observe }
})

describe('staircase', () => {
  it.effect('goes down a step at a time, landing on each, and climbs back out', () => Effect.gen(function* () {
    const { take } = yield* quarry()
    const down = yield* take('down', 0, 5)
    expect(down.landings.map((landing) => Math.round(landing.y))).toEqual([63, 62, 61, 60, 59])
    const up = yield* take('up', 2, 5)
    expect(up.landings.map((landing) => Math.round(landing.y))).toEqual([60, 61, 62, 63, 64])
  }))

  it.effect('refuses to open a cell with a fluid in sight beside it', () => Effect.gen(function* () {
    const { world, observe } = yield* quarry([['5,64,9', 'lava']])
    expect(stairStep(yield* observe, 'down', 0, 'stone_pickaxe')).toEqual({ _tag: 'Refused' })
    const stone = yield* world.chunkStore.getBlock(blockPosition(5, 63, 8))
    expect(stone._tag === 'Block' && Result.getOrThrow(blockTypeOfId(stone.block))).toBe('stone')
  }))
})
