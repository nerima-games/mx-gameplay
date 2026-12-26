import { BlockAxis, NonNegativeTickCount, StackCount, blockPosition, blockTypeOfId } from '@nerima-games/mc-kernel'
import { VANILLA_FUEL_RULES, VANILLA_SMELTING_RECIPES, craftGrid, type CraftGrid } from '@nerima-games/mc-sim'
import { Array as Arr, Option, Result } from 'effect'
import { decideGroupA, hunt } from './a.js'
import { cellBefore } from '../dig.js'
import type { AutopilotDecision, AutopilotMemory } from '../decide.js'
import { freeFloor } from '../free-floor.js'
import type { AutopilotObservation } from '../observation.js'
import { heldLog, LOG_TYPES, plankGrid } from '../logs.js'
import { NIGHT_START_FRACTION, DAWN_FRACTION, isNight } from '../../domain/day-night.js'
import { GoalStageId } from '../../domain/goal-catalog.js'
import { withinBlockReach } from '../../domain/interactions/block-reach.js'

const tableGrid = Result.getOrThrow(craftGrid(2, 2, ['oak_planks', 'oak_planks', 'oak_planks', 'oak_planks']))
const sticksGrid = Result.getOrThrow(craftGrid(1, 2, ['oak_planks', 'oak_planks']))
const torchGrid = Result.getOrThrow(craftGrid(1, 2, ['coal', 'stick']))
const bedGrid = Result.getOrThrow(craftGrid(3, 2, ['wool', 'wool', 'wool', 'oak_planks', 'oak_planks', 'oak_planks']))
const ironPickaxeGrid = Result.getOrThrow(craftGrid(3, 3, ['iron_ingot', 'iron_ingot', 'iron_ingot', undefined, 'stick', undefined, undefined, 'stick', undefined]))
const diamondPickaxeGrid = Result.getOrThrow(craftGrid(3, 3, ['diamond', 'diamond', 'diamond', undefined, 'stick', undefined, undefined, 'stick', undefined]))
const bucketGrid = Result.getOrThrow(craftGrid(3, 2, ['iron_ingot', undefined, 'iron_ingot', undefined, 'iron_ingot', undefined]))
const furnaceFuelSecs = (fuel: string) => Number(Option.getOrThrow(Arr.findFirst(VANILLA_FUEL_RULES, (rule) => rule.fuel === fuel)).burnTimeSecs)
const COAL_BURN_SECS = furnaceFuelSecs('coal')
const PLANKS_BURN_SECS = furnaceFuelSecs('oak_planks')
const IRON_COOK_SECS = Number(Option.getOrThrow(Arr.findFirst(VANILLA_SMELTING_RECIPES, (recipe) => recipe.input === 'raw_iron')).cookTimeSecs)
const TICKS_PER_SECOND = 20
const WAIT_CHUNK_TICKS = 200
/** Water poured and taken back within the same tick leaves flowing water that never drains, so let it spread first. */
const FLOW_SETTLE_TICKS = 20
/** Flowing water drains, and the player settles back onto the floor, within about 10 ticks of the source being taken back. */
const DRAIN_SETTLE_TICKS = 20
/** Water still in sight this long after the last pour is not draining. */
export const DRAIN_LIMIT_TICKS = 600
const DIAMONDS_FOR_PICKAXE = 3
const OBSIDIAN_GOAL = 10
const NEIGHBOURS = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const

const withoutSmeltPhase = (memory: AutopilotMemory): AutopilotMemory => {
  const copy: { -readonly [Key in keyof AutopilotMemory]: AutopilotMemory[Key] } = { ...memory }
  delete copy.smeltPhase
  return copy
}

type Block = AutopilotObservation['blocks'][number]

