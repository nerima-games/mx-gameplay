/**
 * Work that belongs to no goal stage: eating, laying in meat and getting away
 * from danger. Each is a pure decision in the shape of `decideAutopilot`, so the
 * exploring layer can search and retry for it too.
 */
import { BlockAxis, NonNegativeTickCount, PositionAxis, SimulationTick, StackCount, blockPosition, blockTypeOfId, position, type BlockPosition, type ItemType } from '@nerima-games/mc-kernel'
import { VANILLA_FUEL_RULES, VANILLA_SMELTING_RECIPES, craftGrid } from '@nerima-games/mc-sim'
import { EntityKind } from '@nerima-games/mc-sim'
import { Array as Arr, Brand, Option, Result } from 'effect'
import { struckBy } from './aim.js'
import { decideAutopilot, startAutopilot, type AutopilotDecision, type AutopilotMemory, type AutopilotObjective } from './decide.js'
import { cut, FILL, HEADINGS, holdsUp, PICKAXE_STONES, fillStep, oppositeHeading, pickaxesWorn, stairStep, tunnelStep, type Heading } from './dig.js'
import { COMPANY_DISTANCE, ExplorationCount, ExplorationDistance, ExplorationKey, resumeProgress, seenBy, type AutopilotExploration } from './explore.js'
import { freeFloor } from './free-floor.js'
import type { AutopilotIntent, AutopilotOutcome } from './intent.js'
import type { AutopilotObservation } from './observation.js'
import { rules } from './probe-rules.js'
import { heldLog, LOG_TYPES, logCount, plankGrid } from './logs.js'
import { refilledHand } from './stages/a.js'

const RAW_MEATS = ['beef', 'porkchop', 'chicken', 'mutton'] as const
/** Raw chicken may upset the stomach, so it comes last. */
const EMERGENCY_MEATS = ['beef', 'porkchop', 'mutton', 'chicken'] as const
const COOKED_MEATS = ['cooked_beef', 'cooked_porkchop', 'cooked_chicken', 'cooked_mutton'] as const
const ANIMALS: ReadonlyArray<string> = ['cow', 'pig', 'chicken', 'sheep']
/** Cooked meat to have in hand before going underground. */
export const MEAT_STOCK = 8
/** Raw or cooked, this much is enough to get well on. */
const MEAL_STOCK = 3
/** What a hunt in the nether uses up, where there is no more to be had. */
const NETHER_MEAT_STOCK = 24
/** Down to this, it is time to eat. */
export const EAT_HUNGER = 14
/** Hurt this much, it is time to eat as well, whatever there is. */
export const EAT_HEALTH = 12
/** Eating stops here; a fuller bar would waste the meat. */
export const FED_HUNGER = 18
const FLEE_DISTANCE = ExplorationDistance(8)
/** Walks away that gain less than this are misses, and so many of them in a row mean the way is barred. */
const FLEE_HEADWAY = 1
const FLEE_TURNS = [0, Math.PI / 4, -Math.PI / 4, Math.PI / 2, -Math.PI / 2]
const FLEE_MISSES = 3
/** Between two that both follow, getting away from one leads to the other. */
const FLEE_WALKS = 40
/** An attacker this near can be struck from where the player stands. */
const STRIKE_DISTANCE = ExplorationDistance(2.5)
const SWORDS = ['diamond_sword', 'iron_sword', 'stone_sword', 'wooden_sword'] as const
/** Wood for the fuel, sticks and tables of the tools made underground. */
const LOG_STOCK = 12
/** A hunt in the nether wears out more than one. */
const SWORD_STOCK = 3
const BED_WOOL = 3
/** Tries at breaking the bed slept in. */
const BED_TRIES = 3
/** Two are thrown to find the stronghold, and twelve fill its frame. */
const EYE_STOCK = 14
/** How far into a wall the player goes to eat, and the actions and waits that may take. */
const HOLE_DEPTH = 2
const HOLE_ACTIONS = 40
/** What it takes to close the way in, one block for the feet and one for the head. */
const DOORWAY_BLOCKS = 2
const HOLE_WAIT_TICKS = 100
export const HEALED = 18
const ENDERMEN: ReadonlyArray<EntityKind> = [EntityKind('enderman')]
/** The others in the nether that attack unprovoked. */
const NETHER_ATTACKERS: ReadonlyArray<EntityKind> = [EntityKind('blaze'), EntityKind('wither_skeleton'), EntityKind('ghast')]
/** Those that shoot at whoever they can see, from as far off as this. */
const SNIPERS = [
  { kind: EntityKind('ghast'), range: ExplorationDistance(32) },
  { kind: EntityKind('witch'), range: ExplorationDistance(16) },
] as const
const snipers = () => rules.on ? [...SNIPERS, { kind: EntityKind('skeleton'), range: ExplorationDistance(16) }, { kind: EntityKind('blaze'), range: ExplorationDistance(24) }] : SNIPERS
/** A fireball on its way when the wall goes up takes a block out of it again. */
const WALL_SPARE = 1
/** Waits to land from a jump or a fall before the blocks are put up from wherever the player is. */
const LANDING_WAITS = 3
const HIDE_TICKS = 200
const LANDING_TICKS = 5
/** Misses at one cell before it is left open: sliding into its way or a fireball going by costs one. */
const WALL_TRIES = 2
/** Whoever stands higher than this for each block they are off looks down over a wall two blocks high. */
const WALL_SLOPE = 0.5
/** Walls that did not close, or were seen in over, are tried again once this far from where they stood. */
const WALL_ANEW_DISTANCE = ExplorationDistance(8)
/** What opening one side of it may take, a pickaxe taken in hand included. */
const WALL_OPENING_ACTIONS = 6
/** An enderman that was looked in the eyes stays angry no longer than this. */
const ANGER_TICKS = 780
/** An enderman nearer than this gets to the player before a hole is cut and closed. */
const COVER_LEAD = ExplorationDistance(6)
/** Walks and rests in the open while there is no wall to cut into. */
const COVER_ACTIONS = 40
/** As far as blocks are seen on every side. */
const CLEAR_STEPS = 4
const REST_TICKS = 20
const TICKS_PER_SECOND = 20
const FURNACE_STONES = 8
const ARRIVED = 1
/** Enough to swim back across a lake a day's search has led over. */
const RETURN_WALKS = 16
/** Blocks laid and steps back taken to shut a passage before running after all. */
const SHUT_ACTIONS = 12
/** Steps back taken in one go: stopping on each, the player would have a creeper at its heels all the way to the end. */
const BACK_STEPS = 4
/** Half the width of a mob and of a cell together: nearer the middle of a cell than this, a mob is partly in it. */
const CELL_CLEARANCE = 0.8
/** Actions spent on getting away up a staircase; one already cut takes a single action a step. */
const RETREAT_ACTIONS = 12
/** With fewer free slots than this there may be no room for what is made or picked up next, and tidying stops at the second. */
const CROWDED_SLOTS = 4
const TIDY_SLOTS = 8
/** Kept of all that gaps are closed with, and of the stone that tools and furnaces are made of. */
const FILL_KEPT = 128
const COBBLESTONE_KEPT = 64

const tableGrid = Result.getOrThrow(craftGrid(2, 2, ['oak_planks', 'oak_planks', 'oak_planks', 'oak_planks']))
const sticksGrid = Result.getOrThrow(craftGrid(1, 2, ['oak_planks', 'oak_planks']))
const stonePickaxeGrid = Result.getOrThrow(craftGrid(3, 3, ['cobblestone', 'cobblestone', 'cobblestone', undefined, 'stick', undefined, undefined, 'stick', undefined]))
const stoneSwordGrid = Result.getOrThrow(craftGrid(1, 3, ['cobblestone', 'cobblestone', 'stick']))
const powderGrid = Result.getOrThrow(craftGrid(1, 1, ['blaze_rod']))
const eyeGrid = Result.getOrThrow(craftGrid(2, 1, ['ender_pearl', 'blaze_powder']))
const furnaceGrid = Result.getOrThrow(craftGrid(3, 3, ['cobblestone', 'cobblestone', 'cobblestone', 'cobblestone', undefined, 'cobblestone', 'cobblestone', 'cobblestone', 'cobblestone']))

