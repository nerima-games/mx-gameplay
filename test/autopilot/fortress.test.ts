import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, RandomSeed, SimulationTick, StackCount, blockIdOf, blockPosition, type BlockId, type ItemType } from '@nerima-games/mc-kernel'
import { itemStack, PlayerServiceSnapshotSchema, PlayerStorageSnapshotSchema, ReplicatedPlayerPoseSchema, SPAWN_VITALS } from '@nerima-games/mc-sim'
import { Effect, Option, Result, Schema } from 'effect'
import { runProgressionBot } from '../../apps/progression-bot/main.js'
import { startAutopilot } from '../../src/autopilot/decide.js'
import { startExploration } from '../../src/autopilot/explore.js'
import { enterFortress, FortressCount, leaveFortress, type Fortress } from '../../src/autopilot/fortress.js'
import type { AutopilotObservation } from '../../src/autopilot/observation.js'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { GoalStageId } from '../../src/domain/goal-catalog.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_PLAYER_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { position } from '../support/coordinate-fixtures.js'
import { emptySlots } from '../support/inventory-service-double.js'

const GROUND = 34
const FLOOR = 40
const ARM = 24
const EDGE = 32

/** The corridors as world generation builds them, about 0,0 and open at their ends. */
const fortressBlocks = () => {
  const blocks = new Map<string, BlockId>()
  const rock = Option.getOrThrow(blockIdOf('netherrack')), brick = Option.getOrThrow(blockIdOf('nether_brick'))
  for (let x = -EDGE; x < EDGE; x += 1) for (let z = -EDGE; z < EDGE; z += 1) blocks.set(`${x},${GROUND},${z}`, rock)
  for (let x = -ARM; x <= ARM; x += 1) {
    for (let z = -ARM; z <= ARM; z += 1) {
      const nearest = Math.min(Math.abs(x), Math.abs(z)), along = Math.max(Math.abs(x), Math.abs(z))
      if (nearest > 2) continue
      for (const y of [FLOOR, FLOOR + 4]) blocks.set(`${x},${y},${z}`, brick)
      if (nearest === 2 && along > 2) for (const rise of [1, 2, 3]) if (rise !== 2 || along % 4 !== 0) blocks.set(`${x},${FLOOR + rise},${z}`, brick)
    }
  }
  return blocks
}

const ROOF = FLOOR + 5
const column = (x: number, z: number) => ({ x: BlockAxis(x), z: BlockAxis(z) })
/** All four corridors shut, with the pillar outside in the given column. */
const shutFrom = (x: number, z: number): Fortress =>
  ({ wall: column(x, z), foot: column(x, z), ground: BlockAxis(GROUND + 1), roof: BlockAxis(ROOF), middle: column(0, 0), shut: FortressCount(12) })
const seenFrom = (x: number, y: number, z: number, blocks: AutopilotObservation['blocks'] = []): AutopilotObservation => ({
  tick: SimulationTick(1),
  pose: Schema.decodeUnknownSync(ReplicatedPlayerPoseSchema)({ feetPosition: { x: x + 0.5, y, z: z + 0.5, dimension: 'nether' }, yawRadians: 0, pitchRadians: 0 }),
  storage: Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)({
    inventory: { slots: [Result.getOrThrow(itemStack('cobblestone', StackCount(1))), ...Array.from({ length: 35 }, () => undefined)] },
    inventoryDurability: Array.from({ length: 36 }, () => null),
    equipment: { slots: { head: null, chest: null, legs: null, feet: null, offhand: null }, durability: { head: null, chest: null, legs: null, feet: null, offhand: null } },
  }),
  vitals: SPAWN_VITALS,
  time: { ticks: 0, dayLengthTicks: 24000 } as AutopilotObservation['time'],
  blocks,
  entities: [],
  goals: {},
})
const brickAt = (x: number, y: number, z: number) => ({ position: blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z)), block: Option.getOrThrow(blockIdOf('nether_brick')) })
/** The roof of one corridor, 21 long and five wide, about 0,0. */
const roofAlong = (axis: 'x' | 'z') => Array.from({ length: 21 * 5 }, (_, index) => {
  const along = Math.floor(index / 5) - 10, across = index % 5 - 2
  return axis === 'x' ? brickAt(along, ROOF - 1, across) : brickAt(across, ROOF - 1, along)
})
const walkTo = (x: number, y: number, z: number) => ({ _tag: 'Act', intent: { _tag: 'Walk', destination: position(x + 0.5, y, z + 0.5) } })

