import { ChunkAxis, DeltaTimeSecs, EntityId, WorldIdSchema, WorldPositionSchema } from '@nerima-games/mc-kernel'
import { makeWorldCommitCoordinator, ReplicatedOwnerUnknown } from '@nerima-games/mc-sim'
import { generateEndChunkAt, NoiseSeed } from '@nerima-games/mc-worldgen'
import { describe, expect, it } from '@effect/vitest'
import { Effect, Result, Schema } from 'effect'
import { destroyEndCrystal, endCrystalsForSeed, EndDragonOwnerSnapshotSchema, healEnderDragon, initialEndDragonOwner, registerEndCrystals } from '../src/domain/mob/end-crystals.js'
import { enderDragonBreathHits, initialEnderDragonEncounter } from '../src/domain/mob/ender-dragon-encounter.js'
import { GAMEPLAY_END_DRAGON_OWNER_ID, GAMEPLAY_OWNER_REGISTRATIONS } from '../src/stages/gameplay-owner-registrations.js'
import { makeReplicatedEnderDragonEncounterRuntime } from '../src/stages/ender-dragon-encounter-stage.js'
import { FrameServicesLayer } from './support/frame-services.js'

const position = (x: number, y: number, z: number) =>
  Schema.decodeUnknownSync(WorldPositionSchema)({ dimension: 'end', x, y, z })
const crystal = (id: string, x = 0, y = 0, z = 0) => ({
  id: EntityId(id), position: position(x, y, z), caged: false, destroyed: false,
})

// Every chunk within 64 blocks of the centre, which holds all End spikes.
const markedCrystalCells = (seed: NoiseSeed) => {
  const cells: Array<{ x: number; y: number; z: number }> = []
  for (let cx = -4; cx < 4; cx++) {
    for (let cz = -4; cz < 4; cz++) {
      const chunk = Result.getOrThrow(generateEndChunkAt(seed, ChunkAxis(cx), ChunkAxis(cz)))
      for (const marker of chunk.endFeatureMarkers) {
        if (marker.kind === 'end-crystal') cells.push({ x: marker.at.x, y: marker.at.y, z: marker.at.z })
      }
    }
  }
  return cells
}