type ArmorPiece = Readonly<{ slot: 'chest' | 'legs' | 'head' | 'feet'; item: ItemType; ingots: number; grid: typeof stonePickaxeGrid }>
/** What is worn, in the order it is made: two pieces to a load of ore, those that keep off the most first. */
const ARMOR: ReadonlyArray<ReadonlyArray<ArmorPiece>> = [
  [
    { slot: 'chest', item: 'iron_chestplate', ingots: 8, grid: Result.getOrThrow(craftGrid(3, 3, ['iron_ingot', undefined, 'iron_ingot', 'iron_ingot', 'iron_ingot', 'iron_ingot', 'iron_ingot', 'iron_ingot', 'iron_ingot'])) },
    { slot: 'legs', item: 'iron_leggings', ingots: 7, grid: Result.getOrThrow(craftGrid(3, 3, ['iron_ingot', 'iron_ingot', 'iron_ingot', 'iron_ingot', undefined, 'iron_ingot', 'iron_ingot', undefined, 'iron_ingot'])) },
  ],
  [
    { slot: 'head', item: 'iron_helmet', ingots: 5, grid: Result.getOrThrow(craftGrid(3, 2, ['iron_ingot', 'iron_ingot', 'iron_ingot', 'iron_ingot', undefined, 'iron_ingot'])) },
    { slot: 'feet', item: 'iron_boots', ingots: 4, grid: Result.getOrThrow(craftGrid(3, 2, ['iron_ingot', undefined, 'iron_ingot', 'iron_ingot', undefined, 'iron_ingot'])) },
  ],
]

const burnSecs = (fuel: string) => Number(Option.getOrThrow(Arr.findFirst(VANILLA_FUEL_RULES, (rule) => rule.fuel === fuel)).burnTimeSecs)
const cookSecs = (input: string) => Number(Option.getOrThrow(Arr.findFirst(VANILLA_SMELTING_RECIPES, (recipe) => recipe.input === input)).cookTimeSecs)

type Entity = AutopilotObservation['entities'][number]

/** `sighted` still has the targets the exploring layer has given up on, which `observation` leaves out. */
export type Chore = (memory: AutopilotMemory, observation: AutopilotObservation, lastOutcome: AutopilotOutcome | undefined, sighted?: AutopilotObservation) => AutopilotDecision

const count = (observation: Pick<AutopilotObservation, 'storage'>, item: ItemType): number => observation.storage.inventory.slots.reduce((sum, slot) => sum + (slot?.item === item ? slot.count : 0), 0)
export type MeatCount = number & Brand.Brand<'MeatCount'>
export const MeatCount: Brand.Constructor<MeatCount> = Brand.nominal<MeatCount>()
/** Something to eat now: cooked meat, raw meat rather than none while hurt, or what zombies leave behind. */
const mealIn = (observation: AutopilotObservation): ItemType | undefined => {
  const raw = observation.vitals.healthPoints <= EAT_HEALTH ? EMERGENCY_MEATS : []
  return [...COOKED_MEATS, ...raw, 'rotten_flesh' as const].find((item) => count(observation, item) > 0)
}
export const hasMeal = (observation: AutopilotObservation): boolean => mealIn(observation) !== undefined
export const cookedMeat = (observation: Pick<AutopilotObservation, 'storage'>): MeatCount => MeatCount(COOKED_MEATS.reduce((sum, item) => sum + count(observation, item), 0))

/** A new objective searches afresh: regions gone through for something else may hold what it wants. */
const nextExploration = (exploration: AutopilotExploration, sameObjective: boolean): AutopilotExploration => {
  const { last: _last, approach: _approach, stairs, lowest: _lowest, highest: _highest, tunnel, batch: _batch, quarry: _quarry, ...learnt } = exploration
  return { ...learnt, ...(sameObjective && stairs !== undefined ? { stairs } : {}), ...(sameObjective && tunnel !== undefined ? { tunnel } : {}), visited: sameObjective ? learnt.visited : [], stalled: ExplorationCount(0), progress: { mark: ExplorationKey(''), tick: SimulationTick(0) } }
}

/** The memory the next element of a run starts from: what was learnt carries over, the phases of the last one do not. */
export const nextElementMemory = (memory: AutopilotMemory, objective: AutopilotObjective): AutopilotMemory => ({
  ...startAutopilot(objective, memory.seed),
  ...(memory.selected === undefined ? {} : { selected: memory.selected }),
  ...(memory.exploration === undefined ? {} : { exploration: nextExploration(memory.exploration, memory.objective.end === objective.end) }),
  ...(memory.end === undefined ? {} : { end: memory.end }),
})

/** Down a hole, the next element starts from its bottom: the staircase is still the way out, whatever the element is for. */
export const keepStairs = (from: AutopilotMemory, to: AutopilotMemory): AutopilotMemory => {
  const { stairs, lowest } = from.exploration ?? {}
  return to.exploration === undefined || stairs === undefined ? to : { ...to, exploration: { ...to.exploration, stairs, ...(lowest === undefined ? {} : { lowest }) } }
}

/** In another dimension the way back up is no way at all. */
export const forgetStairs = (memory: AutopilotMemory): AutopilotMemory => {
  if (memory.exploration === undefined) return memory
  const { stairs: _stairs, lowest: _lowest, highest: _highest, room: _room, quarry: _quarry, ...exploration } = memory.exploration
  return { ...memory, exploration }
}

/**
 * An interruption is a detour: the element goes on under its own objective, with
 * the staircase it was using and the ground it had covered.
 */
export const resumeElement = (interrupted: AutopilotMemory, detour: AutopilotMemory): AutopilotMemory => {
  const held = interrupted.exploration
  if (held === undefined || detour.exploration === undefined) return { ...detour, objective: interrupted.objective }
  const { visited, stairs, lowest, tunnel, quarry } = held
  return { ...detour, objective: interrupted.objective, exploration: { ...detour.exploration, visited, ...(stairs === undefined ? {} : { stairs }), ...(lowest === undefined ? {} : { lowest }), ...(tunnel === undefined ? {} : { tunnel }), ...(quarry === undefined ? {} : { quarry }) } }
}

/** An errand leads away from the hole that was being dug: of what was known there, only the ground covered is still of use. */
export const resumeElsewhere = (interrupted: AutopilotMemory, errand: AutopilotMemory): AutopilotMemory => {
  if (interrupted.exploration === undefined || errand.exploration === undefined) return { ...errand, objective: interrupted.objective }
  return { ...errand, objective: interrupted.objective, exploration: { ...errand.exploration, visited: interrupted.exploration.visited } }
}

/**
 * Take up what an interruption left half done: a load in the furnace, or poured
 * water still to be taken back. An action that failed did not begin its phase.
 * The time gone by without headway counts on as well.
 */
export const resumePhases = (interrupted: AutopilotMemory, restarted: AutopilotMemory, failed: boolean): AutopilotMemory => {
  const { smeltPhase } = (failed ? interrupted.exploration?.last?.before : undefined) ?? interrupted
  const { pour, exploration } = interrupted
  const batch = exploration?.batch
  const searching = exploration === undefined || restarted.exploration === undefined ? undefined : resumeProgress(exploration, restarted.exploration)
  return {
    ...restarted,
    ...(smeltPhase === undefined ? {} : { smeltPhase }),
    ...(pour === undefined ? {} : { pour }),
    ...(searching === undefined ? {} : { exploration: { ...searching, ...(batch === undefined ? {} : { batch }) } }),
  }
}

/** Take the staircase on another way, away from where it had led. */
export const turnStairs = (memory: AutopilotMemory): AutopilotMemory => {
  const stairs = memory.exploration?.stairs
  if (memory.exploration === undefined || stairs === undefined) return memory
  const { ahead: _ahead, ...halted } = stairs
  return { ...memory, exploration: { ...memory.exploration, stairs: { ...halted, heading: ((stairs.heading + 1) % HEADINGS.length) as Heading, refused: ExplorationCount(0) } } }
}

