import { describe, expect, it } from '@effect/vitest'
import { blockIdOf, BlockAxis, EntityId, ITEM_TYPES, NonNegativeTickCount, RandomSeed, SimulationTick, StackCount, WorldPositionSchema } from '@nerima-games/mc-kernel'
import { craftGrid, EntityKind, equipmentItem, itemStack, PlayerStorageSnapshotSchema, ReplicatedPlayerPoseSchema, SPAWN_VITALS } from '@nerima-games/mc-sim'
import { Effect, Option, Result, Schema } from 'effect'
import { type Chore, attackerInReach, cookedMeat, afloat, decideEat, decideFetchWater, decideFindFood, decideFlee, decideEyes, decideHoleUp, decideIronArmor, decideLeaveNether, decideTakeCover, decideWallIn, decideSleep, decideTakeBed, wantsBed, joinedBy, leaveQuarry, decidePack, decideReturnTo, decideShutOut, decideSparePickaxe, decideSpareSwords, decideStockMeat, decideStockNetherMeat, decideStrike, decideTidy, forgetStairs, isCrowded, keepStairs, nextElementMemory, resumeElement, resumeElsewhere, resumePhases, decideRetreat, turnStairs, wantsSparePickaxe } from '../../src/autopilot/chores.js'
import { decideAutopilot, startAutopilot, type AutopilotDecision, type AutopilotMemory } from '../../src/autopilot/decide.js'
import { cellBefore, fillStep, gatherStep, HEADINGS, headingTowards, poolCellOf, roomStep, stairStep, tunnelEnds, tunnelStep, type Column, type Heading } from '../../src/autopilot/dig.js'
import { countKill, crossingOf, decideExploring, ExplorationCount, ExplorationDistance, ExplorationKey, RECUT_LIMIT, shunEndermen, shunSide, startExploration, type AutopilotExploration } from '../../src/autopilot/explore.js'
import type { AutopilotIntent, AutopilotOutcome } from '../../src/autopilot/intent.js'
import { observeDistant, type AutopilotObservation } from '../../src/autopilot/observation.js'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { GoalStageId } from '../../src/domain/goal-catalog.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { fleeFrom, healsHere, interruptOf, resumeFromFlight } from '../../apps/progression-bot/full-run.js'
import { blockPosition } from '../support/coordinate-fixtures.js'

type Item = Parameters<typeof itemStack>[0]
type Stacks = ReadonlyArray<readonly [Item, number]>
type BlockName = Parameters<typeof blockIdOf>[0]

const at = (x: number, y: number, z: number, dimension = 'overworld') => Schema.decodeUnknownSync(WorldPositionSchema)({ x, y, z, dimension })
const poseAt = (x: number, y: number, z: number) => Schema.decodeUnknownSync(ReplicatedPlayerPoseSchema)({ feetPosition: { x, y, z, dimension: 'overworld' }, yawRadians: 0, pitchRadians: 0 })
const id = (name: BlockName) => Option.getOrThrow(blockIdOf(name))
const column = (x: number, z: number): Column => ({ x: BlockAxis(x), z: BlockAxis(z) })
const cube = (x: number, y: number, z: number, name: BlockName) => ({ position: blockPosition(x, y, z), block: id(name) })
const empty = Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)({
  inventory: { slots: Array.from({ length: 36 }, () => undefined) },
  inventoryDurability: Array.from({ length: 36 }, () => null),
  equipment: { slots: { head: null, chest: null, legs: null, feet: null, offhand: null }, durability: { head: null, chest: null, legs: null, feet: null, offhand: null } },
})
/** The rules here read only what is held, so tools are given without the durability a world would track. */
const inventory = (items: Stacks): AutopilotObservation['storage'] => ({ ...empty, inventory: { ...empty.inventory, slots: empty.inventory.slots.map((_, index) => {
  const item = items[index]
  return item === undefined ? undefined : Result.getOrThrow(itemStack(item[0], StackCount(item[1])))
}) } })
const see = (changes: Partial<AutopilotObservation> = {}, items: Stacks = []): AutopilotObservation => ({
  tick: SimulationTick(100), pose: poseAt(8.5, 64, 8.5), storage: inventory(items), vitals: SPAWN_VITALS,
  time: { ticks: 0, dayLengthTicks: 24000 } as AutopilotObservation['time'], blocks: [], entities: [], goals: {}, ...changes,
})
const noon = { ticks: 12000, dayLengthTicks: 24000 } as AutopilotObservation['time']
const hungry = { ...SPAWN_VITALS, hungerPoints: 4 as typeof SPAWN_VITALS.hungerPoints }
const entity = (kind: string, x: number, z: number, name = kind, dimension = 'overworld') => ({ id: EntityId(name), kind: EntityKind(kind), position: at(x, 64, z, dimension) })
const slot = (slotIndex: number) => ({ _tag: 'Inventory' as const, slotIndex })
const stage = (end: string) => startAutopilot({ start: GoalStageId(end), end: GoalStageId(end) }, RandomSeed(1))
const layered = (changes: Partial<AutopilotExploration> = {}, end = 'cook-meat'): AutopilotMemory => ({ ...stage(end), exploration: { ...startExploration(see()), ...changes } })
const act = (decision: AutopilotDecision) => decision._tag === 'Continue' ? decision.intent : decision._tag === 'GaveUp' ? decision.reason : decision._tag
/** Explore around inner rules that give up for `reason`. */
const lacking = (reason: string, observation: AutopilotObservation, memory = layered()) =>
  decideExploring(memory, observation, undefined, (inner) => ({ _tag: 'GaveUp', memory: inner, reason } as AutopilotDecision))
const intending = (intent: AutopilotIntent, observation = see(), memory = layered()) =>
  decideExploring(memory, observation, undefined, (inner) => ({ _tag: 'Continue', memory: inner, intent }))