/** Group b, the first night: a torch, a bed from three sheep's wool, then sleep through to the first dawn. */
export const decideGroupB = (memory: AutopilotMemory, observation: AutopilotObservation, requireTorch = true): AutopilotDecision => {
  const count = (item: string) => observation.storage.inventory.slots.reduce((sum, slot) => sum + (slot?.item === item ? slot.count : 0), 0)
  const feet = observation.pose.feetPosition
  const end = memory.objective.end
  const blockType = (block: Block) => Result.getOrThrow(blockTypeOfId(block.block))
  const nearestOf = (types: ReadonlyArray<string>): Block | undefined => observation.blocks.filter((block) => types.some((type) => type === blockType(block))).sort((a, b) => distanceTo(a) - distanceTo(b))[0]
  const nearest = (type: string): Block | undefined => nearestOf([type])
  const distanceTo = (block: Block) => Math.hypot(block.position.x + 0.5 - feet.x, block.position.y + 0.5 - feet.y, block.position.z + 0.5 - feet.z)
  const prerequisite = (target: string, decide: typeof decideGroupB = decideGroupB): AutopilotDecision => {
    const decision = decide({ ...memory, objective: { ...memory.objective, end: GoalStageId(target) } }, observation)
    return { ...decision, memory: { ...decision.memory, objective: memory.objective } }
  }
  const continueWith = (intent: Extract<AutopilotDecision, { readonly _tag: 'Continue' }>['intent']): AutopilotDecision => ({ _tag: 'Continue', memory, intent })
  const slotOf = (item: string) => observation.storage.inventory.slots.findIndex((slot) => slot?.item === item)
  const selectedItem = memory.selected?._tag === 'Inventory' ? observation.storage.inventory.slots[memory.selected.slotIndex]?.item : undefined
  const holding = (item: string): AutopilotDecision | undefined => selectedItem === item ? undefined : continueWith({ _tag: 'Select', location: { _tag: 'Inventory', slotIndex: slotOf(item) } })
  const breakNearest = (type: string, reason: 'NoVisibleLog' | 'NoVisibleOre'): AutopilotDecision => {
    const target = nearest(type)
    return target === undefined ? { _tag: 'GaveUp', memory, reason } : continueWith({ _tag: 'Break', target: target.position })
  }
  const logsToPlanks = (): AutopilotDecision => {
    const log = heldLog(observation)
    if (log !== undefined) return continueWith({ _tag: 'Craft', grid: plankGrid(log) })
    const target = nearestOf(LOG_TYPES)
    return target === undefined ? { _tag: 'GaveUp', memory, reason: 'NoVisibleLog' } : continueWith({ _tag: 'Break', target: target.position })
  }
  /** Swing the strongest weapon held; compare by damage so equal-damage tools cannot trigger endless re-selection. */
  const attackNearest = (kind: string): AutopilotDecision => {
    const animal = observation.entities.filter((entity) => entity.kind === kind).sort((a, b) => Math.hypot(a.position.x - feet.x, a.position.z - feet.z) - Math.hypot(b.position.x - feet.x, b.position.z - feet.z))[0]
    return animal === undefined ? { _tag: 'GaveUp', memory, reason: 'NoVisibleAnimal' } : hunt(memory, observation, animal)
  }
  /** A cell on top of a visible floor block next to the player, where a held block can go. */
  const placement = (item: string): AutopilotDecision => {
    const selecting = holding(item)
    if (selecting !== undefined) return selecting
    const support = [...freeFloor(observation)].sort((a, b) => distanceTo(a) - distanceTo(b))[0]
    if (support === undefined) return { _tag: 'GaveUp', memory, reason: 'NoPlacementSpace' }
    return continueWith({ _tag: 'Place', target: blockPosition(support.position.x, BlockAxis(support.position.y + 1), support.position.z) })
  }

  /** Craft on a visible crafting table, placing or making one first. */
  const craftAtTable = (grid: CraftGrid): AutopilotDecision => {
    const table = nearest('crafting_table')
    if (table !== undefined) return continueWith({ _tag: 'Craft', grid, station: table.position })
    if (count('crafting_table') > 0) return placement('crafting_table')
    return count('oak_planks') >= 4 ? continueWith({ _tag: 'Craft', grid: tableGrid }) : logsToPlanks()
  }
  const sticksFor = (wanted: number): AutopilotDecision | undefined => count('stick') >= wanted ? undefined : count('oak_planks') >= 2 ? continueWith({ _tag: 'Craft', grid: sticksGrid }) : logsToPlanks()
  const mine = (types: ReadonlyArray<string>, tool: string): AutopilotDecision => {
    const target = nearestOf(types)
    return target === undefined ? { _tag: 'GaveUp', memory, reason: 'NoVisibleOre' } : holding(tool) ?? continueWith({ _tag: 'Break', target: target.position })
  }


  const bucketsHeld = () => count('bucket') + count('water_bucket') + count('lava_bucket')
  const ironToWork = (early: boolean) => {
    const needsPickaxe = !early && count('iron_pickaxe') === 0
    const needsBucket = (end === 'bucket' || end === 'obsidian') && bucketsHeld() === 0
    return { needsPickaxe, wanted: early ? 1 : (needsPickaxe ? 3 : 0) + (needsBucket ? 3 : 0) }
  }
  const furnaceOrStep = (): Block | AutopilotDecision => nearest('furnace') ?? (count('furnace') > 0 ? placement('furnace') : prerequisite('furnace', decideGroupA))
  /** Smelt the raw iron in one furnace load: input, fuel for the whole load, a wait as long as the load, then collect. */
  const smelt = (load: number, furnace: Block): AutopilotDecision => {
    const station = furnace.position
    const secs = load * IRON_COOK_SECS
    if (memory.smeltPhase === undefined) return { _tag: 'Continue', memory: { ...memory, smeltPhase: 'fuel' }, intent: { _tag: 'Smelt', station, operation: { _tag: 'InsertInput', item: 'raw_iron', count: StackCount(load) } } }
    if (memory.smeltPhase === 'fuel') {
      const coal = Math.floor(secs / COAL_BURN_SECS) + 1, planks = Math.floor(secs / PLANKS_BURN_SECS) + 1
      const fuel = count('coal') >= coal ? { item: 'coal', count: coal } as const : count('oak_planks') >= planks ? { item: 'oak_planks', count: planks } as const : undefined
      return fuel === undefined ? logsToPlanks() : { _tag: 'Continue', memory: { ...memory, smeltPhase: 'wait' }, intent: { _tag: 'Smelt', station, operation: { _tag: 'InsertFuel', item: fuel.item, count: StackCount(fuel.count) } } }
    }
    if (memory.smeltPhase === 'wait') return { _tag: 'Continue', memory: { ...memory, smeltPhase: 'collect' }, intent: { _tag: 'Wait', ticks: NonNegativeTickCount(Math.ceil(secs * TICKS_PER_SECOND) + 1) } }
    return { _tag: 'Continue', memory: withoutSmeltPhase(memory), intent: { _tag: 'Smelt', station, operation: { _tag: 'CollectOutput' } } }
  }
  const ironChain = (early: boolean): AutopilotDecision => {
    const { needsPickaxe, wanted } = ironToWork(early)
    const raw = count('raw_iron'), ingots = count('iron_ingot')
    if (raw + ingots < wanted && memory.smeltPhase === undefined) {
      if (count('stone_pickaxe') === 0 && count('iron_pickaxe') === 0) return prerequisite('stone-pickaxe', decideGroupA)
      return mine(['iron_ore', 'deepslate_iron_ore'], count('iron_pickaxe') > 0 ? 'iron_pickaxe' : 'stone_pickaxe')
    }
    if (ingots < wanted) {
      const furnace = furnaceOrStep()
      return 'position' in furnace ? smelt(memory.smeltPhase === undefined ? Math.min(raw, wanted - ingots) : wanted - ingots, furnace) : furnace
    }
    if (needsPickaxe) return sticksFor(2) ?? craftAtTable(ironPickaxeGrid)
    return craftAtTable(bucketGrid)
  }
  /**
   * A cell beside a visible lava source that is not a visible block, outside the player's own column; a hidden solid there would make the pour fail rather than do harm.
   * When exploring, only the cell the lava is seen through, which is sure to be open and can be walked up to. Otherwise only a cell within reach.
   */
  const pourCell = () => {
    const key = (x: number, y: number, z: number) => `${x},${y},${z}`
    const solid = new Set(observation.blocks.map((block) => key(block.position.x, block.position.y, block.position.z)))
    const cells = observation.blocks.filter((block) => blockType(block) === 'lava').flatMap((lava) => memory.exploration === undefined ? NEIGHBOURS.map(([dx, dz]) => blockPosition(BlockAxis(lava.position.x + dx), lava.position.y, BlockAxis(lava.position.z + dz))).filter((cell) => withinBlockReach(feet, cell)) : [cellBefore(feet, lava.position)])
      .filter((cell) => !solid.has(key(cell.x, cell.y, cell.z)) && (cell.x !== Math.floor(feet.x) || cell.z !== Math.floor(feet.z)))
    return cells.sort((a, b) => Math.hypot(a.x + 0.5 - feet.x, a.y + 0.5 - feet.y, a.z + 0.5 - feet.z) - Math.hypot(b.x + 0.5 - feet.x, b.y + 0.5 - feet.y, b.z + 0.5 - feet.z))[0]
  }
  /** Turn lava sources into obsidian with a water bucket, take the water back, and mine what formed. */
  const obsidianLoop = (): AutopilotDecision => {
    const pour = memory.pour
    if (count('water_bucket') === 0) {
      if (pour === undefined) {
        const source = nearest('water')
        return source === undefined ? { _tag: 'GaveUp', memory, reason: 'NoVisibleFluid' } : holding('bucket') ?? continueWith({ _tag: 'UseBlock', target: source.position })
      }
      const settled = Number(pour.tick) + FLOW_SETTLE_TICKS - Number(observation.tick)
      return settled > 0 ? continueWith({ _tag: 'Wait', ticks: NonNegativeTickCount(settled) }) : holding('bucket') ?? continueWith({ _tag: 'UseBlock', target: pour.cell })
    }
    const calm = pour === undefined ? 0 : Number(pour.tick) + FLOW_SETTLE_TICKS + DRAIN_SETTLE_TICKS - Number(observation.tick)
    if (calm > 0) return continueWith({ _tag: 'Wait', ticks: NonNegativeTickCount(calm) })
    const cell = pourCell()
    if (cell !== undefined) return holding('water_bucket') ?? { _tag: 'Continue', memory: { ...memory, pour: { cell, tick: observation.tick } }, intent: { _tag: 'UseBlock', target: cell } }
    const formed = nearest('obsidian')
    if (formed !== undefined) return holding('diamond_pickaxe') ?? continueWith({ _tag: 'Break', target: formed.position })
    const draining = pour !== undefined && nearest('water') !== undefined && Number(observation.tick) < Number(pour.tick) + DRAIN_LIMIT_TICKS
    return draining ? continueWith({ _tag: 'Wait', ticks: NonNegativeTickCount(FLOW_SETTLE_TICKS) }) : { _tag: 'GaveUp', memory, reason: 'NoVisibleFluid' }
  }
  const decideOre = (): AutopilotDecision => {
    if (end === 'iron-ore') return count('raw_iron') > 0 ? { _tag: 'Finished', memory } : ironChain(true)
    if (end === 'smelt-iron') return count('iron_ingot') > 0 ? { _tag: 'Finished', memory } : ironChain(true)
    if (end === 'iron-pickaxe') return count('iron_pickaxe') > 0 ? { _tag: 'Finished', memory } : ironChain(false)
    if (end === 'bucket') return count('bucket') > 0 ? { _tag: 'Finished', memory } : ironChain(false)
    if (end === 'diamonds' && count('diamond') >= DIAMONDS_FOR_PICKAXE) return { _tag: 'Finished', memory }
    if (end === 'diamond-pickaxe' && count('diamond_pickaxe') > 0) return { _tag: 'Finished', memory }
    if (end === 'obsidian' && count('obsidian') >= OBSIDIAN_GOAL) return { _tag: 'Finished', memory }
    if (count('iron_pickaxe') === 0 || (end === 'obsidian' && bucketsHeld() === 0)) return ironChain(false)
    if (count('diamond_pickaxe') === 0 && count('diamond') < DIAMONDS_FOR_PICKAXE) return mine(['diamond_ore', 'deepslate_diamond_ore'], 'iron_pickaxe')
    if (count('diamond_pickaxe') === 0) return sticksFor(2) ?? craftAtTable(diamondPickaxeGrid)
    return obsidianLoop()
  }

  if (end === 'torch') {
    if (count('torch') > 0) return { _tag: 'Finished', memory }
    if (count('coal') > 0 && count('stick') > 0) return continueWith({ _tag: 'Craft', grid: torchGrid })
    if (count('coal') === 0) {
      if (count('wooden_pickaxe') === 0) return prerequisite('wooden-pickaxe', decideGroupA)
      // Down a staircase the pickaxe in hand is the digging's choice until there is coal to cut.
      return memory.exploration === undefined ? holding('wooden_pickaxe') ?? breakNearest('coal_ore', 'NoVisibleOre') : mine(['coal_ore'], 'wooden_pickaxe')
    }
    if (count('oak_planks') >= 2) return continueWith({ _tag: 'Craft', grid: sticksGrid })
    return logsToPlanks()
  }

  if (end === 'shelter-or-bed') {
    if (count('bed') > 0 || nearest('bed') !== undefined) return { _tag: 'Finished', memory }
    if (requireTorch && count('torch') === 0) return prerequisite('torch')
    if (count('wool') < 3) return attackNearest('sheep')
    if (count('oak_planks') < 3) return logsToPlanks()
    return craftAtTable(bedGrid)
  }

  const ticks = observation.time.ticks, dayLength = observation.time.dayLengthTicks
  if (end === 'morning') {
    const night = Result.getOrThrow(isNight(ticks / dayLength))
    if (night && memory.nightSeen !== true) return decideGroupB({ ...memory, nightSeen: true }, observation)
    // Sleeping rewinds the clock to dawn, so the tick count alone cannot tell that the night has passed.
    if (!night && (memory.nightSeen === true || ticks >= Math.round((1 + DAWN_FRACTION) * dayLength))) return { _tag: 'Finished', memory }
    const bed = nearest('bed')
    if (bed === undefined) return count('bed') === 0 ? prerequisite('shelter-or-bed') : placement('bed')
    if (night) return continueWith({ _tag: 'UseBlock', target: bed.position })
    return continueWith({ _tag: 'Wait', ticks: NonNegativeTickCount(Math.min(WAIT_CHUNK_TICKS, Math.max(1, Math.round(NIGHT_START_FRACTION * dayLength - ticks) + 1))) })
  }

  return decideOre()
}

export const decideBed = (memory: AutopilotMemory, observation: AutopilotObservation): AutopilotDecision => decideGroupB(memory, observation, false)
