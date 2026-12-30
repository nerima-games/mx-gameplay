import { BlockAxis, blockPosition, blockTypeOfId, resolvedBlockOfId, type PlaceableItemType } from '@nerima-games/mc-kernel'
import { PlayerServiceSnapshotSchema, PlayerStorageSnapshotSchema, isNight, type StorageLocation } from '@nerima-games/mc-sim'
import type { ChunkStoreApi } from '@nerima-games/mc-worldgen'
import { Effect, Option, Result } from 'effect'
import { walkLoop } from '../../apps/progression-bot/walk-loop.js'
import { observeForAutopilot } from '../../src/autopilot/observation.js'
import { EYE_LEVEL_OFFSET } from '../../src/domain/in-memory-player.js'
import { selectHeadless } from '../../src/headless/inventory-move.js'
import type { HeadlessInput, HeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_ENTITIES_OWNER_ID, GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { drainGameplayEntityStageFaults, requestBlockMining, requestTargetedBlockPlacement, resolveTargetedBlock } from '../../src/stages/registration-core.js'
import { countPlayerStorageItem } from './gameplay-harness.js'
import type { OperationRecord } from './progression.js'
import { takeMined } from './take-mined.js'

type Cell = Readonly<{ x: number; y: number; z: number }>

const traceSearch = (event: string, details: Readonly<Record<string, unknown>>): void => {
  if (process.env['E7_SEARCH_DIAGNOSTICS'] === '1') process.stdout.write(`${JSON.stringify({ type: 'e7-search', event, ...details })}\n`)
}

const MAX_ATTEMPTS = 3
/** Walks to a column or to a new viewpoint before the search gives up. */
const MAX_APPROACHES = 128
/** Columns this far from the ones already ruled out are tried first. */
const SPACING = 3
/** Where to look next once nothing in sight will do, as offsets from the start. */
const VIEWPOINTS = [6, 12, 18, 24].flatMap((radius) => [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]].map(([x, z]) => ({ x: x! * radius, z: z! * radius })))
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
const classify = (block: Parameters<typeof blockTypeOfId>[0]): Reading => {
  const type = Result.getOrThrow(blockTypeOfId(block))
  if (type === 'water' || type === 'lava') return 'fluid'
  if (type === 'bedrock') return 'unbreakable'
  return Result.getOrThrow(resolvedBlockOfId(block))?.properties.collisionShape === 'full' ? 'full' : 'open'
}
const readCell = (store: ChunkStoreApi, x: number, y: number, z: number) => Effect.map(store.getBlock(blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z))), (reading): Reading => reading._tag === 'Block' ? classify(reading.block) : 'unknown')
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

const cellKey = (x: number, y: number, z: number): string => `${x},${y},${z}`
const columnKey = (cell: Cell): string => `${cell.x},${cell.z}`
const feetCell = (feet: Cell): Cell => ({ x: Math.floor(feet.x), y: Math.floor(feet.y + 0.01), z: Math.floor(feet.z) })

/** Everything a shaft under `stand` touches: the three levels to dig, their walls, the floor and the corners at the bottom. */
const inspectedCells = ({ x, y, z }: Cell): ReadonlyArray<Cell> => [
  ...Array.from({ length: DEPTH }, (_, index) => y - 1 - index).flatMap((level) => [[0, 0], ...SIDES].map(([dx, dz]) => ({ x: x + dx!, y: level, z: z + dz! }))),
  { x, y: y - DEPTH - 1, z },
  ...CORNERS.map(([dx, dz]) => ({ x: x + dx, y: y - DEPTH, z: z + dz })),
]

/** The look down taken on the spot, before digging: no fluid or cavity, and no gap that cannot be filled from inside. */
const isDiggable = (store: ChunkStoreApi, stand: Cell, fluids: Set<string>) => Effect.gen(function* () {
  const { x, y, z } = stand
  let dry = true
  for (const cell of inspectedCells(stand)) {
    const reading = yield* readCell(store, cell.x, cell.y, cell.z)
    if (reading === 'fluid' || reading === 'unknown') traceSearch('diggable-rejected', { stand, cell, reading })
    // Remembered, so that neighbouring columns facing the same fluid are not walked to.
    if (reading === 'fluid') fluids.add(cellKey(cell.x, cell.y, cell.z))
    dry &&= reading !== 'fluid' && reading !== 'unknown'
  }
  if (!dry) return false
  for (let level = y - DEPTH; level < y; level += 1) if ((yield* readCell(store, x, level, z)) !== 'full') { traceSearch('diggable-rejected', { stand, predicate: 'shaft-full', level }); return false }
  if (!isFull(yield* readCell(store, x, y - DEPTH - 1, z))) { traceSearch('diggable-rejected', { stand, predicate: 'floor-full' }); return false }
  for (const [dx, dz] of CORNERS) if (!isFull(yield* readCell(store, x + dx, y - DEPTH, z + dz))) { traceSearch('diggable-rejected', { stand, predicate: 'corner-full', dx, dz }); return false }
  for (const [dx, dz] of SIDES) if (isFull(yield* readCell(store, x + dx, y - 1, z + dz))) return true
  traceSearch('diggable-rejected', { stand, predicate: 'side-full' })
  return false
})

