import type { PlayerStorageSnapshotSchema } from '@nerima-games/mc-sim'
import type { GoalObservation, GoalSignal } from '../../src/domain/goal-catalog.js'

const itemSignals = {
  oak_log: 'logs', oak_planks: 'planks', crafting_table: 'craftingTable', stick: 'sticks',
  wooden_pickaxe: 'woodenPickaxe', cobblestone: 'cobblestone', stone_pickaxe: 'stonePickaxe',
  stone_sword: 'stoneSword', furnace: 'furnace', torch: 'torch', bed: 'bed',
} satisfies Readonly<Record<string, GoalSignal>>

export const inventoryGoals = (storage: typeof PlayerStorageSnapshotSchema.Type): GoalObservation => {
  const totals: Partial<Record<GoalSignal, number>> = {}
  for (const signal of Object.values(itemSignals)) totals[signal] = 0
  for (const slot of storage.inventory.slots) {
    if (slot === null || slot === undefined) continue
    const signal = Object.entries(itemSignals).find(([item]) => item === slot.item)?.[1]
    if (signal !== undefined) totals[signal] = (totals[signal] ?? 0) + slot.count
  }
  return totals
}
