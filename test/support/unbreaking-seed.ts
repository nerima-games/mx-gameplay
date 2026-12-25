import { Result } from 'effect'
import { drawRolls } from '../../src/domain/frame-rolls.js'

/** Vanilla armour ignores Unbreaking for 60% of wear, then wears with probability 1 / (level + 1). */
export const unbreakingArmorSeed = (level: number, spared: boolean): number => {
  const spareChance = 0.4 * level / (level + 1)
  let seed = 1
  for (let attempt = 0; attempt < 1_000; attempt += 1) {
    const batch = Result.getOrThrow(drawRolls(seed, 1))
    if ((batch.rolls[0]! < spareChance) === spared) return seed
    seed = batch.seed
  }
  throw new Error('no seed produced the requested durability roll')
}
