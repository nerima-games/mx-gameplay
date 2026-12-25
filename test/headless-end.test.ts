import { BlockAxis, RandomSeed, StackCount, blockIdOf, blockPosition, chunkCoordOfBlock, type BlockId } from '@nerima-games/mc-kernel'
import { describe, expect, it } from '@effect/vitest'
import { Effect, Option, Ref, Result } from 'effect'
import { itemStack, PlayerServiceSnapshotSchema } from '@nerima-games/mc-sim'
import { END_PORTAL_BLOCK, END_PORTAL_FRAME_OFFSETS, NoiseSeed, endPortalCenterForStronghold, generatedDimensionChunkSource, nearestStrongholdSite } from '@nerima-games/mc-worldgen'
import { GAMEPLAY_DROPPED_ITEMS_OWNER_ID, GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../src/stages/gameplay-owner-registrations.js'
import { DroppedItemOwnerSnapshotSchema } from '../src/domain/entities/dropped-item.js'
import { PlayerStorageSnapshotSchema } from '@nerima-games/mc-sim'
import { position } from './support/coordinate-fixtures.js'
import { emptySlots } from './support/inventory-service-double.js'
import { makeGeneratedWorld, makeInMemoryWorld } from '../src/domain/in-memory-world.js'
import type { MobBehaviour } from '../src/domain/entities/mob-frame.js'
import { makeHeadlessRuntime } from '../src/headless/runtime.js'
import { EYE_LEVEL_OFFSET } from '../src/domain/in-memory-player.js'
import { END_ARRIVAL_ORIGIN } from '../src/domain/end-portal-travel.js'
import * as chunkWindow from '../src/domain/chunk-window.js'
import * as worldgen from '@nerima-games/mc-worldgen'
import { runtimeBlockStateWorld } from '../src/headless/world.js'
import { observeBlockState, observeEndPortalEyes } from '../src/domain/interactions/block-state-rules.js'
import { vi } from 'vitest'

vi.mock('@nerima-games/mc-worldgen', async (importOriginal) => {
  const original = await importOriginal<typeof import('@nerima-games/mc-worldgen')>()
  return { ...original, nearestStrongholdSite: vi.fn(original.nearestStrongholdSite) }
})

describe('headless End port', () => {
  it.effect('rejects an eye throw when the world seed is absent', () => Effect.gen(function* () {
    const slots = [...emptySlots()]
    slots[0] = Result.getOrThrow(itemStack('eye_of_ender', StackCount(1)))
    const world = yield* makeInMemoryWorld<MobBehaviour>({ inventory: slots })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    expect(yield* runtime.end.throwEye({ _tag: 'Inventory', slotIndex: 0 })).toEqual({ kind: 'Failed', reason: 'Unavailable' })
    expect(yield* runtime.end.insertEye(blockPosition(BlockAxis(0), BlockAxis(6), BlockAxis(0)), { _tag: 'Inventory', slotIndex: 0 })).toEqual({ kind: 'Failed', reason: 'Unavailable' })
  }))
})

const cell = (x: number, y: number, z: number) => blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z))
const selected = { _tag: 'Inventory', slotIndex: 0 } as const
const idle = { movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false }

it.effect('reports missing eyes, invalid frames, distant frames, and unavailable strongholds', () => Effect.gen(function* () {
  const center = endPortalCenterForStronghold(Option.getOrThrow(nearestStrongholdSite(NoiseSeed(42), BlockAxis(0), BlockAxis(0))))
  const frame = cell(center.x + END_PORTAL_FRAME_OFFSETS[0]!.dx, center.y, center.z + END_PORTAL_FRAME_OFFSETS[0]!.dz)
  const wrong = cell(center.x, center.y, center.z)
  const blocks = new Map([[`${frame.x},${frame.y},${frame.z}`, END_PORTAL_BLOCK.FRAME_EMPTY], [`${wrong.x},${wrong.y},${wrong.z}`, END_PORTAL_BLOCK.FRAME_EMPTY]])
  const slots = [...emptySlots()]
  slots[0] = Result.getOrThrow(itemStack('eye_of_ender', StackCount(2)))
  const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: [] }, inventory: slots, spawnPose: { feetPosition: position(center.x, center.y, center.z), yawRadians: 0, pitchRadians: 0 } })
  const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), { forDimension: () => world.chunkStore }, { worldSeed: NoiseSeed(42) })
  yield* world.chunkStore.load(chunkCoordOfBlock(frame))
  yield* world.chunkStore.load(chunkCoordOfBlock(wrong))
  expect(yield* runtime.end.insertEye(frame, undefined)).toEqual({ kind: 'Failed', reason: 'MissingItems' })
  expect(yield* runtime.end.insertEye(wrong, selected)).toEqual({ kind: 'Failed', reason: 'Blocked' })
  const player = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
  yield* runtime.coordinator.commit({ expectedRevision: player.revision, expectedDimensions: [], changes: [{ ownerId: GAMEPLAY_PLAYER_OWNER_ID, state: { pose: { ...player.state.pose, feetPosition: { ...player.state.pose.feetPosition, x: center.x + 20 } } } }] })
  expect(yield* runtime.end.insertEye(frame, selected)).toEqual({ kind: 'Failed', reason: 'OutOfReach' })
  const nearest = vi.spyOn(worldgen, 'nearestStrongholdSite').mockReturnValue(Option.none())
  try {
    expect(yield* runtime.end.throwEye(selected)).toEqual({ kind: 'Failed', reason: 'Unavailable' })
    expect(yield* runtime.end.insertEye(frame, selected)).toEqual({ kind: 'Failed', reason: 'Unavailable' })
  } finally { nearest.mockRestore() }
}))

