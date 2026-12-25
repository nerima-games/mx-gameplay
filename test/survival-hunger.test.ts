import { describe, expect, it } from '@effect/vitest'
import { Effect, Ref, Result, Schema } from 'effect'
import * as FastCheck from 'fast-check'
import {
  DeltaTimeSecs,
  EntityHealthPoints,
  FoodSaturation,
  type DeltaTimeSecs as DeltaTimeSecsValue,
  WorldId,
  WorldRevisionSchema,
} from '@nerima-games/mc-kernel'
import {
  ExhaustionAmount,
  FoodTimerSecs,
  HungerPoints,
  makeReplicatedOwnerId,
  makeWorldCommitCoordinator,
  TotalExperience,
  VitalsSchema,
  WorldRevisionConflict,
  type WorldCommitCoordinatorApi,
  makeTimeService,
} from '@nerima-games/mc-sim'
import {
  SPAWN_PLAYER_VITALS,
  type PlayerVitals,
} from '../src/domain/in-memory-vitals'
import {
  DEFAULT_SURVIVAL_DIFFICULTY,
  canSprintAtHungerPoints,
  MIN_SPRINT_HUNGER_POINTS,
  SURVIVAL_HUNGER_STATE_VERSION,
  exhaustionForSurvivalActivity,
  isSurvivalHungerState,
  makeSurvivalHungerRuntime,
  makeReplicatedSurvivalHungerRuntime,
  starvationHealthFloor,
  type SurvivalDifficulty,
  type SurvivalHungerState,
} from '../src/domain/survival-hunger'
import {
  ExperienceOrbVitalsOwnerSnapshotSchema,
  vitalsOwnerRegistration,
} from '../src/domain/entities/xp-orb'
import { applyStatusEffect, emptyStatusEffectState, statusEffectModifiers, StatusEffectStateSchema } from '../src/domain/status-effect'
import type { MobBehaviour } from '../src/domain/entities/mob-frame'
import { makeGameplayFrameState } from '../src/stages/registration'
import type { GameplayStageContext } from '../src/stages/registration-core'
import { makeSurvivalHungerStage } from '../src/stages/survival-hunger-stage'
import { makeChunkStoreDouble } from './support/chunk-store-double'
import { makeEntityManagerDouble } from './support/entity-manager-double'
import { FrameServicesLayer } from './support/frame-services'
import { StackCount } from '@nerima-games/mc-kernel'
import { PlayerStorageSnapshotSchema, itemStack } from '@nerima-games/mc-sim'
import { Stream } from 'effect'
import {
  GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
  GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
  GAMEPLAY_VITALS_OWNER_ID,
} from '../src/stages/gameplay-owner-registrations'
import { DroppedItemOwnerSnapshotSchema } from '../src/domain/entities/dropped-item'
import {
  drainItemUseResults,
  gameplayStages,
  makeGameplayFrameStateForOwner,
  requestFoodUse,
} from '../src/stages/registration'
import { emptySlots, makeInventoryDouble } from './support/inventory-service-double'
import { makePlayerServiceDouble } from './support/player-service-double'
import { runFrame } from './support/frame-runner'
import { makeGameplayCommitServices, makeTransactionalChunkStoreDouble } from './support/transactional-stage-doubles'
import { world } from './support/chunk-store-double'

const vitals = (overrides: Partial<PlayerVitals> = {}): PlayerVitals => ({
  healthPoints: EntityHealthPoints(20),
  maxHealthPoints: EntityHealthPoints(20),
  hungerPoints: HungerPoints(20),
  maxHungerPoints: HungerPoints(20),
  saturation: FoodSaturation(5),
  exhaustion: ExhaustionAmount(0),
  foodTimerSecs: FoodTimerSecs(0),
  totalExperience: TotalExperience(0),
  lastDamageCause: undefined,
  ...overrides,
})

const initial = (
  difficulty: SurvivalDifficulty,
  overrides: Partial<PlayerVitals> = {},
) => ({
  version: SURVIVAL_HUNGER_STATE_VERSION,
  difficulty,
  vitals: vitals(overrides),
}) as const

const numericInputs = FastCheck.oneof(
  FastCheck.double({ min: -Number.MAX_VALUE, max: Number.MAX_VALUE }),
  FastCheck.constantFrom(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY),
)

const isNonNegativeFinite = (values: ReadonlyArray<number>): boolean =>
  values.every((value) => Number.isFinite(value) && value >= 0)

// The published `Schema<T>` type erases the pure decoder's services to `unknown`.
const decodeVitals = Schema.decodeUnknownResult(
  VitalsSchema as unknown as Schema.ConstraintDecoder<PlayerVitals>,
)

const REPLICATED_VITALS_OWNER = makeReplicatedOwnerId('survival-hunger-test-vitals')

const makeReplicatedRuntime = (
  playerVitals: PlayerVitals = SPAWN_PLAYER_VITALS,
  difficulty: SurvivalDifficulty = DEFAULT_SURVIVAL_DIFFICULTY,
) =>
  Effect.gen(function* () {
    const coordinator = yield* makeWorldCommitCoordinator({
      world: WorldId('survival-hunger-test-world'),
      owners: [vitalsOwnerRegistration(REPLICATED_VITALS_OWNER, { vitals: playerVitals })],
    })
    const runtime = yield* makeReplicatedSurvivalHungerRuntime(
      coordinator,
      REPLICATED_VITALS_OWNER,
      difficulty,
    )
    return { coordinator, runtime }
  })

