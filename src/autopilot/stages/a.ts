import { BlockAxis, NonNegativeTickCount, PositionAxis, StackCount, blockPosition, blockTypeOfId, position, type Position } from '@nerima-games/mc-kernel'
import { craftGrid, type StorageLocation } from '@nerima-games/mc-sim'
import { Result } from 'effect'
import type { AutopilotDecision, AutopilotMemory } from '../decide.js'
import { freeFloor } from '../free-floor.js'
import type { AutopilotObservation } from '../observation.js'
import { heldLog, isLog, logCount, plankGrid } from '../logs.js'
import { DROPPED_ITEM_PICKUP_RADIUS } from '../../domain/entities/dropped-item.js'
import { GoalStageId } from '../../domain/goal-catalog.js'
import { meleeDamageForItem } from '../../domain/interactions/melee-attack.js'

const APPROACH_STANDOFF = 0.75

const tableGrid = Result.getOrThrow(craftGrid(2, 2, ['oak_planks', 'oak_planks', 'oak_planks', 'oak_planks']))
const sticksGrid = Result.getOrThrow(craftGrid(1, 2, ['oak_planks', 'oak_planks']))
const pickaxeGrid = Result.getOrThrow(craftGrid(3, 3, ['oak_planks', 'oak_planks', 'oak_planks', undefined, 'stick', undefined, undefined, 'stick', undefined]))
const stonePickaxeGrid = Result.getOrThrow(craftGrid(3, 3, ['cobblestone', 'cobblestone', 'cobblestone', undefined, 'stick', undefined, undefined, 'stick', undefined]))
const stoneSwordGrid = Result.getOrThrow(craftGrid(1, 3, ['cobblestone', 'cobblestone', 'stick']))
const furnaceGrid = Result.getOrThrow(craftGrid(3, 3, ['cobblestone', 'cobblestone', 'cobblestone', 'cobblestone', undefined, 'cobblestone', 'cobblestone', 'cobblestone', 'cobblestone']))

/** Something to strike with in place of a slot that is empty by now, which no blow can be struck from. */
export const refilledHand = (memory: AutopilotMemory, observation: AutopilotObservation): StorageLocation | undefined => {
  const slots = observation.storage.inventory.slots
  if (memory.selected?._tag !== 'Inventory' || slots[memory.selected.slotIndex] !== undefined) return undefined
  const slotIndex = slots.findIndex((slot) => slot !== undefined)
  return slotIndex < 0 ? undefined : { _tag: 'Inventory', slotIndex }
}

/** The slot of the strongest weapon that out-damages the one in hand, if any; equal damage never triggers a swap, so no two tools can be selected in turn forever. A hand that is empty by now takes whatever there is. */
export const betterWeapon = (memory: AutopilotMemory, observation: AutopilotObservation): StorageLocation | undefined => {
  const slots = observation.storage.inventory.slots
  const selected = memory.selected
  const held = selected?._tag === 'Inventory' ? slots[selected.slotIndex]?.item : undefined
  let best: StorageLocation | undefined, bestDamage = held === undefined ? 1 : Result.getOrThrow(meleeDamageForItem(held))
  for (const [index, slot] of slots.entries()) {
    const damage = slot === undefined ? 0 : Result.getOrThrow(meleeDamageForItem(slot.item))
    if (damage > bestDamage) { best = { _tag: 'Inventory', slotIndex: index }; bestDamage = damage }
  }
  return best ?? refilledHand(memory, observation)
}

type Seen = AutopilotObservation['entities'][number]

/** Where to stand to strike a mob, on the side of it that faces `side` and at that height. */
export const standBeside = (mob: Seen, side: Position): Position => {
  const dx = side.x - mob.position.x, dz = side.z - mob.position.z
  const kept = APPROACH_STANDOFF / Math.max(Math.hypot(dx, dz), Number.EPSILON)
  return position(PositionAxis(mob.position.x + dx * kept), side.y, PositionAxis(mob.position.z + dz * kept))
}

