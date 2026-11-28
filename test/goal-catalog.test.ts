import { strict as assert } from 'node:assert'
import { describe, expect, it } from 'vitest'
import { GOAL_CATALOG, GoalId, GoalStageId, GoalTextKey, GoalThreshold, goalComplete, goalStageSatisfied, updateGoalProgress } from '../src/index.js'
import type { GoalObservation, GoalProgress, GoalStage } from '../src/index.js'

const defined = <T>(value: T | undefined): T => {
  assert.ok(value !== undefined)
  return value
}

const observations: ReadonlyArray<GoalObservation> = [
  { logs: 3, planks: 1, craftingTable: 1, placedCraftingTableOpened: 1, sticks: 1, woodenPickaxe: 1 },
  { cobblestone: 3, stonePickaxe: 1, stoneSword: 1, furnace: 1 },
  { animalSeen: 1, rawMeat: 1, meatCookedInFurnace: 1, cookedMeatEaten: 1 },
  { torch: 1, adjacentSolidWalls: 4, solidRoof: 1, morningAfterFirstNight: 1 },
  { ironOre: 1, ironSmelted: 1, ironPickaxe: 1, bucket: 1 },
  { diamonds: 3, diamondPickaxe: 1, obsidian: 10 },
  { netherPortalFrameComplete: 1, flintAndSteel: 1, enteredNetherPortal: 1 },
  { netherFortressFound: 1, blazeDefeated: 1, blazeRods: 6 },
  { enderPearls: 12, blazePowder: 1, enderEyes: 12 },
  { enderEyeThrown: 1, strongholdFound: 1, enderEyeInserted: 1, enteredEndPortal: 1 },
  { endCrystalDestroyed: 1, dragonDefeated: 1, returnPortalEntered: 1 },
]