describe('survival hunger', () => {
  it.effect('rejects a mismatched status revision without changing health or absorption', () =>
    Effect.gen(function* () {
      const statusOwner = makeReplicatedOwnerId('survival-hunger-status-conflict')
      const status = Result.getOrThrow(applyStatusEffect(emptyStatusEffectState(), {
        type: 'absorption', durationSecs: 10,
      })).state
      const coordinator = yield* makeWorldCommitCoordinator({
        world: WorldId('survival-hunger-conflict'),
        owners: [
          vitalsOwnerRegistration(REPLICATED_VITALS_OWNER, { vitals: SPAWN_PLAYER_VITALS }),
          { ownerId: statusOwner, schema: StatusEffectStateSchema, initialState: status },
        ],
      })
      const actualRevision = yield* coordinator.revision
      const mismatched: WorldCommitCoordinatorApi = {
        ...coordinator,
        snapshot: (ownerId, schema) => Effect.map(coordinator.snapshot(ownerId, schema), (snapshot) =>
          ownerId === statusOwner
            ? { ...snapshot, revision: Schema.decodeUnknownSync(WorldRevisionSchema)(Number(actualRevision) + 1) }
            : snapshot),
      }
      const runtime = yield* makeReplicatedSurvivalHungerRuntime(mismatched, REPLICATED_VITALS_OWNER, 'normal', statusOwner)
      const result = yield* Effect.result(runtime.damage({ amount: 3, cause: 'fall' }))
      expect(Result.isFailure(result)).toBe(true)
      expect((yield* coordinator.snapshot(statusOwner, StatusEffectStateSchema)).state.absorptionHealthPoints).toBe(4)
      expect((yield* coordinator.snapshot(REPLICATED_VITALS_OWNER, ExperienceOrbVitalsOwnerSnapshotSchema)).state.vitals.healthPoints).toBe(20)
    }),
  )

  it.effect('uses absorption for a starvation tick before reducing health', () =>
    Effect.gen(function* () {
      const statusOwner = makeReplicatedOwnerId('survival-hunger-starvation-status')
      const status = Result.getOrThrow(applyStatusEffect(emptyStatusEffectState(), {
        type: 'absorption', durationSecs: 10,
      })).state
      const coordinator = yield* makeWorldCommitCoordinator({
        world: WorldId('survival-hunger-starvation-absorption'),
        owners: [
          vitalsOwnerRegistration(REPLICATED_VITALS_OWNER, { vitals: vitals({
            hungerPoints: HungerPoints(0), saturation: FoodSaturation(0), foodTimerSecs: FoodTimerSecs(3),
          }) }),
          { ownerId: statusOwner, schema: StatusEffectStateSchema, initialState: status },
        ],
      })
      const runtime = yield* makeReplicatedSurvivalHungerRuntime(coordinator, REPLICATED_VITALS_OWNER, 'normal', statusOwner)
      const result = yield* runtime.tick(DeltaTimeSecs(1))
      expect(result.starvationDamage).toBe(1)
      expect(result.vitals.healthPoints).toBe(20)
      expect((yield* coordinator.snapshot(statusOwner, StatusEffectStateSchema)).state.absorptionHealthPoints).toBe(3)
    }),
  )

  it.effect('clears every status effect in the respawn commit', () =>
    Effect.gen(function* () {
      const statusOwner = makeReplicatedOwnerId('survival-hunger-respawn-status')
      const poisoned = Result.getOrThrow(applyStatusEffect(emptyStatusEffectState(), {
        type: 'poison', durationSecs: 45,
      })).state
      const status = Result.getOrThrow(applyStatusEffect(poisoned, { type: 'absorption', durationSecs: 10 })).state
      const coordinator = yield* makeWorldCommitCoordinator({
        world: WorldId('survival-hunger-respawn'),
        owners: [
          vitalsOwnerRegistration(REPLICATED_VITALS_OWNER, { vitals: vitals({ healthPoints: EntityHealthPoints(0) }) }),
          { ownerId: statusOwner, schema: StatusEffectStateSchema, initialState: status },
        ],
      })
      const modifiers = yield* Ref.make(statusEffectModifiers(status))
      const runtime = yield* makeReplicatedSurvivalHungerRuntime(coordinator, REPLICATED_VITALS_OWNER, 'normal', statusOwner, modifiers)
      const before = yield* coordinator.revision

      yield* runtime.respawn

      expect((yield* runtime.snapshot).vitals.healthPoints).toBe(20)
      const after = yield* coordinator.snapshot(statusOwner, StatusEffectStateSchema)
      expect(after.state).toEqual(emptyStatusEffectState())
      expect(after.revision).toBe(before + 1)
      expect(yield* Ref.get(modifiers)).toEqual(statusEffectModifiers(emptyStatusEffectState()))
    }),
  )

  it.effect('commits absorption with player damage and forwards only excess to health', () =>
    Effect.gen(function* () {
      const statusOwner = makeReplicatedOwnerId('survival-hunger-status')
      const status = Result.getOrThrow(applyStatusEffect(emptyStatusEffectState(), {
        type: 'absorption', durationSecs: 10,
      })).state
      const coordinator = yield* makeWorldCommitCoordinator({
        world: WorldId('survival-hunger-absorption'),
        owners: [
          vitalsOwnerRegistration(REPLICATED_VITALS_OWNER, { vitals: SPAWN_PLAYER_VITALS }),
          { ownerId: statusOwner, schema: StatusEffectStateSchema, initialState: status },
        ],
      })
      const modifiers = yield* Ref.make(statusEffectModifiers(status))
      const runtime = yield* makeReplicatedSurvivalHungerRuntime(coordinator, REPLICATED_VITALS_OWNER, 'normal', statusOwner, modifiers)
      const first = yield* runtime.damage({ amount: 3, cause: 'fall' })
      expect(first.vitals.healthPoints).toBe(20)
      expect((yield* coordinator.snapshot(statusOwner, StatusEffectStateSchema)).state.absorptionHealthPoints).toBe(1)
      expect((yield* Ref.get(modifiers)).absorptionHealthPoints).toBe(1)
      const second = yield* runtime.damage({ amount: 3, cause: 'fall' })
      expect(second.vitals.healthPoints).toBe(18)
      expect((yield* coordinator.snapshot(statusOwner, StatusEffectStateSchema)).state.absorptionHealthPoints).toBe(0)
    }),
  )

  it.effect('rejects malformed standalone initial state and difficulty before creating a runtime', () =>
    Effect.gen(function* () {
      for (const difficulty of [null, undefined, 'unknown', 'constructor']) {
        const state = { ...initial('normal'), difficulty } as unknown as SurvivalHungerState
        expect(yield* Effect.flip(makeSurvivalHungerRuntime(state))).toMatchObject({ _tag: 'SchemaError' })
      }
      for (const state of [null, undefined]) {
        expect(yield* Effect.flip(makeSurvivalHungerRuntime(state as unknown as SurvivalHungerState))).toMatchObject({ _tag: 'SchemaError' })
      }
      const defaultRuntime = yield* makeSurvivalHungerRuntime()
      expect((yield* defaultRuntime.snapshot).difficulty).toBe('normal')
    }),
  )

  it.effect('rejects malformed replicated initial difficulty and preserves an omitted default', () =>
    Effect.gen(function* () {
      const { coordinator } = yield* makeReplicatedRuntime()
      for (const difficulty of [null, undefined, 'unknown', 'constructor']) {
        expect(yield* Effect.flip(makeReplicatedSurvivalHungerRuntime(
          coordinator,
          REPLICATED_VITALS_OWNER,
          difficulty as SurvivalDifficulty,
        ))).toMatchObject({ _tag: 'SchemaError' })
      }
      const runtime = yield* makeReplicatedSurvivalHungerRuntime(coordinator, REPLICATED_VITALS_OWNER)
      expect((yield* runtime.snapshot).difficulty).toBe('normal')
    }),
  )

  for (const kind of ['standalone', 'replicated'] as const) {
    it.effect(`${kind} queues validated exhaustion amounts before deferred submissions run`, () =>
      Effect.gen(function* () {
        const runtime = kind === 'standalone'
          ? yield* makeSurvivalHungerRuntime(initial('normal'))
          : (yield* makeReplicatedRuntime()).runtime
        const sprint = { _tag: 'sprint' as const, distance: 10 }
        const submission = runtime.submit(sprint)
        sprint.distance = Number.NaN
        yield* submission
        yield* runtime.submit({ _tag: 'attack', count: 5 })
        expect(yield* Effect.flip(runtime.submit({ _tag: 'sprint', distance: Number.NaN }))).toStrictEqual({
          _tag: 'SurvivalActivityInputFailure', field: 'distance',
        })

        expect((yield* runtime.tick(DeltaTimeSecs(0))).exhaustionAdded).toBe(1.5)
        expect((yield* runtime.tick(DeltaTimeSecs(0))).exhaustionAdded).toBe(0)
      }),
    )

    it.effect(`${kind} rejects invalid difficulty updates and restores without changing state or pending activity`, () =>
      Effect.gen(function* () {
        for (const difficulty of [null, undefined, 'unknown', 'constructor']) {
          const runtime = kind === 'standalone'
            ? yield* makeSurvivalHungerRuntime(initial('normal'))
            : (yield* makeReplicatedRuntime()).runtime
          const before = yield* runtime.snapshot
          yield* runtime.submit({ _tag: 'sprint', distance: 10 })

          expect(yield* Effect.flip(runtime.setDifficulty(difficulty as SurvivalDifficulty))).toMatchObject({ _tag: 'SchemaError' })
          expect(yield* runtime.snapshot).toStrictEqual(before)
          const invalidState = {
            ...initial('easy', { hungerPoints: HungerPoints(1) }),
            difficulty,
          } as unknown as SurvivalHungerState
          expect(yield* Effect.flip(runtime.restore(invalidState))).toMatchObject({ _tag: 'SchemaError' })
          expect(yield* runtime.snapshot).toStrictEqual(before)

          const outcome = yield* runtime.tick(DeltaTimeSecs(0))
          expect(outcome.difficulty).toBe('normal')
          expect(outcome.exhaustionAdded).toBe(1)
        }
      }),
    )

    it.effect(`${kind} accepts difficulty updates and clears pending activity on a valid restore`, () =>
      Effect.gen(function* () {
        const runtime = kind === 'standalone'
          ? yield* makeSurvivalHungerRuntime(initial('normal'))
          : (yield* makeReplicatedRuntime()).runtime
        yield* runtime.setDifficulty('hard')
        expect((yield* runtime.snapshot).difficulty).toBe('hard')
        yield* runtime.submit({ _tag: 'sprint', distance: 10 })
        const restored = initial('easy', { hungerPoints: HungerPoints(10) })
        yield* runtime.restore(restored)
        expect(yield* runtime.snapshot).toStrictEqual(restored)
        const outcome = yield* runtime.tick(DeltaTimeSecs(0))
        expect(outcome.difficulty).toBe('easy')
        expect(outcome.exhaustionAdded).toBe(0)
      }),
    )
  }

  it('allows sprinting only above six hunger points', () => {
    expect(canSprintAtHungerPoints(6)).toStrictEqual(Result.succeed(false))
    expect(canSprintAtHungerPoints(7)).toStrictEqual(Result.succeed(true))
    expect(canSprintAtHungerPoints(MIN_SPRINT_HUNGER_POINTS)).toStrictEqual(Result.succeed(true))
    expect(canSprintAtHungerPoints(21)).toStrictEqual(Result.succeed(true))
    expect(canSprintAtHungerPoints(-1)).toStrictEqual(Result.fail('invalid-hunger-points'))
    expect(canSprintAtHungerPoints(Number.NaN)).toStrictEqual(Result.fail('invalid-hunger-points'))
    expect(canSprintAtHungerPoints(Number.POSITIVE_INFINITY)).toStrictEqual(
      Result.fail('invalid-hunger-points'),
    )
  })

  it('property: sprint eligibility decodes arbitrary input and never returns a nonboolean value', () => {
    FastCheck.assert(
      FastCheck.property(FastCheck.anything(), (input: unknown) => {
        const result = canSprintAtHungerPoints(input)
        return Result.isFailure(result)
          ? result.failure === 'invalid-hunger-points'
          : typeof result.success === 'boolean'
      }),
    )
  })

  it('property: valid hunger values enable sprint only above six points', () => {
    FastCheck.assert(
      FastCheck.property(FastCheck.integer({ min: 0, max: 100 }), (hungerPoints) => {
        const result = canSprintAtHungerPoints(hungerPoints)
        return Result.isSuccess(result) && result.success === (hungerPoints >= 7)
      }),
    )
  })

  it('maps player activity to deterministic exhaustion and rejects invalid magnitudes', () => {
    expect(exhaustionForSurvivalActivity({ _tag: 'walk', distance: 100 })).toEqual(Result.succeed(0))
    expect(exhaustionForSurvivalActivity({ _tag: 'sprint', distance: 10 })).toEqual(Result.succeed(1))
    expect(exhaustionForSurvivalActivity({ _tag: 'jump', count: 2 })).toEqual(Result.succeed(0.1))
    expect(exhaustionForSurvivalActivity({ _tag: 'jump', count: 2, sprinting: true })).toEqual(Result.succeed(0.4))
    expect(exhaustionForSurvivalActivity({ _tag: 'swim', distance: 100 })).toEqual(Result.succeed(1))
    expect(exhaustionForSurvivalActivity({ _tag: 'mine', blocks: 200 })).toEqual(Result.succeed(1))
    expect(exhaustionForSurvivalActivity({ _tag: 'attack', count: 10 })).toEqual(Result.succeed(1))
    expect(exhaustionForSurvivalActivity({ _tag: 'walk', distance: -1 })).toEqual(Result.fail({
      _tag: 'SurvivalActivityInputFailure', field: 'distance',
    }))
    expect(exhaustionForSurvivalActivity({ _tag: 'attack', count: Number.NaN })).toEqual(Result.fail({
      _tag: 'SurvivalActivityInputFailure', field: 'count',
    }))
  })

  it('property: activity decoding never throws and returns only a valid exhaustion or a typed failure', () => {
    FastCheck.assert(
      FastCheck.property(FastCheck.anything(), (input: unknown) => {
        const result = exhaustionForSurvivalActivity(input)
        return Result.isFailure(result)
          ? result.failure._tag === 'SurvivalActivityInputFailure'
          : Number.isFinite(result.success) && result.success >= 0
      }),
    )
  })

  it('distinguishes an omitted sprint flag from malformed present flags', () => {
    expect(exhaustionForSurvivalActivity({ _tag: 'jump', count: 2 })).toStrictEqual(Result.succeed(0.1))
    expect(exhaustionForSurvivalActivity({ _tag: 'jump', count: 2, sprinting: false })).toStrictEqual(Result.succeed(0.1))
    expect(exhaustionForSurvivalActivity({ _tag: 'jump', count: 2, sprinting: true })).toStrictEqual(Result.succeed(0.4))
    for (const sprinting of [undefined, null, 'false', 0]) {
      expect(exhaustionForSurvivalActivity({ _tag: 'jump', count: 2, sprinting })).toStrictEqual(Result.fail({
        _tag: 'SurvivalActivityInputFailure', field: 'activity',
      }))
    }
  })

  it.effect('rejects invalid activity before it enters the pending tick queue', () =>
    Effect.gen(function* () {
      const runtime = yield* makeSurvivalHungerRuntime()
      expect(yield* Effect.flip(runtime.submit({ _tag: 'walk', distance: Number.NaN }))).toEqual({
        _tag: 'SurvivalActivityInputFailure', field: 'distance',
      })
      expect((yield* runtime.tick(DeltaTimeSecs(0))).exhaustionAdded).toBe(0)
    }),
  )

  it('rejects arbitrary activity values at the helper boundary', () => {
    for (const input of [null, 'walk', {}, { _tag: 'unknown', distance: 1 }]) {
      expect(Result.isFailure(exhaustionForSurvivalActivity(input))).toBe(true)
    }
  })

  it.effect('consumes saturation before hunger and applies food recovery', () =>
    Effect.gen(function* () {
      const runtime = yield* makeSurvivalHungerRuntime(initial('normal', { saturation: FoodSaturation(1) }))
      yield* runtime.submit({ _tag: 'walk', distance: 400 })
      expect((yield* runtime.tick(DeltaTimeSecs(0))).vitals).toMatchObject({
        hungerPoints: 20,
        saturation: 1,
      })

      yield* runtime.submit({ _tag: 'attack', count: 40 })
      expect((yield* runtime.tick(DeltaTimeSecs(0))).vitals).toMatchObject({
        hungerPoints: 20,
        saturation: 0,
      })
      yield* runtime.submit({ _tag: 'attack', count: 40 })
      expect((yield* runtime.tick(DeltaTimeSecs(0))).vitals.hungerPoints).toBe(19)

      expect(yield* runtime.eat(1, 0.6)).toMatchObject({
        hungerPoints: 20,
        saturation: 1.2,
      })
    }),
  )

  it.effect('adds explicit exhaustion directly and propagates vitals validation failures', () =>
    Effect.gen(function* () {
      const runtime = yield* makeSurvivalHungerRuntime(initial('peaceful', { saturation: FoodSaturation(2) }))

      expect(yield* runtime.addExhaustion(4.5)).toBeUndefined()
      expect((yield* runtime.snapshot).vitals).toMatchObject({
        hungerPoints: 20,
        saturation: 1,
        exhaustion: 0.5,
      })

      yield* runtime.addExhaustion(8)
      expect((yield* runtime.snapshot).vitals).toMatchObject({
        hungerPoints: 19,
        saturation: 0,
        exhaustion: 0.5,
      })

      // Exercise runtime validation with a malformed value crossing the branded type boundary.
      const invalidTickDuration = Number.NaN as DeltaTimeSecsValue
      const validationErrors = [
        yield* Effect.flip(runtime.addExhaustion(Number.NaN)),
        yield* Effect.flip(runtime.addExhaustion(Number.NEGATIVE_INFINITY)),
        yield* Effect.flip(runtime.addExhaustion(Number.POSITIVE_INFINITY)),
        yield* Effect.flip(runtime.eat(Number.NaN, 0)),
        yield* Effect.flip(runtime.damage({ amount: Number.NaN, cause: 'fall' })),
        yield* Effect.flip(runtime.heal(Number.NaN)),
        yield* Effect.flip(runtime.tick(invalidTickDuration)),
      ]
      expect(validationErrors.map((error) => error._tag)).toEqual([
        'BrandError',
        'BrandError',
        'BrandError',
        'BrandError',
        'BrandError',
        'BrandError',
        'BrandError',
      ])
      expect((yield* runtime.snapshot).vitals).toMatchObject({
        hungerPoints: 19,
        saturation: 0,
        exhaustion: 0.5,
      })
    }))

  it.effect('regenerates health, adds exhaustion, and counts every elapsed food tick', () =>
    Effect.gen(function* () {
      const runtime = yield* makeSurvivalHungerRuntime(initial('normal', {
        healthPoints: EntityHealthPoints(19),
        saturation: FoodSaturation(0),
      }))
      const outcome = yield* runtime.tick(DeltaTimeSecs(8))

      expect(outcome.foodTicks).toBe(2)
      expect(outcome.regeneratedHealth).toBe(1)
      expect(outcome.vitals).toMatchObject({
        healthPoints: 20,
        hungerPoints: 19,
        exhaustion: 2,
      })
    }),
  )

  it.effect('enforces difficulty-specific starvation floors', () =>
    Effect.gen(function* () {
      const cases = [
        ['peaceful', 5, 5],
        ['easy', 11, 10],
        ['normal', 2, 1],
        ['hard', 1, 0],
      ] as const

      expect(starvationHealthFloor('peaceful')).toBe(20)
      for (const [difficulty, healthPoints, expected] of cases) {
        const runtime = yield* makeSurvivalHungerRuntime(initial(difficulty, {
          healthPoints: EntityHealthPoints(healthPoints),
          hungerPoints: HungerPoints(0),
          saturation: FoodSaturation(0),
        }))
        const outcome = yield* runtime.tick(DeltaTimeSecs(4))
        expect(outcome.vitals.healthPoints).toBe(expected)
        expect(outcome.died).toBe(difficulty === 'hard')
      }
    }),
  )

  it.effect('partitions long frames identically to consecutive food ticks', () =>
    Effect.gen(function* () {
      const state = initial('hard', {
        healthPoints: EntityHealthPoints(3),
        hungerPoints: HungerPoints(0),
        saturation: FoodSaturation(0),
      })
      const longFrame = yield* makeSurvivalHungerRuntime(state)
      const splitFrames = yield* makeSurvivalHungerRuntime(state)

      const outcome = yield* longFrame.tick(DeltaTimeSecs(8))
      yield* splitFrames.tick(DeltaTimeSecs(4))
      yield* splitFrames.tick(DeltaTimeSecs(4))

      expect(outcome.foodTicks).toBe(2)
      expect(outcome.starvationDamage).toBe(2)
      expect(yield* longFrame.snapshot).toStrictEqual(yield* splitFrames.snapshot)
    }),
  )

  it.effect('round-trips versioned state and clears transient input on restore', () =>
    Effect.gen(function* () {
      const source = yield* makeSurvivalHungerRuntime(initial('easy', { hungerPoints: HungerPoints(12) }))
      yield* source.submit({ _tag: 'sprint', distance: 10 })
      const snapshot = yield* source.snapshot
      const decoded: unknown = JSON.parse(JSON.stringify(snapshot))
      expect(isSurvivalHungerState(decoded)).toBe(true)
      expect(isSurvivalHungerState({ ...snapshot, version: 2 })).toBe(false)

      const restored = yield* makeSurvivalHungerRuntime()
      yield* restored.submit({ _tag: 'attack', count: 40 })
      yield* restored.restore(snapshot)
      expect(yield* restored.snapshot).toStrictEqual(snapshot)
      expect((yield* restored.tick(DeltaTimeSecs(0))).exhaustionAdded).toBe(0)
    }),
  )

  it.effect('applies damage and healing while alive and reports death only once', () =>
    Effect.gen(function* () {
      const runtime = yield* makeSurvivalHungerRuntime(initial('normal', {
        healthPoints: EntityHealthPoints(10),
      }))

      expect(yield* runtime.damage({ amount: 3, cause: 'fall' })).toMatchObject({
        died: false,
        vitals: { healthPoints: 7 },
      })
      expect(yield* runtime.heal(2)).toMatchObject({
        healthPoints: 9,
      })
      expect(yield* runtime.damage({ amount: 20, cause: 'explosion' })).toMatchObject({
        died: true,
        vitals: { healthPoints: 0, lastDamageCause: 'explosion' },
      })
      expect(yield* runtime.damage({ amount: 1, cause: 'mob' })).toMatchObject({
        died: false,
        vitals: { healthPoints: 0, lastDamageCause: 'explosion' },
      })
      expect(yield* runtime.heal(5)).toMatchObject({
        healthPoints: 0,
        lastDamageCause: 'explosion',
      })
      expect((yield* runtime.snapshot).vitals).toMatchObject({
        healthPoints: 0,
        lastDamageCause: 'explosion',
      })
    }),
  )

  it.effect('setDifficulty changes which starvation floor a later tick enforces', () =>
    Effect.gen(function* () {
      const runtime = yield* makeSurvivalHungerRuntime(initial('peaceful', {
        healthPoints: EntityHealthPoints(1),
        hungerPoints: HungerPoints(0),
        saturation: FoodSaturation(0),
      }))

      yield* runtime.setDifficulty('hard')

      const outcome = yield* runtime.tick(DeltaTimeSecs(4))

      // If setDifficulty had not taken effect, 'peaceful' floors starvation
      // at 20 and this player would not take damage at all. Reaching 0 and
      // dying is only possible because the runtime is now on 'hard'.
      expect(outcome.vitals.healthPoints).toBe(0)
      expect(outcome.died).toBe(true)
      expect((yield* runtime.snapshot).difficulty).toBe('hard')
    }),
  )

  it('validates every difficulty, including the ones no other test decodes', () => {
    expect(isSurvivalHungerState(initial('normal'))).toBe(true)
    expect(isSurvivalHungerState(initial('hard'))).toBe(true)
    expect(isSurvivalHungerState({ ...initial('easy'), difficulty: 'nightmare' })).toBe(false)
  })

  it('rejects a save that is not even an object before looking at its fields', () => {
    expect(isSurvivalHungerState(null)).toBe(false)
    expect(isSurvivalHungerState('not an object')).toBe(false)
    expect(isSurvivalHungerState(42)).toBe(false)
  })

  it.effect('stops processing while dead and restores spawn vitals on respawn', () =>
    Effect.gen(function* () {
      const runtime = yield* makeSurvivalHungerRuntime(initial('hard', {
        healthPoints: EntityHealthPoints(1),
        hungerPoints: HungerPoints(0),
        saturation: FoodSaturation(0),
      }))
      expect((yield* runtime.tick(DeltaTimeSecs(4))).died).toBe(true)
      yield* runtime.submit({ _tag: 'sprint', distance: 10 })
      expect((yield* runtime.tick(DeltaTimeSecs(4))).exhaustionAdded).toBe(0)

      yield* runtime.respawn
      expect((yield* runtime.snapshot).vitals).toStrictEqual(SPAWN_PLAYER_VITALS)
      expect((yield* runtime.tick(DeltaTimeSecs(0))).exhaustionAdded).toBe(0)

      yield* runtime.reset
      expect((yield* runtime.snapshot).difficulty).toBe(DEFAULT_SURVIVAL_DIFFICULTY)
    }),
  )

  it.effect('property: invalid exhaustion updates fail without changing decoded vitals', () =>
    Effect.sync(() => {
      FastCheck.assert(
        FastCheck.property(numericInputs, (amount) => {
          const runtime = Effect.runSync(makeSurvivalHungerRuntime(initial('hard')))
          const before = Effect.runSync(runtime.snapshot)
          const update = Effect.runSync(Effect.result(runtime.addExhaustion(amount)))
          const after = Effect.runSync(runtime.snapshot)
          const decoded = decodeVitals(after.vitals)

          if (Result.isFailure(update)) {
            return update.failure._tag === 'BrandError' &&
              JSON.stringify(after) === JSON.stringify(before) &&
              Result.isSuccess(decoded)
          }

          return Result.isSuccess(decoded) &&
            isNonNegativeFinite([
              decoded.success.exhaustion,
              decoded.success.hungerPoints,
              decoded.success.saturation,
            ])
        }),
        { numRuns: 200 },
      )
    }),
  )

  it.effect('property: hunger damage and resulting vitals stay finite and non-negative', () =>
    Effect.sync(() => {
      FastCheck.assert(
        FastCheck.property(FastCheck.double({ min: 0, max: 10_000 }), (rawDelta) => {
          const delta = DeltaTimeSecs.result(rawDelta)
          if (Result.isFailure(delta)) return delta.failure._tag === 'BrandError'

          const runtime = Effect.runSync(makeSurvivalHungerRuntime(initial('hard', {
            hungerPoints: HungerPoints(0),
            saturation: FoodSaturation(0),
          })))
          const outcome = Effect.runSync(runtime.tick(delta.success))
          const decoded = decodeVitals(outcome.vitals)

          return Result.isSuccess(decoded) &&
            isNonNegativeFinite([
              outcome.starvationDamage,
              outcome.exhaustionAdded,
              outcome.regeneratedHealth,
              decoded.success.healthPoints,
              decoded.success.hungerPoints,
              decoded.success.saturation,
            ])
        }),
        { numRuns: 100 },
      )
    }),
  )

  it.effect('replicated food ticks regenerate, starve, respect floors, and stop when dead', () =>
    Effect.gen(function* () {
      const regen = yield* makeReplicatedRuntime(vitals({
        healthPoints: EntityHealthPoints(19),
        saturation: FoodSaturation(0),
      }))
      yield* regen.runtime.submit({ _tag: 'walk', distance: 1 })
      const regeneration = yield* regen.runtime.tick(DeltaTimeSecs(4))
      expect(regeneration).toMatchObject({
        difficulty: 'normal',
        exhaustionAdded: 0,
        foodTicks: 1,
        regeneratedHealth: 1,
        starvationDamage: 0,
        died: false,
        vitals: { healthPoints: 20, hungerPoints: 19, exhaustion: 2 },
      })
      const regeneratedOwner = yield* regen.coordinator.snapshot(
        REPLICATED_VITALS_OWNER,
        ExperienceOrbVitalsOwnerSnapshotSchema,
      )
      expect(regeneratedOwner.state.vitals).toStrictEqual(regeneration.vitals)
      expect((yield* regen.runtime.tick(DeltaTimeSecs(0))).foodTicks).toBe(0)

      const starved = yield* makeReplicatedRuntime(vitals({
        healthPoints: EntityHealthPoints(1),
        hungerPoints: HungerPoints(0),
        saturation: FoodSaturation(0),
      }), 'hard')
      const starvation = yield* starved.runtime.tick(DeltaTimeSecs(8))
      expect(starvation).toMatchObject({
        difficulty: 'hard',
        foodTicks: 1,
        regeneratedHealth: 0,
        starvationDamage: 1,
        died: true,
        vitals: { healthPoints: 0, lastDamageCause: 'starvation' },
      })
      expect((yield* starved.coordinator.snapshot(
        REPLICATED_VITALS_OWNER,
        ExperienceOrbVitalsOwnerSnapshotSchema,
      )).state.vitals).toStrictEqual(starvation.vitals)

      const floor = yield* makeReplicatedRuntime(vitals({
        healthPoints: EntityHealthPoints(10),
        hungerPoints: HungerPoints(0),
        saturation: FoodSaturation(0),
      }), 'easy')
      const floorTick = yield* floor.runtime.tick(DeltaTimeSecs(4))
      expect(floorTick).toMatchObject({
        difficulty: 'easy',
        foodTicks: 1,
        starvationDamage: 0,
        died: false,
        vitals: { healthPoints: 10, hungerPoints: 0 },
      })

      const dead = yield* makeReplicatedRuntime(vitals({
        healthPoints: EntityHealthPoints(0),
        hungerPoints: HungerPoints(0),
        saturation: FoodSaturation(0),
      }), 'hard')
      yield* dead.runtime.submit({ _tag: 'sprint', distance: 10 })
      const deadTick = yield* dead.runtime.tick(DeltaTimeSecs(4))
      expect(deadTick).toMatchObject({
        exhaustionAdded: 0,
        foodTicks: 0,
        regeneratedHealth: 0,
        starvationDamage: 0,
        died: false,
        vitals: { healthPoints: 0 },
      })
    }),
  )

  it.effect('requeues replicated activity after a revision conflict and retries it on a later tick', () =>
    Effect.gen(function* () {
      const coordinator = yield* makeWorldCommitCoordinator({
        world: WorldId('survival-hunger-test-world'),
        owners: [vitalsOwnerRegistration(REPLICATED_VITALS_OWNER, { vitals: SPAWN_PLAYER_VITALS })],
      })
      let concurrentCommitPending = true
      let beforeNextCommit: Effect.Effect<void> = Effect.void
      const racingCoordinator: WorldCommitCoordinatorApi = {
        ...coordinator,
        commit: (...args) => Effect.gen(function* () {
          if (concurrentCommitPending) {
            concurrentCommitPending = false
            const current = yield* coordinator.snapshot(
              REPLICATED_VITALS_OWNER,
              ExperienceOrbVitalsOwnerSnapshotSchema,
            )
            yield* coordinator.commit({
              expectedRevision: current.revision,
              expectedDimensions: [],
              changes: [{ ownerId: REPLICATED_VITALS_OWNER, state: current.state }],
            })
          } else {
            const hook = beforeNextCommit
            beforeNextCommit = Effect.void
            yield* hook
          }
          return yield* coordinator.commit(...args)
        }),
      }
      const runtime = yield* makeReplicatedSurvivalHungerRuntime(
        racingCoordinator,
        REPLICATED_VITALS_OWNER,
      )
      yield* runtime.submit({ _tag: 'sprint', distance: 10 })

      const firstFrame = yield* Effect.result(runtime.tick(DeltaTimeSecs(4)))
      expect(Result.isFailure(firstFrame)).toBe(true)
      if (Result.isFailure(firstFrame)) {
        expect(firstFrame.failure).toBeInstanceOf(WorldRevisionConflict)
      }
      const afterConflict = yield* coordinator.snapshot(
        REPLICATED_VITALS_OWNER,
        ExperienceOrbVitalsOwnerSnapshotSchema,
      )
      expect(afterConflict.revision).toBe(1)
      expect(afterConflict.state.vitals).toStrictEqual(SPAWN_PLAYER_VITALS)

      beforeNextCommit = Effect.gen(function* () {
        const submission = yield* Effect.result(runtime.submit({ _tag: 'walk', distance: 1 }))
        expect(Result.isSuccess(submission)).toBe(true)
      })
      const retry = yield* runtime.tick(DeltaTimeSecs(4))
      expect(retry.exhaustionAdded).toBe(1)
      expect((yield* coordinator.snapshot(
        REPLICATED_VITALS_OWNER,
        ExperienceOrbVitalsOwnerSnapshotSchema,
      )).state.vitals).toStrictEqual(retry.vitals)

      const queuedDuringCommit = yield* runtime.tick(DeltaTimeSecs(0))
      expect(queuedDuringCommit.exhaustionAdded).toBe(0)
      expect((yield* coordinator.snapshot(
        REPLICATED_VITALS_OWNER,
        ExperienceOrbVitalsOwnerSnapshotSchema,
      )).state.vitals).toStrictEqual(queuedDuringCommit.vitals)
    }),
  )

  it.effect('the survival hunger stage ignores a transient world revision conflict', () =>
    Effect.gen(function* () {
      const frameState = yield* makeGameplayFrameState
      const conflict = new WorldRevisionConflict({
        expected: Schema.decodeUnknownSync(WorldRevisionSchema)(0),
        actual: Schema.decodeUnknownSync(WorldRevisionSchema)(1),
      })
      let conflictPending = true
      const state = {
        ...frameState,
        survivalHunger: {
          ...frameState.survivalHunger,
          tick: (_dt: DeltaTimeSecsValue) => {
            if (conflictPending) {
              conflictPending = false
              return Effect.fail(conflict)
            }
            return Effect.andThen(
              Effect.fromResult(DeltaTimeSecs.result(Number.NaN)),
              () => Effect.fail(conflict),
            )
          },
        },
      }
      const store = yield* makeChunkStoreDouble(new Map(), ['0,0'])
      const roster = yield* makeEntityManagerDouble<MobBehaviour>()
      const time = yield* makeTimeService()
      const context: GameplayStageContext = {
        state,
        store: store.api,
        roster: roster.api,
        time,
        vehicles: undefined,
        options: {},
        commit: undefined,
        blockStateWorld: undefined,
      }
      const hungerStage = makeSurvivalHungerStage(context)

      yield* hungerStage.run(DeltaTimeSecs(4))

      expect(yield* Ref.get(frameState.operationFailures)).toStrictEqual([])

      yield* hungerStage.run(DeltaTimeSecs(4))

      expect(yield* Ref.get(frameState.operationFailures)).toMatchObject([{
        _tag: 'Failed',
        operation: 'VitalsOperation',
        subject: 'Vitals',
        error: { _tag: 'BrandError' },
      }])
    }).pipe(Effect.provide(FrameServicesLayer)),
  )

  it.effect('replicated mutations commit owner vitals and do not revive a dead player', () =>
    Effect.gen(function* () {
      const { coordinator, runtime } = yield* makeReplicatedRuntime(vitals({
        healthPoints: EntityHealthPoints(10),
        hungerPoints: HungerPoints(19),
        saturation: FoodSaturation(0),
      }))

      yield* runtime.addExhaustion(0.25)
      expect((yield* runtime.snapshot).vitals.exhaustion).toBe(0.25)
      expect(yield* runtime.eat(1, 0.6)).toMatchObject({
        hungerPoints: 20,
        saturation: 1.2,
      })
      expect(yield* runtime.damage({ amount: 3, cause: 'fall' })).toMatchObject({
        died: false,
        vitals: { healthPoints: 7, lastDamageCause: undefined },
      })
      expect(yield* runtime.heal(2)).toMatchObject({
        healthPoints: 9,
        lastDamageCause: undefined,
      })
      expect(yield* runtime.damage({ amount: 20, cause: 'explosion' })).toMatchObject({
        died: true,
        vitals: { healthPoints: 0, lastDamageCause: 'explosion' },
      })

      const deadBefore = yield* runtime.snapshot
      yield* runtime.addExhaustion(4)
      expect(yield* runtime.eat(4, 0.8)).toStrictEqual(deadBefore.vitals)
      expect(yield* runtime.heal(5)).toMatchObject({
        healthPoints: 0,
        lastDamageCause: 'explosion',
      })
      expect(yield* runtime.damage({ amount: 1, cause: 'mob' })).toMatchObject({
        died: false,
        vitals: { healthPoints: 0, lastDamageCause: 'explosion' },
      })
      expect((yield* coordinator.snapshot(
        REPLICATED_VITALS_OWNER,
        ExperienceOrbVitalsOwnerSnapshotSchema,
      )).state.vitals).toStrictEqual(deadBefore.vitals)
    }),
  )

  it.effect('replicated restore, respawn, and reset clear pending activity at their boundaries', () =>
    Effect.gen(function* () {
      const { coordinator, runtime } = yield* makeReplicatedRuntime(vitals({
        healthPoints: EntityHealthPoints(8),
        hungerPoints: HungerPoints(11),
        saturation: FoodSaturation(1),
      }), 'hard')
      const restored = initial('easy', {
        healthPoints: EntityHealthPoints(12),
        hungerPoints: HungerPoints(10),
        saturation: FoodSaturation(2),
      })

      yield* runtime.submit({ _tag: 'sprint', distance: 20 })
      yield* runtime.restore(restored)
      expect(yield* runtime.snapshot).toStrictEqual(restored)
      expect((yield* runtime.tick(DeltaTimeSecs(0))).exhaustionAdded).toBe(0)
      expect((yield* coordinator.snapshot(
        REPLICATED_VITALS_OWNER,
        ExperienceOrbVitalsOwnerSnapshotSchema,
      )).state.vitals).toStrictEqual(restored.vitals)

      yield* runtime.setDifficulty('peaceful')
      yield* runtime.submit({ _tag: 'attack', count: 10 })
      yield* runtime.respawn
      expect(yield* runtime.snapshot).toStrictEqual({
        version: SURVIVAL_HUNGER_STATE_VERSION,
        difficulty: 'peaceful',
        vitals: SPAWN_PLAYER_VITALS,
      })
      expect((yield* runtime.tick(DeltaTimeSecs(0))).exhaustionAdded).toBe(0)

      yield* runtime.setDifficulty('hard')
      yield* runtime.submit({ _tag: 'mine', blocks: 4 })
      yield* runtime.reset
      expect(yield* runtime.snapshot).toStrictEqual({
        version: SURVIVAL_HUNGER_STATE_VERSION,
        difficulty: DEFAULT_SURVIVAL_DIFFICULTY,
        vitals: SPAWN_PLAYER_VITALS,
      })
      expect((yield* runtime.tick(DeltaTimeSecs(0))).exhaustionAdded).toBe(0)
    }),
  )
})