const continueWith = (memory: AutopilotMemory, intent: AutopilotIntent): AutopilotDecision => ({ _tag: 'Continue', memory, intent })

/** Select the item unless it is already in hand. */
const holding = (memory: AutopilotMemory, observation: AutopilotObservation, item: ItemType): AutopilotDecision | undefined => {
  const slots = observation.storage.inventory.slots
  const selected = memory.selected?._tag === 'Inventory' ? slots[memory.selected.slotIndex]?.item : undefined
  return selected === item ? undefined : continueWith(memory, { _tag: 'Select', location: { _tag: 'Inventory', slotIndex: slots.findIndex((slot) => slot?.item === item) } })
}

/** Strike with what is in hand, once there is something in it. */
const strike = (memory: AutopilotMemory, observation: AutopilotObservation, target: Entity['id']): AutopilotDecision => {
  const location = refilledHand(memory, observation)
  return continueWith(memory, location === undefined ? { _tag: 'Attack', target } : { _tag: 'Select', location })
}

const nearestSeen = (observation: AutopilotObservation, ...types: ReadonlyArray<string>): AutopilotObservation['blocks'][number] | undefined => {
  const feet = observation.pose.feetPosition
  const away = ({ position: at }: AutopilotObservation['blocks'][number]) => Math.hypot(at.x + 0.5 - feet.x, at.z + 0.5 - feet.z)
  return observation.blocks.filter((block) => types.includes(String(Result.getOrThrow(blockTypeOfId(block.block))))).sort((a, b) => away(a) - away(b))[0]
}

/** Put a held station down on a floor block next to the player that nothing stands on. */
const placeBeside = (memory: AutopilotMemory, observation: AutopilotObservation, item: ItemType): AutopilotDecision => {
  const support = freeFloor(observation)[0]
  if (support === undefined) return { _tag: 'GaveUp', memory, reason: 'NoPlacementSpace' }
  return holding(memory, observation, item) ?? continueWith(memory, { _tag: 'Place', target: blockPosition(support.position.x, BlockAxis(support.position.y + 1), support.position.z) })
}

const breakLog = (memory: AutopilotMemory, observation: AutopilotObservation): AutopilotDecision => {
  const log = nearestSeen(observation, ...LOG_TYPES)
  return log === undefined ? { _tag: 'GaveUp', memory, reason: 'NoVisibleLog' } : continueWith(memory, { _tag: 'Break', target: log.position })
}

const logsToPlanks = (memory: AutopilotMemory, observation: AutopilotObservation): AutopilotDecision => {
  const log = heldLog(observation)
  return log === undefined ? breakLog(memory, observation) : continueWith(memory, { _tag: 'Craft', grid: plankGrid(log) })
}

/** Gather what the way down uses up and does not offer: a table and wood. */
export const decidePack: Chore = (memory, observation) => {
  if (count(observation, 'crafting_table') === 0) return count(observation, 'oak_planks') >= 4 ? continueWith(memory, { _tag: 'Craft', grid: tableGrid }) : logsToPlanks(memory, observation)
  return logCount(observation) >= LOG_STOCK ? { _tag: 'Finished', memory } : breakLog(memory, observation)
}

/** Fill the bucket, since there is no water where the lava is. */
export const decideFetchWater: Chore = (memory, observation) => {
  if (count(observation, 'water_bucket') > 0) return { _tag: 'Finished', memory }
  const water = nearestSeen(observation, 'water')
  if (water === undefined) return { _tag: 'GaveUp', memory, reason: 'NoVisibleFluid' }
  return holding(memory, observation, 'bucket') ?? continueWith(memory, { _tag: 'UseBlock', target: water.position })
}

/**
 * Whether there is what another pickaxe takes, and the ones in hand are nearly
 * worn out. While one of them is still good, another is only made where that
 * takes no looking for a place and no making of room in the pack. A table put
 * down and run from before the pickaxe was made is still there to go back to.
 */
export const wantsSparePickaxe = (observation: AutopilotObservation, exploration?: AutopilotExploration): boolean => {
  if (!pickaxesWorn(observation, true) || count(observation, 'cobblestone') < PICKAXE_STONES) return false
  const planks = count(observation, 'oak_planks')
  const sticks = count(observation, 'stick') < 2
  const station = nearestSeen(exploration === undefined ? observation : seenBy(observation, exploration), 'crafting_table') !== undefined
  const table = count(observation, 'crafting_table') === 0 && !station
  if (planks + logCount(observation) * 4 < (sticks ? 2 : 0) + (table ? 4 : 0)) return false
  if (pickaxesWorn(observation)) return true
  const made = [true, sticks, table, planks === 0 && (sticks || table)].filter(Boolean).length
  return (station || freeFloor(observation).length > 0) && observation.storage.inventory.slots.filter((slot) => slot === undefined).length >= made
}

/** Make a thing at a table that takes this many sticks, putting a table down where there is none. */
const makeTool = (memory: AutopilotMemory, observation: AutopilotObservation, grid: typeof stonePickaxeGrid, sticks: number): AutopilotDecision => {
  const planks = count(observation, 'oak_planks')
  if (count(observation, 'stick') < sticks) return planks >= 2 ? continueWith(memory, { _tag: 'Craft', grid: sticksGrid }) : logsToPlanks(memory, observation)
  const table = nearestSeen(observation, 'crafting_table')
  if (table !== undefined) return continueWith(memory, { _tag: 'Craft', grid, station: table.position })
  if (count(observation, 'crafting_table') > 0) return placeBeside(memory, observation, 'crafting_table')
  return planks >= 4 ? continueWith(memory, { _tag: 'Craft', grid: tableGrid }) : logsToPlanks(memory, observation)
}

/** Make another stone pickaxe on the spot. */
export const decideSparePickaxe: Chore = (memory, observation) =>
  wantsSparePickaxe(observation) ? makeTool(memory, observation, stonePickaxeGrid, 2) : { _tag: 'Finished', memory }

/** Make stone swords until there are enough for the hunt. */
export const decideSpareSwords: Chore = (memory, observation) => {
  if (SWORDS.reduce((sum, item) => sum + count(observation, item), 0) >= SWORD_STOCK) return { _tag: 'Finished', memory }
  return count(observation, 'cobblestone') < 2 ? { _tag: 'GaveUp', memory, reason: 'NoVisibleStone' } : makeTool(memory, observation, stoneSwordGrid, 1)
}

/** Turn the rods and pearls into eyes of ender, and hunt for the pearls still short. */
export const decideEyes: Chore = (memory, observation) => {
  if (count(observation, 'eye_of_ender') >= EYE_STOCK) return { _tag: 'Finished', memory }
  if (count(observation, 'ender_pearl') > 0) {
    if (count(observation, 'blaze_powder') > 0) return continueWith(memory, { _tag: 'Craft', grid: eyeGrid })
    return count(observation, 'blaze_rod') > 0 ? continueWith(memory, { _tag: 'Craft', grid: powderGrid }) : { _tag: 'GaveUp', memory, reason: 'UnsupportedObjective' }
  }
  const feet = observation.pose.feetPosition
  const away = (entity: AutopilotObservation['entities'][number]) => Math.hypot(entity.position.x - feet.x, entity.position.z - feet.z)
  const enderman = observation.entities.filter((entity) => entity.kind === 'enderman').sort((a, b) => away(a) - away(b))[0]
  return enderman === undefined ? { _tag: 'GaveUp', memory, reason: 'NoVisibleMob' } : strike(memory, observation, enderman.id)
}

/** Go back through the gate; the stage rules head for it once the eyes are made. */
export const decideLeaveNether: Chore = (memory, observation, lastOutcome) =>
  observation.pose.feetPosition.dimension === 'overworld' ? { _tag: 'Finished', memory } : decideAutopilot(memory, observation, lastOutcome)

