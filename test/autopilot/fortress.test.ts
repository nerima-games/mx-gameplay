import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, RandomSeed, StackCount, blockIdOf, blockPosition, type BlockId, type ItemType } from '@nerima-games/mc-kernel'
import { itemStack, PlayerServiceSnapshotSchema } from '@nerima-games/mc-sim'
import { Effect, Option, Result } from 'effect'
import { runProgressionBot } from '../../apps/progression-bot/main.js'
import { startAutopilot } from '../../src/autopilot/decide.js'
import { startExploration } from '../../src/autopilot/explore.js'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { GoalStageId } from '../../src/domain/goal-catalog.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_PLAYER_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { position } from '../support/coordinate-fixtures.js'
import { emptySlots } from '../support/inventory-service-double.js'

const GROUND = 34
const FLOOR = 40
const ARM = 24
const EDGE = 32

/** The corridors as world generation builds them, about 0,0 and open at their ends. */
const fortressBlocks = () => {
  const blocks = new Map<string, BlockId>()
  const rock = Option.getOrThrow(blockIdOf('netherrack')), brick = Option.getOrThrow(blockIdOf('nether_brick'))
  for (let x = -EDGE; x < EDGE; x += 1) for (let z = -EDGE; z < EDGE; z += 1) blocks.set(`${x},${GROUND},${z}`, rock)
  for (let x = -ARM; x <= ARM; x += 1) {
    for (let z = -ARM; z <= ARM; z += 1) {
      const nearest = Math.min(Math.abs(x), Math.abs(z)), along = Math.max(Math.abs(x), Math.abs(z))
      if (nearest > 2) continue
      for (const y of [FLOOR, FLOOR + 4]) blocks.set(`${x},${y},${z}`, brick)
      if (nearest === 2 && along > 2) for (const rise of [1, 2, 3]) if (rise !== 2 || along % 4 !== 0) blocks.set(`${x},${FLOOR + rise},${z}`, brick)
    }
  }
  return blocks
}

describe('taking a fortress', () => {
  it.effect('climbs it, shuts the four corridors, drops in and comes back down to the ground', () => Effect.gen(function* () {
    const slots = [...emptySlots()]
    const items: ReadonlyArray<readonly [ItemType, number]> = [['stone_sword', 1], ['stone_pickaxe', 1], ['stone_pickaxe', 1], ['cobblestone', 64]]
    items.forEach(([item, count], index) => { slots[index] = Result.getOrThrow(itemStack(item, StackCount(count))) })
    const loaded = [-2, -1, 0, 1].flatMap((cx) => [-2, -1, 0, 1].map((cz) => `${cx},${cz}`))
    const world = yield* makeInMemoryWorld<MobBehaviour>({ dimension: 'nether', world: { blocks: fortressBlocks(), loaded }, inventory: slots, spawnPose: { feetPosition: position(14.5, GROUND + 1, 8.5), yawRadians: 0, pitchRadians: 0 } })
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    const { state: { pose } } = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
    const { tick } = yield* runtime.observe
    const after = (end: string) => ({ start: GoalStageId(end), end: GoalStageId(end) })
    const memory = { ...startAutopilot(after('blaze-rods'), RandomSeed(1)), exploration: startExploration({ pose, tick }) }
    const entered = yield* runProgressionBot(runtime, stores, after('blaze-rods'), RandomSeed(1), (seen, { exploration }) =>
      exploration?.fortress?.inside === true && seen.pose.feetPosition.y === FLOOR + 1 || seen.tick > 6_000, { memory })
    expect(entered._tag).toBe('Stopped')
    const { exploration } = entered.memory
    expect(exploration?.fortress).toMatchObject({ middle: { x: 0, z: 0 }, inside: true })
    expect((yield* runtime.observe).pose.feetPosition.y).toBe(FLOOR + 1)
    for (const across of [-1, 0, 1]) {
      for (const [x, z] of [[5, across], [-5, across], [across, 5], [across, -5]] as const) {
        const cell = yield* world.chunkStore.getBlock(blockPosition(BlockAxis(x), BlockAxis(FLOOR + 2), BlockAxis(z)))
        expect(cell, `${x},${z}`).toMatchObject({ _tag: 'Block', block: Option.getOrThrow(blockIdOf('cobblestone')) })
      }
    }
    const left = yield* runProgressionBot(runtime, stores, after('ender-pearls'), RandomSeed(1), (seen, { exploration: now }) =>
      now?.fortress === undefined || seen.tick > 8_000, { memory: { ...startAutopilot(after('ender-pearls'), RandomSeed(1)), exploration: exploration! } })
    expect(left.memory.exploration?.fortress).toBeUndefined()
    const { vitals } = yield* runtime.state.survivalHunger.snapshot
    expect(vitals.healthPoints).toBe(20)
    expect((yield* runtime.observe).pose.feetPosition.y).toBe(GROUND + 1)
  }))
})
