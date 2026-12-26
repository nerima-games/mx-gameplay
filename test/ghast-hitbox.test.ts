import { describe, expect, it } from '@effect/vitest'
import { AttackRangeDistance, EntityHealthPoints, EntityId, EntityKind, NonNegativeTickCount, SimulationTickSchema, DimensionIdSchema } from '@nerima-games/mc-kernel'
import { Result, Schema } from 'effect'
import { meleeTarget } from '../src/domain/interactions/melee-attack'
import { prepareBowAction } from '../src/domain/interactions/draw-bow'
import { prepareBowShot, shotTarget } from '../src/domain/interactions/bow-shot'
import { initialAnimalState, initialEcosystemMobState } from '../src/domain/mob/mob-ecosystem'
import { hostileMobSnapshot } from '../src/domain/entities/mob-frame'
import { entityHitboxDimensionsOf } from '../src/index'
import { position } from './support/coordinate-fixtures'

const ghast = {
  id: EntityId('ghast'), kind: EntityKind('ghast'),
  feetPosition: position(1.8, 64, -4), healthPoints: EntityHealthPoints(20), behaviour: undefined,
}
const origin = position(0, 65, 0)
const direction = position(0, 0, -1)
const request = { origin, direction, reach: AttackRangeDistance(3), damage: 1 }

// Java Edition 1.21.4 entity dimensions from minecraft-data's entities.json.
const javaMobDimensions = [
  ['allay', 0.35, 0.6],
  ['armadillo', 0.7, 0.65],
  ['axolotl', 0.75, 0.42],
  ['bat', 0.5, 0.9],
  ['camel', 1.7, 2.375],
  ['cat', 0.6, 0.7],
  ['chicken', 0.4, 0.7],
  ['cod', 0.5, 0.3],
  ['cow', 0.9, 1.4],
  ['dolphin', 0.9, 0.6],
  ['donkey', 1.3964844, 1.5],
  ['fox', 0.6, 0.7],
  ['frog', 0.5, 0.5],
  ['glow_squid', 0.8, 0.8],
  ['horse', 1.3964844, 1.6],
  ['mooshroom', 0.9, 1.4],
  ['mule', 1.3964844, 1.6],
  ['ocelot', 0.6, 0.7],
  ['parrot', 0.5, 0.9],
  ['pig', 0.9, 0.9],
  ['pufferfish', 0.7, 0.7],
  ['rabbit', 0.4, 0.5],
  ['salmon', 0.7, 0.4],
  ['sheep', 0.9, 1.3],
  ['skeleton_horse', 1.3964844, 1.6],
  ['sniffer', 1.9, 1.75],
  ['squid', 0.8, 0.8],
  ['strider', 0.9, 1.7],
  ['tadpole', 0.4, 0.3],
  ['tropical_fish', 0.5, 0.4],
  ['turtle', 1.2, 0.4],
  ['villager', 0.6, 1.95],
  ['wandering_trader', 0.6, 1.95],
  ['zombie_horse', 1.3964844, 1.6],
  ['bee', 0.7, 0.6],
  ['cave_spider', 0.7, 0.5],
  ['enderman', 0.6, 2.9],
  ['goat', 0.9, 1.3],
  ['iron_golem', 1.4, 2.7],
  ['llama', 0.9, 1.87],
  ['trader_llama', 0.9, 1.87],
  ['panda', 1.3, 1.25],
  ['piglin', 0.6, 1.95],
  ['polar_bear', 1.4, 1.4],
  ['snow_golem', 0.7, 1.9],
  ['spider', 1.4, 0.9],
  ['wolf', 0.6, 0.85],
  ['zombified_piglin', 0.6, 1.95],
  ['blaze', 0.6, 1.8],
  ['bogged', 0.6, 1.99],
  ['breeze', 0.6, 1.77],
  ['creeper', 0.6, 1.7],
  ['drowned', 0.6, 1.95],
  ['elder_guardian', 1.9975, 1.9975],
  ['endermite', 0.4, 0.3],
  ['evoker', 0.6, 1.95],
  ['ghast', 4, 4],
  ['giant', 3.6, 12],
  ['guardian', 0.85, 0.85],
  ['hoglin', 1.3964844, 1.4],
  ['husk', 0.6, 1.95],
  ['magma_cube', 0.52, 0.52],
  ['phantom', 0.9, 0.5],
  ['piglin_brute', 0.6, 1.95],
  ['pillager', 0.6, 1.95],
  ['ravager', 1.95, 2.2],
  ['shulker', 1, 1],
  ['silverfish', 0.4, 0.3],
  ['skeleton', 0.6, 1.99],
  ['slime', 0.52, 0.52],
  ['stray', 0.6, 1.99],
  ['vex', 0.4, 0.8],
  ['vindicator', 0.6, 1.95],
  ['warden', 0.9, 2.9],
  ['witch', 0.6, 1.95],
  ['wither_skeleton', 0.7, 2.4],
  ['zoglin', 1.3964844, 1.4],
  ['zombie', 0.6, 1.95],
  ['zombie_villager', 0.6, 1.95],
  ['ender_dragon', 16, 8],
  ['wither', 0.9, 3.5],
] as const

