import { Brand, Effect, Ref, Result, Schema } from 'effect'
import { DamageAmountSchema, EntityHealthPoints, EntityIdSchema, WorldIdSchema, WorldPositionSchema, type DeltaTimeSecs, type StageRegistration, type WorldRevision } from '@nerima-games/mc-kernel'
import { makeWorldCommitCoordinator, type WorldCommitCoordinatorApi } from '@nerima-games/mc-sim'
import {
  advanceEnderDragonEncounter,
  damageEnderDragonByPlayer,
  decodeEnderDragonEncounterSnapshot,
  ENDER_DRAGON_BREATH_DAMAGE,
  enderDragonBreathHits,
  type EnderDragonDamageResult,
  type EnderDragonEncounterEvent,
  type EnderDragonEncounterSnapshot,
} from '../domain/mob/ender-dragon-encounter.js'
import {
  EndDragonOwnerSnapshotSchema,
  END_CRYSTAL_HEAL_INTERVAL_SECS,
  END_CRYSTAL_LINKED_DESTRUCTION_DAMAGE,
  destroyEndCrystal,
  healEnderDragon,
  initialEndDragonOwner,
  linkedEndCrystal,
  registerEndCrystals,
} from '../domain/mob/end-crystals.js'
import { GAMEPLAY_END_DRAGON_OWNER_ID } from './gameplay-owner-registrations.js'
import { GAMEPLAY_STAGE_IDS } from './stage-ids.js'

const enderDragonStageId = GAMEPLAY_STAGE_IDS.enderDragon
/** Stage id for the optional End-only dragon encounter. */
export const ENDER_DRAGON_STAGE_ID: string = enderDragonStageId

const CrystalRegistrationSchema = Schema.Array(Schema.Struct({
  id: EntityIdSchema,
  position: WorldPositionSchema,
  caged: Schema.Boolean,
}))

export type EndCrystalRequestResult =
  | { readonly _tag: 'Applied' }
  | { readonly _tag: 'Rejected'; readonly reason: 'invalid' | 'unavailable' }

export type DragonBreathDamage = number & Brand.Brand<'DragonBreathDamage'>
const dragonBreathDamage = Brand.nominal<DragonBreathDamage>()

type RuntimeState = {
  readonly events: ReadonlyArray<EnderDragonEncounterEvent>
  readonly dragonPosition?: typeof WorldPositionSchema.Type
  readonly playerPosition?: typeof WorldPositionSchema.Type
  readonly pendingBreathDamage: number
}

export type EnderDragonEncounterStageApi = {
  readonly stage: StageRegistration
  readonly damageByPlayer: (damage: unknown) => Effect.Effect<EnderDragonDamageResult>
  readonly snapshot: Effect.Effect<EnderDragonEncounterSnapshot>
  readonly restore: (snapshot: unknown) => Effect.Effect<boolean>
  readonly drainEvents: Effect.Effect<ReadonlyArray<EnderDragonEncounterEvent>>
  readonly registerEndCrystals: (crystals: unknown) => Effect.Effect<EndCrystalRequestResult>
  readonly destroyEndCrystal: (id: unknown) => Effect.Effect<EndCrystalRequestResult>
  readonly setDragonPosition: (position: unknown) => Effect.Effect<boolean>
  readonly setPlayerPosition: (position: unknown) => Effect.Effect<boolean>
  readonly drainBreathDamage: Effect.Effect<DragonBreathDamage>
}

