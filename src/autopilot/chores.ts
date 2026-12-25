/**
 * Work that belongs to no goal stage: eating, laying in meat and getting away
 * from danger. Each is a pure decision in the shape of `decideAutopilot`, so the
 * exploring layer can search and retry for it too.
 */
import { BlockAxis, NonNegativeTickCount, PositionAxis, SimulationTick, StackCount, blockPosition, blockTypeOfId, position, type ItemType } from '@nerima-games/mc-kernel'
import { VANILLA_FUEL_RULES, VANILLA_SMELTING_RECIPES, craftGrid } from '@nerima-games/mc-sim'
import type { EntityKind } from '@nerima-games/mc-sim'
import { Array as Arr, Brand, Option, Result } from 'effect'
import { startAutopilot, type AutopilotDecision, type AutopilotMemory, type AutopilotObjective } from './decide.js'
import { HEADINGS, oppositeHeading, pickaxesWorn, stairStep, type Heading } from './dig.js'
import { ExplorationCount, ExplorationDistance, ExplorationKey, type AutopilotExploration } from './explore.js'
import type { AutopilotIntent, AutopilotOutcome } from './intent.js'
import type { AutopilotObservation } from './observation.js'

const RAW_MEATS = ['beef', 'porkchop', 'chicken', 'mutton'] as const
const COOKED_MEATS = ['cooked_beef', 'cooked_porkchop', 'cooked_chicken', 'cooked_mutton'] as const
const ANIMALS: ReadonlyArray<string> = ['cow', 'pig', 'chicken', 'sheep']
/** Cooked meat to have in hand before going underground. */
export const MEAT_STOCK = 8
/** Eating stops here; a fuller bar would waste the meat. */
export const FED_HUNGER = 18
const FLEE_DISTANCE = ExplorationDistance(8)
/** Walks away that gain less than this are misses, and so many of them in a row mean the way is barred. */
const FLEE_HEADWAY = 1
const FLEE_MISSES = 3
/** An attacker this near can be struck from where the player stands. */
const STRIKE_DISTANCE = ExplorationDistance(2.5)
const SWORDS = ['diamond_sword', 'iron_sword', 'stone_sword', 'wooden_sword'] as const
/** Wood for the fuel, sticks and tables of the tools made underground. */
const LOG_STOCK = 12
const TICKS_PER_SECOND = 20
const ARRIVED = 1
/** Enough to swim back across a lake a day's search has led over. */
const RETURN_WALKS = 16
/** Actions spent on getting away up a staircase; one already cut takes a single action a step. */
const RETREAT_ACTIONS = 12

const planksGrid = Result.getOrThrow(craftGrid(1, 1, ['oak_log']))
const tableGrid = Result.getOrThrow(craftGrid(2, 2, ['oak_planks', 'oak_planks', 'oak_planks', 'oak_planks']))
const sticksGrid = Result.getOrThrow(craftGrid(1, 2, ['oak_planks', 'oak_planks']))
const stonePickaxeGrid = Result.getOrThrow(craftGrid(3, 3, ['cobblestone', 'cobblestone', 'cobblestone', undefined, 'stick', undefined, undefined, 'stick', undefined]))
const furnaceGrid = Result.getOrThrow(craftGrid(3, 3, ['cobblestone', 'cobblestone', 'cobblestone', 'cobblestone', undefined, 'cobblestone', 'cobblestone', 'cobblestone', 'cobblestone']))

const burnSecs = (fuel: string) => Number(Option.getOrThrow(Arr.findFirst(VANILLA_FUEL_RULES, (rule) => rule.fuel === fuel)).burnTimeSecs)
const cookSecs = (input: string) => Number(Option.getOrThrow(Arr.findFirst(VANILLA_SMELTING_RECIPES, (recipe) => recipe.input === input)).cookTimeSecs)

type Entity = AutopilotObservation['entities'][number]

/** `sighted` still has the targets the exploring layer has given up on, which `observation` leaves out. */
export type Chore = (memory: AutopilotMemory, observation: AutopilotObservation, lastOutcome: AutopilotOutcome | undefined, sighted?: AutopilotObservation) => AutopilotDecision