/**
 * The column to walk to next, chosen from what has been seen: a full block with room to stand on it,
 * no fluid already seen around its shaft, and no earlier shaft in the way.
 */
const chooseColumn = (seen: ReadonlyMap<string, Reading>, fluids: ReadonlySet<string>, feet: Cell, ruledOut: ReadonlyMap<string, Cell>, shafts: ReadonlyMap<string, number>, diagnostic = false): Cell | undefined => {
  const origin = feetCell(feet)
  const covered = (x: number, y: number, z: number) => { const reading = seen.get(cellKey(x, y, z)); return reading === 'full' || reading === 'unbreakable' || reading === 'fluid' }
  const stands: Cell[] = [origin]
  for (const [key, reading] of seen) {
    const [x, y, z] = key.split(',').map(Number) as [number, number, number]
    if (reading === 'full') {
      const stand = { x, y: y + 1, z }
      if (Math.abs(y + 1 - origin.y) > 2) { if (diagnostic) traceSearch('candidate-rejected', { stand, predicate: 'height' }); continue }
      if (covered(x, y + 1, z)) { if (diagnostic) traceSearch('candidate-rejected', { stand, predicate: 'feet-covered' }); continue }
      if (covered(x, y + 2, z)) { if (diagnostic) traceSearch('candidate-rejected', { stand, predicate: 'head-covered' }); continue }
      stands.push(stand)
    }
  }
  const crossesShaft = (stand: Cell) => {
    const dx = stand.x + 0.5 - feet.x, dz = stand.z + 0.5 - feet.z
    const samples = Math.ceil(Math.hypot(dx, dz) * 4)
    for (let index = 1; index <= samples; index += 1) {
      if (shafts.has(`${Math.floor(feet.x + dx * index / samples)},${Math.floor(feet.z + dz * index / samples)}`)) return true
    }
    return false
  }
  const crowded = (stand: Cell) => [...ruledOut.values()].some((other) => Math.hypot(other.x - stand.x, other.z - stand.z) < SPACING)
  return stands
    .filter((stand) => {
      if (ruledOut.has(columnKey(stand))) { if (diagnostic) traceSearch('candidate-rejected', { stand, predicate: 'ruled-out' }); return false }
      const wet = inspectedCells(stand).some((cell) => { const key = cellKey(cell.x, cell.y, cell.z); const found = fluids.has(key) || seen.get(key) === 'fluid'; if (found && diagnostic) traceSearch('candidate-rejected', { stand, predicate: 'known-fluid', cell }); return found })
      if (wet) return false
      const crossed = crossesShaft(stand)
      if (crossed && diagnostic) traceSearch('candidate-rejected', { stand, predicate: 'shaft-crossing' })
      return !crossed
    })
    .map((stand) => ({ stand, crowded: crowded(stand), distance: Math.hypot(stand.x + 0.5 - feet.x, stand.z + 0.5 - feet.z) }))
    .sort((a, b) => Number(a.crowded) - Number(b.crowded) || a.distance - b.distance)[0]?.stand
}