describe('chore decisions', () => {
  it('finds and crafts with each new log species', () => {
    for (const log of ['spruce_log', 'jungle_log', 'acacia_log'] as const) {
      expect(act(decideAutopilot(stage('logs'), see({ blocks: [cube(9, 64, 8, log)] }), undefined))).toMatchObject({ _tag: 'Break', target: { x: 9, y: 64, z: 8 } })
      expect(act(decidePack(stage('wooden-pickaxe'), see({}, [[log, 2]]), undefined))).toEqual({ _tag: 'Craft', grid: Result.getOrThrow(craftGrid(1, 1, [log])) })
    }
  })
  it('eats only while hungry and holding meat', () => {
    expect(decideEat(stage('cook-meat'), see({ vitals: hungry }), undefined)._tag).toBe('Finished')
    expect(decideEat(stage('cook-meat'), see({}, [['cooked_beef', 1]]), undefined)._tag).toBe('Finished')
    const meal = see({ vitals: hungry }, [['cooked_porkchop', 1]])
    expect(act(decideEat(stage('cook-meat'), meal, undefined))).toMatchObject({ _tag: 'Select' })
    expect(act(decideEat({ ...stage('cook-meat'), selected: slot(0) }, meal, undefined))).toEqual({ _tag: 'UseItem' })
    expect(cookedMeat(meal)).toBe(1)
  })

  it('eats rotten flesh once there is no cooked meat left', () => {
    const both = see({ vitals: hungry }, [['rotten_flesh', 2], ['cooked_beef', 1]])
    expect(act(decideEat(stage('cook-meat'), both, undefined))).toMatchObject({ _tag: 'Select', location: slot(1) })
    const flesh = see({ vitals: hungry }, [['rotten_flesh', 2]])
    expect(act(decideEat({ ...stage('cook-meat'), selected: slot(0) }, flesh, undefined))).toEqual({ _tag: 'UseItem' })
    expect(interruptOf(flesh, layered())).toBe('eat')
    // It is no stock to go underground with.
    expect(cookedMeat(flesh)).toBe(0)
  })

  it('eats raw meat only when hurt, after cooked meat and before rotten flesh', () => {
    const hurt = { ...SPAWN_VITALS, healthPoints: 12 as typeof SPAWN_VITALS.healthPoints, hungerPoints: 15 as typeof SPAWN_VITALS.hungerPoints }
    const run = (items: Stacks, vitals = hurt) => act(decideEat(stage('cook-meat'), see({ vitals }, items), undefined))
    const larder: Stacks = [['rotten_flesh', 1], ['chicken', 1], ['mutton', 1], ['beef', 1], ['cooked_chicken', 1]]
    for (const [kept, chosen] of [[5, 4], [4, 3], [3, 2], [2, 1], [1, 0]] as const) expect(run(larder.slice(0, kept))).toEqual({ _tag: 'Select', location: slot(chosen) })
    const raw: Stacks = [['beef', 3]]
    expect(interruptOf(see({ vitals: hurt }, raw), layered())).toBe('eat')
    for (const vitals of [hungry, { ...hurt, healthPoints: 13 as typeof SPAWN_VITALS.healthPoints }]) {
      expect(run(raw, vitals)).toBe('Finished')
      expect(interruptOf(see({ vitals }, raw), layered())).not.toBe('eat')
    }
    expect(cookedMeat(see({}, raw))).toBe(0)
  })

  it('hunts the nearest animal, with a sword when it has one', () => {
    const chase = (items: Stacks, memory: AutopilotMemory = stage('cook-meat')) => act(decideStockMeat(memory, see({ entities: [entity('pig', 14, 8), entity('cow', 10, 8)] }, items), undefined))
    expect(chase([])).toEqual({ _tag: 'Attack', target: 'cow' })
    expect(chase([['stone_sword', 1]])).toMatchObject({ _tag: 'Select' })
    expect(chase([['stone_sword', 1]], { ...stage('cook-meat'), selected: slot(0) })).toEqual({ _tag: 'Attack', target: 'cow' })
    expect(act(decideStockMeat(stage('cook-meat'), see(), undefined))).toBe('NoVisibleAnimal')
    expect(decideStockMeat(stage('cook-meat'), see({}, [['cooked_beef', 8]]), undefined)._tag).toBe('Finished')
  })

  it('takes three times as much meat to the nether', () => {
    const stock = (cooked: number) => act(decideStockNetherMeat(stage('cook-meat'), see({ entities: [entity('cow', 10, 8)] }, [['cooked_beef', cooked]]), undefined))
    expect(stock(23)).toEqual({ _tag: 'Attack', target: 'cow' })
    expect(stock(24)).toBe('Finished')
    expect(act(decideStockNetherMeat({ ...stage('cook-meat'), smeltPhase: 'wait' }, see({ blocks: [cube(9, 64, 8, 'furnace')] }), undefined))).toEqual({ _tag: 'Wait', ticks: 4801 })
  })

  it('makes and places a furnace once the meat is in hand', () => {
    const raw: readonly [Item, number] = ['beef', 8]
    const table = cube(10, 64, 8, 'crafting_table')
    const run = (blocks: AutopilotObservation['blocks'], items: Stacks, memory: AutopilotMemory = stage('cook-meat')) => act(decideStockMeat(memory, see({ blocks }, [raw, ...items]), undefined))
    expect(run([table], [['cobblestone', 8]])).toMatchObject({ _tag: 'Craft' })
    expect(run([table], [])).toBe('NoVisibleStone')
    expect(run([], [['cobblestone', 8]])).toBe('NoVisibleStone')
    const floor = [cube(8, 63, 8, 'stone'), cube(9, 63, 8, 'stone'), cube(9, 64, 8, 'stone'), cube(8, 63, 9, 'stone')]
    expect(run(floor, [['furnace', 1]])).toMatchObject({ _tag: 'Select' })
    expect(run(floor, [['furnace', 1]], { ...stage('cook-meat'), selected: slot(1) })).toMatchObject({ _tag: 'Place', target: { x: 8, y: 64, z: 9 } })
    expect(run([cube(8, 63, 8, 'stone')], [['furnace', 1]])).toBe('NoPlacementSpace')
  })

  it('places a furnace clear of mobs, whatever lies on the ground', () => {
    const blocks = [cube(8, 63, 8, 'stone'), cube(9, 63, 8, 'stone'), cube(8, 63, 10, 'stone')]
    const run = (...entities: AutopilotObservation['entities']) => act(decideStockMeat({ ...stage('cook-meat'), selected: slot(1) }, see({ blocks, entities }, [['beef', 8], ['furnace', 1]]), undefined))
    expect(run(entity('cow', 9.9, 8.5))).toMatchObject({ _tag: 'Place', target: { x: 8, y: 64, z: 10 } })
    expect(run(entity('cow', 9.9, 8.5), entity('zombie', 8.5, 9.8))).toBe('NoPlacementSpace')
    expect(run(entity('dropped_item', 9.5, 8.5), entity('primed_tnt', 9.5, 8.5))).toMatchObject({ _tag: 'Place', target: { x: 9, y: 64, z: 8 } })
  })

  it('places a furnace only on a floor it can reach', () => {
    const inSightOnly = cube(4, 63, 6, 'stone')
    const run = (blocks: AutopilotObservation['blocks']) => act(decideStockMeat({ ...stage('cook-meat'), selected: slot(1) }, see({ blocks }, [['beef', 8], ['furnace', 1]]), undefined))
    expect(run([inSightOnly, cube(9, 63, 8, 'stone')])).toMatchObject({ _tag: 'Place', target: { x: 9, y: 64, z: 8 } })
    expect(run([inSightOnly])).toBe('NoPlacementSpace')
  })

  it('loads, fuels, waits for and empties the furnace', () => {
    const blocks = [cube(12, 64, 8, 'furnace'), cube(9, 64, 8, 'furnace')]
    const run = (items: Stacks, memory: AutopilotMemory) => decideStockMeat(memory, see({ blocks }, items), undefined)
    expect(act(run([['beef', 8]], stage('cook-meat')))).toMatchObject({ _tag: 'Smelt', station: { x: 9 }, operation: { _tag: 'InsertInput' } })
    expect(run([['beef', 8]], layered())).toMatchObject({ memory: { exploration: { batch: 8 } } })
    const fuelling: AutopilotMemory = { ...stage('cook-meat'), smeltPhase: 'fuel' }
    expect(act(run([['coal', 64]], fuelling))).toMatchObject({ operation: { _tag: 'InsertFuel', item: 'coal' } })
    expect(act(run([['oak_planks', 64]], fuelling))).toMatchObject({ operation: { _tag: 'InsertFuel', item: 'oak_planks' } })
    expect(act(run([['oak_log', 8]], fuelling))).toMatchObject({ _tag: 'Craft' })
    expect(act(run([], fuelling))).toBe('NoVisibleLog')
    expect(act(run([], { ...stage('cook-meat'), smeltPhase: 'wait' }))).toMatchObject({ _tag: 'Wait' })
    expect(act(run([], { ...layered({ batch: ExplorationCount(1) }), smeltPhase: 'wait' }))).toMatchObject({ _tag: 'Wait' })
    expect(act(run([], { ...stage('cook-meat'), smeltPhase: 'collect' }))).toMatchObject({ operation: { _tag: 'CollectOutput' } })
  })

  it('swims back to where it last stood, and stops trying in the end', () => {
    expect(afloat(see({ pose: poseAt(8.5, 63.9, 8.5), blocks: [cube(8, 63, 8, 'water')] }))).toBe(true)
    expect(afloat(see({ pose: poseAt(8.5, 63.9, 8.5), blocks: [cube(8, 63, 8, 'stone'), cube(9, 63, 8, 'water')] }))).toBe(false)
    const back = decideReturnTo(at(28.5, 64, 8.5))
    expect(act(back(stage('morning'), see(), undefined))).toMatchObject({ _tag: 'Walk', destination: { x: 28.5, z: 8.5 } })
    expect(back(stage('morning'), see({ pose: poseAt(28, 64, 8.5) }), undefined)._tag).toBe('Finished')
    expect(Array.from({ length: 16 }, () => back(stage('morning'), see(), undefined)._tag)).toEqual([...Array.from({ length: 15 }, () => 'Continue'), 'Finished'])
  })

  it('walks away from the nearest threat', () => {
    const flee = decideFlee([EntityKind('zombie')])
    expect(flee(stage('cook-meat'), see(), undefined)._tag).toBe('Finished')
    expect(act(flee(stage('cook-meat'), see({ entities: [entity('zombie', 2, 8.5, 'far'), entity('zombie', 9.5, 8.5, 'near')] }), undefined))).toMatchObject({ destination: { x: 0.5, z: 8.5 } })
    expect(act(flee(stage('cook-meat'), see({ entities: [entity('zombie', 8.5, 8.5)] }), undefined))).toMatchObject({ destination: { x: 8.5, z: 8.5 } })
  })

  it('turns aside from those it is to keep clear of', () => {
    const zombies = [EntityKind('zombie')], witches = [EntityKind('witch')]
    const heading = (...others: AutopilotObservation['entities']) =>
      act(decideFlee(zombies, undefined, witches)(stage('cook-meat'), see({ entities: [entity('zombie', 2.5, 8.5)], distant: { blocks: [], entities: others } }), undefined))
    expect(heading()).toMatchObject({ destination: { x: 16.5, z: 8.5 } })
    expect(heading(entity('witch', -3.5, 8.5))).toMatchObject({ destination: { x: 16.5, z: 8.5 } })
    expect(heading(entity('witch', 13.5, 10.5))).toMatchObject({ destination: { x: expect.closeTo(8.5), z: expect.closeTo(0.5) } })
    expect(heading(entity('witch', 13.5, 6.5))).toMatchObject({ destination: { x: expect.closeTo(8.5), z: expect.closeTo(16.5) } })
  })

  it('escapes sideways between two creepers across repeated decisions', () => {
    const creepers = [entity('creeper', 8.5, 5.5, 'behind'), entity('creeper', 8.5, 11.5, 'ahead')]
    const flee = fleeFrom(see({ entities: creepers }), () => false)
    let x = 8.5, z = 8.5
    for (let step = 0; step < 3; step += 1) {
      const decision = flee(stage('cook-meat'), see({ pose: poseAt(x, 64, z), entities: creepers }), undefined)
      expect(decision._tag).toBe('Continue')
      if (decision._tag !== 'Continue' || decision.intent._tag !== 'Walk') throw new Error('Expected a walk')
      const destination = decision.intent.destination
      for (const creeper of creepers) {
        expect((destination.x - x) * (creeper.position.x - x) + (destination.z - z) * (creeper.position.z - z)).toBeLessThanOrEqual(1e-10)
      }
      x += (destination.x - x) / 4
      z += (destination.z - z) / 4
    }
    expect(Math.abs(x - 8.5)).toBeGreaterThan(1)
  })

  it('does not reduce the nearest distance when surrounded by creepers', () => {
    const creepers = [entity('creeper', 11.5, 8.5, 'east'), entity('creeper', 1.5, 8.5, 'west'), entity('creeper', 8.5, 15.5, 'south'), entity('creeper', 8.5, 1.5, 'north')]
    const decision = decideFlee([EntityKind('creeper')], ExplorationDistance(17), [], true)(stage('cook-meat'), see({ entities: creepers }), undefined)
    expect(decision._tag).toBe('Continue')
    if (decision._tag !== 'Continue' || decision.intent._tag !== 'Walk') throw new Error('Expected a walk')
    const { x, z } = decision.intent.destination
    expect(Math.min(...creepers.map(({ position }) => Math.hypot(x - position.x, z - position.z)))).toBeGreaterThanOrEqual(3)
  })

  it('runs from a creeper until it no longer follows, and from the others only a little way', () => {
    const seeing = (kind: string, away: number) => see({ entities: [entity(kind, 8.5 + away, 8.5)] })
    const from = (kind: string) => (away: number) => fleeFrom(seeing(kind, 6))(stage('cook-meat'), seeing(kind, away), undefined)._tag
    expect([6, 12, 16.5, 17.5].map(from('creeper'))).toEqual(['Continue', 'Continue', 'Continue', 'Finished'])
    expect([6, 12].map(from('zombie'))).toEqual(['Continue', 'Finished'])
    expect(fleeFrom(seeing('creeper', 9))(stage('cook-meat'), seeing('creeper', 9), undefined)._tag).toBe('Finished')
  })

  describe('shutting a creeper out of a passage', () => {
    const creepers = [EntityKind('creeper')]
    const laying: AutopilotMemory = { ...layered(), selected: slot(0) }
    /** A passage along x, with the floor given as far as it goes. */
    const passage = (floors: ReadonlyArray<number> = [7, 8, 9]) => [7, 9].flatMap((z) => [cube(8, 64, z, 'stone'), cube(8, 65, z, 'stone')]).concat(floors.map((x) => cube(x, 63, 8, 'stone')))
    const meeting = (x: number, blocks: AutopilotObservation['blocks'] = passage(), items: Stacks = [['cobblestone', 2]]) => see({ blocks, entities: [entity('creeper', x, 8.5)] }, items)
    const given = (view: AutopilotObservation, memory = laying, outcome?: AutopilotOutcome) => {
      const decision = decideShutOut(creepers)(memory, view, outcome)
      return decision === undefined ? undefined : act(decision)
    }

    it('fills the cell towards it from the floor up', () => {
      expect(given(meeting(12.5), layered())).toEqual({ _tag: 'Select', location: slot(0) })
      expect(given(meeting(12.5))).toEqual({ _tag: 'Place', target: blockPosition(9, 64, 8) })
      expect(given(meeting(12.5, [...passage(), cube(9, 64, 8, 'cobblestone')]))).toEqual({ _tag: 'Place', target: blockPosition(9, 65, 8) })
      // Up a staircase the first cell is the next step, and the way in is over it.
      expect(given(meeting(12.5, [...passage(), cube(9, 64, 8, 'stone'), cube(9, 65, 8, 'cobblestone')]))).toEqual({ _tag: 'Place', target: blockPosition(9, 66, 8) })
      expect(given(meeting(12.5, [...passage(), cube(9, 65, 8, 'cobblestone')]))).toEqual({ _tag: 'Place', target: blockPosition(9, 66, 8) })
      expect(given(meeting(12.5, [...passage(), ...[64, 65, 66].map((y) => cube(9, y, 8, 'stone'))]))).toBeUndefined()
      expect(given(meeting(4.5))).toEqual({ _tag: 'Place', target: blockPosition(7, 64, 8) })
    })

    it('does so to every side', () => {
      const across = [7, 9].flatMap((x) => [cube(x, 64, 8, 'stone'), cube(x, 65, 8, 'stone')])
      for (const [z, cell] of [[12.5, 9], [4.5, 7]] as const) {
        expect(given(see({ blocks: across, entities: [entity('creeper', 8.5, z)] }, [['cobblestone', 2]]))).toEqual({ _tag: 'Place', target: blockPosition(8, 64, cell) })
      }
    })

    it('steps back first where it is already in the next cell, or a block would not go in', () => {
      const back = { _tag: 'Walk', destination: { x: 7.5, y: 64, z: 8.5 } }
      expect(given(meeting(9.5))).toMatchObject(back)
      expect(given(meeting(12.5), laying, { _tag: 'Failed', reason: 'Blocked' })).toMatchObject(back)
      expect(given(meeting(12.5), laying, { _tag: 'Completed' })).toMatchObject({ _tag: 'Place' })
      expect(given(meeting(9.5, passage([8, 9])))).toMatchObject({ _tag: 'Walk', destination: { x: 7.5, y: 63 } })
      expect(given(meeting(9.5, [...passage(), cube(7, 64, 8, 'stone')]))).toMatchObject({ _tag: 'Walk', destination: { x: 7.5, y: 65 } })
      expect(given(meeting(9.5, [...passage(), cube(7, 65, 8, 'stone')]))).toBeUndefined()
    })

    it('goes back up to four steps in one go, as far as it sees the floor', () => {
      const down = (steps: number) => [...passage(), ...Array.from({ length: steps }, (_, step) => cube(6 - step, 62 - step, 8, 'stone'))]
      expect(given(meeting(9.5, down(0)))).toMatchObject({ _tag: 'Walk', destination: { x: 7.5, y: 64 } })
      expect(given(meeting(9.5, down(2)))).toMatchObject({ _tag: 'Walk', destination: { x: 5.5, y: 62 } })
      expect(given(meeting(9.5, down(6)))).toMatchObject({ _tag: 'Walk', destination: { x: 4.5, y: 61 } })
    })

    it('knows a passage by the walls beside its head, all it sees of them', () => {
      const heads = [7, 9].map((z) => cube(8, 65, z, 'stone'))
      expect(given(meeting(12.5, heads))).toEqual({ _tag: 'Place', target: blockPosition(9, 64, 8) })
      expect(given(meeting(12.5, heads.slice(1)))).toBeUndefined()
      expect(given(meeting(12.5, [7, 9].map((z) => cube(8, 64, z, 'stone'))))).toBeUndefined()
    })

    it('goes down its staircase until there is a roof over it, no further than the steps it has cut', () => {
      const down = (lowest?: number) => ({ ...layered({ stairs: { top: BlockAxis(65), heading: 2, refused: ExplorationCount(0) }, ...(lowest === undefined ? {} : { lowest: BlockAxis(lowest) }) }), selected: slot(0) })
      const steps = passage([8, 9])
      expect(given(meeting(12.5, steps), down(50))).toMatchObject({ _tag: 'Walk', destination: { x: 4.5, y: 60 } })
      expect(given(meeting(12.5, steps), down(62))).toMatchObject({ _tag: 'Walk', destination: { x: 6.5, y: 62 } })
      expect(given(meeting(12.5, steps), down())).toMatchObject({ _tag: 'Walk', destination: { x: 7.5, y: 63 } })
      expect(given(meeting(12.5, [...steps, cube(6, 64, 8, 'stone')]), down(50))).toMatchObject({ _tag: 'Walk', destination: { x: 7.5, y: 63 } })
      for (const y of [66, 67]) expect(given(meeting(12.5, [...steps, cube(8, y, 8, 'stone')]), down(50))).toEqual({ _tag: 'Place', target: blockPosition(9, 64, 8) })
      // The ground over the fourth step on is in sight from under the open sky.
      expect(given(meeting(12.5, [...steps, cube(4, 63, 8, 'stone')]), down(50))).toMatchObject({ _tag: 'Walk', destination: { x: 5.5, y: 61 } })
      expect(given(meeting(9.5, [...steps, cube(4, 63, 8, 'stone'), cube(8, 67, 8, 'stone')]), down(50))).toMatchObject({ _tag: 'Walk', destination: { x: 4.5, y: 60 } })
      // At the bottom there is only the wall in front of its head.
      expect(given(meeting(12.5, [...steps, cube(7, 65, 8, 'stone')]), down(50))).toEqual({ _tag: 'Place', target: blockPosition(9, 64, 8) })
    })

    it('goes back into the staircase it has just come out of, away from the creeper', () => {
      const stairs = (heading: Heading) => ({ ...layered({ stairs: { top: BlockAxis(70), heading, refused: ExplorationCount(0) } }), selected: slot(0) })
      const open = [8, 9].map((x) => cube(x, 63, 8, 'stone'))
      expect(given(meeting(12.5, open), stairs(2))).toMatchObject({ _tag: 'Walk', destination: { x: 7.5, y: 63, z: 8.5 } })
      expect(given(meeting(12.5, open), stairs(1))).toBeUndefined()
      expect(given(meeting(12.5, [...open, cube(7, 63, 8, 'stone')]), stairs(2))).toBeUndefined()
      expect(given(meeting(12.5, [...open, cube(7, 64, 8, 'stone')]), stairs(2))).toBeUndefined()
      expect(given(meeting(12.5, open), stage('cook-meat'))).toBeUndefined()
    })

    it('leaves it at that with nothing to lay, none near, or after twelve actions', () => {
      expect(given(meeting(12.5, passage(), []))).toBeUndefined()
      expect(given(meeting(17.5))).toBeUndefined()
      const shut = decideShutOut(creepers)
      expect(Array.from({ length: 13 }, () => shut(laying, meeting(12.5), undefined)?._tag)).toEqual([...Array.from({ length: 12 }, () => 'Continue'), undefined])
      // Then there is still the running.
      const flight = fleeFrom(meeting(12.5))
      const steps = Array.from({ length: 13 }, () => act(flight(laying, meeting(12.5), undefined)))
      expect(steps.map((intent) => typeof intent === 'string' ? intent : intent._tag)).toEqual([...Array.from({ length: 12 }, () => 'Place'), 'Walk'])
    })
  })

  it('walks away from one it has given up attacking, but not for ever where the way is barred', () => {
    const zombies = [EntityKind('zombie')]
    const beside = see({ vitals: { ...SPAWN_VITALS, healthPoints: 8 as typeof SPAWN_VITALS.healthPoints }, entities: [entity('zombie', 9.5, 8.5, 'near')] })
    const memory = layered({ banned: { [ExplorationKey('entity:near')]: SimulationTick(999) } })
    expect(interruptOf(beside, memory)).toBe('flee')
    expect(act(decideExploring(memory, beside, undefined, decideFlee(zombies)))).toMatchObject({ _tag: 'Walk', destination: { x: 0.5, z: 8.5 } })
    const flee = decideFlee(zombies)
    const kept = Array.from({ length: 4 }, () => act(flee(stage('cook-meat'), beside, undefined)))
    expect(kept.map((intent) => typeof intent === 'string' ? intent : intent._tag)).toEqual(['Walk', 'Walk', 'Walk', 'SearchExhausted'])
    const chased = decideFlee(zombies)
    const steps = [8.5, 7, 5.5, 4, 2.5].map((x) => act(chased(stage('cook-meat'), see({ pose: poseAt(x, 64, 8.5), entities: [entity('zombie', x + 1, 8.5)] }), undefined)))
    expect(steps.every((intent) => typeof intent !== 'string' && intent._tag === 'Walk')).toBe(true)
    const between = decideFlee(zombies)
    const paces = Array.from({ length: 41 }, (_, step) => between(stage('cook-meat'), see({ pose: poseAt(step % 2 * 8, 64, 8.5), entities: [entity('zombie', step % 2 * 8 + 1, 8.5)] }), undefined)._tag)
    expect(paces).toEqual([...Array.from({ length: 40 }, () => 'Continue'), 'GaveUp'])
  })

  it('with a sword strikes the one beside it rather than run, unless a creeper is near', () => {
    const wounded = { vitals: { ...SPAWN_VITALS, healthPoints: 8 as typeof SPAWN_VITALS.healthPoints } }
    const sword: Stacks = [['stone_sword', 1]]
    const meeting = (items: Stacks, ...creepers: ReadonlyArray<number>) => see({ ...wounded, entities: [entity('zombie', 9.5, 8.5), ...creepers.map((x) => entity('creeper', x, 8.5))] }, items)
    const met = (seen: AutopilotObservation, resting = { flee: false, strike: false }) => interruptOf(seen, layered(), resting)
    expect(met(meeting(sword))).toBe('strike')
    expect(met(meeting(sword, 15.5))).toBe('strike')
    expect(met(meeting(sword, 13))).toBe('flee')
    expect(met(meeting([]))).toBe('flee')
    expect(met(meeting(sword), { flee: false, strike: true })).toBe('flee')
    const flight = (seen: AutopilotObservation, strikes?: () => boolean) => fleeFrom(seen, strikes)(stage('cook-meat'), seen, undefined)._tag
    expect(flight(meeting(sword))).toBe('Finished')
    expect(flight(meeting(sword, 13))).toBe('Continue')
    expect(flight(meeting(sword), () => false)).toBe('Continue')
  })

  it('leaves an enderman further behind than the others, and does not go back to it at once', () => {
    const flight = (...entities: AutopilotObservation['entities']) => { const seen = see({ entities }); return act(fleeFrom(seen)(stage('cook-meat'), seen, undefined)) }
    expect(flight(entity('enderman', 24.5, 8.5))).toMatchObject({ _tag: 'Walk', destination: { x: 0.5 } })
    expect(flight(entity('zombie', 24.5, 8.5))).toBe('Finished')
    expect(flight(entity('zombie', 9.5, 8.5), entity('enderman', 0.5, 8.5))).toMatchObject({ _tag: 'Walk', destination: { x: 0.5 } })
    const chased = fleeFrom(see({ entities: [entity('enderman', 9.5, 8.5)] }))
    const next = (...entities: AutopilotObservation['entities']) => act(chased(stage('cook-meat'), see({ entities }), undefined))
    expect(next(entity('enderman', 18.5, 8.5), entity('zombie', 7.5, 8.5))).toMatchObject({ _tag: 'Walk', destination: { x: 16.5 } })
    expect(next(entity('enderman', 18.5, 8.5), entity('zombie', -0.5, 8.5))).toMatchObject({ _tag: 'Walk', destination: { x: 0.5 } })
    const region = ExplorationKey('region:overworld:0,1')
    const quarry = { id: EntityId('enderman'), at: { x: 20, z: 8.5 } }
    const interrupted = layered({ approach: { key: region, tried: {} }, quarry }, 'ender-pearls')
    const resumed = (kind: string) => resumeFromFlight(interrupted, layered(), see({ entities: [entity(kind, 20, 8.5)] }), SimulationTick(300))
    expect(resumed('enderman').objective).toEqual(interrupted.objective)
    expect(resumed('enderman').exploration?.banned).toMatchObject({ [region]: 1500, 'entity:enderman': 1500 })
    expect(resumed('enderman').exploration?.quarry).toBeUndefined()
    expect(resumed('zombie').exploration?.banned).toEqual({})
    expect(resumed('zombie').exploration?.quarry).toEqual(quarry)
  })

  it('does not turn straight back to where the one it fled from is', () => {
    const rock = [6, 7, 8].flatMap((y) => [[29, 30], [31, 30]].map(([x, z]) => cube(x!, y, z!, 'deepslate')))
    const floor = [29, 30, 31].map((z) => cube(30, 5, z, 'deepslate'))
    const tunnelling = (tick: number, reason: string, memory: AutopilotMemory) => act(lacking(reason, see({ tick: SimulationTick(tick), pose: poseAt(30.5, 6, 30.5), blocks: [...rock, ...floor], distant: { blocks: [cube(52, 6, 30, 'stone')], entities: [] } }, [['stone_pickaxe', 1]]), memory))
    for (const reason of ['NoVisibleOre', 'NoVisibleAnimal']) {
      const start = { ...layered(), selected: slot(0) }
      const way = (intent: ReturnType<typeof act>): readonly [number, number] => {
        if (typeof intent === 'string' || !('destination' in intent || 'target' in intent) || typeof (intent as { target?: unknown }).target === 'string') throw new Error(JSON.stringify(intent))
        const to = 'destination' in intent ? intent.destination : { x: (intent.target as { x: number }).x + 0.5, z: (intent.target as { z: number }).z + 0.5 }
        return [to.x - 30.5, to.z - 30.5]
      }
      const [dx, dz] = way(tunnelling(100, reason, start))
      const length = Math.hypot(dx, dz)
      const met = see({ pose: poseAt(30.5, 6, 30.5), entities: [{ id: EntityId('spider'), kind: EntityKind('spider'), position: at(30.5 + dx / length * 9, 6, 30.5 + dz / length * 9) }] })
      const fled = resumeFromFlight(start, start, met, SimulationTick(100))
      const [ex, ez] = way(tunnelling(100, reason, fled))
      expect(ex * dx + ez * dz, reason).toBeLessThanOrEqual(0)
      // Only for a while.
      expect(way(tunnelling(1300, reason, fled)), reason).toEqual(way(tunnelling(1300, reason, start)))
    }
  })

  it('goes to the side of the one it fled from after all where there is nowhere else', () => {
    const spider = (x: number, z: number) => ({ id: EntityId('spider'), kind: EntityKind('spider'), position: at(x, 6, z) })
    const beside = [6, 7].map((y) => cube(9, y, 8, 'deepslate')), floor = [cube(9, 5, 8, 'deepslate'), cube(8, 5, 9, 'deepslate'), cube(8, 5, 8, 'deepslate')]
    const pose = poseAt(8.5, 6, 8.5)
    const cells = Array.from({ length: 4 }, () => poolCellOf(column(8, 8)))
    const last = { ...layered({ tunnel: { cells, from: column(8, 8), next: ExplorationCount(0) } }), selected: slot(0) }
    const mine = (memory: AutopilotMemory) => act(lacking('NoVisibleOre', see({ pose, blocks: [...beside, ...floor] }, [['stone_pickaxe', 1]]), memory))
    expect(mine(shunSide(last, spider(18.5, 18.5), SimulationTick(100)))).toEqual(mine(last))
    expect(mine(last)).toMatchObject({ _tag: expect.stringMatching(/Break|Walk/) })
    // Every region but the one to the east has been gone through.
    const visited: Array<ExplorationKey> = []
    for (let rx = -20; rx <= 20; rx += 1) for (let rz = -20; rz <= 20; rz += 1) if (rx !== 1 || rz !== 0) visited.push(ExplorationKey(`region:overworld:${rx},${rz}`))
    const seek = (memory: AutopilotMemory) => act(lacking('NoVisibleAnimal', see(), memory))
    expect(seek(shunSide(layered({ visited }), spider(18.5, 8.5), SimulationTick(100)))).toMatchObject({ _tag: 'Walk', destination: { x: 24, z: 8 } })
    // What is seen on the other side is made for all the same.
    const sheep = [entity('cow', 20, 8.5, 'near'), entity('cow', -20, 8.5, 'far')]
    const hunt = (memory: AutopilotMemory) => act(lacking('NoVisibleAnimal', see({ distant: { blocks: [], entities: sheep } }), memory))
    expect(hunt(layered())).toMatchObject({ destination: { x: 19.25 } })
    expect(hunt(shunSide(layered(), spider(18.5, 8.5), SimulationTick(100)))).toMatchObject({ destination: { x: -19.25 } })
    const trees = [cube(20, 64, 8, 'oak_log'), cube(-20, 64, 8, 'oak_log')]
    const fell = (memory: AutopilotMemory) => act(lacking('NoVisibleLog', see({ distant: { blocks: trees, entities: [] } }), memory))
    expect(fell(layered())).toMatchObject({ destination: { x: 18.5 } })
    expect(fell(shunSide(layered(), spider(18.5, 8.5), SimulationTick(100)))).toMatchObject({ destination: { x: -17.5 } })
    expect(shunSide(stage('logs'), spider(18.5, 8.5), SimulationTick(100))).toEqual(stage('logs'))
    expect(shunSide(layered(), entity('blaze', 18.5, 8.5, 'blaze', 'nether'), SimulationTick(100))).toEqual(layered())
  })

  it('takes a half-done load and pour up again after an interruption', () => {
    const pour = { cell: blockPosition(9, 64, 8), tick: SimulationTick(90) }
    const { exploration: _exploration, ...before } = { ...stage('cook-meat'), smeltPhase: 'fuel' as const }
    const last = { tick: SimulationTick(99), before, intent: { _tag: 'UseItem' as const } }
    const interrupted: AutopilotMemory = { ...layered({ batch: ExplorationCount(5), last }), smeltPhase: 'wait', pour }
    const restarted = nextElementMemory(interrupted, interrupted.objective)
    expect(restarted.smeltPhase).toBeUndefined()
    expect(resumePhases(interrupted, restarted, false)).toMatchObject({ smeltPhase: 'wait', pour, exploration: { batch: 5 } })
    // The fuel that failed to go in is still to be put in.
    expect(resumePhases(interrupted, restarted, true).smeltPhase).toBe('fuel')
    expect(resumePhases({ ...stage('cook-meat'), smeltPhase: 'collect' }, stage('cook-meat'), true)).toEqual({ ...stage('cook-meat'), smeltPhase: 'collect' })
    expect(resumePhases(interrupted, stage('cook-meat'), false).exploration).toBeUndefined()
    expect(resumePhases(layered(), restarted, false)).toEqual(restarted)
  })

  it('goes on counting after an interruption how long there has been no headway', () => {
    const search = (memory: AutopilotMemory, tick: number, changes: Partial<AutopilotObservation> = {}, items: Stacks = []) => intending({ _tag: 'Wait', ticks: NonNegativeTickCount(1) }, see({ tick: SimulationTick(tick), ...changes }, items), memory)
    const interrupt = (memory: AutopilotMemory) => {
      const resumed = resumeElement(memory, nextElementMemory(memory, stage('shelter-or-bed').objective))
      return resumePhases(memory, keepStairs(resumed, nextElementMemory(resumed, memory.objective)), false)
    }
    const begun = search(search(layered(), 100).memory, 3000).memory
    // A meal takes a few ticks, and may itself be interrupted.
    const fed = search(interrupt(interrupt(begun)), 3050).memory
    expect(act(search(fed, 6099))).toMatchObject({ _tag: 'Wait' })
    expect(act(search(fed, 6100))).toBe('SearchExhausted')
    // Hardly any of a night counts.
    const rested = search(interrupt(begun), 16_000).memory
    expect(act(search(rested, 18_899))).toMatchObject({ _tag: 'Wait' })
    expect(act(search(rested, 18_900))).toBe('SearchExhausted')
    // Something new does away with the count.
    expect(act(search(search(interrupt(begun), 3050, {}, [['oak_log', 1]]).memory, 9049))).toMatchObject({ _tag: 'Wait' })
    // Neither does a climb count again for having been broken off.
    const dug = layered({ stairs: { top: BlockAxis(70), heading: 0, refused: ExplorationCount(0) } })
    const climbed = search(search(dug, 100).memory, 200, { pose: poseAt(8.5, 66, 8.5) }).memory
    const lower = { pose: poseAt(8.5, 65, 8.5) }
    expect(act(search(search(interrupt(climbed), 250, lower).memory, 6199, lower))).toMatchObject({ _tag: 'Wait' })
    expect(act(search(search(interrupt(climbed), 250, lower).memory, 6200, lower))).toBe('SearchExhausted')
  })

  it('takes coming to a region below for headway twice, so that going to and fro ends', () => {
    const pose = (x: number) => Schema.decodeUnknownSync(ReplicatedPlayerPoseSchema)({ feetPosition: { x, y: 64, z: 8.5, dimension: 'nether' }, yawRadians: 0, pitchRadians: 0 })
    const pace = (xs: ReadonlyArray<number>, interrupted = -1) => {
      let memory = layered({}, 'ender-pearls')
      for (let step = 0; step < 400; step += 1) {
        const tick = SimulationTick(100 + step * 50)
        const decision = intending({ _tag: 'Wait', ticks: NonNegativeTickCount(50) }, see({ tick, pose: pose(xs[step % xs.length]!) }), memory)
        if (decision._tag !== 'Continue') return { tick, reason: act(decision) }
        memory = decision.memory
        if (step === interrupted) memory = resumePhases(memory, nextElementMemory(resumeElement(memory, nextElementMemory(memory, stage('cook-meat').objective)), memory.objective), false)
      }
      return undefined
    }
    // Each of the two is come to for the second time by the fourth step, at tick 250.
    expect(pace([8.5, 24.5])).toEqual({ tick: 6250, reason: 'SearchExhausted' })
    expect(pace([8.5, 24.5], 60)).toEqual({ tick: 6250, reason: 'SearchExhausted' })
    expect(pace([8.5])).toEqual({ tick: 6100, reason: 'SearchExhausted' })
    // New ground every 5,000 ticks keeps the search going.
    expect(pace(Array.from({ length: 400 }, (_, step) => 8.5 + 16 * Math.floor(step / 100)))).toBeUndefined()
  })

  it('takes the first forty endermen killed below for headway, whatever they dropped', () => {
    const killed: AutopilotOutcome = { _tag: 'Completed', killed: true }
    const search = (memory: AutopilotMemory, tick: number, outcome: AutopilotOutcome | undefined, dimension: string) => {
      const pose = Schema.decodeUnknownSync(ReplicatedPlayerPoseSchema)({ feetPosition: { x: 8.5, y: 64, z: 8.5, dimension }, yawRadians: 0, pitchRadians: 0 })
      return decideExploring(memory, see({ tick: SimulationTick(tick), pose }), outcome, (inner) => ({ _tag: 'Continue', memory: inner, intent: { _tag: 'Wait', ticks: NonNegativeTickCount(1000) } }))
    }
    const hunt = (outcome: AutopilotOutcome, dimension = 'nether') => {
      let memory = layered({}, 'ender-pearls')
      for (let step = 0; step < 400; step += 1) {
        const tick = 100 + step * 1000
        const decision = search(memory, tick, step > 0 && step % 5 === 0 ? outcome : undefined, dimension)
        if (decision._tag !== 'Continue') return { tick, reason: act(decision) }
        memory = decision.memory
      }
      return undefined
    }
    expect(hunt({ _tag: 'Completed' })).toEqual({ tick: 6100, reason: 'SearchExhausted' })
    expect(hunt(killed, 'overworld')).toEqual({ tick: 6100, reason: 'SearchExhausted' })
    // The fortieth falls at tick 200,100, and those after it do not count.
    expect(hunt(killed)).toEqual({ tick: 206_100, reason: 'SearchExhausted' })
    // A kill counts even when the next thing to happen is an interruption.
    const interrupted = search(layered({}, 'ender-pearls'), 100, undefined, 'nether').memory
    const after = (outcome: AutopilotOutcome) => {
      const counted = countKill(interrupted, outcome)
      const resumed = resumePhases(counted, nextElementMemory(resumeElement(counted, nextElementMemory(counted, stage('cook-meat').objective)), counted.objective), false)
      return act(search(search(resumed, 200, undefined, 'nether').memory, 6100, undefined, 'nether'))
    }
    expect(after(killed)).toMatchObject({ _tag: 'Wait' })
    expect(after({ _tag: 'Completed' })).toBe('SearchExhausted')
    expect(countKill(stage('cook-meat'), killed)).toEqual(stage('cook-meat'))
  })

  it('strikes the attacker beside it once, with the best sword it has', () => {
    const zombies = [EntityKind('zombie')]
    const beside = { entities: [entity('zombie', 10.5, 8.5, 'near')] }
    expect(attackerInReach(see({ entities: [entity('zombie', 12.5, 8.5)] }), zombies)).toBeUndefined()
    expect(attackerInReach(see({ entities: [entity('creeper', 9.5, 8.5)] }), zombies)).toBeUndefined()
    expect(attackerInReach(see({ ...beside, pose: poseAt(8.5, 60, 8.5) }), zombies)).toBeUndefined()
    expect(decideStrike(zombies)(stage('logs'), see(), undefined)._tag).toBe('Finished')
    const strike = decideStrike(zombies)
    const armed = see(beside, [['stone_sword', 1], ['iron_sword', 1]])
    expect(act(strike(stage('logs'), armed, undefined))).toEqual({ _tag: 'Select', location: slot(1) })
    const held: AutopilotMemory = { ...stage('logs'), selected: slot(1) }
    expect(act(strike(held, armed, { _tag: 'Completed' }))).toEqual({ _tag: 'Attack', target: 'near' })
    expect(strike(held, armed, { _tag: 'Completed' })._tag).toBe('Finished')
    const missed = decideStrike(zombies)
    expect(act(missed(stage('logs'), see(beside), undefined))).toEqual({ _tag: 'Attack', target: 'near' })
    expect(missed(stage('logs'), see(beside), { _tag: 'Failed', reason: 'OutOfReach' })._tag).toBe('GaveUp')
    // Without a tick going by, a sword that cannot be taken in hand would be asked for again for ever.
    expect(decideStrike(zombies)(stage('logs'), armed, { _tag: 'Failed', reason: 'Unavailable' })._tag).toBe('GaveUp')
  })

  it('takes something in hand before it strikes, once the slot it had there is empty', () => {
    const near = { entities: [entity('zombie', 10.5, 8.5, 'near'), entity('cow', 10.5, 8.5, 'cow'), entity('enderman', 10.5, 8.5, 'tall')] }
    const chores: ReadonlyArray<readonly [Chore, string]> = [[decideStrike([EntityKind('zombie')]), 'near'], [decideFindFood, 'cow'], [decideEyes, 'tall']]
    for (const [chore, target] of chores) {
      const spent = { ...stage('cook-meat'), selected: slot(5) }
      expect(act(chore(spent, see(near, [['dirt', 1]]), undefined))).toEqual({ _tag: 'Select', location: slot(0) })
      expect(act(chore({ ...spent, selected: slot(0) }, see(near, [['dirt', 1]]), { _tag: 'Completed' }))).toEqual({ _tag: 'Attack', target })
    }
    expect(act(decideStrike([EntityKind('zombie')])({ ...stage('cook-meat'), selected: slot(5) }, see(near), undefined))).toEqual({ _tag: 'Attack', target: 'near' })
  })

  it('strikes whoever a blow at the nearest attacker would land on, but nobody that does no harm', () => {
    const spiders = [EntityKind('spider')]
    const mob = (name: string, x: number, y: number, kind = 'spider') => ({ id: EntityId(name), kind: EntityKind(kind), position: at(x, y, 8.5) })
    const target = (entities: AutopilotObservation['entities'], distant: AutopilotObservation['entities'] = []) => act(decideStrike(spiders)(stage('logs'), see({ entities, distant: { blocks: [], entities: distant } }), undefined))
    expect(target([mob('beside', 9.5, 66.4), mob('front', 9.7, 65.5)])).toEqual({ _tag: 'Attack', target: 'front' })
    // Its feet are out of sight.
    expect(target([mob('beside', 9.5, 66.4)], [mob('beside', 9.5, 66.4), mob('front', 9.7, 65.5)])).toEqual({ _tag: 'Attack', target: 'front' })
    expect(target([mob('beside', 9.5, 66.4), mob('cow', 9.4, 65.3, 'cow'), mob('other', 7, 64)])).toEqual({ _tag: 'Attack', target: 'other' })
    expect(target([mob('beside', 9.5, 66.4), mob('cow', 9.4, 65.3, 'cow')])).toEqual({ _tag: 'Attack', target: 'beside' })
    // Too far below for the blow, which is struck all the same.
    expect(target([mob('below', 10.9, 61.6)])).toEqual({ _tag: 'Attack', target: 'below' })
  })

  it('throws away only what gaps are closed with, and keeps enough of that', () => {
    const selected = { ...stage('logs'), selected: slot(0) }
    const crowd = (items: Stacks, free = 0): Stacks => [...Array.from({ length: 36 - free - items.length }, () => ['bucket', 1] as const), ...items]
    const thrown = (items: Stacks, free = 0) => act(decideTidy(selected, see({}, crowd(items, free)), undefined))
    const fill: ReadonlyArray<string> = ['deepslate', 'dirt', 'netherrack', 'cobblestone']
    const plenty: Stacks = [['deepslate', 64], ['deepslate', 64], ['cobblestone', 64]]
    const others = ITEM_TYPES.filter((type) => !fill.includes(type))
    for (let from = 0; from < others.length; from += 33) {
      const held = Array.from({ length: 33 }, (_, index) => [others[(from + index) % others.length]!, 1] as const)
      expect(act(decideTidy(selected, see({}, [...held, ...plenty]), undefined)), held.join()).toEqual({ _tag: 'Drop', location: slot(33) })
      expect(act(decideTidy(selected, see({}, [...held, ['cobblestone', 64]]), undefined)), held.join()).toBe('Finished')
    }
    // A hundred and twenty-eight in all stay, and of the stone that tools are made of sixty-four.
    expect(thrown([['deepslate', 64], ['cobblestone', 64]])).toBe('Finished')
    expect(thrown([['deepslate', 63], ['dirt', 1], ['cobblestone', 64], ['cobblestone', 64]])).toEqual({ _tag: 'Drop', location: slot(32) })
    expect(thrown([['deepslate', 64], ['deepslate', 64], ['deepslate', 64], ['cobblestone', 63]])).toEqual({ _tag: 'Drop', location: slot(32) })
    expect(thrown([['deepslate', 2], ['cobblestone', 64], ['cobblestone', 62]])).toBe('Finished')
    expect(thrown([['deepslate', 64], ['deepslate', 64], ['cobblestone', 5]])).toBe('Finished')
    expect(thrown([['cobblestone', 64], ['cobblestone', 64], ['cobblestone', 5]])).toEqual({ _tag: 'Drop', location: slot(35) })
    expect(thrown([['netherrack', 64], ['netherrack', 64], ['cobblestone', 60], ['cobblestone', 4]])).toEqual({ _tag: 'Drop', location: slot(32) })
    // From fewer than four free slots until there are eight.
    expect(isCrowded(see({}, crowd(plenty, 3)))).toBe(true)
    expect(isCrowded(see({}, crowd(plenty, 4)))).toBe(false)
    expect(isCrowded(see({}, crowd([['cobblestone', 64]], 3)))).toBe(false)
    expect(thrown(plenty, 7)).toMatchObject({ _tag: 'Drop' })
    expect(thrown(plenty, 8)).toBe('Finished')
    expect(act(decideTidy(selected, see({}, crowd(plenty)), { _tag: 'Completed' }))).toMatchObject({ _tag: 'Drop' })
    expect(decideTidy(selected, see({}, crowd(plenty)), { _tag: 'TimedOut' })).toMatchObject({ _tag: 'GaveUp', reason: 'ActionFailed' })
    const calm = { flee: false, strike: false }
    expect(interruptOf(see({ time: noon }, crowd(plenty)), layered(), calm)).toBe('tidy')
    expect(interruptOf(see({ time: noon }, crowd(plenty)), layered(), { ...calm, tidy: true })).toBeUndefined()
  })

  it('goes for food when hurt and hungry with nothing to eat, but not at night, below, or twice at once', () => {
    const calm = { flee: false, strike: false }
    const vitals = (healthPoints: number, hungerPoints: number) => ({ ...SPAWN_VITALS, healthPoints: healthPoints as typeof SPAWN_VITALS.healthPoints, hungerPoints: hungerPoints as typeof SPAWN_VITALS.hungerPoints })
    const run = (changes: Partial<AutopilotObservation> = {}, items: Stacks = [], end = 'iron-pickaxe', resting = {}) => interruptOf(see({ vitals: vitals(12, 17), time: noon, ...changes }, items), layered({}, end), { ...calm, ...resting })
    expect(run()).toBe('hunt')
    expect(run({ vitals: vitals(13, 17) })).toBeUndefined()
    expect(run({ vitals: vitals(12, 18) })).toBeUndefined()
    expect(run({}, [['beef', 1]])).toBe('eat')
    expect(run({}, [], 'cook-meat')).toBeUndefined()
    expect(run({}, [], 'iron-pickaxe', { hunt: true })).toBeUndefined()
    expect(run({ time: { ticks: 0, dayLengthTicks: 24000 } as AutopilotObservation['time'] })).toBe('night')
    const { feetPosition } = poseAt(8.5, 64, 8.5)
    expect(run({ pose: { ...poseAt(8.5, 64, 8.5), feetPosition: at(feetPosition.x, feetPosition.y, feetPosition.z, 'nether') } })).toBeUndefined()
  })

  it('hunts for a few pieces of meat, raw or cooked, and leaves it at that', () => {
    const cow = { entities: [entity('cow', 9.5, 8.5)] }
    const next = (items: Stacks, changes: Partial<AutopilotObservation> = cow) => act(decideFindFood(stage('cook-meat'), see(changes, items), undefined))
    expect(next([])).toEqual({ _tag: 'Attack', target: 'cow' })
    expect(next([['beef', 1], ['cooked_beef', 1]])).toEqual({ _tag: 'Attack', target: 'cow' })
    expect(next([['beef', 2], ['cooked_chicken', 1]])).toBe('Finished')
    expect(next([['stone_sword', 1]])).toMatchObject({ _tag: 'Select', location: slot(0) })
    expect(next([], {})).toBe('NoVisibleAnimal')
  })

  it('closes itself in to heal after a meal when badly hurt, but not on a staircase', () => {
    const vitals = (healthPoints: number) => ({ ...SPAWN_VITALS, healthPoints: healthPoints as typeof SPAWN_VITALS.healthPoints })
    const stairs = { top: BlockAxis(65), heading: 0 as const, refused: ExplorationCount(0) }
    expect(healsHere(see({ vitals: vitals(12) }), layered())).toBe(true)
    expect(healsHere(see({ vitals: vitals(13) }), layered())).toBe(false)
    expect(healsHere(see({ vitals: vitals(12) }), layered({ stairs }))).toBe(false)
    expect(healsHere(see({ vitals: vitals(12) }), layered({ stairs: { ...stairs, top: BlockAxis(64) } }))).toBe(true)
  })

  it('digs at its feet when sand has come down on it, before anything else', () => {
    const inner = () => { throw new Error('nothing else comes first') }
    const next = (blocks: AutopilotObservation['blocks'], memory: AutopilotMemory = layered()) => decideExploring(memory, see({ blocks }), undefined, inner)
    const eyes = cube(8, 65, 8, 'sand'), legs = cube(8, 64, 8, 'gravel')
    expect(act(next([eyes]))).toEqual({ _tag: 'Break', target: legs.position })
    expect(act(next([legs]))).toEqual({ _tag: 'Break', target: legs.position })
    // What the player stands in is no reason to dig, nor is what could not be dug three times.
    expect(() => next([cube(8, 64, 8, 'dandelion')])).toThrow('nothing else')
    expect(() => next([eyes], layered({ banned: { [ExplorationKey('block:8,64,8')]: SimulationTick(999) } }))).toThrow('nothing else')
  })

  it('goes up beside the sand over its head, and through it only where there is no other way', () => {
    const over = cube(8, 66, 8, 'sand')
    const walls = [[9, 8], [8, 9], [7, 8], [8, 7]].flatMap(([x, z]) => [63, 64, 65].map((y) => cube(x!, y, z!, 'stone')))
    const stairs = { top: BlockAxis(70), heading: 0 as const, refused: ExplorationCount(0) }
    const decided = (blocks: AutopilotObservation['blocks']) => lacking('NoVisibleLog', see({ blocks }, [['stone_pickaxe', 1]]), { ...layered({ stairs }), selected: slot(0) })
    const next = (blocks: AutopilotObservation['blocks']) => act(decided(blocks))
    expect(next([...walls, over])).toMatchObject({ _tag: 'Break', target: { y: 65 } })
    // Once it has all come down, the way up from here is open again.
    expect(decided([...walls, over]).memory.exploration?.stairs?.refused).toBe(0)
    expect(next([...walls, cube(8, 66, 8, 'stone')])).toMatchObject({ _tag: 'Break', target: { x: 8, y: 66, z: 8 } })
    expect(next([...walls.map((wall) => ({ ...wall, block: id('obsidian') })), over])).toMatchObject({ _tag: 'Break', target: { x: 8, y: 66, z: 8 } })
  })

  it('comes back from an errand with the ground covered before it, but not with the hole it left', () => {
    const stairs = { top: BlockAxis(64), heading: 1 as const, refused: ExplorationCount(0) }
    const visited = [ExplorationKey('region:overworld:4,4')]
    const interrupted = layered({ stairs, visited }, 'iron-pickaxe')
    const errand = layered({ visited: [ExplorationKey('region:overworld:0,0')] })
    const back = resumeElsewhere(interrupted, errand)
    expect(back.objective).toEqual(interrupted.objective)
    expect(back.exploration).toEqual({ ...errand.exploration, visited })
    expect(resumeElsewhere(stage('iron-pickaxe'), errand)).toEqual({ ...errand, objective: stage('iron-pickaxe').objective })
    expect(resumeElsewhere(interrupted, stage('cook-meat'))).toEqual({ ...stage('cook-meat'), objective: interrupted.objective })
  })

  it('goes back up the staircase when something out of sight strikes it, and on another way', () => {
    const stairs = { top: BlockAxis(70), heading: 0 as const, refused: ExplorationCount(2) }
    const memory = layered({ stairs })
    const struck = see({ time: { ticks: 12000, dayLengthTicks: 24000 } as AutopilotObservation['time'], vitals: { ...SPAWN_VITALS, healthPoints: 17 as typeof SPAWN_VITALS.healthPoints } })
    const calm = { flee: false, strike: false }
    expect(interruptOf(struck, memory, calm, 20)).toBe('retreat')
    expect(interruptOf(struck, memory, calm, 18)).toBeUndefined()
    expect(interruptOf(struck, memory)).toBeUndefined()
    expect(interruptOf(struck, layered(), calm, 20)).toBeUndefined()
    expect(interruptOf({ ...struck, entities: [entity('zombie', 9.5, 8.5)] }, memory, calm, 20)).toBe('strike')
    const retreat = decideRetreat(0)
    const behind = see({ blocks: [cube(7, 64, 8, 'stone')] })
    const taken = Array.from({ length: 13 }, () => act(retreat(memory, behind, undefined)))
    expect(taken[0]).toMatchObject({ _tag: 'Walk', destination: { x: 7.5, y: 65, z: 8.5 } })
    expect(taken.map((intent) => typeof intent === 'string' ? intent : intent._tag)).toEqual([...Array.from({ length: 12 }, () => 'Walk'), 'Finished'])
    expect(decideRetreat(0)({ ...memory, selected: slot(0) }, see(), undefined)._tag).toBe('Finished')
    expect(turnStairs(memory).exploration?.stairs).toEqual({ top: 70, heading: 1, refused: 0 })
    expect(turnStairs(layered({ stairs: { top: BlockAxis(70), heading: 3, refused: ExplorationCount(1), ahead: ExplorationCount(5) } })).exploration?.stairs).toEqual({ top: 70, heading: 0, refused: 0 })
    expect(turnStairs(layered()).exploration?.stairs).toBeUndefined()
    expect(turnStairs(stage('logs'))).toEqual(stage('logs'))
  })

  it('carries what was learnt into the next element and back from a detour', () => {
    const stairs = { top: BlockAxis(64), heading: 1 as const, refused: ExplorationCount(0) }
    const memory: AutopilotMemory = { ...layered({ stairs, lowest: BlockAxis(60), visited: [ExplorationKey('a')] }), selected: slot(2), end: {} as NonNullable<AutopilotMemory['end']> }
    const same = nextElementMemory(memory, memory.objective)
    expect(same).toMatchObject({ selected: slot(2), end: {}, exploration: { stairs, visited: ['a'] } })
    const other = nextElementMemory(memory, stage('logs').objective)
    expect(other.exploration?.visited).toEqual([])
    expect(resumeElement(memory, other).exploration).toMatchObject({ stairs, lowest: 60, visited: ['a'] })
    expect(resumeElement(layered(), other).exploration?.stairs).toBeUndefined()
    expect(resumeElement(stage('cook-meat'), other).objective).toEqual(stage('cook-meat').objective)
    expect(nextElementMemory(stage('logs'), stage('logs').objective).exploration).toBeUndefined()
  })

  it('packs a table and wood for the way down', () => {
    const run = (items: Stacks, blocks: AutopilotObservation['blocks'] = []) => act(decidePack(stage('logs'), see({ blocks }, items), undefined))
    expect(run([['oak_planks', 4]])).toMatchObject({ _tag: 'Craft', grid: { width: 2 } })
    expect(run([['oak_log', 1]])).toMatchObject({ _tag: 'Craft', grid: { width: 1 } })
    expect(run([])).toBe('NoVisibleLog')
    expect(run([['oak_planks', 3]], [cube(12, 64, 8, 'oak_log'), cube(9, 64, 8, 'oak_log')])).toMatchObject({ _tag: 'Break', target: { x: 9 } })
    expect(run([['crafting_table', 1], ['oak_log', 11]], [cube(12, 64, 8, 'oak_log'), cube(9, 64, 8, 'oak_log')])).toMatchObject({ _tag: 'Break', target: { x: 9 } })
    expect(run([['crafting_table', 1], ['oak_log', 11]])).toBe('NoVisibleLog')
    expect(run([['crafting_table', 1], ['oak_log', 12]])).toBe('Finished')
  })

  it('fills the bucket at the nearest water', () => {
    const run = (items: Stacks, blocks: AutopilotObservation['blocks'] = [], memory: AutopilotMemory = stage('bucket')) => act(decideFetchWater(memory, see({ blocks }, items), undefined))
    const water = [cube(12, 63, 8, 'water'), cube(10, 63, 8, 'water')]
    expect(run([['bucket', 1]])).toBe('NoVisibleFluid')
    expect(run([['bucket', 1]], water)).toMatchObject({ _tag: 'Select' })
    expect(run([['bucket', 1]], water, { ...stage('bucket'), selected: slot(0) })).toMatchObject({ _tag: 'UseBlock', target: { x: 10 } })
    expect(run([['water_bucket', 1]])).toBe('Finished')
  })

  it('makes another pickaxe once the last one is nearly worn out', () => {
    const worn = (uses: number, items: Stacks, blocks: AutopilotObservation['blocks'] = []) => {
      const view = see({ blocks }, [['stone_pickaxe', 1], ...items])
      return { ...view, storage: { ...view.storage, inventoryDurability: view.storage.inventoryDurability.map((_, index) => index === 0 ? { current: uses, max: 131 } : null) } } as unknown as AutopilotObservation
    }
    const run = (view: AutopilotObservation, memory: AutopilotMemory = stage('iron-pickaxe')) => act(decideSparePickaxe(memory, view, undefined))
    expect(wantsSparePickaxe(worn(11, [['cobblestone', 3], ['oak_log', 8]]))).toBe(false)
    expect(wantsSparePickaxe(worn(10, [['cobblestone', 2], ['oak_log', 8]]))).toBe(false)
    expect(wantsSparePickaxe(worn(10, [['cobblestone', 3], ['oak_log', 1]]))).toBe(false)
    expect(wantsSparePickaxe(worn(10, [['cobblestone', 3], ['stick', 2], ['crafting_table', 1]]))).toBe(true)
    // Without wood, only a table left behind within reach of a walk will do.
    const left = (x: number) => layered({ stairs: { top: BlockAxis(100), heading: 0, refused: ExplorationCount(0) }, places: { [ExplorationKey('overworld:crafting_table')]: blockPosition(x, 64, 8) } }, 'iron-pickaxe').exploration
    expect(wantsSparePickaxe(worn(10, [['cobblestone', 3], ['stick', 2]]), left(20))).toBe(true)
    expect(wantsSparePickaxe(worn(10, [['cobblestone', 3], ['stick', 2]]), left(40))).toBe(false)
    expect(run(worn(11, []))).toBe('Finished')
    expect(run(worn(10, [['cobblestone', 3], ['oak_log', 2]]))).toMatchObject({ _tag: 'Craft', grid: { width: 1 } })
    expect(run(worn(10, [['cobblestone', 3], ['oak_planks', 8]]))).toMatchObject({ _tag: 'Craft', grid: { width: 1, height: 2 } })
    expect(run(worn(10, [['cobblestone', 3], ['stick', 2], ['oak_planks', 4]]))).toMatchObject({ _tag: 'Craft', grid: { width: 2 } })
    expect(run(worn(10, [['cobblestone', 3], ['stick', 2], ['oak_log', 1]]))).toMatchObject({ _tag: 'Craft', grid: { width: 1 } })
    const kit: Stacks = [['cobblestone', 3], ['stick', 2], ['crafting_table', 1]]
    expect(run(worn(10, kit))).toBe('NoPlacementSpace')
    expect(run(worn(10, kit, [cube(9, 63, 8, 'stone')]), { ...stage('iron-pickaxe'), selected: slot(3) })).toMatchObject({ _tag: 'Place', target: { x: 9, y: 64 } })
    expect(run(worn(10, kit, [cube(9, 64, 8, 'crafting_table')]))).toMatchObject({ _tag: 'Craft', grid: { width: 3 }, station: { x: 9 } })
  })

  it('makes a spare one before the last is worn, where that takes no making of room', () => {
    const holding = (uses: ReadonlyArray<number>, items: Stacks, blocks: AutopilotObservation['blocks'] = [cube(9, 63, 8, 'stone')]) => {
      const view = see({ blocks }, [...uses.map(() => ['stone_pickaxe', 1] as const), ...items])
      return { ...view, storage: { ...view.storage, inventoryDurability: view.storage.inventoryDurability.map((_, index) => uses[index] === undefined ? null : { current: uses[index], max: 131 }) } } as unknown as AutopilotObservation
    }
    const kit: Stacks = [['cobblestone', 3], ['oak_log', 2]]
    expect(wantsSparePickaxe(holding([100], kit))).toBe(true)
    expect(wantsSparePickaxe(holding([10, 100], kit))).toBe(true)
    expect(wantsSparePickaxe(holding([11, 100], kit))).toBe(false)
    expect(wantsSparePickaxe(holding([100], kit, []))).toBe(false)
    expect(wantsSparePickaxe(holding([100], kit, [cube(9, 64, 8, 'crafting_table')]))).toBe(true)
    // The planks, the sticks, the table and the pickaxe each take a slot.
    const filler = (free: number): Stacks => Array.from({ length: 33 - free }, () => ['dirt', 64] as const)
    expect(wantsSparePickaxe(holding([100], [...kit, ...filler(4)]))).toBe(true)
    expect(wantsSparePickaxe(holding([100], [...kit, ...filler(3)]))).toBe(false)
    expect(wantsSparePickaxe(holding([10], [...kit, ...filler(3)]))).toBe(true)
    const ready: Stacks = [['cobblestone', 3], ['stick', 2], ['crafting_table', 1]]
    // One more stack than the kit, so this leaves one slot free and then none.
    expect(wantsSparePickaxe(holding([100], [...ready, ...filler(2)]))).toBe(true)
    expect(wantsSparePickaxe(holding([100], [...ready, ...filler(1)]))).toBe(false)
  })

  it('keeps the stone for a pickaxe back from the floors it lays, unless there is no time for that', () => {
    const cell = blockPosition(9, 63, 8)
    const laid = { _tag: 'Act', intent: { _tag: 'Place', target: cell } }
    expect(fillStep(see({}, [['cobblestone', 4]]), 'cobblestone', cell)).toEqual(laid)
    expect(fillStep(see({}, [['cobblestone', 3]]), 'cobblestone', cell)).toEqual({ _tag: 'Refused' })
    expect(fillStep(see({}, [['cobblestone', 3]]), 'cobblestone', cell, true)).toEqual(laid)
    expect(fillStep(see({}, [['cobblestone', 3], ['dirt', 1]]), 'cobblestone', cell)).toEqual({ _tag: 'Act', intent: { _tag: 'Select', location: slot(1) } })
  })

  it('starts the next element from the bottom of the staircase', () => {
    const stairs = { top: BlockAxis(64), heading: 1 as const, refused: ExplorationCount(0) }
    const other = nextElementMemory(layered({ stairs, lowest: BlockAxis(60) }), stage('logs').objective)
    expect(keepStairs(layered({ stairs, lowest: BlockAxis(60) }), other).exploration).toMatchObject({ stairs, lowest: 60 })
    expect(keepStairs(layered({ stairs }), other).exploration?.lowest).toBeUndefined()
    expect(keepStairs(stage('logs'), other)).toBe(other)
    expect(keepStairs(layered({ stairs }), stage('logs'))).toEqual(stage('logs'))
  })
})