const count = (observation: AutopilotObservation, item: ItemType): number => observation.storage.inventory.slots.reduce((sum, slot) => sum + (slot?.item === item ? slot.count : 0), 0)
export type MeatCount = number & Brand.Brand<'MeatCount'>
export const MeatCount: Brand.Constructor<MeatCount> = Brand.nominal<MeatCount>()
export const cookedMeat = (observation: AutopilotObservation): MeatCount => MeatCount(COOKED_MEATS.reduce((sum, item) => sum + count(observation, item), 0))

/** A new objective searches afresh: regions gone through for something else may hold what it wants. */
const nextExploration = (exploration: AutopilotExploration, sameObjective: boolean): AutopilotExploration => {
  const { last: _last, approach: _approach, stairs, lowest: _lowest, highest: _highest, tunnel, batch: _batch, ...learnt } = exploration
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
  const { stairs: _stairs, lowest: _lowest, highest: _highest, room: _room, ...exploration } = memory.exploration
  return { ...memory, exploration }
}

/**
 * An interruption is a detour: the element goes on under its own objective, with
 * the staircase it was using and the ground it had covered.
 */
export const resumeElement = (interrupted: AutopilotMemory, detour: AutopilotMemory): AutopilotMemory => {
  const held = interrupted.exploration
  if (held === undefined || detour.exploration === undefined) return { ...detour, objective: interrupted.objective }
  const { visited, stairs, lowest, tunnel } = held
  return { ...detour, objective: interrupted.objective, exploration: { ...detour.exploration, visited, ...(stairs === undefined ? {} : { stairs }), ...(lowest === undefined ? {} : { lowest }), ...(tunnel === undefined ? {} : { tunnel }) } }
}

/**
 * Take up what an interruption left half done: a load in the furnace, or poured
 * water still to be taken back. An action that failed did not begin its phase.
 */
export const resumePhases = (interrupted: AutopilotMemory, restarted: AutopilotMemory, failed: boolean): AutopilotMemory => {
  const { smeltPhase } = (failed ? interrupted.exploration?.last?.before : undefined) ?? interrupted
  const { pour, exploration } = interrupted
  const batch = exploration?.batch
  return {
    ...restarted,
    ...(smeltPhase === undefined ? {} : { smeltPhase }),
    ...(pour === undefined ? {} : { pour }),
    ...(batch === undefined || restarted.exploration === undefined ? {} : { exploration: { ...restarted.exploration, batch } }),
  }
}

/** Take the staircase on another way, away from where it had led. */
export const turnStairs = (memory: AutopilotMemory): AutopilotMemory => {
  const stairs = memory.exploration?.stairs
  if (memory.exploration === undefined || stairs === undefined) return memory
  return { ...memory, exploration: { ...memory.exploration, stairs: { ...stairs, heading: ((stairs.heading + 1) % HEADINGS.length) as Heading, refused: ExplorationCount(0) } } }
}

const continueWith = (memory: AutopilotMemory, intent: AutopilotIntent): AutopilotDecision => ({ _tag: 'Continue', memory, intent })

/** Select the item unless it is already in hand. */
const holding = (memory: AutopilotMemory, observation: AutopilotObservation, item: ItemType): AutopilotDecision | undefined => {
  const slots = observation.storage.inventory.slots
  const selected = memory.selected?._tag === 'Inventory' ? slots[memory.selected.slotIndex]?.item : undefined
  return selected === item ? undefined : continueWith(memory, { _tag: 'Select', location: { _tag: 'Inventory', slotIndex: slots.findIndex((slot) => slot?.item === item) } })
}

const nearestSeen = (observation: AutopilotObservation, type: string): AutopilotObservation['blocks'][number] | undefined => {
  const feet = observation.pose.feetPosition
  const away = ({ position: at }: AutopilotObservation['blocks'][number]) => Math.hypot(at.x + 0.5 - feet.x, at.z + 0.5 - feet.z)
  return observation.blocks.filter((block) => Result.getOrThrow(blockTypeOfId(block.block)) === type).sort((a, b) => away(a) - away(b))[0]
}

/** Put a held station down on a floor block next to the player that has nothing on it. */
const placeBeside = (memory: AutopilotMemory, observation: AutopilotObservation, item: ItemType): AutopilotDecision => {
  const feet = observation.pose.feetPosition
  const support = observation.blocks.find((block) => block.position.y === Math.floor(feet.y) - 1 && (block.position.x !== Math.floor(feet.x) || block.position.z !== Math.floor(feet.z))
    && !observation.blocks.some((other) => other.position.x === block.position.x && other.position.y === block.position.y + 1 && other.position.z === block.position.z))
  if (support === undefined) return { _tag: 'GaveUp', memory, reason: 'NoPlacementSpace' }
  return holding(memory, observation, item) ?? continueWith(memory, { _tag: 'Place', target: blockPosition(support.position.x, BlockAxis(support.position.y + 1), support.position.z) })
}

