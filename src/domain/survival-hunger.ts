import { Brand, Effect, Ref, Result, Schema } from 'effect'
import type { Damage } from './death-cause.js'
import { absorbStatusEffectDamage, emptyStatusEffectState, statusEffectModifiers, ValidatedStatusEffectStateSchema, type StatusEffectModifiers, type ValidatedStatusEffectState } from './status-effect.js'
import { DeltaTimeSecs, FoodNutrition } from '@nerima-games/mc-kernel'
import {
  DamageAmount,
  WorldRevisionConflict,
  DamageCause as SimDamageCause,
  ExhaustionAmount,
  HealthAmount,
  HungerPoints,
  SaturationModifier,
  addExhaustion as addVitalsExhaustion,
  advanceFoodTimer as advanceVitalsFoodTimer,
  applyDamage as applyVitalsDamage,
  eat as eatVitals,
  heal as healVitals,
  respawn as respawnVitals,
} from '@nerima-games/mc-sim'
import {
  SPAWN_PLAYER_VITALS,
  isValidPlayerVitals,
  makeInMemoryVitals,
  type InMemoryVitalsApi,
  type PlayerVitals,
  type VitalsDamageOutcome,
} from './in-memory-vitals.js'
import {
  ExperienceOrbVitalsOwnerSnapshotSchema,
} from './entities/xp-orb.js'
import type {
  ReplicatedOwnerId,
  WorldCommitCoordinatorApi,
  WorldCommitCoordinatorError,
} from '@nerima-games/mc-sim'

export const SURVIVAL_HUNGER_STATE_VERSION = 1 as const
export const DEFAULT_SURVIVAL_DIFFICULTY = 'normal' as const

export type SurvivalDifficulty = 'peaceful' | 'easy' | 'normal' | 'hard'

export const MIN_SPRINT_HUNGER_POINTS = 7

export const canSprintAtHungerPoints = (
  input: unknown,
): Result.Result<boolean, 'invalid-hunger-points'> => {
  if (typeof input !== 'number') return Result.fail('invalid-hunger-points')
  const hungerPoints = HungerPoints.result(input)
  if (Result.isFailure(hungerPoints)) return Result.fail('invalid-hunger-points')
  return Result.succeed(hungerPoints.success >= MIN_SPRINT_HUNGER_POINTS)
}

export type SurvivalActivityInput =
  | { readonly _tag: 'walk'; readonly distance: number }
  | { readonly _tag: 'sprint'; readonly distance: number }
  | { readonly _tag: 'jump'; readonly count: number; readonly sprinting?: boolean }
  | { readonly _tag: 'swim'; readonly distance: number }
  | { readonly _tag: 'mine'; readonly blocks: number }
  | { readonly _tag: 'attack'; readonly count: number }

export type SurvivalActivityInputFailure = {
  readonly _tag: 'SurvivalActivityInputFailure'
  readonly field: 'activity' | 'distance' | 'count' | 'blocks'
}

type QueuedSurvivalActivity = {
  readonly sequence: number
  readonly exhaustion: number
}

type PendingSurvivalActivities = {
  readonly nextSequence: number
  readonly queue: ReadonlyArray<QueuedSurvivalActivity>
}

export const SURVIVAL_EXHAUSTION = {
  walkPerBlock: 0,
  sprintPerBlock: 0.1,
  jump: 0.05,
  sprintJump: 0.2,
  swimPerBlock: 0.01,
  minePerBlock: 0.005,
  attack: 0.1,
} as const

export type SurvivalHungerStateV1 = {
  readonly version: typeof SURVIVAL_HUNGER_STATE_VERSION
  readonly difficulty: SurvivalDifficulty
  readonly vitals: PlayerVitals
}

export type SurvivalHungerState = SurvivalHungerStateV1

export type SurvivalHungerTickOutcome = {
  readonly difficulty: SurvivalDifficulty
  readonly exhaustionAdded: number
  readonly foodTicks: number
  readonly regeneratedHealth: number
  readonly starvationDamage: number
  readonly died: boolean
  readonly vitals: PlayerVitals
}

