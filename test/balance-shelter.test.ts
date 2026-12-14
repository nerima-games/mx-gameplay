import { expect, it } from '@effect/vitest'
import { Effect, Option, Ref } from 'effect'
import { EntityHealthPoints, PositionAxis, RandomSeed, blockIdOf, position } from '@nerima-games/mc-kernel'
import { makeInMemoryWorld } from '../src/domain/in-memory-world.js'
import { hostileMobSnapshot, type MobBehaviour } from '../src/domain/entities/mob-frame.js'
import { ZOMBIE_KIND } from '../src/domain/mob/hostile-combat.js'
import { GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema } from '../src/stages/gameplay-owner-registrations.js'
import { makeHeadlessRuntime } from '../src/headless/runtime.js'
import { constructShelter } from '../scripts/balance/shelter.js'

it.effect('builds a closed shelter by mining and placing owned blocks', () => Effect.gen(function* () {
  const dirt = Option.getOrThrow(blockIdOf('dirt'))
  const blocks = new Map<string, typeof dirt>()
  for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) for (let y = 59; y <= 63; y += 1) blocks.set(`${x},${y},${z}`, dirt)
  const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, spawnPose: { feetPosition: position(PositionAxis(8.5), PositionAxis(64), PositionAxis(8.5)), yawRadians: 0, pitchRadians: 0 } })
  const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
  const result = yield* constructShelter(runtime, world.chunkStore)
  expect(result.status, result.reason).toBe('closed')
  expect(result.operations.some((entry) => entry.intent === 'mine')).toBe(true)
  expect(result.operations.some((entry) => entry.intent === 'place')).toBe(true)
}))

it.effect('keeps a pursuing zombie outside the constructed shelter', () => Effect.gen(function* () {
  const dirt = Option.getOrThrow(blockIdOf('dirt'))
  const blocks = new Map<string, typeof dirt>()
  for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) for (let y = 59; y <= 63; y += 1) blocks.set(`${x},${y},${z}`, dirt)
  const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, spawnPose: { feetPosition: position(PositionAxis(8.5), PositionAxis(64), PositionAxis(8.5)), yawRadians: 0, pitchRadians: 0 } })
  const zombie = yield* world.entities.spawn({ kind: ZOMBIE_KIND, feetPosition: position(PositionAxis(8.5), PositionAxis(64), PositionAxis(14.5)), healthPoints: EntityHealthPoints(20), behaviour: hostileMobSnapshot(undefined) })
  const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
  const result = yield* constructShelter(runtime, world.chunkStore)
  expect(result.status, result.reason).toBe('closed')
  for (let tick = 0; tick < 100; tick += 1) yield* runtime.tick({ movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false })
  const roster = yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
  const positionAfter = roster.state.entities.find((entity) => entity.id === zombie.id)?.feetPosition
  expect(positionAfter).toBeDefined()
  expect(positionAfter!.z).toBeLessThan(14.5)
  if (result.status !== 'closed') return
  const { x, y, z } = result.position
  expect(positionAfter!.x >= x && positionAfter!.x < x + 1 && positionAfter!.y >= y && positionAfter!.y < y + 2 && positionAfter!.z >= z && positionAfter!.z < z + 1).toBe(false)
  expect(yield* Ref.get(runtime.state.playerDamages)).toEqual([])
}))
