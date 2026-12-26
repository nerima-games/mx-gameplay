import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, blockIdOf, BlockIdSchema, blockTypeOfId, RandomSeed, StackCount } from '@nerima-games/mc-kernel'
import { itemStack, PlayerStorageSnapshotSchema } from '@nerima-games/mc-sim'
import { Effect, Option, Result, Schema } from 'effect'
import { executeHeadless, makeExecutorState } from '../../apps/progression-bot/headless-executor.js'
import { runProgressionBot } from '../../apps/progression-bot/main.js'
import { startAutopilot, type AutopilotDecision, type AutopilotMemory } from '../../src/autopilot/decide.js'
import { stairStep, type Heading } from '../../src/autopilot/dig.js'
import { ExplorationCount, startExploration } from '../../src/autopilot/explore.js'
import type { AutopilotOutcome } from '../../src/autopilot/intent.js'
import { observeForAutopilot } from '../../src/autopilot/observation.js'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { GoalStageId } from '../../src/domain/goal-catalog.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { blockPosition, position } from '../support/coordinate-fixtures.js'

const block = (name: Parameters<typeof blockIdOf>[0]) => Option.getOrThrow(blockIdOf(name))

/** Solid stone up to y=63 with the player on top, and a stone pickaxe in hand. */
const quarry = (extra: ReadonlyArray<readonly [string, Parameters<typeof blockIdOf>[0]]> = [], startX = 4.5) => Effect.gen(function* () {
  const blocks = new Map<string, typeof BlockIdSchema.Type>()
  for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) for (let y = 52; y <= 63; y += 1) blocks.set(`${x},${y},${z}`, block('stone'))
  for (const [key, name] of extra) blocks.set(key, block(name))
  const world = yield* makeInMemoryWorld<MobBehaviour>({
    world: { blocks, loaded: ['0,0'] },
    inventory: [Result.getOrThrow(itemStack('stone_pickaxe', 1 as never))],
    spawnPose: { feetPosition: position(startX, 64, 8.5), yawRadians: 0, pitchRadians: 0 },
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

  it.effect('climbs a wall from the near side of its cell, where the lower block hides the upper one', () => Effect.gen(function* () {
    const { take } = yield* quarry([['3,64,8', 'stone'], ['3,65,8', 'stone'], ['3,66,8', 'stone']], 4.36)
    const up = yield* take('up', 2, 1)
    expect(up.landings.map((landing) => Math.round(landing.y))).toEqual([65])
  }))

  it.effect('refuses to open a cell with a fluid in sight beside it', () => Effect.gen(function* () {
    const { world, observe } = yield* quarry([['5,64,9', 'lava']])
    expect(stairStep(yield* observe, 'down', 0, 'stone_pickaxe')).toEqual({ _tag: 'Refused' })
    const stone = yield* world.chunkStore.getBlock(blockPosition(5, 63, 8))
    expect(stone._tag === 'Block' && Result.getOrThrow(blockTypeOfId(stone.block))).toBe('stone')
  }))

  it.effect('cuts ore with the pickaxe that can mine it, however worn, goes back to stone for the rock, and leaves ore alone by hand', () => Effect.gen(function* () {
    const { observe } = yield* quarry([['5,63,8', 'deepslate_gold_ore']])
    const seen = yield* observe
    const holding = (...held: ReadonlyArray<readonly [Parameters<typeof itemStack>[0], number, number]>): typeof seen => ({
      ...seen,
      storage: Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)({
        ...seen.storage,
        inventory: { slots: seen.storage.inventory.slots.map((_, index) => held[index] === undefined ? undefined : Result.getOrThrow(itemStack(held[index][0], StackCount(1)))) },
        inventoryDurability: seen.storage.inventory.slots.map((_, index) => held[index] === undefined ? null : { current: held[index][1], max: held[index][2] }),
      }),
    })
    const take = (slotIndex: number) => ({ _tag: 'Act', intent: { _tag: 'Select', location: { _tag: 'Inventory', slotIndex } } })
    const ore = { _tag: 'Act', intent: { _tag: 'Break', target: blockPosition(5, 63, 8) } }
    const both = holding(['stone_pickaxe', 100, 131], ['iron_pickaxe', 40, 250])
    expect(stairStep(both, 'down', 0, 'stone_pickaxe')).toEqual(take(1))
    expect(stairStep(both, 'down', 0, 'stone_pickaxe', true)).toEqual(take(1))
    expect(stairStep(both, 'down', 0, 'iron_pickaxe')).toEqual(ore)
    expect(stairStep(both, 'down', 1, 'iron_pickaxe')).toEqual(take(0))
    expect(stairStep(holding(['stone_pickaxe', 100, 131]), 'down', 0, 'stone_pickaxe')).toEqual(ore)
    expect(stairStep(holding(), 'down', 0, undefined)).toEqual({ _tag: 'Refused' })
    expect(stairStep(holding(), 'down', 1, undefined)).toEqual({ _tag: 'Act', intent: { _tag: 'Break', target: blockPosition(4, 63, 9) } })
  }))
})

