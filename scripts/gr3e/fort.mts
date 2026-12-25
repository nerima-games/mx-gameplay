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
import { position } from '../../test/support/coordinate-fixtures.js'
import { emptySlots } from '../../test/support/inventory-service-double.js'

import { decideAutopilot } from '../../src/autopilot/decide.js'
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

await Effect.runPromise(Effect.gen(function* () {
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

    let shown = ''
    let count = 0
    const result = yield* runProgressionBot(runtime, stores, after('blaze-rods'), RandomSeed(1), (seen, { exploration }) => {
      const { x, y, z } = seen.pose.feetPosition
      const last = exploration?.last
      const line = JSON.stringify([last?.key, last?.intent._tag, (last?.intent as any)?.target ?? (last?.intent as any)?.destination, exploration?.fortress])
      if (line !== shown && count < 400) { console.log(seen.tick, x.toFixed(2), y.toFixed(2), z.toFixed(2), 'hp', seen.vitals.healthPoints, line.replaceAll('"', '')); count += 1 }
      shown = line
      return exploration?.fortress?.inside === true && y === FLOOR + 1 || seen.tick > Number(process.argv[2] ?? 2500)
    }, { memory })
    console.log(result._tag, JSON.stringify(result.lastOutcome), JSON.stringify(result.memory.exploration?.banned))
}))