describe('eating food that leaves a container', () => {
  const stackOf = (item: Parameters<typeof itemStack>[0], count = 1) =>
    Result.getOrThrow(itemStack(item, StackCount(count)))

  const eat = (held: Parameters<typeof itemStack>[0], slots: ReturnType<typeof emptySlots>, slotIndex = 0) =>
    Effect.gen(function* () {
      const store = yield* makeTransactionalChunkStoreDouble(world([]), ['0,0'])
      const roster = yield* makeEntityManagerDouble<MobBehaviour>()
      const inventory = yield* makeInventoryDouble(slots)
      const player = yield* makePlayerServiceDouble()
      const time = yield* makeTimeService()
      const commit = {
        ...(yield* makeGameplayCommitServices(store.api, inventory.api, { vitals: vitals({ hungerPoints: HungerPoints(10) }) })),
        eventBus: { publish: () => Effect.void, events: Stream.empty },
      }
      const state = yield* makeGameplayFrameStateForOwner({
        coordinator: commit.coordinator,
        vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID,
      })
      const stages = gameplayStages(state, store.api, roster.api, inventory.api, player.api, time, undefined, {}, commit)

      yield* requestFoodUse(state, 'eat', held, {
        healthPoints: EntityHealthPoints(20),
        hungerPoints: HungerPoints(10),
        maxHungerPoints: HungerPoints(20),
      }, { _tag: 'Inventory', slotIndex })
      yield* runFrame(stages, DeltaTimeSecs(0))

      const storage = yield* commit.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
      const dropped = yield* commit.coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema)
      return {
        results: yield* drainItemUseResults(state),
        slots: storage.state.inventory.slots.flatMap((slot) => slot === undefined || slot === null ? [] : [[slot.item, Number(slot.count)]]),
        dropped: dropped.state,
      }
    })

  it.effect.each(['mushroom_stew', 'rabbit_stew', 'beetroot_soup'] as const)('returns a bowl after %s', (stew) =>
    Effect.gen(function* () {
      const slots = [...emptySlots()]
      slots[0] = stackOf(stew)

      const eaten = yield* eat(stew, slots)

      expect(eaten.results).toMatchObject([{ action: 'EatFood', success: true, consumedCount: 1 }])
      expect(eaten.slots).toStrictEqual([['bowl', 1]])
    }),
  )

  it.effect('returns a glass bottle next to the remaining honey', () =>
    Effect.gen(function* () {
      const slots = [...emptySlots()]
      slots[0] = stackOf('honey_bottle', 2)

      const eaten = yield* eat('honey_bottle', slots)

      expect(eaten.slots).toStrictEqual([['honey_bottle', 1], ['glass_bottle', 1]])
    }),
  )

  it.effect('drops the glass bottle when the inventory has no room for it', () =>
    Effect.gen(function* () {
      const slots = Array.from({ length: emptySlots().length }, () => stackOf('dirt', 64))
      slots[0] = stackOf('honey_bottle', 2)

      const eaten = yield* eat('honey_bottle', slots)

      expect(eaten.results).toMatchObject([{ action: 'EatFood', success: true, consumedCount: 1 }])
      expect(eaten.slots.filter(([item]) => item === 'glass_bottle')).toStrictEqual([])
      expect(JSON.stringify(eaten.dropped)).toContain('glass_bottle')
    }),
  )

  it.effect.each([0, 20])('takes the food from the eating slot %i', (slotIndex) =>
    Effect.gen(function* () {
      const slots = [...emptySlots()]
      slots[0] = stackOf('bread', 3)
      slots[20] = stackOf('bread', 3)

      const eaten = yield* eat('bread', slots, slotIndex)

      expect(eaten.slots).toStrictEqual([['bread', slotIndex === 0 ? 2 : 3], ['bread', slotIndex === 20 ? 2 : 3]])
    }),
  )

  it.effect('eats nothing when the eating slot no longer holds the food', () =>
    Effect.gen(function* () {
      const slots = [...emptySlots()]
      slots[1] = stackOf('bread', 3)

      const eaten = yield* eat('bread', slots, 0)

      expect(eaten.results).toMatchObject([{ success: false, consumedCount: 0, outcome: { _tag: 'missingItem' } }])
      expect(eaten.slots).toStrictEqual([['bread', 3]])
    }),
  )
})