/** Rock with one round lava pool at (24, 7..9, 9), across the first line to be tunnelled, and a pocket for the player at its start. */
const pool = (rock: 'stone' | 'deepslate', items: ReadonlyArray<readonly [Parameters<typeof itemStack>[0], number]>) => Effect.gen(function* () {
  const blocks = new Map<string, typeof BlockIdSchema.Type>()
  for (let x = 0; x < 48; x += 1) for (let z = 0; z < 32; z += 1) for (let y = 4; y <= 13; y += 1) blocks.set(`${x},${y},${z}`, block(rock))
  for (let y = 7; y <= 9; y += 1) for (let x = 20; x <= 28; x += 1) for (let z = 5; z <= 13; z += 1) {
    if (Math.hypot(x - 24, z - 9) <= y - 5) blocks.set(`${x},${y},${z}`, block('lava'))
  }
  for (const y of [8, 9]) blocks.delete(`17,${y},9`)
  const world = yield* makeInMemoryWorld<MobBehaviour>({
    world: { blocks, loaded: ['0,0', '1,0', '2,0', '0,1', '1,1', '2,1'] },
    inventory: items.map(([item, count]) => Result.getOrThrow(itemStack(item, StackCount(count)))),
    spawnPose: { feetPosition: position(17.5, 8, 9.5), yawRadians: 0, pitchRadians: 0 },
  })
  const stores = { forDimension: () => world.chunkStore }
  const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
  const frame = yield* runtime.observe
  const line = { cells: [{ x: BlockAxis(0), z: BlockAxis(0) }], from: { x: BlockAxis(17), z: BlockAxis(9) }, next: ExplorationCount(1) }
  /** Already on the way to the far end of the line, so that nothing is dug away from the pool first. */
  const start = (end: string): AutopilotMemory => ({
    ...startAutopilot({ start: GoalStageId(end), end: GoalStageId(end) }, RandomSeed(1)),
    exploration: { ...startExploration({ tick: frame.tick, pose: { feetPosition: frame.pose.feetPosition } as never }), stairs: { top: BlockAxis(60), heading: 0, refused: ExplorationCount(0) }, tunnel: line },
  })
  const burnt: Array<string> = []
  /** Run until `done`, noting every decision made while standing in lava or hurt. */
  const run = (end: string, done: (x: number, tick: number) => boolean, decide?: (memory: AutopilotMemory) => AutopilotDecision) => runProgressionBot(runtime, stores, start(end).objective, RandomSeed(1), (seen) => {
    const feet = seen.pose.feetPosition
    const inside = seen.blocks.some((found) => found.block === block('lava') && found.position.x === Math.floor(feet.x) && found.position.z === Math.floor(feet.z) && Math.abs(found.position.y - feet.y) <= 1)
    if (inside || seen.vitals.healthPoints < 20) burnt.push(`${seen.tick} ${feet.x},${feet.y},${feet.z} ${seen.vitals.healthPoints}`)
    return done(feet.x, seen.tick)
  }, { memory: start(end), ...(decide === undefined ? {} : { decide }) })
  return { runtime, run, burnt }
})

describe('lava pool', () => {
  it.effect('tunnels past the pool it breaks into without touching the lava', () => Effect.gen(function* () {
    const { runtime, run, burnt } = yield* pool('stone', [['stone_pickaxe', 1], ['stone_pickaxe', 1], ['cobblestone', 64]])
    const result = yield* run('iron-pickaxe', (x, tick) => x > 32 || tick > 6000, (memory) => ({ _tag: 'GaveUp', memory, reason: 'NoVisibleOre' }))
    expect(burnt).toEqual([])
    expect(result._tag).toBe('Stopped')
    expect((yield* runtime.observe).pose.feetPosition.x).toBeGreaterThan(32)
  }))

  it.effect('turns the pool into ten obsidian', () => Effect.gen(function* () {
    const { run, burnt } = yield* pool('deepslate', [['iron_pickaxe', 1], ['diamond_pickaxe', 1], ['water_bucket', 1], ['cobblestone', 64]])
    const result = yield* run('obsidian', (_x, tick) => tick > 9000)
    expect(burnt).toEqual([])
    expect(result).toMatchObject({ _tag: 'Finished' })
  }))
})
