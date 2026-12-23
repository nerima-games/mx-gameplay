import { BlockAxis, blockPosition, blockTypeOfId, resolvedBlockOfId, type PlaceableItemType } from '@nerima-games/mc-kernel'
import { PlayerServiceSnapshotSchema, PlayerStorageSnapshotSchema, isNight, type StorageLocation } from '@nerima-games/mc-sim'
import type { ChunkStoreApi } from '@nerima-games/mc-worldgen'
import { Effect, Option, Result } from 'effect'
import { EYE_LEVEL_OFFSET } from '../../src/domain/in-memory-player.js'
import { selectHeadless } from '../../src/headless/inventory-move.js'
import type { HeadlessInput, HeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_ENTITIES_OWNER_ID, GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { drainGameplayEntityStageFaults, requestBlockMining, requestTargetedBlockPlacement, resolveTargetedBlock } from '../../src/stages/registration-core.js'
import { countPlayerStorageItem } from './gameplay-harness.js'
import type { OperationRecord } from './progression.js'

type Cell = Readonly<{ x: number; y: number; z: number }>

const MAX_ATTEMPTS = 3
const SEARCH_RADIUS = 16
const DEPTH = 3
const WALK_TICK_LIMIT = 100
const DIG_TICK_LIMIT = 300
/** A player 0.6 wide fits down a one-block column within this distance of its centre. */
const CENTERED = 0.15
const WALK_BLOCKS_PER_TICK = 0.2
/** Full cubes that stay where they are put; sand and gravel fall out of a roof. */
const BUILDING_ITEMS: ReadonlyArray<PlaceableItemType> = ['dirt', 'cobblestone', 'stone', 'deepslate', 'andesite', 'diorite', 'granite', 'netherrack']
const PICKAXES: ReadonlyArray<string> = ['diamond_pickaxe', 'iron_pickaxe', 'stone_pickaxe', 'wooden_pickaxe']
const SIDES = [[-1, 0], [1, 0], [0, -1], [0, 1]] as const
const CORNERS = [[-1, -1], [-1, 1], [1, -1], [1, 1]] as const
const atHeight = (y: number, level: number): boolean => Math.abs(y - level) < 0.01
const idle: HeadlessInput = { movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false }

type Reading = 'full' | 'open' | 'fluid' | 'unbreakable' | 'unknown'
const readCell = (store: ChunkStoreApi, x: number, y: number, z: number) => Effect.map(store.getBlock(blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z))), (reading): Reading => {
  if (reading._tag !== 'Block') return 'unknown'
  const type = Result.getOrThrow(blockTypeOfId(reading.block))
  if (type === 'water' || type === 'lava') return 'fluid'
  if (type === 'bedrock') return 'unbreakable'
  return Result.getOrThrow(resolvedBlockOfId(reading.block))?.properties.collisionShape === 'full' ? 'full' : 'open'
})
const isFull = (reading: Reading): boolean => reading === 'full' || reading === 'unbreakable'

const shellCells = (x: number, y: number, z: number): ReadonlyArray<Cell> => [
  { x, y: y - 1, z }, { x, y: y + 2, z },
  ...[y, y + 1].flatMap((level) => SIDES.map(([dx, dz]) => ({ x: x + dx, y: level, z: z + dz }))),
]

export const isShelterClosed = (store: ChunkStoreApi, x: number, y: number, z: number): Effect.Effect<boolean, unknown> => Effect.gen(function* () {
  for (const cell of shellCells(x, y, z)) if (!isFull(yield* readCell(store, cell.x, cell.y, cell.z))) return false
  return true
})

export const isShelterSealed = (store: ChunkStoreApi, position: Cell): Effect.Effect<boolean, unknown> => Effect.gen(function* () {
  const { x, y, z } = position
  if (!(yield* isShelterClosed(store, x, y, z))) return false
  for (const [dx, dz] of CORNERS) if (!isFull(yield* readCell(store, x + dx, y, z + dz))) return false
  return true
})

/**
 * How many wall cells a shaft dug from `stand` would have to fill, or undefined when it must not be dug:
 * it would open onto water, lava or a cavity below, or leave a gap that cannot be filled from inside.
 */