/** Go through the gate to the other side, whatever is still to be done on this one. */
export const decidePassGate = (to: 'overworld' | 'nether', known: BlockPosition | undefined): Chore => (memory, observation) => {
  const feet = observation.pose.feetPosition
  if (feet.dimension === to) return { _tag: 'Finished', memory }
  const gate = nearestSeen(observation, 'nether_portal')?.position ?? known
  if (gate === undefined) return { _tag: 'GaveUp', memory, reason: 'NoVisibleMob' }
  const column = observation.blocks.filter(({ block, position: at }) => Result.getOrUndefined(blockTypeOfId(block)) === 'nether_portal' && at.x === gate.x && at.z === gate.z)
  if (gate.x === Math.floor(feet.x) && gate.z === Math.floor(feet.z) && column.some(({ position: at }) => at.y === Math.floor(feet.y))) return continueWith(memory, { _tag: 'Wait', ticks: NonNegativeTickCount(HOLE_WAIT_TICKS) })
  return continueWith(memory, { _tag: 'Walk', destination: position(PositionAxis(gate.x + 0.5), PositionAxis(Math.min(gate.y, ...column.map(({ position: at }) => at.y))), PositionAxis(gate.z + 0.5)) })
}

/** Eat until well fed, cooked meat first. */
export const decideEat: Chore = (memory, observation) => {
  const meal = mealIn(observation)
  if (meal === undefined || observation.vitals.hungerPoints >= FED_HUNGER) return { _tag: 'Finished', memory }
  return holding(memory, observation, meal) ?? continueWith(memory, { _tag: 'UseItem' })
}

const freeSlots = (observation: AutopilotObservation): number => observation.storage.inventory.slots.filter((slot) => slot === undefined).length

/** The slot of the smallest stack there is more than enough without, of nothing but what gaps are closed with. */
const surplusSlot = (observation: AutopilotObservation): number | undefined => {
  const slots = observation.storage.inventory.slots
  const total = FILL.reduce((sum, item) => sum + count(observation, item), 0)
  for (const item of FILL) {
    const spare = Math.min(total - FILL_KEPT, item === 'cobblestone' ? count(observation, item) - COBBLESTONE_KEPT : total)
    const smallest = slots.flatMap((slot, slotIndex) => slot?.item === item && slot.count <= spare ? [{ slotIndex, size: slot.count }] : []).sort((a, b) => a.size - b.size)[0]
    if (smallest !== undefined) return smallest.slotIndex
  }
  return undefined
}

/** Whether the pack is nearly full and has something in it to throw away. */
export const isCrowded = (observation: AutopilotObservation): boolean => freeSlots(observation) < CROWDED_SLOTS && surplusSlot(observation) !== undefined

/** Throw away stone and the like there is more than enough of, until there is room again. */
export const decideTidy: Chore = (memory, observation, lastOutcome) => {
  if (lastOutcome !== undefined && lastOutcome._tag !== 'Completed') return { _tag: 'GaveUp', memory, reason: 'ActionFailed', outcome: lastOutcome }
  const slotIndex = freeSlots(observation) >= TIDY_SLOTS ? undefined : surplusSlot(observation)
  return slotIndex === undefined ? { _tag: 'Finished', memory } : continueWith(memory, { _tag: 'Drop', location: { _tag: 'Inventory', slotIndex } })
}

/**
 * Take a load through the nearest furnace, made or put down where there is none:
 * all there is of the input, up to a limit, what that burns, the wait, and the
 * yield. `limit` stands for the load as well once its size is not known any more.
 */
const smeltLoad = (memory: AutopilotMemory, observation: AutopilotObservation, input: ItemType, limit: number): AutopilotDecision => {
  const furnace = nearestSeen(observation, 'furnace')
  if (furnace === undefined) {
    if (count(observation, 'furnace') > 0) return placeBeside(memory, observation, 'furnace')
    const table = nearestSeen(observation, 'crafting_table')
    return table !== undefined && count(observation, 'cobblestone') >= FURNACE_STONES ? continueWith(memory, { _tag: 'Craft', grid: furnaceGrid, station: table.position }) : { _tag: 'GaveUp', memory, reason: 'NoVisibleStone' }
  }
  const station = furnace.position
  const exploration = memory.exploration
  const batch = exploration?.batch
  if (memory.smeltPhase === undefined) {
    const load = Math.min(count(observation, input), limit)
    const next: AutopilotMemory = { ...memory, smeltPhase: 'fuel', ...(exploration === undefined ? {} : { exploration: { ...exploration, batch: ExplorationCount(load) } }) }
    return continueWith(next, { _tag: 'Smelt', station, operation: { _tag: 'InsertInput', item: input, count: StackCount(load) } })
  }
  const secs = (batch ?? limit) * cookSecs(input)
  if (memory.smeltPhase === 'fuel') {
    const coal = Math.floor(secs / burnSecs('coal')) + 1, planks = Math.floor(secs / burnSecs('oak_planks')) + 1
    const fuel = count(observation, 'coal') >= coal ? { item: 'coal', count: coal } as const : count(observation, 'oak_planks') >= planks ? { item: 'oak_planks', count: planks } as const : undefined
    if (fuel !== undefined) return continueWith({ ...memory, smeltPhase: 'wait' }, { _tag: 'Smelt', station, operation: { _tag: 'InsertFuel', item: fuel.item, count: StackCount(fuel.count) } })
    return logsToPlanks(memory, observation)
  }
  if (memory.smeltPhase === 'wait') return continueWith({ ...memory, smeltPhase: 'collect' }, { _tag: 'Wait', ticks: NonNegativeTickCount(Math.ceil(secs * TICKS_PER_SECOND) + 1) })
  const { smeltPhase: _done, ...collected } = memory
  return continueWith(collected, { _tag: 'Smelt', station, operation: { _tag: 'CollectOutput' } })
}

const rawMeat = (observation: AutopilotObservation): number => RAW_MEATS.reduce((sum, item) => sum + count(observation, item), 0)

const hunt = (memory: AutopilotMemory, observation: AutopilotObservation): AutopilotDecision => {
  const feet = observation.pose.feetPosition
  const animal = observation.entities
    .filter((entity) => ANIMALS.includes(entity.kind))
    .sort((a, b) => Math.hypot(a.position.x - feet.x, a.position.z - feet.z) - Math.hypot(b.position.x - feet.x, b.position.z - feet.z))[0]
  if (animal === undefined) return { _tag: 'GaveUp', memory, reason: 'NoVisibleAnimal' }
  const weapon = (['iron_sword', 'stone_sword'] as const).find((item) => count(observation, item) > 0)
  return (weapon === undefined ? undefined : holding(memory, observation, weapon)) ?? strike(memory, observation, animal.id)
}

/** Hunt for no more than it takes to get well on. */
export const decideFindFood: Chore = (memory, observation) =>
  cookedMeat(observation) + rawMeat(observation) >= MEAL_STOCK ? { _tag: 'Finished', memory } : hunt(memory, observation)

/**
 * Hunt until the meat in hand makes up the stock, then cook it one kind at a
 * time, a whole stack in one go.
 */
const stockMeat = (stock: MeatCount): Chore => (memory, observation) => {
  if (memory.smeltPhase === undefined && cookedMeat(observation) >= stock) return { _tag: 'Finished', memory }
  const held = rawMeat(observation)
  if (memory.smeltPhase === undefined && cookedMeat(observation) + held < stock) {
    return hunt(memory, observation)
  }
  // Once a load is in the furnace there may be none left in hand; all of them cook alike.
  return smeltLoad(memory, observation, RAW_MEATS.find((item) => count(observation, item) > 0) ?? 'beef', Math.max(stock, held))
}

export const decideStockMeat: Chore = stockMeat(MeatCount(MEAT_STOCK))

export const decideStockNetherMeat: Chore = stockMeat(MeatCount(NETHER_MEAT_STOCK))