it.effect('rejects portals and dragon attacks outside the End, and hides a defeated dragon', () => Effect.gen(function* () {
  const world = yield* makeInMemoryWorld<MobBehaviour>({ dimension: 'nether' })
  const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
  expect(yield* runtime.end.usePortal(cell(0, 64, 0))).toEqual({ kind: 'Failed', reason: 'Unavailable' })
  expect(yield* runtime.end.attackDragon(undefined)).toEqual({ kind: 'Failed', reason: 'Unavailable' })
  const end = yield* makeInMemoryWorld<MobBehaviour>({ dimension: 'end' })
  const endRuntime = yield* makeHeadlessRuntime(end, RandomSeed(42), { forDimension: () => end.chunkStore })
  yield* endRuntime.state.enderDragonEncounter.restore({ phase: 'dead', phaseTimerSecs: 0, health: 0, rewardEmitted: true })
  expect((yield* endRuntime.end.snapshot).dragon).toBeUndefined()
  expect(yield* endRuntime.end.attackDragon(undefined)).toEqual({ kind: 'Failed', reason: 'Unavailable' })
}))

it.effect('throws towards the seeded stronghold and consumes the selected eye', () => Effect.gen(function* () {
  const slots = [...emptySlots()]
  slots[0] = Result.getOrThrow(itemStack('eye_of_ender', StackCount(2)))
  const world = yield* makeInMemoryWorld<MobBehaviour>({ inventory: slots })
  const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), { forDimension: () => world.chunkStore }, { worldSeed: NoiseSeed(42) })
  expect(yield* runtime.end.throwEye(undefined)).toEqual({ kind: 'Failed', reason: 'MissingItems' })
  expect(yield* runtime.end.throwEye(selected)).toEqual({ kind: 'Completed' })
  const inventory = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
  expect(inventory.state.inventory.slots[0]?.count).toBe(1)
  const first = (yield* runtime.end.snapshot).eyes[0]!
  yield* runtime.tick(idle)
  const second = (yield* runtime.end.snapshot).eyes[0]!
  const site = Option.getOrThrow(nearestStrongholdSite(NoiseSeed(42), BlockAxis(Math.floor(first.position.x)), BlockAxis(Math.floor(first.position.z))))
  expect((second.position.x - first.position.x) * (site.x - first.position.x) + (second.position.z - first.position.z) * (site.z - first.position.z)).toBeGreaterThan(0)
}))