describe('mob body targeting', () => {
  it('misses above or beside a baby while hitting its body', () => {
    const calf = {
      ...ghast,
      kind: EntityKind('cow'),
      feetPosition: position(0, 64, -2),
      behaviour: { ...initialEcosystemMobState(), animal: { ...initialAnimalState(), growthTicks: NonNegativeTickCount(1) } },
    }
    expect(entityHitboxDimensionsOf(calf.kind)).toMatchObject({ width: 0.9, height: 1.4 })
    expect(entityHitboxDimensionsOf(calf.kind, calf.behaviour)).toMatchObject({ width: 0.45, height: 0.7 })
    const hit = position(0.2, 64.6, 0)
    const above = position(0, 64.8, 0)
    const beside = position(0.3, 64.6, 0)
    for (const target of [calf, { ...calf, behaviour: hostileMobSnapshot(calf.behaviour) }]) {
      for (const eye of [above, beside]) {
        expect(shotTarget([target], eye, 0, 0, -1)).toBeUndefined()
        expect(Result.getOrThrow(meleeTarget([target], { ...request, origin: eye }))).toBeUndefined()
      }
      expect(shotTarget([target], hit, 0, 0, -1)?.id).toBe(target.id)
      expect(Result.getOrThrow(meleeTarget([target], { ...request, origin: hit }))?.id).toBe(target.id)
    }
  })

  it.each(javaMobDimensions)('hits inside the Java body of %s', (kind, width, height) => {
    const target = {
      ...ghast,
      id: EntityId(kind),
      kind: EntityKind(kind),
      feetPosition: position(0, 64, -(2 + width / 2)),
    }
    const eye = position(width * 0.49, 64 + height * 0.9, 0)
    expect(shotTarget([target], eye, 0, 0, -1)?.id).toBe(target.id)
    expect(Result.getOrThrow(meleeTarget([target], { ...request, origin: eye }))?.id).toBe(target.id)
  })

  it('hits the edge of a ghast at its near face', () => {
    expect(Result.getOrThrow(meleeTarget([ghast], request))?.distance).toBe(2)
    expect(shotTarget([ghast], origin, 0, 0, -1)?.distance).toBe(2)
  })

  it('hits at distance zero when the eye is inside the body', () => {
    const inside = { ...ghast, feetPosition: position(1.8, 64, 1.8) }
    expect(Result.getOrThrow(meleeTarget([inside], request))?.distance).toBe(0)
    expect(shotTarget([inside], origin, 0, 0, -1)?.distance).toBe(0)
  })

  it('rejects targets beyond reach and those behind a block', () => {
    const far = { ...ghast, feetPosition: position(0, 64, -5.01) }
    expect(Result.getOrThrow(meleeTarget([far], request))).toBeUndefined()
    expect(shotTarget([far], origin, 0, 0, -1, 3)).toBeUndefined()
    const edge = { ...ghast, feetPosition: position(0, 64, -5) }
    expect(Result.getOrThrow(meleeTarget([edge], request))?.distance).toBe(3)
    expect(shotTarget([edge], origin, 0, 0, -1, 3)?.distance).toBe(3)
    expect(Result.getOrThrow(meleeTarget([ghast], { ...request, hitDistance: 1 }))).toBeUndefined()
    expect(Result.getOrThrow(meleeTarget([ghast], { ...request, hitDistance: 2 }))).toBeUndefined()
  })

  it('checks terrain only up to the near face and uses the pose direction', () => {
    const actor = EntityId('archer')
    const intent = { _tag: 'BowAction', actor, action: 'release' } as const
    const tick = Schema.decodeUnknownSync(SimulationTickSchema)(20)
    const charge = Result.getOrThrow(prepareBowAction(intent, tick, { actor, startedAt: Schema.decodeUnknownSync(SimulationTickSchema)(0) }))
    const pose = { feetPosition: position(0, 63.38, 0), yawRadians: 0, pitchRadians: 0 }
    const dimension = Schema.decodeUnknownSync(DimensionIdSchema)('overworld')
    const blocked = prepareBowShot(intent, charge, pose, dimension, tick, [ghast], (_x, _y, z) => z === -1)
    const behindFace = prepareBowShot(intent, charge, pose, dimension, tick, [ghast], (_x, _y, z) => z === -4)
    expect(Result.isFailure(blocked) && blocked.failure).toBe('blocked-by-terrain')
    expect(Result.isSuccess(behindFace) && behindFace.success.target.distance).toBe(2)
  })
})