/** Strike an animal with the best weapon held, following it once blows have knocked it too far off to pick up what it drops. The exploring layer walks up to animals itself. */
export const hunt = (memory: AutopilotMemory, observation: AutopilotObservation, animal: Seen): AutopilotDecision => {
  const feet = observation.pose.feetPosition
  if (memory.exploration === undefined && Math.hypot(animal.position.x - feet.x, animal.position.z - feet.z) > DROPPED_ITEM_PICKUP_RADIUS) {
    return { _tag: 'Continue', memory, intent: { _tag: 'Walk', destination: standBeside(animal, feet) } }
  }
  const weapon = betterWeapon(memory, observation)
  return { _tag: 'Continue', memory, intent: weapon === undefined ? { _tag: 'Attack', target: animal.id } : { _tag: 'Select', location: weapon } }
}

export const decideGroupA = (memory: AutopilotMemory, observation: AutopilotObservation): AutopilotDecision => {
  const count = (item: string) => observation.storage.inventory.slots.reduce((sum, slot) => sum + (slot?.item === item ? slot.count : 0), 0)
  const log = heldLog(observation)
  const feet = observation.pose.feetPosition
  if (memory.objective.end === 'eat-meat') {
    if (memory.eating !== undefined) return count(memory.eating.item) < memory.eating.count ? { _tag: 'Finished', memory } : { _tag: 'GaveUp', memory, reason: 'UnsupportedObjective' }
    const cooked = (['cooked_beef', 'cooked_porkchop', 'cooked_chicken', 'cooked_mutton'] as const).find((item) => count(item) > 0)
    if (cooked === undefined) {
      const prerequisite = decideGroupA({ ...memory, objective: { ...memory.objective, end: GoalStageId('cook-meat') } }, observation)
      return { ...prerequisite, memory: { ...prerequisite.memory, objective: memory.objective } }
    }
    if (observation.vitals.hungerPoints >= observation.vitals.maxHungerPoints) {
      const x = Math.floor(feet.x), y = Math.floor(feet.y), z = Math.floor(feet.z)
      const floor = observation.blocks.find((block) => block.position.y === y - 1 && Math.abs(block.position.x - x) + Math.abs(block.position.z - z) === 1 && !observation.blocks.some((other) => other.position.x === block.position.x && other.position.z === block.position.z && (other.position.y === y || other.position.y === y + 1)))
      if (floor === undefined) return { _tag: 'GaveUp', memory, reason: 'NoWalkableFloor' }
      return { _tag: 'Continue', memory, intent: { _tag: 'Walk', destination: position(PositionAxis(floor.position.x + 0.5), PositionAxis(feet.y), PositionAxis(floor.position.z + 0.5)) } }
    }
    const selected = memory.selected
    if (selected?._tag !== 'Inventory' || observation.storage.inventory.slots[selected.slotIndex]?.item !== cooked) {
      const slotIndex = observation.storage.inventory.slots.findIndex((slot) => slot?.item === cooked)
      return { _tag: 'Continue', memory, intent: { _tag: 'Select', location: { _tag: 'Inventory', slotIndex } } }
    }
    return { _tag: 'Continue', memory: { ...memory, eating: { item: cooked, count: StackCount(count(cooked)) } }, intent: { _tag: 'UseItem' } }
  }
  if (memory.objective.end === 'cook-meat') {
    if (['cooked_beef', 'cooked_porkchop', 'cooked_chicken', 'cooked_mutton'].some((item) => count(item) > 0)) return { _tag: 'Finished', memory }
    const furnace = observation.blocks.find((block) => Result.getOrUndefined(blockTypeOfId(block.block)) === 'furnace')
    if (furnace === undefined) {
      if (count('furnace') === 0) {
        const prerequisite = decideGroupA({ ...memory, objective: { ...memory.objective, end: GoalStageId('furnace') } }, observation)
        return { ...prerequisite, memory: { ...prerequisite.memory, objective: memory.objective } }
      }
      const selected = memory.selected
      if (selected?._tag !== 'Inventory' || observation.storage.inventory.slots[selected.slotIndex]?.item !== 'furnace') {
        const slotIndex = observation.storage.inventory.slots.findIndex((slot) => slot?.item === 'furnace')
        return { _tag: 'Continue', memory, intent: { _tag: 'Select', location: { _tag: 'Inventory', slotIndex } } }
      }
      const support = freeFloor(observation)[0]
      if (support === undefined) return { _tag: 'GaveUp', memory, reason: 'NoPlacementSpace' }
      return { _tag: 'Continue', memory, intent: { _tag: 'Place', target: blockPosition(support.position.x, BlockAxis(support.position.y + 1), support.position.z) } }
    }
    if (memory.smeltPhase === 'fuel') {
      const fuel = (['coal', 'charcoal', 'oak_planks', 'oak_log', 'spruce_log', 'jungle_log', 'acacia_log'] as const).find((item) => count(item) > 0)
      if (fuel === undefined) return { _tag: 'GaveUp', memory, reason: 'NoFuel' }
      return { _tag: 'Continue', memory: { ...memory, smeltPhase: 'wait' }, intent: { _tag: 'Smelt', station: furnace.position, operation: { _tag: 'InsertFuel', item: fuel, count: StackCount(1) } } }
    }
    if (memory.smeltPhase === 'wait') return { _tag: 'Continue', memory: { ...memory, smeltPhase: 'collect' }, intent: { _tag: 'Wait', ticks: NonNegativeTickCount(201) } }
    if (memory.smeltPhase === 'collect') return { _tag: 'Continue', memory, intent: { _tag: 'Smelt', station: furnace.position, operation: { _tag: 'CollectOutput' } } }
    const raw = (['beef', 'porkchop', 'chicken', 'mutton'] as const).find((item) => count(item) > 0)
    if (raw === undefined) {
      const animal = observation.entities.find((entity) => ['cow', 'pig', 'chicken', 'sheep'].includes(entity.kind))
      return animal === undefined ? { _tag: 'GaveUp', memory, reason: 'NoVisibleAnimal' } : hunt(memory, observation, animal)
    }
    return { _tag: 'Continue', memory: { ...memory, smeltPhase: 'fuel' }, intent: { _tag: 'Smelt', station: furnace.position, operation: { _tag: 'InsertInput', item: raw, count: StackCount(1) } } }
  }
  if (memory.objective.end === 'animal' || memory.objective.end === 'raw-meat') {
    if (memory.objective.end === 'raw-meat' && ['beef', 'porkchop', 'chicken', 'mutton'].some((item) => count(item) > 0)) return { _tag: 'Finished', memory }
    const animal = observation.entities.find((entity) => ['cow', 'pig', 'chicken', 'sheep'].includes(entity.kind))
    if (animal === undefined) return { _tag: 'GaveUp', memory, reason: 'NoVisibleAnimal' }
    if (memory.objective.end === 'animal') return { _tag: 'Finished', memory }
    return hunt(memory, observation, animal)
  }
  const wantsStone = ['cobblestone', 'stone-pickaxe', 'stone-sword', 'furnace'].includes(memory.objective.end)
  const wantsPickaxe = memory.objective.end === 'wooden-pickaxe' || wantsStone
  const targets: Readonly<Record<string, string>> = { 'stone-pickaxe': 'stone_pickaxe', 'stone-sword': 'stone_sword', furnace: 'furnace' }
  const targetItem = targets[memory.objective.end]
  if (memory.objective.end === 'cobblestone' && count('cobblestone') >= 3) return { _tag: 'Finished', memory }
  if (targetItem !== undefined && count(targetItem) > 0) return { _tag: 'Finished', memory }
  if (wantsStone && count('wooden_pickaxe') > 0) {
    const table = observation.blocks.find((block) => Result.getOrUndefined(blockTypeOfId(block.block)) === 'crafting_table')
    if (table !== undefined && targetItem !== undefined) {
      const needsPickaxe = count('stone_pickaxe') === 0
      const needsSword = !needsPickaxe && count('stone_sword') === 0
      const cobblestoneNeeded = needsPickaxe ? 3 : needsSword ? 2 : 8
      const sticksNeeded = needsPickaxe ? 2 : needsSword ? 1 : 0
      if (count('stick') < sticksNeeded && count('oak_planks') >= 2) return { _tag: 'Continue', memory, intent: { _tag: 'Craft', grid: sticksGrid } }
      if (count('stick') < sticksNeeded && log !== undefined) return { _tag: 'Continue', memory, intent: { _tag: 'Craft', grid: plankGrid(log) } }
      if (count('stick') >= sticksNeeded && count('cobblestone') >= cobblestoneNeeded) return { _tag: 'Continue', memory, intent: { _tag: 'Craft', grid: needsPickaxe ? stonePickaxeGrid : needsSword ? stoneSwordGrid : furnaceGrid, station: table.position } }
    }
    const selected = memory.selected
    if (selected?._tag !== 'Inventory' || observation.storage.inventory.slots[selected.slotIndex]?.item !== 'wooden_pickaxe') {
      const slotIndex = observation.storage.inventory.slots.findIndex((slot) => slot?.item === 'wooden_pickaxe')
      return { _tag: 'Continue', memory, intent: { _tag: 'Select', location: { _tag: 'Inventory', slotIndex } } }
    }
    const stone = observation.blocks.filter((block) => Result.getOrUndefined(blockTypeOfId(block.block)) === 'stone' && block.position.y >= Math.floor(feet.y)).sort((a, b) => Math.hypot(a.position.x + 0.5 - feet.x, a.position.y + 0.5 - feet.y, a.position.z + 0.5 - feet.z) - Math.hypot(b.position.x + 0.5 - feet.x, b.position.y + 0.5 - feet.y, b.position.z + 0.5 - feet.z))[0]
    if (stone === undefined) return { _tag: 'GaveUp', memory, reason: 'NoVisibleStone' }
    return { _tag: 'Continue', memory, intent: { _tag: 'Break', target: stone.position } }
  }
  if (wantsPickaxe && count('wooden_pickaxe') > 0) return { _tag: 'Finished', memory }
  if (!wantsPickaxe && count('crafting_table') > 0) return { _tag: 'Finished', memory }
  const table = observation.blocks.find((block) => Result.getOrUndefined(blockTypeOfId(block.block)) === 'crafting_table')
  if (wantsPickaxe && table !== undefined) {
    if (count('stick') >= 2 && count('oak_planks') >= 3) return { _tag: 'Continue', memory, intent: { _tag: 'Craft', grid: pickaxeGrid, station: table.position } }
    if (count('stick') < 2 && count('oak_planks') >= 2) return { _tag: 'Continue', memory, intent: { _tag: 'Craft', grid: sticksGrid } }
    if (log !== undefined) return { _tag: 'Continue', memory, intent: { _tag: 'Craft', grid: plankGrid(log) } }
  }
  if (wantsPickaxe && table === undefined && count('crafting_table') > 0) {
    const selected = memory.selected
    if (selected?._tag !== 'Inventory' || observation.storage.inventory.slots[selected.slotIndex]?.item !== 'crafting_table') {
      const slotIndex = observation.storage.inventory.slots.findIndex((slot) => slot?.item === 'crafting_table')
      return { _tag: 'Continue', memory, intent: { _tag: 'Select', location: { _tag: 'Inventory', slotIndex } } }
    }
    const support = freeFloor(observation)[0]
    if (support === undefined) return { _tag: 'GaveUp', memory, reason: 'NoPlacementSpace' }
    return { _tag: 'Continue', memory, intent: { _tag: 'Place', target: blockPosition(support.position.x, BlockAxis(support.position.y + 1), support.position.z) } }
  }
  if (table === undefined && count('crafting_table') === 0 && count('oak_planks') >= 4) return { _tag: 'Continue', memory, intent: { _tag: 'Craft', grid: tableGrid } }
  if (logCount(observation) >= (table === undefined ? 3 : 1) && log !== undefined) return { _tag: 'Continue', memory, intent: { _tag: 'Craft', grid: plankGrid(log) } }
  const visibleLog = observation.blocks.filter((block) => isLog(Result.getOrUndefined(blockTypeOfId(block.block)))).sort((a, b) => Math.hypot(a.position.x + 0.5 - feet.x, a.position.y + 0.5 - feet.y, a.position.z + 0.5 - feet.z) - Math.hypot(b.position.x + 0.5 - feet.x, b.position.y + 0.5 - feet.y, b.position.z + 0.5 - feet.z))[0]
  if (visibleLog === undefined) return { _tag: 'GaveUp', memory, reason: 'NoVisibleLog' }
  return { _tag: 'Continue', memory, intent: { _tag: 'Break', target: visibleLog.position } }
}
