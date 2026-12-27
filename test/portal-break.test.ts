import { describe, expect, it } from '@effect/vitest'
import { AIR_BLOCK_ID, DeltaTimeSecs, EntityId, MAX_PORTAL_HEIGHT, MAX_PORTAL_WIDTH, PortalHeight, PortalWidth, blockIdOf } from '@nerima-games/mc-kernel'
import { makeReplicatedOwnerId, makeTntService, TNT_REPLICATED_OWNER_ID, WorldCommitCoordinator } from '@nerima-games/mc-sim'
import { generatePortalLayout, resolveNetherTravel } from '@nerima-games/mc-worldgen'
import { Effect, Option, Ref } from 'effect'
import { cellKey, chunkKey, chunkOf, makeInMemoryWorld } from '../src/domain/in-memory-world.js'
import type { MobBehaviour } from '../src/domain/entities/mob-frame.js'
import { settleNetherPortals } from '../src/domain/interactions/portal-settlement.js'
import { gameplayStages, makeGameplayFrameState, requestBlockBreak } from '../src/stages/registration.js'
import { blockPosition, position } from './support/coordinate-fixtures.js'
import { runFrame } from './support/frame-runner.js'
import { makeGameplayCommitServices } from './support/transactional-stage-doubles.js'

const portal = Option.getOrThrow(blockIdOf('nether_portal'))
const obsidian = Option.getOrThrow(blockIdOf('obsidian'))

