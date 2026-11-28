export type GoalCondition = {
  readonly signal: string
  readonly atLeast: number
}

export type GoalStage = {
  readonly id: string
  readonly textKey: string
  readonly alternatives: ReadonlyArray<ReadonlyArray<GoalCondition>>
  readonly assumption?: string
}

export type GoalDefinition = {
  readonly id: string
  readonly textKey: string
  readonly stages: ReadonlyArray<GoalStage>
}

export type GoalObservation = Readonly<Record<string, number>>
export type GoalProgress = Readonly<Record<string, ReadonlySet<string>>>

export const GOAL_CATALOG: ReadonlyArray<GoalDefinition> = [
  { id: 'goal.1', textKey: 'goal.1', stages: [
    { id: 'logs', textKey: 'goal.1.1', alternatives: [[{ signal: 'logs', atLeast: 3 }]] },
    { id: 'planks', textKey: 'goal.1.2', alternatives: [[{ signal: 'planks', atLeast: 1 }]] },
    { id: 'crafting-table', textKey: 'goal.1.3', alternatives: [[{ signal: 'craftingTable', atLeast: 1 }]] },
    { id: 'open-crafting-table', textKey: 'goal.1.4', alternatives: [[{ signal: 'placedCraftingTableOpened', atLeast: 1 }]] },
    { id: 'sticks', textKey: 'goal.1.5', alternatives: [[{ signal: 'sticks', atLeast: 1 }]] },
    { id: 'wooden-pickaxe', textKey: 'goal.1.5', alternatives: [[{ signal: 'woodenPickaxe', atLeast: 1 }]] },
  ] },
  { id: 'goal.2', textKey: 'goal.2', stages: [
    { id: 'cobblestone', textKey: 'goal.2.1', alternatives: [[{ signal: 'cobblestone', atLeast: 3 }]] },
    { id: 'stone-pickaxe', textKey: 'goal.2.2', alternatives: [[{ signal: 'stonePickaxe', atLeast: 1 }]] },
    { id: 'stone-sword', textKey: 'goal.2.3', alternatives: [[{ signal: 'stoneSword', atLeast: 1 }]] },
    { id: 'furnace', textKey: 'goal.2.4', alternatives: [[{ signal: 'furnace', atLeast: 1 }]] },
  ] },
  { id: 'goal.3', textKey: 'goal.3', stages: [
    { id: 'animal', textKey: 'goal.3.1', alternatives: [[{ signal: 'animalSeen', atLeast: 1 }]] },
    { id: 'raw-meat', textKey: 'goal.3.2', alternatives: [[{ signal: 'rawMeat', atLeast: 1 }]] },
    { id: 'cook-meat', textKey: 'goal.3.3', alternatives: [[{ signal: 'meatCookedInFurnace', atLeast: 1 }]] },
    { id: 'eat-meat', textKey: 'goal.3.4', alternatives: [[{ signal: 'cookedMeatEaten', atLeast: 1 }]], assumption: 'Assumed: the eaten food is cooked meat; docs/ux does not specify the food.' },
  ] },
  { id: 'goal.4', textKey: 'goal.4', stages: [
    { id: 'torch', textKey: 'goal.4.1', alternatives: [[{ signal: 'torch', atLeast: 1 }]] },
    { id: 'shelter-or-bed', textKey: 'goal.4.2', alternatives: [
      [{ signal: 'adjacentSolidWalls', atLeast: 4 }, { signal: 'solidRoof', atLeast: 1 }],
      [{ signal: 'bed', atLeast: 1 }],
    ], assumption: 'Assumed: four solid blocks adjacent to the player at feet height and one directly overhead constitute shelter; docs/ux specifies no dimensions.' },
    { id: 'morning', textKey: 'goal.4.3', alternatives: [[{ signal: 'morningAfterFirstNight', atLeast: 1 }]] },
  ] },
  { id: 'goal.5', textKey: 'goal.5', stages: [
    { id: 'iron-ore', textKey: 'goal.5.1', alternatives: [[{ signal: 'ironOre', atLeast: 1 }]] },
    { id: 'smelt-iron', textKey: 'goal.5.2', alternatives: [[{ signal: 'ironSmelted', atLeast: 1 }]] },
    { id: 'iron-pickaxe', textKey: 'goal.5.3', alternatives: [[{ signal: 'ironPickaxe', atLeast: 1 }]] },
    { id: 'bucket', textKey: 'goal.5.4', alternatives: [[{ signal: 'bucket', atLeast: 1 }]] },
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