it.effect('opens the portal only when the twelfth empty frame is filled', () => Effect.gen(function* () {
  const center = endPortalCenterForStronghold(Option.getOrThrow(nearestStrongholdSite(NoiseSeed(42), BlockAxis(0), BlockAxis(0))))
  const blocks = new Map<string, typeof END_PORTAL_BLOCK.FRAME_EMPTY>()
  const frames = END_PORTAL_FRAME_OFFSETS.map(({ dx, dz }) => cell(center.x + dx, center.y, center.z + dz))
  for (const frame of frames) blocks.set(`${frame.x},${frame.y},${frame.z}`, END_PORTAL_BLOCK.FRAME_EMPTY)
  const slots = [...emptySlots()]
  slots[0] = Result.getOrThrow(itemStack('eye_of_ender', StackCount(12)))
  const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: [] }, inventory: slots, spawnPose: { feetPosition: position(center.x, center.y, center.z), yawRadians: 0, pitchRadians: 0 } })
  const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), { forDimension: () => world.chunkStore }, { worldSeed: NoiseSeed(42) })
  for (const frame of frames) yield* world.chunkStore.load(chunkCoordOfBlock(frame))
  const port = runtimeBlockStateWorld({ forDimension: () => world.chunkStore }, runtime.coordinator).forDimension('overworld')
  for (let index = 0; index < 11; index += 1) {
    expect(yield* world.chunkStore.getBlock(frames[index]!)).toMatchObject({ _tag: 'Block', block: END_PORTAL_BLOCK.FRAME_EMPTY })
    expect(yield* runtime.end.insertEye(frames[index]!, selected)).toEqual({ kind: 'Completed' })
    expect(yield* observeBlockState(port, frames[index])).toEqual({ kind: 'end-frame', eye: true })
    expect(yield* observeEndPortalEyes(port, center)).toEqual({ kind: 'complete', eyes: index + 1 })
  }
  expect(yield* runtime.end.insertEye(frames[0]!, selected)).toEqual({ kind: 'Failed', reason: 'Blocked' })
  expect(yield* world.chunkStore.getBlock(center)).toMatchObject({ _tag: 'Block', block: 0 })
  expect(yield* runtime.end.insertEye(frames[11]!, selected)).toEqual({ kind: 'Completed' })
  expect(yield* observeBlockState(port, frames[11])).toEqual({ kind: 'end-frame', eye: true })
  expect(yield* observeEndPortalEyes(port, center)).toEqual({ kind: 'complete', eyes: 12 })
  for (let x = -1; x <= 1; x += 1) for (let z = -1; z <= 1; z += 1) expect(yield* world.chunkStore.getBlock(cell(center.x + x, center.y, center.z + z))).toMatchObject({ _tag: 'Block', block: END_PORTAL_BLOCK.PORTAL })
}))

it.effect('does not complete a portal when a frame chunk is not loaded', () => Effect.gen(function* () {
  let seed = 0
  let center = endPortalCenterForStronghold(Option.getOrThrow(nearestStrongholdSite(NoiseSeed(seed), BlockAxis(0), BlockAxis(0))))
  const chunkOffset = (value: number) => ((value % 16) + 16) % 16
  while (chunkOffset(center.x) > 1 && chunkOffset(center.x) < 14 && chunkOffset(center.z) > 1 && chunkOffset(center.z) < 14) {
    seed += 1
    center = endPortalCenterForStronghold(Option.getOrThrow(nearestStrongholdSite(NoiseSeed(seed), BlockAxis(0), BlockAxis(0))))
  }
  const frames = END_PORTAL_FRAME_OFFSETS.map(({ dx, dz }) => cell(center.x + dx, center.y, center.z + dz))
  const target = frames[0]!
  const blocks = new Map(frames.map((p, i) => [`${p.x},${p.y},${p.z}`, i === 0 ? END_PORTAL_BLOCK.FRAME_EMPTY : END_PORTAL_BLOCK.FRAME_FILLED]))
  const slots = [...emptySlots()]
  slots[0] = Result.getOrThrow(itemStack('eye_of_ender', StackCount(1)))
  const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: [] }, inventory: slots, spawnPose: { feetPosition: position(center.x, center.y, center.z), yawRadians: 0, pitchRadians: 0 } })
  yield* world.chunkStore.load(chunkCoordOfBlock(target))
  expect((yield* Effect.all(frames.map((p) => world.chunkStore.getBlock(p)))).some((reading) => reading._tag !== 'Block')).toBe(true)
  const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), { forDimension: () => world.chunkStore }, { worldSeed: NoiseSeed(seed) })
  const port = runtimeBlockStateWorld({ forDimension: () => world.chunkStore }, runtime.coordinator).forDimension('overworld')
  expect(yield* observeEndPortalEyes(port, center)).toEqual({ kind: 'unloaded' })
  expect(yield* runtime.end.insertEye(target, selected)).toEqual({ kind: 'Completed' })
  yield* world.chunkStore.load(chunkCoordOfBlock(center))
  expect(yield* world.chunkStore.getBlock(center)).toMatchObject({ _tag: 'Block', block: 0 })
}))

