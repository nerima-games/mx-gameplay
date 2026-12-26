import { describe, expect, it } from '@effect/vitest'
import { Effect, Result, Schema } from 'effect'
import { initialEndDragonOwner } from '../src/domain/mob/end-crystals.js'
import { ProjectileIdSchema, SimulationTickSchema, WorldIdSchema } from '@nerima-games/mc-kernel'
import {
  EntityId,
  EntityKind,
  EntityHealthPoints,
  EntitySerial,
  makeTntService,
  makeWorldCommitCoordinator,
  PROJECTILE_REPLICATED_OWNER_ID,
  TNT_REPLICATED_OWNER_ID,
  TntServiceSnapshotSchema,
  MobMovementStateSchema,
  WorldCommitCoordinator,
} from '@nerima-games/mc-sim'
import {
  GAMEPLAY_ENTITIES_OWNER_ID,
  GAMEPLAY_END_DRAGON_OWNER_ID,
  GAMEPLAY_FISHING_OWNER_ID,
  GAMEPLAY_OWNER_REGISTRATIONS,
  GameplayEntityRosterSchema,
  GameplayMobBehaviourSchema,
  gameplayOwnerRegistrations,
  restoreGameplayEntityMetadata,
  type GameplayOwnerInitialState,
} from '../src/stages/gameplay-owner-registrations.js'

