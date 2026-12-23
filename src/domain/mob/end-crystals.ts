import { EntityId, EntityIdSchema, WorldPositionSchema } from '@nerima-games/mc-kernel'
import { endFeaturePlanForSeed, type NoiseSeed } from '@nerima-games/mc-worldgen'
import { Result, Schema, SchemaParser } from 'effect'
import {
  ENDER_DRAGON_MAX_HEALTH,
  EnderDragonEncounterSnapshotSchema,
  decodeEnderDragonEncounterSnapshot,
  initialEnderDragonEncounter,
  type EnderDragonEncounterSnapshot,
} from './ender-dragon-encounter.js'

export const END_CRYSTAL_HEAL_RANGE = 32
export const END_CRYSTAL_HEAL_INTERVAL_SECS = 0.5
export const END_CRYSTAL_LINKED_DESTRUCTION_DAMAGE = 10
const PositiveHealingStepsSchema = Schema.Int.check(Schema.isGreaterThan(0))

export type EndCrystal = Readonly<{
  id: EntityId
  position: typeof WorldPositionSchema.Type
  caged: boolean
  destroyed: boolean
}>

export const EndCrystalSchema: Schema.Codec<EndCrystal, unknown> = Schema.Struct({
  id: EntityIdSchema,
  position: WorldPositionSchema,
  caged: Schema.Boolean,
  destroyed: Schema.Boolean,
})
export type EndDragonOwnerSnapshot = Readonly<{
  encounter: EnderDragonEncounterSnapshot
  crystals: ReadonlyArray<EndCrystal>
}>

const EndDragonOwnerFieldsSchema: Schema.Codec<EndDragonOwnerSnapshot, unknown> = Schema.Struct({
  encounter: EnderDragonEncounterSnapshotSchema,
  crystals: Schema.Array(EndCrystalSchema),
}).check(Schema.makeFilter(({ encounter, crystals }) =>
  decodeEnderDragonEncounterSnapshot(encounter) !== undefined &&
  new Set(crystals.map(({ id }) => id)).size === crystals.length &&
  crystals.every(({ position }) => position.dimension === 'end')))

export const initialEndDragonOwner = (): EndDragonOwnerSnapshot => ({
  encounter: initialEnderDragonEncounter(),
  crystals: [],
})

export const EndDragonOwnerSnapshotSchema: Schema.Codec<EndDragonOwnerSnapshot, unknown> =
  Schema.declareConstructor<EndDragonOwnerSnapshot, unknown>()([EndDragonOwnerFieldsSchema], ([inner]) =>
    (input, _ast, options) => {
      return SchemaParser.decodeUnknownEffect(inner)(input, {
        ...options, onExcessProperty: 'error',
      })
    },
  )

/**
 * The crystals of the End spikes that mc-worldgen builds for `seed`, ready for registration.
 * A position is the centre of the crystal's bottom face. An id names the spike by its column,
 * so a saved id keeps naming the same spike if the order of the spikes changes.
 */
export const endCrystalsForSeed = (seed: NoiseSeed): ReadonlyArray<Omit<EndCrystal, 'destroyed'>> =>
  endFeaturePlanForSeed(seed).spikes.map(({ centerX, centerZ, height }) => ({
    id: EntityId(`end-crystal:${centerX}:${centerZ}`),
    position: Schema.decodeUnknownSync(WorldPositionSchema)(
      { dimension: 'end', x: centerX + 0.5, y: height + 1, z: centerZ + 0.5 }),
    caged: false,
  }))

export const registerEndCrystals = (
  current: ReadonlyArray<EndCrystal>,
  candidates: ReadonlyArray<EndCrystal>,
): ReadonlyArray<EndCrystal> => {
  const registered = new Set(current.map(({ id }) => id))
  const result = [...current]
  for (const crystal of candidates) {
    if (!registered.has(crystal.id)) {
      result.push(crystal)
      registered.add(crystal.id)
    }
  }
  return result
}

export const destroyEndCrystal = (
  crystals: ReadonlyArray<EndCrystal>,
  id: unknown,
): ReadonlyArray<EndCrystal> | undefined => {
  const decoded = Schema.decodeUnknownResult(EntityIdSchema)(id)
  if (Result.isFailure(decoded)) return undefined
  const target = crystals.find((crystal) => crystal.id === decoded.success)
  if (target === undefined || target.caged || target.destroyed) return undefined
  return crystals.map((crystal) => crystal.id === target.id ? { ...crystal, destroyed: true } : crystal)
}

export const healEnderDragon = (
  encounter: EnderDragonEncounterSnapshot,
  crystals: ReadonlyArray<EndCrystal>,
  dragonPosition: typeof WorldPositionSchema.Type,
  healingSteps: unknown,
): EnderDragonEncounterSnapshot => {
  const steps = Schema.decodeUnknownResult(PositiveHealingStepsSchema)(healingSteps)
  if (encounter.phase === 'dead' || Result.isFailure(steps)) return encounter
  const nearby = linkedEndCrystal(crystals, dragonPosition) !== undefined
  return nearby
    ? { ...encounter, health: Math.min(ENDER_DRAGON_MAX_HEALTH, encounter.health + steps.success) }
    : encounter
}

export const linkedEndCrystal = (
  crystals: ReadonlyArray<EndCrystal>,
  dragonPosition: typeof WorldPositionSchema.Type,
): EndCrystal | undefined => {
  const nearby = crystals.filter(({ position, destroyed }) => !destroyed &&
    position.dimension === dragonPosition.dimension &&
    Math.abs(position.x - dragonPosition.x) <= END_CRYSTAL_HEAL_RANGE &&
    Math.abs(position.y - dragonPosition.y) <= END_CRYSTAL_HEAL_RANGE &&
    Math.abs(position.z - dragonPosition.z) <= END_CRYSTAL_HEAL_RANGE)
  return nearby.reduce<EndCrystal | undefined>((closest, crystal) => {
    const distance = (candidate: EndCrystal) => Math.hypot(
      candidate.position.x - dragonPosition.x,
      candidate.position.y - dragonPosition.y,
      candidate.position.z - dragonPosition.z,
    )
    return closest === undefined || distance(crystal) < distance(closest) ? crystal : closest
  }, undefined)
}