describe('exploring decisions', () => {
  it('names the target of each kind of action', () => {
    const near = blockPosition(9, 64, 8)
    const key = (intent: AutopilotIntent) => (intending(intent) as { memory: AutopilotMemory }).memory.exploration?.last?.key
    const grid = Result.getOrThrow(craftGrid(1, 1, ['oak_log']))
    expect(key({ _tag: 'UseBlock', target: near })).toBe('block:9,64,8')
    expect(key({ _tag: 'Place', target: near })).toBe('block:9,63,8')
    expect(key({ _tag: 'Craft', grid })).toBeUndefined()
    expect(key({ _tag: 'Craft', grid, station: near })).toBe('block:9,64,8')
    expect(key({ _tag: 'Wait', ticks: NonNegativeTickCount(1) })).toBeUndefined()
    const far = blockPosition(30, 64, 8)
    expect(act(intending({ _tag: 'UseBlock', target: far }))).toMatchObject({ _tag: 'Walk' })
    expect(act(intending({ _tag: 'Craft', grid, station: far }))).toMatchObject({ _tag: 'Walk' })
    expect(act(intending({ _tag: 'UseBlock', target: blockPosition(8, 80, 8) }))).toMatchObject({ _tag: 'Walk', destination: { x: 8.5, z: 8.5 } })
    expect(act(intending({ _tag: 'Attack', target: EntityId('gone') }))).toMatchObject({ _tag: 'Attack' })
  })

  it('uses a block 4.4 blocks away and walks to one 4.6 blocks away', () => {
    const target = blockPosition(13, 65, 8)
    const from = (distance: number) => act(intending({ _tag: 'UseBlock', target }, see({ pose: poseAt(13 - distance, 64, 8.5) })))
    expect(from(4.4)).toEqual({ _tag: 'UseBlock', target })
    expect(from(4.6)).toMatchObject({ _tag: 'Walk' })
  })

  it('walks back to a station out of sight and leaves out what is banned', () => {
    const remembered = { [ExplorationKey('overworld:furnace')]: blockPosition(2, 64, 2), [ExplorationKey('nether:crafting_table')]: blockPosition(3, 64, 3) }
    const banned = { [ExplorationKey('block:1,64,1')]: SimulationTick(500), [ExplorationKey('entity:cow')]: SimulationTick(500) }
    let seen: AutopilotObservation | undefined
    const view = see({ blocks: [cube(1, 64, 1, 'stone'), cube(9, 64, 8, 'crafting_table')], entities: [entity('cow', 10, 8)], distant: { blocks: [cube(1, 64, 1, 'stone')], entities: [entity('cow', 30, 8)] } })
    const decision = decideExploring(layered({ places: remembered, banned }), view, undefined, (memory, observation) => { seen = observation; return { _tag: 'Finished', memory } })
    expect(decision._tag).toBe('Finished')
    expect(seen?.blocks.map((block) => block.position.x)).toEqual([9, 2])
    expect([seen?.entities, seen?.distant?.blocks, seen?.distant?.entities]).toEqual([[], [], []])
  })

  it('rewinds a failed action, keeping what is now in hand', () => {
    const before = stage('cook-meat')
    const last = { tick: SimulationTick(99), before: { ...before, smeltPhase: 'fuel' as const }, intent: { _tag: 'UseItem' as const } }
    let given: AutopilotMemory | undefined
    const rules = (memory: AutopilotMemory): AutopilotDecision => { given = memory; return { _tag: 'Finished', memory } }
    decideExploring({ ...layered({ last }), selected: slot(1) }, see(), { _tag: 'Failed', reason: 'OutOfReach' }, rules)
    expect(given).toMatchObject({ smeltPhase: 'fuel', selected: slot(1) })
    decideExploring(layered({ last }), see(), { _tag: 'Completed', selected: slot(3) }, rules)
    expect(given?.selected).toEqual(slot(3))
    decideExploring(layered({ last }), see(), { _tag: 'Failed', reason: 'OutOfReach' }, rules)
    expect(given?.selected).toBeUndefined()
    const walking = { ...last, intent: { _tag: 'Walk' as const, destination: at(1, 64, 1) } }
    decideExploring(layered({ last: walking }), see(), { _tag: 'TimedOut' }, rules)
    expect(given?.smeltPhase).toBeUndefined()
  })

  it('turns the staircase after a failed step and clears refusals once it goes lower', () => {
    const stairs = { top: BlockAxis(70), heading: 0 as const, refused: ExplorationCount(2) }
    const last = { tick: SimulationTick(99), before: stage('cook-meat'), intent: { _tag: 'UseItem' as const }, key: ExplorationKey('stairs:x') }
    const finished = (memory: AutopilotMemory, view = see()) => decideExploring(memory, view, { _tag: 'Failed', reason: 'OutOfReach' }, (inner) => ({ _tag: 'Finished', memory: inner }))
    expect(finished(layered({ last, stairs, lowest: BlockAxis(64) })).memory.exploration?.stairs).toMatchObject({ heading: 1, refused: 3 })
    expect(finished(layered({ last, stairs, lowest: BlockAxis(65) })).memory.exploration?.stairs).toMatchObject({ refused: 0 })
  })

  it('walks to what it wants when that is seen far off', () => {
    const distant = { blocks: [cube(40, 64, 8, 'oak_log'), cube(20, 64, 8, 'oak_log'), cube(8, 64, 9, 'oak_log'), cube(30, 64, 8, 'gravel'), cube(8, 64, 30, 'water')], entities: [entity('cow', 40, 8, 'far'), entity('cow', 20, 8, 'near'), entity('sheep', 8, 30)] }
    const view = see({ distant })
    const towards = (reason: string, memory = layered()) => (act(lacking(reason, view, memory)) as { destination: { x: number; z: number } }).destination
    expect(towards('NoVisibleLog').x).toBeCloseTo(18.5, 0)
    expect(towards('NoVisibleGravel').x).toBeGreaterThan(27)
    expect(towards('NoVisibleFluid').z).toBeGreaterThan(27)
    expect(towards('NoVisibleAnimal').x).toBeCloseTo(19.25, 0)
    expect(towards('NoVisibleAnimal', layered({}, 'shelter-or-bed')).z).toBeGreaterThan(28)
    expect(towards('NoVisibleAnimal', layered({}, 'morning')).z).toBeGreaterThan(28)
    expect(act(lacking('NoVisibleFluid', see({}, [['water_bucket', 1]])))).toBe('NoVisibleFluid')
    expect(act(lacking('ActionFailed', see()))).toBe('ActionFailed')
  })

  it('chooses another approach when the near side of a distant block is obstructed', () => {
    const distant = { blocks: [cube(10, 64, 10, 'oak_log')], entities: [] }
    const clear = act(lacking('NoVisibleLog', see({ distant })))
    expect(clear).toMatchObject({ _tag: 'Walk', destination: { x: expect.closeTo(9.0858, 3), z: expect.closeTo(9.0858, 3) } })
    const obstructed = act(lacking('NoVisibleLog', see({ blocks: [cube(9, 64, 9, 'stone')], distant })))
    expect(obstructed).toMatchObject({ _tag: 'Walk', destination: { x: 8.5, z: 10.5 } })
    const overhead = act(lacking('NoVisibleLog', see({ blocks: [cube(9, 65, 9, 'stone')], distant })))
    expect(overhead).toMatchObject({ _tag: 'Walk', destination: { x: 8.5, z: 10.5 } })
    const allSides = [[8, 10], [12, 10], [10, 8], [10, 12], [9, 9], [9, 11], [11, 9], [11, 11]].map(([x, z]) => cube(x!, 64, z!, 'stone'))
    const nowhere = act(lacking('NoVisibleLog', see({ blocks: allSides, distant })))
    expect(nowhere).toMatchObject({ _tag: 'Walk', destination: { x: expect.closeTo(9.0858, 3), z: expect.closeTo(9.0858, 3) } })
  })

  it('visits regions one by one and gives up when none is left', () => {
    const first = lacking('NoVisibleLog', see()) as Extract<AutopilotDecision, { _tag: 'Continue' }>
    const again = lacking('NoVisibleLog', see({ tick: SimulationTick(101) }), first.memory)
    expect(act(again)).toEqual(first.intent)
    const third = lacking('NoVisibleLog', see({ tick: SimulationTick(102) }), (again as typeof first).memory)
    const fourth = lacking('NoVisibleLog', see({ tick: SimulationTick(103) }), (third as typeof first).memory)
    const banned = (fourth as typeof first).memory.exploration?.banned ?? {}
    expect(Object.keys(banned)).toHaveLength(1)
    const visited = Array.from({ length: 41 * 41 }, (_, index) => ExplorationKey(`region:overworld:${index % 41 - 20},${Math.floor(index / 41) - 20}`))
    expect(act(lacking('NoVisibleLog', see(), layered({ visited })))).toBe('SearchExhausted')
    expect(act(lacking('NoVisibleLog', see(), layered({ banned: Object.fromEntries(visited.map((key) => [key, SimulationTick(999)])) })))).toBe('SearchExhausted')
  })

  it('mines stone beside its feet, or else digs stairs for it', () => {
    expect(act(lacking('NoVisibleStone', see({ blocks: [cube(9, 63, 8, 'stone')] })))).toMatchObject({ _tag: 'Break', target: { x: 9 } })
    const ground = [cube(9, 63, 8, 'dirt'), cube(9, 64, 8, 'dirt')]
    expect(act(lacking('NoVisibleStone', see({ blocks: ground }, [['stone_pickaxe', 1]])))).toMatchObject({ _tag: 'Select' })
    expect(act(lacking('NoVisibleOre', see({ blocks: ground }, [['stone_pickaxe', 1]]), { ...layered(), selected: slot(0) }))).toMatchObject({ _tag: 'Break' })
    expect(act(lacking('NoVisibleOre', see()))).toMatchObject({ _tag: 'Walk' })
    expect(act(lacking('NoVisibleOre', see({ pose: poseAt(8.5, 8, 8.5) })))).toBe('SearchExhausted')
    const walls = [[9, 8], [8, 9], [7, 8], [8, 7]].map(([x, z]) => cube(x!, 63, z!, 'bedrock'))
    expect(act(lacking('NoVisibleOre', see({ blocks: walls })))).toBe('SearchExhausted')
    const down = layered({ stairs: { top: BlockAxis(70), heading: 3, refused: ExplorationCount(0) } })
    expect(act(lacking('NoVisibleLog', see({ blocks: [cube(8, 64, 9, 'stone'), cube(9, 64, 8, 'stone'), cube(7, 64, 8, 'stone'), cube(8, 64, 7, 'stone')] }), down))).toMatchObject({ _tag: 'Walk' })
    expect(stairStep(see(), 'up', 0, undefined)).toEqual({ _tag: 'Refused' })
  })

  it('turns the staircase away from a block it could not cut three times', () => {
    const walls = [cube(8, 64, 9, 'stone'), cube(9, 64, 8, 'stone'), cube(7, 64, 8, 'stone'), cube(8, 64, 7, 'stone'), cube(8, 65, 9, 'stone')]
    const memory = { ...layered({ stairs: { top: BlockAxis(70), heading: 3, refused: ExplorationCount(0) } }), selected: slot(0) }
    const climb = (from: AutopilotMemory, tick: number, outcome?: AutopilotOutcome) =>
      decideExploring(from, see({ tick: SimulationTick(tick), blocks: walls }, [['stone_pickaxe', 1]]), outcome, (inner) => ({ _tag: 'GaveUp', memory: inner, reason: 'NoVisibleLog' }))
    let decision = climb(memory, 100)
    for (const tick of [101, 102]) {
      expect(act(decision)).toEqual({ _tag: 'Break', target: { x: 8, y: 65, z: 9 } })
      decision = climb(decision.memory, tick, { _tag: 'Failed', reason: 'OutOfReach' })
    }
    expect(act(decision)).toEqual({ _tag: 'Break', target: { x: 8, y: 65, z: 9 } })
    expect(act(climb(decision.memory, 103, { _tag: 'Failed', reason: 'OutOfReach' }))).toMatchObject({ _tag: 'Walk', destination: { x: 7.5, y: 65, z: 8.5 } })
  })

  it('makes room by cutting a wall or else stepping aside', () => {
    expect(act(lacking('NoPlacementSpace', see({ blocks: [cube(9, 64, 8, 'stone')] })))).toMatchObject({ _tag: 'Break' })
    // A wall that would not be cut is left for the next one.
    const barred = layered({ banned: { [ExplorationKey('block:9,64,8')]: SimulationTick(700) } })
    expect(act(lacking('NoPlacementSpace', see({ blocks: [cube(9, 64, 8, 'stone'), cube(8, 64, 9, 'stone')] }), barred))).toMatchObject({ _tag: 'Break', target: { x: 8, z: 9 } })
    expect(act(lacking('NoPlacementSpace', see({ blocks: [cube(9, 64, 8, 'stone')] }), barred))).toMatchObject({ _tag: 'Walk' })
    expect(act(lacking('NoWalkableFloor', see()))).toMatchObject({ _tag: 'Walk' })
    expect(act(lacking('NoWalkableFloor', see({ blocks: [cube(9, 64, 8, 'nether_portal')] })))).toMatchObject({ _tag: 'Walk' })
    const ledge = layered({ banned: { [ExplorationKey('room:8,8')]: SimulationTick(700) } })
    expect(act(lacking('NoPlacementSpace', see({}, [['cobblestone', 4]]), { ...ledge, selected: slot(0) }))).toMatchObject({ _tag: 'Place', target: { y: 63 } })
    expect(act(lacking('NoPlacementSpace', see(), ledge))).toBe('SearchExhausted')
  })

  it('leaves the table and furnace beside it standing when it makes room, in sight or not', () => {
    const armed = (places: AutopilotExploration['places'] = {}) => ({ ...layered({ places }), selected: slot(0) })
    const run = (blocks: AutopilotObservation['blocks'], memory = armed()) => act(lacking('NoPlacementSpace', see({ blocks }, [['stone_pickaxe', 1]]), memory))
    const table = cube(9, 64, 8, 'crafting_table'), wall = cube(8, 64, 9, 'stone')
    const known = armed({ [ExplorationKey('overworld:crafting_table')]: table.position })
    expect(run([], known)).toMatchObject({ _tag: 'Walk' })
    expect(run([wall], known)).toEqual({ _tag: 'Break', target: wall.position })
    expect(run([table, cube(7, 64, 8, 'furnace')])).toMatchObject({ _tag: 'Walk' })
    expect(run([table, wall])).toEqual({ _tag: 'Break', target: wall.position })
  })

  it('makes no room where lava would come in, and cuts it with a pickaxe', () => {
    const wall = cube(9, 64, 8, 'stone'), other = cube(8, 64, 9, 'stone'), lava = cube(10, 64, 8, 'lava')
    const run = (blocks: AutopilotObservation['blocks'], memory = layered()) => act(lacking('NoPlacementSpace', see({ blocks }, [['gravel', 4], ['stone_pickaxe', 1]]), memory))
    const armed = { ...layered(), selected: slot(1) }
    expect(run([wall], { ...layered(), selected: slot(0) })).toEqual({ _tag: 'Select', location: slot(1) })
    expect(run([wall], armed)).toEqual({ _tag: 'Break', target: wall.position })
    expect(run([wall, lava], armed)).toMatchObject({ _tag: 'Walk' })
    expect(run([wall, lava, other], armed)).toEqual({ _tag: 'Break', target: other.position })
    // One it has just put up against lava hides it from sight.
    const sealed = { ...layered({ banned: { [ExplorationKey('tunnel:9,8')]: SimulationTick(700) } }), selected: slot(1) }
    expect(run([wall, other], sealed)).toEqual({ _tag: 'Break', target: other.position })
    expect(run([wall], sealed)).toMatchObject({ _tag: 'Walk' })
  })

  it.effect('sees no creature of another dimension far off', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: new Map(), loaded: ['0,0'] } })
    const seen = yield* observeDistant({ pose: poseAt(8.5, 64, 8.5), entities: [entity('cow', 10, 8, 'below', 'nether')], blocks: [], getBlock: world.chunkStore.getBlock })
    expect(seen.entities).toEqual([])
  }))
})