/** A measurement gives up once night has begun; `finishAfterDusk` keeps building through it. */
export const constructShelter = (runtime: HeadlessRuntime, store: ChunkStoreApi, { finishAfterDusk = false, onTick, onInterrupt, maxInterruptions = 100 }: Readonly<{ finishAfterDusk?: boolean; onTick?: () => Effect.Effect<boolean, unknown>; onInterrupt?: () => Effect.Effect<void, unknown>; maxInterruptions?: number }> = {}): Effect.Effect<{ status: 'unmeasurable', reason: string, operations: OperationRecord[], columns: Cell[] } | { status: 'closed', reason: string, operations: OperationRecord[], columns: Cell[], position: { x: number, y: number, z: number } }, unknown> => Effect.gen(function* () {
  const context = { coordinator: runtime.coordinator, playerOwnerId: GAMEPLAY_PLAYER_OWNER_ID, entitiesOwnerId: GAMEPLAY_ENTITIES_OWNER_ID }
  const operations: OperationRecord[] = []
  /** Where digging began, one entry per attempt. */
  const columns: Cell[] = []
  /** The surface level of each shaft this run has dug. */
  const shafts = new Map<string, number>()
  /** Set when no other column could help either. */
  let abandoned: string | undefined
  let interrupted = false
  let interruptions = 0
  let climbingSurface: number | undefined

  const step = (input: HeadlessInput, intent: string) => Effect.gen(function* () {
    yield* runtime.tick(input)
    if ((yield* drainGameplayEntityStageFaults(runtime.state)).length > 0) abandoned = 'entity stage fault'
    const current = yield* runtime.observe
    const health = (yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints
    operations.push({ tick: current.tick, intent, result: health <= 0 ? 'dead' : intent, position: current.pose.feetPosition, health })
    if (health <= 0) abandoned = 'player died while constructing shelter'
    else if (!finishAfterDusk && isNight(current.time)) abandoned ??= 'night began before the shelter was closed'
    if (onTick !== undefined) {
      const requested = yield* onTick()
      if (requested && interruptions < maxInterruptions) {
        interrupted = true
        interruptions += 1
        const feet = feetCell(current.pose.feetPosition)
        const surface = shafts.get(columnKey(feet))
        if (surface !== undefined && feet.y < surface) climbingSurface = surface
      }
    }
    return current
  })
  const storage = Effect.map(runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema), (snapshot) => snapshot.state)
  const stores = { forDimension: () => store }

  const walk = (limit: number, next: (tick: number) => Effect.Effect<boolean | undefined, unknown>, exhausted: boolean) => Effect.gen(function* () {
    const result = yield* walkLoop(runtime, stores, limit, next, () => onTick !== undefined && interruptions < maxInterruptions)
    if (result._tag === 'Creeper') {
      interrupted = true
      interruptions += 1
      const feet = feetCell((yield* runtime.observe).pose.feetPosition)
      const surface = shafts.get(columnKey(feet))
      if (surface !== undefined && feet.y < surface) climbingSurface = surface
      return false
    }
    return result._tag === 'Done' ? result.value : exhausted
  })

  const walkTo = (stand: Cell) => Effect.gen(function* () {
    let current = yield* runtime.observe
    return yield* walk(WALK_TICK_LIMIT + 1, (tick) => Effect.gen(function* () {
      if (abandoned !== undefined || interrupted) return false
      const { x, y, z } = current.pose.feetPosition
      const dx = stand.x + 0.5 - x, dz = stand.z + 0.5 - z
      const distance = Math.hypot(dx, dz)
      const speed = Math.hypot(current.velocity.x, current.velocity.z)
      if (distance <= CENTERED && atHeight(y, stand.y) && current.grounded) {
        // Momentum would carry the player's edge onto the next column, which then holds them up.
        if (speed < 0.1) return true
        current = yield* step(idle, 'move')
        return undefined
      }
      const blocked = tick > 0 && speed < 0.1
      current = yield* step({
        ...idle,
        movement: { forward: Math.min(1, distance / WALK_BLOCKS_PER_TICK), strafe: 0 },
        jump: current.grounded && (stand.y > y + 0.5 || blocked),
        viewpoint: { yawRadians: Math.atan2(-dx, -dz), pitchRadians: 0 },
      }, 'move')
      return undefined
    }), false)
  })

  const pickaxe = Effect.gen(function* () {
    const held = yield* storage
    const owned = PICKAXES.find((item) => countPlayerStorageItem(held, item) > 0)
    if (owned === undefined) return undefined
    const selection = yield* selectHeadless(runtime, { _tag: 'Inventory', slotIndex: held.inventory.slots.findIndex((slot) => slot?.item === owned) })
    return selection._tag === 'Selected' ? selection.location : undefined
  })

  /** Mine full cells in order, sharing one tick budget. */
  const mine = (cells: ReadonlyArray<Cell>) => Effect.gen(function* () {
    const tool: StorageLocation | undefined = yield* pickaxe
    const { dimension } = (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)).state.pose.feetPosition
    let ticks = 0
    for (const { x, y, z } of cells) {
      const target = blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z))
      while ((yield* readCell(store, x, y, z)) === 'full') {
        if (ticks >= DIG_TICK_LIMIT || abandoned !== undefined) return false
        if (interrupted) {
          yield* requestBlockMining(runtime.state, null)
          return false
        }
        yield* requestBlockMining(runtime.state, { position: target, dimension, ...(tool === undefined ? {} : { toolLocation: tool }) })
        yield* takeMined(runtime, target)
        yield* step({ ...idle, viewpoint: { yawRadians: 0, pitchRadians: -Math.PI / 2 } }, 'mine')
        ticks += 1
        if (interrupted) {
          yield* requestBlockMining(runtime.state, null)
          return false
        }
      }
    }
    yield* requestBlockMining(runtime.state, null)
    return true
  })

  const dig = (stand: Cell) => Effect.gen(function* () {
    shafts.set(columnKey(stand), stand.y)
    if (!(yield* mine(Array.from({ length: DEPTH }, (_, index) => ({ x: stand.x, y: stand.y - 1 - index, z: stand.z }))))) return false
    let current = yield* runtime.observe
    for (let tick = 0; tick < 20 && !(current.grounded && atHeight(current.pose.feetPosition.y, stand.y - DEPTH)) && abandoned === undefined && !interrupted; tick += 1) current = yield* step(idle, 'fall')
    return atHeight(current.pose.feetPosition.y, stand.y - DEPTH)
  })

  /** Leave a shaft the player is in by cutting a stair, one level per step. Owned blocks are not needed. */
  const climbOut = Effect.gen(function* () {
    const surface = climbingSurface ?? shafts.get(columnKey(feetCell((yield* runtime.observe).pose.feetPosition)))
    if (surface === undefined) return
    climbingSurface = surface
    while (abandoned === undefined && !interrupted) {
      const at = feetCell((yield* runtime.observe).pose.feetPosition)
      if (at.y >= surface) { climbingSurface = undefined; return }
      let climbed = false
      for (const [dx, dz] of SIDES) {
        const x = at.x + dx, z = at.z + dz
        if (!isFull(yield* readCell(store, x, at.y, z))) continue
        if (!(yield* mine([{ x, y: at.y + 1, z }, { x, y: at.y + 2, z }, { x: at.x, y: at.y + 2, z: at.z }]))) continue
        climbed = (yield* walkTo({ x, y: at.y + 1, z }))
        if (climbed) break
      }
      if (!climbed && !interrupted) abandoned ??= 'could not climb out of a shelter shaft'
    }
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
      if (interrupted) return 'construction interrupted'
      const target = yield* resolveTargetedBlock(store, context)
      if (Option.isNone(target) || target.value.adjacentPosition.x !== cell.x || target.value.adjacentPosition.y !== cell.y || target.value.adjacentPosition.z !== cell.z) continue
      yield* requestTargetedBlockPlacement(runtime.state, store, context, item)
      yield* step(idle, 'place')
      if (interrupted) return 'construction interrupted'
      if (isFull(yield* readCell(store, cell.x, cell.y, cell.z))) return undefined
    }
    return 'could not fill shelter wall or roof'
  })

  const attempt = (stand: Cell) => Effect.gen(function* () {
    if (!(yield* dig(stand)) || interrupted) return 'could not dig shelter'
    const position = { x: stand.x, y: stand.y - DEPTH, z: stand.z }
    for (const cell of shellCells(position.x, position.y, position.z)) {
      if (isFull(yield* readCell(store, cell.x, cell.y, cell.z))) continue
      const failure = yield* fill(cell)
      if (failure !== undefined) return failure
    }
    return (yield* isShelterSealed(store, position)) ? position : 'shelter shell is not closed'
  })

  const ruledOut = new Map<string, Cell>()
  const fluids = new Set<string>()
  /** Add what the bot can see from where it stands to what it remembers. */
  const seen = new Map<string, Reading>()
  const look = Effect.gen(function* () {
    const frame = yield* runtime.observe
    const player = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
    const view = yield* observeForAutopilot({ tick: frame.tick, pose: player.state.pose, storage: yield* storage, vitals: (yield* runtime.state.survivalHunger.snapshot).vitals, time: frame.time, goals: {}, entities: [], getBlock: store.getBlock })
    for (const { position, block } of view.blocks) seen.set(cellKey(position.x, position.y, position.z), classify(block))
    return view.pose.feetPosition
  })

  /** Walk to a viewpoint, stopping as soon as a column worth trying comes into sight. False when stopped that way. */
  const walkTowards = (x: number, z: number) => Effect.gen(function* () {
    let current = yield* runtime.observe
    return yield* walk(WALK_TICK_LIMIT, (tick) => Effect.gen(function* () {
      if (abandoned !== undefined || interrupted) return false
      const dx = x - current.pose.feetPosition.x, dz = z - current.pose.feetPosition.z
      if (Math.hypot(dx, dz) < 1) return true
      // Flat ground is only visible a couple of blocks out, so looking on arrival alone would miss most of it.
      if (tick % 3 === 2 && chooseColumn(seen, fluids, yield* look, ruledOut, shafts) !== undefined) return false
      const blocked = tick > 0 && Math.hypot(current.velocity.x, current.velocity.z) < 0.1
      current = yield* step({ ...idle, movement: { forward: 1, strafe: 0 }, jump: current.grounded && blocked, viewpoint: { yawRadians: Math.atan2(-dx, -dz), pitchRadians: 0 } }, 'move')
      return undefined
    }), true)
  })

  const startFrame = yield* runtime.observe
  const start = startFrame.pose.feetPosition
  traceSearch('start', { tick: startFrame.tick, position: start, finishAfterDusk, hasOnTick: onTick !== undefined, hasOnInterrupt: onInterrupt !== undefined, maxInterruptions })
  const viewpoints = VIEWPOINTS.map((offset) => ({ x: start.x + offset.x, z: start.z + offset.z }))
  const reasons: string[] = []
  let approach = 0
  for (; approach < MAX_APPROACHES && columns.length < MAX_ATTEMPTS && abandoned === undefined; approach += 1) {
    if (interrupted) {
      interrupted = false
      if (onInterrupt !== undefined) {
        const before = yield* runtime.observe
        traceSearch('interrupt-before', { tick: before.tick, position: before.pose.feetPosition, approach, interruptions, columns, shafts: [...shafts], ruledOut: [...ruledOut], fluids: [...fluids], seenCount: seen.size, viewpointsRemaining: viewpoints.length })
        yield* onInterrupt()
        const after = yield* runtime.observe
        traceSearch('interrupt-after', { tick: after.tick, position: after.pose.feetPosition, approach, interruptions, columns, shafts: [...shafts], ruledOut: [...ruledOut], fluids: [...fluids], seenCount: seen.size, viewpointsRemaining: viewpoints.length })
      }
      yield* climbOut
      if (interrupted || abandoned !== undefined) { approach -= 1; continue }
    }
    const feet = yield* look
    traceSearch('approach', { approach, feet, columns: columns.length, seenCount: seen.size, ruledOutCount: ruledOut.size, fluidsCount: fluids.size, viewpointsRemaining: viewpoints.length })
    const stand = chooseColumn(seen, fluids, feet, ruledOut, shafts, process.env['E7_SEARCH_DIAGNOSTICS'] === '1')
    traceSearch('selected', { approach, stand: stand ?? null })
    if (stand === undefined) {
      const viewpoint = viewpoints[0]
      if (viewpoint === undefined) { traceSearch('viewpoints-exhausted', { approach }); break }
      const passed = yield* walkTowards(viewpoint.x, viewpoint.z)
      traceSearch('viewpoint', { approach, viewpoint, passed, interrupted, abandoned })
      if (passed) viewpoints.shift()
      if (interrupted) { approach -= 1; continue }
      yield* climbOut
      if (interrupted) approach -= 1
      continue
    }
    const reached = yield* walkTo(stand)
    traceSearch('walk-to', { approach, stand, reached, interrupted, abandoned })
    if (interrupted) { approach -= 1; continue }
    yield* climbOut
    if (interrupted) { approach -= 1; continue }
    ruledOut.set(columnKey(stand), stand)
    if (!reached || abandoned !== undefined || !(yield* isDiggable(store, stand, fluids))) continue
    columns.push(stand)
    const result = yield* attempt(stand)
    if (interrupted) {
      columns.pop()
      approach -= 1
      continue
    }
    if (typeof result !== 'string' && abandoned === undefined) return { status: 'closed' as const, reason: '', operations, columns, position: result }
    if (typeof result === 'string') reasons.push(result)
    if (columns.length < MAX_ATTEMPTS) yield* climbOut
  }
  const endFrame = yield* runtime.observe
  traceSearch('end', { tick: endFrame.tick, position: endFrame.pose.feetPosition, approach, maxApproaches: MAX_APPROACHES, columns, maxAttempts: MAX_ATTEMPTS, abandoned, viewpointsRemaining: viewpoints.length, interruptions, reasons })
  if (columns.length < MAX_ATTEMPTS) reasons.push('no suitable shelter column')
  return { status: 'unmeasurable' as const, reason: abandoned ?? reasons.join('; '), operations, columns }
})
