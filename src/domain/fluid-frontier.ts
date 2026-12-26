/**
 * Fluid propagation — a frontier with a hard per-tick budget.
 *
 * ---------------------------------------------------------------------------
 * The measured mistake this file exists to prevent
 * ---------------------------------------------------------------------------
 *
 * plan.md §3.11: 「流体伝播はフロンティアサイズに上限(O(frontier)/tick が
 * 37〜55倍の性能改善をもたらした)」. The reference records the same number from
 * the other side, in `docs/reference/shipping-readiness-2026-07-10.md:51`:
 *
 *     Fluid simulation event-driven rework: 37–55× on its hot path.
 *
 * Two separate ideas got that improvement and both are reproduced here:
 *
 *   1. The tick works on a FRONTIER — the cells whose neighbourhood changed —
 *      rather than on every fluid cell in the world.
 *   2. The frontier is capped per tick. Water and lava share one budget, so a
 *      lava flow cannot starve water propagation and vice versa.
 *
 * `splitBudget` reproduces the reference's allocation
 * (`packages/world/application/fluid-tick-budget.ts:5-40`) exactly: water takes
 * up to half the budget, lava fills the remainder, and lava's frontier is
 * RETAINED rather than dropped when its slower tick is not active. Retaining is
 * the part that is easy to get wrong — dropping the keys makes lava stop
 * spreading in a way that only shows up minutes later, in a preview, as a lava
 * lake with a straight edge.
 *
 * ---------------------------------------------------------------------------
 * Why lava has its own tick at all
 * ---------------------------------------------------------------------------
 *
 * Vanilla lava spreads several times more slowly than water. Modelling that as
 * "run the lava half of the frontier only every N ticks" keeps one propagation
 * algorithm instead of two. `lavaTickActive` is that switch, and the caller —
 * the fluid stage — owns the counter, because a rate is a policy and this module
 * is a mechanism.
 */

import type { BlockId, BlockPositionKey } from '@nerima-games/mc-kernel'
import type { BlockStateValues, Dimension } from '@nerima-games/mc-worldgen'
import { Array as Arr, Option, Result } from 'effect'

export type FluidKind = 'water' | 'lava'

export type FluidWorkItem = {
  readonly key: BlockPositionKey
  readonly kind: FluidKind
  readonly deferred?: number
}

/** The kernel `level` block state: 0 is a source, 1-7 horizontal, 8-15 falling. */
export type FluidLevel = NonNullable<BlockStateValues['level']>

/** How much one horizontal step adds to a level. */
export type FluidLevelStep = 1 | 2

/** A fluid cell as the world holds it. `level` is the kernel block state. */
export type FluidCell = {
  readonly key: BlockPositionKey
  readonly kind: FluidKind
  readonly level: FluidLevel
}

export type FluidProbeState =
  | 'air'
  /** A block a flow breaks and takes the place of. */
  | 'washable'
  | 'blocked'
  | 'same-fluid'
  | 'opposite-fluid'
  | 'unloaded'
  | 'out-of-world'

export type FluidProbe =
  | {
      readonly key: BlockPositionKey
      readonly state: 'same-fluid' | 'opposite-fluid'
      readonly level: FluidLevel
    }
  | {
      readonly key: BlockPositionKey
      readonly state: 'washable'
      readonly block: BlockId
    }
  | {
      readonly key: BlockPositionKey
      readonly state: Exclude<FluidProbeState, 'same-fluid' | 'opposite-fluid' | 'washable'>
    }

export type FluidChange =
  | { readonly _tag: 'PlaceFluid'; readonly cell: FluidCell }
  | { readonly _tag: 'RemoveFluid'; readonly key: BlockPositionKey }
  | {
      readonly _tag: 'Solidify'
      readonly key: BlockPositionKey
      readonly block: 'obsidian' | 'cobblestone'
    }
  | { readonly _tag: 'ForgetFluid'; readonly key: BlockPositionKey }

export type FluidTransition = {
  readonly changes: ReadonlyArray<FluidChange>
  readonly defer: boolean
}

export const DEFAULT_FLUID_HORIZONTAL_RANGE = {
  water: 7,
  lava: { overworld: 3, nether: 7, end: 3 },
} as const

export const MAX_FLUID_DEFERRED_ATTEMPTS = 8

/** A falling cell's level is this plus the flow depth of the cell above it. */
const FALLING_FLUID_LEVEL = 8

const FLUID_LEVELS: ReadonlyArray<FluidLevel> = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]