describe('digging decisions', () => {
  const pick: Stacks = [['stone_pickaxe', 1], ['cobblestone', 8]]
  const held = (memory: AutopilotMemory): AutopilotMemory => ({ ...memory, selected: slot(0) })
  const deep = (changes: Partial<AutopilotExploration> = {}, end = 'iron-pickaxe') => held(layered({ stairs: { top: BlockAxis(70), heading: 0, refused: ExplorationCount(0) }, ...changes }, end))
  const down = poseAt(8.5, 8, 8.5)
  const floor = [cube(9, 7, 8, 'deepslate'), cube(7, 7, 8, 'deepslate'), cube(8, 7, 9, 'deepslate'), cube(8, 7, 7, 'deepslate')]
  const wallOf = (x: number, z: number, name: BlockName = 'deepslate') => [cube(x, 9, z, name), cube(x, 8, z, name)]

  it('goes level only onto a floor it sees, and never beside a fluid', () => {
    const step = (blocks: AutopilotObservation['blocks'], items: Stacks = pick, selected: Item | undefined = 'stone_pickaxe') => tunnelStep(see({ pose: down, blocks }, items), 0, selected)
    expect(step([...floor, ...wallOf(9, 8)])).toMatchObject({ intent: { _tag: 'Break', target: { x: 9, y: 9, z: 8 } } })
    expect(step(floor)).toMatchObject({ intent: { _tag: 'Walk', destination: { x: 9.5, y: 8, z: 8.5 } } })
    expect(step([], pick, 'cobblestone')).toMatchObject({ intent: { _tag: 'Place', target: { x: 9, y: 7, z: 8 } } })
    expect(step([])).toMatchObject({ intent: { _tag: 'Select', location: slot(1) } })
    expect(step([], [['stone_pickaxe', 1]])).toEqual({ _tag: 'Refused' })
    expect(step([...floor, ...wallOf(9, 8), cube(10, 8, 8, 'lava')])).toEqual({ _tag: 'Refused' })
    expect(step([cube(9, 7, 8, 'lava')])).toEqual({ _tag: 'Refused' })
    expect(step([...floor, ...wallOf(9, 8, 'bedrock')])).toEqual({ _tag: 'Refused' })
    expect(stairStep(see({ blocks: [cube(9, 62, 8, 'lava')] }), 'down', 0, undefined)).toEqual({ _tag: 'Refused' })
    expect(stairStep(see({ blocks: [cube(8, 63, 8, 'stone')] }), 'down', 0, undefined)).toEqual({ _tag: 'Refused' })
    expect(stairStep(see({ blocks: [cube(8, 63, 8, 'stone'), cube(9, 62, 8, 'stone')] }), 'down', 0, undefined)).toMatchObject({ intent: { _tag: 'Walk', destination: { x: 9.5, y: 63 } } })
  })

  it('keeps the last of an iron or diamond pickaxe for what only it can mine', () => {
    const step = (uses: number) => {
      const view = see({ pose: down, blocks: [...floor, ...wallOf(9, 8)] }, [['stone_pickaxe', 1], ['iron_pickaxe', 1]])
      const inventoryDurability = view.storage.inventoryDurability.map((_, index) => index === 1 ? { current: uses, max: 250 } : null)
      return tunnelStep({ ...view, storage: { ...view.storage, inventoryDurability } } as unknown as AutopilotObservation, 0, 'stone_pickaxe')
    }
    expect(step(41)).toMatchObject({ intent: { _tag: 'Select', location: slot(1) } })
    expect(step(40)).toMatchObject({ intent: { _tag: 'Break' } })
  })

  it('finds a way round what is blocked, or none', () => {
    const from = column(0, 0)
    expect(headingTowards(from, column(5, 0), () => false)).toBe(0)
    expect(headingTowards(from, column(0, -5), () => false)).toBe(3)
    expect([1, 3]).toContain(headingTowards(from, column(5, 0), ({ x, z }) => x === 1 && z === 0))
    expect(headingTowards(from, column(5, 0), ({ x }) => x === 2)).toBeUndefined()
  })

  it('leaves no pool in a square untouched by its lines', () => {
    for (const cell of [column(0, 0), column(-1, 2)]) for (const from of [column(cell.x * 64 + 3, cell.z * 64 + 60), column(cell.x * 64 + 60, cell.z * 64 + 3)]) {
      const ends = tunnelEnds(cell, from)
      expect(Math.hypot(ends[0]!.x - from.x, ends[0]!.z - from.z)).toBeLessThan(10)
      const beside = new Set<string>()
      for (let line = 0; line < ends.length; line += 2) {
        const [a, b] = [ends[line]!, ends[line + 1]!]
        expect(a.z).toBe(b.z)
        for (let x = Math.min(a.x, b.x) - 1; x <= Math.max(a.x, b.x) + 1; x += 1) for (const dz of [-1, 0, 1]) beside.add(`${x},${a.z + dz}`)
      }
      for (let cx = 6; cx <= 57; cx += 1) for (let cz = 6; cz <= 57; cz += 1) {
        const met = Array.from({ length: 81 }, (_, index) => [index % 9 - 4, Math.floor(index / 9) - 4] as const)
          .some(([dx, dz]) => dx * dx + dz * dz <= 9 && Math.abs(dx) <= 2 && beside.has(`${cell.x * 64 + cx + dx},${cell.z * 64 + cz + dz}`))
        expect(met, `${cx},${cz}`).toBe(true)
      }
    }
    expect(poolCellOf(column(-1, 64))).toEqual({ x: -1, z: 1 })
  })

  it('names the open cell a block is seen through', () => {
    const feet = at(8.5, 8, 8.5)
    expect(cellBefore(feet, blockPosition(12, 9, 8))).toEqual(blockPosition(11, 9, 8))
    expect(cellBefore(feet, blockPosition(8, 9, 5))).toEqual(blockPosition(8, 9, 6))
    expect(cellBefore(feet, blockPosition(9, 6, 8))).toEqual(blockPosition(9, 7, 8))
  })

  it('tunnels at the bottom, turns away from what fails, and ends after its squares', () => {
    const view = (tick: number, blocks = [...floor, ...wallOf(9, 8), ...wallOf(7, 8), ...wallOf(8, 9), ...wallOf(8, 7)]) => see({ pose: down, blocks, tick: SimulationTick(tick) }, pick)
    const first = lacking('NoVisibleOre', view(100), deep()) as Extract<AutopilotDecision, { _tag: 'Continue' }>
    expect(first.intent).toMatchObject({ _tag: 'Break' })
    expect(first.memory.exploration).toMatchObject({ tunnel: { cells: [{ x: 0, z: 0 }] }, last: { key: expect.stringMatching(/^tunnel:/) } })
    const lost = { _tag: 'TimedOut' } as const
    const again = decideExploring({ ...first.memory, exploration: { ...first.memory.exploration!, failures: { [first.memory.exploration!.last!.key!]: ExplorationCount(2) } } }, view(101), lost, (memory) => ({ _tag: 'GaveUp', memory, reason: 'NoVisibleOre' }))
    expect(act(again)).not.toEqual(first.intent)
    const all = { cells: [0, 1, 2, 3].map((x) => column(x, 0)), from: column(8, 8), next: ExplorationCount(16) }
    expect(act(lacking('NoVisibleOre', view(100), deep({ tunnel: all })))).toBe('SearchExhausted')
    const one = lacking('NoVisibleOre', view(100), deep({ tunnel: { ...all, cells: [column(0, 0)] } }))
    expect(one).toMatchObject({ memory: { exploration: { tunnel: { cells: [{ x: 0, z: 0 }, { x: 1, z: 0 }] } } } })
    const arrived = see({ pose: poseAt(9.5, 8, 9.5), blocks: [cube(10, 7, 9, 'deepslate')] }, pick)
    expect(lacking('NoVisibleOre', arrived, deep({ tunnel: { cells: [column(0, 0)], from: column(8, 8), next: ExplorationCount(0) } }))).toMatchObject({ memory: { exploration: { tunnel: { next: 1 } } } })
  })

  it('goes back down for the lava it remembers once it has water', () => {
    const wet: Stacks = [...pick, ['water_bucket', 1]]
    const key = ExplorationKey('overworld:lava')
    const run = (places: AutopilotExploration['places'], pose = down) => lacking('NoVisibleFluid', see({ pose, blocks: floor }, wet), deep({ places }, 'obsidian')) as Extract<AutopilotDecision, { _tag: 'Continue' }>
    expect(run({ [key]: blockPosition(3, 9, 8) }).intent).toMatchObject({ _tag: 'Walk', destination: { x: 7.5 } })
    const gone = run({ [key]: blockPosition(9, 9, 8) }).memory.exploration
    expect(gone?.places[key]).toBeUndefined()
    expect(gone?.tunnel).toBeDefined()
    expect(run({ [key]: blockPosition(3, 9, 8) }, poseAt(8.5, 20, 8.5)).memory.exploration?.last?.key).toMatch(/^stairs:/)
  })

  it('walls off lava in sight, except when it has come for it', () => {
    const lava = [...floor, cube(11, 8, 8, 'lava')]
    const run = (memory: AutopilotMemory, blocks: AutopilotObservation['blocks'] = lava, items = pick) => act(intending({ _tag: 'UseItem' }, see({ pose: down, blocks }, items), memory))
    const filling = { ...deep(), selected: slot(1) }
    expect(run(deep())).toMatchObject({ _tag: 'Select', location: slot(1) })
    expect(run(filling)).toMatchObject({ _tag: 'Place', target: { x: 10, y: 8, z: 8 } })
    const placed = intending({ _tag: 'UseItem' }, see({ pose: down, blocks: lava }, pick), filling).memory.exploration
    expect(Object.keys(placed?.banned ?? {})).toEqual(['tunnel:10,8', 'tunnel:11,8'])
    expect(placed?.places[ExplorationKey('overworld:lava')]).toEqual(blockPosition(11, 8, 8))
    for (const [memory, blocks, items] of [
      [layered(), lava, pick],
      [deep({}, 'obsidian'), lava, pick],
      [deep(), [cube(13, 8, 8, 'lava')], pick],
      [deep(), [cube(8, 10, 8, 'lava')], pick],
      [deep(), [...lava, cube(10, 8, 8, 'lava'), cube(9, 8, 8, 'glass')], pick],
      [deep({ banned: { [ExplorationKey('seal:10,8,8')]: SimulationTick(999) } }), lava, pick],
      [deep(), lava, [['stone_pickaxe', 1]] as Stacks],
    ] as const) expect(run(memory, blocks, items)).toEqual({ _tag: 'UseItem' })
    const nearest = [...floor, cube(11, 8, 8, 'lava'), cube(8, 8, 10, 'lava')]
    expect(run(filling, nearest)).toMatchObject({ _tag: 'Place', target: { x: 8, y: 8, z: 9 } })
  })

  it('gives up at once on a gap it could not fill', () => {
    const key = ExplorationKey('tunnel:9,8')
    const last = { tick: SimulationTick(99), before: deep(), intent: { _tag: 'Place' as const, target: blockPosition(9, 7, 8) }, key }
    const failed = decideExploring(deep({ last }), see({ pose: down }), { _tag: 'Failed', reason: 'OutOfReach' }, (memory) => ({ _tag: 'Finished', memory }))
    expect(failed.memory.exploration?.banned[key]).toBe(700)
    const sealed = ExplorationKey('seal:9,8,8')
    const refused = decideExploring(deep({ last: { ...last, key: sealed } }), see({ pose: down }), { _tag: 'Failed', reason: 'OutOfReach' }, (memory) => ({ _tag: 'Finished', memory }))
    expect(refused.memory.exploration?.banned[sealed]).toBe(700)
  })

  it('steps sideways when a staircase can go no further', () => {
    const wet = [cube(10, 63, 8, 'water'), cube(8, 63, 10, 'water'), cube(6, 63, 8, 'water'), cube(8, 63, 6, 'water')]
    const ground = [[9, 8], [8, 9], [7, 8], [8, 7]].map(([x, z]) => cube(x!, 63, z!, 'stone'))
    const run = (stairs: Partial<NonNullable<AutopilotExploration['stairs']>>, blocks = [...ground, ...wet]) => lacking('NoVisibleOre', see({ blocks }, pick), deep({ stairs: { top: BlockAxis(70), heading: 1, refused: ExplorationCount(0), ...stairs } }))
    expect(run({})).toMatchObject({ intent: { _tag: 'Walk', destination: { x: 8.5, z: 9.5 } }, memory: { exploration: { stairs: { heading: 1, refused: 0, shifts: 1 } } } })
    expect(run({ heading: 0, refused: ExplorationCount(3) })).toMatchObject({ intent: { _tag: 'Walk', destination: { x: 8.5, z: 9.5 } } })
    expect(act(run({ shifts: ExplorationCount(16), recuts: ExplorationCount(RECUT_LIMIT) }))).toBe('SearchExhausted')
    const walled = run({}, [...ground, ...wet, cube(8, 65, 9, 'stone'), cube(8, 64, 9, 'stone')])
    expect(walled).toMatchObject({ intent: { _tag: 'Break' }, memory: { exploration: { stairs: { refused: 4, shifts: 0 } } } })
    expect(act(run({}, [...ground, ...wet, cube(8, 60, 8, 'bedrock')]))).toBe('SearchExhausted')
  })

  it('cuts the staircase again a good way off to the side before it gives up on the depth', () => {
    const wet = [cube(10, 63, 8, 'water'), cube(8, 63, 10, 'water'), cube(6, 63, 8, 'water'), cube(8, 63, 6, 'water')]
    const ground = [[9, 8], [8, 9], [7, 8], [8, 7]].map(([x, z]) => cube(x!, 63, z!, 'stone'))
    const stairs = { top: BlockAxis(70), heading: 1 as const, refused: ExplorationCount(0), shifts: ExplorationCount(16) }
    const run = (changes: Partial<NonNullable<AutopilotExploration['stairs']>>, blocks = [...ground, ...wet]) => lacking('NoVisibleOre', see({ blocks }, pick), deep({ stairs: { ...stairs, ...changes } }))
    expect(run({})).toMatchObject({ intent: { _tag: 'Walk', destination: { x: 7.5, y: 64, z: 8.5 } }, memory: { exploration: { stairs: { top: 70, heading: 2, refused: 0, shifts: 0, recuts: 1, ahead: 31 } } } })
    expect(run({ recuts: ExplorationCount(RECUT_LIMIT - 1) })).toMatchObject({ intent: { _tag: 'Walk' }, memory: { exploration: { stairs: { recuts: RECUT_LIMIT } } } })
    // Where one side is barred it takes the other, and on where both are.
    const barred = (...cells: ReadonlyArray<readonly [number, number]>) => [...ground, ...wet, ...cells.map(([x, z]) => cube(x, 64, z, 'water'))]
    expect(run({}, barred([7, 8]))).toMatchObject({ memory: { exploration: { stairs: { heading: 0, recuts: 1 } } } })
    expect(run({}, barred([7, 8], [9, 8]))).toMatchObject({ memory: { exploration: { stairs: { heading: 3, recuts: 1 } } } })
    expect(act(run({}, barred([7, 8], [9, 8], [8, 7], [8, 9])))).toBe('SearchExhausted')
    expect(act(run({}, [...ground, ...wet, cube(8, 60, 8, 'bedrock')]))).toBe('SearchExhausted')
    // A step further down than ever starts the count again.
    const deeper = lacking('NoVisibleOre', see({ blocks: ground }, pick), deep({ stairs: { ...stairs, recuts: ExplorationCount(2) }, lowest: BlockAxis(65) }))
    expect(deeper.memory.exploration?.stairs).toEqual({ top: 70, heading: 1, refused: 0 })
  })

  it('looks for a way down from four places in all, however far the water below reaches', () => {
    // Wherever it stands, water is next to each cell it would cut to go down.
    const flooded = ({ x, z }: Readonly<{ x: number; z: number }>) => [[1, 0], [0, 1], [-1, 0], [0, -1]].flatMap(([dx, dz]) => [cube(x + dx!, 63, z + dz!, 'stone'), cube(x + 2 * dx!, 63, z + 2 * dz!, 'water')])
    const next = (memory: AutopilotMemory, feet: Readonly<{ x: number; z: number }>, step: number, outcome: AutopilotOutcome | undefined) =>
      decideExploring(memory, see({ tick: SimulationTick(100 + step), pose: poseAt(feet.x + 0.5, 64, feet.z + 0.5), blocks: flooded(feet) }, pick), outcome, (inner) => ({ _tag: 'GaveUp', memory: inner, reason: 'NoVisibleOre' }))
    let feet = { x: 8, z: 8 }
    let decision = next(deep({ stairs: { top: BlockAxis(70), heading: 1, refused: ExplorationCount(0) } }), feet, 0, undefined)
    const places = new Map([[0, feet]])
    for (let step = 1; step < 1000 && decision._tag === 'Continue' && decision.intent._tag === 'Walk'; step += 1) {
      feet = { x: Math.floor(decision.intent.destination.x), z: Math.floor(decision.intent.destination.z) }
      decision = next(decision.memory, feet, step, { _tag: 'Completed' })
      places.set(decision.memory.exploration?.stairs?.recuts ?? 0, feet)
    }
    const ended = act(decision)
    expect(ended).toBe('SearchExhausted')
    expect([...places.keys()]).toEqual(Array.from({ length: RECUT_LIMIT + 1 }, (_, count) => count))
    const ends = [...places.values()]
    for (const [index, { x, z }] of ends.slice(1).entries()) expect(Math.abs(x - ends[index]!.x) + Math.abs(z - ends[index]!.z)).toBeGreaterThanOrEqual(32)
  })

  it('goes further along the level each time before it looks for a way down again', () => {
    const wet = [cube(10, 63, 8, 'water'), cube(8, 63, 10, 'water'), cube(6, 63, 8, 'water'), cube(8, 63, 6, 'water')]
    const ground = [[9, 8], [8, 9], [7, 8], [8, 7]].map(([x, z]) => cube(x!, 63, z!, 'stone'))
    const run = (stairs: Partial<NonNullable<AutopilotExploration['stairs']>>, blocks: AutopilotObservation['blocks'] = ground) => {
      const decision = lacking('NoVisibleOre', see({ blocks }, pick), deep({ stairs: { top: BlockAxis(70), heading: 1, refused: ExplorationCount(0), ...stairs } }))
      return { intent: act(decision), stairs: decision.memory.exploration?.stairs }
    }
    for (const [shifts, ahead] of [[0, 0], [3, 3], [15, 8]] as const) {
      expect(run({ shifts: ExplorationCount(shifts) }, [...ground, ...wet])).toMatchObject({ intent: { _tag: 'Walk' }, stairs: { shifts: shifts + 1, ahead } })
    }
    // The floor on the way is left whole.
    const along = { shifts: ExplorationCount(4), ahead: ExplorationCount(3) }
    expect(run(along)).toMatchObject({ intent: { _tag: 'Walk', destination: { x: 8.5, y: 64, z: 9.5 } }, stairs: { shifts: 4, ahead: 2 } })
    expect(run(along, [...ground, cube(8, 65, 9, 'stone')])).toMatchObject({ intent: { _tag: 'Break', target: { x: 8, y: 65, z: 9 } }, stairs: { shifts: 4, ahead: 3 } })
    expect(run({ ...along, ahead: ExplorationCount(0) })).toMatchObject({ intent: { _tag: 'Break', target: { x: 8, y: 63, z: 9 } } })
    // What bars the way ends the stretch, and so does a step that fails.
    const barred = run(along, [...ground, cube(8, 64, 10, 'water')])
    expect(barred.intent).toMatchObject({ _tag: 'Break', target: { x: 7, y: 63, z: 8 } })
    expect(barred.stairs?.ahead).toBeUndefined()
    const last = { tick: SimulationTick(99), before: deep(), intent: { _tag: 'Walk' as const, destination: at(8.5, 64, 9.5) }, key: ExplorationKey('stairs:along:3') }
    const stopped = decideExploring(deep({ last, stairs: { top: BlockAxis(70), heading: 1, refused: ExplorationCount(0), ...along }, lowest: BlockAxis(8) }), see(), { _tag: 'Failed', reason: 'Blocked' }, (memory) => ({ _tag: 'Finished', memory }))
    expect(stopped.memory.exploration?.stairs).toEqual({ top: 70, heading: 2, refused: 1, shifts: 4 })
  })

  it('lays the floor again where it finds a cave under it, and then looks another way', () => {
    const over = (x: number) => see({ pose: poseAt(x, 64, 8.5), blocks: [cube(8, 63, 8, 'stone')] }, pick)
    const laid = { intent: { _tag: 'Place', target: { x: 9, y: 63, z: 8 } } }
    expect(stairStep(over(8.5), 'down', 0, 'cobblestone')).toMatchObject(laid)
    expect(stairStep(over(8.5), 'down', 0, 'stone_pickaxe')).toMatchObject({ intent: { _tag: 'Select', location: slot(1) } })
    // From the far half of the cell the player's own floor hides what lies below, so the edge comes first.
    expect(stairStep(over(8.4), 'down', 0, 'cobblestone')).toMatchObject({ intent: { _tag: 'Walk', destination: { x: 8.85, y: 64, z: 8.5 } } })
    expect(stairStep(over(8.4), 'down', 2, 'cobblestone')).toMatchObject({ intent: { _tag: 'Place', target: { x: 7 } } })
    const run = (x: number) => lacking('NoVisibleOre', over(x), { ...deep(), selected: slot(1) })
    expect(run(8.5)).toMatchObject({ ...laid, memory: { exploration: { stairs: { heading: 1, refused: 1 }, last: { key: 'block:9,62,8' } } } })
    const nearer = run(8.4)
    expect(nearer).toMatchObject({ intent: { _tag: 'Walk' }, memory: { exploration: { stairs: { heading: 0, refused: 0 } } } })
    expect(nearer.memory.exploration?.last?.key).toBeUndefined()
  })

  it('lays the floor again although the stage rules would rather hold the pickaxe', () => {
    const over = see({ pose: poseAt(8.5, 64, 8.5), blocks: [cube(8, 63, 8, 'stone')] }, [['wooden_pickaxe', 1], ['cobblestone', 8]])
    const first = decideExploring(deep({}, 'stone-pickaxe'), over, undefined)
    expect(first).toMatchObject({ intent: { _tag: 'Select', location: slot(1) } })
    const second = decideExploring(first.memory, over, { _tag: 'Completed', selected: slot(1) })
    expect(second).toMatchObject({ intent: { _tag: 'Place', target: { x: 9, y: 63, z: 8 } }, memory: { selected: slot(1) } })
    // Once time has passed, the rules have their way again.
    expect(decideExploring(first.memory, { ...over, tick: SimulationTick(over.tick + 1) }, { _tag: 'Completed', selected: slot(1) })).toMatchObject({ intent: { _tag: 'Select', location: slot(0) } })
    const stone = { ...over, blocks: [...over.blocks, cube(10, 64, 8, 'stone')] }
    expect(decideExploring(first.memory, stone, { _tag: 'Completed', selected: slot(1) })).toMatchObject({ intent: { _tag: 'Select', location: slot(0) } })
  })

  it('looks over the edge from the same distance on every side, and west and north of the origin too', () => {
    for (const [heading, [dx, dz]] of HEADINGS.entries()) {
      const from = (back: number) => stairStep(see({ pose: poseAt(-7.5 + dx * (0.5 - back), 64, -3.5 + dz * (0.5 - back)), blocks: [cube(-8, 63, -4, 'stone')] }, pick), 'down', heading as Heading, 'cobblestone')
      expect(from(0.53)).toMatchObject({ intent: { _tag: 'Place', target: { x: -8 + dx, y: 63, z: -4 + dz } } })
      expect(from(0.55)).toMatchObject({ intent: { _tag: 'Walk', destination: { x: -7.5 + dx * 0.35, y: 64, z: -3.5 + dz * 0.35 } } })
    }
  })

  it('may go as many stretches again on each new level', () => {
    const stairs = { top: BlockAxis(70), heading: 2 as Heading, refused: ExplorationCount(2), shifts: ExplorationCount(9) }
    const at64 = (lowest: number) => decideExploring(deep({ stairs, lowest: BlockAxis(lowest) }), see(), undefined, (memory) => ({ _tag: 'Finished', memory })).memory.exploration?.stairs
    expect(at64(65)).toEqual({ top: 70, heading: 2, refused: 0 })
    expect(at64(64)).toEqual(stairs)
  })

  it('counts refusals anew after each step taken', () => {
    const last = { tick: SimulationTick(99), before: deep(), intent: { _tag: 'UseItem' as const }, key: ExplorationKey('stairs:x') }
    const stairs = { top: BlockAxis(70), heading: 2 as Heading, refused: ExplorationCount(2) }
    const taken = decideExploring(deep({ last, stairs, lowest: BlockAxis(8) }), see(), { _tag: 'Completed' }, (memory) => ({ _tag: 'Finished', memory }))
    expect(taken.memory.exploration?.stairs).toEqual({ top: 70, heading: 2, refused: 0 })
  })

  it('does not take the block in hand for a step taken, nor go back to a way that would not be laid', () => {
    const over = [cube(8, 63, 8, 'stone')]
    const rules = (memory: AutopilotMemory) => ({ _tag: 'GaveUp', memory, reason: 'NoVisibleOre' } as const)
    const stairs = { top: BlockAxis(70), heading: 0 as Heading, refused: ExplorationCount(4) }
    const tried: Array<AutopilotIntent> = []
    let decision = decideExploring(deep({ stairs, lowest: BlockAxis(8) }), see({ blocks: over }, pick), undefined, rules)
    for (let tick = 101; decision._tag === 'Continue'; tick += 1) {
      tried.push(decision.intent)
      const outcome = decision.intent._tag === 'Select' ? { _tag: 'Completed', selected: decision.intent.location } as const : { _tag: 'Failed', reason: 'OutOfReach' } as const
      decision = decideExploring(decision.memory, see({ tick: SimulationTick(tick), blocks: over }, pick), outcome, rules)
    }
    expect(act(decision)).toBe('SearchExhausted')
    expect(tried.flatMap((intent) => intent._tag === 'Place' ? [[intent.target.x, intent.target.z]] : [])).toEqual([[9, 8], [8, 9], [7, 8], [8, 7]])
  })

  it('goes along another way once a block on the first will not give', () => {
    const wet = [cube(10, 63, 8, 'water'), cube(8, 63, 10, 'water'), cube(6, 63, 8, 'water'), cube(8, 63, 6, 'water')]
    const ground = [[9, 8], [8, 9], [7, 8], [8, 7]].map(([x, z]) => cube(x!, 63, z!, 'stone'))
    const blocks = [...ground, ...wet, cube(9, 65, 8, 'stone')]
    const run = (banned: AutopilotExploration['banned']) => act(lacking('NoVisibleOre', see({ blocks }, pick), deep({ banned, stairs: { top: BlockAxis(70), heading: 0, refused: ExplorationCount(4) } })))
    expect(run({})).toMatchObject({ _tag: 'Break', target: { x: 9, y: 65, z: 8 } })
    expect(run({ [ExplorationKey('block:9,65,8')]: SimulationTick(101) })).toMatchObject({ _tag: 'Walk', destination: { x: 8.5, z: 9.5 } })
    expect(run({ [ExplorationKey('block:9,65,8')]: SimulationTick(100) })).toMatchObject({ _tag: 'Break' })
  })

  it('steps onto the floor it has laid instead of digging it up for a staircase', () => {
    const laid = { tick: SimulationTick(99), before: deep(), intent: { _tag: 'Place' as const, target: blockPosition(9, 63, 8) }, key: ExplorationKey('stairs:0,0') }
    const stairs = { top: BlockAxis(70), heading: 0 as Heading, refused: ExplorationCount(4) }
    const blocks = [cube(8, 63, 8, 'stone'), cube(9, 63, 8, 'cobblestone')]
    const next = decideExploring(deep({ last: laid, stairs, lowest: BlockAxis(8) }), see({ blocks }, pick), { _tag: 'Completed' }, (memory) => ({ _tag: 'GaveUp', memory, reason: 'NoVisibleOre' }))
    expect(act(next)).toMatchObject({ _tag: 'Walk', destination: { x: 9.5, y: 64, z: 8.5 } })
  })

  it('does not take digging up and laying the same block for headway', () => {
    const finish = (memory: AutopilotMemory, tick: number, stones: number) => decideExploring(memory, see({ tick: SimulationTick(tick) }, [['cobblestone', stones]]), undefined, (inner) => ({ _tag: 'Finished', memory: inner }))
    const first = finish(layered(), 100, 5)
    const fewer = finish(first.memory, 3000, 4)
    expect(finish(fewer.memory, 6099, 5)._tag).toBe('Finished')
    expect(finish(fewer.memory, 6100, 5)._tag).toBe('GaveUp')
    expect(finish(fewer.memory, 6100, 6)._tag).toBe('Finished')
  })

  it('takes a step that ends on the old level for a failed one', () => {
    const stairs = { top: BlockAxis(70), heading: 2 as Heading, refused: ExplorationCount(1) }
    const walk = (y: number) => ({ tick: SimulationTick(99), before: deep(), intent: { _tag: 'Walk' as const, destination: at(9.5, y, 8.5) }, key: ExplorationKey('stairs:x') })
    const after = (y: number) => decideExploring(deep({ last: walk(y), stairs, lowest: BlockAxis(8) }), see(), { _tag: 'Completed' }, (memory) => ({ _tag: 'Finished', memory })).memory.exploration?.stairs
    expect(after(65)).toMatchObject({ heading: 3, refused: 2 })
    expect(after(64)).toMatchObject({ heading: 2, refused: 0 })
  })

  it('measures a staircase from where it begins, not from how deep the last one went', () => {
    const begun = decideExploring(layered({ lowest: BlockAxis(30) }), see(), undefined, (memory) => ({ _tag: 'Finished', memory }))
    expect(begun.memory.exploration?.lowest).toBe(64)
    const stairs = { top: BlockAxis(70), heading: 1 as const, refused: ExplorationCount(0), shifts: ExplorationCount(1) }
    const lower = decideExploring({ ...begun.memory, exploration: { ...begun.memory.exploration!, stairs } }, see({ pose: poseAt(8.5, 63, 8.5) }), undefined, (memory) => ({ _tag: 'Finished', memory }))
    expect(lower.memory.exploration?.stairs?.shifts).toBeUndefined()
  })

  it('counts climbing out as progress, but not hopping about on the surface', () => {
    const at64 = (exploration: AutopilotExploration) => decideExploring({ ...deep(), exploration }, see({ tick: SimulationTick(9000) }), undefined, (memory) => ({ _tag: 'Finished', memory }))
    const from = (changes: Partial<AutopilotExploration>, stairs = true) => {
      const { stairs: dug, ...plain } = deep({ lowest: BlockAxis(50), visited: [ExplorationKey('region:overworld:0,0')], ...changes }).exploration!
      const kept: AutopilotExploration = stairs ? { ...plain, stairs: dug! } : plain
      const marked = at64({ ...kept, progress: { mark: ExplorationKey(stairs ? '|1|50,63' : '|1|'), tick: SimulationTick(200) } })
      return marked._tag
    }
    expect(from({ highest: BlockAxis(63) })).toBe('Finished')
    expect(from({ highest: BlockAxis(63) }, false)).toBe('GaveUp')
    // Back at the lowest level after a climb that led nowhere.
    const { stairs: dug, ...plain } = deep({ lowest: BlockAxis(64), highest: BlockAxis(72), visited: [ExplorationKey('region:overworld:0,0')] }).exploration!
    expect(at64({ ...plain, stairs: dug!, progress: { mark: ExplorationKey('|1|64,72'), tick: SimulationTick(200) } })._tag).toBe('GaveUp')
  })

  it('cuts its way out of a hollow before it gives a region up', () => {
    const hollow = [[9, 8], [8, 9], [7, 8], [8, 7]].flatMap(([x, z]) => [63, 64, 65, 66].map((y) => cube(x!, y, z!, 'stone')))
    const run = (tick: number, memory: AutopilotMemory, blocks: AutopilotObservation['blocks'] = hollow) => lacking('NoVisibleLog', see({ blocks, tick: SimulationTick(tick) }, pick), memory) as Extract<AutopilotDecision, { _tag: 'Continue' }>
    const stuck = (memory: AutopilotMemory, blocks: AutopilotObservation['blocks'] = hollow) => [100, 101, 102, 103].reduce((carried, tick) => run(tick, carried, blocks).memory, memory)
    const out = stuck(layered())
    expect(out.exploration).toMatchObject({ banned: {}, stairs: { top: 72, escape: true } })
    expect(run(104, out).intent).toMatchObject({ _tag: expect.stringMatching(/^(Select|Break)$/) })
    // Walks that find no first step to take come to the same.
    const barred = [100, 101, 102, 103].reduce((carried, tick) => decideExploring(carried, see({ blocks: hollow, tick: SimulationTick(tick) }, pick), tick === 100 ? undefined : { _tag: 'Failed', reason: 'Blocked' }, (inner) => ({ _tag: 'GaveUp', memory: inner, reason: 'NoVisibleLog' })).memory, layered())
    expect(barred.exploration).toMatchObject({ banned: {}, stairs: { top: 72, escape: true } })
    // In the open again, the search goes on; a region that is no nearer after that is given up.
    const again = run(104, out, []).memory
    expect(again.exploration?.stairs).toBeUndefined()
    expect(Object.keys(stuck(again, []).exploration?.banned ?? {})).toHaveLength(1)
    // Each further region that cannot be walked to is climbed towards from twice as high.
    const tried = (escapes: number) => Object.fromEntries(Array.from({ length: 6 }, (_, index) => [ExplorationKey(`region:overworld:9,${index}`), { best: ExplorationDistance(1), misses: ExplorationCount(0), ...(index < escapes ? { escaped: true as const } : {}) }]))
    for (const [escapes, top] of [[1, 80], [2, 96], [3, 128], [6, 128]] as const) {
      expect(stuck(layered({ approach: { key: ExplorationKey('region:overworld:9,7'), tried: tried(escapes) } })).exploration?.stairs?.top).toBe(top)
    }
    // It is no staircase to go down by or to climb back to a station on.
    const deeper = lacking('NoVisibleOre', see({ blocks: hollow }, pick), out)
    expect(deeper.memory.exploration?.stairs?.escape).toBeUndefined()
    for (const [point, heading] of [[{ x: 200, z: 8 }, 2], [{ x: -200, z: 8 }, 0], [{ x: 8, z: 200 }, 3], [{ x: 8, z: -200 }, 1]] as const) {
      const far = layered({ origin: point })
      const visited = Array.from({ length: 81 * 81 }, (_, index) => [index % 81 - 40, Math.floor(index / 81) - 40] as const)
        .filter(([rx, rz]) => rx !== Math.floor(point.x / 16) || rz !== Math.floor(point.z / 16)).map(([rx, rz]) => ExplorationKey(`region:overworld:${rx},${rz}`))
      expect(stuck({ ...far, exploration: { ...far.exploration!, visited } }).exploration?.stairs?.heading).toBe(heading)
    }
  })

  it('cuts coal in sight on the way down', () => {
    const seen = see({ blocks: [cube(9, 64, 8, 'coal_ore')] }, [['wooden_pickaxe', 1]])
    expect(act(decideExploring({ ...layered({}, 'torch'), selected: slot(0) }, seen, undefined))).toMatchObject({ _tag: 'Break', target: { x: 9 } })
  })

  it('goes past a line end that is barred, even from beside it', () => {
    const search = { cells: [column(0, 0)], from: column(8, 8), next: ExplorationCount(0) }
    const beside = see({ pose: poseAt(8.5, 8, 9.5), blocks: [cube(8, 7, 9, 'deepslate'), cube(9, 7, 9, 'deepslate')] }, pick)
    const next = (banned: AutopilotExploration['banned']) => lacking('NoVisibleOre', beside, deep({ tunnel: search, banned })).memory.exploration?.tunnel?.next
    expect(next({})).toBe(0)
    expect(next({ [ExplorationKey('tunnel:9,9')]: SimulationTick(999) })).toBe(1)
  })

  it('looks for lava from the start, but takes an interrupted search up where it was', () => {
    const tunnel = { cells: [column(0, 0)], from: column(8, 8), next: ExplorationCount(5) }
    const digging = layered({ tunnel }, 'diamond-pickaxe')
    expect(nextElementMemory(digging, digging.objective).exploration?.tunnel).toEqual(tunnel)
    const other = nextElementMemory(digging, stage('obsidian').objective)
    expect(other.exploration?.tunnel).toBeUndefined()
    expect(resumeElement(digging, other).exploration?.tunnel).toEqual(tunnel)
  })

  it('sees to hunger and worn tools again once a pour has drained, and does not press for a tool that cannot be made', () => {
    const poured = (tick: number): AutopilotMemory => ({ ...layered({ stairs: { top: BlockAxis(100), heading: 0, refused: ExplorationCount(0) } }, 'obsidian'), pour: { cell: blockPosition(9, 64, 8), tick: SimulationTick(tick) } })
    const starving = see({ tick: SimulationTick(1000), vitals: hungry }, [['cooked_beef', 1]])
    expect(interruptOf(starving, poured(401))).toBeUndefined()
    expect(interruptOf(starving, poured(400))).toBe('eat')
    const worn = see({ tick: SimulationTick(1000) }, [['cobblestone', 3], ['oak_log', 8]])
    expect(interruptOf(worn, poured(400))).toBe('tool')
    expect(interruptOf(worn, poured(400), { flee: false, strike: false, tool: true })).toBeUndefined()
  })

  it('gives the tunnel up where every way on is barred', () => {
    const barred = Object.fromEntries(['9,8', '8,9', '7,8', '8,7'].map((key) => [`tunnel:${key}`, SimulationTick(999)]))
    expect(act(lacking('NoVisibleOre', see({ pose: down, blocks: floor }, pick), deep({ banned: barred })))).toBe('SearchExhausted')
  })

  it('does not take a plant for a floor', () => {
    expect(tunnelStep(see({ pose: down, blocks: [cube(9, 7, 8, 'dandelion')] }, pick), 0, 'cobblestone')).toMatchObject({ intent: { _tag: 'Place', target: { x: 9, y: 7, z: 8 } } })
    expect(stairStep(see({ blocks: [cube(9, 64, 8, 'dandelion')] }), 'up', 0, undefined)).toEqual({ _tag: 'Refused' })
  })

  it('climbs until it is out of the ground, then forgets the staircase', () => {
    const stairs = { top: BlockAxis(64), heading: 0 as const, refused: ExplorationCount(0) }
    const step = [cube(7, 64, 8, 'stone')]
    const up = (blocks: AutopilotObservation['blocks'], near = step) => lacking('NoVisibleGravel', see({ blocks: near, distant: { blocks, entities: [] } }, pick), deep({ stairs }))
    expect(up([cube(12, 66, 8, 'stone')])).toMatchObject({ memory: { exploration: { last: { key: expect.stringMatching(/^stairs:/) } } } })
    expect(up([cube(40, 66, 8, 'stone')]).memory.exploration?.stairs).toBeUndefined()
    expect(up([cube(12, 66, 8, 'stone')], [cube(8, 60, 8, 'bedrock')]).memory.exploration?.stairs).toBeUndefined()
  })

  it('leaves a staircase begun on a hill once it is out below, with nothing to climb', () => {
    const stairs = { top: BlockAxis(92), heading: 0 as const, refused: ExplorationCount(0) }
    const out = (far: number) => lacking('NoVisibleGravel', see({ pose: poseAt(8.5, 64, 8.5), blocks: [cube(8, 60, 8, 'bedrock')], distant: { blocks: [cube(8 + far, 66, 8, 'stone')], entities: [] } }, pick), deep({ stairs }))
    expect(act(out(12))).toBe('SearchExhausted')
    expect(out(40).memory.exploration?.stairs).toBeUndefined()
    expect(act(out(40))).toMatchObject({ _tag: 'Walk' })
  })

  it('climbs back to a station above, and forgets one too far off', () => {
    const table = (y: number) => ({ [ExplorationKey('overworld:crafting_table')]: blockPosition(9, y, 8) })
    let seen: AutopilotObservation | undefined
    const look = (places: AutopilotExploration['places']) => { decideExploring(deep({ places }), see({ pose: down }), undefined, (memory, view) => { seen = view; return { _tag: 'Finished', memory } }); return seen?.blocks.length }
    expect([look(table(20)), look(table(21)), look({ [ExplorationKey('overworld:crafting_table')]: blockPosition(30, 8, 8) })]).toEqual([1, 0, 0])
    const grid = Result.getOrThrow(craftGrid(1, 1, ['oak_log']))
    const craft = (y: number) => intending({ _tag: 'Craft', grid, station: blockPosition(9, y, 8) }, see({ pose: down, blocks: [cube(7, 8, 8, 'stone')] }, pick), deep())
    expect(craft(18)).toMatchObject({ memory: { exploration: { last: { key: expect.stringMatching(/^stairs:/) } } } })
    expect(craft(1)).toMatchObject({ memory: { exploration: { last: { key: 'block:9,1,8' } } } })
  })

  it('digs for stone with the pickaxe already in hand', () => {
    const wall = [cube(9, 63, 8, 'dirt'), cube(9, 64, 8, 'dirt')]
    const tools: Stacks = [['wooden_pickaxe', 1], ['stone_pickaxe', 1]]
    expect(act(lacking('NoVisibleStone', see({ blocks: wall }, tools), held(layered())))).toMatchObject({ _tag: 'Break' })
    expect(act(lacking('NoVisibleOre', see({ blocks: wall }, tools), held(layered())))).toMatchObject({ _tag: 'Select', location: slot(1) })
  })
})