const makeOwnerRuntime = (coordinator: WorldCommitCoordinatorApi): Effect.Effect<EnderDragonEncounterStageApi> =>
  Effect.gen(function* () {
    const runtime = yield* Ref.make<RuntimeState>({ events: [], pendingBreathDamage: 0 })
    const read = coordinator.snapshot(GAMEPLAY_END_DRAGON_OWNER_ID, EndDragonOwnerSnapshotSchema)
    const write = (revision: WorldRevision, state: unknown) =>
      coordinator.commit({ expectedRevision: revision, expectedDimensions: [], changes: [{ ownerId: GAMEPLAY_END_DRAGON_OWNER_ID, state }] })
    const stage: StageRegistration = {
      id: enderDragonStageId,
      after: [GAMEPLAY_STAGE_IDS.entities],
      run: (dt: DeltaTimeSecs) => Effect.gen(function* () {
        const owner = yield* Effect.orDie(read)
        const current = yield* Ref.get(runtime)
        const [advanced, events] = advanceEnderDragonEncounter(owner.state.encounter, dt)
        const previousTimer = owner.state.encounter.phaseTimerSecs
        const steps = Math.floor((previousTimer + dt + 1e-9) / END_CRYSTAL_HEAL_INTERVAL_SECS) - Math.floor((previousTimer + 1e-9) / END_CRYSTAL_HEAL_INTERVAL_SECS)
        const encounter = current.dragonPosition === undefined ? advanced
          : healEnderDragon(advanced, owner.state.crystals, current.dragonPosition, steps)
        const withinBreath = current.dragonPosition !== undefined && current.playerPosition !== undefined &&
          Math.hypot(current.playerPosition.x - current.dragonPosition.x, current.playerPosition.z - current.dragonPosition.z) <= 2 &&
          Math.abs(current.playerPosition.y - current.dragonPosition.y) <= 1
        const breathDamage = withinBreath ? enderDragonBreathHits(owner.state.encounter, dt) * ENDER_DRAGON_BREATH_DAMAGE : 0
        yield* Effect.orDie(write(owner.revision, { ...owner.state, encounter }))
        yield* Ref.update(runtime, (state) => ({ ...state, events: [...state.events, ...events], pendingBreathDamage: state.pendingBreathDamage + breathDamage }))
      }),
    }
    return {
      stage,
      damageByPlayer: (damage) => Effect.gen(function* () {
        const owner = yield* Effect.orDie(read)
        const result = damageEnderDragonByPlayer(owner.state.encounter, damage)
        if (result._tag === 'Rejected') return result
        yield* Effect.orDie(write(owner.revision, { ...owner.state, encounter: result.state }))
        yield* Ref.update(runtime, (state) => ({ ...state, events: [...state.events, ...result.events] }))
        return result
      }),
      snapshot: Effect.map(Effect.orDie(read), ({ state }) => ({ ...state.encounter })),
      restore: (input) => Effect.gen(function* () {
        const encounter = decodeEnderDragonEncounterSnapshot(input)
        if (encounter === undefined) return false
        const owner = yield* Effect.orDie(read)
        yield* Effect.orDie(write(owner.revision, { ...owner.state, encounter }))
        yield* Ref.update(runtime, (current) => ({ ...current, events: [], pendingBreathDamage: 0 }))
        return true
      }),
      drainEvents: Ref.modify(runtime, (current) => [current.events, { ...current, events: [] }]),
      registerEndCrystals: (input) => Effect.gen(function* () {
        const decoded = Schema.decodeUnknownResult(CrystalRegistrationSchema)(input, { onExcessProperty: 'error' })
        if (Result.isFailure(decoded) || decoded.success.some(({ position }) => position.dimension !== 'end')) {
          return { _tag: 'Rejected', reason: 'invalid' } as const
        }
        const owner = yield* Effect.result(read)
        if (Result.isFailure(owner)) return { _tag: 'Rejected', reason: 'unavailable' } as const
        const crystals = registerEndCrystals(owner.success.state.crystals, decoded.success.map((crystal) => ({ ...crystal, destroyed: false })))
        if (crystals.length === owner.success.state.crystals.length) return { _tag: 'Applied' } as const
        const committed = yield* Effect.result(write(owner.success.revision, { ...owner.success.state, crystals }))
        return Result.isFailure(committed) ? { _tag: 'Rejected', reason: 'unavailable' } as const : { _tag: 'Applied' } as const
      }),
      destroyEndCrystal: (id) => Effect.gen(function* () {
        const owner = yield* Effect.result(read)
        if (Result.isFailure(owner)) return { _tag: 'Rejected', reason: 'unavailable' } as const
        const crystals = destroyEndCrystal(owner.success.state.crystals, id)
        if (crystals === undefined) return { _tag: 'Rejected', reason: 'invalid' } as const
        const current = yield* Ref.get(runtime)
        const linked = current.dragonPosition === undefined ? undefined : linkedEndCrystal(owner.success.state.crystals, current.dragonPosition)
        const damage = linked?.id === id
          ? damageEnderDragonByPlayer(owner.success.state.encounter, END_CRYSTAL_LINKED_DESTRUCTION_DAMAGE)
          : undefined
        const encounter = damage?._tag === 'Applied' ? damage.state : owner.success.state.encounter
        const committed = yield* Effect.result(write(owner.success.revision, { encounter, crystals }))
        if (Result.isFailure(committed)) return { _tag: 'Rejected', reason: 'unavailable' } as const
        if (damage?._tag === 'Applied') {
          const events = damage.events.map((event): EnderDragonEncounterEvent => event._tag === 'DragonDamagedByPlayer'
            ? { ...event, _tag: 'DragonDamagedByCrystal', amount: Schema.decodeUnknownSync(DamageAmountSchema)(event.amount), remainingHealth: EntityHealthPoints(event.remainingHealth) }
            : event)
          yield* Ref.update(runtime, (state) => ({ ...state, events: [...state.events, ...events] }))
        }
        return { _tag: 'Applied' } as const
      }),
      setDragonPosition: (input) => Effect.gen(function* () {
        const decoded = Schema.decodeUnknownResult(WorldPositionSchema)(input, { onExcessProperty: 'error' })
        if (Result.isFailure(decoded) || decoded.success.dimension !== 'end') return false
        yield* Ref.update(runtime, (current) => ({ ...current, dragonPosition: decoded.success }))
        return true
      }),
      setPlayerPosition: (input) => Effect.gen(function* () {
        const decoded = Schema.decodeUnknownResult(WorldPositionSchema)(input, { onExcessProperty: 'error' })
        if (Result.isFailure(decoded) || decoded.success.dimension !== 'end') return false
        yield* Ref.update(runtime, (current) => ({ ...current, playerPosition: decoded.success }))
        return true
      }),
      drainBreathDamage: Ref.modify(runtime, (current) => [dragonBreathDamage(current.pendingBreathDamage), { ...current, pendingBreathDamage: 0 }]),
    }
  })

export const makeReplicatedEnderDragonEncounterRuntime: (coordinator: WorldCommitCoordinatorApi) => Effect.Effect<EnderDragonEncounterStageApi> = makeOwnerRuntime

/** Allocate encounter state for a host that gates the stage by the active dimension. */
export const makeEnderDragonEncounterRuntime: Effect.Effect<EnderDragonEncounterStageApi> = Effect.gen(function* () {
  const coordinator = yield* Effect.orDie(makeWorldCommitCoordinator({
    world: Schema.decodeUnknownSync(WorldIdSchema)('ender-dragon-encounter'),
    owners: [{ ownerId: GAMEPLAY_END_DRAGON_OWNER_ID, schema: EndDragonOwnerSnapshotSchema, initialState: initialEndDragonOwner() }],
  }))
  return yield* makeOwnerRuntime(coordinator)
})

/** The standalone encounter exists only in the End; other dimensions are rejected. */
export const makeEnderDragonEncounterStage = (
  dimension: unknown,
): Effect.Effect<EnderDragonEncounterStageApi | undefined> =>
  dimension === 'end' ? makeEnderDragonEncounterRuntime : Effect.succeed(undefined)
