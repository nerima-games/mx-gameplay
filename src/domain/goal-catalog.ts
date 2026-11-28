import { Brand } from 'effect'

export type GoalId = string & Brand.Brand<'GoalId'>
export const GoalId: Brand.Constructor<GoalId> = Brand.nominal<GoalId>()
export type GoalStageId = string & Brand.Brand<'GoalStageId'>
export const GoalStageId: Brand.Constructor<GoalStageId> = Brand.nominal<GoalStageId>()
export type GoalTextKey = string & Brand.Brand<'GoalTextKey'>
export const GoalTextKey: Brand.Constructor<GoalTextKey> = Brand.nominal<GoalTextKey>()
export type GoalSignal = string & Brand.Brand<'GoalSignal'>
export const GoalSignal: Brand.Constructor<GoalSignal> = Brand.nominal<GoalSignal>()
export type GoalThreshold = number & Brand.Brand<'GoalThreshold'>
export const GoalThreshold: Brand.Constructor<GoalThreshold> = Brand.nominal<GoalThreshold>()
export type GoalAssumption = string & Brand.Brand<'GoalAssumption'>
export const GoalAssumption: Brand.Constructor<GoalAssumption> = Brand.nominal<GoalAssumption>()

export type GoalCondition = {
  readonly signal: GoalSignal
  readonly atLeast: GoalThreshold
}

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

export type GoalObservation = Readonly<Record<string, number>>
export type GoalProgress = Readonly<Record<string, ReadonlySet<string>>>

export const GOAL_CATALOG: ReadonlyArray<GoalDefinition> = [
  { id: GoalId('goal.1'), textKey: GoalTextKey('goal.1'), stages: [
    { id: GoalStageId('logs'), textKey: GoalTextKey('goal.1.1'), alternatives: [[{ signal: GoalSignal('logs'), atLeast: GoalThreshold(3) }]] },
    { id: GoalStageId('planks'), textKey: GoalTextKey('goal.1.2'), alternatives: [[{ signal: GoalSignal('planks'), atLeast: GoalThreshold(1) }]] },
    { id: GoalStageId('crafting-table'), textKey: GoalTextKey('goal.1.3'), alternatives: [[{ signal: GoalSignal('craftingTable'), atLeast: GoalThreshold(1) }]] },
    { id: GoalStageId('open-crafting-table'), textKey: GoalTextKey('goal.1.4'), alternatives: [[{ signal: GoalSignal('placedCraftingTableOpened'), atLeast: GoalThreshold(1) }]] },
    { id: GoalStageId('sticks'), textKey: GoalTextKey('goal.1.5'), alternatives: [[{ signal: GoalSignal('sticks'), atLeast: GoalThreshold(1) }]] },
    { id: GoalStageId('wooden-pickaxe'), textKey: GoalTextKey('goal.1.5'), alternatives: [[{ signal: GoalSignal('woodenPickaxe'), atLeast: GoalThreshold(1) }]] },
  ] },
  { id: GoalId('goal.2'), textKey: GoalTextKey('goal.2'), stages: [
    { id: GoalStageId('cobblestone'), textKey: GoalTextKey('goal.2.1'), alternatives: [[{ signal: GoalSignal('cobblestone'), atLeast: GoalThreshold(3) }]] },
    { id: GoalStageId('stone-pickaxe'), textKey: GoalTextKey('goal.2.2'), alternatives: [[{ signal: GoalSignal('stonePickaxe'), atLeast: GoalThreshold(1) }]] },
    { id: GoalStageId('stone-sword'), textKey: GoalTextKey('goal.2.3'), alternatives: [[{ signal: GoalSignal('stoneSword'), atLeast: GoalThreshold(1) }]] },
    { id: GoalStageId('furnace'), textKey: GoalTextKey('goal.2.4'), alternatives: [[{ signal: GoalSignal('furnace'), atLeast: GoalThreshold(1) }]] },
  ] },
  { id: GoalId('goal.3'), textKey: GoalTextKey('goal.3'), stages: [
    { id: GoalStageId('animal'), textKey: GoalTextKey('goal.3.1'), alternatives: [[{ signal: GoalSignal('animalSeen'), atLeast: GoalThreshold(1) }]] },
    { id: GoalStageId('raw-meat'), textKey: GoalTextKey('goal.3.2'), alternatives: [[{ signal: GoalSignal('rawMeat'), atLeast: GoalThreshold(1) }]] },
    { id: GoalStageId('cook-meat'), textKey: GoalTextKey('goal.3.3'), alternatives: [[{ signal: GoalSignal('meatCookedInFurnace'), atLeast: GoalThreshold(1) }]] },
    { id: GoalStageId('eat-meat'), textKey: GoalTextKey('goal.3.4'), alternatives: [[{ signal: GoalSignal('cookedMeatEaten'), atLeast: GoalThreshold(1) }]], assumption: GoalAssumption('Assumed: the eaten food is cooked meat; docs/ux does not specify the food.') },
  ] },
  { id: GoalId('goal.4'), textKey: GoalTextKey('goal.4'), stages: [
    { id: GoalStageId('torch'), textKey: GoalTextKey('goal.4.1'), alternatives: [[{ signal: GoalSignal('torch'), atLeast: GoalThreshold(1) }]] },
    { id: GoalStageId('shelter-or-bed'), textKey: GoalTextKey('goal.4.2'), alternatives: [
      [{ signal: GoalSignal('adjacentSolidWalls'), atLeast: GoalThreshold(4) }, { signal: GoalSignal('solidRoof'), atLeast: GoalThreshold(1) }],
      [{ signal: GoalSignal('bed'), atLeast: GoalThreshold(1) }],
    ], assumption: GoalAssumption('Assumed: four solid blocks adjacent to the player at feet height and one directly overhead constitute shelter; docs/ux specifies no dimensions.') },
    { id: GoalStageId('morning'), textKey: GoalTextKey('goal.4.3'), alternatives: [[{ signal: GoalSignal('morningAfterFirstNight'), atLeast: GoalThreshold(1) }]] },
  ] },
  { id: GoalId('goal.5'), textKey: GoalTextKey('goal.5'), stages: [
    { id: GoalStageId('iron-ore'), textKey: GoalTextKey('goal.5.1'), alternatives: [[{ signal: GoalSignal('ironOre'), atLeast: GoalThreshold(1) }]] },
    { id: GoalStageId('smelt-iron'), textKey: GoalTextKey('goal.5.2'), alternatives: [[{ signal: GoalSignal('ironSmelted'), atLeast: GoalThreshold(1) }]] },
    { id: GoalStageId('iron-pickaxe'), textKey: GoalTextKey('goal.5.3'), alternatives: [[{ signal: GoalSignal('ironPickaxe'), atLeast: GoalThreshold(1) }]] },
    { id: GoalStageId('bucket'), textKey: GoalTextKey('goal.5.4'), alternatives: [[{ signal: GoalSignal('bucket'), atLeast: GoalThreshold(1) }]] },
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