it.effect('creates the End platform, rejects premature return, and materializes the exit after defeat', () => Effect.gen(function* () {
  const origin = cell(2, 64, 2)
  const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: new Map([['2,64,2', END_PORTAL_BLOCK.PORTAL], ['0,63,0', Option.getOrThrow(blockIdOf('stone'))]]), loaded: ['0,0'] }, spawnPose: { feetPosition: position(1, 64, 1), yawRadians: 0, pitchRadians: 0 } })
  const end = yield* makeInMemoryWorld<MobBehaviour>({ dimension: 'end', world: { blocks: new Map([[`3,${END_ARRIVAL_ORIGIN.y},3`, END_PORTAL_BLOCK.PORTAL], [`0,${END_ARRIVAL_ORIGIN.y + 1},0`, Option.getOrThrow(blockIdOf('stone'))]]), loaded: ['0,0'] } })
  const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: (dimension) => dimension === 'end' ? end.chunkStore : world.chunkStore })
  expect(yield* runtime.end.usePortal(origin)).toEqual({ kind: 'Completed' })
  const player = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
  expect(player.state.pose.feetPosition.dimension).toBe('end')
  expect(yield* end.chunkStore.getBlock(cell(0, END_ARRIVAL_ORIGIN.y, 0))).toMatchObject({ _tag: 'Block', block: Option.getOrThrow(blockIdOf('obsidian')) })
  expect(yield* end.chunkStore.getBlock(cell(0, END_ARRIVAL_ORIGIN.y + 1, 0))).toMatchObject({ _tag: 'Block', block: 0 })
  expect(yield* runtime.end.usePortal(cell(3, END_ARRIVAL_ORIGIN.y, 3))).toEqual({ kind: 'Failed', reason: 'Blocked' })
  expect(yield* runtime.end.attackDragon(undefined)).toEqual({ kind: 'Failed', reason: 'OutOfReach' })
  yield* runtime.state.enderDragonEncounter.restore({ phase: 'perching', phaseTimerSecs: 0, health: 200, rewardEmitted: false })
  const dragon = (yield* runtime.end.snapshot).dragon!
  expect(Math.hypot(dragon.position.x, dragon.position.y - (END_ARRIVAL_ORIGIN.y + 1 + EYE_LEVEL_OFFSET), dragon.position.z)).toBeLessThan(5)
  yield* runtime.state.enderDragonEncounter.damageByPlayer(200)
  yield* runtime.tick(idle)
  for (let x = -1; x <= 1; x += 1) for (let z = -1; z <= 1; z += 1) expect(yield* end.chunkStore.getBlock(cell(x, END_ARRIVAL_ORIGIN.y, z))).toMatchObject({ _tag: 'Block', block: END_PORTAL_BLOCK.PORTAL })
  const rewards = yield* runtime.coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema)
  expect(rewards.state.items.filter(({ behaviour }) => behaviour.item === 'dragon_egg')).toHaveLength(1)
  expect((yield* runtime.state.survivalHunger.snapshot).vitals.totalExperience).toBe(12000)
  expect(yield* runtime.end.usePortal(cell(0, END_ARRIVAL_ORIGIN.y, 0))).toEqual({ kind: 'Completed' })
  const arrival = (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)).state.pose.feetPosition
  const window = vi.spyOn(chunkWindow, 'openChunkWindow')
  yield* runtime.tick(idle)
  expect(window).toHaveBeenCalledWith(world.chunkStore, expect.arrayContaining([chunkCoordOfBlock(cell(Math.floor(arrival.x), Math.floor(arrival.y), Math.floor(arrival.z)))]))
  window.mockRestore()
  const returned = (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)).state.pose.feetPosition
  expect(returned.dimension).toBe('overworld')
  expect(returned.y).toBe(64)
}))

it.effect('settles eyes according to the deterministic break roll', () => Effect.gen(function* () {
  for (const [seed, expectedDrops] of [[1, 0], [100000, 1]] as const) {
    const slots = [...emptySlots()]
    slots[0] = Result.getOrThrow(itemStack('eye_of_ender', StackCount(1)))
    const world = yield* makeInMemoryWorld<MobBehaviour>({ inventory: slots })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(seed), { forDimension: () => world.chunkStore }, { worldSeed: NoiseSeed(42) })
    yield* Ref.set(runtime.state.rollSeed, seed)
    expect(yield* runtime.end.throwEye(selected)).toEqual({ kind: 'Completed' })
    for (let tick = 0; tick < 51; tick += 1) yield* runtime.tick(idle)
    expect((yield* runtime.end.snapshot).eyes).toHaveLength(0)
    const drops = yield* runtime.coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema)
    expect(drops.state.items.filter(({ behaviour }) => behaviour.item === 'eye_of_ender')).toHaveLength(expectedDrops)
  }
}))