export type SurvivalHungerRuntimeApi = {
  readonly submit: (input: SurvivalActivityInput) => Effect.Effect<void, SurvivalActivityInputFailure>
  readonly addExhaustion: (amount: number) => Effect.Effect<void, SurvivalHungerError>
  readonly tick: (dt: DeltaTimeSecs) => Effect.Effect<SurvivalHungerTickOutcome, SurvivalHungerError>
  readonly eat: (foodPoints: number, saturationModifier: number) => Effect.Effect<PlayerVitals, SurvivalHungerError>
  readonly damage: (damage: Damage) => Effect.Effect<VitalsDamageOutcome, SurvivalHungerError>
  readonly heal: (amount: number) => Effect.Effect<PlayerVitals, SurvivalHungerError>
  readonly setDifficulty: (difficulty: SurvivalDifficulty) => Effect.Effect<void, SurvivalHungerError>
  readonly snapshot: Effect.Effect<SurvivalHungerState, SurvivalHungerError>
  readonly restore: (state: SurvivalHungerState) => Effect.Effect<void, SurvivalHungerError>
  readonly respawn: Effect.Effect<void, SurvivalHungerError>
  readonly reset: Effect.Effect<void, SurvivalHungerError>
}

export type SurvivalHungerError =
  | SurvivalActivityInputFailure
  | Brand.BrandError
  | Schema.SchemaError
  | WorldCommitCoordinatorError

export const exhaustionForSurvivalActivity = (
  input: unknown,
): Result.Result<number, SurvivalActivityInputFailure> => {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return Result.fail({ _tag: 'SurvivalActivityInputFailure', field: 'activity' })
  }
  const candidate = input as Record<string, unknown>
  let field: SurvivalActivityInputFailure['field']
  let magnitude: unknown
  let rate: number
  if (candidate['_tag'] === 'walk') {
    field = 'distance'
    magnitude = candidate['distance']
    rate = SURVIVAL_EXHAUSTION.walkPerBlock
  } else if (candidate['_tag'] === 'sprint') {
    field = 'distance'
    magnitude = candidate['distance']
    rate = SURVIVAL_EXHAUSTION.sprintPerBlock
  } else if (candidate['_tag'] === 'jump') {
    field = 'count'
    magnitude = candidate['count']
    if (Object.hasOwn(candidate, 'sprinting') && typeof candidate['sprinting'] !== 'boolean') {
      return Result.fail({ _tag: 'SurvivalActivityInputFailure', field: 'activity' })
    }
    rate = candidate['sprinting'] === true ? SURVIVAL_EXHAUSTION.sprintJump : SURVIVAL_EXHAUSTION.jump
  } else if (candidate['_tag'] === 'swim') {
    field = 'distance'
    magnitude = candidate['distance']
    rate = SURVIVAL_EXHAUSTION.swimPerBlock
  } else if (candidate['_tag'] === 'mine') {
    field = 'blocks'
    magnitude = candidate['blocks']
    rate = SURVIVAL_EXHAUSTION.minePerBlock
  } else if (candidate['_tag'] === 'attack') {
    field = 'count'
    magnitude = candidate['count']
    rate = SURVIVAL_EXHAUSTION.attack
  } else {
    return Result.fail({ _tag: 'SurvivalActivityInputFailure', field: 'activity' })
  }
  if (typeof magnitude !== 'number' || !Number.isFinite(magnitude) || magnitude < 0) {
    return Result.fail({ _tag: 'SurvivalActivityInputFailure', field })
  }
  return Result.succeed(magnitude * rate)
}

const STARVATION_HEALTH_FLOOR: Readonly<Record<SurvivalDifficulty, number>> = {
  peaceful: 20,
  easy: 10,
  normal: 1,
  hard: 0,
}

export const starvationHealthFloor = (difficulty: SurvivalDifficulty): number =>
  STARVATION_HEALTH_FLOOR[difficulty]

const isDifficulty = (value: unknown): value is SurvivalDifficulty =>
  value === 'peaceful' || value === 'easy' || value === 'normal' || value === 'hard'

const SurvivalDifficultySchema = Schema.Literals(['peaceful', 'easy', 'normal', 'hard'])