describe('End crystals', () => {
  it.each([206, 42])('places one uncaged crystal on every generated End spike for seed %s', (value) => {
    const seed = NoiseSeed(value)
    const crystals = endCrystalsForSeed(seed)
    const cells = markedCrystalCells(seed)
    expect(cells).toHaveLength(10)
    const byId = (left: { id: string }, right: { id: string }) => left.id.localeCompare(right.id)
    expect([...crystals].sort(byId)).toEqual(cells.map(({ x, y, z }) => ({
      id: `end-crystal:${x}:${z}`,
      position: { dimension: 'end', x: x + 0.5, y, z: z + 0.5 },
      caged: false,
    })).sort(byId))
    expect(new Set(crystals.map(({ id }) => id)).size).toBe(10)
    expect(endCrystalsForSeed(seed)).toEqual(crystals)
  })

  it.effect('keeps a destroyed seeded crystal destroyed when the seed is registered again', () =>
    Effect.gen(function* () {
      const coordinator = yield* makeWorldCommitCoordinator({
        world: Schema.decodeUnknownSync(WorldIdSchema)('dragon-seeded-crystals'),
        owners: [{ ownerId: GAMEPLAY_END_DRAGON_OWNER_ID, schema: EndDragonOwnerSnapshotSchema, initialState: initialEndDragonOwner() }],
      })
      const runtime = yield* makeReplicatedEnderDragonEncounterRuntime(coordinator)
      const crystals = endCrystalsForSeed(NoiseSeed(206))
      expect(yield* runtime.registerEndCrystals(crystals)).toEqual({ _tag: 'Applied' })
      const first = crystals[0]!.id
      expect(yield* runtime.destroyEndCrystal(first)).toEqual({ _tag: 'Applied' })
      expect(yield* runtime.registerEndCrystals(endCrystalsForSeed(NoiseSeed(206)))).toEqual({ _tag: 'Applied' })
      const { state } = yield* coordinator.snapshot(GAMEPLAY_END_DRAGON_OWNER_ID, EndDragonOwnerSnapshotSchema)
      expect(state.crystals).toEqual(crystals.map((crystal) => ({ ...crystal, destroyed: crystal.id === first })))
    }),
  )

  it('keeps destroyed crystals destroyed when registration is repeated', () => {
    const initial = [crystal('first')]
    const destroyed = destroyEndCrystal(initial, EntityId('first'))
    expect(destroyed).toEqual([{ ...initial[0], destroyed: true }])
    if (destroyed === undefined) throw new Error('crystal was not destroyed')
    expect(registerEndCrystals(destroyed, [crystal('first'), crystal('second'), crystal('second')])).toEqual([
      { ...initial[0], destroyed: true }, crystal('second'),
    ])
    expect(destroyEndCrystal(destroyed, EntityId('first'))).toBeUndefined()
    expect(destroyEndCrystal([{ ...crystal('caged'), caged: true }], EntityId('caged'))).toBeUndefined()
    expect(destroyEndCrystal(initial, EntityId('unknown'))).toBeUndefined()
    expect(destroyEndCrystal(initial, undefined)).toBeUndefined()
  })

  it.each([
    [32, 32, 32, 101], [33, 0, 0, 100], [0, 33, 0, 100], [0, 0, 33, 100],
    [-32, -32, -32, 101], [-33, 0, 0, 100],
  ])('heals within the 32 block cuboid at %s, %s, %s', (x, y, z, expected) => {
    const dragon = { ...initialEnderDragonEncounter(), health: 100 }
    expect(healEnderDragon(dragon, [crystal('crystal', x, y, z)], position(0, 0, 0), 1).health).toBe(expected)
  })

  it('does not heal without a live crystal and caps healing at maximum health', () => {
    const dragon = { ...initialEnderDragonEncounter(), health: 199 }
    expect(healEnderDragon(dragon, [], position(0, 0, 0), 1).health).toBe(199)
    expect(healEnderDragon(dragon, [{ ...crystal('dead'), destroyed: true }], position(0, 0, 0), 1).health).toBe(199)
    expect(healEnderDragon(dragon, [crystal('live')], position(0, 0, 0), 2).health).toBe(200)
    expect(healEnderDragon(dragon, [{ ...crystal('caged'), caged: true }], position(0, 0, 0), 1).health).toBe(200)
    expect(healEnderDragon(dragon, [crystal('live')], position(0, 0, 0), NaN)).toEqual(dragon)
    expect(healEnderDragon(dragon, [crystal('live')], position(0, 0, 0), 1.5)).toEqual(dragon)
    expect(healEnderDragon(dragon, [crystal('live')], position(0, 0, 0), Infinity)).toEqual(dragon)
    expect(healEnderDragon(dragon, [crystal('live')], position(0, 0, 0), 0)).toEqual(dragon)
    expect(healEnderDragon(dragon, [crystal('live')], position(0, 0, 0), '1')).toEqual(dragon)
    const dead = { phase: 'dead' as const, phaseTimerSecs: 0, health: 0, rewardEmitted: true }
    expect(healEnderDragon(dead, [crystal('live')], position(0, 0, 0), 1)).toEqual(dead)
  })

  it('initializes an absent owner and rejects incomplete or malformed snapshots', () => {
    const registered = GAMEPLAY_OWNER_REGISTRATIONS.find(({ ownerId }) => ownerId === GAMEPLAY_END_DRAGON_OWNER_ID)
    expect(registered?.initialState).toEqual(initialEndDragonOwner())
    const record = crystal('first')
    for (const invalid of [
      {},
      { encounter: { health: 1 } },
      { encounter: { ...initialEnderDragonEncounter(), health: 50 } },
      { encounter: { phase: 'dead', phaseTimerSecs: 0, health: 0, rewardEmitted: true } },
      { encounter: initialEnderDragonEncounter(), crystals: [record, record] },
      { encounter: initialEnderDragonEncounter(), crystals: [{ ...record, position: { ...record.position, dimension: 'overworld' } }] },
      { encounter: initialEnderDragonEncounter(), crystals: [{ ...record, position: { ...record.position, x: NaN } }] },
      { encounter: initialEnderDragonEncounter(), crystals: [record], extra: true },
    ]) expect(Result.isFailure(Schema.decodeUnknownResult(EndDragonOwnerSnapshotSchema)(invalid))).toBe(true)
  })

  it.each([NaN, Infinity, -Infinity])('rejects a non-finite saved crystal coordinate %s', (x) => {
    const saved = { encounter: initialEnderDragonEncounter(), crystals: [{ ...crystal('first'), position: { ...position(0, 0, 0), x } }] }
    expect(Result.isFailure(Schema.decodeUnknownResult(EndDragonOwnerSnapshotSchema)(saved))).toBe(true)
  })

  it('preserves fractional positions in snapshots', () => {
    const saved = { encounter: initialEnderDragonEncounter(), crystals: [crystal('first', 1.5, 64.5, -2.5)] }
    expect(Schema.decodeUnknownSync(EndDragonOwnerSnapshotSchema)(saved)).toEqual(saved)
  })

  it.each([0, -1, NaN, Infinity, '1'])('does not emit breath for delta %s', (dt) => {
    expect(enderDragonBreathHits(initialEnderDragonEncounter(), dt)).toBe(0)
  })

  it('does not emit breath after death', () => {
    expect(enderDragonBreathHits({ phase: 'dead', phaseTimerSecs: 0, health: 0, rewardEmitted: true }, 10)).toBe(0)
  })

  it.effect('commits registration, healing and destruction to the owner and preserves them on restore', () =>
    Effect.gen(function* () {
      const coordinator = yield* makeWorldCommitCoordinator({
        world: Schema.decodeUnknownSync(WorldIdSchema)('dragon-crystal-test'),
        owners: [{ ownerId: GAMEPLAY_END_DRAGON_OWNER_ID, schema: EndDragonOwnerSnapshotSchema, initialState: initialEndDragonOwner() }],
      })
      const runtime = yield* makeReplicatedEnderDragonEncounterRuntime(coordinator)
      expect(yield* runtime.setDragonPosition(position(0, 0, 0))).toBe(true)
      const { destroyed: _destroyed, ...candidate } = crystal('first', 32, 0, 0)
      const beforeRegistration = yield* coordinator.snapshot(GAMEPLAY_END_DRAGON_OWNER_ID, EndDragonOwnerSnapshotSchema)
      expect(yield* runtime.registerEndCrystals([{ ...candidate, caged: 'yes' }])).toEqual({ _tag: 'Rejected', reason: 'invalid' })
      expect(yield* coordinator.snapshot(GAMEPLAY_END_DRAGON_OWNER_ID, EndDragonOwnerSnapshotSchema)).toEqual(beforeRegistration)
      expect(yield* runtime.registerEndCrystals([candidate])).toEqual({ _tag: 'Applied' })
      const caged = { ...candidate, id: EntityId('caged'), caged: true }
      expect(yield* runtime.registerEndCrystals([caged])).toEqual({ _tag: 'Applied' })
      const beforeCaged = yield* coordinator.snapshot(GAMEPLAY_END_DRAGON_OWNER_ID, EndDragonOwnerSnapshotSchema)
      expect(yield* runtime.destroyEndCrystal(caged.id)).toEqual({ _tag: 'Rejected', reason: 'invalid' })
      expect(yield* coordinator.snapshot(GAMEPLAY_END_DRAGON_OWNER_ID, EndDragonOwnerSnapshotSchema)).toEqual(beforeCaged)
      yield* runtime.damageByPlayer(10)
      yield* runtime.drainEvents
      yield* runtime.stage.run(DeltaTimeSecs(0.5))
      expect((yield* runtime.snapshot).health).toBe(191)
      expect(yield* runtime.destroyEndCrystal(EntityId('first'))).toEqual({ _tag: 'Applied' })
      expect((yield* runtime.snapshot).health).toBe(181)
      expect(yield* runtime.drainEvents).toEqual([{ _tag: 'DragonDamagedByCrystal', amount: 10, remainingHealth: 181 }])
      const afterDestruction = yield* coordinator.snapshot(GAMEPLAY_END_DRAGON_OWNER_ID, EndDragonOwnerSnapshotSchema)
      expect(yield* runtime.destroyEndCrystal(EntityId('first'))).toEqual({ _tag: 'Rejected', reason: 'invalid' })
      expect(yield* coordinator.snapshot(GAMEPLAY_END_DRAGON_OWNER_ID, EndDragonOwnerSnapshotSchema)).toEqual(afterDestruction)
      expect(yield* runtime.registerEndCrystals([candidate])).toEqual({ _tag: 'Applied' })
      const saved = yield* coordinator.snapshot(GAMEPLAY_END_DRAGON_OWNER_ID, EndDragonOwnerSnapshotSchema)
      expect(saved.state.crystals).toEqual([{ ...candidate, destroyed: true }, { ...caged, destroyed: false }])
      expect(saved.revision).toBe(afterDestruction.revision)
      const encoded = Schema.encodeUnknownSync(EndDragonOwnerSnapshotSchema)(saved.state)
      const decoded = Schema.decodeUnknownSync(EndDragonOwnerSnapshotSchema)(JSON.parse(JSON.stringify(encoded)))
      expect(decoded).toEqual(saved.state)
      const restoredCoordinator = yield* makeWorldCommitCoordinator({
        world: Schema.decodeUnknownSync(WorldIdSchema)('dragon-crystal-restored'),
        owners: [{ ownerId: GAMEPLAY_END_DRAGON_OWNER_ID, schema: EndDragonOwnerSnapshotSchema, initialState: decoded }],
      })
      expect((yield* restoredCoordinator.snapshot(GAMEPLAY_END_DRAGON_OWNER_ID, EndDragonOwnerSnapshotSchema)).state).toEqual(saved.state)
      yield* runtime.stage.run(DeltaTimeSecs(0.5))
      expect((yield* runtime.snapshot).health).toBe(182)
    }).pipe(Effect.provide(FrameServicesLayer)),
  )

  it.effect('leaves encounter and crystal unchanged when destruction commit fails', () =>
    Effect.gen(function* () {
      const initial = { encounter: { ...initialEnderDragonEncounter(), health: 50 }, crystals: [crystal('first')] }
      const coordinator = yield* makeWorldCommitCoordinator({
        world: Schema.decodeUnknownSync(WorldIdSchema)('dragon-crystal-failed-commit'),
        owners: [{ ownerId: GAMEPLAY_END_DRAGON_OWNER_ID, schema: EndDragonOwnerSnapshotSchema, initialState: initial }],
      })
      const broken = { ...coordinator, commit: () => Effect.fail(new ReplicatedOwnerUnknown({ ownerId: GAMEPLAY_END_DRAGON_OWNER_ID })) }
      const runtime = yield* makeReplicatedEnderDragonEncounterRuntime(broken)
      yield* runtime.setDragonPosition(position(0, 0, 0))
      const before = yield* coordinator.snapshot(GAMEPLAY_END_DRAGON_OWNER_ID, EndDragonOwnerSnapshotSchema)
      expect(yield* runtime.destroyEndCrystal(EntityId('first'))).toEqual({ _tag: 'Rejected', reason: 'unavailable' })
      const { destroyed: _destroyed, ...candidate } = crystal('second')
      expect(yield* runtime.registerEndCrystals([candidate])).toEqual({ _tag: 'Rejected', reason: 'unavailable' })
      expect(yield* coordinator.snapshot(GAMEPLAY_END_DRAGON_OWNER_ID, EndDragonOwnerSnapshotSchema)).toEqual(before)
      expect(yield* runtime.drainEvents).toEqual([])
    }),
  )

  it.effect('rejects requests if the dragon owner cannot be read', () =>
    Effect.gen(function* () {
      const coordinator = yield* makeWorldCommitCoordinator({
        world: Schema.decodeUnknownSync(WorldIdSchema)('dragon-owner-unavailable'),
        owners: [{ ownerId: GAMEPLAY_END_DRAGON_OWNER_ID, schema: EndDragonOwnerSnapshotSchema, initialState: initialEndDragonOwner() }],
      })
      const broken = { ...coordinator, snapshot: () => Effect.fail(new ReplicatedOwnerUnknown({ ownerId: GAMEPLAY_END_DRAGON_OWNER_ID })) }
      const runtime = yield* makeReplicatedEnderDragonEncounterRuntime(broken)
      const { destroyed: _destroyed, ...candidate } = crystal('first')
      expect(yield* runtime.registerEndCrystals([candidate])).toEqual({ _tag: 'Rejected', reason: 'unavailable' })
      expect(yield* runtime.destroyEndCrystal(candidate.id)).toEqual({ _tag: 'Rejected', reason: 'unavailable' })
      expect((yield* coordinator.snapshot(GAMEPLAY_END_DRAGON_OWNER_ID, EndDragonOwnerSnapshotSchema)).state).toEqual(initialEndDragonOwner())
    }),
  )

  it.effect('rejects non-End positions and destroys unlinked crystals without damaging the dragon', () =>
    Effect.gen(function* () {
      const coordinator = yield* makeWorldCommitCoordinator({
        world: Schema.decodeUnknownSync(WorldIdSchema)('dragon-unlinked-crystal'),
        owners: [{ ownerId: GAMEPLAY_END_DRAGON_OWNER_ID, schema: EndDragonOwnerSnapshotSchema, initialState: {
          encounter: { ...initialEnderDragonEncounter(), health: 50 }, crystals: [crystal('first')],
        } }],
      })
      const runtime = yield* makeReplicatedEnderDragonEncounterRuntime(coordinator)
      const overworld = { ...position(0, 0, 0), dimension: 'overworld' }
      expect(yield* runtime.setDragonPosition(overworld)).toBe(false)
      expect(yield* runtime.setPlayerPosition(overworld)).toBe(false)
      expect(yield* runtime.setDragonPosition(null)).toBe(false)
      expect(yield* runtime.setPlayerPosition(null)).toBe(false)
      const { destroyed: _destroyed, ...candidate } = crystal('second')
      expect(yield* runtime.registerEndCrystals([{ ...candidate, position: overworld }])).toEqual({ _tag: 'Rejected', reason: 'invalid' })
      yield* runtime.stage.run(DeltaTimeSecs(0))
      expect(yield* runtime.destroyEndCrystal(EntityId('first'))).toEqual({ _tag: 'Applied' })
      expect((yield* runtime.snapshot).health).toBe(50)
      expect(yield* runtime.drainEvents).toEqual([])
    }).pipe(Effect.provide(FrameServicesLayer)),
  )

  it.effect('links the closest live crystal and switches after its destruction', () =>
    Effect.gen(function* () {
      const coordinator = yield* makeWorldCommitCoordinator({
        world: Schema.decodeUnknownSync(WorldIdSchema)('dragon-nearest-crystal'),
        owners: [{ ownerId: GAMEPLAY_END_DRAGON_OWNER_ID, schema: EndDragonOwnerSnapshotSchema, initialState: {
          encounter: { ...initialEnderDragonEncounter(), health: 100 },
          crystals: [crystal('far', 20), crystal('near', 1)],
        } }],
      })
      const runtime = yield* makeReplicatedEnderDragonEncounterRuntime(coordinator)
      yield* runtime.setDragonPosition(position(0, 0, 0))
      expect(yield* runtime.destroyEndCrystal(EntityId('near'))).toEqual({ _tag: 'Applied' })
      expect((yield* runtime.snapshot).health).toBe(90)
      expect(yield* runtime.destroyEndCrystal(EntityId('far'))).toEqual({ _tag: 'Applied' })
      expect((yield* runtime.snapshot).health).toBe(80)
    }),
  )

  it.effect('does not damage a defeated dragon when a linked crystal is destroyed', () =>
    Effect.gen(function* () {
      const coordinator = yield* makeWorldCommitCoordinator({
        world: Schema.decodeUnknownSync(WorldIdSchema)('dragon-defeated-crystal'),
        owners: [{ ownerId: GAMEPLAY_END_DRAGON_OWNER_ID, schema: EndDragonOwnerSnapshotSchema, initialState: {
          encounter: { phase: 'dead', phaseTimerSecs: 0, health: 0, rewardEmitted: true }, crystals: [crystal('first')],
        } }],
      })
      const runtime = yield* makeReplicatedEnderDragonEncounterRuntime(coordinator)
      yield* runtime.setDragonPosition(position(0, 0, 0))
      expect(yield* runtime.destroyEndCrystal(EntityId('first'))).toEqual({ _tag: 'Applied' })
      expect((yield* runtime.snapshot).health).toBe(0)
      expect(yield* runtime.drainEvents).toEqual([])
    }),
  )

  it.effect('emits the crystal damage and death rewards together for a lethal linked destruction', () =>
    Effect.gen(function* () {
      const coordinator = yield* makeWorldCommitCoordinator({
        world: Schema.decodeUnknownSync(WorldIdSchema)('dragon-crystal-lethal'),
        owners: [{ ownerId: GAMEPLAY_END_DRAGON_OWNER_ID, schema: EndDragonOwnerSnapshotSchema, initialState: {
          encounter: { ...initialEnderDragonEncounter(), health: 10 }, crystals: [crystal('first')],
        } }],
      })
      const runtime = yield* makeReplicatedEnderDragonEncounterRuntime(coordinator)
      yield* runtime.setDragonPosition(position(0, 0, 0))
      expect(yield* runtime.destroyEndCrystal(EntityId('first'))).toEqual({ _tag: 'Applied' })
      expect((yield* runtime.snapshot).phase).toBe('dead')
      expect((yield* runtime.drainEvents).map(({ _tag }) => _tag)).toEqual([
        'DragonDamagedByCrystal', 'ExperienceRewarded', 'ExitPortalMaterializationRequested', 'DragonEggRewarded',
      ])
    }),
  )

  it.effect('heals on the tenth 20 Hz tick and does not heal again on the next tick', () =>
    Effect.gen(function* () {
      const coordinator = yield* makeWorldCommitCoordinator({
        world: Schema.decodeUnknownSync(WorldIdSchema)('dragon-healing-ticks'),
        owners: [{ ownerId: GAMEPLAY_END_DRAGON_OWNER_ID, schema: EndDragonOwnerSnapshotSchema, initialState: {
          encounter: { ...initialEnderDragonEncounter(), health: 100 }, crystals: [crystal('first')],
        } }],
      })
      const runtime = yield* makeReplicatedEnderDragonEncounterRuntime(coordinator)
      yield* runtime.setDragonPosition(position(0, 0, 0))
      for (let tick = 0; tick < 9; tick++) yield* runtime.stage.run(DeltaTimeSecs(0.05))
      expect((yield* runtime.snapshot).health).toBe(100)
      yield* runtime.stage.run(DeltaTimeSecs(0.05))
      expect((yield* runtime.snapshot).health).toBe(101)
      yield* runtime.stage.run(DeltaTimeSecs(0.05))
      expect((yield* runtime.snapshot).health).toBe(101)
    }).pipe(Effect.provide(FrameServicesLayer)),
  )

  it.effect('does not heal an injured dragon when the restored crystal list is empty', () =>
    Effect.gen(function* () {
      const coordinator = yield* makeWorldCommitCoordinator({
        world: Schema.decodeUnknownSync(WorldIdSchema)('dragon-empty-crystals'),
        owners: [{ ownerId: GAMEPLAY_END_DRAGON_OWNER_ID, schema: EndDragonOwnerSnapshotSchema, initialState: {
          encounter: { ...initialEnderDragonEncounter(), health: 100 }, crystals: [],
        } }],
      })
      const runtime = yield* makeReplicatedEnderDragonEncounterRuntime(coordinator)
      yield* runtime.setDragonPosition(position(0, 0, 0))
      yield* runtime.stage.run(DeltaTimeSecs(1))
      expect((yield* runtime.snapshot).health).toBe(100)
    }).pipe(Effect.provide(FrameServicesLayer)),
  )

  it.effect('damages a nearby player during the three breath seconds and not outside the cloud', () =>
    Effect.gen(function* () {
      const coordinator = yield* makeWorldCommitCoordinator({
        world: Schema.decodeUnknownSync(WorldIdSchema)('dragon-breath-test'),
        owners: [{ ownerId: GAMEPLAY_END_DRAGON_OWNER_ID, schema: EndDragonOwnerSnapshotSchema, initialState: initialEndDragonOwner() }],
      })
      const runtime = yield* makeReplicatedEnderDragonEncounterRuntime(coordinator)
      yield* runtime.setDragonPosition(position(0, 64, 0))
      yield* runtime.setPlayerPosition(position(2, 65, 0))
      yield* runtime.stage.run(DeltaTimeSecs(11.24))
      expect(yield* runtime.drainBreathDamage).toBe(0)
      yield* runtime.stage.run(DeltaTimeSecs(0.01))
      expect(yield* runtime.drainBreathDamage).toBe(3)
      yield* runtime.stage.run(DeltaTimeSecs(2))
      expect(yield* runtime.drainBreathDamage).toBe(6)
      yield* runtime.setPlayerPosition(position(2.01, 64, 0))
      yield* runtime.stage.run(DeltaTimeSecs(16))
      expect(yield* runtime.drainBreathDamage).toBe(0)
    }).pipe(Effect.provide(FrameServicesLayer)),
  )
})