it.effect('only damages a dragon in range and in the direction of view', () => Effect.gen(function* () {
  const world = yield* makeInMemoryWorld<MobBehaviour>({ dimension: 'end', spawnPose: { feetPosition: position(0, END_ARRIVAL_ORIGIN.y + 1, 0), yawRadians: 0, pitchRadians: 0 } })
  const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
  yield* runtime.state.enderDragonEncounter.restore({ phase: 'perching', phaseTimerSecs: 0, health: 200, rewardEmitted: false })
  expect(yield* runtime.end.attackDragon(undefined)).toEqual({ kind: 'Failed', reason: 'OutOfReach' })
  const player = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
  const dragon = (yield* runtime.end.snapshot).dragon!
  const dx = dragon.position.x, dy = dragon.position.y - (END_ARRIVAL_ORIGIN.y + 1 + EYE_LEVEL_OFFSET), dz = dragon.position.z
  yield* runtime.coordinator.commit({ expectedRevision: player.revision, expectedDimensions: [], changes: [{ ownerId: GAMEPLAY_PLAYER_OWNER_ID, state: { pose: { ...player.state.pose, yawRadians: Math.atan2(-dx, -dz), pitchRadians: Math.atan2(dy, Math.hypot(dx, dz)) } } }] })
  expect(yield* runtime.end.attackDragon(undefined)).toEqual({ kind: 'Completed' })
  expect((yield* runtime.state.enderDragonEncounter.snapshot).health).toBe(199)
  yield* runtime.state.enderDragonEncounter.restore({ phase: 'circling', phaseTimerSecs: 0, health: 200, rewardEmitted: false })
  expect(yield* runtime.end.attackDragon(undefined)).toEqual({ kind: 'Failed', reason: 'OutOfReach' })
}))

it.effect('rejects an attack when the dragon is at eye position', () => Effect.gen(function* () {
  const world = yield* makeInMemoryWorld<MobBehaviour>({ dimension: 'end', spawnPose: { feetPosition: position(4, END_ARRIVAL_ORIGIN.y + 4 - EYE_LEVEL_OFFSET, 0), yawRadians: 0, pitchRadians: 0 } })
  const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
  yield* runtime.state.enderDragonEncounter.restore({ phase: 'perching', phaseTimerSecs: 0, health: 200, rewardEmitted: false })
  const dragon = (yield* runtime.end.snapshot).dragon!
  const pose = (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)).state.pose
  expect({ x: pose.feetPosition.x, y: pose.feetPosition.y + EYE_LEVEL_OFFSET, z: pose.feetPosition.z }).toEqual(dragon.position)
  expect(yield* runtime.end.attackDragon(undefined)).toEqual({ kind: 'Failed', reason: 'OutOfReach' })
  expect((yield* runtime.state.enderDragonEncounter.snapshot).health).toBe(200)
  const player = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
  yield* runtime.coordinator.commit({ expectedRevision: player.revision, expectedDimensions: [], changes: [{ ownerId: GAMEPLAY_PLAYER_OWNER_ID, state: { pose: { ...player.state.pose, feetPosition: { ...player.state.pose.feetPosition, ...position(Number.MAX_VALUE, Number.MAX_VALUE, Number.MAX_VALUE) } } } }] })
  expect(yield* runtime.end.attackDragon(undefined)).toEqual({ kind: 'Failed', reason: 'OutOfReach' })
  expect((yield* runtime.state.enderDragonEncounter.snapshot).health).toBe(200)
}))

it.effect('applies dragon contact damage only within six blocks', () => Effect.gen(function* () {
  for (const [feet, damaged] of [[position(0, END_ARRIVAL_ORIGIN.y + 1, 0), false], [position(8, END_ARRIVAL_ORIGIN.y + 12, 0), true]] as const) {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ dimension: 'end', spawnPose: { feetPosition: feet, yawRadians: 0, pitchRadians: 0 } })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    yield* runtime.state.enderDragonEncounter.restore({ phase: 'perching', phaseTimerSecs: 3.99, health: 200, rewardEmitted: false })
    const before = (yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints
    yield* runtime.tick(idle)
    const after = (yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints
    expect(after < before).toBe(damaged)
  }
}))