export const isSurvivalHungerState = (value: unknown): value is SurvivalHungerState => {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Partial<SurvivalHungerState>
  return candidate.version === SURVIVAL_HUNGER_STATE_VERSION &&
    isDifficulty(candidate.difficulty) &&
    candidate.vitals !== undefined &&
    isValidPlayerVitals(candidate.vitals)
}

const SurvivalHungerStateSchema = Schema.declare(isSurvivalHungerState)

const runFoodTicks = (
  vitals: InMemoryVitalsApi,
  difficulty: SurvivalDifficulty,
  dt: DeltaTimeSecs,
): Effect.Effect<{
  readonly foodTicks: number
  readonly regeneratedHealth: number
  readonly starvationDamage: number
  readonly died: boolean
}, Brand.BrandError> =>
  Effect.gen(function* () {
    let remaining = dt as number
    let foodTicks = 0
    let regeneratedHealth = 0
    let starvationDamage = 0
    let died = false

    while (remaining > 0) {
      const before = yield* vitals.snapshot
      if (before.healthPoints <= 0) break

      const untilFoodTick = 4 - before.foodTimerSecs
      const slice = Math.min(remaining, untilFoodTick)
      const elapsed = yield* Effect.fromResult(DeltaTimeSecs.result(slice))
      const outcome = yield* vitals.advanceFoodTimer(
        elapsed,
        starvationHealthFloor(difficulty),
      )
      remaining -= slice
      if (slice === untilFoodTick) foodTicks += 1

      if (outcome.signal === 'regen') {
        regeneratedHealth += outcome.vitals.healthPoints - before.healthPoints
      } else if (outcome.signal === 'starve') {
        starvationDamage += before.healthPoints - outcome.vitals.healthPoints
        died ||= outcome.died
      }
    }

    return { foodTicks, regeneratedHealth, starvationDamage, died }
  })

export function makeSurvivalHungerRuntime(): Effect.Effect<SurvivalHungerRuntimeApi>
export function makeSurvivalHungerRuntime(initial: SurvivalHungerState): Effect.Effect<SurvivalHungerRuntimeApi, SurvivalHungerError>
export function makeSurvivalHungerRuntime(
  ...initialInput: readonly [] | readonly [SurvivalHungerState]
): Effect.Effect<SurvivalHungerRuntimeApi, SurvivalHungerError> {
  return Effect.gen(function* () {
    const initial = initialInput.length === 0
      ? { version: SURVIVAL_HUNGER_STATE_VERSION, difficulty: DEFAULT_SURVIVAL_DIFFICULTY, vitals: SPAWN_PLAYER_VITALS }
      : yield* Schema.decodeUnknownEffect(SurvivalHungerStateSchema)(initialInput[0])
    const vitals = yield* makeInMemoryVitals(initial.vitals)
    const difficulty = yield* Ref.make<SurvivalDifficulty>(initial.difficulty)
    const pending = yield* Ref.make<ReadonlyArray<number>>([])

    const tick = (dt: DeltaTimeSecs): Effect.Effect<SurvivalHungerTickOutcome, SurvivalHungerError> =>
      Effect.gen(function* () {
        const elapsed = yield* Effect.fromResult(DeltaTimeSecs.result(dt))
        const currentDifficulty = yield* Ref.get(difficulty)
        const exhaustions = yield* Ref.getAndSet(pending, [])
        const before = yield* vitals.snapshot
        const exhaustionAdded = currentDifficulty === 'peaceful' || before.healthPoints <= 0
          ? 0
          : exhaustions.reduce((total, amount) => total + amount, 0)

        if (exhaustionAdded > 0) yield* vitals.addExhaustion(exhaustionAdded)
        const food = yield* runFoodTicks(vitals, currentDifficulty, elapsed)
        const snapshot = yield* vitals.snapshot

        return {
          difficulty: currentDifficulty,
          exhaustionAdded,
          ...food,
          vitals: snapshot,
        }
      })

    return {
      submit: (input) => Effect.flatMap(
        Effect.fromResult(exhaustionForSurvivalActivity(input)),
        (exhaustion) => Ref.update(pending, (exhaustions) => [...exhaustions, exhaustion]),
      ),
      addExhaustion: (amount) => vitals.addExhaustion(amount),
      tick,
      eat: (foodPoints, saturationModifier) =>
        Effect.andThen(vitals.eat(foodPoints, saturationModifier), vitals.snapshot),
      damage: (damage) => vitals.damage(damage),
      heal: (amount) => vitals.heal(amount),
      setDifficulty: (next) => Effect.flatMap(
        Schema.decodeUnknownEffect(SurvivalDifficultySchema)(next),
        (validated) => Ref.set(difficulty, validated),
      ),
      snapshot: Effect.gen(function* () {
        return {
          version: SURVIVAL_HUNGER_STATE_VERSION,
          difficulty: yield* Ref.get(difficulty),
          vitals: yield* vitals.snapshot,
        }
      }),
      restore: (state) =>
        Effect.gen(function* () {
          const restored = yield* Schema.decodeUnknownEffect(SurvivalHungerStateSchema)(state)
          yield* Ref.set(pending, [])
          yield* Ref.set(difficulty, restored.difficulty)
          yield* vitals.restore(restored.vitals)
        }),
      respawn: Effect.andThen(Ref.set(pending, []), vitals.respawn),
      reset: Effect.gen(function* () {
        yield* Ref.set(pending, [])
        yield* Ref.set(difficulty, DEFAULT_SURVIVAL_DIFFICULTY)
        yield* vitals.reset
      }),
    }
  })
}