describe('progression goals', () => {
  it('rejects invalid thresholds', () => {
    for (const value of [-1, 0.5, NaN, Infinity]) expect(() => GoalThreshold(value)).toThrow()
    expect(GoalThreshold(0)).toBe(0)
  })
  it('defines the eleven goals in journey order with independent stages', () => {
    expect(GOAL_CATALOG.map((goal) => goal.id)).toEqual(['goal.1', 'goal.2', 'goal.3', 'goal.4', 'goal.5', 'goal.6', 'goal.7', 'goal.8', 'goal.9', 'goal.10', 'goal.11'])
    expect(GOAL_CATALOG.map((goal) => goal.stages.length)).toEqual([6, 4, 4, 3, 4, 3, 3, 3, 3, 4, 3])
    for (const goal of GOAL_CATALOG) {
      expect(new Set(goal.stages.map((stage) => stage.id)).size).toBe(goal.stages.length)
    }
  })

  it.each(observations)('completes the corresponding goal with its observations: %j', (observation) => {
    const index = observations.indexOf(observation)
    const goal = defined(GOAL_CATALOG[index])
    expect(goalComplete(goal, {})).toBe(false)
    const progress = updateGoalProgress(GOAL_CATALOG, {}, observation)
    expect(goalComplete(goal, progress)).toBe(true)
    for (const stage of goal.stages) {
      expect(defined(progress[goal.id]).has(stage.id)).toBe(true)
    }
  })

  it.each([
    ['goal.6', 'diamonds', 'diamonds', 3],
    ['goal.6', 'obsidian', 'obsidian', 10],
    ['goal.8', 'blaze-rods', 'blazeRods', 6],
    ['goal.9', 'ender-pearls', 'enderPearls', 12],
    ['goal.9', 'ender-eyes', 'enderEyes', 12],
  ])('checks the specified threshold for %s %s', (goalId, stageId, signal, threshold) => {
    const goal = defined(GOAL_CATALOG.find((candidate) => candidate.id === goalId))
    const stage = defined(goal.stages.find((candidate) => candidate.id === stageId))
    expect(goalStageSatisfied(stage, { [signal]: threshold - 1 })).toBe(false)
    expect(goalStageSatisfied(stage, { [signal]: threshold })).toBe(true)
  })

  it('does not complete a goal until every stage has been observed, including across frames', () => {
    const goal = defined(GOAL_CATALOG[0])
    let progress: GoalProgress = {}
    progress = updateGoalProgress(GOAL_CATALOG, progress, { logs: 2, planks: 1, sticks: 1 })
    expect(defined(progress[goal.id]).has(GoalStageId('logs'))).toBe(false)
    expect(defined(progress[goal.id]).has(GoalStageId('sticks'))).toBe(true)
    progress = updateGoalProgress(GOAL_CATALOG, progress, { logs: 3, craftingTable: 1, placedCraftingTableOpened: 1 })
    expect(goalComplete(goal, progress)).toBe(false)
    progress = updateGoalProgress(GOAL_CATALOG, progress, { woodenPickaxe: 1 })
    expect(goalComplete(goal, progress)).toBe(true)
    expect(goalComplete(goal, updateGoalProgress(GOAL_CATALOG, progress, {}))).toBe(true)
  })

  it('preserves other goals when updating a partial catalog', () => {
    const goal = defined(GOAL_CATALOG[0])
    const earlier: GoalProgress = { [GoalId('goal.2')]: new Set([GoalStageId('furnace')]) }
    const progress = updateGoalProgress([goal], earlier, { logs: 3 })
    expect(defined(progress[GoalId('goal.2')]).has(GoalStageId('furnace'))).toBe(true)
    expect(defined(progress[goal.id]).has(GoalStageId('logs'))).toBe(true)
    expect(earlier[goal.id]).toBeUndefined()
  })

  it('accepts acquired bonus-chest items without a crafting event', () => {
    const progress = updateGoalProgress(GOAL_CATALOG, {}, { logs: 3, planks: 1, sticks: 1, woodenPickaxe: 1, stonePickaxe: 1 })
    expect([...defined(progress[GoalId('goal.1')])]).toEqual(['logs', 'planks', 'sticks', 'wooden-pickaxe'])
    expect(defined(progress[GoalId('goal.2')]).has(GoalStageId('stone-pickaxe'))).toBe(true)
    expect(goalComplete(defined(GOAL_CATALOG[0]), progress)).toBe(false)
  })

  it('accepts a bed or the assumed shelter, but not partial shelter', () => {
    const stage = defined(defined(GOAL_CATALOG[3]).stages[1])
    expect(stage.assumption).toContain('Assumed:')
    expect(goalStageSatisfied(stage, { adjacentSolidWalls: 4 })).toBe(false)
    expect(goalStageSatisfied(stage, { adjacentSolidWalls: 3, solidRoof: 1 })).toBe(false)
    expect(goalStageSatisfied(stage, { adjacentSolidWalls: 4, solidRoof: 1 })).toBe(true)
    expect(goalStageSatisfied(stage, { bed: 1 })).toBe(true)
    const revised: GoalStage = { id: stage.id, textKey: stage.textKey, alternatives: [[
      { signal: 'adjacentSolidWalls', kind: 'measure', atLeast: GoalThreshold(3) }, { signal: 'solidRoof', kind: 'measure', atLeast: GoalThreshold(1) },
    ]] }
    expect(goalStageSatisfied(revised, { adjacentSolidWalls: 3, solidRoof: 1 })).toBe(true)
  })

  it('uses the catalog threshold rather than a hard-coded value', () => {
    const stage: GoalStage = { id: GoalStageId('logs'), textKey: GoalTextKey('goal.1.1'), alternatives: [[{ signal: 'logs', kind: 'item', atLeast: GoalThreshold(4) }]] }
    expect(goalStageSatisfied(defined(defined(GOAL_CATALOG[0]).stages[0]), { logs: 3 })).toBe(true)
    expect(goalStageSatisfied(stage, { logs: 3 })).toBe(false)
    expect(goalStageSatisfied(stage, { logs: 4 })).toBe(true)
  })
})
