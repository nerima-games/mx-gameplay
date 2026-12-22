import { describe, expect, it } from '@effect/vitest'
import { Effect, Result } from 'effect'
import {
  BlockAxis,
  MapId,
  PositionAxis,
  StackCount,
  position,
  type Dimension,
  type Position,
} from '@nerima-games/mc-kernel'
import {
  MapColor,
  hotbarSlotIndex,
  itemStack,
  type InventoryCarriedSlot,
  type MapError,
  type MapView,
  type TimeState,
  type WorldSpawn,
} from '@nerima-games/mc-sim'
import {
  getCompassView,
  getHeldToolView,
  type HeldToolObservationPort,
  type HeldToolPlayerSnapshot,
  type HeldToolSnapshot,
} from '../src/application/held-tool-observation.js'
import {
  initialSpyglassUse,
  type SpyglassUseState,
} from '../src/domain/interactions/spyglass-use.js'

const pos = (x: number, y: number, z: number): Position =>
  position(PositionAxis(x), PositionAxis(y), PositionAxis(z))

type HeldItem = Parameters<typeof itemStack>[0]

const stack = (item: HeldItem, mapId?: number): InventoryCarriedSlot => {
  const built = Result.getOrThrow(itemStack(item, StackCount(1)))
  if (mapId === undefined) return built
  return { ...built, components: { ...built.components, mapId: MapId(mapId) } }
}

const inventoryWith = (
  items: Readonly<Record<number, InventoryCarriedSlot>>,
): ReadonlyArray<InventoryCarriedSlot> => {
  const slots: Array<InventoryCarriedSlot> = Array.from({ length: 36 }, () => undefined)
  for (const [selection, held] of Object.entries(items)) {
    slots[hotbarSlotIndex(Number(selection))] = held
  }
  return slots
}

const player = (overrides: Partial<HeldToolPlayerSnapshot> = {}): HeldToolPlayerSnapshot => ({
  dimension: 'overworld',
  position: pos(0, 64, 0),
  yawRadians: 0,
  ...overrides,
})

const snapshotWith = (overrides: Partial<HeldToolSnapshot> = {}): HeldToolSnapshot => ({
  player: player(),
  heldSlotIndex: 27,
  inventorySlots: inventoryWith({}),
  time: { ticks: 12_000, dayLengthTicks: 24_000 },
  spyglass: initialSpyglassUse(),
  ...overrides,
})

const portWith = (snapshot: HeldToolSnapshot): HeldToolObservationPort => ({
  snapshot: Effect.succeed(snapshot),
  getMap: () => Effect.die(new Error('getMap must not be called')),
  getWorldSpawn: () => Effect.die(new Error('getWorldSpawn must not be called')),
})

const viewOf = (snapshot: HeldToolSnapshot, port: Partial<HeldToolObservationPort> = {}) =>
  getHeldToolView({ ...portWith(snapshot), ...port })

const mapView = (id: number): MapView => ({
  id: MapId(id),
  dimension: 'overworld',
  center: { x: BlockAxis(10), z: BlockAxis(-4) },
  scale: 2,
  pixels: [null, MapColor(3)],
})

const pointAtYaw = (origin: Position, yawRadians: number, distance = 10): Position =>
  position(
    PositionAxis(origin.x - Math.sin(yawRadians) * distance),
    PositionAxis(origin.y),
    PositionAxis(origin.z - Math.cos(yawRadians) * distance),
  )

const expectTargetMatchesDirection = (
  view: ReturnType<typeof getCompassView>,
  origin: Position,
  target: Position,
  yawRadians: number,
) => {
  if (Result.isFailure(view)) throw view.failure
  expect(view.success.kind).toBe('target')
  if (view.success.kind !== 'target') return
  expect(view.success.target).toBe(target)
  const dx = target.x - origin.x
  const dz = target.z - origin.z
  const length = Math.hypot(dx, dz)
  const heading = yawRadians + view.success.bearingRadians
  expect(-Math.sin(heading)).toBeCloseTo(dx / length, 10)
  expect(-Math.cos(heading)).toBeCloseTo(dz / length, 10)
}