const gapsAround = (store: ChunkStoreApi, stand: Cell) => Effect.gen(function* () {
  const { x, y, z } = stand
  for (let level = y - DEPTH - 1; level <= y; level += 1) {
    for (const [dx, dz] of [[0, 0], ...SIDES, ...CORNERS]) {
      const reading = yield* readCell(store, x + dx!, level, z + dz!)
      if (reading === 'fluid' || reading === 'unknown') return undefined
    }
  }
  for (let level = y - DEPTH; level < y; level += 1) if ((yield* readCell(store, x, level, z)) !== 'full') return undefined
  if (!isFull(yield* readCell(store, x, y - DEPTH - 1, z))) return undefined
  for (const [dx, dz] of CORNERS) if (!isFull(yield* readCell(store, x + dx, y - DEPTH, z + dz))) return undefined
  let roofSupport = false
  for (const [dx, dz] of SIDES) roofSupport ||= isFull(yield* readCell(store, x + dx, y - 1, z + dz))
  if (!roofSupport) return undefined
  let gaps = 0
  for (let level = y - DEPTH; level < y - 1; level += 1) {
    for (const [dx, dz] of SIDES) if (!isFull(yield* readCell(store, x + dx, level, z + dz))) gaps += 1
  }
  return gaps
})

/** The nearest columns to dig, fewest gaps first. The player's own column counts from where they stand. */
const findColumns = (store: ChunkStoreApi, feet: Cell) => Effect.gen(function* () {
  const originX = Math.floor(feet.x), originY = Math.floor(feet.y + 0.01), originZ = Math.floor(feet.z)
  const columns: Array<{ stand: Cell; gaps: number; distance: number }> = []
  for (let x = originX - SEARCH_RADIUS; x <= originX + SEARCH_RADIUS; x += 1) {
    for (let z = originZ - SEARCH_RADIUS; z <= originZ + SEARCH_RADIUS; z += 1) {
      for (let y = originY + 1; y >= originY - 1; y -= 1) {
        if (!isFull(yield* readCell(store, x, y - 1, z)) || (yield* readCell(store, x, y, z)) !== 'open' || (yield* readCell(store, x, y + 1, z)) !== 'open') continue
        const gaps = yield* gapsAround(store, { x, y, z })
        if (gaps !== undefined) columns.push({ stand: { x, y, z }, gaps, distance: Math.hypot(x + 0.5 - feet.x, z + 0.5 - feet.z) })
        break
      }
    }
  }
  return columns.sort((a, b) => a.gaps - b.gaps || a.distance - b.distance)
})