/** Mine, smelt and put on a suit of iron, two pieces at a time. */
export const decideIronArmor: Chore = (memory, observation) => {
  const worn = observation.storage.equipment.slots
  const pieces = ARMOR.map((pair) => pair.filter(({ slot }) => worn[slot] === null)).find((pair) => pair.length > 0)
  if (pieces === undefined) return { _tag: 'Finished', memory }
  const made = observation.storage.inventory.slots.findIndex((slot) => pieces.some(({ item }) => item === slot?.item))
  if (made >= 0) return continueWith(memory, { _tag: 'Equip', location: { _tag: 'Inventory', slotIndex: made } })
  const short = pieces.reduce((sum, { ingots }) => sum + ingots, 0) - count(observation, 'iron_ingot')
  if (memory.smeltPhase === undefined && count(observation, 'raw_iron') < short) {
    const ore = nearestSeen(observation, 'iron_ore', 'deepslate_iron_ore')
    if (ore === undefined) return { _tag: 'GaveUp', memory, reason: 'NoVisibleOre' }
    return holding(memory, observation, count(observation, 'stone_pickaxe') > 0 ? 'stone_pickaxe' : 'iron_pickaxe') ?? continueWith(memory, { _tag: 'Break', target: ore.position })
  }
  if (memory.smeltPhase === undefined && short <= 0) return makeTool(memory, observation, pieces[0]!.grid, 0)
  const furnace = nearestSeen(observation, 'furnace') !== undefined || count(observation, 'furnace') > 0
  return furnace || count(observation, 'cobblestone') < FURNACE_STONES ? smeltLoad(memory, observation, 'raw_iron', short) : makeTool(memory, observation, furnaceGrid, 0)
}

/** Whether there is anything to heal on: a full stomach, or a meal. */
export const canHeal = (observation: AutopilotObservation): boolean => observation.vitals.hungerPoints >= FED_HUNGER || hasMeal(observation)

/** Eat or wait until fed and healed; undefined once that is done or can get no further. */
const mend = (memory: AutopilotMemory, observation: AutopilotObservation, ticks: NonNegativeTickCount): AutopilotDecision | undefined => {
  const meal = decideEat(memory, observation, undefined)
  if (meal._tag === 'Continue') return meal
  return observation.vitals.healthPoints < HEALED && observation.vitals.hungerPoints >= FED_HUNGER ? continueWith(memory, { _tag: 'Wait', ticks }) : undefined
}

/**
 * Cut into a wall beside the player, close the way in, eat and heal there for at
 * least as long as asked, and open it again. Ends at once where there is no wall
 * to cut into or nothing to close it with, as soon as it cannot be closed, and
 * after a set number of actions whatever happens.
 */
export const decideHoleUp = (stay: NonNegativeTickCount = NonNegativeTickCount(0)): Chore => {
  let actions = 0
  let closed: SimulationTick | undefined
  let hole: Readonly<{ x: number; z: number; heading: Heading }> | undefined
  let phase: 'in' | 'close' | 'rest' | 'out' = 'in'
  let filling = false
  return (memory, observation, lastOutcome) => {
    const failed = lastOutcome !== undefined && lastOutcome._tag !== 'Completed'
    const feet = observation.pose.feetPosition
    const x = Math.floor(feet.x), y = Math.floor(feet.y), z = Math.floor(feet.z)
    const selected = memory.selected?._tag === 'Inventory' ? observation.storage.inventory.slots[memory.selected.slotIndex]?.item : undefined
    const solid = (cx: number, cy: number, cz: number) => observation.blocks.some(({ position: at }) => at.x === cx && at.y === cy && at.z === cz)
    // A block beside the feet is out of sight behind the one beside the head.
    if (hole === undefined) {
      const heading = HEADINGS.findIndex(([dx, dz], index) => solid(x + dx, y + 1, z + dz) && tunnelStep(observation, index as Heading, selected)._tag === 'Act')
      if (heading < 0 || FILL.reduce((sum, item) => sum + count(observation, item), 0) < DOORWAY_BLOCKS) return { _tag: 'Finished', memory }
      hole = { x, z, heading: heading as Heading }
    }
    const next = (intent: AutopilotIntent): AutopilotDecision => {
      actions += 1
      return actions > HOLE_ACTIONS ? { _tag: 'Finished', memory } : continueWith(memory, intent)
    }
    const [dx, dz] = HEADINGS[hole.heading]
    if (phase === 'in') {
      const depth = (x - hole.x) * dx + (z - hole.z) * dz
      const step = depth < HOLE_DEPTH && !failed ? tunnelStep(observation, hole.heading, selected) : undefined
      if (step?._tag === 'Act') return next(step.intent)
      if (depth === 0) return { _tag: 'Finished', memory }
      phase = 'close'
    }
    if (phase === 'close') {
      const open = solid(x - dx, y + 1, z - dz) ? undefined : [y, y + 1].find((cy) => !solid(x - dx, cy, z - dz))
      const step = open === undefined || (filling && failed) ? undefined : fillStep(observation, selected, blockPosition(BlockAxis(x - dx), BlockAxis(open), BlockAxis(z - dz)), true)
      filling = true
      if (step?._tag === 'Act') return next(step.intent)
      phase = open === undefined ? 'rest' : 'out'
    }
    if (phase === 'rest') {
      closed ??= observation.tick
      const ticks = NonNegativeTickCount(HOLE_WAIT_TICKS)
      const rest = mend(memory, observation, ticks) ?? (observation.tick - closed < stay ? continueWith(memory, { _tag: 'Wait', ticks }) : undefined)
      if (rest?._tag === 'Continue') return next(rest.intent)
      phase = 'out'
    }
    const step = tunnelStep(observation, oppositeHeading(hole.heading), selected)
    return step._tag === 'Act' && step.intent._tag !== 'Walk' && step.intent._tag !== 'Place' ? next(step.intent) : { _tag: 'Finished', memory }
  }
}

/** One that shoots from afar, in sight and near enough to. */
export const sniperInRange = (observation: AutopilotObservation): Entity | undefined =>
  snipers().map(({ kind, range }) => nearestThreat(observation, [kind], range)).find((sniper) => sniper !== undefined)

/** The cells beside the player still to be filled, side by side, with the floor there first for the rest to stand on. The one beside the feet is out of sight behind the one beside the head. */
const openBeside = (observation: AutopilotObservation, headings: ReadonlyArray<(typeof HEADINGS)[number]> = HEADINGS): ReadonlyArray<BlockPosition> => {
  const feet = observation.pose.feetPosition
  const x = Math.floor(feet.x), y = Math.floor(feet.y), z = Math.floor(feet.z)
  return headings.map(([dx, dz]) => [y + 1, y, y - 1].map((cy) => blockPosition(BlockAxis(x + dx), BlockAxis(cy), BlockAxis(z + dz))))
    .flatMap((side) => {
      const held = side.findIndex((cell) => holdsUp(observation, cell))
      return side.slice(0, held < 0 ? side.length : held).reverse()
    })
}

/** Whether there is enough to close every side with that is open where the player stands. */
const canWallIn = (observation: AutopilotObservation): boolean => {
  const open = openBeside(observation).length
  return open === 0 || FILL.reduce((sum, item) => sum + count(observation, item), 0) >= open + WALL_SPARE
}

/** Whether someone stands so high that they look down over a wall. */
const seesOver = ({ position: at }: Entity, feet: AutopilotObservation['pose']['feetPosition']): boolean => at.y - feet.y > WALL_SLOPE * Math.hypot(at.x - feet.x, at.z - feet.z)

/** The middle of the cell whose floor holds the player up, who leans out of it over a drop. */
const heldUpFrom = (observation: AutopilotObservation): ReturnType<typeof position> | undefined => {
  const feet = observation.pose.feetPosition
  const x = Math.floor(feet.x), y = Math.floor(feet.y), z = Math.floor(feet.z)
  const cell = (cx: number, cy: number, cz: number) => blockPosition(BlockAxis(cx), BlockAxis(cy), BlockAxis(cz))
  if (holdsUp(observation, cell(x, y - 1, z))) return undefined
  const off = (cx: number, cz: number) => Math.max(Math.abs(cx + 0.5 - feet.x), Math.abs(cz + 0.5 - feet.z))
  const [held] = [-1, 0, 1].flatMap((dx) => [-1, 0, 1].map((dz) => [x + dx, z + dz] as const))
    .filter(([cx, cz]) => off(cx, cz) < CELL_CLEARANCE && holdsUp(observation, cell(cx, y - 1, cz)) && ![y, y + 1].some((cy) => holdsUp(observation, cell(cx, cy, cz))))
    .sort(([ax, az], [bx, bz]) => off(ax, az) - off(bx, bz))
  return held === undefined ? undefined : position(PositionAxis(held[0] + 0.5), PositionAxis(feet.y), PositionAxis(held[1] + 0.5))
}

