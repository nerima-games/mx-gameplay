import { Result } from 'effect'
import type { ItemDamage } from '@nerima-games/mc-kernel'
import { damageAt, type PlayerStorage } from '@nerima-games/mc-sim'
import { durabilityWearWithEnchantments, enchantmentLevel, type EnchantmentSource } from '../enchantment.js'
import { drawRolls, type FrameRollFailure, type RollBatch } from '../frame-rolls.js'
import type { ArmorHitResolution } from './armor.js'

/** What the player holds and wears, and the seed for the next roll. */
export type EquipmentWear = Readonly<{ storage: PlayerStorage }> & Pick<RollBatch, 'seed'>

type WornSlot = keyof PlayerStorage['equipment']['slots']

const wearSlot = (
  { storage, seed }: EquipmentWear,
  slot: WornSlot,
  requestedWear: number,
  itemKind: 'tool' | 'armor',
): Result.Result<EquipmentWear, FrameRollFailure> => Result.gen(function* () {
  const equipped = storage.equipment.slots[slot]
  // Thorns snapshots the triggering piece before ordinary armor wear can break it.
  if (equipped === null) return { storage, seed }
  const enchantments: EnchantmentSource = equipped.components?.enchantments ?? {}
  const unbreaking = enchantmentLevel(enchantments, 'unbreaking')
  const rolls = unbreaking > 0 ? yield* drawRolls(seed, requestedWear) : undefined
  const wear = durabilityWearWithEnchantments(
    requestedWear,
    enchantments,
    rolls?.rolls ?? [],
    itemKind,
  )
  return {
    storage: wear === 0
      ? storage
      : damageAt(storage, { _tag: 'Equipment', slot }, wear).storage,
    seed: rolls?.seed ?? seed,
  }
})

/** Wears one equipped item, drawing one roll per wear point only when it has Unbreaking. */
export const damageEquipmentWithUnbreaking = (
  current: EquipmentWear,
  slot: WornSlot,
  requestedWear: ItemDamage,
  itemKind: 'tool' | 'armor',
): Result.Result<EquipmentWear, FrameRollFailure> => wearSlot(current, slot, requestedWear, itemKind)

/** Wears every armour piece the hit struck, in order, and returns the seed left after their Unbreaking rolls. */
export const damageArmorWithUnbreaking = (
  current: EquipmentWear,
  hit: ArmorHitResolution,
): Result.Result<EquipmentWear, FrameRollFailure> => Result.gen(function* () {
  let worn = current
  for (const slot of hit.wornSlots) worn = yield* wearSlot(worn, slot, hit.durabilityWear, 'armor')
  return worn
})