/** Narrow level arithmetic, failing loudly on a value outside the block state. */
const fluidLevel = (value: number): FluidLevel => Option.getOrThrow(Arr.get(FLUID_LEVELS, value))

/** A write without state stores the default level, 0. */
export const fluidLevelOf = (state: BlockStateValues | undefined): FluidLevel => state?.level ?? 0

export const isFluidSource = (level: FluidLevel): boolean => level === 0

const fluidFlowDepth = (level: FluidLevel): number => level % FALLING_FLUID_LEVEL

/** How much one horizontal step adds. Meshing needs lava's 3 cells at 2, 4, 6. */
export const fluidLevelStep = (kind: FluidKind, dimension: Dimension): FluidLevelStep =>
  kind === 'lava' && dimension !== 'nether' ? 2 : 1

export const maximumFluidLevel = (kind: FluidKind, dimension: Dimension): FluidLevel =>
  fluidLevel((kind === 'water'
    ? DEFAULT_FLUID_HORIZONTAL_RANGE.water
    : DEFAULT_FLUID_HORIZONTAL_RANGE.lava[dimension]) * fluidLevelStep(kind, dimension))

/**
 * Whether the world still feeds a fluid cell. Support comes from above or from a
 * horizontal neighbour strictly closer to a source, so flows cannot hold each
 * other up.
 */
const isFluidSupported = (
  level: FluidLevel,
  above: FluidProbe,
  horizontal: ReadonlyArray<FluidProbe>,
): boolean =>
  isFluidSource(level) ||
  above.state === 'same-fluid' ||
  (level < FALLING_FLUID_LEVEL &&
    horizontal.some((probe) => probe.state === 'same-fluid' && fluidFlowDepth(probe.level) < level))

const isOpenToFlow = ({ state }: FluidProbe): boolean => state === 'air' || state === 'washable'

/** Decide one cell's propagation without performing world IO. */
export const transitionFluidCell = (input: {
  readonly cell: FluidCell
  readonly current: FluidProbe
  readonly above: FluidProbe
  readonly below: FluidProbe
  readonly horizontal: ReadonlyArray<FluidProbe>
  readonly levelStep: FluidLevelStep
  readonly maximumHorizontalLevel: FluidLevel
}): FluidTransition => {
  const { cell, current, above, below, horizontal } = input

  if (current.state === 'unloaded') return { changes: [], defer: true }
  if (current.state !== 'same-fluid') {
    return { changes: [{ _tag: 'ForgetFluid', key: cell.key }], defer: false }
  }
  if (!isFluidSupported(cell.level, above, horizontal)) {
    // An unloaded neighbour may feed a horizontal flow; a falling one is fed only from above.
    if (cell.level < FALLING_FLUID_LEVEL && horizontal.some((probe) => probe.state === 'unloaded')) {
      return { changes: [], defer: true }
    }
    return { changes: [{ _tag: 'RemoveFluid', key: cell.key }], defer: false }
  }

  const contacts = [below, ...horizontal].filter(
    (probe): probe is Extract<FluidProbe, { readonly level: FluidLevel }> => probe.state === 'opposite-fluid',
  )
  if (cell.kind === 'lava' && contacts.length > 0) {
    return {
      changes: [
        {
          _tag: 'Solidify',
          key: cell.key,
          block: isFluidSource(cell.level) ? 'obsidian' : 'cobblestone',
        },
      ],
      defer: false,
    }
  }

  const changes: Array<FluidChange> = contacts.map((probe) => ({
    _tag: 'Solidify' as const,
    key: probe.key,
    block: isFluidSource(probe.level) ? ('obsidian' as const) : ('cobblestone' as const),
  }))

  if (isOpenToFlow(below)) {
    changes.push({
      _tag: 'PlaceFluid',
      cell: {
        key: below.key,
        kind: cell.kind,
        level: fluidLevel(FALLING_FLUID_LEVEL + fluidFlowDepth(cell.level)),
      },
    })
    return { changes, defer: false }
  }
  if (below.state === 'unloaded') return { changes, defer: true }

  const level = fluidFlowDepth(cell.level) + input.levelStep
  if (level <= input.maximumHorizontalLevel) {
    for (const probe of horizontal) {
      if (!isOpenToFlow(probe)) continue
      changes.push({
        _tag: 'PlaceFluid',
        cell: { key: probe.key, kind: cell.kind, level: fluidLevel(level) },
      })
    }
  }

  return {
    changes,
    defer: horizontal.some((probe) => probe.state === 'unloaded'),
  }
}

