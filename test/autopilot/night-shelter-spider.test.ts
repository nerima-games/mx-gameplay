import { describe, expect, it } from '@effect/vitest'
import { EntityHealthPoints, InterpolationFraction } from '@nerima-games/mc-kernel'
import { EntityKind } from '@nerima-games/mc-sim'
import { Effect, Ref } from 'effect'
import { isShelterSealed } from '../../apps/progression-bot/night-branches.js'
import { constructShelter } from '../../scripts/balance/shelter.js'
import { initialBehaviourOfKind } from '../../src/domain/entities/mob-frame.js'
import { position } from '../support/coordinate-fixtures.js'
import { idle, spawn } from '../support/night-shelter-reach.js'
import { openPlainsWorld } from '../support/plains-flat-source.js'

describe('shelter reach', () => {
  it.effect('keeps spider at offset 3 from reaching the player', () => Effect.gen(function* () {
    const world = yield* openPlainsWorld(1)
    const shelter = yield* constructShelter(world.runtime, world.store)
    if (shelter.status !== 'closed') return yield* Effect.fail(new Error(shelter.reason))
    const p = shelter.position
    yield* world.world.time.setTimeOfDay(InterpolationFraction(0.6))
    yield* spawn(world, { kind: EntityKind('spider'), feetPosition: position(p.x + 3 + 0.5, p.y + 3, p.z + 0.5), healthPoints: EntityHealthPoints(20), behaviour: initialBehaviourOfKind(EntityKind('spider')) })
    for (let i = 0; i < 400; i += 1) yield* world.runtime.tick(idle)
    expect(yield* Ref.get(world.runtime.state.playerDamages)).toHaveLength(0)
    expect(yield* isShelterSealed(world.store, p)).toBe(true)
  }), 900_000)
})
