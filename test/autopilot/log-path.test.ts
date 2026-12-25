import { describe, expect, it } from '@effect/vitest'
import { EntityId, RandomSeed, SimulationTick, blockIdOf } from '@nerima-games/mc-kernel'
import { PlayerStorageSnapshotSchema } from '@nerima-games/mc-sim'
import { Effect, Option } from 'effect'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { DroppedItemOwnerSnapshotSchema } from '../../src/domain/entities/dropped-item.js'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_DROPPED_ITEMS_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { requestDroppedItemPickup } from '../../src/stages/registration-core.js'
import { position } from '../support/coordinate-fixtures.js'

describe('log acquisition path', () => {
  it.effect('observes mining and explicit pickup without grants or teleportation', () => Effect.gen(function* () {
    const log = Option.getOrThrow(blockIdOf('oak_log'))
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks: new Map([['2,65,2', log], ['2,65,1', log], ['2,65,0', log], ['2,64,2', stone], ['2,64,1', stone], ['2,64,0', stone], ['2,63,4', stone]]), loaded: ['0,0'] },
      spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 },
    })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    const input = { movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false, mine: true }
    for (let tick = 0; tick < 360; tick += 1) yield* runtime.tick(input)
    const before = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    const drops = yield* runtime.coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema)
    for (const { feetPosition } of drops.state.items) {
      yield* requestDroppedItemPickup(runtime.state, { actor: EntityId('autopilot'), tick: SimulationTick(360), position: feetPosition })
    }
    yield* runtime.tick({ ...input, mine: false })
    const after = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    const left = yield* runtime.coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema)
    expect(before.state.inventory.slots.every((slot) => slot === undefined)).toBe(true)
    expect(drops.state.items.reduce((sum, { behaviour }) => sum + (behaviour.item === 'oak_log' ? behaviour.count : 0), 0)).toBe(3)
    expect(after.state.inventory.slots.filter((slot) => slot?.item === 'oak_log').reduce((sum, slot) => sum + (slot?.count ?? 0), 0)).toBe(3)
    expect(left.state.items).toHaveLength(0)
  }))
})
