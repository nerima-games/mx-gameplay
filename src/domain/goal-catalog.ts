import { Brand, Schema } from 'effect'

export type GoalId = string & Brand.Brand<'GoalId'>
export const GoalId: Brand.Constructor<GoalId> = Brand.nominal<GoalId>()
export type GoalStageId = string & Brand.Brand<'GoalStageId'>
export const GoalStageId: Brand.Constructor<GoalStageId> = Brand.nominal<GoalStageId>()
export type GoalTextKey = string & Brand.Brand<'GoalTextKey'>
export const GoalTextKey: Brand.Constructor<GoalTextKey> = Brand.nominal<GoalTextKey>()
export type GoalSignal =
  | 'logs' | 'planks' | 'craftingTable' | 'placedCraftingTableOpened' | 'sticks' | 'woodenPickaxe'
  | 'cobblestone' | 'stonePickaxe' | 'stoneSword' | 'furnace' | 'animalSeen' | 'rawMeat'
  | 'meatCookedInFurnace' | 'cookedMeatEaten' | 'torch' | 'adjacentSolidWalls' | 'solidRoof'
  | 'bed' | 'morningAfterFirstNight' | 'ironOre' | 'ironSmelted' | 'ironPickaxe' | 'bucket'
export type GoalThreshold = number & Brand.Brand<'GoalThreshold'>
export const GoalThresholdSchema: Schema.Codec<GoalThreshold, number> = Schema.Int
  .check(Schema.isGreaterThanOrEqualTo(0))
  .pipe(Schema.brand('GoalThreshold'))
export const GoalThreshold: (value: unknown) => GoalThreshold = Schema.decodeUnknownSync(GoalThresholdSchema)
export type GoalAssumption = string & Brand.Brand<'GoalAssumption'>
export const GoalAssumption: Brand.Constructor<GoalAssumption> = Brand.nominal<GoalAssumption>()

type EventSignal = 'placedCraftingTableOpened' | 'animalSeen' | 'meatCookedInFurnace' | 'cookedMeatEaten' | 'morningAfterFirstNight' | 'ironSmelted'
type MeasureSignal = 'adjacentSolidWalls' | 'solidRoof'
export type GoalCondition = {
  [S in GoalSignal]: {
    readonly signal: S
    readonly kind: S extends EventSignal ? 'event' : S extends MeasureSignal ? 'measure' : 'item'
    readonly atLeast: GoalThreshold
  }
}[GoalSignal]

export type GoalStage = {
  readonly id: GoalStageId
  readonly textKey: GoalTextKey
  readonly alternatives: ReadonlyArray<ReadonlyArray<GoalCondition>>
  readonly assumption?: GoalAssumption
}

export type GoalDefinition = {
  readonly id: GoalId
  readonly textKey: GoalTextKey
  readonly stages: ReadonlyArray<GoalStage>
}

export type GoalObservation = Readonly<Partial<Record<GoalSignal, number>>>
export type GoalProgress = Readonly<Partial<Record<GoalId, ReadonlySet<GoalStageId>>>>

