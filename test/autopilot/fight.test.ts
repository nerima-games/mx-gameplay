import { describe, expect, it } from '@effect/vitest'
import { EntityHealthPoints, RandomSeed, StackCount, blockIdOf, type BlockId, type ItemType } from '@nerima-games/mc-kernel'
import { EntityKind, itemStack } from '@nerima-games/mc-sim'
import { Effect, Option, Result } from 'effect'
import { runProgressionBot } from '../../apps/progression-bot/main.js'
import { startAutopilot } from '../../src/autopilot/decide.js'
import { startExploration } from '../../src/autopilot/explore.js'
import { hostileMobSnapshot, STEADY_ENDERMAN, type MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { DroppedItemOwnerSnapshotSchema } from '../../src/domain/entities/dropped-item.js'
import { GoalStageId } from '../../src/domain/goal-catalog.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_DROPPED_ITEMS_OWNER_ID, GAMEPLAY_ENTITIES_OWNER_ID, GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID, GameplayEntityRosterSchema } from '../../src/stages/gameplay-owner-registrations.js'
import { PlayerServiceSnapshotSchema, PlayerStorageSnapshotSchema } from '@nerima-games/mc-sim'
import { position } from '../support/coordinate-fixtures.js'
import { emptySlots } from '../support/inventory-service-double.js'

const pearls = { start: GoalStageId('ender-pearls'), end: GoalStageId('ender-pearls') }

describe('fighting an enderman', () => {
  const fight = (seed: number) => Effect.gen(function* () {
    const blocks = new Map<string, BlockId>()
    const floor = Option.getOrThrow(blockIdOf('netherrack'))
    for (let x = -16; x < 16; x += 1) for (let z = -16; z < 16; z += 1) blocks.set(`${x},63,${z}`, floor)
    const slots = [...emptySlots()]
    const items: ReadonlyArray<readonly [ItemType, number]> = [['stone_sword', 1], ['stone_sword', 1]]
    items.forEach(([item, count], index) => { slots[index] = Result.getOrThrow(itemStack(item, StackCount(count))) })
    const world = yield* makeInMemoryWorld<MobBehaviour>({ dimension: 'nether', world: { blocks, loaded: ['0,0', '-1,0', '0,-1', '-1,-1'] }, inventory: slots, spawnPose: { feetPosition: position(0.5, 64, 6.5), yawRadians: 0, pitchRadians: 0 } })
    const enderman = yield* world.entities.spawn({ kind: EntityKind('enderman'), feetPosition: position(0.5, 64, -2.5), healthPoints: EntityHealthPoints(40), behaviour: hostileMobSnapshot(STEADY_ENDERMAN) })
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(seed), stores)
    const start = { pose: (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)).state.pose, tick: (yield* runtime.observe).tick }
    let last: Readonly<{ x: number; z: number }> | undefined
    let nearest = Number.POSITIVE_INFINITY
    let health = 20
    yield* runProgressionBot(runtime, stores, pearls, RandomSeed(seed), (seen) => {
      health = Math.min(health, seen.vitals.healthPoints)
      const alive = [...seen.entities, ...(seen.distant?.entities ?? [])].find((entity) => entity.id === enderman.id)
      if (alive !== undefined) last = alive.position
      else if (last !== undefined) nearest = Math.min(nearest, Math.hypot(last.x - seen.pose.feetPosition.x, last.z - seen.pose.feetPosition.z))
      return nearest < 1 || seen.tick > 1500
    }, { memory: { ...startAutopilot(pearls, RandomSeed(seed)), exploration: startExploration(start) } })
    expect((yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)).state.entities.some((entity) => entity.id === enderman.id)).toBe(false)
    expect(health).toBe(20)
    expect(nearest).toBeLessThan(1)
    expect((yield* runtime.coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema)).state.items).toEqual([])
    const { slots: held } = (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state.inventory
    return held.reduce((sum, slot) => sum + (slot?.item === 'ender_pearl' ? slot.count : 0), 0)
  })

  // The drop is a matter of luck, so several are fought for one that leaves a pearl to pick up.
  it.effect('kills one on flat ground unhurt, goes to where it fell and picks up what it left', () => Effect.gen(function* () {
    const picked = yield* Effect.forEach([1, 2, 3, 4, 5, 6], fight)
    expect(picked.reduce((sum, found) => sum + found, 0)).toBeGreaterThan(0)
  }))
})