/**
 * Put blocks up on every side of the player, on the side of whoever shoots from
 * afar first, eat and heal behind them, and take the side laid last down again:
 * the one furthest round from where they were last seen. A cell that cannot be
 * filled is left open and tried again after a rest or from another cell. Gets
 * away from whoever can still see in, or could with the blocks there are, or
 * would outlast what there is to heal on, and tries again further off if there
 * is enough of both. Gives up at once when it cannot hide
 * and heal and nobody shoots, and ends after a set number of actions whatever
 * happens. Taking over a hole that is closed already, it stays until the tick
 * given and opens the doorway instead.
 */
export const decideWallIn = ({ doorway: entrance, until = SimulationTick(0) }: Readonly<{ doorway?: BlockPosition | undefined; until?: SimulationTick }> = {}): Chore => {
  let doorway = entrance
  let hidden: SimulationTick | undefined
  const missed = new Map<string, number>()
  const laid: Array<BlockPosition> = []
  const away = decideFlee(snipers().map(({ kind }) => kind), SNIPERS[0].range)
  let leaving = false
  let left: Entity['position'] | undefined
  let steadied = 0
  let stood: string | undefined
  let home: BlockPosition | undefined
  let filling: BlockPosition | undefined
  let from: Entity['position'] | undefined
  let actions = 0
  let openings = 0
  return (memory, observation, lastOutcome, sighted = observation) => {
    const sniper = sniperInRange(sighted)
    if (actions === 0 && !(canWallIn(observation) && (doorway !== undefined || rules.on || canHeal(observation)))) {
      if (sniper === undefined) return { _tag: 'GaveUp', memory, reason: 'NoPlacementSpace' }
      leaving = true
    }
    if (leaving) left ??= observation.pose.feetPosition
    if (rules.on && leaving && left !== undefined && sniper !== undefined && actions <= HOLE_ACTIONS && canWallIn(observation) && !seesOver(sniper, observation.pose.feetPosition)
      && Math.hypot(observation.pose.feetPosition.x - left.x, observation.pose.feetPosition.z - left.z) >= WALL_ANEW_DISTANCE) {
      leaving = false
      left = undefined
      doorway = undefined
      openings = 0
      filling = undefined
      home = undefined
      laid.length = 0
      missed.clear()
    }
    const gaps = openBeside(observation).length
    const way = doorway
    const shut = way !== undefined && openings < WALL_OPENING_ACTIONS && [0, 1].map((up) => Math.floor(observation.pose.feetPosition.y) + up).some((cy) => holdsUp(observation, blockPosition(way.x, BlockAxis(cy), way.z)))
    if (leaving && !shut && (sniper === undefined || gaps > 0)) return sniper === undefined ? { _tag: 'Finished', memory } : away(memory, observation, lastOutcome, sighted)
    const feet = observation.pose.feetPosition
    const x = Math.floor(feet.x), y = Math.floor(feet.y), z = Math.floor(feet.z)
    const selected = memory.selected?._tag === 'Inventory' ? observation.storage.inventory.slots[memory.selected.slotIndex]?.item : undefined
    const keyOf = (cell: BlockPosition) => `${cell.x},${cell.y},${cell.z}`
    const here = keyOf(blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z)))
    if (filling !== undefined && lastOutcome?._tag !== 'Completed') missed.set(keyOf(filling), (missed.get(keyOf(filling)) ?? 0) + 1)
    else if (filling !== undefined && filling.y >= y) laid.push(filling)
    filling = undefined
    actions += 1
    // Laying a floor takes the player out over it.
    const back = home
    home = undefined
    if (back !== undefined && here !== keyOf(back)) return continueWith(memory, { _tag: 'Walk', destination: position(PositionAxis(back.x + 0.5), PositionAxis(back.y), PositionAxis(back.z + 0.5)) })
    if (here !== stood) missed.clear()
    stood = here
    if (actions <= LANDING_WAITS && feet.y > y) return continueWith(memory, { _tag: 'Wait', ticks: NonNegativeTickCount(LANDING_TICKS) })
    const steady = rules.on && steadied < WALL_TRIES ? heldUpFrom(observation) : undefined
    if (steady !== undefined) {
      steadied += 1
      return continueWith(memory, { _tag: 'Walk', destination: steady })
    }
    if (!leaving && openings === 0 && actions <= HOLE_ACTIONS) {
      from = sniper?.position ?? from
      const at = from ?? feet
      const towards = ([dx, dz]: (typeof HEADINGS)[number]) => dx * (at.x - feet.x) + dz * (at.z - feet.z)
      const open = openBeside(observation, [...HEADINGS].sort((a, b) => towards(b) - towards(a))).find((cell) => (missed.get(keyOf(cell)) ?? 0) < WALL_TRIES)
      if (open !== undefined) {
        const step = fillStep(observation, selected, open, true)
        if (step._tag === 'Act') {
          if (step.intent._tag === 'Place') {
            filling = open
            if (open.y < y) home = blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z))
          }
          return continueWith(memory, step.intent)
        }
      }
      const ticks = NonNegativeTickCount(HOLE_WAIT_TICKS)
      const healing = mend(memory, observation, ticks)
      // On trial: with nothing to heal on, out of sight for a while all the same.
      if (rules.on && healing === undefined && observation.vitals.healthPoints < HEALED) hidden ??= SimulationTick(observation.tick + HIDE_TICKS)
      const rest = healing ?? (observation.tick < Math.max(until, hidden ?? 0) ? continueWith(memory, { _tag: 'Wait', ticks }) : undefined)
      if (rest?._tag === 'Continue' && rest.intent._tag === 'Wait') {
        // Whoever is in sight with every side up is seen past a corner, and cannot shoot through it.
        leaving = sniper !== undefined && (gaps > 0 || seesOver(sniper, feet))
        if (leaving && !shut && gaps > 0) return away(memory, observation, lastOutcome, sighted)
        missed.clear()
      }
      if (rest !== undefined && !leaving) return rest
    }
    openings += 1
    const side = doorway ?? laid.at(-1)
    const next = side === undefined ? undefined : [y + 1, y].map((cy) => blockPosition(side.x, BlockAxis(cy), side.z)).find((cell) => holdsUp(observation, cell))
    const step = next === undefined || openings > WALL_OPENING_ACTIONS ? undefined : cut(observation, selected, true, next)
    if (step?._tag === 'Act') return continueWith(memory, step.intent)
    return leaving ? { _tag: 'GaveUp', memory, reason: 'SearchExhausted' } : { _tag: 'Finished', memory }
  }
}

/** Whether there is a bed in the pack. */
export const carriesBed = (observation: Pick<AutopilotObservation, 'storage'>): boolean => count(observation, 'bed') > 0

const bedAtHand = (observation: AutopilotObservation): boolean => carriesBed(observation) || nearestSeen(observation, 'bed') !== undefined

/** Put the bed down, wait for the night and sleep until dawn. Gives up without a bed rather than look for wool in the dark. */
export const decideSleep: Chore = (memory, observation, lastOutcome) => {
  const slept = decideAutopilot(memory, observation, lastOutcome)
  return slept._tag === 'Finished' || bedAtHand(observation) ? slept : { _tag: 'GaveUp', memory, reason: 'UnsupportedObjective' }
}

/** Whether there is wool enough for a bed and none has been made of it. */
export const wantsBed = (observation: Pick<AutopilotObservation, 'storage'>): boolean => !carriesBed(observation) && count(observation, 'wool') >= BED_WOOL

