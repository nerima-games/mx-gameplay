import { describe, expect, it } from '@effect/vitest'
import { AttackRangeDistance, EntityHealthPoints, EntityId, EntityKind, SimulationTickSchema, DimensionIdSchema } from '@nerima-games/mc-kernel'
import { Result, Schema } from 'effect'
import { meleeTarget } from '../src/domain/interactions/melee-attack'
import { prepareBowAction } from '../src/domain/interactions/draw-bow'
import { prepareBowShot, shotTarget } from '../src/domain/interactions/bow-shot'
import { position } from './support/coordinate-fixtures'

const ghast = {
  id: EntityId('ghast'), kind: EntityKind('ghast'),
  feetPosition: position(1.8, 64, -4), healthPoints: EntityHealthPoints(20), behaviour: undefined,
}
const origin = position(0, 65, 0)
const direction = position(0, 0, -1)
const request = { origin, direction, reach: AttackRangeDistance(3), damage: 1 }

describe('mob body targeting', () => {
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
