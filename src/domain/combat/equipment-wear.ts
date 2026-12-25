import { Result } from 'effect'
import { damageAt, type PlayerStorage } from '@nerima-games/mc-sim'
import { durabilityWearWithEnchantments, enchantmentLevel, type EnchantmentSource } from '../enchantment.js'
import { drawRolls, type FrameRollFailure } from '../frame-rolls.js'

export type EquipmentWearOutcome = Readonly<{ storage: PlayerStorage; seed: number }>

/** Wears one equipped item, drawing one roll per wear point only when it has Unbreaking. */
export const damageEquipmentWithUnbreaking = (
  storage: PlayerStorage,
  slot: keyof PlayerStorage['equipment']['slots'],
  requestedWear: number,
  seed: number,
  itemKind: 'tool' | 'armor',
): Result.Result<EquipmentWearOutcome, FrameRollFailure> => Result.gen(function* () {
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

/** Wears the given armour slots in order and returns the seed left after their Unbreaking rolls. */
export const damageArmorWithUnbreaking = (
  storage: PlayerStorage,
  slots: ReadonlyArray<'head' | 'chest' | 'legs' | 'feet'>,
  requestedWear: number,
  seed: number,
): Result.Result<EquipmentWearOutcome, FrameRollFailure> => Result.gen(function* () {
  let nextStorage = storage
  let nextSeed = seed
  for (const slot of slots) {
    const result = yield* damageEquipmentWithUnbreaking(nextStorage, slot, requestedWear, nextSeed, 'armor')
    nextStorage = result.storage
    nextSeed = result.seed
  }
  return { storage: nextStorage, seed: nextSeed }
})