export const constructShelter = (runtime: HeadlessRuntime, store: ChunkStoreApi): Effect.Effect<{ status: 'unmeasurable', reason: string, operations: OperationRecord[] } | { status: 'closed', reason: string, operations: OperationRecord[], position: { x: number, y: number, z: number } }, unknown> => Effect.gen(function* () {
  const context = { coordinator: runtime.coordinator, playerOwnerId: GAMEPLAY_PLAYER_OWNER_ID, entitiesOwnerId: GAMEPLAY_ENTITIES_OWNER_ID }
  const operations: OperationRecord[] = []
  /** Set when no other column could help either. */
  let abandoned: string | undefined

  const step = (input: HeadlessInput, intent: string) => Effect.gen(function* () {
    yield* runtime.tick(input)
    if ((yield* drainGameplayEntityStageFaults(runtime.state)).length > 0) abandoned = 'entity stage fault'
    const current = yield* runtime.observe
    const health = (yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints
    operations.push({ tick: current.tick, intent, result: health <= 0 ? 'dead' : intent, position: current.pose.feetPosition, health })
    if (health <= 0) abandoned = 'player died while constructing shelter'
    else if (isNight(current.time)) abandoned ??= 'night began before the shelter was closed'
    return current
  })
  const storage = Effect.map(runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema), (snapshot) => snapshot.state)

  const walkTo = (stand: Cell) => Effect.gen(function* () {
    let current = yield* runtime.observe
    for (let tick = 0; tick <= WALK_TICK_LIMIT && abandoned === undefined; tick += 1) {
      const { x, y, z } = current.pose.feetPosition
      const dx = stand.x + 0.5 - x, dz = stand.z + 0.5 - z
      const distance = Math.hypot(dx, dz)
      if (distance <= CENTERED && atHeight(y, stand.y) && current.grounded) return true
      const blocked = tick > 0 && Math.hypot(current.velocity.x, current.velocity.z) < 0.1
      current = yield* step({
        ...idle,
        movement: { forward: Math.min(1, distance / WALK_BLOCKS_PER_TICK), strafe: 0 },
        jump: current.grounded && (stand.y > y + 0.5 || blocked),
        viewpoint: { yawRadians: Math.atan2(-dx, -dz), pitchRadians: 0 },
      }, 'move')
    }
    return false
  })

  const dig = (stand: Cell, tool: StorageLocation | undefined) => Effect.gen(function* () {
    const { dimension } = (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)).state.pose.feetPosition
    let ticks = 0
    for (let level = stand.y - 1; level >= stand.y - DEPTH; level -= 1) {
      const target = blockPosition(BlockAxis(stand.x), BlockAxis(level), BlockAxis(stand.z))
      while ((yield* readCell(store, stand.x, level, stand.z)) === 'full') {
        if (ticks >= DIG_TICK_LIMIT || abandoned !== undefined) return false
        yield* requestBlockMining(runtime.state, { position: target, dimension, ...(tool === undefined ? {} : { toolLocation: tool }) })
        yield* step({ ...idle, viewpoint: { yawRadians: 0, pitchRadians: -Math.PI / 2 } }, 'mine')
        ticks += 1
      }
    }
    yield* requestBlockMining(runtime.state, null)
    let current = yield* runtime.observe
    for (let tick = 0; tick < 20 && !(current.grounded && atHeight(current.pose.feetPosition.y, stand.y - DEPTH)) && abandoned === undefined; tick += 1) current = yield* step(idle, 'fall')
    return atHeight(current.pose.feetPosition.y, stand.y - DEPTH)
  })

  /** Fill one cell by aiming at whichever neighbouring face places into it. */
  const fill = (cell: Cell) => Effect.gen(function* () {
    for (const [sx, sy, sz] of [[0, -1, 0], [-1, 0, 0], [1, 0, 0], [0, 0, -1], [0, 0, 1], [0, 1, 0]] as const) {
      if (!isFull(yield* readCell(store, cell.x + sx, cell.y + sy, cell.z + sz))) continue
      const held = yield* storage
      const item = BUILDING_ITEMS.find((candidate) => countPlayerStorageItem(held, candidate) > 0)
      if (item === undefined) return 'no owned building block for shelter'
      const feet = (yield* runtime.observe).pose.feetPosition
      const dx = cell.x + sx * 0.51 + 0.5 - feet.x, dy = cell.y + sy * 0.51 + 0.5 - (feet.y + EYE_LEVEL_OFFSET), dz = cell.z + sz * 0.51 + 0.5 - feet.z
      yield* step({ ...idle, viewpoint: { yawRadians: Math.atan2(-dx, -dz), pitchRadians: Math.atan2(dy, Math.hypot(dx, dz)) } }, 'aim')
      const target = yield* resolveTargetedBlock(store, context)
      if (Option.isNone(target) || target.value.adjacentPosition.x !== cell.x || target.value.adjacentPosition.y !== cell.y || target.value.adjacentPosition.z !== cell.z) continue
      yield* requestTargetedBlockPlacement(runtime.state, store, context, item)
      yield* step(idle, 'place')
      if (isFull(yield* readCell(store, cell.x, cell.y, cell.z))) return undefined
    }
    return 'could not fill shelter wall or roof'
  })

  const attempt = (stand: Cell) => Effect.gen(function* () {
    if (!(yield* walkTo(stand))) return 'could not reach shelter column'
    const held = yield* storage
    const pickaxe = PICKAXES.find((item) => countPlayerStorageItem(held, item) > 0)
    let tool: StorageLocation | undefined
    if (pickaxe !== undefined) {
      const selection = yield* selectHeadless(runtime, { _tag: 'Inventory', slotIndex: held.inventory.slots.findIndex((slot) => slot?.item === pickaxe) })
      if (selection._tag === 'Selected') tool = selection.location
    }
    if (!(yield* dig(stand, tool))) return 'could not dig shelter'
    const position = { x: stand.x, y: stand.y - DEPTH, z: stand.z }
    for (const cell of shellCells(position.x, position.y, position.z)) {
      if (isFull(yield* readCell(store, cell.x, cell.y, cell.z))) continue
      const failure = yield* fill(cell)
      if (failure !== undefined) return failure
    }
    return (yield* isShelterSealed(store, position)) ? position : 'shelter shell is not closed'
  })

  const tried = new Set<string>()
  const reasons: string[] = []
  while (tried.size < MAX_ATTEMPTS && abandoned === undefined) {
    const column = (yield* findColumns(store, (yield* runtime.observe).pose.feetPosition)).find(({ stand }) => !tried.has(`${stand.x},${stand.y},${stand.z}`))
    if (column === undefined) {
      reasons.push('no suitable shelter column')
      break
    }
    tried.add(`${column.stand.x},${column.stand.y},${column.stand.z}`)
    const result = yield* attempt(column.stand)
    if (typeof result !== 'string' && abandoned === undefined) return { status: 'closed' as const, reason: '', operations, position: result }
    if (typeof result === 'string') reasons.push(result)
  }
  return { status: 'unmeasurable' as const, reason: abandoned ?? reasons.join('; '), operations }
})