describe('taking a fortress', () => {
  it.each([[14, 3], [14, -3], [-14, 3], [3, 14], [3, -14], [-3, -14], [4, 3], [3, 3], [25, 1]])('goes back to a pillar at %i,%i clear of where the corridors were shut', (footX, footZ) => {
    const cutOpen = (x: number, z: number) => Math.min(Math.abs(x), Math.abs(z)) <= 1 && Math.max(Math.abs(x), Math.abs(z)) === 5
    let x = 2, z = 0
    for (let legs = 0; x !== footX || z !== footZ; legs += 1) {
      expect(legs).toBeLessThan(4)
      const step = leaveFortress(seenFrom(x, ROOF, z), shutFrom(footX, footZ), undefined)?.step
      if (step?._tag !== 'Act' || step.intent._tag !== 'Walk') throw new Error(`expected a walk, got ${JSON.stringify(step)}`)
      const { destination } = step.intent
      const toX = Math.floor(destination.x), toZ = Math.floor(destination.z)
      const cells = Math.max(Math.abs(toX - x), Math.abs(toZ - z))
      for (let gone = 0; gone <= cells; gone += 1) expect(cutOpen(Math.round(x + (toX - x) * gone / cells), Math.round(z + (toZ - z) * gone / cells))).toBe(false)
      x = toX
      z = toZ
    }
  })

  it('builds its way out where it has fallen in between a shut corridor and the roof', () => {
    expect(leaveFortress(seenFrom(5, ROOF - 2, 1), shutFrom(14, 3), 'cobblestone')?.step).toEqual({ _tag: 'Act', intent: { _tag: 'Place', target: blockPosition(BlockAxis(5), BlockAxis(ROOF - 2), BlockAxis(1)) } })
  })

  it('goes from inside to the hole it came in by, and straight to the pillar where no crossing was found', () => {
    expect(leaveFortress(seenFrom(0, FLOOR + 1, 0), { ...shutFrom(14, 3), inside: true }, undefined)?.step).toEqual(walkTo(2, FLOOR + 1, 0))
    const { middle: _middle, ...unfound } = shutFrom(14, 3)
    expect(leaveFortress(seenFrom(10, ROOF, 0), unfound, undefined)?.step).toEqual(walkTo(14, ROOF, 3))
  })

  it('cuts the brick over the pillar on the way up', () => {
    const { step } = enterFortress(seenFrom(14, GROUND + 1, 3, [brickAt(14, GROUND + 3, 3)]), { wall: column(14, 3), shut: FortressCount(0) }, undefined)
    expect(step).toEqual({ _tag: 'Act', intent: { _tag: 'Break', target: blockPosition(BlockAxis(14), BlockAxis(GROUND + 3), BlockAxis(3)) } })
  })

  it('cuts on through a wall before it steps onto the roof beside it', () => {
    const { step } = enterFortress(seenFrom(14, ROOF, 3, [brickAt(14, ROOF + 2, 3), brickAt(13, ROOF - 1, 3)]), { wall: column(14, 3), shut: FortressCount(0) }, undefined)
    expect(step).toEqual({ _tag: 'Act', intent: { _tag: 'Break', target: blockPosition(BlockAxis(14), BlockAxis(ROOF + 2), BlockAxis(3)) } })
  })

  it('keeps the pillar outside as the way down after a fall into a corridor, and starts another after a fall to the ground', () => {
    const { heading: _heading, middle: _middle, ...up } = { ...shutFrom(14, 3), heading: 0 as const }
    expect(enterFortress(seenFrom(8, FLOOR + 1, 0), up, 'cobblestone').fortress).toMatchObject({ foot: column(14, 3), ground: GROUND + 1 })
    expect(enterFortress(seenFrom(8, GROUND + 1, 6), up, 'cobblestone').fortress).toMatchObject({ foot: column(8, 6), ground: GROUND + 1 })
  })

  it.each([
    { axis: 'x', from: [-3, 0], heading: 1, to: [-2, 0] },
    { axis: 'x', from: [3, 0], heading: 1, to: [2, 0] },
    { axis: 'z', from: [0, -3], heading: 0, to: [0, -2] },
    { axis: 'z', from: [0, 3], heading: 0, to: [0, 2] },
    { axis: 'x', from: [0, 1], heading: undefined, to: [0, 0] },
    { axis: 'z', from: [1, 0], heading: 1, to: [0, 0] },
  ] as const)('follows the longer way along a roof on $axis from $from, by its middle', ({ axis, from, heading, to }) => {
    const { middle: _middle, ...up } = shutFrom(14, 3)
    const { step } = enterFortress(seenFrom(from[0], ROOF, from[1], roofAlong(axis)), { ...up, shut: FortressCount(0), ...(heading === undefined ? {} : { heading }) }, undefined)
    expect(step).toEqual(walkTo(to[0], ROOF, to[1]))
  })

  it('gives a roof up once both of its ends were reached', () => {
    const { middle: _middle, ...up } = shutFrom(14, 3)
    expect(enterFortress(seenFrom(10, ROOF, 0, roofAlong('x')), { ...up, heading: 0, turned: true }, undefined).step).toEqual({ _tag: 'Refused' })
  })

  it('waits about the middle once inside, and goes back there from further out', () => {
    const inside: Fortress = { ...shutFrom(14, 3), inside: true }
    expect(enterFortress(seenFrom(4, FLOOR + 1, 0), inside, undefined).step).toEqual(walkTo(1, FLOOR + 1, 1))
    expect(enterFortress(seenFrom(1, FLOOR + 1, 1), inside, undefined).step).toMatchObject({ _tag: 'Act', intent: { _tag: 'Wait' } })
  })

  it.effect('climbs it, shuts the four corridors, drops in and comes back down to the ground', () => Effect.gen(function* () {
    const slots = [...emptySlots()]
    const items: ReadonlyArray<readonly [ItemType, number]> = [['stone_sword', 1], ['stone_pickaxe', 1], ['stone_pickaxe', 1], ['cobblestone', 64]]
    items.forEach(([item, count], index) => { slots[index] = Result.getOrThrow(itemStack(item, StackCount(count))) })
    const loaded = [-2, -1, 0, 1].flatMap((cx) => [-2, -1, 0, 1].map((cz) => `${cx},${cz}`))
    const world = yield* makeInMemoryWorld<MobBehaviour>({ dimension: 'nether', world: { blocks: fortressBlocks(), loaded }, inventory: slots, spawnPose: { feetPosition: position(14.5, GROUND + 1, 8.5), yawRadians: 0, pitchRadians: 0 } })
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    const { state: { pose } } = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
    const { tick } = yield* runtime.observe
    const after = (end: string) => ({ start: GoalStageId(end), end: GoalStageId(end) })
    const memory = { ...startAutopilot(after('blaze-rods'), RandomSeed(1)), exploration: startExploration({ pose, tick }) }
    const entered = yield* runProgressionBot(runtime, stores, after('blaze-rods'), RandomSeed(1), (seen, { exploration }) =>
      exploration?.fortress?.inside === true && seen.pose.feetPosition.y === FLOOR + 1 || seen.tick > 6_000, { memory })
    expect(entered._tag).toBe('Stopped')
    const { exploration } = entered.memory
    expect(exploration?.fortress).toMatchObject({ middle: { x: 0, z: 0 }, inside: true })
    expect((yield* runtime.observe).pose.feetPosition.y).toBe(FLOOR + 1)
    for (const across of [-1, 0, 1]) {
      for (const [x, z] of [[5, across], [-5, across], [across, 5], [across, -5]] as const) {
        const cell = yield* world.chunkStore.getBlock(blockPosition(BlockAxis(x), BlockAxis(FLOOR + 2), BlockAxis(z)))
        expect(cell, `${x},${z}`).toMatchObject({ _tag: 'Block', block: Option.getOrThrow(blockIdOf('cobblestone')) })
      }
    }
    const left = yield* runProgressionBot(runtime, stores, after('ender-pearls'), RandomSeed(1), (seen, { exploration: now }) =>
      now?.fortress === undefined || seen.tick > 8_000, { memory: { ...startAutopilot(after('ender-pearls'), RandomSeed(1)), exploration: exploration! } })
    expect(left.memory.exploration?.fortress).toBeUndefined()
    const { vitals } = yield* runtime.state.survivalHunger.snapshot
    expect(vitals.healthPoints).toBe(20)
    expect((yield* runtime.observe).pose.feetPosition.y).toBe(GROUND + 1)
  }))

  it.effect('shuts every cell still to be shut after it has built its way back up from a corridor', () => Effect.gen(function* () {
    const slots = [...emptySlots()]
    const items: ReadonlyArray<readonly [ItemType, number]> = [['stone_sword', 1], ['stone_pickaxe', 1], ['stone_pickaxe', 1], ['cobblestone', 64]]
    items.forEach(([item, count], index) => { slots[index] = Result.getOrThrow(itemStack(item, StackCount(count))) })
    const loaded = [-2, -1, 0, 1].flatMap((cx) => [-2, -1, 0, 1].map((cz) => `${cx},${cz}`))
    // Three corridors are done with, and it has fallen through the roof over the last.
    const world = yield* makeInMemoryWorld<MobBehaviour>({ dimension: 'nether', world: { blocks: fortressBlocks(), loaded }, inventory: slots, spawnPose: { feetPosition: position(0.5, FLOOR + 1, -3.5), yawRadians: 0, pitchRadians: 0 } })
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    const { state: { pose } } = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
    const { tick } = yield* runtime.observe
    const rods = { start: GoalStageId('blaze-rods'), end: GoalStageId('blaze-rods') }
    const memory = { ...startAutopilot(rods, RandomSeed(1)), exploration: { ...startExploration({ pose, tick }), fortress: { ...shutFrom(14, 3), shut: FortressCount(9) } } }
    const entered = yield* runProgressionBot(runtime, stores, rods, RandomSeed(1), (seen, { exploration }) =>
      exploration?.fortress?.inside === true && seen.pose.feetPosition.y === FLOOR + 1 || seen.tick > 3_000, { memory })
    expect(entered.memory.exploration?.fortress).toMatchObject({ inside: true, shut: 12 })
    for (const across of [-1, 0, 1]) {
      const cell = yield* world.chunkStore.getBlock(blockPosition(BlockAxis(across), BlockAxis(FLOOR + 2), BlockAxis(-5)))
      expect(cell, `${across}`).toMatchObject({ _tag: 'Block', block: Option.getOrThrow(blockIdOf('cobblestone')) })
    }
  }))
})