export const GOAL_CATALOG: ReadonlyArray<GoalDefinition> = [
  { id: GoalId('goal.1'), textKey: GoalTextKey('goal.1'), stages: [
    { id: GoalStageId('logs'), textKey: GoalTextKey('goal.1.1'), alternatives: [[{ signal: 'logs', kind: 'item', atLeast: GoalThreshold(3) }]] },
    { id: GoalStageId('planks'), textKey: GoalTextKey('goal.1.2'), alternatives: [[{ signal: 'planks', kind: 'item', atLeast: GoalThreshold(1) }]] },
    { id: GoalStageId('crafting-table'), textKey: GoalTextKey('goal.1.3'), alternatives: [[{ signal: 'craftingTable', kind: 'item', atLeast: GoalThreshold(1) }]] },
    { id: GoalStageId('open-crafting-table'), textKey: GoalTextKey('goal.1.4'), alternatives: [[{ signal: 'placedCraftingTableOpened', kind: 'event', atLeast: GoalThreshold(1) }]] },
    { id: GoalStageId('sticks'), textKey: GoalTextKey('goal.1.5'), alternatives: [[{ signal: 'sticks', kind: 'item', atLeast: GoalThreshold(1) }]] },
    { id: GoalStageId('wooden-pickaxe'), textKey: GoalTextKey('goal.1.5'), alternatives: [[{ signal: 'woodenPickaxe', kind: 'item', atLeast: GoalThreshold(1) }]] },
  ] },
  { id: GoalId('goal.2'), textKey: GoalTextKey('goal.2'), stages: [
    { id: GoalStageId('cobblestone'), textKey: GoalTextKey('goal.2.1'), alternatives: [[{ signal: 'cobblestone', kind: 'item', atLeast: GoalThreshold(3) }]] },
    { id: GoalStageId('stone-pickaxe'), textKey: GoalTextKey('goal.2.2'), alternatives: [[{ signal: 'stonePickaxe', kind: 'item', atLeast: GoalThreshold(1) }]] },
    { id: GoalStageId('stone-sword'), textKey: GoalTextKey('goal.2.3'), alternatives: [[{ signal: 'stoneSword', kind: 'item', atLeast: GoalThreshold(1) }]] },
    { id: GoalStageId('furnace'), textKey: GoalTextKey('goal.2.4'), alternatives: [[{ signal: 'furnace', kind: 'item', atLeast: GoalThreshold(1) }]] },
  ] },
  { id: GoalId('goal.3'), textKey: GoalTextKey('goal.3'), stages: [
    { id: GoalStageId('animal'), textKey: GoalTextKey('goal.3.1'), alternatives: [[{ signal: 'animalSeen', kind: 'event', atLeast: GoalThreshold(1) }]] },
    { id: GoalStageId('raw-meat'), textKey: GoalTextKey('goal.3.2'), alternatives: [[{ signal: 'rawMeat', kind: 'item', atLeast: GoalThreshold(1) }]] },
    { id: GoalStageId('cook-meat'), textKey: GoalTextKey('goal.3.3'), alternatives: [[{ signal: 'meatCookedInFurnace', kind: 'event', atLeast: GoalThreshold(1) }]] },
    { id: GoalStageId('eat-meat'), textKey: GoalTextKey('goal.3.4'), alternatives: [[{ signal: 'cookedMeatEaten', kind: 'event', atLeast: GoalThreshold(1) }]], assumption: GoalAssumption('Assumed: the eaten food is cooked meat; docs/ux does not specify the food.') },
  ] },
  { id: GoalId('goal.4'), textKey: GoalTextKey('goal.4'), stages: [
    { id: GoalStageId('torch'), textKey: GoalTextKey('goal.4.1'), alternatives: [[{ signal: 'torch', kind: 'item', atLeast: GoalThreshold(1) }]] },
    { id: GoalStageId('shelter-or-bed'), textKey: GoalTextKey('goal.4.2'), alternatives: [
      [{ signal: 'adjacentSolidWalls', kind: 'measure', atLeast: GoalThreshold(4) }, { signal: 'solidRoof', kind: 'measure', atLeast: GoalThreshold(1) }],
      [{ signal: 'bed', kind: 'item', atLeast: GoalThreshold(1) }],
    ], assumption: GoalAssumption('Assumed: four solid blocks adjacent to the player at feet height and one directly overhead constitute shelter; docs/ux specifies no dimensions.') },
    { id: GoalStageId('morning'), textKey: GoalTextKey('goal.4.3'), alternatives: [[{ signal: 'morningAfterFirstNight', kind: 'event', atLeast: GoalThreshold(1) }]] },
  ] },
  { id: GoalId('goal.5'), textKey: GoalTextKey('goal.5'), stages: [
    { id: GoalStageId('iron-ore'), textKey: GoalTextKey('goal.5.1'), alternatives: [[{ signal: 'ironOre', kind: 'item', atLeast: GoalThreshold(1) }]] },
    { id: GoalStageId('smelt-iron'), textKey: GoalTextKey('goal.5.2'), alternatives: [[{ signal: 'ironSmelted', kind: 'event', atLeast: GoalThreshold(1) }]] },
    { id: GoalStageId('iron-pickaxe'), textKey: GoalTextKey('goal.5.3'), alternatives: [[{ signal: 'ironPickaxe', kind: 'item', atLeast: GoalThreshold(1) }]] },
    { id: GoalStageId('bucket'), textKey: GoalTextKey('goal.5.4'), alternatives: [[{ signal: 'bucket', kind: 'item', atLeast: GoalThreshold(1) }]], assumption: GoalAssumption('Assumed: only an empty bucket counts; docs/ux does not specify whether filled buckets count.') },
  ] },
]

export const goalStageSatisfied = (stage: GoalStage, observation: GoalObservation): boolean =>
  stage.alternatives.some((alternative) => alternative.every((condition) =>
    (observation[condition.signal] ?? 0) >= condition.atLeast))

export const updateGoalProgress = (
  catalog: ReadonlyArray<GoalDefinition>, progress: GoalProgress, observation: GoalObservation,
): GoalProgress => ({ ...progress, ...Object.fromEntries(catalog.map((goal) => {
  const completed = new Set(progress[goal.id])
  for (const stage of goal.stages) {
    if (goalStageSatisfied(stage, observation)) completed.add(stage.id)
  }
  return [goal.id, completed]
})) })

export const goalComplete = (goal: GoalDefinition, progress: GoalProgress): boolean =>
  goal.stages.every((stage) => progress[goal.id]?.has(stage.id) === true)
