import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, blockIdOf, BlockIdSchema, EntityId, NonNegativeTickCount, RandomSeed, SimulationTick, StackCount, WorldPositionSchema } from '@nerima-games/mc-kernel'
import { EntityKind, itemStack, PlayerStorageSnapshotSchema, ReplicatedPlayerPoseSchema, SPAWN_VITALS } from '@nerima-games/mc-sim'
import { Effect, Option, Result, Schema } from 'effect'
import { runProgressionBot } from '../../apps/progression-bot/main.js'
import { FortressCount, type Fortress } from '../../src/autopilot/fortress.js'
import { nextElementMemory, resumeElement, resumePhases } from '../../src/autopilot/chores.js'
import { startAutopilot, type AutopilotDecision, type AutopilotMemory } from '../../src/autopilot/decide.js'
import { decideExploring, ExplorationKey, gateKey, startExploration } from '../../src/autopilot/explore.js'
import { observeDistant, type AutopilotObservation } from '../../src/autopilot/observation.js'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { GoalStageId } from '../../src/domain/goal-catalog.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime, type HeadlessRuntime } from '../../src/headless/runtime.js'
import { blockPosition, position } from '../support/coordinate-fixtures.js'

const worldPosition = (x: number, y: number, z: number) => Schema.decodeUnknownSync(WorldPositionSchema)({ x, y, z, dimension: 'overworld' })
const poseAt = (x: number, y: number, z: number) => Schema.decodeUnknownSync(ReplicatedPlayerPoseSchema)({ feetPosition: { x, y, z, dimension: 'overworld' }, yawRadians: 0, pitchRadians: 0 })
const block = (name: Parameters<typeof blockIdOf>[0]) => Option.getOrThrow(blockIdOf(name))

const inventory = (items: ReadonlyArray<readonly [Parameters<typeof itemStack>[0], number]>): AutopilotObservation['storage'] => Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)({
  inventory: { slots: Array.from({ length: 36 }, (_, index) => items[index] === undefined ? undefined : Result.getOrThrow(itemStack(items[index][0], StackCount(items[index][1])))) },
  inventoryDurability: Array.from({ length: 36 }, () => null),
  equipment: { slots: { head: null, chest: null, legs: null, feet: null, offhand: null }, durability: { head: null, chest: null, legs: null, feet: null, offhand: null } },
})

const observation = (changes: Partial<AutopilotObservation> = {}, items: ReadonlyArray<readonly [Parameters<typeof itemStack>[0], number]> = []): AutopilotObservation => ({
  tick: SimulationTick(100),
  pose: poseAt(8.5, 64, 8.5),
  storage: inventory(items),
  vitals: SPAWN_VITALS,
  time: { ticks: 0, dayLengthTicks: 24000 } as AutopilotObservation['time'],
  blocks: [],
  entities: [],
  goals: {},
  ...changes,
})

const cow = (x: number, z: number) => ({ id: EntityId('cow-1'), kind: EntityKind('cow'), position: worldPosition(x, 64, z) })

const cookMeat = (changes: Partial<AutopilotMemory> = {}): AutopilotMemory => ({
  ...startAutopilot({ start: GoalStageId('cook-meat'), end: GoalStageId('cook-meat') }, RandomSeed(1)),
  exploration: startExploration(observation()),
  ...changes,
})

const completed = { _tag: 'Completed' } as const
const failed = { _tag: 'Failed', reason: 'OutOfReach' } as const

const continued = (decision: AutopilotDecision) => {
  if (decision._tag !== 'Continue') throw new Error(`expected a next action, got ${JSON.stringify(decision)}`)
  return decision
}

/** A furnace beside the player, with one piece of raw meat and coal in hand. */
const smelting = (tick: number) => observation({ tick: SimulationTick(tick), blocks: [{ position: blockPosition(9, 64, 8), block: block('furnace') }] }, [['beef', 1], ['coal', 1]])