/**
 * Schedule a cell whose fluid state changed.
 *
 * Replacing an older entry for the same position and fluid avoids spending tick
 * budget on stale work. The other fluid's entry stays: evaluating it is what
 * wakes the flows of a fluid that no longer holds the cell.
 */
export const enqueueFluidDisturbance = (
  frontier: ReadonlyArray<FluidWorkItem>,
  item: FluidWorkItem,
): ReadonlyArray<FluidWorkItem> => [
  ...frontier.filter((candidate) => candidate.key !== item.key || candidate.kind !== item.kind),
  item,
]

/**
 * Cells evaluated in one tick, across both fluids.
 *
 * Provisional: the reference tuned its budget against a specific frame time and
 * this repository has not measured its own yet. The bound existing at all is the
 * load-bearing part; the number is a knob.
 */
export const DEFAULT_FLUID_FRONTIER_BUDGET = 64

export type FluidBudgetSplit = {
  /** The cells to evaluate this tick. Never longer than the budget. */
  readonly work: ReadonlyArray<FluidWorkItem>
}

export type FluidBudgetFailure = Readonly<{ _tag: 'InvalidFluidFrontierBudget' }>

/**
 * Allocate one tick's budget across the frontier.
 *
 * Single classification pass, as in the reference: separate filter/filter/take
 * sweeps allocate intermediates on a hot path that runs every tick.
 */
export function splitBudget(
  frontier: ReadonlyArray<FluidWorkItem>,
  options: { readonly lavaTickActive: boolean },
): FluidBudgetSplit
export function splitBudget(
  frontier: ReadonlyArray<FluidWorkItem>,
  options: { readonly budget: number; readonly lavaTickActive: boolean },
): Result.Result<FluidBudgetSplit, FluidBudgetFailure>
export function splitBudget(
  frontier: ReadonlyArray<FluidWorkItem>,
  options: { readonly budget?: number; readonly lavaTickActive: boolean },
): FluidBudgetSplit | Result.Result<FluidBudgetSplit, FluidBudgetFailure>
export function splitBudget(
  frontier: ReadonlyArray<FluidWorkItem>,
  options: {
    readonly budget?: number
    readonly lavaTickActive: boolean
  },
): FluidBudgetSplit | Result.Result<FluidBudgetSplit, FluidBudgetFailure> {
  const suppliedBudget = Object.hasOwn(options, 'budget')
  const budgetValue = suppliedBudget ? options.budget : DEFAULT_FLUID_FRONTIER_BUDGET
  if (
    budgetValue === undefined ||
    !Number.isSafeInteger(budgetValue) ||
    budgetValue < 0
  ) {
    return Result.fail({ _tag: 'InvalidFluidFrontierBudget' })
  }
  const budget = budgetValue

  const water: Array<FluidWorkItem> = []
  const lava: Array<FluidWorkItem> = []
  for (const item of frontier) {
    if (item.kind === 'water') {
      water.push(item)
    } else {
      lava.push(item)
    }
  }

  const waterSliceLength = Math.min(water.length, Math.floor(budget / 2))
  const lavaAvailable = options.lavaTickActive ? lava.length : 0
  const lavaSliceLength = Math.min(lavaAvailable, budget - waterSliceLength)

  const work: Array<FluidWorkItem> = [
    ...water.slice(0, waterSliceLength),
    ...lava.slice(0, lavaSliceLength),
  ]

  const split = { work }
  return suppliedBudget ? Result.succeed(split) : split
}

/**
 * The frontier cells that were NOT evaluated and must survive into the next
 * tick.
 *
 * Split out from `splitBudget` because the two answers have different owners:
 * `work` goes to the propagation rule, `carryOver` goes back into the stage's
 * state. Fusing them into one return type invited the reference's bug of
 * dropping one of the two.
 */
export const carryOver = (
  frontier: ReadonlyArray<FluidWorkItem>,
  split: FluidBudgetSplit,
): ReadonlyArray<FluidWorkItem> => {
  const evaluatedWater = new Set<BlockPositionKey>()
  const evaluatedLava = new Set<BlockPositionKey>()
  for (const item of split.work) {
    const evaluated = item.kind === 'water' ? evaluatedWater : evaluatedLava
    evaluated.add(item.key)
  }

  return frontier.filter((item) => {
    const evaluated = item.kind === 'water' ? evaluatedWater : evaluatedLava
    return !evaluated.has(item.key)
  })
}