it.effect('drops the egg at the dragon position when the finishing hit lands', () => Effect.gen(function* () {
  const world = yield* makeInMemoryWorld<MobBehaviour>({ dimension: 'end', spawnPose: { feetPosition: position(0, END_ARRIVAL_ORIGIN.y + 1, 0), yawRadians: 0, pitchRadians: 0 } })
  const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
  yield* runtime.state.enderDragonEncounter.restore({ phase: 'perching', phaseTimerSecs: 1, health: 1, rewardEmitted: false })
  const dragon = (yield* runtime.end.snapshot).dragon!
  const player = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
  const { x, y, z } = dragon.position
  yield* runtime.coordinator.commit({ expectedRevision: player.revision, expectedDimensions: [], changes: [{ ownerId: GAMEPLAY_PLAYER_OWNER_ID, state: { pose: { ...player.state.pose, yawRadians: Math.atan2(-x, -z), pitchRadians: Math.atan2(y - (END_ARRIVAL_ORIGIN.y + 1 + EYE_LEVEL_OFFSET), Math.hypot(x, z)) } } }] })
  expect(yield* runtime.end.attackDragon(undefined)).toEqual({ kind: 'Completed' })
  yield* runtime.tick(idle)
  const drops = yield* runtime.coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema)
  expect(drops.state.items.find(({ behaviour }) => behaviour.item === 'dragon_egg')?.feetPosition).toEqual(dragon.position)
}))

it.effect('comes back on top of the return column, whatever fills it', () => Effect.gen(function* () {
  const block = (name: Parameters<typeof blockIdOf>[0]) => Option.getOrThrow(blockIdOf(name))
  const columns: ReadonlyArray<readonly [ReadonlyArray<readonly [string, BlockId]>, number, 'unloaded'?]> = [
    [Array.from({ length: 82 }, (_, y) => [`0,${y},0`, block('stone')] as const), 82],
    [[['0,60,0', block('stone')], ['0,61,0', block('water')], ['0,62,0', block('water')]], 63],
    [[['0,70,0', block('stone')], ['0,71,0', block('dandelion')]], 71],
    [[], 64],
    [[['0,80,0', block('stone')]], 64, 'unloaded'],
  ]
  for (const [column, expected, unloaded] of columns) {
    const { chunkStore } = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: new Map(column), loaded: [] } })
    const overworld = unloaded === undefined ? chunkStore : { ...chunkStore, load: (coord: Parameters<typeof chunkStore.load>[0]) => Effect.tap(chunkStore.load(coord), () => Effect.orDie(chunkStore.unload(coord))) }
    const portal = cell(3, END_ARRIVAL_ORIGIN.y, 3)
    const end = yield* makeInMemoryWorld<MobBehaviour>({ dimension: 'end', world: { blocks: new Map([[`${portal.x},${portal.y},${portal.z}`, END_PORTAL_BLOCK.PORTAL]]), loaded: ['0,0'] }, spawnPose: { feetPosition: position(0, END_ARRIVAL_ORIGIN.y + 1, 0), yawRadians: 0, pitchRadians: 0 } })
    const runtime = yield* makeHeadlessRuntime(end, RandomSeed(42), { forDimension: (dimension) => dimension === 'end' ? end.chunkStore : overworld })
    yield* runtime.state.enderDragonEncounter.damageByPlayer(200)
    yield* runtime.tick(idle)
    expect(yield* runtime.end.usePortal(portal)).toEqual({ kind: 'Completed' })
    expect((yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)).state.pose.feetPosition).toMatchObject({ dimension: 'overworld', x: 0.5, y: expected, z: 0.5 })
  }
}))

it.effect('arrives in the open above the ground of generated End terrain', () => Effect.gen(function* () {
  for (const seed of [206, 42]) {
    const end = yield* makeGeneratedWorld<MobBehaviour>({ seed, chunkSource: generatedDimensionChunkSource(Result.getOrThrow(NoiseSeed.result(seed)), 'end') })
    const { spawn, platform } = worldgen.endArrivalDescriptor(END_ARRIVAL_ORIGIN)
    for (const at of [spawn, ...platform.map(({ at: under }) => cell(under.x, under.y + 1, under.z))]) {
      yield* end.chunkStore.load(chunkCoordOfBlock(at))
      for (const rise of [0, 1, 2]) expect(yield* end.chunkStore.getBlock(cell(at.x, at.y + rise, at.z)), `${seed}: ${at.x},${at.y + rise},${at.z}`).toMatchObject({ _tag: 'Block', block: 0 })
    }
  }
}))