describe('exploring layer', () => {
  it('gives the stage rules unchanged to a memory without exploration', () => {
    const memory = startAutopilot({ start: GoalStageId('cook-meat'), end: GoalStageId('cook-meat') }, RandomSeed(1))
    expect(decideExploring(memory, observation(), failed)).toMatchObject({ _tag: 'GaveUp', reason: 'ActionFailed' })
  })

  it('takes back the phase that a failed action had advanced, and tries again', () => {
    const input = continued(decideExploring(cookMeat(), smelting(100), undefined))
    const fuel = continued(decideExploring(input.memory, smelting(101), completed))
    expect(fuel.intent).toMatchObject({ _tag: 'Smelt', operation: { _tag: 'InsertFuel' } })
    const again = continued(decideExploring(fuel.memory, smelting(102), failed))
    expect(again.intent).toEqual(fuel.intent)
    expect(again.memory.smeltPhase).toBe('wait')
  })

  it('waits out the rest of a load when the wait for it was cut short, after a detour as well', () => {
    const input = continued(decideExploring(cookMeat(), smelting(100), undefined))
    const fuel = continued(decideExploring(input.memory, smelting(101), completed))
    const wait = continued(decideExploring(fuel.memory, smelting(102), completed))
    expect(wait.intent).toEqual({ _tag: 'Wait', ticks: 201 })
    const rest = continued(decideExploring(wait.memory, smelting(150), completed))
    expect(rest.intent).toEqual({ _tag: 'Wait', ticks: 153 })
    const detour = nextElementMemory(rest.memory, { start: GoalStageId('stone-sword'), end: GoalStageId('stone-sword') })
    const back = resumePhases(rest.memory, resumeElement(rest.memory, detour), false)
    expect(continued(decideExploring(back, smelting(200), undefined)).intent).toEqual({ _tag: 'Wait', ticks: 103 })
    const done = continued(decideExploring(rest.memory, smelting(303), completed))
    expect(done.intent).toMatchObject({ _tag: 'Smelt', operation: { _tag: 'CollectOutput' } })
  })

  it('leaves a target alone for a while after it has failed three times', () => {
    const logs = { ...startAutopilot({ start: GoalStageId('logs'), end: GoalStageId('logs') }, RandomSeed(1)), exploration: startExploration(observation()) }
    const near = (tick: number) => observation({ tick: SimulationTick(tick), blocks: [{ position: blockPosition(9, 65, 8), block: block('oak_log') }] })
    let decision = continued(decideExploring(logs, near(100), undefined))
    for (let attempt = 1; attempt < 3; attempt += 1) {
      decision = continued(decideExploring(decision.memory, near(100 + attempt), failed))
      expect(decision.intent._tag).toBe('Break')
    }
    decision = continued(decideExploring(decision.memory, near(103), failed))
    expect(decision.intent._tag).toBe('Walk')
  })

  it('walks towards an animal seen far off instead of attacking it', () => {
    const far = observation({ distant: { blocks: [], entities: [cow(30.5, 8.5)] } })
    const decision = continued(decideExploring(cookMeat(), { ...far, blocks: [{ position: blockPosition(9, 64, 8), block: block('furnace') }] }, undefined))
    expect(decision.intent).toMatchObject({ _tag: 'Walk' })
  })

  it('walks up to an animal before attacking it', () => {
    const at = (x: number) => observation({ blocks: [{ position: blockPosition(8, 64, 9), block: block('furnace') }], entities: [cow(x, 8.5)] })
    expect(continued(decideExploring(cookMeat(), at(11), undefined)).intent._tag).toBe('Walk')
    expect(continued(decideExploring(cookMeat(), at(9.5), undefined)).intent._tag).toBe('Attack')
  })

  it('goes on to another region once one has been reached', () => {
    const here = (x: number, z: number, tick: number) => observation({ tick: SimulationTick(tick), pose: poseAt(x, 64, z), blocks: [{ position: blockPosition(Math.floor(x), 64, Math.floor(z) + 1), block: block('furnace') }] })
    const first = continued(decideExploring(cookMeat(), here(8.5, 8.5, 100), undefined))
    if (first.intent._tag !== 'Walk') throw new Error('expected a walk')
    const target = first.intent.destination
    const second = continued(decideExploring(first.memory, here(target.x, target.z, 200), completed))
    expect(second.memory.exploration?.visited).toHaveLength(2)
    expect(second.intent).toMatchObject({ _tag: 'Walk' })
    expect(second.intent).not.toEqual(first.intent)
  })

  const inNether = (x: number, z: number, tick: number, blocks: ReadonlyArray<AutopilotObservation['blocks'][number]> = []) => observation({
    tick: SimulationTick(tick),
    pose: Schema.decodeUnknownSync(ReplicatedPlayerPoseSchema)({ feetPosition: { x, y: 36, z, dimension: 'nether' }, yawRadians: 0, pitchRadians: 0 }),
    distant: { blocks, entities: [] },
  })
  const hunting = (end: string) => ({ ...startAutopilot({ start: GoalStageId(end), end: GoalStageId(end) }, RandomSeed(1)), exploration: { ...startExploration(inNether(8.5, 8.5, 100)), places: { [gateKey('nether')]: blockPosition(8, 36, 8) } } })

  it('looks for blazes once in the middle of every square a fortress can stand in', () => {
    const middles = new Map<string, readonly [number, number]>()
    for (let x = -632; x <= 648; x += 256) for (let z = -632; z <= 648; z += 256) if (Math.hypot(x - 8.5, z - 8.5) <= 560) middles.set(`region:nether:${Math.floor(x / 16)},${Math.floor(z / 16)}`, [x, z])
    let decision = decideExploring(hunting('blaze-rods'), inNether(8.5, 8.5, 100), undefined)
    const keys: Array<string> = []
    for (let tick = 1100; decision._tag === 'Continue' && keys.length <= middles.size; tick += 1000) {
      const next = String(decision.memory.exploration?.approach?.key)
      keys.push(next)
      expect([...middles.keys()]).toContain(next)
      decision = decideExploring(decision.memory, inNether(...middles.get(next)!, tick), completed)
    }
    expect(decision).toMatchObject({ _tag: 'GaveUp', reason: 'SearchExhausted' })
    expect(keys.toSorted()).toEqual([...middles.keys()].toSorted())
    expect(keys[0]).toBe('region:nether:8,8')
  })

  it('walks up to a fortress seen far off when after blazes, and to none when after endermen', () => {
    const wall = [{ position: blockPosition(40, 50, 8), block: block('nether_brick') }]
    const towards = (end: string) => continued(decideExploring(hunting(end), inNether(8.5, 8.5, 100, wall), undefined)).memory.exploration?.approach?.key
    expect(towards('blaze-rods')).toBe('region:fortress:0,0')
    expect(towards('ender-pearls')).toMatch(/^region:/)
  })

  describe('at a fortress', () => {
    const FORTRESS = ExplorationKey('region:fortress:0,0')
    const besideWall = [{ position: blockPosition(9, 50, 8), block: block('nether_brick') }]
    const column = (x: number, z: number) => ({ x: BlockAxis(x), z: BlockAxis(z) })
    const onRoof: Fortress = { wall: column(9, 8), foot: column(12, 8), ground: BlockAxis(30), roof: BlockAxis(36), heading: 0, shut: FortressCount(0) }
    const after = (fortress: Fortress, banned: Readonly<Record<string, SimulationTick>> = {}): AutopilotMemory => {
      const memory = hunting('blaze-rods')
      return { ...memory, selected: { _tag: 'Inventory', slotIndex: 0 }, exploration: { ...memory.exploration, banned, fortress } }
    }
    const held = (items: Parameters<typeof inventory>[0], blocks: AutopilotObservation['blocks'] = []) => ({ ...inNether(8.5, 8.5, 101), storage: inventory(items), blocks })

    it('looks for one with nothing in far sight', () => {
      const { distant: _distant, ...near } = inNether(8.5, 8.5, 100)
      expect(continued(decideExploring(hunting('blaze-rods'), near, undefined)).memory.exploration?.approach?.key).toMatch(/^region:nether:/)
    })

    it('takes netherrack out of the ground beside the wall before going up', () => {
      const seen = { ...inNether(8.5, 8.5, 100, besideWall), storage: { ...inventory([]), inventory: { slots: [Result.getOrThrow(itemStack('stone_pickaxe', StackCount(1)))] } }, blocks: [{ position: blockPosition(8, 35, 9), block: block('netherrack') }] }
      const pick = continued(decideExploring(hunting('blaze-rods'), seen, undefined))
      expect(pick.intent).toMatchObject({ _tag: 'Select', location: { slotIndex: 0 } })
      expect(continued(decideExploring(pick.memory, { ...seen, tick: SimulationTick(101) }, { ...completed, selected: { _tag: 'Inventory', slotIndex: 0 } })).intent).toEqual({ _tag: 'Break', target: blockPosition(8, 35, 9) })
    })

    it('leaves one alone for good that there is nothing to climb with', () => {
      const away = continued(decideExploring(hunting('blaze-rods'), inNether(8.5, 8.5, 100, besideWall), undefined))
      expect(away.memory.exploration?.approach?.key).toMatch(/^region:nether:/)
      expect(away.memory.exploration?.banned[FORTRESS]).toBeGreaterThan(9_999_999)
      const further = continued(decideExploring(away.memory, inNether(14.5, 8.5, 110, besideWall), completed))
      expect(further.memory.exploration?.approach?.key).toMatch(/^region:nether:/)
    })

    it('goes back down from a roof without a crossing, and leaves that fortress alone', () => {
      const down = continued(decideExploring(after({ ...onRoof, turned: true }), held([]), undefined))
      expect(down.intent).toEqual({ _tag: 'Walk', destination: position(12.5, 36, 8.5) })
      expect(down.memory.exploration?.banned[FORTRESS]).toBeGreaterThan(9_999_999)
    })

    it('passes over a cell that will not be filled', () => {
      const shutting = { ...onRoof, middle: column(4, 7) }
      const seen = held([['cobblestone', 64]])
      expect(continued(decideExploring(after(shutting), seen, undefined)).intent).toEqual({ _tag: 'Walk', destination: position(8.5, 36, 6.5) })
      const next = continued(decideExploring(after(shutting, { 'shut:0': SimulationTick(500) }), seen, undefined))
      expect(next.intent).toEqual({ _tag: 'Place', target: blockPosition(9, 33, 8) })
      expect(next.memory.exploration?.fortress?.shut).toBe(1)
    })

    it('looks elsewhere once walking about it has failed over and over', () => {
      const stuck = continued(decideExploring(after({ ...onRoof, middle: column(4, 7) }, { 'fortress:Walk': SimulationTick(500) }), held([['cobblestone', 64]]), undefined))
      expect(stuck.memory.exploration?.approach?.key).toMatch(/^region:nether:/)
      expect(stuck.memory.exploration?.banned[FORTRESS]).toBeGreaterThan(9_999_999)
    })
  })

  it('gives up after a long time with nothing gathered, visited or dug', () => {
    const still = (tick: number) => observation({ tick: SimulationTick(tick), blocks: [{ position: blockPosition(9, 64, 8), block: block('furnace') }] })
    const first = continued(decideExploring(cookMeat(), still(100), undefined))
    expect(decideExploring(first.memory, still(6099), completed)._tag).toBe('Continue')
    expect(decideExploring(first.memory, still(6100), completed)).toMatchObject({ _tag: 'GaveUp', reason: 'SearchExhausted' })
  })

  it('waits beside a bed for a night most of a day off, but no longer than a day', () => {
    const noon = (tick: number) => observation({ tick: SimulationTick(tick), time: { ticks: 12_000, dayLengthTicks: 24_000 } as AutopilotObservation['time'], blocks: [{ position: blockPosition(9, 64, 8), block: block('bed') }] })
    const waiting = { ...startAutopilot({ start: GoalStageId('morning'), end: GoalStageId('morning') }, RandomSeed(1)), exploration: startExploration(noon(100)) }
    const first = continued(decideExploring(waiting, noon(100), undefined))
    expect(first.intent).toMatchObject({ _tag: 'Wait' })
    expect(decideExploring(first.memory, noon(24_099), completed)).toMatchObject({ _tag: 'Continue', intent: { _tag: 'Wait' } })
    expect(decideExploring(first.memory, noon(24_100), completed)).toMatchObject({ _tag: 'GaveUp', reason: 'SearchExhausted' })
  })

  it('gives up when decisions go on advancing no tick', () => {
    const waiting = () => ({ _tag: 'Continue' as const, memory: cookMeat(), intent: { _tag: 'Wait' as const, ticks: NonNegativeTickCount(0) } })
    let decision = decideExploring(cookMeat(), observation(), undefined, waiting)
    for (let count = 0; count < 20; count += 1) decision = decideExploring(continued(decision).memory, observation(), completed, (memory) => ({ ...waiting(), memory }))
    expect(decision).toMatchObject({ _tag: 'GaveUp', reason: 'SearchExhausted' })
  })

  it.effect('sees far off only what nothing stands before, through water and plants', () => Effect.gen(function* () {
    const blocks = new Map([['14,65,8', block('oak_log')], ['8,65,14', block('oak_log')], ['8,65,2', block('oak_log')], ['8,65,11', block('dandelion')], ['8,65,5', block('water')]])
    for (let y = 60; y <= 72; y += 1) for (let z = 4; z <= 12; z += 1) blocks.set(`11,${y},${z}`, block('stone'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] } })
    const seen = yield* observeDistant({
      pose: poseAt(8.5, 64, 8.5),
      entities: [{ ...cow(14.5, 8.5), id: EntityId('behind-the-wall') }, cow(8.5, 13.5)],
      getBlock: world.chunkStore.getBlock,
    })
    const logs = seen.blocks.filter((found) => found.block === block('oak_log')).map((found) => `${found.position.x},${found.position.z}`)
    expect(logs).toContain('8,14')
    expect(logs).toContain('8,2')
    expect(logs).not.toContain('14,8')
    expect(seen.blocks.map((found) => found.block)).toContain(block('water'))
    expect(seen.entities.map((entity) => entity.id)).toEqual(['cow-1'])
  }))

  it.effect('ends a hunt with no animal to be found on closed flat ground', () => Effect.gen(function* () {
    const floor = block('stone')
    const blocks = new Map<string, typeof BlockIdSchema.Type>()
    for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) {
      blocks.set(`${x},63,${z}`, floor)
      if (x === 0 || z === 0 || x === 15 || z === 15) for (const y of [64, 65, 66]) blocks.set(`${x},${y},${z}`, floor)
    }
    blocks.set('9,64,8', block('furnace'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, spawnPose: { feetPosition: position(8.5, 64, 8.5), yawRadians: 0, pitchRadians: 0 } })
    const stores = { forDimension: () => world.chunkStore }
    const real = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    // The limit is counted in observed ticks, so a clock running ten times fast reaches it in a tenth of the simulation.
    const observe = Effect.map(real.observe, (frame) => ({ ...frame, tick: SimulationTick(frame.tick * 10) }))
    const runtime: HeadlessRuntime = Object.create(real, { observe: { value: observe, enumerable: true } })
    const objective = { start: GoalStageId('cook-meat'), end: GoalStageId('cook-meat') }
    const result = yield* runProgressionBot(runtime, stores, objective, RandomSeed(1), (seen) => seen.tick > 12000, { memory: cookMeat() })
    expect(result).toMatchObject({ _tag: 'GaveUp', reason: 'SearchExhausted' })
  }))
})