describe('gameplay replicated owner registrations', () => {
  it('restores the dragon owner from the endDragon initial state', () => {
    const initial = initialEndDragonOwner()
    const saved = { ...initial, encounter: { ...initial.encounter, health: 50 } }
    const owners = Result.getOrThrow(gameplayOwnerRegistrations({ endDragon: saved }))
    expect(owners.find(({ ownerId }) => ownerId === GAMEPLAY_END_DRAGON_OWNER_ID)?.initialState).toEqual(saved)
  })
  it('reads old animal behaviour and round trips the animal state through its owner', () => {
    const behaviour = { _tag: 'EcosystemMob', attackCooldownTicks: 0, motionPhase: 0, provoked: false }
    const entity = { id: 'cow-0', kind: 'cow', dimension: 'overworld', feetPosition: { x: 0, y: 64, z: 0 }, healthPoints: 10, behaviour }
    const decode = Schema.decodeUnknownSync(GameplayEntityRosterSchema)
    const legacy = decode({ entities: [entity], nextSerial: 1 })
    expect(legacy.entities[0]?.behaviour).not.toHaveProperty('animal')
    expect(Result.isSuccess(gameplayOwnerRegistrations({ entities: legacy }))).toBe(true)
    expect(Result.getOrThrow(restoreGameplayEntityMetadata(legacy, legacy, 'overworld'))).toEqual(legacy)
    const animal = { growthTicks: 12000, loveTicks: 30, breedingCooldownTicks: 400, sheared: false }
    const saved = decode({ entities: [{ ...entity, behaviour: { ...behaviour, animal } }], nextSerial: 1 })
    const restored = decode(JSON.parse(JSON.stringify(saved)))
    expect(Result.getOrThrow(restoreGameplayEntityMetadata(restored, restored, 'overworld')).entities[0]?.behaviour).toMatchObject({ animal })
    expect(Result.isSuccess(gameplayOwnerRegistrations({ entities: restored }))).toBe(true)
    for (const invalid of [
      { ...animal, growthTicks: -1 }, { ...animal, growthTicks: 24001 },
      { ...animal, loveTicks: 601 }, { ...animal, breedingCooldownTicks: 6001 },
      { ...animal, sheared: 'yes' },
    ]) {
      expect(() => decode({ entities: [{ ...entity, behaviour: { ...behaviour, animal: invalid } }], nextSerial: 1 })).toThrow()
    }
  })
  it('restores shulker bullet tracking and rejects invalid tracking entries', () => {
    const decode = Schema.decodeUnknownSync(GameplayEntityRosterSchema)
    const id = 'mx-gameplay:mob:shulker-bullet:shulker:1'
    const state = { target: 'mx-gameplay:player-avatar', steps: 10, direction: 'west', lastSteeredTick: 1 }
    const legacy = decode({ entities: [], nextSerial: 0 })
    expect(legacy.shulkerBulletTracking).toBeUndefined()
    const saved = decode({ entities: [], nextSerial: 0, shulkerBulletTracking: { [id]: state } })
    const restored = decode(JSON.parse(JSON.stringify(saved)))
    expect(restored.shulkerBulletTracking).toEqual({ [id]: state })
    expect(Result.getOrThrow(restoreGameplayEntityMetadata(legacy, restored, 'end')).shulkerBulletTracking)
      .toEqual({ [id]: state })
    for (const invalid of [{ ...state, steps: -1 }, { ...state, direction: 'diagonal' }, { ...state, lastSteeredTick: -1 }, { ...state, target: 'missing' }]) {
      expect(() => decode({ entities: [], nextSerial: 0, shulkerBulletTracking: { [id]: invalid } })).toThrow()
    }
    expect(gameplayOwnerRegistrations({ entities: saved })).toMatchObject({
      _tag: 'Failure', failure: { _tag: 'InvalidGameplayOwnerInitialState', field: 'entities' },
    })
  })
  it('reads a legacy shulker and persists its shell and cooldown', () => {
    const entity = { id: 'shulker-0', kind: 'shulker', dimension: 'end',
      feetPosition: { x: 0, y: 64, z: 0 }, healthPoints: 30,
      behaviour: { _tag: 'HostileMob', ageTicks: 0, persistent: false, named: false, tamed: false } }
    const decode = Schema.decodeUnknownSync(GameplayEntityRosterSchema)
    const legacy = decode({ entities: [entity], nextSerial: 1 })
    expect(legacy.entities[0]?.behaviour).toEqual(entity.behaviour)
    const shulker = { shell: { _tag: 'Opening', openedTicks: 7 }, cooldownTicks: 12, damaged: false }
    const saved = decode({ entities: [{ ...entity, behaviour: { ...entity.behaviour, shulker } }], nextSerial: 1 })
    expect(saved.entities[0]?.behaviour).toMatchObject({ shulker })
    for (const invalid of [
      null,
      { ...shulker, cooldownTicks: -1 },
      { ...shulker, shell: null },
      { ...shulker, shell: { _tag: 'Opening', openedTicks: 20 } },
      { ...shulker, damaged: undefined },
      { ...shulker, extra: true },
    ]) expect(() => decode({ entities: [{ ...entity, behaviour: { ...entity.behaviour, shulker: invalid } }], nextSerial: 1 })).toThrow()
  })

  it('reads legacy bee and projectile saves and preserves a saved sting countdown', () => {
    const behaviour = { _tag: 'EcosystemMob', attackCooldownTicks: 0, motionPhase: 0, provoked: false }
    const entity = { id: 'bee-0', kind: 'bee', dimension: 'overworld', feetPosition: { x: 0, y: 64, z: 0 }, healthPoints: 10, behaviour }
    const pending = { id: 'mx-gameplay:mob:arrow:skeleton:0', source: 'skeleton', kind: 'skeleton',
      hit: { kind: 'block', point: { dimension: 'overworld', x: 0, y: 64, z: 0 } } }
    const decode = Schema.decodeUnknownSync(GameplayEntityRosterSchema)
    const legacy = decode({ entities: [entity], nextSerial: 1, pendingMobProjectileImpacts: [pending] })
    expect(legacy.entities[0]?.behaviour).toMatchObject({ _tag: 'EcosystemMob', provoked: false })
    expect(legacy.entities[0]?.behaviour).not.toHaveProperty('beeStingTicks')
    expect(legacy.pendingMobProjectileImpacts).toMatchObject([pending])
    const saved = decode({ entities: [{ ...entity, behaviour: { ...behaviour, beeStingTicks: 17 } }], nextSerial: 1 })
    expect(saved.entities[0]?.behaviour).toMatchObject({ beeStingTicks: 17 })
  })

  it('round trips a squid\'s time out of water and rejects invalid time', () => {
    const behaviour = { _tag: 'EcosystemMob', attackCooldownTicks: 0, motionPhase: 0, provoked: false }
    const entity = { id: 'squid-0', kind: 'squid', dimension: 'overworld', feetPosition: { x: 0, y: 64, z: 0 }, healthPoints: 10, behaviour }
    const decode = Schema.decodeUnknownSync(GameplayEntityRosterSchema)
    const legacy = decode({ entities: [entity], nextSerial: 1 })
    expect(legacy.entities[0]?.behaviour).not.toHaveProperty('squidDryTicks')
    const saved = decode({ entities: [{ ...entity, behaviour: { ...behaviour, squidDryTicks: 123 } }], nextSerial: 1 })
    expect(decode(JSON.parse(JSON.stringify(saved))).entities[0]?.behaviour).toMatchObject({ squidDryTicks: 123 })
    for (const squidDryTicks of [-1, 1.5, null, undefined, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => decode({ entities: [{ ...entity, behaviour: { ...behaviour, squidDryTicks } }], nextSerial: 1 })).toThrow()
    }
  })

  it('rejects malformed registration roots and owner snapshots with typed failures', () => {
    const invalidRoots: ReadonlyArray<unknown> = [undefined, null, [], { extra: true }]
    for (const initial of invalidRoots) {
      expect(gameplayOwnerRegistrations(initial as GameplayOwnerInitialState)).toMatchObject({
        _tag: 'Failure', failure: { field: 'initial' },
      })
    }
    for (const initial of [{ playerPose: null }, { playerPose: { feetPosition: null } }, { crops: null }]) {
      expect(gameplayOwnerRegistrations(initial as unknown as GameplayOwnerInitialState)).toMatchObject({
        _tag: 'Failure', failure: { _tag: 'InvalidGameplayOwnerRegistration' },
      })
    }
    expect(gameplayOwnerRegistrations({ entities: { entities: [], nextSerial: -1 } } as unknown as GameplayOwnerInitialState))
      .toMatchObject({ _tag: 'Failure', failure: { _tag: 'InvalidGameplayEntityRoster' } })
  })

  it('rejects malformed roster containers and explicitly undefined optional entity metadata', () => {
    const empty = { entities: [], nextSerial: EntitySerial(0) }
    type Roster = Parameters<typeof restoreGameplayEntityMetadata>[0]
    for (const value of [null, { entities: null }, { entities: [null] }]) {
      expect(restoreGameplayEntityMetadata(value as unknown as Roster, empty, 'overworld')).toStrictEqual(Result.fail({
        _tag: 'InvalidGameplayEntityMetadata', field: 'entities',
      }))
    }
    for (const field of ['dimension', 'killCredit', 'lastHitTick'] as const) {
      expect(restoreGameplayEntityMetadata({ entities: [{ [field]: undefined }], nextSerial: EntitySerial(0) } as unknown as Roster, empty, 'overworld'))
        .toStrictEqual(Result.fail({ _tag: 'InvalidGameplayEntityMetadata', field }))
    }
    expect(restoreGameplayEntityMetadata({ entities: [{ id: 'invalid' }], nextSerial: EntitySerial(0) } as unknown as Roster, empty, 'overworld'))
      .toMatchObject({ _tag: 'Failure', failure: { _tag: 'InvalidGameplayEntityRoster' } })
  })

  it('preserves prior entity metadata for legacy snapshots and honors explicit replacement metadata', () => {
    const prior = Schema.decodeUnknownSync(GameplayEntityRosterSchema)({
      entities: [{
        id: 'legacy-metadata', kind: 'wolf', feetPosition: { x: 0, y: 64, z: 0 },
        healthPoints: 8, dimension: 'nether', behaviour: undefined, killCredit: 'player', lastHitTick: 4,
      }],
      nextSerial: 1,
    })
    const first = prior.entities[0]!
    const { dimension: _dimension, killCredit: _killCredit, lastHitTick: _lastHitTick, ...legacy } = first
    const restored = Result.getOrThrow(restoreGameplayEntityMetadata({ entities: [legacy], nextSerial: prior.nextSerial }, prior, 'overworld'))
    expect(restored.entities[0]).toMatchObject({ dimension: 'nether', killCredit: 'player', lastHitTick: 4 })
    const replacement = { ...legacy, dimension: 'end' as const, killCredit: 'player-triggered-tnt' as const, lastHitTick: Schema.decodeUnknownSync(SimulationTickSchema)(9) }
    const replaced = Result.getOrThrow(restoreGameplayEntityMetadata({ entities: [replacement], nextSerial: prior.nextSerial }, prior, 'overworld'))
    expect(replaced.entities[0]).toMatchObject({ dimension: 'end', killCredit: 'player-triggered-tnt', lastHitTick: 9 })
  })

  it('rejects explicitly undefined dropped item metadata instead of treating it as absent', () => {
    for (const field of ['eligibleFromFrame', 'customName', 'enchantments'] as const) {
      expect(Result.isFailure(Schema.decodeUnknownResult(GameplayMobBehaviourSchema)({
        _tag: 'DroppedItem', item: 'stone', count: 1, durability: null, [field]: undefined,
      }))).toBe(true)
    }
  })

  it.effect('publishes unique gameplay owners including projectile and TNT state', () =>
    Effect.sync(() => {
      const ownerIds = GAMEPLAY_OWNER_REGISTRATIONS.map((owner) => owner.ownerId)

      expect(ownerIds).toContain(GAMEPLAY_ENTITIES_OWNER_ID)
      expect(ownerIds).toContain(GAMEPLAY_FISHING_OWNER_ID)
      expect(ownerIds).toContain(PROJECTILE_REPLICATED_OWNER_ID)
      expect(ownerIds).toContain(TNT_REPLICATED_OWNER_ID)
      expect(new Set(ownerIds).size).toBe(ownerIds.length)
    }),
  )

  it.effect('commits a TNT prime through the registered owner', () =>
    Effect.gen(function* () {
      const coordinator = yield* makeWorldCommitCoordinator({
        world: Schema.decodeUnknownSync(WorldIdSchema)('gameplay-owner-registration-tests'),
        owners: GAMEPLAY_OWNER_REGISTRATIONS,
      })

      const tntService = yield* Effect.provideService(
        makeTntService(TNT_REPLICATED_OWNER_ID),
        WorldCommitCoordinator,
        coordinator,
      )
      const expectedRevision = yield* coordinator.revision
      const expectedDimensionRevision = yield* coordinator.dimensionRevision('overworld')
      const tntId = EntityId('registered-tnt-0')
      const outcome = yield* tntService.prime({
        id: tntId,
        dimension: 'overworld',
        center: { x: 0.5, y: 64.5, z: 0.5 },
        expectedRevision,
        expectedDimensionRevision,
      })
      const snapshot = yield* coordinator.snapshot(TNT_REPLICATED_OWNER_ID, TntServiceSnapshotSchema)

      expect(outcome.revision).toBe(expectedRevision + 1)
      expect(snapshot.state.tnts).toHaveLength(1)
      expect(snapshot.state.tnts[0]).toMatchObject({
        id: tntId,
        dimension: 'overworld',
        center: { x: 0.5, y: 64.5, z: 0.5 },
        state: { kind: 'primed' },
      })
    }),
  )

  it.effect('decodes the entity roster through its public strict schema', () =>
    Effect.sync(() => {
      const valid = Schema.decodeUnknownResult(GameplayEntityRosterSchema)({
        entities: [{
          id: EntityId('creeper-0'),
          kind: EntityKind('creeper'),
          feetPosition: { x: 0, y: 64, z: 0 },
          dimension: 'overworld',
          healthPoints: EntityHealthPoints(20),
          behaviour: {
            _tag: 'HostileMob',
            behaviour: { _tag: 'Dormant' },
            ageTicks: 0,
            persistent: false,
            named: false,
            tamed: false,
          },
        }],
        nextSerial: 1,
      })

      expect(Result.isSuccess(valid)).toBe(true)
      expect(Result.isFailure(Schema.decodeUnknownResult(GameplayEntityRosterSchema)({ entities: [] }))).toBe(true)
      expect(Result.isFailure(Schema.decodeUnknownResult(GameplayEntityRosterSchema)({
        entities: [],
        nextSerial: null,
      }))).toBe(true)
      expect(Result.isFailure(Schema.decodeUnknownResult(GameplayEntityRosterSchema)({
        entities: null,
        nextSerial: 1,
      }))).toBe(true)
      expect(Result.isFailure(Schema.decodeUnknownResult(GameplayEntityRosterSchema)({
        entities: [],
        nextSerial: 1,
        extra: true,
      }))).toBe(true)
      expect(Result.isFailure(Schema.decodeUnknownResult(GameplayEntityRosterSchema)({
        entities: [{
          id: EntityId('creeper-0'),
          kind: EntityKind('creeper'),
          feetPosition: { x: 0, y: 64, z: 0 },
          healthPoints: EntityHealthPoints(20),
          behaviour: null,
        }],
        nextSerial: 1,
      }))).toBe(true)
      expect(Result.isFailure(Schema.decodeUnknownResult(GameplayEntityRosterSchema)({
        entities: [{
          id: EntityId('creeper-0'),
          kind: EntityKind('creeper'),
          feetPosition: { x: 0, y: 64, z: 0 },
          healthPoints: EntityHealthPoints(20),
        }],
        nextSerial: 1,
      }))).toBe(true)
    }),
  )

  it.effect('strictly decodes every gameplay mob-behaviour family', () =>
    Effect.sync(() => {
      const movement = Schema.decodeUnknownSync(MobMovementStateSchema)({
        id: EntityId('owner-registration-mob'),
        body: { kind: 'dynamic', x: 0, y: 64.9, z: 0, vx: 0, vy: 0, vz: 0 },
        profile: { kind: 'ground', width: 0.6, height: 1.8, canJump: true },
        goal: { x: 2, y: 64, z: 0 },
        path: [],
        pathIndex: 0,
        stuckTicks: 0,
        isGrounded: false,
        movementSpeed: 2.5,
      })
      const valid = [
        undefined,
        { _tag: 'Dormant' },
        { _tag: 'Detonated' },
        { _tag: 'Lit', burnedSecs: 0.5 },
        { _tag: 'Steady' },
        { _tag: 'Struck' },
        { _tag: 'EcosystemMob', attackCooldownTicks: 0, motionPhase: 0.25, provoked: false },
        { _tag: 'EcosystemMob', attackCooldownTicks: 0, motionPhase: 0.25, provoked: false, movement },
        { _tag: 'EcosystemMob', attackCooldownSecs: 0.05, motionPhase: 0.25, provoked: false },
        {
          _tag: 'DroppedItem', item: 'stone', count: 2, durability: null,
          eligibleFromFrame: 3, customName: 'Stone',
        },
        {
          _tag: 'DroppedItem', item: 'bow', count: 1, durability: { current: 384, max: 384 },
          enchantments: [{ id: 'power', level: 1 }],
        },
        { _tag: 'PrimedTnt', burnedSecs: 0 },
        {
          _tag: 'HostileMob', behaviour: { _tag: 'EcosystemMob', attackCooldownTicks: 0, motionPhase: 0, provoked: true },
          ageTicks: 0, persistent: false, named: false, tamed: false,
        },
      ]
      for (const behaviour of valid) {
        expect(Result.isSuccess(Schema.decodeUnknownResult(GameplayMobBehaviourSchema)(behaviour))).toBe(true)
      }

      const invalid = [
        0,
        { _tag: 'Lit', burnedSecs: -1 },
        { _tag: 'Steady', extra: true },
        { _tag: 'EcosystemMob', attackCooldownSecs: 0, motionPhase: 0, provoked: false, extra: true },
        { _tag: 'EcosystemMob', attackCooldownTicks: 0, motionPhase: 0, provoked: false, extra: true },
        { _tag: 'DroppedItem', item: 'stone', count: 1, durability: null, extra: true },
        {
          _tag: 'DroppedItem', item: 'bow', count: 1, durability: { current: 384, max: 384 },
          enchantments: [{ id: 'invalid', level: 1 }],
        },
        { _tag: 'PrimedTnt', burnedSecs: -1 },
        { _tag: 'HostileMob', behaviour: { _tag: 'Dormant', extra: true }, ageTicks: 0, persistent: false, named: false, tamed: false },
        { _tag: 'HostileMob', behaviour: 0, ageTicks: 0, persistent: false, named: false, tamed: false },
        { _tag: 'HostileMob', behaviour: undefined, ageTicks: 0, persistent: false, named: false, tamed: false },
      ]
      for (const behaviour of invalid) {
        expect(Result.isFailure(Schema.decodeUnknownResult(GameplayMobBehaviourSchema)(behaviour))).toBe(true)
      }
    }),
  )

  it.effect('preserves resolved projectile IDs and pending impacts when restoring a narrowed roster', () =>
    Effect.sync(() => {
      const projectileId = Schema.decodeUnknownSync(ProjectileIdSchema)('mx-gameplay:mob:arrow:zombie-0:20')
      const previous = Schema.decodeUnknownSync(GameplayEntityRosterSchema)({
        entities: [],
        nextSerial: 1,
        resolvedMobProjectileIds: [projectileId],
        pendingMobProjectileImpacts: [{
          id: projectileId,
          source: EntityId('zombie-0'),
          kind: 'skeleton',
          hit: {
            kind: 'entity',
            entityId: EntityId('zombie-target'),
            point: { dimension: 'overworld', x: 0.5, y: 64, z: 0.5 },
          },
        }],
      })
      const narrowed = { entities: [], nextSerial: previous.nextSerial }

      const restored = Result.getOrThrow(restoreGameplayEntityMetadata(narrowed, previous, 'overworld'))

      expect(restored.resolvedMobProjectileIds).toStrictEqual([projectileId])
      expect(restored.pendingMobProjectileImpacts).toStrictEqual(previous.pendingMobProjectileImpacts)
    }),
  )

  it.effect('returns typed failures for explicitly undefined persisted metadata and registration fields', () =>
    Effect.sync(() => {
      const previous = Result.getOrThrow(Schema.decodeUnknownResult(GameplayEntityRosterSchema)({
        entities: [],
        nextSerial: EntitySerial(0),
      }))
      const malformed = {
        entities: [],
        nextSerial: previous.nextSerial,
        resolvedMobProjectileIds: undefined,
      } as unknown as typeof previous & { resolvedMobProjectileIds?: ReadonlyArray<never> }
      expect(restoreGameplayEntityMetadata(malformed, previous, 'overworld')).toStrictEqual(Result.fail({
        _tag: 'InvalidGameplayEntityMetadata',
        field: 'resolvedMobProjectileIds',
      }))

      const explicitUndefinedDimension = {
        entities: [{ dimension: undefined }],
        nextSerial: previous.nextSerial,
      } as unknown as typeof previous
      expect(restoreGameplayEntityMetadata(explicitUndefinedDimension, previous, 'overworld')).toStrictEqual(Result.fail({
        _tag: 'InvalidGameplayEntityMetadata',
        field: 'dimension',
      }))

      expect(gameplayOwnerRegistrations({ playerStorage: undefined } as unknown as GameplayOwnerInitialState)).toStrictEqual(Result.fail({
        _tag: 'ExplicitUndefinedGameplayOwnerInitialState',
        field: 'playerStorage',
      }))
    }),
  )

  it.effect('preserves no-state entity behaviour through raw owner registration and JSON restoration', () =>
    Effect.gen(function* () {
      const initial = Schema.decodeUnknownSync(GameplayEntityRosterSchema)({
        entities: [{
          id: EntityId('owner-no-state'), kind: EntityKind('pig'),
          feetPosition: { x: 0, y: 64, z: 0 }, dimension: 'overworld',
          healthPoints: EntityHealthPoints(10), behaviour: undefined,
        }],
        nextSerial: EntitySerial(1),
      })
      expect(Object.hasOwn(initial.entities[0]!, 'behaviour')).toBe(true)
      const serialized: unknown = JSON.parse(JSON.stringify(initial))
      const restored = Schema.decodeUnknownSync(GameplayEntityRosterSchema)(serialized)
      expect(restored).toStrictEqual(initial)
      const owners = Result.getOrThrow(gameplayOwnerRegistrations({ entities: initial }))
      const coordinator = yield* makeWorldCommitCoordinator({
        world: Schema.decodeUnknownSync(WorldIdSchema)('gameplay-no-state-roundtrip'),
        owners,
      })
      const snapshot = yield* coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
      expect(snapshot.state.entities).toStrictEqual(initial.entities)
      expect(Result.getOrThrow(restoreGameplayEntityMetadata(initial, restored, 'overworld'))).toStrictEqual(initial)
    }),
  )
})