/** Take the bed slept in along for the next night; left behind after a few tries. */
export const decideTakeBed = (): Chore => {
  let tries = 0
  return (memory, observation) => {
    const bed = nearestSeen(observation, 'bed')
    if (bed === undefined || tries >= BED_TRIES) return { _tag: 'Finished', memory }
    tries += 1
    return continueWith(memory, { _tag: 'Break', target: bed.position })
  }
}

/** Whether the player is swimming. */
export const afloat = (observation: AutopilotObservation): boolean => {
  const feet = observation.pose.feetPosition
  return observation.blocks.some(({ position: at, block }) => at.x === Math.floor(feet.x) && at.y === Math.floor(feet.y) && at.z === Math.floor(feet.z) && Result.getOrThrow(blockTypeOfId(block)) === 'water')
}

/** Go back to a place stood on before; ends after a set number of walks, there or not. */
export const decideReturnTo = (place: Readonly<{ x: PositionAxis; z: PositionAxis }>): Chore => {
  let walks = 0
  return (memory, observation) => {
    const feet = observation.pose.feetPosition
    if (walks >= RETURN_WALKS || Math.hypot(place.x - feet.x, place.z - feet.z) <= ARRIVED) return { _tag: 'Finished', memory }
    walks += 1
    return continueWith(memory, { _tag: 'Walk', destination: position(PositionAxis(place.x), PositionAxis(feet.y), PositionAxis(place.z)) })
  }
}

/** The nearest of the kinds given in sight within a distance. */
export const nearestThreat = (observation: AutopilotObservation, threats: ReadonlyArray<EntityKind>, within: ExplorationDistance): Entity | undefined => {
  const feet = observation.pose.feetPosition
  const away = (entity: Entity) => Math.hypot(entity.position.x - feet.x, entity.position.z - feet.z)
  return [...observation.entities, ...(observation.distant?.entities ?? [])]
    .filter((entity) => threats.includes(entity.kind) && away(entity) <= within)
    .sort((a, b) => away(a) - away(b))[0]
}

/** Within a blow of the player, on about the same level. */
const isInReach = ({ pose: { feetPosition: feet } }: AutopilotObservation, { position: at }: Entity): boolean =>
  Math.abs(at.y - feet.y) <= STRIKE_DISTANCE && Math.hypot(at.x - feet.x, at.z - feet.z) <= STRIKE_DISTANCE

/** The nearest of the kinds given that is within a blow of the player. */
export const attackerInReach = (observation: AutopilotObservation, attackers: ReadonlyArray<EntityKind>): Entity | undefined =>
  nearestThreat({ ...observation, entities: observation.entities.filter((entity) => isInReach(observation, entity)), distant: { blocks: [], entities: [] } }, attackers, STRIKE_DISTANCE)

/** Whether there is a sword to strike with. */
export const isArmed = (observation: AutopilotObservation): boolean => SWORDS.some((item) => count(observation, item) > 0)

/** The attacker to aim at: the nearest that is not covered, or whichever covers it. */
const attackerToStrike = (observation: AutopilotObservation, attackers: ReadonlyArray<EntityKind>): Entity | undefined => {
  const feet = observation.pose.feetPosition
  const away = ({ position: at }: Entity) => Math.hypot(at.x - feet.x, at.z - feet.z)
  const inReach = observation.entities.filter((entity) => attackers.includes(entity.kind) && isInReach(observation, entity)).sort((a, b) => away(a) - away(b))
  // One whose feet are out of sight is only seen among the distant.
  const seen = [...observation.entities, ...(observation.distant?.entities ?? []).filter(({ id }) => !observation.entities.some((near) => near.id === id))]
  return inReach.map((entity) => struckBy(observation.pose, seen, entity)).find((struck) => struck !== undefined && attackers.includes(struck.kind)) ?? inReach[0]
}

/** Strike the nearest attacker once, with the best sword in hand; whether to strike again is for the run to say. */
export const decideStrike = (attackers: ReadonlyArray<EntityKind>): Chore => {
  let struck = false
  return (memory, observation, lastOutcome) => {
    if (lastOutcome !== undefined && lastOutcome._tag !== 'Completed') return { _tag: 'GaveUp', memory, reason: 'SearchExhausted' }
    if (struck) return { _tag: 'Finished', memory }
    const attacker = attackerToStrike(observation, attackers)
    if (attacker === undefined) return { _tag: 'Finished', memory }
    const sword = SWORDS.find((item) => count(observation, item) > 0)
    const select = sword === undefined ? undefined : holding(memory, observation, sword)
    if (select !== undefined) return select
    const blow = strike(memory, observation, attacker.id)
    struck = blow._tag === 'Continue' && blow.intent._tag === 'Attack'
    return blow
  }
}

/** Go back up the staircase that leads down this way; ends after a set number of actions, or where it goes no further. */
export const decideRetreat = (heading: Heading): Chore => {
  let actions = 0
  return (memory, observation) => {
    const selected = memory.selected?._tag === 'Inventory' ? observation.storage.inventory.slots[memory.selected.slotIndex]?.item : undefined
    const step = stairStep(observation, 'up', oppositeHeading(heading), selected)
    if (step._tag === 'Refused' || actions >= RETREAT_ACTIONS) return { _tag: 'Finished', memory }
    actions += 1
    return continueWith(memory, step.intent)
  }
}

/**
 * Walk directly away from the nearest of the threats given until it is far enough
 * off, or until walking gets nowhere. One given up on as a target is still a threat.
 * With kinds to keep clear of, it turns aside where that leaves more room to all of them.
 */
export const decideFlee = (threats: ReadonlyArray<EntityKind>, until: ExplorationDistance = FLEE_DISTANCE, clearOf: ReadonlyArray<EntityKind> = []): Chore => {
  let from: AutopilotObservation['pose']['feetPosition'] | undefined
  let misses = 0
  let walks = 0
  return (memory, observation, _lastOutcome, sighted = observation) => {
    const feet = sighted.pose.feetPosition
    const threat = nearestThreat(sighted, threats, until)
    if (threat === undefined) return { _tag: 'Finished', memory }
    misses = from !== undefined && Math.hypot(feet.x - from.x, feet.z - from.z) < FLEE_HEADWAY ? misses + 1 : 0
    if (misses >= FLEE_MISSES || walks >= FLEE_WALKS) return { _tag: 'GaveUp', memory, reason: 'SearchExhausted' }
    walks += 1
    from = feet
    const dx = feet.x - threat.position.x, dz = feet.z - threat.position.z
    const length = Math.hypot(dx, dz) || 1
    const others = [...sighted.entities, ...(sighted.distant?.entities ?? [])].filter(({ kind }) => clearOf.includes(kind))
    const way = (others.length === 0 ? [0] : FLEE_TURNS).map((turn) => {
      const x = feet.x + (dx * Math.cos(turn) - dz * Math.sin(turn)) / length * FLEE_DISTANCE
      const z = feet.z + (dx * Math.sin(turn) + dz * Math.cos(turn)) / length * FLEE_DISTANCE
      return { x, z, room: Math.min(...[threat, ...others].map(({ position: at }) => Math.hypot(x - at.x, z - at.z))) }
    }).reduce((best, other) => other.room > best.room ? other : best)
    return continueWith(memory, { _tag: 'Walk', destination: position(PositionAxis(way.x), PositionAxis(feet.y), PositionAxis(way.z)) })
  }
}

/**
 * In a passage no wider than the player, close it towards the nearest of the
 * threats given: running would only lead down to its end. At the mouth of a
 * staircase, where one could drop in from above, or with the threat already in
 * the next cell, that takes some steps back first. Undefined out of such a
 * passage, with nothing to close it with, and after a set number of actions.
 */