describe('portal and hunt decisions', () => {
  const stairs = { top: BlockAxis(70), heading: 0 as Heading, refused: ExplorationCount(0) }
  const forever = SimulationTick(9_999_999)
  const below = (x: number) => Schema.decodeUnknownSync(ReplicatedPlayerPoseSchema)({ feetPosition: { x, y: 64, z: 8.5, dimension: 'nether' }, yawRadians: 0, pitchRadians: 0 })
  const placing = (observation: AutopilotObservation, changes: Partial<AutopilotExploration> = {}, end = 'enter-nether') => lacking('NoPlacementSpace', observation, layered(changes, end))

  it('cuts a room four wide with a wall for a portal, nearest block first', () => {
    const room = (heading: Heading, ...blocks: AutopilotObservation['blocks']) => {
      const step = roomStep(see({ blocks }), heading, undefined)
      return step._tag === 'Act' && step.intent._tag === 'Break' ? [step.intent.target.x, step.intent.target.y, step.intent.target.z] : step._tag
    }
    expect(room(0, cube(10, 64, 8, 'stone'), cube(9, 64, 8, 'stone'))).toEqual([9, 64, 8])
    for (const [x, y, z] of [[8, 64, 7], [10, 66, 10], [10, 67, 8], [10, 67, 9]] as const) expect(room(0, cube(x, y, z, 'stone'))).toEqual([x, y, z])
    for (const [x, y, z] of [[7, 64, 8], [11, 64, 8], [9, 63, 8], [9, 64, 6], [9, 64, 11], [9, 67, 8], [10, 68, 8], [10, 67, 7]] as const) expect(room(0, cube(x, y, z, 'stone'))).toBe('Refused')
    expect(room(1, cube(10, 64, 9, 'stone'))).toEqual([10, 64, 9])
    expect(room(3, cube(7, 64, 6, 'stone'))).toEqual([7, 64, 6])
    expect(room(0, cube(9, 64, 8, 'obsidian'), cube(10, 64, 8, 'stone'))).toEqual([10, 64, 8])
    expect(room(0, cube(9, 64, 8, 'stone'), cube(9, 65, 8, 'water'))).toBe('Refused')
  })

  it('goes below ground for a portal, cuts a room there, and goes deeper once that would not do', () => {
    expect(act(placing(see()))).toMatchObject({ _tag: 'Walk', destination: { y: 63 } })
    expect(act(placing(see(), { stairs: { ...stairs, top: BlockAxis(66) } }))).toMatchObject({ _tag: 'Walk', destination: { y: 63 } })
    const pose = poseAt(8.5, 33, 8.5)
    expect(act(placing(see({ pose: poseAt(8.5, 34, 8.5) }), { stairs }))).toMatchObject({ _tag: 'Walk', destination: { y: 33 } })
    const rock = see({ pose, blocks: [cube(8, 32, 8, 'stone'), cube(9, 32, 8, 'stone'), cube(9, 31, 8, 'stone'), cube(9, 35, 8, 'stone')] }, [['iron_pickaxe', 1]])
    expect(act(placing(rock, { stairs }))).toMatchObject({ _tag: 'Select' })
    const cleared = placing(see({ pose }), { stairs })
    expect(act(cleared)).toMatchObject({ _tag: 'Walk', destination: { y: 32 } })
    expect(cleared.memory.exploration?.room).toEqual(blockPosition(8, 33, 8))
    const again = (room: ReturnType<typeof blockPosition>) => placing(see({ pose }), { stairs, room }).memory.exploration?.room
    for (const [x, y, z] of [[8, 37, 8], [12, 33, 8], [8, 33, 4]] as const) expect(again(blockPosition(x, y, z))).toEqual(blockPosition(x, y, z))
    for (const [x, y, z] of [[8, 38, 8], [13, 33, 8], [8, 33, 3]] as const) expect(again(blockPosition(x, y, z))).toEqual(blockPosition(8, 33, 8))
    expect(act(placing(see(), { stairs }, 'cook-meat'))).toMatchObject({ _tag: 'Walk', destination: { y: 64 } })
  })

  it('goes down to the level of the ground below before it builds a gate', () => {
    const kit: Stacks = [['obsidian', 10], ['flint_and_steel', 1]]
    const run = (outer: Partial<AutopilotObservation> = {}, items = kit, changes: Partial<AutopilotExploration> = {}, end = 'portal-frame') => act(intending({ _tag: 'UseItem' }, see(outer, items), layered(changes, end)))
    expect(run()).toMatchObject({ _tag: 'Walk', destination: { y: 63 } })
    expect(run({ pose: poseAt(8.5, 34, 8.5) })).toMatchObject({ _tag: 'Walk', destination: { y: 33 } })
    for (const other of [
      run({ pose: poseAt(8.5, 33, 8.5) }), run({ pose: below(8.5) }), run({}, [['obsidian', 9], ['flint_and_steel', 1]]), run({}, [['obsidian', 10]]),
      run({}, kit, { places: { [ExplorationKey('overworld:nether_portal')]: blockPosition(48, 33, 8) } }), run({}, kit, {}, 'obsidian'),
    ]) expect(other).toEqual({ _tag: 'UseItem' })
  })

  it('digs through neither a gate nor its frame', () => {
    for (const name of ['bedrock', 'obsidian', 'nether_portal'] as const) {
      expect(stairStep(see({ blocks: [cube(9, 64, 8, name)] }), 'down', 0, undefined)).toEqual({ _tag: 'Refused' })
      expect(tunnelStep(see({ blocks: [cube(9, 64, 8, name)] }), 0, 'cobblestone')).toEqual({ _tag: 'Refused' })
    }
  })

  it('steps out of the gate it came through, unless it is heading home', () => {
    const inside = (name: BlockName, ...sides: ReadonlyArray<readonly [number, number]>) => [cube(8, 64, 8, 'nether_portal'), ...sides.map(([x, z]) => cube(x, 64, z, name)), cube(8, 63, 9, 'netherrack'), cube(7, 63, 8, 'netherrack')]
    const run = (blocks: AutopilotObservation['blocks'], changes: Partial<AutopilotExploration> = {}, end = 'ender-pearls') => lacking('NoVisibleMob', see({ pose: below(8.5), blocks }), layered(changes, end))
    expect(act(run(inside('obsidian', [9, 8])))).toMatchObject({ _tag: 'Walk', destination: { x: 8.5, z: 9.5 } })
    expect(act(run(inside('obsidian', [9, 8]), { banned: { [ExplorationKey('reach:8,9')]: forever } }))).toMatchObject({ _tag: 'Walk', destination: { x: 7.5, z: 8.5 } })
    expect(run(inside('obsidian', [9, 8], [8, 9], [7, 8], [8, 7])).memory.exploration?.last?.key).toMatch(/^region:/)
    expect(run(inside('obsidian', [9, 8]), {}, 'insert-eye').memory.exploration?.last?.key).toMatch(/^region:/)
    expect(lacking('NoVisibleGravel', see({ blocks: inside('obsidian', [9, 8]) })).memory.exploration?.last?.key).toBe('reach:8,9')
  })

  it('lays a floor across what cannot be walked, and gives the region up where it cannot', () => {
    const run = (items: Stacks, changes: Partial<AutopilotExploration> = {}) => lacking('NoVisibleMob', see({ pose: below(8.5) }, items), layered(changes, 'ender-pearls'))
    const key = run([]).memory.exploration!.last!.key!
    const lost = { approach: { key, tried: { [key]: { best: ExplorationDistance(0), misses: ExplorationCount(2) } } } }
    const laying = run([['cobblestone', 4]], lost)
    expect(act(laying)).toMatchObject({ _tag: 'Select', location: slot(0) })
    expect(laying.memory.exploration?.approach?.tried[key]).toEqual({ best: 0, misses: 0, escaped: true })
    expect(act(run([['cobblestone', 4]], { approach: laying.memory.exploration!.approach! }))).toMatchObject({ _tag: 'Select', location: slot(0) })
    const across = run([['cobblestone', 4]], { approach: { key, tried: { [key]: { best: ExplorationDistance(99), misses: ExplorationCount(0), escaped: true } } } })
    expect(across.memory.exploration?.last?.key).toBe(key)
    expect(across.memory.exploration?.approach?.tried[key]?.escaped).toBeUndefined()
    const stranded = run([], lost)
    expect(act(stranded)).toEqual({ _tag: 'Wait', ticks: 1 })
    expect(stranded.memory.exploration?.banned[key]).toBeGreaterThan(9_999_999)
  })

  it('cuts netherrack out of the walls to lay floors with before it goes across', () => {
    const wall = [cube(8, 64, 10, 'netherrack'), cube(8, 65, 9, 'netherrack'), cube(8, 63, 8, 'netherrack')]
    const gather = (blocks: AutopilotObservation['blocks'], items: Stacks, selected: Item = 'stone_pickaxe', allowed = (_: unknown) => true) => gatherStep(see({ pose: below(8.5), blocks }, items), selected, allowed)
    const pick = ['stone_pickaxe', 1] as const
    expect(gather(wall, [pick])).toMatchObject({ intent: { _tag: 'Break', target: { x: 8, y: 65, z: 9 } } })
    expect(gather(wall, [pick], 'cobblestone')).toMatchObject({ intent: { _tag: 'Select', location: slot(0) } })
    expect(gather(wall, [pick], 'stone_pickaxe', (cell) => cell !== wall[1]!.position)).toMatchObject({ intent: { _tag: 'Break', target: { x: 8, y: 64, z: 10 } } })
    expect(gather(wall, [pick, ['netherrack', 60], ['cobblestone', 3]])).toMatchObject({ intent: { _tag: 'Break' } })
    expect(gather(wall, [pick, ['netherrack', 60], ['cobblestone', 4]])).toEqual({ _tag: 'Refused' })
    expect(gather(wall, [])).toEqual({ _tag: 'Refused' })
    // Not the floor, what is out of reach, what holds the lava back, nor anything that would not serve.
    expect(gather([cube(8, 63, 9, 'netherrack'), cube(8, 64, 14, 'netherrack'), cube(8, 64, 9, 'soul_sand')], [pick])).toEqual({ _tag: 'Refused' })
    expect(gather([cube(8, 64, 9, 'netherrack'), cube(8, 64, 10, 'lava')], [pick])).toEqual({ _tag: 'Refused' })
    expect(tunnelStep(see({ pose: below(8.5) }, [['netherrack', 1]]), 0, 'netherrack')).toMatchObject({ intent: { _tag: 'Place', target: { x: 9, y: 63, z: 8 } } })
  })

  it('goes on across once there is enough to lay floors with, or no wall left to cut', () => {
    const beside = cube(7, 64, 8, 'netherrack')
    const enclosed = { tick: SimulationTick(110), distant: { blocks: [beside], entities: [] } }
    const run = (items: Stacks, blocks: AutopilotObservation['blocks'], changes: Partial<AutopilotExploration> = {}, seen: Partial<AutopilotObservation> = {}) => lacking('NoVisibleMob', see({ pose: below(8.5), blocks, ...seen }, items), { ...layered(changes, 'ender-pearls'), selected: slot(0) })
    const pick = ['stone_pickaxe', 1] as const
    const key = run([pick], []).memory.exploration!.last!.key!
    const lost = { approach: { key, tried: { [key]: { best: ExplorationDistance(0), misses: ExplorationCount(2) } } } }
    const cutting = run([pick], [beside], lost)
    expect(act(cutting)).toEqual({ _tag: 'Break', target: beside.position })
    const switching = run([['netherrack', 1], pick], [beside], lost)
    expect(act(switching)).toMatchObject({ _tag: 'Select', location: slot(1) })
    expect(switching.memory.exploration?.last?.key).toBe('reach:wall')
    // Rock all around is no reason to climb out while on the way across.
    const { last, approach } = cutting.memory.exploration!
    expect(act(run([pick, ['netherrack', 1]], [beside], { last: last!, approach: approach! }, enclosed))).toEqual({ _tag: 'Break', target: beside.position })
    expect(act(run([pick, ['netherrack', 64]], [beside], { last: last!, approach: approach! }, enclosed))).toMatchObject({ _tag: 'Select', location: slot(1) })
    // The same wall failing three times is left alone.
    let decision = cutting
    for (let tick = 110; tick < 140; tick += 10) {
      if (decision._tag !== 'Continue') throw new Error('expected an action')
      decision = decideExploring(decision.memory, see({ ...enclosed, tick: SimulationTick(tick), pose: below(8.5), blocks: [beside] }, [pick, ['netherrack', 1]]), { _tag: 'Failed', reason: 'OutOfReach' }, (inner) => ({ _tag: 'GaveUp', memory: inner, reason: 'NoVisibleMob' }))
    }
    expect(act(decision)).toMatchObject({ _tag: 'Select', location: slot(1) })
  })

  it('cuts its way up where there is only rock around', () => {
    const run = (pose: AutopilotObservation['pose'], far: number, blocks: AutopilotObservation['blocks'], changes: Partial<AutopilotExploration> = {}) =>
      lacking('NoVisibleGravel', see({ pose, blocks, distant: { blocks: [cube(8 + far, 66, 8, 'stone')], entities: [] } }), layered(changes)).memory.exploration
    const cutting = { last: { tick: SimulationTick(90), key: ExplorationKey('reach:7,8'), intent: { _tag: 'Wait' as const, ticks: NonNegativeTickCount(1) }, before: stage('cook-meat') } }
    expect(run(below(8.5), 9, [cube(7, 64, 8, 'stone')], cutting)?.stairs).toBeUndefined()
    const step = (y: number) => [cube(7, y, 8, 'stone')]
    expect(run(below(8.5), 9, step(64))?.stairs).toMatchObject({ top: 72, escape: true })
    expect(run(poseAt(8.5, 33, 8.5), 9, step(33))?.stairs).toMatchObject({ top: 41, escape: true })
    for (const other of [run(poseAt(8.5, 64, 8.5), 9, step(64)), run(below(8.5), 20, step(64)), run(below(8.5), 9, [])]) expect(other?.stairs).toBeUndefined()
  })

  it('goes back through the gate for a hunt it was carried away from', () => {
    const places = { [ExplorationKey('overworld:nether_portal')]: blockPosition(48, 64, 8) }
    const run = (blocks: AutopilotObservation['blocks'] = [], end = 'ender-pearls') => lacking('NoVisibleMob', see({ blocks }), layered({ places }, end))
    expect(run().memory.exploration?.last?.key).toBe('block:48,64,8')
    expect(act(run([cube(10, 64, 8, 'nether_portal')]))).toMatchObject({ _tag: 'Walk', destination: { x: 10.5, z: 8.5 } })
    for (const y of [64, 65]) expect(act(run([cube(8, y, 8, 'nether_portal')]))).toMatchObject({ _tag: 'Wait', ticks: 20 })
    expect(run([], 'insert-eye').memory.exploration?.last?.key).toMatch(/^region:/)
  })

  it('digs down to a gate that lies under the ground, and in from the side', () => {
    const run = (x: number, gate: readonly [number, number, number], changes: Partial<AutopilotExploration> = {}, blocks: AutopilotObservation['blocks'] = []) =>
      lacking('NoVisibleMob', see({ pose: poseAt(x, 64, 8.5), blocks }), layered({ places: { [ExplorationKey('overworld:nether_portal')]: blockPosition(...gate) }, ...changes }, 'ender-pearls'))
    expect(act(run(8.5, [10, 60, 8]))).toMatchObject({ _tag: 'Walk', destination: { x: 7.5, y: 63 } })
    expect(act(run(5.5, [10, 60, 8]))).toMatchObject({ _tag: 'Walk', destination: { x: 6.5, y: 63 } })
    expect(act(run(8.5, [10, 60, 8], { stairs: { ...stairs, heading: 1, refused: ExplorationCount(1) } }))).toMatchObject({ _tag: 'Walk', destination: { x: 8.5, y: 63, z: 9.5 } })
    // At the end of a stretch along the level it goes on the same way, instead of back along it.
    const along = { ...stairs, heading: 1 as const, shifts: ExplorationCount(1) }
    expect(act(run(8.5, [10, 60, 8], { stairs: { ...along, ahead: ExplorationCount(1) } }, [cube(8, 63, 9, 'stone')]))).toMatchObject({ _tag: 'Walk', destination: { x: 8.5, y: 64, z: 9.5 } })
    expect(act(run(8.5, [10, 60, 8], { stairs: along }))).toMatchObject({ _tag: 'Walk', destination: { x: 8.5, y: 63, z: 9.5 } })
    expect(run(0.5, [10, 60, 8]).memory.exploration?.last?.key).toBe('block:10,60,8')
    // Going down slantwise, one axis after the other, it stays on the stairs.
    expect(run(0.5, [5, 61, 13]).memory.exploration?.last?.key).toBe('block:5,61,13')
    expect(act(run(0.5, [4, 61, 12]))).toMatchObject({ _tag: 'Walk', destination: { x: 1.5, y: 63, z: 8.5 } })
    expect(run(0.5, [3, 64, 10], {}, [cube(1, 63, 8, 'stone'), cube(0, 63, 9, 'stone')]).memory.exploration?.last?.key).toMatch(/^reach:/)
    expect(run(0.5, [3, 64, 10]).memory.exploration?.last?.key).toBe('block:3,64,10')
    // A gate in sight below is not simply walked to either.
    expect(act(run(8.5, [10, 60, 8], {}, [cube(10, 62, 8, 'nether_portal')]))).toMatchObject({ _tag: 'Walk', destination: { x: 7.5, y: 63 } })
    expect(act(run(8.5, [10, 64, 8], {}, [cube(9, 64, 8, 'stone')]))).toMatchObject({ _tag: 'Break', target: { x: 9, y: 64, z: 8 } })
    expect(run(8.5, [10, 64, 8], { banned: { [ExplorationKey('reach:10,8')]: forever } }).memory.exploration?.last?.key).toBe('block:10,64,8')
  })

  it('remembers a gate by its foot', () => {
    const known = { [ExplorationKey('nether:nether_portal')]: blockPosition(12, 64, 8) }
    const seen = (...blocks: AutopilotObservation['blocks']) => intending({ _tag: 'UseItem' }, see({ pose: below(8.5), blocks }), layered({ places: known })).memory.exploration?.places[ExplorationKey('nether:nether_portal')]
    expect(seen(cube(12, 65, 8, 'nether_portal'))).toEqual(blockPosition(12, 64, 8))
    expect(seen(cube(13, 63, 8, 'nether_portal'))).toEqual(blockPosition(13, 63, 8))
    expect(seen(cube(4, 65, 8, 'nether_portal'))).toEqual(blockPosition(4, 65, 8))
  })

  it('looks elsewhere once the place for a portal cannot be walked to', () => {
    const stand: AutopilotIntent = { _tag: 'Walk', destination: at(10.5, 64, 8.5) }
    let memory = layered({}, 'enter-nether')
    for (let failure = 0; failure < 3; failure += 1) {
      const decision = decideExploring(memory, see(), failure === 0 ? undefined : { _tag: 'Failed', reason: 'Blocked' }, (inner) => ({ _tag: 'Continue', memory: inner, intent: stand }))
      expect(act(decision)).toEqual(stand)
      memory = decision.memory
    }
    const next = decideExploring(memory, see(), { _tag: 'Failed', reason: 'Blocked' }, (inner) => ({ _tag: 'Continue', memory: inner, intent: stand }))
    expect(act(next)).toMatchObject({ _tag: 'Walk', destination: { y: 63 } })
    expect(act(intending(stand, see(), layered({ banned: { [ExplorationKey('walk:10,8')]: forever } })))).toEqual(stand)
  })

  it('leaves the staircase behind with the dimension it was cut in', () => {
    expect(forgetStairs(stage('enter-nether'))).toEqual(stage('enter-nether'))
    const memory = forgetStairs(layered({ stairs, lowest: BlockAxis(60), highest: BlockAxis(64), room: blockPosition(8, 60, 8), quarry: { id: EntityId('near'), at: { x: 1, z: 1 } } }))
    expect(memory.exploration).toEqual(startExploration(see()))
  })

  it('goes for an enderman without looking away, with the best sword, then for what it dropped', () => {
    const hunting = (changes: Partial<AutopilotExploration> = {}) => layered(changes, 'ender-pearls')
    const towards: AutopilotIntent = { _tag: 'Walk', destination: at(10, 64, 8.5) }
    const pair = see({ entities: [entity('enderman', 28, 8.5, 'far'), entity('enderman', 11, 8.5, 'near')] })
    const struck = intending(towards, pair, hunting())
    expect(act(struck)).toEqual({ _tag: 'Attack', target: 'near' })
    expect(struck.memory.exploration?.quarry).toEqual({ id: 'near', at: { x: 11, z: 8.5 } })
    expect(act(intending(towards, see(), hunting()))).toEqual(towards)
    expect(act(intending(towards, { ...pair, storage: inventory([['stone_sword', 1]]) }, hunting()))).toMatchObject({ _tag: 'Select', location: { slotIndex: 0 } })
    const quarry = { id: EntityId('near'), at: { x: 11, z: 8.5 } }
    expect(act(intending(towards, see(), hunting({ quarry })))).toMatchObject({ _tag: 'Walk', destination: { x: 11, z: 8.5 } })
    expect(act(intending({ _tag: 'UseItem' }, see({ distant: { blocks: [], entities: [entity('enderman', 11, 8.5, 'near')] } }), hunting({ quarry })))).toEqual({ _tag: 'UseItem' })
    expect(act(lacking('NoVisibleMob', see({ distant: { blocks: [], entities: [entity('blaze', 20, 8.5), entity('enderman', 30, 8.5)] } }), hunting()))).toMatchObject({ _tag: 'Walk', destination: { x: 29.25 } })
    expect(act(lacking('NoVisibleMob', see({ distant: { blocks: [], entities: [entity('blaze', 20, 8.5), entity('enderman', 30, 8.5)] } }), layered({}, 'blaze-rods')))).toMatchObject({ _tag: 'Walk', destination: { x: 19.25 } })
  })

  it('makes stone swords up to three before the hunt', () => {
    const run = (items: Stacks, blocks: AutopilotObservation['blocks'] = []) => act(decideSpareSwords(stage('stone-sword'), see({ blocks }, items), undefined))
    expect(run([['stone_sword', 1], ['stone_sword', 1], ['iron_sword', 1]])).toBe('Finished')
    expect(run([['stone_sword', 1], ['cobblestone', 1]])).toBe('NoVisibleStone')
    expect(run([['stone_sword', 1], ['cobblestone', 2], ['oak_planks', 2]])).toMatchObject({ _tag: 'Craft', grid: { width: 1, height: 2 } })
    expect(run([['stone_sword', 1], ['cobblestone', 2], ['stick', 1]], [cube(9, 64, 8, 'crafting_table')])).toMatchObject({ _tag: 'Craft', grid: { width: 1, height: 3 }, station: { x: 9 } })
  })

  it('mines, smelts and makes armor two pieces at a time, and puts each on', () => {
    const wearing = (...slots: ReadonlyArray<'head' | 'chest' | 'legs' | 'feet'>) => {
      const piece = Result.getOrThrow(equipmentItem(Result.getOrThrow(itemStack('iron_helmet', StackCount(1)))))
      return { ...empty.equipment, slots: { ...empty.equipment.slots, ...Object.fromEntries(slots.map((name) => [name, piece])) } }
    }
    const run = (items: Stacks, blocks: AutopilotObservation['blocks'] = [], memory: AutopilotMemory = stage('iron-pickaxe'), equipment = empty.equipment) =>
      act(decideIronArmor(memory, see({ blocks, storage: { ...inventory(items), equipment } }), undefined))
    const iron = (height: number, cells: string) => Result.getOrThrow(craftGrid(3, height, [...cells].map((cell) => cell === 'I' ? 'iron_ingot' : undefined)))
    const ores = [cube(12, 64, 8, 'iron_ore'), cube(10, 64, 8, 'deepslate_iron_ore')]
    const table = cube(9, 64, 8, 'crafting_table'), furnace = cube(9, 64, 8, 'furnace')
    expect(run([])).toBe('NoVisibleOre')
    expect(run([['iron_pickaxe', 1], ['stone_pickaxe', 1]], ores)).toEqual({ _tag: 'Select', location: slot(1) })
    expect(run([['iron_pickaxe', 1]], ores)).toEqual({ _tag: 'Select', location: slot(0) })
    expect(run([['iron_pickaxe', 1], ['raw_iron', 14]], ores, { ...stage('iron-pickaxe'), selected: slot(0) })).toMatchObject({ _tag: 'Break', target: { x: 10 } })
    expect(run([['raw_iron', 15], ['cobblestone', 7]], [table])).toBe('NoVisibleStone')
    expect(run([['raw_iron', 15], ['cobblestone', 8], ['oak_planks', 4]])).toMatchObject({ _tag: 'Craft', grid: { width: 2, height: 2 } })
    expect(run([['raw_iron', 15], ['cobblestone', 8]], [table])).toMatchObject({ _tag: 'Craft', grid: { width: 3, height: 3 }, station: { x: 9 } })
    expect(run([['raw_iron', 15], ['cobblestone', 8], ['furnace', 1]])).toBe('NoPlacementSpace')
    expect(run([['raw_iron', 20], ['iron_ingot', 2]], [furnace])).toMatchObject({ _tag: 'Smelt', operation: { _tag: 'InsertInput', item: 'raw_iron', count: 13 } })
    expect(run([['coal', 2]], [furnace], { ...stage('iron-pickaxe'), smeltPhase: 'fuel' })).toMatchObject({ operation: { _tag: 'InsertFuel', item: 'coal', count: 2 } })
    expect(run([], [furnace], { ...layered({ batch: ExplorationCount(15) }, 'iron-pickaxe'), smeltPhase: 'wait' })).toEqual({ _tag: 'Wait', ticks: 3001 })
    expect(run([['iron_ingot', 15]], [table])).toMatchObject({ _tag: 'Craft', grid: iron(3, 'I IIIIIII') })
    expect(run([['iron_ingot', 7], ['iron_chestplate', 1]], [table])).toEqual({ _tag: 'Equip', location: slot(1) })
    expect(run([['iron_ingot', 7]], [table], undefined, wearing('chest'))).toMatchObject({ _tag: 'Craft', grid: iron(3, 'IIII II I') })
    expect(run([['iron_ingot', 9]], [table], undefined, wearing('chest', 'legs'))).toMatchObject({ _tag: 'Craft', grid: iron(2, 'IIII I') })
    expect(run([['iron_ingot', 4]], [table], undefined, wearing('chest', 'legs', 'head'))).toMatchObject({ _tag: 'Craft', grid: iron(2, 'I II I') })
    expect(run([['iron_ingot', 3]], [table], undefined, wearing('chest', 'legs', 'head'))).toBe('NoVisibleOre')
    expect(run([], [], undefined, wearing('chest', 'legs', 'head', 'feet'))).toBe('Finished')
  })

  it('makes fourteen eyes, hunting for the pearls still short', () => {
    const run = (items: Stacks, entities: AutopilotObservation['entities'] = []) => act(decideEyes(stage('ender-pearls'), see({ entities }, items), undefined))
    expect(run([['eye_of_ender', 14]])).toBe('Finished')
    expect(run([['eye_of_ender', 13], ['ender_pearl', 1], ['blaze_powder', 1]])).toMatchObject({ _tag: 'Craft', grid: { width: 2, height: 1 } })
    expect(run([['ender_pearl', 1], ['blaze_rod', 1]])).toMatchObject({ _tag: 'Craft', grid: { width: 1, height: 1 } })
    expect(run([['ender_pearl', 1]])).toBe('UnsupportedObjective')
    expect(run([['eye_of_ender', 13]], [entity('blaze', 9, 8.5)])).toBe('NoVisibleMob')
    expect(run([['eye_of_ender', 13]], [entity('enderman', 14, 8.5, 'far'), entity('enderman', 11, 8.5, 'near')])).toEqual({ _tag: 'Attack', target: 'near' })
  })

  it('walks back to the gate it remembers once the eyes are made, and past what bars the way', () => {
    const places = { [ExplorationKey('nether:nether_portal')]: blockPosition(48, 64, 8) }
    const home = (x: number, changes: Partial<AutopilotExploration> = {}, blocks: AutopilotObservation['blocks'] = [], outer: Partial<AutopilotObservation> = {}) =>
      decideExploring(layered({ places, ...changes }, 'insert-eye'), see({ pose: below(x), blocks, ...outer }, [['eye_of_ender', 14]]), undefined, decideLeaveNether)
    const far = home(8.5)
    expect(act(far)).toMatchObject({ _tag: 'Walk', destination: { x: 48.5, z: 8.5 } })
    expect(far.memory.exploration?.last?.key).toBe('block:48,64,8')
    expect(home(46.5, {}, [cube(48, 64, 8, 'nether_portal')]).memory.exploration?.last?.key).toBe('walk:48,8')
    const blaze = { distant: { blocks: [], entities: [entity('blaze', 20, 8.5, 'blaze', 'nether')] } }
    const barred = home(8.5, { banned: { [ExplorationKey('block:48,64,8')]: forever } }, [], blaze)
    expect(barred.memory.exploration?.last?.key).toMatch(/^region:nether:/)
    expect(act(home(48.5, {}, [cube(48, 64, 8, 'nether_portal')]))).toMatchObject({ _tag: 'Wait' })
    expect(decideLeaveNether(stage('insert-eye'), see(), undefined)._tag).toBe('Finished')
  })

  it('eats inside a wall, with the way in closed behind it', () => {
    const hurt = { ...hungry, healthPoints: 8 as typeof SPAWN_VITALS.healthPoints }
    const fed = { ...hurt, hungerPoints: 18 as typeof SPAWN_VITALS.hungerPoints }
    const kit: Stacks = [['stone_pickaxe', 1], ['cobblestone', 8], ['cooked_beef', 2]]
    const wall = (...xs: ReadonlyArray<number>) => xs.flatMap((x) => [cube(x, 64, 8, 'netherrack'), cube(x, 65, 8, 'netherrack')])
    const floors = [8, 9, 10, 11].map((x) => cube(x, 63, 8, 'netherrack'))
    const hole = decideHoleUp()
    const step = (x: number, selected: number, blocks: AutopilotObservation['blocks'], vitals = hurt, items = kit) =>
      act(hole({ ...stage('cook-meat'), selected: slot(selected) }, see({ pose: poseAt(x, 64, 8.5), blocks: [...floors, ...blocks], vitals }, items), { _tag: 'Completed' }))
    expect(step(8.5, 1, wall(9))).toMatchObject({ _tag: 'Select', location: slot(0) })
    expect(step(8.5, 0, wall(9))).toMatchObject({ _tag: 'Break', target: { x: 9, y: 65 } })
    expect(step(8.5, 0, wall(10))).toMatchObject({ _tag: 'Walk', destination: { x: 9.5 } })
    expect(step(9.5, 0, wall(11))).toMatchObject({ _tag: 'Walk', destination: { x: 10.5 } })
    expect(step(10.5, 0, wall(11))).toMatchObject({ _tag: 'Select', location: slot(1) })
    expect(step(10.5, 1, wall(11))).toMatchObject({ _tag: 'Place', target: { x: 9, y: 64, z: 8 } })
    expect(step(10.5, 1, [...wall(11), cube(9, 64, 8, 'cobblestone')])).toMatchObject({ _tag: 'Place', target: { x: 9, y: 65, z: 8 } })
    expect(step(10.5, 1, wall(9, 11))).toMatchObject({ _tag: 'Select', location: slot(2) })
    expect(step(10.5, 2, wall(9, 11))).toEqual({ _tag: 'UseItem' })
    expect(step(10.5, 2, wall(9, 11), fed)).toEqual({ _tag: 'Wait', ticks: 100 })
    expect(step(10.5, 0, wall(9, 11), SPAWN_VITALS)).toMatchObject({ _tag: 'Break', target: { x: 9, y: 65 } })
    expect(step(10.5, 0, wall(11), SPAWN_VITALS)).toBe('Finished')
  })

  it('knows a wall, and the way in once it is closed, by the block beside its head', () => {
    const fed = { ...SPAWN_VITALS, healthPoints: 8 as typeof SPAWN_VITALS.healthPoints }
    const hole = decideHoleUp()
    const step = (x: number, ...heads: ReadonlyArray<number>) =>
      act(hole({ ...stage('cook-meat'), selected: slot(0) }, see({ pose: poseAt(x, 64, 8.5), blocks: heads.map((head) => cube(head, 65, 8, 'stone')), vitals: fed }, [['cobblestone', 8]]), { _tag: 'Completed' }))
    expect(step(8.5, 9)).toMatchObject({ _tag: 'Break', target: { x: 9, y: 65 } })
    expect(step(10.5, 11)).toMatchObject({ _tag: 'Place', target: { x: 9, y: 64 } })
    expect(step(10.5, 11, 9)).toEqual({ _tag: 'Wait', ticks: 100 })
  })

  it('does not hole up without a wall, and gets out of one it cannot finish', () => {
    const hurt = { ...SPAWN_VITALS, healthPoints: 8 as typeof SPAWN_VITALS.healthPoints }
    const from = (x: number, blocks: AutopilotObservation['blocks'], items: Stacks = [['cobblestone', 8]]) => see({ pose: poseAt(x, 64, 8.5), blocks, vitals: hurt }, items)
    const wall = [cube(9, 64, 8, 'netherrack'), cube(9, 65, 8, 'netherrack')]
    const floors = [cube(9, 63, 8, 'netherrack'), cube(8, 63, 8, 'netherrack')]
    const memory: AutopilotMemory = { ...stage('cook-meat'), selected: slot(0) }
    const lost = { _tag: 'TimedOut' } as const
    expect(decideHoleUp()(stage('cook-meat'), from(8.5, []), undefined)._tag).toBe('Finished')
    expect(decideHoleUp()(memory, from(8.5, [...wall, cube(9, 66, 8, 'lava')]), undefined)._tag).toBe('Finished')
    const other = [cube(8, 64, 9, 'netherrack'), cube(8, 65, 9, 'netherrack')]
    expect(act(decideHoleUp()(memory, from(8.5, [...wall, cube(9, 66, 8, 'lava'), ...other]), undefined))).toMatchObject({ _tag: 'Break', target: { x: 8, z: 9 } })
    const barred = decideHoleUp()
    expect(act(barred(memory, from(8.5, wall), undefined))).toMatchObject({ _tag: 'Break' })
    expect(barred(memory, from(8.5, wall), lost)._tag).toBe('Finished')
    const stuck = decideHoleUp()
    expect(act(stuck(memory, from(8.5, wall), undefined))).toMatchObject({ _tag: 'Break' })
    expect(act(stuck(memory, from(9.5, floors), lost))).toMatchObject({ _tag: 'Place', target: { x: 8, y: 64 } })
    expect(stuck(memory, from(9.5, floors), lost)._tag).toBe('Finished')
    expect(decideHoleUp()(memory, from(8.5, wall, [['cobblestone', 1]]), undefined)._tag).toBe('Finished')
    const closed = decideHoleUp()
    expect(act(closed(memory, from(8.5, wall), undefined))).toMatchObject({ _tag: 'Break' })
    const taken = Array.from({ length: 40 }, () => closed(memory, from(9.5, [...floors, cube(8, 64, 8, 'cobblestone'), cube(8, 65, 8, 'cobblestone')]), lost)._tag)
    expect(taken.filter((tag) => tag === 'Continue')).toHaveLength(39)
    expect(taken[39]).toBe('Finished')
  })

  it('stays in the hole for as long as it is told to', () => {
    const wall = (...xs: ReadonlyArray<number>) => xs.flatMap((x) => [cube(x, 64, 8, 'netherrack'), cube(x, 65, 8, 'netherrack')])
    const hole = decideHoleUp(NonNegativeTickCount(780))
    const step = (tick: number, x: number, blocks: AutopilotObservation['blocks']) =>
      act(hole({ ...stage('cook-meat'), selected: slot(0) }, see({ tick: SimulationTick(tick), pose: poseAt(x, 64, 8.5), blocks }, [['stone_pickaxe', 1], ['cobblestone', 2]]), { _tag: 'Completed' }))
    expect(step(90, 8.5, wall(9))).toMatchObject({ _tag: 'Break' })
    for (const tick of [100, 879]) expect(step(tick, 10.5, wall(9, 11))).toEqual({ _tag: 'Wait', ticks: 100 })
    expect(step(880, 10.5, wall(9, 11))).toMatchObject({ _tag: 'Break', target: { x: 9 } })
  })

  it('takes endermen on one at a time', () => {
    const hunting = layered({}, 'ender-pearls')
    const towards: AutopilotIntent = { _tag: 'Walk', destination: at(10, 64, 8.5) }
    const near = entity('enderman', 11, 8.5, 'near')
    const away = (...entities: AutopilotObservation['entities']) => ({ distant: { blocks: [], entities } })
    expect(act(intending(towards, see({ entities: [near, entity('enderman', 20, 8.5, 'other')] }), hunting))).toEqual(towards)
    expect(act(intending(towards, see({ entities: [near], ...away(near, entity('enderman', 20, 8.5, 'other')) }), hunting))).toEqual(towards)
    expect(act(intending(towards, see({ entities: [near], ...away(near, entity('enderman', 28, 8.5, 'other'), entity('blaze', 12, 8.5)) }), hunting))).toEqual({ _tag: 'Attack', target: 'near' })
    const looking = (x: number) => act(lacking('NoVisibleMob', see(away(entity('enderman', 30, 8.5, 'near'), entity('enderman', x, 8.5, 'other'))), hunting))
    expect(looking(47)).toMatchObject({ _tag: 'Walk', destination: { x: 29.25 } })
    expect(looking(46)).not.toMatchObject({ destination: { x: 29.25 } })
  })

  it('stays away for a while from the endermen fled from and from where the way led', () => {
    const hunting = (changes: Partial<AutopilotExploration> = {}) => layered(changes, 'ender-pearls')
    const region = (rx: number, rz: number) => ExplorationKey(`region:overworld:${rx},${rz}`)
    const near = entity('enderman', 20, 8.5, 'near'), far = entity('enderman', 30, -20, 'far')
    const met = see({ entities: [near, entity('blaze', 40, 40)], distant: { blocks: [], entities: [near, far] } })
    const led = hunting({ approach: { key: region(0, 1), tried: {} } })
    const shunned = shunEndermen(hunting({ banned: { [region(1, 0)]: SimulationTick(9000) } }), led, met, SimulationTick(300))
    expect(shunned.exploration?.banned).toEqual({ [region(0, 1)]: 1500, [region(1, 0)]: 9000, [region(1, -2)]: 1500, 'entity:near': 1500, 'entity:far': 1500 })
    const towards = (tick: number, memory: AutopilotMemory) => act(lacking('NoVisibleMob', see({ tick: SimulationTick(tick), distant: { blocks: [], entities: [near] } }), memory))
    const back = towards(300, hunting())
    expect(back).toMatchObject({ _tag: 'Walk', destination: { z: 8.5 } })
    expect(towards(300, shunned)).toMatchObject({ _tag: 'Walk' })
    expect(towards(300, shunned)).not.toEqual(back)
    expect(towards(1500, shunned)).toEqual(back)
    const kept = shunEndermen(hunting(), hunting({ approach: { key: ExplorationKey('block:3,33,3'), tried: {} } }), met, SimulationTick(300))
    expect(kept.exploration?.banned).not.toHaveProperty(['block:3,33,3'])
    expect(shunEndermen(hunting(), hunting(), met, SimulationTick(300))).toEqual(kept)
    expect(shunEndermen(hunting(), led, see({ entities: [entity('blaze', 40, 40)] }), SimulationTick(300))).toEqual(hunting())
    expect(shunEndermen(stage('ender-pearls'), led, met, SimulationTick(300))).toEqual(stage('ender-pearls'))
  })

  it('breaks a fight off once another joins, or once it is hurt, whatever there is to eat', () => {
    const near = entity('enderman', 11, 8.5, 'near'), other = (x: number) => entity('enderman', x, 8.5, 'other')
    const memory = layered({ quarry: { id: EntityId('near'), at: { x: 11, z: 8.5 } } }, 'ender-pearls')
    const resting = { flee: false, strike: false }
    const run = (entities: AutopilotObservation['entities'], from = memory, rest = {}) => interruptOf(see({ pose: below(8.5), entities }), from, { ...resting, ...rest })
    expect(run([near, other(20)])).toBe('cover')
    expect(interruptOf(see({ pose: below(8.5), entities: [near], distant: { blocks: [], entities: [near, other(20)] } }), memory)).toBe('cover')
    expect(run([near, other(20)], memory, { cover: true })).toBeUndefined()
    expect(run([near, other(26)])).toBeUndefined()
    expect(run([other(20)])).toBeUndefined()
    expect(run([entity('blaze', 11, 8.5, 'near'), other(20)])).toBeUndefined()
    expect(run([near, other(20)], leaveQuarry(memory))).toBeUndefined()
    const time = { ticks: 12000, dayLengthTicks: 24000 } as AutopilotObservation['time']
    expect(interruptOf(see({ time, entities: [near, other(20)] }), memory)).toBeUndefined()
    expect(joinedBy(stage('ender-pearls'), see({ entities: [near, other(20)] }))).toBeUndefined()
    expect(leaveQuarry(stage('ender-pearls'))).toEqual(stage('ender-pearls'))
    const hurt = (hungerPoints: number, items: Stacks = [], pose = below(8.5), entities: AutopilotObservation['entities'] = []) => interruptOf(see({ time, pose, entities, vitals: { ...SPAWN_VITALS, healthPoints: 12 as typeof SPAWN_VITALS.healthPoints, hungerPoints: hungerPoints as typeof SPAWN_VITALS.hungerPoints } }, items), layered())
    expect(hurt(20)).toBe('cover')
    expect(hurt(17, [['cooked_beef', 1]])).toBe('cover')
    expect(hurt(17)).toBeUndefined()
    expect(hurt(0, [], below(8.5), [other(24)])).toBe('cover')
    expect(hurt(0, [], below(8.5), [other(25)])).toBeUndefined()
    expect(hurt(20, [], poseAt(8.5, 64, 8.5))).toBeUndefined()
  })

  it('gets clear of the endermen before it cuts into a wall', () => {
    const wall = [cube(7, 64, 8, 'netherrack'), cube(7, 65, 8, 'netherrack')]
    const memory = stage('cook-meat')
    const beside = [cube(8, 64, 9, 'netherrack'), cube(8, 65, 9, 'netherrack')]
    const further = [cube(5, 64, 8, 'netherrack'), cube(5, 65, 8, 'netherrack')]
    const seen = (x: number, blocks: AutopilotObservation['blocks'] = []) => see({ blocks, distant: { blocks: [], entities: [entity('enderman', x, 8.5)] } }, [['cobblestone', 8]])
    const cover = decideTakeCover()
    expect(act(cover(memory, seen(11, beside), undefined))).toMatchObject({ _tag: 'Walk', destination: { x: 4.5, z: 8.5 } })
    expect(act(cover(memory, seen(11, beside), { _tag: 'Failed', reason: 'Blocked' }))).toMatchObject({ _tag: 'Break', target: { z: 9 } })
    expect(act(cover(memory, seen(11, beside), { _tag: 'Completed' }))).toMatchObject({ _tag: 'Break', target: { z: 9 } })
    const first = (x: number, blocks: AutopilotObservation['blocks'], outcome?: Parameters<typeof cover>[2]) => act(decideTakeCover()(memory, seen(x, blocks), outcome))
    expect(first(15, beside)).toMatchObject({ _tag: 'Break', target: { z: 9 } })
    expect(first(11, wall)).toMatchObject({ _tag: 'Break', target: { x: 7 } })
    expect(first(11, further)).toMatchObject({ _tag: 'Walk', destination: { x: 6.5 } })
    expect(first(11, [], { _tag: 'Failed', reason: 'Blocked' })).toMatchObject({ _tag: 'Walk', destination: { x: 0.5 } })
  })

  it('keeps walking away where there is no wall, and rests once it is alone', () => {
    const memory = stage('cook-meat')
    const beside = see({ entities: [entity('enderman', 18.5, 8.5)] })
    const cover = decideTakeCover()
    const kept = Array.from({ length: 4 }, () => act(cover(memory, beside, undefined)))
    expect(kept.map((intent) => typeof intent === 'string' ? intent : intent._tag)).toEqual(['Walk', 'Walk', 'Walk', 'SearchExhausted'])
    const vitals = (healthPoints: number, hungerPoints: number) => ({ ...SPAWN_VITALS, healthPoints: healthPoints as typeof SPAWN_VITALS.healthPoints, hungerPoints: hungerPoints as typeof SPAWN_VITALS.hungerPoints })
    const alone = (health: number, hunger: number, items: Stacks = []) => act(decideTakeCover()(memory, see({ vitals: vitals(health, hunger) }, items), undefined))
    expect(alone(8, 20)).toEqual({ _tag: 'Wait', ticks: 20 })
    expect(alone(8, 10, [['cooked_beef', 1]])).toMatchObject({ _tag: 'Select' })
    expect(alone(8, 10)).toBe('Finished')
    expect(alone(18, 20)).toBe('Finished')
    const wall = [cube(7, 64, 8, 'netherrack'), cube(7, 65, 8, 'netherrack')]
    const walled = see({ vitals: vitals(8, 20), blocks: wall }, [['cobblestone', 8]])
    expect(act(decideTakeCover()(memory, walled, undefined))).toEqual({ _tag: 'Wait', ticks: 20 })
    const vanished = decideTakeCover()
    vanished(memory, see({ entities: [entity('enderman', 12.5, 8.5)] }), undefined)
    expect(act(vanished(memory, walled, undefined))).toMatchObject({ _tag: 'Break' })
    const shot = (kind: string, x: number) => see({ vitals: vitals(8, 20), entities: [entity(kind, x, 8.5)] })
    for (const kind of ['blaze', 'wither_skeleton', 'ghast']) expect(act(decideTakeCover()(memory, shot(kind, 10.5), undefined))).toMatchObject({ _tag: 'Walk', destination: { x: 0.5 } })
    expect(act(decideTakeCover()(memory, shot('zombified_piglin', 10.5), undefined))).toEqual({ _tag: 'Wait', ticks: 20 })
    expect(act(decideTakeCover()(memory, shot('blaze', 17.5), undefined))).toEqual({ _tag: 'Wait', ticks: 20 })
    const cornered = decideTakeCover()
    expect(Array.from({ length: 4 }, () => cornered(memory, shot('blaze', 10.5), undefined)._tag)).toEqual(['Continue', 'Continue', 'Continue', 'GaveUp'])
    const resting = decideTakeCover()
    const waits = Array.from({ length: 41 }, () => resting(memory, see({ vitals: vitals(8, 20) }), undefined)._tag)
    expect(waits.filter((tag) => tag === 'Continue')).toHaveLength(40)
    expect(waits[40]).toBe('GaveUp')
    const chased = decideTakeCover()
    const chase = Array.from({ length: 41 }, (_, step) => chased(memory, see({ pose: poseAt(8.5 - step * 3, 64, 8.5), vitals: vitals(8, 20), entities: [entity('blaze', 13.5 - step * 3, 8.5)] }), undefined)._tag)
    expect(chase).toEqual([...Array.from({ length: 40 }, () => 'Continue'), 'GaveUp'])
  })

  const floorBeside = [[7, 8], [9, 8], [8, 7], [8, 9]].map(([x, z]) => cube(x!, 63, z!, 'stone'))

  it('puts a wall up towards whoever shoots, waits behind it no longer than it may, and opens it again', () => {
    const memory = stage('cook-meat')
    const vitals = { ...SPAWN_VITALS, healthPoints: 8 as typeof SPAWN_VITALS.healthPoints }
    const fill: Stacks = [['cobblestone', 9]]
    const inHand = { ...memory, selected: slot(0) }
    const ghast = entity('ghast', 8.5, 20.5)
    const open = see({ vitals, blocks: floorBeside, entities: [ghast] }, fill)
    expect(act(decideWallIn()(memory, see({ vitals, blocks: floorBeside }, [['cobblestone', 8]]), undefined))).toBe('NoPlacementSpace')
    expect(act(decideWallIn()(memory, see({ vitals, blocks: floorBeside, entities: [ghast] }, [['cobblestone', 8]]), undefined))).toMatchObject({ _tag: 'Walk', destination: { x: 8.5, z: 0.5 } })
    expect(act(decideWallIn()(memory, open, undefined))).toMatchObject({ _tag: 'Select' })
    const wall = decideWallIn()
    expect(act(wall(inHand, open, undefined))).toMatchObject({ _tag: 'Place', target: { x: 8, y: 64, z: 9 } })
    const sides = [[7, 8], [9, 8], [8, 7], [8, 9]] as const
    const closed = see({ vitals, blocks: sides.flatMap(([x, z]) => [cube(x, 64, z, 'cobblestone'), cube(x, 65, z, 'cobblestone')]) }, fill)
    const behind = Array.from({ length: 46 }, () => act(wall(inHand, closed, { _tag: 'Completed' })))
    expect(behind.slice(0, 39)).toEqual(Array.from({ length: 39 }, () => ({ _tag: 'Wait', ticks: 100 })))
    expect(behind.slice(39, 45)).toEqual(Array.from({ length: 6 }, () => ({ _tag: 'Break', target: blockPosition(8, 65, 9) })))
    expect(behind[45]).toBe('Finished')
  })

  it('lays the floor a wall is to stand on, and goes back to where it stood', () => {
    const memory = { ...stage('cook-meat'), selected: slot(0) }
    const from = (x: number, y = 64, blocks: AutopilotObservation['blocks'] = []) => see({ pose: poseAt(x, y, 8.5), vitals: { ...SPAWN_VITALS, healthPoints: 8 as typeof SPAWN_VITALS.healthPoints }, blocks, entities: [entity('ghast', 20.5, 8.5)] }, [['cobblestone', 16]])
    const wall = decideWallIn()
    const done = { _tag: 'Completed' } as const
    for (let wait = 0; wait < 3; wait += 1) expect(act(wall(memory, from(8.5, 64.4), done))).toEqual({ _tag: 'Wait', ticks: 5 })
    expect(act(wall(memory, from(8.5), done))).toMatchObject({ _tag: 'Place', target: { x: 9, y: 63, z: 8 } })
    expect(act(wall(memory, from(9.2, 64, [cube(9, 63, 8, 'cobblestone')]), done))).toMatchObject({ _tag: 'Walk', destination: { x: 8.5, y: 64, z: 8.5 } })
    expect(act(wall(memory, from(8.5, 64, [cube(9, 63, 8, 'cobblestone')]), done))).toMatchObject({ _tag: 'Place', target: { x: 9, y: 64, z: 8 } })
  })

  it('tries a cell twice, then gets away from whoever still sees in until they are out of sight', () => {
    const memory = { ...stage('cook-meat'), selected: slot(0) }
    const others = [[7, 8], [8, 7], [8, 9]].map(([x, z]) => cube(x!, 65, z!, 'cobblestone'))
    const seen = (entities: AutopilotObservation['entities']) => see({ vitals: { ...SPAWN_VITALS, healthPoints: 8 as typeof SPAWN_VITALS.healthPoints }, blocks: [...others, cube(9, 63, 8, 'stone'), cube(9, 64, 8, 'stone')], entities }, [['cobblestone', 16]])
    const missed = { _tag: 'Failed', reason: 'OutOfReach' } as const
    const ghast = [entity('ghast', 20.5, 8.5)]
    const start = () => {
      const wall = decideWallIn()
      for (let time = 0; time < 2; time += 1) expect(act(wall(memory, seen(ghast), missed))).toMatchObject({ _tag: 'Place', target: { x: 9, y: 65, z: 8 } })
      return wall
    }
    const fled = start()
    for (let time = 0; time < 2; time += 1) expect(act(fled(memory, seen(ghast), missed))).toMatchObject({ _tag: 'Walk', destination: { x: 0.5, z: 8.5 } })
    expect(act(fled(memory, seen([]), missed))).toBe('Finished')
    const alone = start()
    expect(act(alone(memory, seen([]), missed))).toEqual({ _tag: 'Wait', ticks: 100 })
    expect(act(alone(memory, seen([]), { _tag: 'TimedOut' }))).toMatchObject({ _tag: 'Place', target: { x: 9, y: 65, z: 8 } })
  })

  it('stays behind its walls with one on its own level in sight past a corner, and leaves them for one that looks down over them', () => {
    const memory = { ...stage('cook-meat'), selected: slot(0) }
    const vitals = { ...SPAWN_VITALS, healthPoints: 8 as typeof SPAWN_VITALS.healthPoints }
    const ghast = (y: number): AutopilotObservation['entities'][number] => ({ ...entity('ghast', 20.5, 8.5), position: at(20.5, y, 8.5) })
    const walls = (open: boolean, y: number) => see({ vitals, entities: [ghast(y)], blocks: [[9, 8], [8, 9], [8, 7], [7, 8]].flatMap(([x, z]) => open && x === 7 ? [cube(x, 63, z!, 'stone')] : [cube(x!, 64, z!, 'cobblestone'), cube(x!, 65, z!, 'cobblestone')]) }, [['cobblestone', 16]])
    const done = { _tag: 'Completed' } as const
    expect(act(decideWallIn()(memory, walls(false, 66), undefined))).toEqual({ _tag: 'Wait', ticks: 100 })
    expect(act(decideWallIn()(memory, walls(false, 80), undefined))).toBe('SearchExhausted')
    const wall = decideWallIn()
    for (const y of [64, 65]) {
      const blocks = walls(true, 80).blocks.concat(y === 65 ? [cube(7, 64, 8, 'cobblestone')] : [])
      expect(act(wall(memory, { ...walls(true, 80), blocks }, done))).toMatchObject({ _tag: 'Place', target: { x: 7, y, z: 8 } })
    }
    expect(act(wall(memory, walls(false, 80), done))).toMatchObject({ _tag: 'Break', target: { x: 7, y: 65, z: 8 } })
    expect(act(wall(memory, walls(true, 80), done))).toMatchObject({ _tag: 'Walk', destination: { x: 0.5, z: 8.5 } })
  })

  it('fills the gap in the side of a hole that whoever shoots sees in through', () => {
    const memory = { ...stage('cook-meat'), selected: slot(0) }
    const vitals = { ...SPAWN_VITALS, healthPoints: 8 as typeof SPAWN_VITALS.healthPoints }
    const cover = decideTakeCover()
    const step = (x: number, blocks: AutopilotObservation['blocks'], entities: AutopilotObservation['entities']) => act(cover(memory, see({ pose: poseAt(x, 64, 8.5), vitals, blocks, entities }, [['cobblestone', 16]]), { _tag: 'Completed' }))
    const heads = (...xs: ReadonlyArray<number>) => xs.map((x) => cube(x, 65, 8, 'netherrack'))
    expect(step(8.5, heads(9), [entity('enderman', 1.5, 8.5)])).toMatchObject({ _tag: 'Break', target: { x: 9, y: 65 } })
    const inside = [...heads(9, 11), cube(10, 65, 7, 'netherrack'), cube(10, 63, 9, 'netherrack')]
    expect(step(10.5, inside, [])).toEqual({ _tag: 'Wait', ticks: 100 })
    expect(step(10.5, inside, [entity('ghast', 10.5, 28.5)])).toMatchObject({ _tag: 'Place', target: { x: 10, y: 64, z: 9 } })
    expect(step(10.5, [...inside, cube(10, 64, 9, 'cobblestone')], [])).toMatchObject({ _tag: 'Place', target: { x: 10, y: 65, z: 9 } })
  })

  it('reopens its doorway when it runs out of blocks while closing a hole', () => {
    const memory = { ...stage('cook-meat'), selected: slot(0) }
    const vitals = { ...SPAWN_VITALS, healthPoints: 8 as typeof SPAWN_VITALS.healthPoints }
    const wall = decideWallIn({ doorway: cube(9, 64, 8, 'netherrack').position })
    const blocks = [cube(9, 65, 8, 'netherrack'), cube(11, 65, 8, 'netherrack'), cube(10, 65, 7, 'netherrack'), cube(10, 63, 9, 'netherrack')]
    const observation = (stock: number) => see({ pose: poseAt(10.5, 64, 8.5), vitals, blocks, entities: [entity('ghast', 10.5, 28.5)] }, stock > 0 ? [['cobblestone', stock]] : [])
    expect(act(wall(memory, observation(16), { _tag: 'Completed' }))).toMatchObject({ _tag: 'Place' })
    expect(act(wall(memory, observation(0), { _tag: 'Completed' }))).toMatchObject({ _tag: 'Break', target: { x: 9, y: 65, z: 8 } })
  })

  it.each([['with nothing left to fill', false], ['after it filled a gap in the side', true]] as const)('opens the way it came into a hole again once it has healed and the endermen have calmed down, %s', (_, gap) => {
    const memory = { ...stage('cook-meat'), selected: slot(0) }
    const cover = decideTakeCover()
    let tick = 0
    const step = (x: number, blocks: AutopilotObservation['blocks'], entities: AutopilotObservation['entities'], healthPoints = 8) => act(cover(memory, see({ tick: SimulationTick(tick), pose: poseAt(x, 64, 8.5), vitals: { ...SPAWN_VITALS, healthPoints: healthPoints as typeof SPAWN_VITALS.healthPoints }, blocks, entities }, [['cobblestone', 16]]), { _tag: 'Completed' }))
    const heads = (...cells: ReadonlyArray<readonly [number, number]>) => cells.map(([x, z]) => cube(x, 65, z, 'netherrack'))
    const ghast = [entity('ghast', 10.5, 28.5)]
    expect(step(8.5, heads([9, 8]), [entity('enderman', 1.5, 8.5)])).toMatchObject({ _tag: 'Break', target: { x: 9, y: 65 } })
    const rock = [...heads([11, 8], [10, 7]), ...(gap ? [cube(10, 63, 9, 'netherrack')] : heads([10, 9]))]
    expect(step(10.5, [...rock, cube(9, 63, 8, 'netherrack')], [])).toMatchObject({ _tag: 'Place', target: { x: 9, y: 64, z: 8 } })
    expect(step(10.5, [...rock, cube(9, 64, 8, 'cobblestone')], [])).toMatchObject({ _tag: 'Place', target: { x: 9, y: 65, z: 8 } })
    const closed = [...rock, ...heads([9, 8])]
    expect(step(10.5, closed, [])).toEqual({ _tag: 'Wait', ticks: 100 })
    if (gap) for (const [y, filled] of [[64, []], [65, [cube(10, 64, 9, 'cobblestone')]]] as const) expect(step(10.5, [...closed, ...filled], ghast)).toMatchObject({ _tag: 'Place', target: { x: 10, y, z: 9 } })
    const whole = gap ? [...closed, ...heads([10, 9])] : closed
    expect(step(10.5, whole, ghast)).toEqual({ _tag: 'Wait', ticks: 100 })
    tick = 779
    expect(step(10.5, whole, ghast, 20)).toEqual({ _tag: 'Wait', ticks: 100 })
    tick = 780
    expect(step(10.5, whole, ghast, 20)).toMatchObject({ _tag: 'Break', target: { x: 9, y: 65, z: 8 } })
    const headless = whole.filter((seen) => seen.position.x !== 9)
    expect(step(10.5, [...headless, cube(9, 64, 8, 'cobblestone')], ghast, 20)).toMatchObject({ _tag: 'Break', target: { x: 9, y: 64, z: 8 } })
    expect(step(10.5, headless, [], 20)).toBe('Finished')
  })

  it('opens the way it came into a hole before it gets away from whoever sees in through a gap it cannot fill', () => {
    const memory = { ...stage('cook-meat'), selected: slot(0) }
    const cover = decideTakeCover()
    const vitals = { ...SPAWN_VITALS, healthPoints: 8 as typeof SPAWN_VITALS.healthPoints }
    const step = (x: number, blocks: AutopilotObservation['blocks'], entities: AutopilotObservation['entities'], outcome: Parameters<typeof cover>[2] = { _tag: 'Completed' }) => act(cover(memory, see({ pose: poseAt(x, 64, 8.5), vitals, blocks, entities }, [['cobblestone', 16]]), outcome))
    const rock = [cube(11, 65, 8, 'netherrack'), cube(10, 65, 7, 'netherrack'), cube(10, 63, 9, 'netherrack')]
    const door = [cube(9, 64, 8, 'cobblestone'), cube(9, 65, 8, 'cobblestone')]
    const ghast = [entity('ghast', 10.5, 28.5)], missed = { _tag: 'Failed', reason: 'OutOfReach' } as const
    expect(step(8.5, [cube(9, 65, 8, 'netherrack')], [entity('enderman', 1.5, 8.5)])).toMatchObject({ _tag: 'Break' })
    expect(step(10.5, [...rock, cube(9, 63, 8, 'netherrack')], [])).toMatchObject({ _tag: 'Place', target: { x: 9, y: 64, z: 8 } })
    expect(step(10.5, [...rock, door[0]!], [])).toMatchObject({ _tag: 'Place', target: { x: 9, y: 65, z: 8 } })
    for (const [y, outcome] of [[64, undefined], [64, missed], [65, missed], [65, missed]] as const) expect(step(10.5, [...rock, ...door], ghast, outcome)).toMatchObject({ _tag: 'Place', target: { x: 10, y, z: 9 } })
    expect(step(10.5, [...rock, ...door], ghast, missed)).toMatchObject({ _tag: 'Break', target: { x: 9, y: 65, z: 8 } })
    expect(step(10.5, [...rock, door[0]!], ghast)).toMatchObject({ _tag: 'Break', target: { x: 9, y: 64, z: 8 } })
    expect(step(10.5, [...rock, cube(9, 63, 8, 'netherrack')], ghast)).toMatchObject({ _tag: 'Walk' })
  })

  it('breaks off for a witch above ground once hurt, but not with a creeper to run from', () => {
    const witch = (healthPoints: number, blocks: number, others: AutopilotObservation['entities'] = [], fled = false, poisoned = false) => interruptOf(see({
      blocks: floorBeside, time: noon, vitals: { ...SPAWN_VITALS, healthPoints: healthPoints as typeof SPAWN_VITALS.healthPoints }, distant: { blocks: [], entities: [entity('witch', 22.5, 8.5), ...others] },
    }, [['cobblestone', blocks]]), layered(), { flee: fled, strike: false }, undefined, poisoned)
    expect(witch(12, 9)).toBe('cover')
    expect(witch(13, 9)).toBeUndefined()
    expect(witch(17, 9, [], false, true)).toBe('cover')
    expect(witch(18, 9, [], false, true)).toBeUndefined()
    expect(witch(12, 1)).toBe('cover')
    const creeper = [entity('creeper', 13.5, 8.5)]
    expect(witch(12, 9, creeper)).toBe('flee')
    expect(witch(12, 9, creeper, true)).toBe('cover')
  })

  it('runs from those who strike through walls rather than hide from a witch among them', () => {
    const met = (healthPoints: number, others: AutopilotObservation['entities'], poisoned = false, fled = false) => interruptOf(see({
      blocks: floorBeside, time: noon, vitals: { ...SPAWN_VITALS, healthPoints: healthPoints as typeof SPAWN_VITALS.healthPoints }, distant: { blocks: [], entities: [entity('witch', 14.5, 8.5), ...others] },
    }, [['cobblestone', 9]]), layered(), { flee: fled, strike: false }, undefined, poisoned)
    const zombies = [entity('zombie', 2.5, 8.5), entity('zombie_villager', 2.5, 9.5)]
    expect(met(12, zombies)).toBe('flee')
    expect(met(12, zombies, false, true)).toBe('cover')
    expect(met(17, zombies.slice(1), true)).toBe('flee')
    expect(met(12, zombies.slice(1))).toBe('flee')
    expect(met(12, [entity('zombie', -7, 8.5)])).toBe('flee')
    expect(met(12, [entity('zombie', -8, 8.5)])).toBe('cover')
    expect(met(17, [], true)).toBe('cover')
  })

  it('runs from two rather than strike once it is hurt, unless running got nowhere', () => {
    const beset = (healthPoints: number, second: number, fled = false) => interruptOf(see({ time: noon, vitals: { ...SPAWN_VITALS, healthPoints: healthPoints as typeof SPAWN_VITALS.healthPoints }, entities: [entity('zombie', 9.5, 8.5, 'one'), entity('zombie', second, 8.5, 'two')] }, [['stone_sword', 1]]), layered(), { flee: fled, strike: false })
    expect(beset(12, 10)).toBe('flee')
    expect(beset(12, 10, true)).toBe('strike')
    expect(beset(13, 10)).toBe('strike')
    expect(beset(12, 17)).toBe('strike')
  })

  it('runs before several attackers reach it once it is hurt, or before one while it is poisoned', () => {
    const met = (entities: AutopilotObservation['entities'], healthPoints: number, poisoned = false) => interruptOf(see({
      time: noon, vitals: { ...SPAWN_VITALS, healthPoints: healthPoints as typeof SPAWN_VITALS.healthPoints }, distant: { blocks: [], entities },
    }), layered(), undefined, undefined, poisoned)
    const one = entity('zombie', 15.5, 8.5, 'one'), two = entity('zombie_villager', 1.5, 8.5, 'two')
    expect(met([one, two], 12)).toBe('flee')
    expect(met([one, two], 13)).toBeUndefined()
    expect(met([one, one], 12)).toBeUndefined()
    expect(met([one, entity('zombie', 17, 8.5, 'two')], 12)).toBeUndefined()
    expect(met([one], 17, true)).toBe('flee')
    expect(met([one], 18, true)).toBeUndefined()
    expect(met([], 17, true)).toBeUndefined()
  })

  it('gets away from a witch with nothing to heal on, and does not hide from anyone else', () => {
    const memory = { ...stage('cook-meat'), selected: slot(0) }
    const unfed = (entities: AutopilotObservation['entities']) => see({ blocks: floorBeside, entities, vitals: { ...SPAWN_VITALS, healthPoints: 8 as typeof SPAWN_VITALS.healthPoints, hungerPoints: 17 as typeof SPAWN_VITALS.hungerPoints } }, [['cobblestone', 16]])
    expect(act(decideWallIn()(memory, unfed([entity('witch', 18.5, 8.5)]), undefined))).toMatchObject({ _tag: 'Walk', destination: { x: 0.5, z: 8.5 } })
    expect(act(decideWallIn()(memory, unfed([entity('zombie', 14.5, 8.5)]), undefined))).toBe('NoPlacementSpace')
  })

  it('works on until dark with a bed in the pack, and sleeps in none that is not at hand', () => {
    const evening = (fraction: number, items: Stacks = []) => interruptOf(see({ time: { ticks: 24000 * fraction, dayLengthTicks: 24000 } as AutopilotObservation['time'] }, items), layered())
    expect(evening(1.72)).toBe('night')
    expect(evening(1.72, [['bed', 1]])).toBeUndefined()
    expect(evening(1.76, [['bed', 1]])).toBe('night')
    const time = { ticks: 18500, dayLengthTicks: 24000 } as AutopilotObservation['time']
    expect(act(decideSleep(stage('morning'), see({ time }), undefined))).toBe('UnsupportedObjective')
    expect(act(decideSleep(stage('morning'), see({ time }, [['bed', 1]]), undefined))).toMatchObject({ _tag: 'Select' })
    expect(act(decideSleep(stage('morning'), see({ time, blocks: [cube(9, 64, 8, 'bed')] }), undefined))).toMatchObject({ _tag: 'UseBlock' })
    expect(act(decideSleep({ ...stage('morning'), nightSeen: true }, see({ time: noon }), undefined))).toBe('Finished')
    expect([[['wool', 3]], [['wool', 2]], [['wool', 3], ['bed', 1]]].map((items) => wantsBed(see({}, items as unknown as Stacks)))).toEqual([true, false, false])
    const take = decideTakeBed()
    const beside = see({ blocks: [cube(9, 64, 8, 'bed')] })
    expect(Array.from({ length: 4 }, () => act(take(stage('morning'), beside, undefined))).map((intent) => typeof intent === 'string' ? intent : intent._tag)).toEqual(['Break', 'Break', 'Break', 'Finished'])
    expect(act(decideTakeBed()(stage('morning'), see(), undefined))).toBe('Finished')
  })

  it('hunts around the gate it came through, and there again once it has been everywhere', () => {
    const pose = Schema.decodeUnknownSync(ReplicatedPlayerPoseSchema)({ feetPosition: { x: 400.5, y: 64, z: 400.5, dimension: 'nether' }, yawRadians: 0, pitchRadians: 0 })
    const gate = cube(402, 64, 400, 'nether_portal')
    const hunt = (changes: Partial<AutopilotExploration> = {}, outer: Partial<AutopilotObservation> = {}) => lacking('NoVisibleMob', see({ pose, blocks: [gate], ...outer }), layered(changes, 'ender-pearls'))
    const aim = (decision: AutopilotDecision) => {
      const target = act(decision)
      if (typeof target === 'string' || target._tag !== 'Walk') throw new Error('expected a walk')
      return Math.hypot(target.destination.x - 402, target.destination.z - 400)
    }
    const seen = hunt()
    expect(seen.memory.exploration?.places).toMatchObject({ 'nether:nether_portal': { x: 402, y: 64, z: 400 } })
    expect(aim(seen)).toBeLessThanOrEqual(64)
    expect(act(hunt({}, { blocks: [] }))).toMatchObject({ _tag: 'Walk' })
    const seenAt = (x: number) => act(hunt({}, { distant: { blocks: [], entities: [entity('enderman', x, 400.5, 'enderman', 'nether')] } }))
    expect(seenAt(465)).toMatchObject({ destination: { x: 464.25 } })
    expect(seenAt(470)).not.toMatchObject({ destination: { x: 469.25 } })
    const everywhere = Array.from({ length: 144 }, (_, index) => ExplorationKey(`region:nether:${19 + index % 12},${19 + Math.floor(index / 12)}`))
    const round = hunt({ visited: everywhere })
    expect(aim(round)).toBeLessThanOrEqual(64)
    expect(round.memory.exploration?.visited).toEqual([])
    expect(act(hunt({ banned: Object.fromEntries(everywhere.map((key) => [key, forever])) }))).toBe('SearchExhausted')
    const marked = (visited: AutopilotExploration['visited'], outer: Partial<AutopilotObservation> = {}) => hunt({ visited }, outer).memory.exploration?.progress.mark
    expect(marked(everywhere)).toBe(marked([]))
    expect(marked(everywhere, { pose: poseAt(8.5, 64, 8.5) })).not.toBe(marked([], { pose: poseAt(8.5, 64, 8.5) }))
  })

  it('leaves no side out below, whatever was fled from above', () => {
    const shunned = { at: { x: 18.5, z: 8.5 }, until: SimulationTick(700) }
    const enderman = { ...entity('enderman', 20.5, 8.5), position: at(20.5, 64, 8.5, 'nether') }
    expect(act(lacking('NoVisibleMob', see({ pose: below(8.5), distant: { blocks: [], entities: [enderman] } }), layered({ shunned }, 'ender-pearls')))).toMatchObject({ _tag: 'Walk', destination: { x: 19.75 } })
  })

  it('goes back first to the region shunned longest ago when every other is shut', () => {
    const pose = Schema.decodeUnknownSync(ReplicatedPlayerPoseSchema)({ feetPosition: { x: 400.5, y: 64, z: 400.5, dimension: 'nether' }, yawRadians: 0, pitchRadians: 0 })
    const everywhere = Array.from({ length: 144 }, (_, index) => ExplorationKey(`region:nether:${19 + index % 12},${19 + Math.floor(index / 12)}`))
    const banned = { ...Object.fromEntries(everywhere.map((key) => [key, SimulationTick(Number.MAX_SAFE_INTEGER)])), [ExplorationKey('region:nether:23,25')]: SimulationTick(900), [ExplorationKey('region:nether:26,25')]: SimulationTick(700), [ExplorationKey('region:nether:27,25')]: SimulationTick(800) }
    const hunt = lacking('NoVisibleMob', see({ pose, blocks: [cube(402, 64, 400, 'nether_portal')] }), layered({ banned }, 'ender-pearls'))
    expect(act(hunt)).toMatchObject({ _tag: 'Walk', destination: { x: 424, z: 408 } })
  })

  it('goes for what a mob dropped only once it is back at the hunt', () => {
    const quarry = { id: EntityId('near'), at: { x: 11, z: 8.5 } }
    const hunting = layered({ quarry }, 'ender-pearls')
    const detour = nextElementMemory(hunting, stage('cook-meat').objective)
    expect(detour.exploration?.quarry).toBeUndefined()
    expect(resumeElement(hunting, detour).exploration?.quarry).toEqual(quarry)
  })
})

