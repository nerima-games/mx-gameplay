import type { PlayerStorageSnapshotSchema } from '@nerima-games/mc-sim'
import { Effect, Ref, Schema } from 'effect'
import type { GoalId, GoalObservation, GoalSignal, GoalStageId } from '../domain/goal-catalog.js'
import { GOAL_CATALOG } from '../domain/goal-catalog.js'
import type { GameplayFrameState } from './registration-core.js'

type GoalIdEncoded = typeof Schema.String.Encoded
type GoalStageIdEncoded = typeof Schema.String.Encoded
const GoalProgressGoalIdSchema: Schema.Codec<GoalId, GoalIdEncoded> = Schema.String
  .check(Schema.makeFilter((id) => GOAL_CATALOG.some((goal) => goal.id === id)))
  .pipe(Schema.brand('GoalId'))
const GoalProgressStageIdSchema: Schema.Codec<GoalStageId, GoalStageIdEncoded> = Schema.String.pipe(Schema.brand('GoalStageId'))
export type GoalProgressView = Readonly<{ goal: GoalId; completed: ReadonlyArray<GoalStageId> }>
export type GoalProgressViewEncoded = Readonly<{ goal: GoalIdEncoded; completed: ReadonlyArray<GoalStageIdEncoded> }>
export const GoalProgressViewSchema: Schema.Codec<GoalProgressView, GoalProgressViewEncoded> = Schema.Struct({
  goal: GoalProgressGoalIdSchema,
  completed: Schema.Array(GoalProgressStageIdSchema),
})

export const getGoalProgressView = (state: GameplayFrameState, input: unknown): Effect.Effect<GoalProgressView, Schema.SchemaError> =>
  Effect.gen(function* () {
    const goal = yield* Schema.decodeUnknownEffect(GoalProgressGoalIdSchema)(input)
    const progress = yield* Ref.get(state.goalProgress)
    const completed = Object.hasOwn(progress, goal) ? progress[goal] : undefined
    return yield* Schema.decodeUnknownEffect(GoalProgressViewSchema)({ goal, completed: [...(completed ?? [])] })
  })

const itemSignals = {
  oak_log: 'logs', spruce_log: 'logs', jungle_log: 'logs', acacia_log: 'logs',
  oak_planks: 'planks', crafting_table: 'craftingTable', stick: 'sticks',
  wooden_pickaxe: 'woodenPickaxe', cobblestone: 'cobblestone', stone_pickaxe: 'stonePickaxe',
  stone_sword: 'stoneSword', furnace: 'furnace', torch: 'torch', bed: 'bed',
  beef: 'rawMeat', porkchop: 'rawMeat', chicken: 'rawMeat', mutton: 'rawMeat',
  raw_iron: 'ironOre', iron_ore: 'ironOre', deepslate_iron_ore: 'ironOre', iron_pickaxe: 'ironPickaxe', bucket: 'bucket',
  diamond: 'diamonds', diamond_pickaxe: 'diamondPickaxe', obsidian: 'obsidian', flint_and_steel: 'flintAndSteel',
  blaze_rod: 'blazeRods', blaze_powder: 'blazePowder', ender_pearl: 'enderPearls', eye_of_ender: 'enderEyes',
} satisfies Readonly<Record<string, GoalSignal>>

export const inventoryGoals = (storage: typeof PlayerStorageSnapshotSchema.Type): GoalObservation => {
  const totals: Partial<Record<GoalSignal, number>> = {}
  for (const slot of storage.inventory.slots) {
    if (slot === null || slot === undefined) continue
    const signal = Object.entries(itemSignals).find(([item]) => item === slot.item)?.[1]
    if (signal !== undefined) totals[signal] = (totals[signal] ?? 0) + slot.count
  }
  for (const signal of Object.values(itemSignals)) totals[signal] ??= 0
  return totals
}
