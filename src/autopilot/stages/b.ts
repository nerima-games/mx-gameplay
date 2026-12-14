import { BlockAxis, NonNegativeTickCount, blockPosition, blockTypeOfId } from '@nerima-games/mc-kernel'
import { craftGrid } from '@nerima-games/mc-sim'
import { Result } from 'effect'
import { decideGroupA } from './a.js'
import type { AutopilotDecision, AutopilotMemory } from '../decide.js'
import type { AutopilotObservation } from '../observation.js'
import { NIGHT_START_FRACTION, NIGHT_END_FRACTION, isNight } from '../../domain/day-night.js'
import { GoalStageId } from '../../domain/goal-catalog.js'
import { meleeDamageForItem } from '../../domain/interactions/melee-attack.js'

const planksGrid = Result.getOrThrow(craftGrid(1, 1, ['oak_log']))
const tableGrid = Result.getOrThrow(craftGrid(2, 2, ['oak_planks', 'oak_planks', 'oak_planks', 'oak_planks']))
const sticksGrid = Result.getOrThrow(craftGrid(1, 2, ['oak_planks', 'oak_planks']))
const torchGrid = Result.getOrThrow(craftGrid(1, 2, ['coal', 'stick']))
const bedGrid = Result.getOrThrow(craftGrid(3, 2, ['wool', 'wool', 'wool', 'oak_planks', 'oak_planks', 'oak_planks']))
const WAIT_CHUNK_TICKS = 200

type Block = AutopilotObservation['blocks'][number]

/** Group b, the first night: a torch, a bed from three sheep's wool, then sleep through to the first dawn. */
export const decideGroupB = (memory: AutopilotMemory, observation: AutopilotObservation): AutopilotDecision => {
  const count = (item: string) => observation.storage.inventory.slots.reduce((sum, slot) => sum + (slot?.item === item ? slot.count : 0), 0)
  const feet = observation.pose.feetPosition
  const blockType = (block: Block) => Result.getOrUndefined(blockTypeOfId(block.block))
  const nearest = (type: string): Block | undefined => observation.blocks.filter((block) => blockType(block) === type).sort((a, b) => distanceTo(a) - distanceTo(b))[0]
  const distanceTo = (block: Block) => Math.hypot(block.position.x + 0.5 - feet.x, block.position.y + 0.5 - feet.y, block.position.z + 0.5 - feet.z)
  const prerequisite = (end: string): AutopilotDecision => {
    const decision = decideGroupB({ ...memory, objective: { ...memory.objective, end: GoalStageId(end) } }, observation)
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
  const logsToPlanks = (): AutopilotDecision => count('oak_log') > 0 ? continueWith({ _tag: 'Craft', grid: planksGrid }) : breakNearest('oak_log', 'NoVisibleLog')
  /** Swing the strongest weapon held; compare by damage so equal-damage tools cannot trigger endless re-selection. */
  const attackNearest = (kind: string): AutopilotDecision => {
    const animal = observation.entities.filter((entity) => entity.kind === kind).sort((a, b) => Math.hypot(a.position.x - feet.x, a.position.z - feet.z) - Math.hypot(b.position.x - feet.x, b.position.z - feet.z))[0]
    if (animal === undefined) return { _tag: 'GaveUp', memory, reason: 'NoVisibleAnimal' }
    let best = -1, bestDamage = selectedItem === undefined ? 1 : Result.getOrThrow(meleeDamageForItem(selectedItem))
    for (const [index, slot] of observation.storage.inventory.slots.entries()) {
      const damage = slot === undefined || slot === null ? 0 : Result.getOrThrow(meleeDamageForItem(slot.item))
      if (damage > bestDamage) { best = index; bestDamage = damage }
    }
    return best >= 0 ? continueWith({ _tag: 'Select', location: { _tag: 'Inventory', slotIndex: best } }) : continueWith({ _tag: 'Attack', target: animal.id })
  }
  /** A cell on top of a visible floor block next to the player, where a held block can go. */
  const placement = (item: string): AutopilotDecision => {
    const selecting = holding(item)
    if (selecting !== undefined) return selecting
    const support = observation.blocks.find((block) => block.position.y === Math.floor(feet.y) - 1 && (block.position.x !== Math.floor(feet.x) || block.position.z !== Math.floor(feet.z)) && !observation.blocks.some((other) => other.position.x === block.position.x && other.position.y === block.position.y + 1 && other.position.z === block.position.z))
    if (support === undefined) return { _tag: 'GaveUp', memory, reason: 'NoPlacementSpace' }
    return continueWith({ _tag: 'Place', target: blockPosition(support.position.x, BlockAxis(support.position.y + 1), support.position.z) })
  }

  if (memory.objective.end === 'torch') {
    if (count('torch') > 0) return { _tag: 'Finished', memory }
    if (count('coal') > 0 && count('stick') > 0) return continueWith({ _tag: 'Craft', grid: torchGrid })
    if (count('coal') === 0) {
      if (count('wooden_pickaxe') === 0) {
        const decision = decideGroupA({ ...memory, objective: { ...memory.objective, end: GoalStageId('wooden-pickaxe') } }, observation)
        return { ...decision, memory: { ...decision.memory, objective: memory.objective } }
      }
      return holding('wooden_pickaxe') ?? breakNearest('coal_ore', 'NoVisibleOre')
    }
    if (count('oak_planks') >= 2) return continueWith({ _tag: 'Craft', grid: sticksGrid })
    return logsToPlanks()
  }

  if (memory.objective.end === 'shelter-or-bed') {
    if (count('bed') > 0 || nearest('bed') !== undefined) return { _tag: 'Finished', memory }
    if (count('torch') === 0) return prerequisite('torch')
    if (count('wool') < 3) return attackNearest('sheep')
    const table = nearest('crafting_table')
    if (count('oak_planks') < 3) return logsToPlanks()
    if (table === undefined) {
      if (count('crafting_table') > 0) return placement('crafting_table')
      return count('oak_planks') >= 4 ? continueWith({ _tag: 'Craft', grid: tableGrid }) : logsToPlanks()
    }
    return continueWith({ _tag: 'Craft', grid: bedGrid, station: table.position })
  }

  const ticks = observation.time.ticks, dayLength = observation.time.dayLengthTicks
  if (ticks >= Math.round(NIGHT_END_FRACTION * dayLength)) return { _tag: 'Finished', memory }
  const bed = nearest('bed')
  if (bed === undefined) return count('bed') === 0 ? prerequisite('shelter-or-bed') : placement('bed')
  if (Result.getOrThrow(isNight(ticks / dayLength))) return continueWith({ _tag: 'UseBlock', target: bed.position })
  return continueWith({ _tag: 'Wait', ticks: NonNegativeTickCount(Math.min(WAIT_CHUNK_TICKS, Math.max(1, Math.round(NIGHT_START_FRACTION * dayLength - ticks)))) })
}
