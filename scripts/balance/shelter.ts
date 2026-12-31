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

type Reading = 'full' | 'open' | 'obstacle' | 'fluid' | 'unbreakable' | 'unknown'
const classify = (block: Parameters<typeof blockTypeOfId>[0]): Reading => {
  const type = Result.getOrThrow(blockTypeOfId(block))
  const properties = Result.getOrUndefined(resolvedBlockOfId(block))?.properties
  if (type === 'water' || type === 'lava' || (properties !== undefined && properties.fluid !== 'none')) return 'fluid'
  if (type === 'bedrock') return 'unbreakable'
  if (properties === undefined) return 'unknown'
  return properties.collisionShape === 'full' ? 'full' : properties.collisionShape === 'none' ? 'open' : 'obstacle'
}
const readCell = (store: ChunkStoreApi, x: number, y: number, z: number) => Effect.map(store.getBlock(blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z))), (reading): Reading => reading._tag === 'Block' ? classify(reading.block) : 'unknown')
const isFull = (reading: Reading): boolean => reading === 'full' || reading === 'unbreakable'
const dryFooting = (store: ChunkStoreApi, { x, y, z }: Cell) => Effect.gen(function* () {
  const floor = yield* readCell(store, x, y - 1, z)
  const feet = yield* readCell(store, x, y, z)
  const head = yield* readCell(store, x, y + 1, z)
  return isFull(floor) && feet === 'open' && head === 'open'
})
const inWater = (store: ChunkStoreApi, feet: Cell) => Effect.map(store.getBlock(blockPosition(BlockAxis(Math.floor(feet.x)), BlockAxis(Math.floor(feet.y + 0.001)), BlockAxis(Math.floor(feet.z)))), (reading) => reading._tag === 'Block' && Result.getOrUndefined(blockTypeOfId(reading.block)) === 'water')
type Liquid = 'water' | 'waterlogged' | 'hazard' | 'dry' | 'unknown'
const readLiquid = (store: ChunkStoreApi, x: number, y: number, z: number) => Effect.map(store.getBlock(blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z))), (reading): Liquid => {
  if (reading._tag !== 'Block') return 'unknown'
  const type = Result.getOrUndefined(blockTypeOfId(reading.block))
  const properties = Result.getOrUndefined(resolvedBlockOfId(reading.block))?.properties
  if (type === 'water') return 'water'
  if (properties?.fluid === 'water') return 'waterlogged'
  if (type === 'lava' || (properties !== undefined && properties.fluid !== 'none')) return 'hazard'
  return properties === undefined ? 'unknown' : 'dry'
})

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
const isDiggable = (store: ChunkStoreApi, stand: Cell, fluids?: Set<string>) => Effect.gen(function* () {
  const { x, y, z } = stand
  let dry = true
  for (const cell of inspectedCells(stand)) {
    const reading = yield* readCell(store, cell.x, cell.y, cell.z)
    // Remembered, so that neighbouring columns facing the same fluid are not walked to.
    if (reading === 'fluid') fluids?.add(cellKey(cell.x, cell.y, cell.z))
    dry &&= reading !== 'fluid' && reading !== 'unknown'
  }
  if (!dry) return false
  for (let level = y - DEPTH; level < y; level += 1) if ((yield* readCell(store, x, level, z)) !== 'full') return false
  if (!isFull(yield* readCell(store, x, y - DEPTH - 1, z))) return false
  for (const [dx, dz] of CORNERS) if (!isFull(yield* readCell(store, x + dx, y - DEPTH, z + dz))) return false
  for (const [dx, dz] of SIDES) if (isFull(yield* readCell(store, x + dx, y - 1, z + dz))) return true
  return false
})

/**
 * The column to walk to next, chosen from what has been seen: a full block with room to stand on it,
 * no fluid already seen around its shaft, and no earlier shaft in the way.
 */