describe('stronghold decisions', () => {
  const sighting = (x: number, z: number, bx: number, bz: number) => ({ origin: { x, z }, bearing: { x: bx, z: bz } })
  const SLANT = Math.SQRT1_2
  /** Thrown from the middle of the start column, straight along x. */
  const first = sighting(8.5, 8.5, 1, 0)
  const seeking = (latest: ReturnType<typeof sighting> | undefined, changes: Partial<AutopilotExploration> = {}): AutopilotMemory => ({ ...layered(changes, 'insert-eye'), end: latest === undefined ? {} : latest as NonNullable<AutopilotMemory['end']> })
  const onward: AutopilotIntent = { _tag: 'Walk', destination: at(32.5, 64, 8.5) }
  const EYES: Stacks[number] = ['eye_of_ender', 13]
  const next = (memory: AutopilotMemory, observation = see({}, [EYES])) => intending(onward, observation, memory)
  const forever = SimulationTick(9_999_999)

  it('takes two bearings to cross only where both eyes flew towards', () => {
    expect(crossingOf(first, sighting(8.5, 48.5, SLANT, -SLANT))).toEqual({ x: 49, z: 9 })
    expect(crossingOf(first, sighting(8.5, 48.5, 1, 0))).toBeUndefined()
    expect(crossingOf(first, sighting(8.5, 48.5, -SLANT, -SLANT))).toBeUndefined()
    expect(crossingOf(first, sighting(8.5, 48.5, -SLANT, SLANT))).toBeUndefined()
  })

  it('goes aside of the first bearing, to the other side when the one is barred', () => {
    expect(act(next(seeking(first)))).toMatchObject({ _tag: 'Walk', destination: { x: expect.closeTo(79.21, 1), z: expect.closeTo(79.21, 1) } })
    const barred = { [ExplorationKey('place:aside1')]: forever }
    expect(act(next(seeking(first, { banned: barred })))).toMatchObject({ _tag: 'Walk', destination: { x: expect.closeTo(79.21, 1), z: expect.closeTo(-62.21, 1) } })
  })

  it('goes on level a stretch at a time where a side cannot be walked to', () => {
    const key = ExplorationKey('place:aside1')
    const lost = (best: number, misses: number, escaped?: true) => ({ approach: { key, tried: { [key]: { best: ExplorationDistance(best), misses: ExplorationCount(misses), ...(escaped === undefined ? {} : { escaped }) } } } })
    const run = (changes: Partial<AutopilotExploration>) => next(seeking(first, changes), see({}, [['cobblestone', 4], EYES]))
    const begun = run(lost(0, 2))
    expect(begun.memory.exploration?.approach?.tried[key]).toEqual({ best: 0, misses: 0, escaped: true })
    expect(begun.memory.exploration?.last?.key).toMatch(/^reach:/)
    expect(run(lost(110, 0, true)).memory.exploration?.last?.key).toMatch(/^reach:/)
    expect(run(lost(120, 0, true)).memory.exploration?.last?.key).toBe(key)
  })

  it('throws again once far enough aside, or where no side can be reached', () => {
    const thrown = next(seeking(first, { stronghold: { first } }), see({ pose: poseAt(70.5, 64, 70.5) }, [EYES]))
    expect(act(thrown)).toMatchObject({ _tag: 'Wait' })
    expect(thrown.memory.end).toEqual({ origin: first.origin })
    const barred = { [ExplorationKey('place:aside1')]: forever, [ExplorationKey('place:aside-1')]: forever }
    const still = next(seeking(first, { banned: barred }))
    expect(act(still)).toMatchObject({ _tag: 'Wait' })
    expect(thrown.memory.exploration?.stronghold).toEqual({ first, second: true })
    // Two eyes are all there is to spare, even when the second one was thrown from the same place.
    expect(act(next({ ...still.memory, end: first as NonNullable<AutopilotMemory['end']> }))).toEqual(onward)
  })

  it('follows the one bearing with no eye to spare, and lets a chore walk where it will', () => {
    expect(act(next(seeking(first), see({}, [['eye_of_ender', 12]])))).toEqual(onward)
    expect(act(next({ ...seeking(first), objective: stage('cook-meat').objective }))).toEqual(onward)
  })

  it('climbs out of a hole before it looks for the stronghold', () => {
    const stairs = { top: BlockAxis(80), heading: 0 as Heading, refused: ExplorationCount(0) }
    expect(act(next(seeking(first, { stairs }), see({ blocks: [cube(8, 66, 8, 'stone')] })))).toMatchObject({ _tag: 'Break', target: { x: 8, y: 66, z: 8 } })
  })

  it('follows the last bearing where the two do not cross', () => {
    expect(act(next(seeking(sighting(8.5, 80.5, 1, 0), { stronghold: { first, second: true } })))).toEqual(onward)
  })

  const center = column(8, 8)
  const known = { first, center }
  it('makes for the nearer of the two sides without lava', () => {
    // One block nearer for each one down, and seven to stay outside the walls.
    expect(act(next(seeking(first, { stronghold: known }), see({ pose: poseAt(8.5, 26, 20.5) })))).toMatchObject({ _tag: 'Walk', destination: { x: 8.5, z: 35.5 } })
    expect(act(next(seeking(first, { stronghold: known }), see({ pose: poseAt(8.5, 26, 2.5) })))).toMatchObject({ _tag: 'Walk', destination: { x: 8.5, z: -18.5 } })
    const found = next(seeking(sighting(8.5, 48.5, SLANT, -SLANT), { stronghold: { first, second: true } }))
    expect(found.memory.exploration?.stronghold?.center).toEqual({ x: 49, z: 9 })
  })

  it('digs towards the portal from there, or else goes to the other side', () => {
    const pose = poseAt(8.5, 26, 35.5)
    const down = next(seeking(first, { stronghold: known }), see({ pose }))
    expect(act(down)).toMatchObject({ _tag: 'Walk', destination: { x: 8.5, y: 25, z: 34.5 } })
    expect(down.memory.exploration).toMatchObject({ stronghold: { dug: true }, stairs: { top: 26, heading: 3 } })
    expect(act(next(seeking(first, { stronghold: known }), see({ pose: poseAt(8.5, 26, -18.5) })))).toMatchObject({ _tag: 'Walk', destination: { x: 8.5, y: 25, z: -17.5 } })
    const wet = [cube(7, 26, 35, 'water'), cube(9, 26, 35, 'water'), cube(8, 26, 34, 'water'), cube(8, 26, 36, 'water')]
    expect(act(next(seeking(first, { stronghold: known }), see({ pose, blocks: wet })))).toMatchObject({ _tag: 'Walk', destination: { x: 8.5, z: -18.5 } })
    const barred = { [ExplorationKey('place:entry1')]: forever, [ExplorationKey('place:entry-1')]: forever }
    expect(act(next(seeking(first, { stronghold: known, banned: barred }), see({ pose })))).toBe('SearchExhausted')
  })

  it('keeps as far off as it is deep on the way down, and turns where it is refused', () => {
    const stairs = { top: BlockAxis(26), heading: 0 as Heading, refused: ExplorationCount(0) }
    const down = (z: number, changes = {}) => act(next(seeking(first, { stronghold: { ...known, dug: true }, stairs: { ...stairs, ...changes } }), see({ pose: poseAt(8.5, 20, z) })))
    expect(down(29.5)).toMatchObject({ destination: { y: 19, z: 28.5 } })
    expect(down(24.5)).toMatchObject({ destination: { y: 19, z: 25.5 } })
    expect(down(29.5, { refused: ExplorationCount(1) })).toMatchObject({ destination: { x: 9.5, y: 19, z: 29.5 } })
    expect(down(29.5, { heading: 1, shifts: ExplorationCount(1) })).toMatchObject({ destination: { x: 8.5, y: 19, z: 30.5 } })
    expect(down(29.5, { ahead: ExplorationCount(5) })).toMatchObject({ destination: { x: 9.5, y: 19, z: 29.5 } })
  })

  it('goes level through the wall at the bottom, and gives up where that is barred', () => {
    const stairs = { top: BlockAxis(26), heading: 3 as Heading, refused: ExplorationCount(0) }
    const pose = poseAt(8.5, 6, 15.5)
    const memory = (banned: AutopilotExploration['banned'] = {}) => seeking(first, { stronghold: { ...known, dug: true }, stairs, banned })
    expect(act(next(memory(), see({ pose, blocks: [cube(8, 7, 14, 'cobblestone')] })))).toMatchObject({ _tag: 'Break', target: { x: 8, y: 7, z: 14 } })
    expect(act(next(memory(), see({ pose: poseAt(8.5, 6, 1.5), blocks: [cube(8, 7, 2, 'cobblestone')] })))).toMatchObject({ _tag: 'Break', target: { x: 8, y: 7, z: 2 } })
    const barred = Object.fromEntries([[7, 15], [9, 15], [8, 14], [8, 16]].map(([x, z]) => [ExplorationKey(`reach:${x},${z}`), forever]))
    expect(act(next(memory(barred), see({ pose })))).toBe('SearchExhausted')
  })

  it('finishes the way in before it makes for the frames it sees through the wall', () => {
    const stairs = { top: BlockAxis(26), heading: 3 as Heading, refused: ExplorationCount(0) }
    const blocks = [cube(8, 6, 10, 'end_portal_frame_filled'), cube(8, 6, 14, 'cobblestone')]
    const from = (z: number) => act(next(seeking(first, { stronghold: { ...known, dug: true }, stairs }), see({ pose: poseAt(8.5, 6, z), blocks })))
    expect(from(15.5)).toMatchObject({ _tag: 'Break', target: { x: 8, y: 6, z: 14 } })
    expect(from(12.5)).toMatchObject({ _tag: 'Walk', destination: { x: 8.5, y: 6, z: 8.5 } })
  })

  it('sees to the frames from between them, and leaves the lava beside them alone', () => {
    const frame = cube(8, 6, 10, 'end_portal_frame_filled')
    const from = (y: number, stronghold: NonNullable<AutopilotExploration['stronghold']> = known) => act(next(seeking(first, { stronghold }), see({ pose: poseAt(8.5, y, 12.5), blocks: [frame] })))
    for (const y of [6, 7]) expect(from(y)).toMatchObject({ _tag: 'Walk', destination: { x: 8.5, y: 6, z: 8.5 } })
    expect(from(6, { first })).toEqual(onward)
    const stairs = { top: BlockAxis(26), heading: 3 as Heading, refused: ExplorationCount(0) }
    const room = see({ pose: poseAt(8.5, 6, 12.5), blocks: [frame, cube(11, 6, 11, 'lava')] }, [['cobblestone', 4]])
    expect(act(next(seeking(first, { stronghold: known, stairs }), room))).toMatchObject({ _tag: 'Walk', destination: { z: 8.5 } })
  })
})