describe('held tool observation', () => {
  it.effect('reads the storage index in either layout', () => Effect.gen(function* () {
    const inventorySlots = [...inventoryWith({ 0: stack('spyglass') })]
    inventorySlots[0] = stack('clock')
    expect((yield* viewOf(snapshotWith({ inventorySlots, heldSlotIndex: 0 }))).kind).toBe('clock')
    expect((yield* viewOf(snapshotWith({ inventorySlots, heldSlotIndex: 27 }))).kind).toBe('spyglass')
  }))
  it.effect('returns none for an empty selected slot even when another slot holds a tool', () =>
    Effect.gen(function* () {
      const snapshot = snapshotWith({
        heldSlotIndex: 30,
        inventorySlots: inventoryWith({ 0: stack('filled_map', 7), 1: stack('compass') }),
      })
      expect(yield* viewOf(snapshot)).toStrictEqual({ kind: 'none' })
    }),
  )

  it.effect('returns none for a held item that has no tool view', () =>
    Effect.gen(function* () {
      const snapshot = snapshotWith({ inventorySlots: inventoryWith({ 0: stack('stone') }) })
      expect(yield* viewOf(snapshot)).toStrictEqual({ kind: 'none' })
    }),
  )

  it.effect('reads the selected hotbar slot rather than another slot holding a different tool', () =>
    Effect.gen(function* () {
      const map = mapView(7)
      const snapshot = snapshotWith({
        heldSlotIndex: 31,
        inventorySlots: inventoryWith({ 0: stack('compass'), 4: stack('filled_map', 7) }),
      })
      const view = yield* viewOf(snapshot, { getMap: () => Effect.succeed(map) })
      expect(view).toStrictEqual({ kind: 'map', map, player: snapshot.player.position })
    }),
  )

  it.effect('returns the map view untouched with the snapshot player position', () =>
    Effect.gen(function* () {
      const map = mapView(7)
      const at = pos(1.5, 64, -2.5)
      const snapshot = snapshotWith({
        player: player({ position: at }),
        spyglass: { active: true },
        inventorySlots: inventoryWith({ 0: stack('filled_map', 7) }),
      })
      let requested: MapId | undefined
      const view = yield* viewOf(snapshot, {
        getMap: (id) => {
          requested = id
          return Effect.succeed(map)
        },
      })
      expect(requested).toBe(MapId(7))
      expect(view).toStrictEqual({ kind: 'map', map, player: at })
      if (view.kind === 'map') expect(view.map).toBe(map)
    }),
  )

  it.effect('reports a filled map without a map id instead of returning a map view', () =>
    Effect.gen(function* () {
      const snapshot = snapshotWith({ inventorySlots: inventoryWith({ 0: stack('filled_map') }) })
      const error = yield* Effect.flip(viewOf(snapshot))
      expect(error).toStrictEqual({ kind: 'map-id-missing' })
    }),
  )

  it.effect('propagates every map service failure instead of reporting a successful view', () =>
    Effect.gen(function* () {
      const snapshot = snapshotWith({ inventorySlots: inventoryWith({ 0: stack('filled_map', 7) }) })
      for (const kind of ['invalid', 'not-found', 'unavailable', 'conflict'] as const) {
        const error = yield* Effect.flip(viewOf(snapshot, {
          getMap: (): Effect.Effect<MapView, MapError> => Effect.fail({ kind }),
        }))
        expect(error).toStrictEqual({ kind: 'map-unavailable', error: { kind } })
      }
    }),
  )

  it.effect('returns a target needle for a held compass in the overworld', () =>
    Effect.gen(function* () {
      const at = pos(0, 64, 0)
      const spawn: WorldSpawn = { dimension: 'overworld', position: pos(0, 64, -10) }
      const snapshot = snapshotWith({
        player: player({ position: at }),
        spyglass: { active: true },
        inventorySlots: inventoryWith({ 0: stack('compass') }),
      })
      const view = yield* viewOf(snapshot, { getWorldSpawn: () => Effect.succeed(spawn) })
      expect(view.kind).toBe('compass')
      if (view.kind !== 'compass' || view.compass.kind !== 'target') {
        throw new Error('expected a target compass')
      }
      expect(view.compass.target).toBe(spawn.position)
      expect(view.compass.bearingRadians).toBeCloseTo(0, 10)
    }),
  )

  it.effect('spins the compass in the nether and the end without reading the world spawn', () =>
    Effect.gen(function* () {
      for (const dimension of ['nether', 'end'] as const) {
        const snapshot = snapshotWith({
          player: player({ dimension }),
          inventorySlots: inventoryWith({ 0: stack('compass') }),
        })
        const view = yield* viewOf(snapshot)
        expect(view).toStrictEqual({ kind: 'compass', compass: { kind: 'spinning' } })
      }
    }),
  )

  it.effect('reports an unknown world spawn instead of inventing a compass target', () =>
    Effect.gen(function* () {
      const snapshot = snapshotWith({ inventorySlots: inventoryWith({ 0: stack('compass') }) })
      const error = yield* Effect.flip(viewOf(snapshot, {
        getWorldSpawn: () => Effect.fail({ kind: 'unknown' }),
      }))
      expect(error).toStrictEqual({
        kind: 'world-spawn-unavailable',
        error: { kind: 'unknown' },
      })
    }),
  )

  it.effect('does not point at a world spawn recorded in another dimension', () =>
    Effect.gen(function* () {
      const snapshot = snapshotWith({ inventorySlots: inventoryWith({ 0: stack('compass') }) })
      const error = yield* Effect.flip(viewOf(snapshot, {
        getWorldSpawn: () => Effect.succeed({
          dimension: 'nether',
          position: pos(1, 64, 2),
        }),
      }))
      expect(error).toStrictEqual({
        kind: 'world-spawn-unavailable',
        error: { kind: 'unknown' },
      })
    }),
  )

  it.effect('derives the overworld clock fraction from the snapshot ticks and day length', () =>
    Effect.gen(function* () {
      for (const [ticks, dayLengthTicks, expected] of [
        [12_000, 24_000, 0.5],
        [1_500, 6_000, 0.25],
        [30_000, 24_000, 0.25],
      ] as const) {
        const snapshot = snapshotWith({
          time: { ticks, dayLengthTicks } satisfies TimeState,
          inventorySlots: inventoryWith({ 0: stack('clock') }),
        })
        const view = yield* viewOf(snapshot)
        expect(view.kind).toBe('clock')
        if (view.kind === 'clock' && view.clock.kind === 'time') {
          expect(view.clock.dayFraction).toBeCloseTo(expected, 12)
        } else {
          throw new Error('expected a timed clock view')
        }
      }
    }),
  )

  it.effect('spins the clock in the nether and the end', () =>
    Effect.gen(function* () {
      for (const dimension of ['nether', 'end'] as const) {
        const snapshot = snapshotWith({
          player: player({ dimension }),
          inventorySlots: inventoryWith({ 0: stack('clock') }),
        })
        const view = yield* viewOf(snapshot)
        expect(view).toStrictEqual({ kind: 'clock', clock: { kind: 'spinning' } })
      }
    }),
  )

  it.effect('reports the spyglass active input only when a spyglass is selected', () =>
    Effect.gen(function* () {
      for (const active of [true, false]) {
        const snapshot = snapshotWith({
          spyglass: { active } satisfies SpyglassUseState,
          inventorySlots: inventoryWith({ 0: stack('spyglass') }),
        })
        const view = yield* viewOf(snapshot)
        expect(view).toStrictEqual({ kind: 'spyglass', active })
      }
    }),
  )

  it.effect('does not reuse a previous view once the selection becomes empty', () =>
    Effect.gen(function* () {
      let current = snapshotWith({
        inventorySlots: inventoryWith({ 0: stack('filled_map', 7) }),
      })
      const port: HeldToolObservationPort = {
        ...portWith(current),
        snapshot: Effect.suspend(() => Effect.succeed(current)),
        getMap: () => Effect.succeed(mapView(7)),
      }
      expect((yield* getHeldToolView(port)).kind).toBe('map')
      current = snapshotWith({ inventorySlots: inventoryWith({}) })
      expect(yield* getHeldToolView(port)).toStrictEqual({ kind: 'none' })
    }),
  )

  it.effect('keeps the snapshot needle and one snapshot read while live player state changes', () =>
    Effect.gen(function* () {
      const start = pos(0, 64, 0)
      const spawnPosition = pos(0, 64, -10)
      const live: {
        dimension: Dimension
        position: Position
        yawRadians: number
        ticks: number
        selectedSlot: 27 | 28
        active: boolean
      } = { dimension: 'overworld', position: start, yawRadians: 0, ticks: 12_000, selectedSlot: 27, active: false }
      let snapshotReads = 0
      const port: HeldToolObservationPort = {
        snapshot: Effect.suspend(() => {
          snapshotReads += 1
          return Effect.succeed(snapshotWith({
            player: player({
              dimension: live.dimension,
              position: live.position,
              yawRadians: live.yawRadians,
            }),
            heldSlotIndex: live.selectedSlot,
            inventorySlots: inventoryWith({
              0: stack('compass'),
              1: stack('clock'),
              2: stack('spyglass'),
            }),
            time: { ticks: live.ticks, dayLengthTicks: 24_000 },
            spyglass: { active: live.active },
          }))
        }),
        getMap: () => Effect.die(new Error('getMap must not be called')),
        getWorldSpawn: () => Effect.suspend(() => {
          live.dimension = 'nether'
          live.position = pos(50, 64, 50)
          live.yawRadians = Math.PI / 2
          live.ticks = 18_000
          live.selectedSlot = 28
          live.active = true
          return Effect.succeed({ dimension: 'overworld', position: spawnPosition })
        }),
      }
      const view = yield* getHeldToolView(port)
      expect(snapshotReads).toBe(1)
      expect(view.kind).toBe('compass')
      if (view.kind !== 'compass' || view.compass.kind !== 'target') {
        throw new Error('expected a target compass')
      }
      expect(view.compass.target).toBe(spawnPosition)
      expect(view.compass.bearingRadians).toBeCloseTo(0, 10)
    }),
  )

  it.effect('keeps the snapshot player position while the live player moves during the map lookup', () =>
    Effect.gen(function* () {
      const start = pos(0, 64, 0)
      const live = { dimension: 'overworld' as Dimension, position: start, yawRadians: 0 }
      let snapshotReads = 0
      const map = mapView(7)
      const port: HeldToolObservationPort = {
        snapshot: Effect.suspend(() => {
          snapshotReads += 1
          return Effect.succeed(snapshotWith({
            player: player({
              dimension: live.dimension,
              position: live.position,
              yawRadians: live.yawRadians,
            }),
            inventorySlots: inventoryWith({ 0: stack('filled_map', 7) }),
          }))
        }),
        getMap: () => Effect.suspend(() => {
          live.dimension = 'nether'
          live.position = pos(50, 64, 50)
          live.yawRadians = Math.PI
          return Effect.succeed(map)
        }),
        getWorldSpawn: () => Effect.die(new Error('getWorldSpawn must not be called')),
      }
      const view = yield* getHeldToolView(port)
      expect(snapshotReads).toBe(1)
      expect(view).toStrictEqual({ kind: 'map', map, player: start })
    }),
  )
})