const breakLog = (memory: AutopilotMemory, observation: AutopilotObservation): AutopilotDecision => {
  const log = nearestSeen(observation, 'oak_log')
  return log === undefined ? { _tag: 'GaveUp', memory, reason: 'NoVisibleLog' } : continueWith(memory, { _tag: 'Break', target: log.position })
}

const logsToPlanks = (memory: AutopilotMemory, observation: AutopilotObservation): AutopilotDecision =>
  count(observation, 'oak_log') > 0 ? continueWith(memory, { _tag: 'Craft', grid: planksGrid }) : breakLog(memory, observation)

/** Gather what the way down uses up and does not offer: a table and wood. */
export const decidePack: Chore = (memory, observation) => {
  if (count(observation, 'crafting_table') === 0) return count(observation, 'oak_planks') >= 4 ? continueWith(memory, { _tag: 'Craft', grid: tableGrid }) : logsToPlanks(memory, observation)
  return count(observation, 'oak_log') >= LOG_STOCK ? { _tag: 'Finished', memory } : breakLog(memory, observation)
}

/** Fill the bucket, since there is no water where the lava is. */
export const decideFetchWater: Chore = (memory, observation) => {
  if (count(observation, 'water_bucket') > 0) return { _tag: 'Finished', memory }
  const water = nearestSeen(observation, 'water')
  if (water === undefined) return { _tag: 'GaveUp', memory, reason: 'NoVisibleFluid' }
  return holding(memory, observation, 'bucket') ?? continueWith(memory, { _tag: 'UseBlock', target: water.position })
}

/** Whether the pickaxes are nearly worn out while there is still what another one takes. */
export const wantsSparePickaxe = (observation: AutopilotObservation): boolean => {
  if (!pickaxesWorn(observation) || count(observation, 'cobblestone') < 3) return false
  const wood = count(observation, 'oak_planks') + count(observation, 'oak_log') * 4
  return wood >= (count(observation, 'stick') < 2 ? 2 : 0) + (count(observation, 'crafting_table') === 0 && nearestSeen(observation, 'crafting_table') === undefined ? 4 : 0)
}

/** Make another stone pickaxe on the spot. */
export const decideSparePickaxe: Chore = (memory, observation) => {
  if (!wantsSparePickaxe(observation)) return { _tag: 'Finished', memory }
  const planks = count(observation, 'oak_planks')
  if (count(observation, 'stick') < 2) return planks >= 2 ? continueWith(memory, { _tag: 'Craft', grid: sticksGrid }) : logsToPlanks(memory, observation)
  const table = nearestSeen(observation, 'crafting_table')
  if (table !== undefined) return continueWith(memory, { _tag: 'Craft', grid: stonePickaxeGrid, station: table.position })
  if (count(observation, 'crafting_table') > 0) return placeBeside(memory, observation, 'crafting_table')
  return planks >= 4 ? continueWith(memory, { _tag: 'Craft', grid: tableGrid }) : logsToPlanks(memory, observation)
}

/** Eat cooked meat until well fed. */
export const decideEat: Chore = (memory, observation) => {
  const meat = COOKED_MEATS.find((item) => count(observation, item) > 0)
  if (meat === undefined || observation.vitals.hungerPoints >= FED_HUNGER) return { _tag: 'Finished', memory }
  return holding(memory, observation, meat) ?? continueWith(memory, { _tag: 'UseItem' })
}

/**
 * Hunt until the meat in hand makes up the stock, then cook it one kind at a
 * time, a whole stack in one go.
 */
