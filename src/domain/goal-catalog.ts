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
  | 'diamonds' | 'diamondPickaxe' | 'obsidian' | 'flintAndSteel' | 'blazeRods' | 'enderPearls' | 'blazePowder' | 'enderEyes' | 'netherPortalLit' | 'arrivedInNether' | 'netherFortressFound' | 'blazeDefeated' | 'enderEyeThrown' | 'strongholdFound' | 'enderEyeInserted' | 'arrivedInEnd' | 'endCrystalDestroyed' | 'dragonDefeated' | 'returnedFromEnd'
export type GoalThreshold = number & Brand.Brand<'GoalThreshold'>
export const GoalThresholdSchema: Schema.Codec<GoalThreshold, number> = Schema.Int
  .check(Schema.isGreaterThanOrEqualTo(0))
  .pipe(Schema.brand('GoalThreshold'))
export const GoalThreshold: (value: unknown) => GoalThreshold = Schema.decodeUnknownSync(GoalThresholdSchema)
export type GoalAssumption = string & Brand.Brand<'GoalAssumption'>
export const GoalAssumption: Brand.Constructor<GoalAssumption> = Brand.nominal<GoalAssumption>()

type EventSignal = 'placedCraftingTableOpened' | 'animalSeen' | 'meatCookedInFurnace' | 'cookedMeatEaten' | 'morningAfterFirstNight' | 'ironSmelted'
  | 'netherPortalLit' | 'arrivedInNether' | 'netherFortressFound' | 'blazeDefeated' | 'enderEyeThrown' | 'strongholdFound' | 'enderEyeInserted' | 'arrivedInEnd' | 'endCrystalDestroyed' | 'dragonDefeated' | 'returnedFromEnd'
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
    { id: GoalStageId('animal'), textKey: GoalTextKey('goal.3.1'), alternatives: [[{ signal: 'animalSeen', kind: 'event', atLeast: GoalThreshold(1) }]], assumption: GoalAssumption('Assumed: a cow, pig, chicken or sheep within 16 blocks counts as seen; docs/ux does not specify a criterion.') },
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
    { id: GoalStageId('morning'), textKey: GoalTextKey('goal.4.3'), alternatives: [[{ signal: 'morningAfterFirstNight', kind: 'event', atLeast: GoalThreshold(1) }]], assumption: GoalAssumption('Assumed: daytime after any night in this session is the morning after the first night.') },
  ] },
  { id: GoalId('goal.5'), textKey: GoalTextKey('goal.5'), stages: [
    { id: GoalStageId('iron-ore'), textKey: GoalTextKey('goal.5.1'), alternatives: [[{ signal: 'ironOre', kind: 'item', atLeast: GoalThreshold(1) }]] },
    { id: GoalStageId('smelt-iron'), textKey: GoalTextKey('goal.5.2'), alternatives: [[{ signal: 'ironSmelted', kind: 'event', atLeast: GoalThreshold(1) }]] },
    { id: GoalStageId('iron-pickaxe'), textKey: GoalTextKey('goal.5.3'), alternatives: [[{ signal: 'ironPickaxe', kind: 'item', atLeast: GoalThreshold(1) }]] },
    { id: GoalStageId('bucket'), textKey: GoalTextKey('goal.5.4'), alternatives: [[{ signal: 'bucket', kind: 'item', atLeast: GoalThreshold(1) }]], assumption: GoalAssumption('Assumed: only an empty bucket counts; docs/ux does not specify whether filled buckets count.') },
  ] },
  { id: GoalId('goal.6'), textKey: GoalTextKey('goal.6'), stages: [
    { id: GoalStageId('diamonds'), textKey: GoalTextKey('goal.6.1'), alternatives: [[{ signal: 'diamonds', kind: 'item', atLeast: GoalThreshold(3) }]] },
    { id: GoalStageId('diamond-pickaxe'), textKey: GoalTextKey('goal.6.2'), alternatives: [[{ signal: 'diamondPickaxe', kind: 'item', atLeast: GoalThreshold(1) }]], assumption: GoalAssumption('Assumed: one diamond pickaxe in inventory satisfies the stage; docs/ux does not specify a criterion.') },
    { id: GoalStageId('obsidian'), textKey: GoalTextKey('goal.6.3'), alternatives: [[{ signal: 'obsidian', kind: 'item', atLeast: GoalThreshold(10) }]] },
  ] },
  { id: GoalId('goal.7'), textKey: GoalTextKey('goal.7'), stages: [
    { id: GoalStageId('portal-frame'), textKey: GoalTextKey('goal.7.1'), alternatives: [[{ signal: 'netherPortalLit', kind: 'event', atLeast: GoalThreshold(1) }]], assumption: GoalAssumption('Assumed: successfully lighting one Nether portal satisfies the stage; docs/ux does not specify a frame criterion.') },
    { id: GoalStageId('flint-and-steel'), textKey: GoalTextKey('goal.7.2'), alternatives: [[{ signal: 'flintAndSteel', kind: 'item', atLeast: GoalThreshold(1) }]], assumption: GoalAssumption('Assumed: one flint and steel in inventory satisfies the stage; docs/ux does not specify a criterion.') },
    { id: GoalStageId('enter-nether'), textKey: GoalTextKey('goal.7.3'), alternatives: [[{ signal: 'arrivedInNether', kind: 'event', atLeast: GoalThreshold(1) }]], assumption: GoalAssumption('Assumed: arrival in the Nether through a portal satisfies the stage; docs/ux does not specify a criterion.') },
  ] },
  { id: GoalId('goal.8'), textKey: GoalTextKey('goal.8'), stages: [
    { id: GoalStageId('nether-fortress'), textKey: GoalTextKey('goal.8.1'), alternatives: [[{ signal: 'netherFortressFound', kind: 'event', atLeast: GoalThreshold(1) }]], assumption: GoalAssumption('Assumed: entering a Nether fortress counts as finding it; docs/ux does not specify a discovery criterion.') },
    { id: GoalStageId('defeat-blaze'), textKey: GoalTextKey('goal.8.2'), alternatives: [[{ signal: 'blazeDefeated', kind: 'event', atLeast: GoalThreshold(1) }]], assumption: GoalAssumption('Assumed: defeating one Blaze satisfies the stage; docs/ux does not specify a criterion.') },
    { id: GoalStageId('blaze-rods'), textKey: GoalTextKey('goal.8.3'), alternatives: [[{ signal: 'blazeRods', kind: 'item', atLeast: GoalThreshold(6) }]] },
  ] },
  { id: GoalId('goal.9'), textKey: GoalTextKey('goal.9'), stages: [
    { id: GoalStageId('ender-pearls'), textKey: GoalTextKey('goal.9.1'), alternatives: [[{ signal: 'enderPearls', kind: 'item', atLeast: GoalThreshold(12) }]], assumption: GoalAssumption('Assumed: twelve Ender pearls held at once satisfy the stage.') },
    { id: GoalStageId('blaze-powder'), textKey: GoalTextKey('goal.9.2'), alternatives: [[{ signal: 'blazePowder', kind: 'item', atLeast: GoalThreshold(1) }]], assumption: GoalAssumption('Assumed: one blaze powder in inventory satisfies the stage; docs/ux does not specify a criterion.') },
    { id: GoalStageId('ender-eyes'), textKey: GoalTextKey('goal.9.3'), alternatives: [[{ signal: 'enderEyes', kind: 'item', atLeast: GoalThreshold(12) }]], assumption: GoalAssumption('Assumed: twelve Ender eyes held at once satisfy the stage.') },
  ] },
  { id: GoalId('goal.10'), textKey: GoalTextKey('goal.10'), stages: [
    { id: GoalStageId('throw-eye'), textKey: GoalTextKey('goal.10.1'), alternatives: [[{ signal: 'enderEyeThrown', kind: 'event', atLeast: GoalThreshold(1) }]], assumption: GoalAssumption('Assumed: throwing one Ender eye satisfies the stage; docs/ux does not specify a criterion.') },
    { id: GoalStageId('stronghold'), textKey: GoalTextKey('goal.10.2'), alternatives: [[{ signal: 'strongholdFound', kind: 'event', atLeast: GoalThreshold(1) }]], assumption: GoalAssumption('Assumed: entering a stronghold counts as finding it; docs/ux does not specify a discovery criterion.') },
    { id: GoalStageId('insert-eye'), textKey: GoalTextKey('goal.10.3'), alternatives: [[{ signal: 'enderEyeInserted', kind: 'event', atLeast: GoalThreshold(1) }]], assumption: GoalAssumption('Assumed: inserting one eye into an End portal frame satisfies the stage; docs/ux does not specify a count.') },
    { id: GoalStageId('enter-end'), textKey: GoalTextKey('goal.10.4'), alternatives: [[{ signal: 'arrivedInEnd', kind: 'event', atLeast: GoalThreshold(1) }]], assumption: GoalAssumption('Assumed: arrival in the End through a portal satisfies the stage; docs/ux does not specify a criterion.') },
  ] },
  { id: GoalId('goal.11'), textKey: GoalTextKey('goal.11'), stages: [
    { id: GoalStageId('destroy-crystal'), textKey: GoalTextKey('goal.11.1'), alternatives: [[{ signal: 'endCrystalDestroyed', kind: 'event', atLeast: GoalThreshold(1) }]], assumption: GoalAssumption('Assumed: destroying one End crystal satisfies the stage; docs/ux does not specify a count.') },
    { id: GoalStageId('defeat-dragon'), textKey: GoalTextKey('goal.11.2'), alternatives: [[{ signal: 'dragonDefeated', kind: 'event', atLeast: GoalThreshold(1) }]], assumption: GoalAssumption('Assumed: defeating one dragon satisfies the stage; docs/ux does not specify a criterion.') },
    { id: GoalStageId('return-portal'), textKey: GoalTextKey('goal.11.3'), alternatives: [[{ signal: 'returnedFromEnd', kind: 'event', atLeast: GoalThreshold(1) }]], assumption: GoalAssumption('Assumed: returning from the End through the return portal satisfies the stage; docs/ux does not specify the portal action.') },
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