describe('getCompassView', () => {
  it.effect('turns a positive bearing the same way as increasing yaw and wraps relative angles', () =>
    Effect.gen(function* () {
      const origin = pos(0, 64, 0)
      const cases = [
        { name: 'north', yaw: 0, target: pos(0, 64, -10), expected: 0 },
        { name: 'east', yaw: 0, target: pos(10, 64, 0), expected: -Math.PI / 2 },
        { name: 'west', yaw: 0, target: pos(-10, 64, 0), expected: Math.PI / 2 },
        {
          name: 'north while facing east',
          yaw: -Math.PI / 2,
          target: pos(0, 64, -10),
          expected: Math.PI / 2,
        },
        {
          name: 'a wrapped target across the yaw seam',
          yaw: 3,
          target: pointAtYaw(origin, -3),
          expected: 2 * Math.PI - 6,
        },
      ]
      for (const testCase of cases) {
        const view = getCompassView(
          player({ position: origin, yawRadians: testCase.yaw }),
          { dimension: 'overworld', position: testCase.target },
        )
        expectTargetMatchesDirection(view, origin, testCase.target, testCase.yaw)
        if (Result.isSuccess(view) && view.success.kind === 'target') {
          expect(view.success.bearingRadians, testCase.name).toBeCloseTo(testCase.expected, 10)
        }
      }
    }),
  )

  it.effect('treats a target directly behind as a half turn', () =>
    Effect.gen(function* () {
      const origin = pos(0, 64, 0)
      const target = pos(0, 64, 10)
      const view = getCompassView(player({ position: origin }), {
        dimension: 'overworld',
        position: target,
      })
      if (Result.isFailure(view) || view.success.kind !== 'target') throw new Error('expected a target')
      expect(Math.abs(view.success.bearingRadians)).toBeCloseTo(Math.PI, 10)
      expectTargetMatchesDirection(view, origin, target, 0)
    }),
  )

  it.effect('spins without a bearing when the player and the spawn share the same horizontal position', () =>
    Effect.gen(function* () {
      const at = pos(3.25, 64, -7.5)
      for (const spawn of [at, pos(3.25, 80, -7.5)]) {
        for (const yawRadians of [0, 0.75]) {
          const view = getCompassView(player({ position: at, yawRadians }), {
            dimension: 'overworld',
            position: spawn,
          })
          expect(Result.isSuccess(view) && view.success).toStrictEqual({ kind: 'spinning' })
        }
      }
    }),
  )

  it.effect('spins just inside half a block and returns a target at half a block and beyond', () =>
    Effect.gen(function* () {
      const origin = pos(0, 64, 0)
      for (const target of [pos(0.499, 64, 0), pos(0.35, 64, 0.35)]) {
        const view = getCompassView(player({ position: origin }), {
          dimension: 'overworld',
          position: target,
        })
        expect(Result.isSuccess(view) && view.success).toStrictEqual({ kind: 'spinning' })
      }
      for (const testCase of [
        { target: pos(0, 64, -0.5), expected: 0 },
        { target: pos(0.5, 64, 0), expected: -Math.PI / 2 },
        { target: pos(0, 64, -0.501), expected: 0 },
      ]) {
        const view = getCompassView(player({ position: origin }), {
          dimension: 'overworld',
          position: testCase.target,
        })
        expectTargetMatchesDirection(view, origin, testCase.target, 0)
        if (Result.isSuccess(view) && view.success.kind === 'target') {
          expect(view.success.bearingRadians).toBeCloseTo(testCase.expected, 10)
        }
      }
    }),
  )

  it.effect('spins outside the overworld and rejects an unknown or foreign spawn', () =>
    Effect.gen(function* () {
      for (const dimension of ['nether', 'end'] as const) {
        const view = getCompassView(player({ dimension }), undefined)
        expect(Result.isSuccess(view) && view.success).toStrictEqual({ kind: 'spinning' })
      }
      const missing = getCompassView(player(), undefined)
      expect(Result.isFailure(missing)).toBe(true)
      if (Result.isFailure(missing)) expect(missing.failure).toStrictEqual({ kind: 'unknown' })
      const foreign = getCompassView(player(), {
        dimension: 'nether',
        position: pos(0, 64, -10),
      })
      expect(Result.isFailure(foreign)).toBe(true)
      if (Result.isFailure(foreign)) expect(foreign.failure).toStrictEqual({ kind: 'unknown' })
    }),
  )
})