export const decideStockMeat: Chore = (memory, observation) => {
  const gaveUp = (reason: 'NoVisibleAnimal' | 'NoVisibleStone'): AutopilotDecision => ({ _tag: 'GaveUp', memory, reason })
  if (memory.smeltPhase === undefined && cookedMeat(observation) >= MEAT_STOCK) return { _tag: 'Finished', memory }
  const feet = observation.pose.feetPosition
  const held = RAW_MEATS.reduce((sum, item) => sum + count(observation, item), 0)
  if (memory.smeltPhase === undefined && cookedMeat(observation) + held < MEAT_STOCK) {
    const animal = observation.entities
      .filter((entity) => ANIMALS.includes(entity.kind))
      .sort((a, b) => Math.hypot(a.position.x - feet.x, a.position.z - feet.z) - Math.hypot(b.position.x - feet.x, b.position.z - feet.z))[0]
    if (animal === undefined) return gaveUp('NoVisibleAnimal')
    const weapon = (['iron_sword', 'stone_sword'] as const).find((item) => count(observation, item) > 0)
    return (weapon === undefined ? undefined : holding(memory, observation, weapon)) ?? continueWith(memory, { _tag: 'Attack', target: animal.id })
  }
  const furnace = nearestSeen(observation, 'furnace')
  if (furnace === undefined) {
    if (count(observation, 'furnace') === 0) {
      const table = nearestSeen(observation, 'crafting_table')
      return table !== undefined && count(observation, 'cobblestone') >= 8 ? continueWith(memory, { _tag: 'Craft', grid: furnaceGrid, station: table.position }) : gaveUp('NoVisibleStone')
    }
    return placeBeside(memory, observation, 'furnace')
  }
  const station = furnace.position
  const exploration = memory.exploration
  const batch = exploration?.batch
  if (memory.smeltPhase === undefined) {
    // Short of cooked meat yet not short of meat in all, so some of it is raw.
    const raw = RAW_MEATS.find((item) => count(observation, item) > 0)!
    const load = count(observation, raw)
    const next: AutopilotMemory = { ...memory, smeltPhase: 'fuel', ...(exploration === undefined ? {} : { exploration: { ...exploration, batch: ExplorationCount(load) } }) }
    return continueWith(next, { _tag: 'Smelt', station, operation: { _tag: 'InsertInput', item: raw, count: StackCount(load) } })
  }
  // Without the size of the load, cook for the largest one a stock can need.
  const secs = (batch ?? MEAT_STOCK) * cookSecs('beef')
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

/** The nearest of the kinds given that stands within a blow of the player, on about the same level. */
export const attackerInReach = (observation: AutopilotObservation, attackers: ReadonlyArray<EntityKind>): Entity | undefined => {
  const level = observation.entities.filter((entity) => Math.abs(entity.position.y - observation.pose.feetPosition.y) <= STRIKE_DISTANCE)
  return nearestThreat({ ...observation, entities: level, distant: { blocks: [], entities: [] } }, attackers, STRIKE_DISTANCE)
}

/** Strike the nearest attacker once, with the best sword in hand; whether to strike again is for the run to say. */
export const decideStrike = (attackers: ReadonlyArray<EntityKind>): Chore => {
  let struck = false
  return (memory, observation, lastOutcome) => {
    if (lastOutcome !== undefined && lastOutcome._tag !== 'Completed') return { _tag: 'GaveUp', memory, reason: 'SearchExhausted' }
    if (struck) return { _tag: 'Finished', memory }
    const attacker = attackerInReach(observation, attackers)
    if (attacker === undefined) return { _tag: 'Finished', memory }
    const sword = SWORDS.find((item) => count(observation, item) > 0)
    const select = sword === undefined ? undefined : holding(memory, observation, sword)
    if (select !== undefined) return select
    struck = true
    return continueWith(memory, { _tag: 'Attack', target: attacker.id })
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
 */
export const decideFlee = (threats: ReadonlyArray<EntityKind>): Chore => {
  let from: AutopilotObservation['pose']['feetPosition'] | undefined
  let misses = 0
  return (memory, observation, _lastOutcome, sighted = observation) => {
    const feet = sighted.pose.feetPosition
    const threat = nearestThreat(sighted, threats, FLEE_DISTANCE)
    if (threat === undefined) return { _tag: 'Finished', memory }
    misses = from !== undefined && Math.hypot(feet.x - from.x, feet.z - from.z) < FLEE_HEADWAY ? misses + 1 : 0
    if (misses >= FLEE_MISSES) return { _tag: 'GaveUp', memory, reason: 'SearchExhausted' }
    from = feet
    const dx = feet.x - threat.position.x, dz = feet.z - threat.position.z
    const length = Math.hypot(dx, dz) || 1
    return continueWith(memory, { _tag: 'Walk', destination: position(PositionAxis(feet.x + dx / length * FLEE_DISTANCE), PositionAxis(feet.y), PositionAxis(feet.z + dz / length * FLEE_DISTANCE)) })
  }
}
