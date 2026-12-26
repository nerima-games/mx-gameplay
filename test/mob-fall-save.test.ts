import { expect, it } from '@effect/vitest'
import { Effect, Result } from 'effect'
import { BlockAxis, ChunkAxis, EntityHealthPoints, EntitySerial, PositionAxis, SimulationTick, blockPosition, chunkCoord, position } from '@nerima-games/mc-kernel'
import { EntityId, EntityKind } from '@nerima-games/mc-sim'
import { openChunkWindow } from '../src/domain/chunk-window'
import { hasMobMovementCandidates, hostileMobSnapshot, planMobMovementRoster, type MobBehaviour } from '../src/domain/entities/mob-frame'
import { initialMobMovementState, mobMovementWorldFromChunkWindow } from '../src/domain/entities/mob-movement-world'
import { makeGeneratedWorld } from '../src/domain/in-memory-world'
import { makeChunkStoreDouble, STONE, world } from './support/chunk-store-double'

it.effect('continues a villager fall after saving and restoring through the generated world', () =>
  Effect.gen(function* () {
    const feet = position(PositionAxis(2.5), PositionAxis(68), PositionAxis(2.5))
    const id = EntityId('villager-0')
    const kind = EntityKind('villager')
    const movement = initialMobMovementState(id, kind, feet, feet)
    if (movement === undefined) throw new Error('invalid movement fixture')
    const store = yield* makeChunkStoreDouble(world([[blockPosition(BlockAxis(2), BlockAxis(63), BlockAxis(2)), STONE]]), ['0,0'])
    const window = yield* openChunkWindow(store.api, [chunkCoord(ChunkAxis(0), ChunkAxis(0))])
    const port = mobMovementWorldFromChunkWindow(window)
    const observation = { target: EntityId('test:player'), looking: new Set<EntityId>(), visible: new Set<EntityId>() }
    const firstWorld = yield* makeGeneratedWorld<MobBehaviour>({ dimension: 'overworld', spawnX: 0.5, spawnZ: 0.5 })
    yield* firstWorld.entities.restore({ entities: [{ id, kind, feetPosition: feet, healthPoints: EntityHealthPoints(20), behaviour: hostileMobSnapshot(undefined, { movement }) }], nextSerial: EntitySerial(1) })
    const before = Result.getOrThrow(planMobMovementRoster(yield* firstWorld.entities.snapshot, undefined, port, SimulationTick(1), 'overworld', observation))
    expect(before.faults).toEqual([])
    const falling = before.roster.entities[0]!
    expect(falling.feetPosition.y).toBeLessThan(feet.y)
    yield* firstWorld.entities.restore(before.roster)
    const saved = JSON.stringify(yield* firstWorld.entities.snapshot)
    const secondWorld = yield* makeGeneratedWorld<MobBehaviour>({ dimension: 'overworld', spawnX: 0.5, spawnZ: 0.5 })
    const decoded = JSON.parse(saved) as typeof before.roster
    expect(yield* secondWorld.entities.restore(decoded)).toMatchObject({ discarded: 0, reidentified: 0 })
    let restored = yield* secondWorld.entities.snapshot
    expect(restored.entities[0]?.behaviour).toEqual(decoded.entities[0]?.behaviour)
    expect(hasMobMovementCandidates(restored, 'overworld', undefined)).toBe(true)
    for (let tick = 2; tick <= 120; tick += 1) {
      const next = Result.getOrThrow(planMobMovementRoster(restored, undefined, port, SimulationTick(tick), 'overworld', observation))
      expect(next.faults).toEqual([])
      restored = next.roster
    }
    expect(restored.entities[0]?.feetPosition.y).toBeCloseTo(64)
    expect(restored.entities[0]?.feetPosition.y).toBeLessThan(falling.feetPosition.y)
  }),
)
