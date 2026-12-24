import { describe, expect, it } from '@effect/vitest'
import { blockIdOf, BlockAxis, EntityId, NonNegativeTickCount, RandomSeed, SimulationTick, StackCount, WorldPositionSchema } from '@nerima-games/mc-kernel'
import { craftGrid, EntityKind, itemStack, PlayerStorageSnapshotSchema, ReplicatedPlayerPoseSchema, SPAWN_VITALS } from '@nerima-games/mc-sim'
import { Effect, Option, Result, Schema } from 'effect'
import { cookedMeat, decideEat, decideFlee, decideStockMeat, nextElementMemory, resumeElement } from '../../src/autopilot/chores.js'
import { startAutopilot, type AutopilotDecision, type AutopilotMemory } from '../../src/autopilot/decide.js'
import { stairStep } from '../../src/autopilot/dig.js'
import { decideExploring, ExplorationCount, ExplorationKey, startExploration, type AutopilotExploration } from '../../src/autopilot/explore.js'
import type { AutopilotIntent } from '../../src/autopilot/intent.js'
import { observeDistant, type AutopilotObservation } from '../../src/autopilot/observation.js'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { GoalStageId } from '../../src/domain/goal-catalog.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { blockPosition } from '../support/coordinate-fixtures.js'

type Item = Parameters<typeof itemStack>[0]
type Stacks = ReadonlyArray<readonly [Item, number]>
type BlockName = Parameters<typeof blockIdOf>[0]

const at = (x: number, y: number, z: number, dimension = 'overworld') => Schema.decodeUnknownSync(WorldPositionSchema)({ x, y, z, dimension })
const poseAt = (x: number, y: number, z: number) => Schema.decodeUnknownSync(ReplicatedPlayerPoseSchema)({ feetPosition: { x, y, z, dimension: 'overworld' }, yawRadians: 0, pitchRadians: 0 })
const id = (name: BlockName) => Option.getOrThrow(blockIdOf(name))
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
  it('eats only while hungry and holding meat', () => {
    expect(decideEat(stage('cook-meat'), see({ vitals: hungry }), undefined)._tag).toBe('Finished')
    expect(decideEat(stage('cook-meat'), see({}, [['cooked_beef', 1]]), undefined)._tag).toBe('Finished')
    const meal = see({ vitals: hungry }, [['cooked_porkchop', 1]])
    expect(act(decideEat(stage('cook-meat'), meal, undefined))).toMatchObject({ _tag: 'Select' })
    expect(act(decideEat({ ...stage('cook-meat'), selected: slot(0) }, meal, undefined))).toEqual({ _tag: 'UseItem' })
    expect(cookedMeat(meal)).toBe(1)
  })

  it('hunts the nearest animal, with a sword when it has one', () => {
    const chase = (items: Stacks, memory: AutopilotMemory = stage('cook-meat')) => act(decideStockMeat(memory, see({ entities: [entity('pig', 14, 8), entity('cow', 10, 8)] }, items), undefined))
    expect(chase([])).toEqual({ _tag: 'Attack', target: 'cow' })
    expect(chase([['stone_sword', 1]])).toMatchObject({ _tag: 'Select' })
    expect(chase([['stone_sword', 1]], { ...stage('cook-meat'), selected: slot(0) })).toEqual({ _tag: 'Attack', target: 'cow' })
    expect(act(decideStockMeat(stage('cook-meat'), see(), undefined))).toBe('NoVisibleAnimal')
    expect(decideStockMeat(stage('cook-meat'), see({}, [['cooked_beef', 8]]), undefined)._tag).toBe('Finished')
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

  it('walks away from the nearest threat', () => {
    const flee = decideFlee([EntityKind('zombie')])
    expect(flee(stage('cook-meat'), see(), undefined)._tag).toBe('Finished')
    expect(act(flee(stage('cook-meat'), see({ entities: [entity('zombie', 2, 8.5, 'far'), entity('zombie', 9.5, 8.5, 'near')] }), undefined))).toMatchObject({ destination: { x: 0.5, z: 8.5 } })
    expect(act(flee(stage('cook-meat'), see({ entities: [entity('zombie', 8.5, 8.5)] }), undefined))).toMatchObject({ destination: { x: 8.5, z: 8.5 } })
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

  it('makes room by cutting a wall or else stepping aside', () => {
    expect(act(lacking('NoPlacementSpace', see({ blocks: [cube(9, 64, 8, 'stone')] })))).toMatchObject({ _tag: 'Break' })
    expect(act(lacking('NoWalkableFloor', see()))).toMatchObject({ _tag: 'Walk' })
  })

  it.effect('sees no creature of another dimension far off', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: new Map(), loaded: ['0,0'] } })
    const seen = yield* observeDistant({ pose: poseAt(8.5, 64, 8.5), entities: [entity('cow', 10, 8, 'below', 'nether')], blocks: [], getBlock: world.chunkStore.getBlock })
    expect(seen.entities).toEqual([])
  }))
})
