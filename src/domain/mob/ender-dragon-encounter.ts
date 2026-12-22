import { Brand, Result, Schema } from 'effect'
import type { DamageAmount, EntityHealthPoints } from '@nerima-games/mc-kernel'
import type { Position3 } from '../interactions/use-eye-of-ender.js'

export const ENDER_DRAGON_MAX_HEALTH = 200
export const ENDER_DRAGON_DEATH_XP = 12_000
export const ENDER_DRAGON_CONTACT_DAMAGE = 10
export const ENDER_DRAGON_BREATH_DAMAGE = 3

export const ENDER_DRAGON_PHASE_DURATION_SECS = {
  circling: 10,
  perching: 4,
  charging: 2,
} as const

export const EnderDragonPhaseSchema: Schema.Codec<
  'circling' | 'perching' | 'charging' | 'dead', unknown
> = Schema.Literals(['circling', 'perching', 'charging', 'dead'])
export type EnderDragonPhase = typeof EnderDragonPhaseSchema.Type

const HealthSchema = Schema.Finite.check(
  Schema.isBetween({ minimum: 0, maximum: ENDER_DRAGON_MAX_HEALTH }),
)
const PhaseTimerSchema = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))

export const EnderDragonEncounterSnapshotSchema: Schema.Codec<{
  readonly phase: EnderDragonPhase
  readonly phaseTimerSecs: number
  readonly health: number
  readonly rewardEmitted: boolean
}, unknown> = Schema.Struct({
  phase: EnderDragonPhaseSchema,
  phaseTimerSecs: PhaseTimerSchema,
  health: HealthSchema,
  rewardEmitted: Schema.Boolean,
})
export type EnderDragonEncounterSnapshot = typeof EnderDragonEncounterSnapshotSchema.Type

export type EnderDragonEncounterEvent =
  | { readonly _tag: 'DragonDamagedByPlayer'; readonly amount: number; readonly remainingHealth: number }
  | { readonly _tag: 'DragonDamagedByCrystal'; readonly amount: DamageAmount; readonly remainingHealth: EntityHealthPoints }
  | { readonly _tag: 'PlayerDamaged'; readonly amount: typeof ENDER_DRAGON_CONTACT_DAMAGE }
  | { readonly _tag: 'ExperienceRewarded'; readonly amount: typeof ENDER_DRAGON_DEATH_XP }
  | { readonly _tag: 'ExitPortalMaterializationRequested'; readonly dimension: 'end' }
  | { readonly _tag: 'DragonEggRewarded'; readonly item: 'dragon_egg'; readonly count: 1 }

export type EnderDragonDamageResult =
  | {
      readonly _tag: 'Applied'
      readonly state: EnderDragonEncounterSnapshot
      readonly events: ReadonlyArray<EnderDragonEncounterEvent>
    }
  | { readonly _tag: 'Rejected'; readonly reason: 'invalid-damage' | 'dragon-defeated' }

const PlayerDamageSchema = Schema.Finite.check(
  Schema.isGreaterThan(0),
  Schema.isLessThanOrEqualTo(ENDER_DRAGON_MAX_HEALTH),
)

export const initialEnderDragonEncounter = (): EnderDragonEncounterSnapshot => ({
  phase: 'circling',
  phaseTimerSecs: 0,
  health: ENDER_DRAGON_MAX_HEALTH,
  rewardEmitted: false,
})

export const decodeEnderDragonEncounterSnapshot = (
  input: unknown,
): EnderDragonEncounterSnapshot | undefined => {
  const decoded = Schema.decodeUnknownResult(EnderDragonEncounterSnapshotSchema)(input)
  if (Result.isFailure(decoded)) return undefined

  const snapshot = decoded.success
  const consistentDeath = snapshot.phase === 'dead'
    ? snapshot.health === 0 && snapshot.rewardEmitted
    : snapshot.health > 0 && !snapshot.rewardEmitted
  const validTimer = snapshot.phase === 'dead'
    ? snapshot.phaseTimerSecs === 0
    : snapshot.phaseTimerSecs < ENDER_DRAGON_PHASE_DURATION_SECS[snapshot.phase]

  return consistentDeath && validTimer ? snapshot : undefined
}

const deathRewards = (): ReadonlyArray<EnderDragonEncounterEvent> => [
  { _tag: 'ExperienceRewarded', amount: ENDER_DRAGON_DEATH_XP },
  { _tag: 'ExitPortalMaterializationRequested', dimension: 'end' },
  { _tag: 'DragonEggRewarded', item: 'dragon_egg', count: 1 },
]