/** Build the gameplay runtime against the registered WCC vitals owner. */
export function makeReplicatedSurvivalHungerRuntime(
  coordinator: WorldCommitCoordinatorApi,
  ownerId: ReplicatedOwnerId,
): Effect.Effect<SurvivalHungerRuntimeApi>
export function makeReplicatedSurvivalHungerRuntime(
  coordinator: WorldCommitCoordinatorApi,
  ownerId: ReplicatedOwnerId,
  initialDifficulty: SurvivalDifficulty,
): Effect.Effect<SurvivalHungerRuntimeApi, SurvivalHungerError>
export function makeReplicatedSurvivalHungerRuntime(
  coordinator: WorldCommitCoordinatorApi,
  ownerId: ReplicatedOwnerId,
  initialDifficulty: SurvivalDifficulty,
  statusEffectsOwnerId: ReplicatedOwnerId,
  modifiers?: Ref.Ref<StatusEffectModifiers>,
): Effect.Effect<SurvivalHungerRuntimeApi, SurvivalHungerError>
export function makeReplicatedSurvivalHungerRuntime(
  coordinator: WorldCommitCoordinatorApi,
  ownerId: ReplicatedOwnerId,
  ...initialDifficultyInput: readonly [] | readonly [SurvivalDifficulty] | readonly [SurvivalDifficulty, ReplicatedOwnerId, (Ref.Ref<StatusEffectModifiers> | undefined)?]
): Effect.Effect<SurvivalHungerRuntimeApi, SurvivalHungerError> {
  return Effect.gen(function* () {
    const initialDifficulty = initialDifficultyInput.length === 0
      ? DEFAULT_SURVIVAL_DIFFICULTY
      : yield* Schema.decodeUnknownEffect(SurvivalDifficultySchema)(initialDifficultyInput[0])
    const difficulty = yield* Ref.make<SurvivalDifficulty>(initialDifficulty)
    const pending = yield* Ref.make<PendingSurvivalActivities>({ nextSequence: 0, queue: [] })
    const statusEffectsOwnerId = initialDifficultyInput[1]
    const modifiers = initialDifficultyInput[2]

    const transact = <A>(
      operation: (vitals: PlayerVitals, status: ValidatedStatusEffectState) => Effect.Effect<
        Readonly<{ vitals: PlayerVitals; result: A; status?: ValidatedStatusEffectState }>,
        SurvivalHungerError
      >,
    ): Effect.Effect<A, SurvivalHungerError> =>
      Effect.gen(function* () {
        const observed = yield* coordinator.snapshot(ownerId, ExperienceOrbVitalsOwnerSnapshotSchema)
        const observedStatus = statusEffectsOwnerId === undefined
          ? undefined
          : yield* coordinator.snapshot(statusEffectsOwnerId, ValidatedStatusEffectStateSchema)
        if (observedStatus !== undefined && observedStatus.revision !== observed.revision) {
          return yield* Effect.fail(new WorldRevisionConflict({ expected: observed.revision, actual: observedStatus.revision }))
        }
        const planned = yield* operation(observed.state.vitals, observedStatus?.state ?? emptyStatusEffectState())
        const candidate = yield* Schema.decodeUnknownEffect(ExperienceOrbVitalsOwnerSnapshotSchema)({
          vitals: planned.vitals,
        })
        yield* coordinator.commit({
          expectedRevision: observed.revision,
          expectedDimensions: [],
          changes: [
            { ownerId, state: candidate },
            ...(planned.status === undefined || statusEffectsOwnerId === undefined ? [] : [{ ownerId: statusEffectsOwnerId, state: planned.status }]),
          ],
        })
        if (planned.status !== undefined && modifiers !== undefined) {
          yield* Ref.set(modifiers, statusEffectModifiers(planned.status))
        }
        return planned.result
      })

    const simulateFoodTicks = (
      initial: PlayerVitals,
      currentDifficulty: SurvivalDifficulty,
      dt: DeltaTimeSecs,
      initialStatus: ValidatedStatusEffectState,
    ): Effect.Effect<Readonly<{
      status: ValidatedStatusEffectState
      vitals: PlayerVitals
      foodTicks: number
      regeneratedHealth: number
      starvationDamage: number
      died: boolean
    }>, Brand.BrandError> => Effect.gen(function* () {
      let vitals = initial
      let status = initialStatus
      let remaining = dt as number
      let foodTicks = 0
      let regeneratedHealth = 0
      let starvationDamage = 0
      let died = false

      while (remaining > 0 && vitals.healthPoints > 0) {
        const untilFoodTick = 4 - vitals.foodTimerSecs
        const slice = Math.min(remaining, untilFoodTick)
        const elapsed = yield* Effect.fromResult(DeltaTimeSecs.result(slice))
        const [signal, ticked] = advanceVitalsFoodTimer(vitals, elapsed)
        vitals = ticked
        remaining -= slice
        if (slice === untilFoodTick) foodTicks += 1

        if (signal === 'regen') {
          const amount = yield* Effect.fromResult(HealthAmount.result(1))
          const before = vitals.healthPoints
          vitals = healVitals(vitals, amount)
          regeneratedHealth += vitals.healthPoints - before
        } else if (signal === 'starve') {
          const damageAmount = Math.min(1, Math.max(0, vitals.healthPoints - starvationHealthFloor(currentDifficulty)))
          starvationDamage += damageAmount
          if (damageAmount > 0) {
            const absorbed = absorbStatusEffectDamage(status, damageAmount)
            status = absorbed.state
            if (absorbed.damage > 0) {
              const amount = yield* Effect.fromResult(DamageAmount.result(absorbed.damage))
              const cause = yield* Effect.fromResult(SimDamageCause.result('starvation'))
              const before = vitals.healthPoints
              vitals = applyVitalsDamage(vitals, { amount, cause })
              died ||= before > 0 && vitals.healthPoints <= 0
            }
          }
        }
      }

      return { status, vitals, foodTicks, regeneratedHealth, starvationDamage, died }
    })

    const tick = (dt: DeltaTimeSecs): Effect.Effect<SurvivalHungerTickOutcome, SurvivalHungerError> =>
      Effect.gen(function* () {
        const elapsed = yield* Effect.fromResult(DeltaTimeSecs.result(dt))
        const currentDifficulty = yield* Ref.get(difficulty)
        const batch = (yield* Ref.get(pending)).queue
        const outcome = yield* transact((before, status) => Effect.gen(function* () {
          const exhaustionAdded = currentDifficulty === 'peaceful' || before.healthPoints <= 0
            ? 0
            : batch.reduce((total, entry) => total + entry.exhaustion, 0)
          const exhausted = exhaustionAdded > 0
            ? addVitalsExhaustion(
                before,
                yield* Effect.fromResult(ExhaustionAmount.result(exhaustionAdded)),
              )
            : before
          const food = yield* simulateFoodTicks(exhausted, currentDifficulty, elapsed, status)
          return {
            status: food.status,
            vitals: food.vitals,
            result: {
              difficulty: currentDifficulty,
              exhaustionAdded,
              foodTicks: food.foodTicks,
              regeneratedHealth: food.regeneratedHealth,
              starvationDamage: food.starvationDamage,
              died: food.died,
              vitals: food.vitals,
            },
          }
        }))
        const completedSequences = new Set(batch.map((entry) => entry.sequence))
        yield* Ref.update(pending, (current) => ({
          ...current,
          queue: current.queue.filter((entry) => !completedSequences.has(entry.sequence)),
        }))
        return outcome
      })

    const clearPending = Ref.update(pending, (current) => ({ ...current, queue: [] }))

    return {
      submit: (input) => Effect.flatMap(
        Effect.fromResult(exhaustionForSurvivalActivity(input)),
        (exhaustion) => Ref.update(pending, (current) => ({
          nextSequence: current.nextSequence + 1,
          queue: [...current.queue, { sequence: current.nextSequence, exhaustion }],
        })),
      ),
      addExhaustion: (amount) => transact((vitals) => Effect.gen(function* () {
        const exhaustion = yield* Effect.fromResult(ExhaustionAmount.result(amount))
        const candidate = vitals.healthPoints > 0 ? addVitalsExhaustion(vitals, exhaustion) : vitals
        return { vitals: candidate, result: undefined }
      })),
      tick,
      eat: (foodPoints, saturationModifier) =>
        transact((vitals) => Effect.gen(function* () {
          const food = yield* Effect.fromResult(FoodNutrition.result(foodPoints))
          const saturation = yield* Effect.fromResult(SaturationModifier.result(saturationModifier))
          const candidate = vitals.healthPoints > 0 ? eatVitals(vitals, food, saturation) : vitals
          return { vitals: candidate, result: candidate }
        })),
      damage: (damage) => transact((vitals, status) => Effect.gen(function* () {
        const amount = yield* Effect.fromResult(DamageAmount.result(damage.amount))
        const cause = yield* Effect.fromResult(SimDamageCause.result(damage.cause))
        const absorbed = absorbStatusEffectDamage(status, vitals.healthPoints > 0 ? amount : 0)
        const candidate = absorbed.damage > 0
          ? applyVitalsDamage(vitals, { amount: yield* Effect.fromResult(DamageAmount.result(absorbed.damage)), cause })
          : vitals
        return {
          status: absorbed.state,
          vitals: candidate,
          result: { vitals: candidate, died: vitals.healthPoints > 0 && candidate.healthPoints <= 0 },
        }
      })),
      heal: (amount) => transact((vitals) => Effect.gen(function* () {
        const health = yield* Effect.fromResult(HealthAmount.result(amount))
        const candidate = healVitals(vitals, health)
        return { vitals: candidate, result: candidate }
      })),
      setDifficulty: (next) => Effect.flatMap(
        Schema.decodeUnknownEffect(SurvivalDifficultySchema)(next),
        (validated) => Ref.set(difficulty, validated),
      ),
      snapshot: Effect.gen(function* () {
        const current = yield* coordinator.snapshot(ownerId, ExperienceOrbVitalsOwnerSnapshotSchema)
        return {
          version: SURVIVAL_HUNGER_STATE_VERSION,
          difficulty: yield* Ref.get(difficulty),
          vitals: current.state.vitals,
        }
      }),
      restore: (state) =>
        Effect.gen(function* () {
          const restored = yield* Schema.decodeUnknownEffect(SurvivalHungerStateSchema)(state)
          yield* clearPending
          yield* Ref.set(difficulty, restored.difficulty)
          yield* transact(() => Effect.succeed({ vitals: restored.vitals, result: undefined }))
        }),
      respawn: Effect.andThen(clearPending, transact((vitals) => {
        const candidate = respawnVitals(vitals)
        return Effect.succeed({ status: emptyStatusEffectState(), vitals: candidate, result: undefined })
      })),
      reset: Effect.gen(function* () {
        yield* clearPending
        yield* Ref.set(difficulty, DEFAULT_SURVIVAL_DIFFICULTY)
        yield* transact(() => Effect.succeed({ vitals: SPAWN_PLAYER_VITALS, result: undefined }))
      }),
    }
  })
}