const chooseColumn = (store: ChunkStoreApi, seen: ReadonlyMap<string, Reading>, fluids: ReadonlySet<string>, feet: Cell, ruledOut: ReadonlyMap<string, Cell>, shafts: ReadonlyMap<string, number>, preflight: boolean) => Effect.gen(function* () {
  const origin = feetCell(feet)
  const stands: Cell[] = [origin]
  for (const [key, reading] of seen) {
    const [x, y, z] = key.split(',').map(Number) as [number, number, number]
    if (reading === 'full' && Math.abs(y + 1 - origin.y) <= 2 && (x !== origin.x || y + 1 !== origin.y || z !== origin.z)) stands.push({ x, y: y + 1, z })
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
  const candidates = stands
    .filter((stand) => !ruledOut.has(columnKey(stand)) && !inspectedCells(stand).some((cell) => { const key = cellKey(cell.x, cell.y, cell.z); return fluids.has(key) || seen.get(key) === 'fluid' }) && !crossesShaft(stand))
    .map((stand) => ({ stand, crowded: crowded(stand), distance: Math.hypot(stand.x + 0.5 - feet.x, stand.z + 0.5 - feet.z) }))
    .sort((a, b) => Number(a.crowded) - Number(b.crowded) || a.distance - b.distance)
  for (const { stand } of candidates) if ((yield* dryFooting(store, stand)) && (!preflight || (yield* isDiggable(store, stand)))) return stand
  return undefined
})

/** A measurement gives up once night has begun; `finishAfterDusk` keeps building through it. */
export const constructShelter = (runtime: HeadlessRuntime, store: ChunkStoreApi, { finishAfterDusk = false, onTick, onInterrupt, maxInterruptions = 100, landingAllowed = () => true }: Readonly<{ finishAfterDusk?: boolean; onTick?: () => Effect.Effect<boolean, unknown>; onInterrupt?: () => Effect.Effect<void, unknown>; maxInterruptions?: number; landingAllowed?: (feet: Cell, target: Cell, tick: number) => boolean }> = {}): Effect.Effect<{ status: 'unmeasurable', reason: string, operations: OperationRecord[], columns: Cell[] } | { status: 'closed', reason: string, operations: OperationRecord[], columns: Cell[], position: { x: number, y: number, z: number } }, unknown> => Effect.gen(function* () {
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
  let needsLanding = false
  let landingTicks = 0
  let landingRoutes = 0
  let landedFromWater = false
  let waterSinceLanding = false
  let rebaseViewpoints = false
  const usedHeadings = new Set<number>()
  let probeOrigin: Readonly<{ x: number; z: number }> | undefined
  const failedShores = new Set<string>()
  const initialDimension = (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)).state.pose.feetPosition.dimension

  const step = (input: HeadlessInput, intent: string) => Effect.gen(function* () {
    const before = yield* runtime.observe
    if (intent === 'landing' || before.tick >= 35000 && before.tick < 40000) console.log(JSON.stringify({ type: 'diagnostic-shelter-step', tick: before.tick, intent, input, position: before.pose.feetPosition, grounded: before.grounded, interruptions, maxInterruptions }))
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

  const footing = (initial = false) => Effect.gen(function* () {
    const frame = yield* runtime.observe
    const { dimension } = (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)).state.pose.feetPosition
    const feet = frame.pose.feetPosition
    const cell = feetCell(feet)
    if (dimension !== initialDimension) return { kind: 'dimension' as const, frame, cell, swimming: false, physicalDry: false, physicalUsable: false }
    const floor = yield* readCell(store, cell.x, cell.y - 1, cell.z)
    const atFeet = yield* readCell(store, cell.x, cell.y, cell.z)
    const head = yield* readCell(store, cell.x, cell.y + 1, cell.z)
    const feetLiquid = yield* readLiquid(store, Math.floor(feet.x), Math.floor(feet.y), Math.floor(feet.z))
    const headLiquid = yield* readLiquid(store, cell.x, cell.y + 1, cell.z)
    const physicalFeet = yield* readLiquid(store, Math.floor(feet.x), Math.floor(feet.y + 0.1), Math.floor(feet.z))
    const physicalEyes = yield* readLiquid(store, Math.floor(feet.x), Math.floor(feet.y + EYE_LEVEL_OFFSET), Math.floor(feet.z))
    const samples = [feetLiquid, headLiquid, physicalFeet, physicalEyes]
    const swimming = physicalFeet === 'water' || physicalEyes === 'water'
    const physicalDry = physicalFeet === 'dry' && physicalEyes === 'dry'
    const physicalUsable = (physicalFeet === 'dry' || physicalFeet === 'water') && (physicalEyes === 'dry' || physicalEyes === 'water')
    if (samples.includes('hazard')) return { kind: 'hazard' as const, frame, cell, swimming, physicalDry, physicalUsable }
    const dry = isFull(floor) && atFeet === 'open' && head === 'open' && physicalDry && atHeight(feet.y, cell.y)
    if (dry && (frame.grounded || initial)) return { kind: 'land' as const, frame, cell, swimming, physicalDry, physicalUsable }
    const floorLiquid = yield* readLiquid(store, cell.x, cell.y - 1, cell.z)
    if (feetLiquid === 'water' || swimming || (!frame.grounded && floorLiquid === 'water' && atFeet === 'open' && head === 'open' && physicalDry)) return { kind: 'water' as const, frame, cell, swimming, physicalDry, physicalUsable }
    return { kind: 'uncertain' as const, frame, cell, swimming, physicalDry, physicalUsable }
  })

  const walk = (limit: number, next: (tick: number) => Effect.Effect<boolean | undefined, unknown>, exhausted: boolean) => Effect.gen(function* () {
    const result = yield* walkLoop(runtime, stores, limit, next, () => onTick !== undefined && !interrupted && abandoned === undefined && interruptions < maxInterruptions)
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
  const watchFooting = Effect.gen(function* () {
    const state = yield* footing()
    if (state.kind === 'water') { needsLanding = true; waterSinceLanding = true }
    else if (state.kind === 'dimension') abandoned = 'shelter dimension changed'
    else if (state.kind === 'hazard') abandoned = 'dangerous fluid during shelter landing'
    return needsLanding || abandoned !== undefined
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
        if (yield* watchFooting) return false
        return undefined
      }
      const blocked = tick > 0 && speed < 0.1
      current = yield* step({
        ...idle,
        movement: { forward: Math.min(1, distance / WALK_BLOCKS_PER_TICK), strafe: 0 },
        jump: (yield* inWater(store, current.pose.feetPosition)) || (current.grounded && (stand.y > y + 0.5 || blocked)),
        viewpoint: { yawRadians: Math.atan2(-dx, -dz), pitchRadians: 0 },
      }, 'move')
      if (yield* watchFooting) return false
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
      while (true) {
        const reading = yield* readCell(store, x, y, z)
        if (reading === 'fluid' || reading === 'unknown') { yield* requestBlockMining(runtime.state, null); return false }
        if (reading !== 'full') break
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
        if (interrupted || abandoned !== undefined) return
        let grounded = false
        for (let wait = 0; wait <= 20; wait += 1) {
          const state = yield* footing()
          if (state.kind === 'water') { needsLanding = true; waterSinceLanding = true; return }
          if (state.kind === 'dimension' || state.kind === 'hazard') { abandoned = 'unsafe shelter shaft'; return }
          const feet = yield* readCell(store, state.cell.x, state.cell.y, state.cell.z)
          const head = yield* readCell(store, state.cell.x, state.cell.y + 1, state.cell.z)
          if (feet !== 'open' || head !== 'open') { abandoned = 'unsafe shelter shaft'; return }
          if (state.kind === 'land') { grounded = true; break }
          if (wait === 20) break
          yield* step(idle, 'fall')
          if (interrupted || abandoned !== undefined) return
        }
        if (!grounded) { abandoned = 'dry footing could not be confirmed'; return }
        const current = feetCell((yield* runtime.observe).pose.feetPosition)
        if (current.y >= surface) { climbingSurface = undefined; return }
        const x = current.x + dx, z = current.z + dz
        if (!isFull(yield* readCell(store, x, current.y, z))) continue
        const cells = [{ x, y: current.y + 1, z }, { x, y: current.y + 2, z }, { x: current.x, y: current.y + 2, z: current.z }]
        let safe = true
        for (const cell of cells) { const reading = yield* readCell(store, cell.x, cell.y, cell.z); if (reading === 'fluid' || reading === 'unknown') safe = false }
        if (!safe || !(yield* mine(cells))) continue
        climbed = (yield* walkTo({ x, y: current.y + 1, z }))
        if (needsLanding) return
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
  const observe = Effect.gen(function* () {
    const frame = yield* runtime.observe
    const player = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
    return yield* observeForAutopilot({ tick: frame.tick, pose: player.state.pose, storage: yield* storage, vitals: (yield* runtime.state.survivalHunger.snapshot).vitals, time: frame.time, goals: {}, entities: [], getBlock: store.getBlock })
  })
  const look = Effect.gen(function* () {
    const view = yield* observe
    for (const { position, block } of view.blocks) seen.set(cellKey(position.x, position.y, position.z), classify(block))
    return view.pose.feetPosition
  })

  const shore = Effect.gen(function* () {
    const view = yield* observe
    const feet = view.pose.feetPosition
    const candidates = view.blocks.flatMap(({ position, block }) => {
      const cell = { x: position.x, y: position.y + 1, z: position.z }
      return isFull(classify(block)) && Math.abs(cell.y - feet.y) <= 2 && !failedShores.has(cellKey(cell.x, cell.y, cell.z)) ? [cell] : []
    }).sort((a, b) => Math.hypot(a.x + 0.5 - feet.x, a.z + 0.5 - feet.z) - Math.hypot(b.x + 0.5 - feet.x, b.z + 0.5 - feet.z) || Math.abs(a.y - feet.y) - Math.abs(b.y - feet.y) || a.x - b.x || a.y - b.y || a.z - b.z)
    let fallback: Cell | undefined
    for (const cell of candidates) {
      if (!(yield* dryFooting(store, cell))) continue
      fallback ??= cell
      if (landingAllowed(feet, { x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5 }, view.tick)) return { preferred: cell, fallback }
    }
    return { preferred: undefined, fallback }
  })

  const clearAhead = (feet: Cell, dx: number, dz: number, physicalDry: boolean) => Effect.gen(function* () {
    const distance = Math.hypot(dx, dz)
    const endX = feet.x + (distance === 0 ? 0 : dx / distance * 0.35)
    const endZ = feet.z + (distance === 0 ? 0 : dz / distance * 0.35)
    let blocked = false
    for (let x = Math.floor(Math.min(feet.x, endX) - 0.3); x <= Math.floor(Math.max(feet.x, endX) + 0.3); x += 1) {
      for (let y = Math.floor(feet.y); y <= Math.floor(feet.y + 1.8 + (physicalDry ? 0.6 : 0) - 0.000001); y += 1) {
        for (let z = Math.floor(Math.min(feet.z, endZ) - 0.3); z <= Math.floor(Math.max(feet.z, endZ) + 0.3); z += 1) {
          const liquid = yield* readLiquid(store, x, y, z)
          if (liquid === 'unknown' || liquid === 'hazard') return 'invalid' as const
          if (y <= Math.floor(feet.y + 1.8 - 0.000001) && liquid !== 'water' && (yield* readCell(store, x, y, z)) !== 'open') blocked = true
        }
      }
    }
    return blocked ? 'blocked' as const : 'clear' as const
  })

  const headings = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]] as const
  type Route = { readonly kind: 'shore'; readonly cell: Cell } | { readonly kind: 'probe'; readonly x: number; readonly z: number; readonly preferred: boolean }
  const travel = (route: Route, start: Cell) => Effect.gen(function* () {
    const tx = route.kind === 'shore' ? route.cell.x + 0.5 : route.x
    const tz = route.kind === 'shore' ? route.cell.z + 0.5 : route.z
    const startDistance = Math.hypot(tx - start.x, tz - start.z)
    const unitX = startDistance === 0 ? 0 : (tx - start.x) / startDistance
    const unitZ = startDistance === 0 ? 0 : (tz - start.z) / startDistance
    let best = route.kind === 'shore' ? startDistance : 0
    let bestY = start.y
    let lastProgress = 0
    let lastLook = { x: start.x, y: Math.floor(start.y), z: start.z }
    yield* walk(1200, (tick) => Effect.gen(function* () {
      if (abandoned !== undefined || interrupted) return false
      const current = yield* footing()
      if (current.kind === 'land') return true
      if (current.kind === 'dimension' || current.kind === 'hazard' || landingTicks >= 3200) return false
      if (!current.physicalUsable) return false
      const feet = current.frame.pose.feetPosition
      const dx = tx - feet.x, dz = tz - feet.z
      const distance = Math.hypot(dx, dz)
      if (route.kind === 'shore' && (tick % 20 === 0 || distance <= CENTERED) && !(yield* dryFooting(store, route.cell))) return false
      if (route.kind === 'probe') {
        if (distance < 1) return false
        if (tick > 0 && tick % 20 === 0 && (Math.hypot(feet.x - lastLook.x, feet.z - lastLook.z) >= 0.5 || Math.floor(feet.y) !== lastLook.y)) {
          lastLook = { x: feet.x, y: Math.floor(feet.y), z: feet.z }
          const found = yield* shore
          if (found.preferred !== undefined || !route.preferred && found.fallback !== undefined) return false
        }
      }
      const progress = route.kind === 'shore' ? best - distance : (feet.x - start.x) * unitX + (feet.z - start.z) * unitZ - best
      if (progress >= 0.25) { best = route.kind === 'shore' ? distance : best + progress; lastProgress = tick }
      const clearance = yield* clearAhead(feet, dx, dz, current.physicalDry)
      if (clearance === 'invalid') return false
      if (route.kind === 'shore' && current.swimming && clearance === 'blocked' && feet.y >= bestY + 0.25) { bestY = feet.y; lastProgress = tick }
      if (tick - lastProgress >= 100) return false
      const stop = (current.swimming && clearance === 'blocked') || (route.kind === 'shore' && distance <= CENTERED && !current.frame.grounded)
      yield* step({ ...idle, movement: { forward: stop ? 0 : Math.min(1, distance / WALK_BLOCKS_PER_TICK), strafe: 0 }, jump: current.swimming, viewpoint: { yawRadians: Math.atan2(-dx, -dz), pitchRadians: 0 } }, 'landing')
      landingTicks += 1
      return undefined
    }), false)
  })
  const land = (initial: boolean) => Effect.gen(function* () {
    let first = initial
    let settleTicks = 0
    while (true) {
      if (abandoned !== undefined) return abandoned
      if (interrupted) {
        interrupted = false
        if (onInterrupt !== undefined) yield* onInterrupt()
        first = false
      }
      const state = yield* footing(first)
      first = false
      if (state.kind === 'land') {
        if (waterSinceLanding) { landedFromWater = true; rebaseViewpoints = true; waterSinceLanding = false }
        return undefined
      }
      if (state.kind === 'dimension') return 'shelter dimension changed'
      if (state.kind === 'hazard') return 'dangerous fluid during shelter landing'
      if (landingTicks >= 3200) return 'shelter landing budget exhausted'
      if (state.kind === 'uncertain') {
        if (settleTicks >= 20) return 'dry footing could not be confirmed'
        yield* step(idle, 'landing')
        landingTicks += 1
        settleTicks += 1
        continue
      }
      waterSinceLanding = true
      settleTicks = 0
      if (landingRoutes >= 32) return 'shelter landing budget exhausted'
      const target = yield* shore
      const diagnosticView = yield* observe
      const diagnosticFeet = diagnosticView.pose.feetPosition
      let shoreCandidates = 0, preferredShores = 0
      for (const { position, block } of diagnosticView.blocks) {
        const cell = { x: position.x, y: position.y + 1, z: position.z }
        if (!isFull(classify(block)) || Math.abs(cell.y - diagnosticFeet.y) > 2 || failedShores.has(cellKey(cell.x, cell.y, cell.z)) || !(yield* dryFooting(store, cell))) continue
        shoreCandidates += 1
        if (landingAllowed(diagnosticFeet, { x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5 }, diagnosticView.tick)) preferredShores += 1
      }
      const diagnosticOrigin = probeOrigin ?? { x: diagnosticFeet.x, z: diagnosticFeet.z }
      const diagnosticProbes = headings.flatMap((direction, index) => {
        if (usedHeadings.has(index)) return []
        const scale = 24 / Math.hypot(direction[0], direction[1])
        return [{ x: diagnosticOrigin.x + direction[0] * scale, y: diagnosticFeet.y, z: diagnosticOrigin.z + direction[1] * scale }]
      })
      const diagnosticCounts = { shoreCandidates, preferredShores, probeCandidates: diagnosticProbes.length, preferredProbes: diagnosticProbes.filter((candidate) => landingAllowed(diagnosticFeet, candidate, diagnosticView.tick)).length }
      let route: Route
      if (target.preferred !== undefined) route = { kind: 'shore', cell: target.preferred }
      else {
        const origin = probeOrigin ??= { x: state.frame.pose.feetPosition.x, z: state.frame.pose.feetPosition.z }
        const available = headings.flatMap((direction, index) => {
          if (usedHeadings.has(index)) return []
          const scale = 24 / Math.hypot(direction[0], direction[1])
          const candidate = { x: origin.x + direction[0] * scale, z: origin.z + direction[1] * scale }
          return [{ candidate, index, preferred: landingAllowed(state.frame.pose.feetPosition, { ...candidate, y: state.frame.pose.feetPosition.y }, state.frame.tick) }]
        })
        const preferred = available.find((candidate) => candidate.preferred)
        const chosen = preferred ?? (target.fallback === undefined ? available[0] : undefined)
        if (chosen !== undefined) {
          usedHeadings.add(chosen.index)
          route = { kind: 'probe', ...chosen.candidate, preferred: chosen.preferred }
        } else if (target.fallback !== undefined) route = { kind: 'shore', cell: target.fallback }
        else {
          console.log(JSON.stringify({ type: 'diagnostic-landing-choice', tick: diagnosticView.tick, position: diagnosticFeet, ...diagnosticCounts, chosen: null, landingRoutes }))
          return 'no reachable dry shore'
        }
      }
      console.log(JSON.stringify({ type: 'diagnostic-landing-choice', tick: diagnosticView.tick, position: diagnosticFeet, ...diagnosticCounts, chosen: route, landingRoutes }))
      landingRoutes += 1
      yield* travel(route, state.frame.pose.feetPosition)
      if (abandoned !== undefined) return abandoned
      if (interrupted) continue
      const after = yield* footing()
      if (after.kind === 'land') {
        if (waterSinceLanding) { landedFromWater = true; rebaseViewpoints = true; waterSinceLanding = false }
        return undefined
      }
      if (after.kind === 'dimension') return 'shelter dimension changed'
      if (after.kind === 'hazard') return 'dangerous fluid during shelter landing'
      if (landingTicks >= 3200) return 'shelter landing budget exhausted'
      if (route.kind === 'shore') failedShores.add(cellKey(route.cell.x, route.cell.y, route.cell.z))
    }
  })

  /** Walk to a viewpoint, stopping as soon as a column worth trying comes into sight. False when stopped that way. */
  const walkTowards = (x: number, z: number) => Effect.gen(function* () {
    let current = yield* runtime.observe
    return yield* walk(WALK_TICK_LIMIT, (tick) => Effect.gen(function* () {
      if (abandoned !== undefined || interrupted) return false
      const dx = x - current.pose.feetPosition.x, dz = z - current.pose.feetPosition.z
      if (Math.hypot(dx, dz) < 1) return true
      // Flat ground is only visible a couple of blocks out, so looking on arrival alone would miss most of it.
      if (tick % 3 === 2 && (yield* chooseColumn(store, seen, fluids, yield* look, ruledOut, shafts, landedFromWater)) !== undefined) return false
      const blocked = tick > 0 && Math.hypot(current.velocity.x, current.velocity.z) < 0.1
      current = yield* step({ ...idle, movement: { forward: 1, strafe: 0 }, jump: (yield* inWater(store, current.pose.feetPosition)) || (current.grounded && blocked), viewpoint: { yawRadians: Math.atan2(-dx, -dz), pitchRadians: 0 } }, 'move')
      if (yield* watchFooting) return false
      return undefined
    }), true)
  })

  const landingFailure = yield* land(true)
  if (landingFailure !== undefined) return { status: 'unmeasurable' as const, reason: landingFailure, operations, columns }
  const makeViewpoints = (start: Cell) => VIEWPOINTS.map((offset) => ({ x: start.x + offset.x, z: start.z + offset.z }))
  let viewpoints = makeViewpoints((yield* runtime.observe).pose.feetPosition)
  let viewpointIndex = 0
  rebaseViewpoints = false
  const reasons: string[] = []
  for (let approach = 0; approach < MAX_APPROACHES && columns.length < MAX_ATTEMPTS && abandoned === undefined; approach += 1) {
    let resumed = false
    if (interrupted) {
      interrupted = false
      if (onInterrupt !== undefined) yield* onInterrupt()
      yield* climbOut
      if (interrupted || abandoned !== undefined) { approach -= 1; continue }
      resumed = true
    }
    if (needsLanding || resumed) {
      needsLanding = false
      const failure = yield* land(false)
      if (failure !== undefined) return { status: 'unmeasurable' as const, reason: failure, operations, columns }
      if (rebaseViewpoints) { viewpoints = makeViewpoints((yield* runtime.observe).pose.feetPosition); rebaseViewpoints = false }
    }
    const stand = yield* chooseColumn(store, seen, fluids, yield* look, ruledOut, shafts, landedFromWater)
    if (stand === undefined) {
      const viewpoint = viewpoints[viewpointIndex]
      if (viewpoint === undefined) break
      const passed = yield* walkTowards(viewpoint.x, viewpoint.z)
      if (interrupted) { approach -= 1; continue }
      if (needsLanding) continue
      if (passed) viewpointIndex += 1
      yield* climbOut
      if (interrupted) approach -= 1
      continue
    }
    const reached = yield* walkTo(stand)
    if (interrupted) { approach -= 1; continue }
    if (needsLanding) continue
    yield* climbOut
    if (interrupted) { approach -= 1; continue }
    if (needsLanding) continue
    const actual = yield* footing()
    if (actual.kind === 'water') { needsLanding = true; waterSinceLanding = true; continue }
    const feet = actual.frame.pose.feetPosition
    const centered = Math.hypot(stand.x + 0.5 - feet.x, stand.z + 0.5 - feet.z) <= CENTERED && atHeight(feet.y, stand.y) && actual.frame.grounded && Math.hypot(actual.frame.velocity.x, actual.frame.velocity.z) < 0.1
    ruledOut.set(columnKey(stand), stand)
    if (!reached || abandoned !== undefined || actual.kind !== 'land' || !centered || !(yield* isDiggable(store, stand, fluids))) continue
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
  if (columns.length < MAX_ATTEMPTS) reasons.push('no suitable shelter column')
  return { status: 'unmeasurable' as const, reason: abandoned ?? reasons.join('; '), operations, columns }
})