describe('portal frame removal', () => {
  it.effect('removes eight connected maximum portals after their side frames are mined', () => Effect.gen(function* () {
    const blocks = new Map<string, typeof portal>()
    const interior = []
    for (let z = 0; z < 8; z += 1) {
      for (let x = 1; x <= 21; x += 1) {
        for (let y = 64; y < 85; y += 1) {
          const cell = blockPosition(x, y, z)
          blocks.set(cellKey(cell), portal)
          interior.push(cell)
        }
        for (const y of [63, 85]) blocks.set(cellKey(blockPosition(x, y, z)), obsidian)
      }
      for (let y = 64; y < 85; y += 1) for (const x of [0, 22]) blocks.set(cellKey(blockPosition(x, y, z)), obsidian)
    }
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0', '1,0'] } })
    const state = yield* makeGameplayFrameState
    const commit = yield* makeGameplayCommitServices(world.chunkStore, world.inventory, {
      playerPose: yield* world.player.pose, dimension: yield* world.player.dimension,
    })
    const stages = gameplayStages(state, world.chunkStore, world.entities, world.inventory, world.player, world.time, undefined, {}, commit)
    for (let z = 1; z < 8; z += 1) {
      yield* requestBlockBreak(state, blockPosition(0, 74, z))
      yield* runFrame(stages)
    }
    expect(yield* Ref.get(state.operationFailures)).toEqual([])
    expect(interior).toHaveLength(8 * MAX_PORTAL_WIDTH * MAX_PORTAL_HEIGHT)
    for (const cell of interior) expect(yield* world.chunkStore.getBlock(cell)).toMatchObject({ _tag: 'Block', block: cell.z === 0 ? portal : AIR_BLOCK_ID })
    yield* requestBlockBreak(state, blockPosition(0, 74, 0))
    yield* runFrame(stages)
    expect(yield* Ref.get(state.operationFailures)).toEqual([])
    for (const cell of interior) expect(yield* world.chunkStore.getBlock(cell)).toMatchObject({ _tag: 'Block', block: AIR_BLOCK_ID })
  }))

  it.effect('keeps an intact z-axis portal when an adjacent block changes', () => Effect.gen(function* () {
    const layout = generatePortalLayout(blockPosition(8, 64, 5), 'z', PortalWidth(2), PortalHeight(3))
    const blocks = new Map<string, typeof portal>()
    for (const cell of layout.frame) blocks.set(cellKey(cell), obsidian)
    for (const cell of layout.interior) blocks.set(cellKey(cell), portal)
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] } })
    const state = yield* makeGameplayFrameState
    const commit = yield* makeGameplayCommitServices(world.chunkStore, world.inventory, {
      playerPose: yield* world.player.pose, dimension: yield* world.player.dimension,
    })
    yield* settleNetherPortals(commit.coordinator, commit.playerStorageOwnerId, state.portalCandidates, 'overworld', [blockPosition(9, 65, 5)])
    for (const cell of layout.interior) expect(yield* world.chunkStore.getBlock(cell)).toMatchObject({ _tag: 'Block', block: portal })
  }))

  it.effect('removes a generated maximum-size portal after an interior block is destroyed', () => Effect.gen(function* () {
    const layout = generatePortalLayout(blockPosition(8, 64, 1), 'z', PortalWidth(MAX_PORTAL_WIDTH), PortalHeight(MAX_PORTAL_HEIGHT))
    const origin = blockPosition(8, 64, 1)
    const blocks = new Map<string, typeof portal>()
    for (const cell of layout.frame) blocks.set(cellKey(cell), obsidian)
    for (const cell of layout.interior) if (cellKey(cell) !== cellKey(origin)) blocks.set(cellKey(cell), portal)
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0', '0,1'] } })
    const state = yield* makeGameplayFrameState
    const commit = yield* makeGameplayCommitServices(world.chunkStore, world.inventory, {
      playerPose: yield* world.player.pose, dimension: yield* world.player.dimension,
    })
    yield* settleNetherPortals(commit.coordinator, commit.playerStorageOwnerId, state.portalCandidates, 'overworld', [origin])
    expect(layout.interior).toHaveLength(MAX_PORTAL_WIDTH * MAX_PORTAL_HEIGHT)
    for (const cell of layout.interior) expect(yield* world.chunkStore.getBlock(cell)).toMatchObject({ _tag: 'Block', block: AIR_BLOCK_ID })
    for (const cell of layout.frame) expect(yield* world.chunkStore.getBlock(cell)).toMatchObject({ _tag: 'Block', block: obsidian })
  }))

  for (const axis of ['x', 'z'] as const) {
    it.effect(`removes the complete portal when the ${axis} frame is mined`, () => Effect.gen(function* () {
      const at = (horizontal: number, y: number) => axis === 'x'
        ? blockPosition(8 + horizontal, y, 8)
        : blockPosition(8, y, 8 + horizontal)
      const blocks = new Map<string, typeof portal>()
      const interior = []
      for (let horizontal = 0; horizontal < 2; horizontal += 1) {
        for (let y = 64; y < 67; y += 1) {
          const cell = at(horizontal, y)
          blocks.set(cellKey(cell), portal)
          interior.push(cell)
        }
        blocks.set(cellKey(at(horizontal, 63)), obsidian)
        blocks.set(cellKey(at(horizontal, 67)), obsidian)
      }
      for (let y = 64; y < 67; y += 1) {
        blocks.set(cellKey(at(-1, y)), obsidian)
        blocks.set(cellKey(at(2, y)), obsidian)
      }
      const frame = at(-1, 65)
      const world = yield* makeInMemoryWorld<MobBehaviour>({
        world: { blocks, loaded: [chunkKey(chunkOf(frame))] },
        spawnPose: { feetPosition: position(4, 64, 4), yawRadians: 0, pitchRadians: 0 },
      })
      const state = yield* makeGameplayFrameState
      const commit = yield* makeGameplayCommitServices(world.chunkStore, world.inventory, {
        playerPose: yield* world.player.pose,
        dimension: yield* world.player.dimension,
      })
      const stages = gameplayStages(state, world.chunkStore, world.entities, world.inventory, world.player, world.time, undefined, {}, commit)
      yield* Ref.set(state.portalCandidates, new Map([['overworld', [at(0, 64)]]]))
      yield* requestBlockBreak(state, frame)
      yield* runFrame(stages)
      expect(yield* world.chunkStore.getBlock(frame)).toMatchObject({ _tag: 'Block', block: AIR_BLOCK_ID })
      for (const cell of interior) {
        expect(yield* world.chunkStore.getBlock(cell)).toMatchObject({ _tag: 'Block', block: AIR_BLOCK_ID })
      }
      expect((yield* Ref.get(state.portalCandidates)).get('overworld')).toEqual([])
    }))
  }

  it.effect('removes the largest portal in one frame', () => Effect.gen(function* () {
    const blocks = new Map<string, typeof portal>()
    const interior = []
    for (let x = 1; x <= 21; x += 1) {
      for (let y = 64; y < 85; y += 1) {
        const cell = blockPosition(x, y, 8)
        blocks.set(cellKey(cell), portal)
        interior.push(cell)
      }
      blocks.set(cellKey(blockPosition(x, 63, 8)), obsidian)
      blocks.set(cellKey(blockPosition(x, 85, 8)), obsidian)
    }
    for (let y = 64; y < 85; y += 1) {
      blocks.set(cellKey(blockPosition(0, y, 8)), obsidian)
      blocks.set(cellKey(blockPosition(22, y, 8)), obsidian)
    }
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks, loaded: ['0,0', '1,0'] },
      spawnPose: { feetPosition: position(4, 64, 4), yawRadians: 0, pitchRadians: 0 },
    })
    const state = yield* makeGameplayFrameState
    const commit = yield* makeGameplayCommitServices(world.chunkStore, world.inventory, {
      playerPose: yield* world.player.pose, dimension: yield* world.player.dimension,
    })
    const stages = gameplayStages(state, world.chunkStore, world.entities, world.inventory, world.player, world.time, undefined, {}, commit)
    yield* requestBlockBreak(state, blockPosition(1, 63, 8))
    yield* runFrame(stages)
    for (const cell of interior) expect(yield* world.chunkStore.getBlock(cell)).toMatchObject({ _tag: 'Block', block: AIR_BLOCK_ID })
  }))

  it.effect('removes two maximum portals when their shared frame is mined', () => Effect.gen(function* () {
    const blocks = new Map<string, typeof portal>()
    const interior = []
    for (const start of [1, 23]) {
      for (let x = start; x < start + 21; x += 1) {
        for (let y = 64; y < 85; y += 1) {
          const cell = blockPosition(x, y, 8)
          blocks.set(cellKey(cell), portal)
          interior.push(cell)
        }
        for (const y of [63, 85]) blocks.set(cellKey(blockPosition(x, y, 8)), obsidian)
      }
      for (const x of [start - 1, start + 21]) for (let y = 64; y < 85; y += 1) blocks.set(cellKey(blockPosition(x, y, 8)), obsidian)
    }
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks, loaded: ['0,0', '1,0', '2,0'] },
      spawnPose: { feetPosition: position(4, 64, 4), yawRadians: 0, pitchRadians: 0 },
    })
    const state = yield* makeGameplayFrameState
    const commit = yield* makeGameplayCommitServices(world.chunkStore, world.inventory, {
      playerPose: yield* world.player.pose, dimension: yield* world.player.dimension,
    })
    const stages = gameplayStages(state, world.chunkStore, world.entities, world.inventory, world.player, world.time, undefined, {}, commit)
    yield* requestBlockBreak(state, blockPosition(22, 74, 8))
    yield* runFrame(stages)
    expect(yield* world.chunkStore.getBlock(blockPosition(22, 74, 8))).toMatchObject({ _tag: 'Block', block: AIR_BLOCK_ID })
    for (const cell of interior) expect(yield* world.chunkStore.getBlock(cell)).toMatchObject({ _tag: 'Block', block: AIR_BLOCK_ID })
  }))

  it.effect('removes the loaded side when its floor is mined beside an unloaded chunk', () => Effect.gen(function* () {
    const blocks = new Map<string, typeof portal>()
    for (const x of [15, 16]) {
      for (let y = 64; y < 67; y += 1) blocks.set(cellKey(blockPosition(x, y, 8)), portal)
      for (const y of [63, 67]) blocks.set(cellKey(blockPosition(x, y, 8)), obsidian)
    }
    for (let y = 64; y < 67; y += 1) blocks.set(cellKey(blockPosition(14, y, 8)), obsidian)
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks, loaded: ['0,0'] },
      spawnPose: { feetPosition: position(4, 64, 4), yawRadians: 0, pitchRadians: 0 },
    })
    const state = yield* makeGameplayFrameState
    const commit = yield* makeGameplayCommitServices(world.chunkStore, world.inventory, {
      playerPose: yield* world.player.pose, dimension: yield* world.player.dimension,
    })
    const stages = gameplayStages(state, world.chunkStore, world.entities, world.inventory, world.player, world.time, undefined, {}, commit)
    yield* requestBlockBreak(state, blockPosition(15, 63, 8))
    yield* runFrame(stages)
    for (let y = 64; y < 67; y += 1) expect(yield* world.chunkStore.getBlock(blockPosition(15, y, 8))).toMatchObject({ _tag: 'Block', block: AIR_BLOCK_ID })
    expect((yield* Ref.get(state.operationFailures))).toEqual([])
  }))

  it.effect('forgets a removed portal candidate so the next travel creates a replacement', () => Effect.gen(function* () {
    const blocks = new Map<string, typeof portal>()
    for (const x of [8, 9]) {
      for (let y = 64; y < 67; y += 1) blocks.set(cellKey(blockPosition(x, y, 8)), portal)
      for (const y of [63, 67]) blocks.set(cellKey(blockPosition(x, y, 8)), obsidian)
    }
    for (const x of [7, 10]) for (let y = 64; y < 67; y += 1) blocks.set(cellKey(blockPosition(x, y, 8)), obsidian)
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] } })
    const state = yield* makeGameplayFrameState
    const commit = yield* makeGameplayCommitServices(world.chunkStore, world.inventory, {
      playerPose: yield* world.player.pose, dimension: yield* world.player.dimension,
    })
    const stages = gameplayStages(state, world.chunkStore, world.entities, world.inventory, world.player, world.time, undefined, {}, commit)
    yield* Ref.set(state.portalCandidates, new Map([['overworld', [blockPosition(8, 64, 8)]]]))
    yield* requestBlockBreak(state, blockPosition(7, 65, 8))
    yield* runFrame(stages)
    const candidates = (yield* Ref.get(state.portalCandidates)).get('overworld') ?? []
    expect(candidates).toEqual([])
    expect(Option.isSome(resolveNetherTravel('nether', blockPosition(1, 64, 1), candidates).portalToCreate)).toBe(true)
  }))

  it.effect('forgets a directly destroyed candidate when observation fails', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: new Map(), loaded: ['0,0'] } })
    const state = yield* makeGameplayFrameState
    const commit = yield* makeGameplayCommitServices(world.chunkStore, world.inventory, {
      playerPose: yield* world.player.pose, dimension: yield* world.player.dimension,
    })
    const origin = blockPosition(8, 64, 8)
    yield* Ref.set(state.portalCandidates, new Map([['overworld', [origin]]]))
    const result = yield* Effect.result(settleNetherPortals(commit.coordinator, makeReplicatedOwnerId('test:missing-owner'), state.portalCandidates, 'overworld', [origin]))
    expect(result._tag).toBe('Failure')
    expect((yield* Ref.get(state.portalCandidates)).get('overworld')).toEqual([])
  }))

  it.effect('keeps a portal with an unloaded neighboring column when nearby dirt is mined', () => Effect.gen(function* () {
    const dirt = Option.getOrThrow(blockIdOf('dirt'))
    const blocks = new Map<string, typeof portal>()
    for (const x of [15, 16]) {
      for (let y = 64; y < 67; y += 1) blocks.set(cellKey(blockPosition(x, y, 8)), portal)
      for (const y of [63, 67]) blocks.set(cellKey(blockPosition(x, y, 8)), obsidian)
    }
    for (let y = 64; y < 67; y += 1) blocks.set(cellKey(blockPosition(14, y, 8)), obsidian)
    blocks.set(cellKey(blockPosition(15, 65, 7)), dirt)
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] } })
    const state = yield* makeGameplayFrameState
    const commit = yield* makeGameplayCommitServices(world.chunkStore, world.inventory, {
      playerPose: yield* world.player.pose, dimension: yield* world.player.dimension,
    })
    const stages = gameplayStages(state, world.chunkStore, world.entities, world.inventory, world.player, world.time, undefined, {}, commit)
    yield* requestBlockBreak(state, blockPosition(15, 65, 7))
    yield* runFrame(stages)
    for (let y = 64; y < 67; y += 1) expect(yield* world.chunkStore.getBlock(blockPosition(15, y, 8))).toMatchObject({ _tag: 'Block', block: portal })
  }))

  it.effect('keeps a separate cornerless portal when the neighboring frame is mined', () => Effect.gen(function* () {
    const blocks = new Map<string, typeof portal>()
    const intact = []
    for (const start of [3, 7]) {
      for (const x of [start, start + 1]) {
        for (let y = 64; y < 67; y += 1) {
          const cell = blockPosition(x, y, 8)
          blocks.set(cellKey(cell), portal)
          if (start === 7) intact.push(cell)
        }
        for (const y of [63, 67]) blocks.set(cellKey(blockPosition(x, y, 8)), obsidian)
      }
      for (const x of [start - 1, start + 2]) for (let y = 64; y < 67; y += 1) blocks.set(cellKey(blockPosition(x, y, 8)), obsidian)
    }
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] } })
    const state = yield* makeGameplayFrameState
    const commit = yield* makeGameplayCommitServices(world.chunkStore, world.inventory, {
      playerPose: yield* world.player.pose, dimension: yield* world.player.dimension,
    })
    const stages = gameplayStages(state, world.chunkStore, world.entities, world.inventory, world.player, world.time, undefined, {}, commit)
    yield* requestBlockBreak(state, blockPosition(2, 65, 8))
    yield* runFrame(stages)
    for (const cell of intact) expect(yield* world.chunkStore.getBlock(cell)).toMatchObject({ _tag: 'Block', block: portal })
    expect(yield* world.chunkStore.getBlock(blockPosition(3, 65, 8))).toMatchObject({ _tag: 'Block', block: AIR_BLOCK_ID })
  }))

  for (const dimension of ['overworld', 'nether'] as const) {
    it.effect(`removes the portal after TNT in ${dimension}`, () => Effect.gen(function* () {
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
      const target = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] } })
      const overworld = dimension === 'overworld' ? target : yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: new Map(), loaded: ['0,0'] } })
      const state = yield* makeGameplayFrameState
      const commit = yield* makeGameplayCommitServices(overworld.chunkStore, overworld.inventory, {
        playerPose: yield* overworld.player.pose,
        dimension: 'overworld',
        tnt: { tnts: [{ id: EntityId('test:portal-tnt'), dimension, center: { x: 8, y: 64, z: 10 }, state: { kind: 'primed', remainingFuseSecs: 0 } }] },
      }, (asked) => asked === dimension ? target.chunkStore : overworld.chunkStore)
      const tntService = yield* makeTntService(TNT_REPLICATED_OWNER_ID).pipe(Effect.provideService(WorldCommitCoordinator, commit.coordinator))
      const stages = gameplayStages(state, overworld.chunkStore, overworld.entities, overworld.inventory, overworld.player, overworld.time, undefined, {}, { ...commit, tntService })
      yield* runFrame(stages, DeltaTimeSecs(0.05))
      const readings = yield* Effect.forEach(interior, (cell) => target.chunkStore.getBlock(cell))
      expect(readings.some((reading) => reading._tag === 'Block' && reading.block === AIR_BLOCK_ID)).toBe(true)
      for (const cell of interior) expect(yield* target.chunkStore.getBlock(cell)).toMatchObject({ _tag: 'Block', block: AIR_BLOCK_ID })
    }))
  }
})
