import { describe, expect, it } from '@effect/vitest'
import { AIR_BLOCK_ID, DeltaTimeSecs, EntityId, EntityKind, StackCount, blockIdOf, itemStack } from '@nerima-games/mc-kernel'
import { DomainEventBus, makeProjectileService, WorldCommitCoordinator } from '@nerima-games/mc-sim'
import { Effect, Option, Ref, Result, Stream } from 'effect'
import { cellKey, makeInMemoryWorld } from '../src/domain/in-memory-world.js'
import type { MobBehaviour } from '../src/domain/entities/mob-frame.js'
import { GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema } from '../src/stages/gameplay-owner-registrations.js'
import { gameplayStages, makeGameplayFrameState, requestItemUse } from '../src/stages/registration.js'
import { blockPosition, position } from './support/coordinate-fixtures.js'
import { runFrame } from './support/frame-runner.js'
import { emptySlots } from './support/inventory-service-double.js'
import { makeGameplayCommitServices } from './support/transactional-stage-doubles.js'

const portal = Option.getOrThrow(blockIdOf('nether_portal'))
const obsidian = Option.getOrThrow(blockIdOf('obsidian'))

describe('ghast impact on a portal', () => {
  for (const hitY of [64, 66]) it.effect(`clears the portal after an impact at y=${hitY} and allows it to be lit again`, () => Effect.gen(function* () {
    const blocks = new Map<string, typeof portal>()
    const interior = []
    for (const x of [8, 9]) {
      for (let y = 64; y < 67; y += 1) {
        const cell = blockPosition(x, y, 8)
        blocks.set(cellKey(cell), portal)
        interior.push(cell)
      }
      for (const y of [63, 67]) blocks.set(cellKey(blockPosition(x, y, 8)), obsidian)
    }
    for (const x of [7, 10]) for (let y = 64; y < 67; y += 1) blocks.set(cellKey(blockPosition(x, y, 8)), obsidian)
    const slots = [...emptySlots()]
    slots[0] = Result.getOrThrow(itemStack('flint_and_steel', StackCount(1)))
    const loaded = [-2, -1, 0, 1, 2].flatMap((x) => [-2, -1, 0, 1, 2].map((z) => `${x},${z}`))
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks, loaded }, inventory: slots,
      spawnPose: { feetPosition: position(3, 64, 3), yawRadians: 0, pitchRadians: 0 },
    })
    const state = yield* makeGameplayFrameState
    yield* Ref.set(state.portalCandidates, new Map([
      ['overworld', [blockPosition(8, hitY, 8)]],
      ['nether', [blockPosition(1, 64, 1)]],
    ]))
    const commit = yield* makeGameplayCommitServices(world.chunkStore, world.inventory, {
      playerPose: yield* world.player.pose, dimension: yield* world.player.dimension,
    })
    const roster = yield* commit.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
    yield* commit.coordinator.commit({
      expectedRevision: roster.revision, expectedDimensions: [], changes: [{ ownerId: GAMEPLAY_ENTITIES_OWNER_ID, state: {
        ...roster.state,
        pendingMobProjectileImpacts: [{
          id: 'mx-gameplay:mob:ghast-fireball:test:1', source: EntityId('test:ghast'), kind: EntityKind('ghast'),
          hit: { kind: 'entity', entityId: EntityId('mx-gameplay:player-avatar'), point: { dimension: 'overworld', x: 8, y: hitY, z: 8 } },
        }],
      } }],
    })
    const projectileService = yield* makeProjectileService().pipe(
      Effect.provideService(WorldCommitCoordinator, commit.coordinator),
      Effect.provideService(DomainEventBus, { publish: () => Effect.void, events: Stream.empty }),
    )
    const stages = gameplayStages(state, world.chunkStore, world.entities, world.inventory, world.player, world.time, undefined, {}, { ...commit, projectileService })
    yield* runFrame(stages, DeltaTimeSecs(0.05))
    expect(yield* world.chunkStore.getBlock(blockPosition(8, hitY, 8))).toMatchObject({ _tag: 'Block', block: AIR_BLOCK_ID })
    for (const cell of interior) expect(yield* world.chunkStore.getBlock(cell)).toMatchObject({ _tag: 'Block', block: AIR_BLOCK_ID })
    for (const x of [8, 9]) for (const y of [63, 67]) expect(yield* world.chunkStore.getBlock(blockPosition(x, y, 8))).toMatchObject({ _tag: 'Block', block: obsidian })
    for (const x of [7, 10]) for (let y = 64; y < 67; y += 1) expect(yield* world.chunkStore.getBlock(blockPosition(x, y, 8))).toMatchObject({ _tag: 'Block', block: obsidian })
    expect((yield* Ref.get(state.portalCandidates)).get('overworld')).toEqual([])
    expect((yield* Ref.get(state.portalCandidates)).get('nether')).toEqual([blockPosition(1, 64, 1)])
    yield* requestItemUse(state, 'relight', blockPosition(8, 64, 8), 'flint_and_steel')
    yield* runFrame(stages, DeltaTimeSecs(0.05))
    for (const cell of interior) expect(yield* world.chunkStore.getBlock(cell)).toMatchObject({ _tag: 'Block', block: portal })
  }))

  it.effect('keeps a cornerless portal when a nearby explosion misses it', () => Effect.gen(function* () {
    const blocks = new Map<string, typeof portal>()
    const interior = []
    for (const x of [8, 9]) {
      for (let y = 64; y < 67; y += 1) {
        const cell = blockPosition(x, y, 8)
        blocks.set(cellKey(cell), portal)
        interior.push(cell)
      }
      for (const y of [63, 67]) blocks.set(cellKey(blockPosition(x, y, 8)), obsidian)
    }
    for (const x of [7, 10]) for (let y = 64; y < 67; y += 1) blocks.set(cellKey(blockPosition(x, y, 8)), obsidian)
    blocks.set(cellKey(blockPosition(5, 64, 8)), Option.getOrThrow(blockIdOf('dirt')))
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks, loaded: ['0,0'] },
      spawnPose: { feetPosition: position(3, 64, 3), yawRadians: 0, pitchRadians: 0 },
    })
    const state = yield* makeGameplayFrameState
    const commit = yield* makeGameplayCommitServices(world.chunkStore, world.inventory, {
      playerPose: yield* world.player.pose, dimension: yield* world.player.dimension,
    })
    const roster = yield* commit.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
    yield* commit.coordinator.commit({ expectedRevision: roster.revision, expectedDimensions: [], changes: [{ ownerId: GAMEPLAY_ENTITIES_OWNER_ID, state: {
      ...roster.state,
      pendingMobProjectileImpacts: [{
        id: 'mx-gameplay:mob:ghast-fireball:test:miss', source: EntityId('test:ghast'), kind: EntityKind('ghast'),
        hit: { kind: 'entity', entityId: EntityId('mx-gameplay:player-avatar'), point: { dimension: 'overworld', x: 5, y: 64, z: 8 } },
      }],
    } }] })
    const projectileService = yield* makeProjectileService().pipe(
      Effect.provideService(WorldCommitCoordinator, commit.coordinator),
      Effect.provideService(DomainEventBus, { publish: () => Effect.void, events: Stream.empty }),
    )
    const stages = gameplayStages(state, world.chunkStore, world.entities, world.inventory, world.player, world.time, undefined, {}, { ...commit, projectileService })
    yield* runFrame(stages, DeltaTimeSecs(0.05))
    expect(yield* world.chunkStore.getBlock(blockPosition(5, 64, 8))).toMatchObject({ _tag: 'Block', block: AIR_BLOCK_ID })
    for (const cell of interior) expect(yield* world.chunkStore.getBlock(cell)).toMatchObject({ _tag: 'Block', block: portal })
  }))
})