export const damageEnderDragonByPlayer = (
  state: EnderDragonEncounterSnapshot,
  input: unknown,
): EnderDragonDamageResult => {
  const decoded = Schema.decodeUnknownResult(PlayerDamageSchema)(input)
  if (Result.isFailure(decoded)) return { _tag: 'Rejected', reason: 'invalid-damage' }
  if (state.phase === 'dead') return { _tag: 'Rejected', reason: 'dragon-defeated' }

  const amount = decoded.success
  const health = Math.max(0, state.health - amount)
  const damageEvent: EnderDragonEncounterEvent = {
    _tag: 'DragonDamagedByPlayer',
    amount,
    remainingHealth: health,
  }
  if (health > 0) {
    return { _tag: 'Applied', state: { ...state, health }, events: [damageEvent] }
  }

  const next: EnderDragonEncounterSnapshot = {
    phase: 'dead',
    phaseTimerSecs: 0,
    health: 0,
    rewardEmitted: true,
  }
  return {
    _tag: 'Applied',
    state: next,
    events: [damageEvent, ...deathRewards()],
  }
}

const nextPhase = (phase: Exclude<EnderDragonPhase, 'dead'>): Exclude<EnderDragonPhase, 'dead'> => {
  if (phase === 'circling') return 'perching'
  if (phase === 'perching') return 'charging'
  return 'circling'
}

/** Where the dragon flies in `snapshot`'s phase, around `origin`. A dead dragon follows the circling radius. */
export const enderDragonPositionAt = (
  { phase, phaseTimerSecs }: EnderDragonEncounterSnapshot,
  origin: Position3,
): Position3 => {
  const angle = phaseTimerSecs * (phase === 'charging' ? 1.4 : 0.35)
  const radius = phase === 'perching' ? 4 : phase === 'charging' ? 8 : 20
  return {
    x: origin.x + Math.cos(angle) * radius,
    y: origin.y + (phase === 'perching' ? 4 : 12),
    z: origin.z + Math.sin(angle) * radius,
  }
}

export type DragonBreathHitCount =number & Brand.Brand<'DragonBreathHitCount'>
const dragonBreathHitCount = Brand.nominal<DragonBreathHitCount>()

export const enderDragonBreathHits = (state: EnderDragonEncounterSnapshot, deltaSecs: unknown): DragonBreathHitCount => {
  const decodedDelta = Schema.decodeUnknownResult(Schema.Finite)(deltaSecs)
  if (Result.isFailure(decodedDelta) || decodedDelta.success <= 0 || state.phase === 'dead') return dragonBreathHitCount(0)
  let phase = state.phase
  let timer = state.phaseTimerSecs
  let remaining = decodedDelta.success
  let hits = 0
  while (remaining > 0) {
    const elapsed = Math.min(remaining, ENDER_DRAGON_PHASE_DURATION_SECS[phase] - timer)
    if (phase === 'perching') {
      hits += Math.max(0, Math.floor(timer + elapsed - 0.25 + 1e-9) - Math.max(0, Math.floor(timer - 0.25 + 1e-9)))
    }
    remaining -= elapsed
    timer += elapsed
    if (timer >= ENDER_DRAGON_PHASE_DURATION_SECS[phase]) {
      timer = 0
      phase = nextPhase(phase)
    }
  }
  return dragonBreathHitCount(hits)
}

export const advanceEnderDragonEncounter = (
  state: EnderDragonEncounterSnapshot,
  deltaSecs: number,
): readonly [EnderDragonEncounterSnapshot, ReadonlyArray<EnderDragonEncounterEvent>] => {
  if (!Number.isFinite(deltaSecs) || deltaSecs <= 0 || state.phase === 'dead') return [state, []]

  let phase = state.phase
  let timer = state.phaseTimerSecs + deltaSecs
  const events: Array<EnderDragonEncounterEvent> = []
  while (timer >= ENDER_DRAGON_PHASE_DURATION_SECS[phase]) {
    timer -= ENDER_DRAGON_PHASE_DURATION_SECS[phase]
    phase = nextPhase(phase)
    if (phase === 'charging') events.push({ _tag: 'PlayerDamaged', amount: ENDER_DRAGON_CONTACT_DAMAGE })
  }

  return [{ ...state, phase, phaseTimerSecs: timer }, events]
}