export const decideShutOut = (threats: ReadonlyArray<EntityKind>): ((...seen: Parameters<Chore>) => AutopilotDecision | undefined) => {
  let actions = 0
  return (memory, observation, lastOutcome, sighted = observation) => {
    const threat = nearestThreat(sighted, threats, FLEE_DISTANCE)
    if (threat === undefined || actions >= SHUT_ACTIONS) return undefined
    actions += 1
    const feet = observation.pose.feetPosition
    const x = Math.floor(feet.x), y = Math.floor(feet.y), z = Math.floor(feet.z)
    const east = threat.position.x - feet.x, south = threat.position.z - feet.z
    const heading: Heading = Math.abs(east) > Math.abs(south) ? (east > 0 ? 0 : 2) : south > 0 ? 1 : 3
    const [dx, dz] = HEADINGS[heading]
    const solid = (cx: number, cy: number, cz: number) => observation.blocks.some(({ position: at }) => at.x === cx && at.y === cy && at.z === cz)
    // The wall beside the feet is out of sight behind the one beside the head, and too low to come through under it.
    const walled = solid(x + dz, y + 1, z + dx) && solid(x - dz, y + 1, z - dx)
    const { stairs, lowest = y } = memory.exploration ?? {}
    const foot = stairs !== undefined && oppositeHeading(stairs.heading) === heading && [y - 1, y, y + 1].every((cy) => !solid(x - dx, cy, z - dz))
    if (!walled && !foot) return undefined
    const roofed = solid(x, y + 2, z) || solid(x, y + 3, z)
    const crowded = Math.abs(threat.position.x - x - dx - 0.5) < CELL_CLEARANCE && Math.abs(threat.position.z - z - dz - 0.5) < CELL_CLEARANCE
    const failed = lastOutcome !== undefined && lastOutcome._tag !== 'Completed'
    if (!walled || (foot && !roofed) || crowded || failed) {
      const back: Array<number> = []
      for (let steps = 1; steps <= BACK_STEPS; steps += 1) {
        const from = back.at(-1) ?? y, cx = x - dx * steps, cz = z - dz * steps
        const level = [from - 1, from, from + 1].find((cy) => [cy, cy + 1, from + 1].every((height) => !solid(cx, height, cz))
          && (steps === 1 || solid(cx, cy - 1, cz) || (foot && cy === y - steps && cy >= lowest)))
        // From under the open sky the way to a step that lies under ground would lead over that ground.
        if (level === undefined || (!roofed && Array.from({ length: Math.max(0, y - level) }, (_, up) => level + up).some((height) => solid(cx, height, cz)))) break
        back.push(level)
      }
      const level = back.at(-1)
      return level === undefined ? undefined : continueWith(memory, { _tag: 'Walk', destination: position(PositionAxis(x - dx * back.length + 0.5), PositionAxis(level), PositionAxis(z - dz * back.length + 0.5)) })
    }
    const selected = memory.selected?._tag === 'Inventory' ? observation.storage.inventory.slots[memory.selected.slotIndex]?.item : undefined
    // What fills the cell beside the head hides the one below it.
    const open = [y, y + 1, y + 2].findLast((cy) => cy === y || solid(x + dx, cy - 1, z + dz))!
    const step = solid(x + dx, open, z + dz) ? undefined : fillStep(observation, selected, blockPosition(BlockAxis(x + dx), BlockAxis(open), BlockAxis(z + dz)), true)
    return step?._tag === 'Act' ? continueWith(memory, step.intent) : undefined
  }
}

/** Another enderman near enough to join in while one is being fought. */
export const joinedBy = (memory: AutopilotMemory, observation: AutopilotObservation): Entity | undefined => {
  const quarry = memory.exploration?.quarry
  const near = [...observation.entities, ...(observation.distant?.entities ?? [])]
  if (quarry === undefined || !near.some((entity) => entity.id === quarry.id && ENDERMEN.includes(entity.kind))) return undefined
  return nearestThreat({ ...observation, entities: near.filter((entity) => entity.id !== quarry.id), distant: { blocks: [], entities: [] } }, ENDERMEN, COMPANY_DISTANCE)
}

/** Break the hunt off: the one hunted is neither gone back to nor looked for where it stood. */
export const leaveQuarry = (memory: AutopilotMemory): AutopilotMemory => {
  if (memory.exploration === undefined) return memory
  const { quarry: _quarry, ...exploration } = memory.exploration
  return { ...memory, exploration }
}

/** The way straight away from a threat as far as it is open and in sight, or undefined with a wall right there. */
const clearWay = (observation: AutopilotObservation, threat: Entity): AutopilotIntent | undefined => {
  const feet = observation.pose.feetPosition
  const dx = feet.x - threat.position.x, dz = feet.z - threat.position.z
  const length = Math.max(1, Math.hypot(dx, dz))
  let way: AutopilotIntent | undefined
  for (let step = 1; step <= CLEAR_STEPS; step += 1) {
    const x = Math.floor(feet.x + dx / length * step), z = Math.floor(feet.z + dz / length * step)
    if (observation.blocks.some(({ position: at }) => at.x === x && at.y === Math.floor(feet.y) + 1 && at.z === z)) break
    way = { _tag: 'Walk', destination: position(PositionAxis(x + 0.5), PositionAxis(feet.y), PositionAxis(z + 0.5)) }
  }
  return way
}

/**
 * Get away from the endermen and into a wall until they have calmed down. Where
 * there is no wall, keep walking away. One that has jumped out of sight is still
 * angry; where none has been near at all, rest out of the way of the other
 * attackers: behind blocks put up on the spot in range of one that shoots from
 * afar, and in the open otherwise.
 */
export const decideTakeCover = (): Chore => {
  const holeUp = decideHoleUp(NonNegativeTickCount(ANGER_TICKS))
  const flee = decideFlee(ENDERMEN, COMPANY_DISTANCE)
  const evade = decideFlee(NETHER_ATTACKERS)
  let wallIn = decideWallIn()
  let actions = 0
  let inside = false
  let doorway: BlockPosition | undefined
  let closed: SimulationTick | undefined
  let walled = false
  let met = false
  return (memory, observation, lastOutcome, sighted = observation) => {
    if (walled) return wallIn(memory, observation, lastOutcome, sighted)
    const away = inside || actions >= COVER_ACTIONS ? undefined : flee(memory, observation, lastOutcome, sighted)
    const barred = lastOutcome !== undefined && lastOutcome._tag !== 'Completed'
    const threat = nearestThreat(sighted, ENDERMEN, COMPANY_DISTANCE)
    const way = away?._tag !== 'Continue' || threat === undefined || barred ? undefined : clearWay(observation, threat)
    actions += 1
    met ||= threat !== undefined
    if (way !== undefined && nearestThreat(sighted, ENDERMEN, COVER_LEAD) !== undefined) return continueWith(memory, way)
    if (met) {
      const hole = holeUp(memory, observation, inside ? lastOutcome : undefined)
      inside ||= hole._tag === 'Continue'
      if (inside) {
        // Whoever shoots sees in where the wall was thinner than the hole is wide.
        if (hole._tag !== 'Continue') return hole
        if (hole.intent._tag === 'Place') doorway = hole.intent.target
        if (hole.intent._tag !== 'Wait') return hole
        closed ??= observation.tick
        if (sniperInRange(sighted) === undefined) return hole
        walled = true
        wallIn = decideWallIn({ doorway, until: SimulationTick(closed + ANGER_TICKS) })
        return wallIn(memory, observation, undefined, sighted)
      }
    }
    // Neither hidden nor well after all that: there may be time to eat or to strike back before it is tried again.
    if (away === undefined) return { _tag: 'GaveUp', memory, reason: 'SearchExhausted' }
    if (away._tag === 'Finished') {
      const wall = sniperInRange(sighted) === undefined ? undefined : wallIn(memory, observation, undefined, sighted)
      walled = wall?._tag === 'Continue'
      if (wall !== undefined && walled) return wall
      const evaded = evade(memory, observation, lastOutcome, sighted)
      return evaded._tag === 'Finished' ? mend(memory, observation, NonNegativeTickCount(REST_TICKS)) ?? { _tag: 'Finished', memory } : evaded
    }
    return way === undefined ? away : continueWith(memory, way)
  }
}
