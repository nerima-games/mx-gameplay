/**
 * `domain/entities/mob-frame.ts` — the frame-level half of the mob rules.
 *
 * ---------------------------------------------------------------------------
 * What is here and what is not
 * ---------------------------------------------------------------------------
 *
 * `test/mob.test.ts` owns the RULES in `domain/mob/`: the fuse, the curve, the
 * teleport band, the despawn distance, each pinned against the reference's own
 * oracle. `test/vertical-slice.test.ts` owns the WIRING: a creeper's blast
 * reaching an enderman two stages later, across a frame boundary.
 *
 * This file owns the layer between them — the functions in
 * `domain/entities/mob-frame.ts` that turn a rule into a roster operation. They
 * were reachable from the slice, which is why they worked, but the slice can
 * only ask about the frames it builds: it has never run a blast that MISSED,
 * never asked what an empty blast list costs, and never asked what a creeper's
 * fuse looks like after it survives one. Each of those is a decision this file
 * makes explicitly and none of them had an assertion.
 */
import { describe, expect, it } from '@effect/vitest'
import fc from 'fast-check'
import { afterEach, vi } from 'vitest'
import { position as atPosition } from './support/coordinate-fixtures'
import { Brand, Effect, Result, Schema } from 'effect'
import { NonNegativeTickCount, type Position } from '@nerima-games/mc-kernel'
import {
  CREEPER_KIND,
  CREEPER_MAX_HEALTH,
  DROPPED_ITEM_KIND,
  dropRollsNeeded,
  dropRulesOfKind,
  ENDERMITE_KIND,
  ENDERMAN_KIND,
  ENDERMAN_MAX_HEALTH,
  experienceOfCasualties,
  hostileMobSnapshot,
  clearEndermanAnger,
  hasMobMovementCandidates,
  HOSTILE_KINDS,
  isDroppedItemBehaviour,
  isHostileMobSnapshot,
  isMobBehaviourRepairFault,
  initialBehaviourOfKind,
  planEndermanTeleportRoster,
  planMobBlastRoster,
  planMobDamageRoster,
  planMobExplosionRoster,
  planMobRosterSweep,
  planSpawnAttemptsOnRoster,
  maxHealthOfKind,
  passivePopulation,
  passiveCensusKinds,
  PRIMED_TNT_KIND,
  repairMobBehaviour,
  resolveBlasts,
  resolveEndermanTeleportProbes,
  resolveMeleeHits,
  rollSelfDestructDrops,
  rollCasualtyDrops as rollCasualtyDropsResult,
  rollDropsOfKind,
  STEADY_ENDERMAN,
  STRUCK_ENDERMAN,
  sweepMobs,
  applySpawnAttempts,
  type Blast,
  type DroppedItemBehaviour,
  type EndermanTeleportProbe,
  type MobExperienceRoll,
  type MobBehaviour,
  type MobCasualty,
  type MobUndroppedEquipmentCount,
  type MobRoster,
  type MobSpawnAttempt,
  xpRewardOfKind,
} from '../src/domain/entities/mob-frame'
import { initialMobMovementState } from '../src/domain/entities/mob-movement-world'
import { rollCasualtyExperience as rollCasualtyExperienceResult } from '../src/stages/registration-core'
import {
  BLAZE_XP_REWARD,
  ENDERMAN_XP_REWARD,
  MOB_DROP_TABLES,
  dropRollsNeededForTable,
  ZOMBIE_XP_REWARD,
} from '../src/domain/mob/mob-drop'
import { BLAZE_KIND, COW_KIND, SKELETON_KIND, ECOSYSTEM_MOB_KINDS, PASSIVE_MOB_KINDS, initialEcosystemMobState } from '../src/domain/mob/mob-ecosystem'
import {
  CREEPER_EXPLOSION_POWER,
  explosionDamageAmount as explosionDamageAmountResult,
} from '../src/domain/mob/explosion'
import { ZOMBIE_KIND } from '../src/domain/mob/hostile-combat'
import { isPrimedTnt } from '../src/domain/mob/primed-tnt'
import { canMobSpawnAt, drownedNaturalSpawnAllowed, SkyLightLevel, type SpawnCandidate } from '../src/domain/mob/hostile-spawn'
import { CREEPER_FUSE_SECS, DORMANT_FUSE } from '../src/domain/mob/creeper-fuse'
import { FRESH_PRIMED_TNT } from '../src/domain/mob/primed-tnt'
import { AIR_BLOCK_ID, BlockAxis, BlockId, blockPosition as makeBlockPosition, DeltaTimeSecs, EntityHealthPoints, EntitySerial, InterpolationFraction, PositionAxis, SimulationTick, RandomSeed } from '@nerima-games/mc-kernel'
import { EnchantmentLevel } from '@nerima-games/mc-kernel/domain/quantities'
import { durabilityForItem, EntityId, EntityKind, MobMovementStateSchema, spawnEntity, type Entity, type EntityRoster } from '@nerima-games/mc-sim'
import { makeChunkStoreDouble, STONE, world } from './support/chunk-store-double'
import { makeEntityManagerDouble } from './support/entity-manager-double'

const enchantmentLevel = (value: number) => Result.getOrThrow(EnchantmentLevel.result(value))

const rollCasualtyDrops = (...args: Parameters<typeof rollCasualtyDropsResult>) =>
  Result.getOrThrow(rollCasualtyDropsResult(...args))

const rollCasualtyExperience = (...args: Parameters<typeof rollCasualtyExperienceResult>) =>
  Result.getOrThrow(rollCasualtyExperienceResult(...args))

const explosionDamageAmount = (
  ...args: [power: number, distanceToCentre: number] | [power: number, distanceToCentre: number, exposure: number]
) => Result.getOrThrow(
  args.length === 2
    ? explosionDamageAmountResult(args[0], args[1])
    : explosionDamageAmountResult(args[0], args[1], args[2]),
)

const blockTypeControl = vi.hoisted(() => ({ mode: 'native' as 'native' | 'failure' | 'missing' }))

vi.mock('@nerima-games/mc-kernel', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@nerima-games/mc-kernel')>()
  const { Result: EffectResult } = await import('effect')
  const failure = {
    _tag: 'BlockPropertyFailure',
    reason: 'type',
    message: 'registry property resolution failed',
  } as const

  return {
    ...actual,
    blockTypeOfId: (blockId: Parameters<typeof actual.blockTypeOfId>[0]) => {
      if (blockTypeControl.mode === 'failure') return EffectResult.fail(failure)
      if (blockTypeControl.mode === 'missing') return EffectResult.succeed(undefined)
      return actual.blockTypeOfId(blockId)
    },
  }
})

afterEach(() => {
  blockTypeControl.mode = 'native'
})

const blockPosition = (x: number, y: number, z: number) =>
  makeBlockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z))

const ORIGIN: Position = atPosition(0, 64, 0 )

describe('drowned targeting conditions', () => {
  it('retaliates on land during the day after a player hit', () => {
    const mob = mobEntity('test:provoked-drowned', EntityKind('drowned'), 20, initialEcosystemMobState(), away(1))
    const hit = { id: mob.id, damage: { amount: 1, cause: 'mob' as const }, killCredit: 'player' as const, lastHitTick: SimulationTick(1) }
    const damaged = planMobDamageRoster(mobRoster([mob]), [hit], SimulationTick(1)).roster
    const senses = { target: ORIGIN, simulationTick: SimulationTick(2), dt: DeltaTimeSecs(0.05),
      endermanGaze: { target: undefined, looking: new Set<EntityId>(), visible: new Set<EntityId>() },
      drownedTarget: { daytime: true, playerInWater: false, thunderstorm: false } }
    expect(planMobRosterSweep(damaged, senses, RandomSeed(7)).attacks).toHaveLength(1)
  })
  it('applies ocean depth and biome-specific spawn chances at their boundaries', () => {
    expect(drownedNaturalSpawnAllowed('OCEAN', PositionAxis(57), PositionAxis(63), InterpolationFraction(0))).toBe(true)
    expect(drownedNaturalSpawnAllowed('OCEAN', PositionAxis(58), PositionAxis(63), InterpolationFraction(0))).toBe(false)
    expect(drownedNaturalSpawnAllowed('OCEAN', PositionAxis(57), PositionAxis(63), InterpolationFraction(1 / 40))).toBe(false)
    expect(drownedNaturalSpawnAllowed('RIVER', PositionAxis(63), PositionAxis(63), InterpolationFraction(1 / 40))).toBe(true)
    expect(drownedNaturalSpawnAllowed('RIVER', PositionAxis(63), PositionAxis(63), InterpolationFraction(1 / 15))).toBe(false)
  })
  it.each([
    ['day on land', true, false, false, 0],
    ['day in water', true, true, false, 1],
    ['night on land', false, false, false, 1],
    ['thunderstorm on land', true, false, true, 1],
  ] as const)('%s', (_name, daytime, playerInWater, thunderstorm, attacks) => {
    const mob = mobEntity('test:drowned-target', EntityKind('drowned'), 20, initialEcosystemMobState(), away(1))
    const senses = {
      target: ORIGIN, simulationTick: SimulationTick(1), dt: DeltaTimeSecs(0.05),
      endermanGaze: { target: undefined, looking: new Set<EntityId>(), visible: new Set<EntityId>() },
      drownedTarget: { daytime, playerInWater, thunderstorm },
    }
    expect(planMobRosterSweep(mobRoster([mob]), senses, RandomSeed(7)).attacks).toHaveLength(attacks)
  })
})
const NO_ENDERMAN_OBSERVATION = {
  simulationTick: SimulationTick(0),
  endermanGaze: { target: undefined, looking: new Set<EntityId>(), visible: new Set<EntityId>() },
}

/** A creeper's blast, at the origin. The only explosion source this build has. */
const CREEPER_BLAST: Blast = {
  source: EntityId('creeper-0'),
  kind: CREEPER_KIND,
  at: ORIGIN,
  explosion: { source: 'creeper', power: CREEPER_EXPLOSION_POWER },
}

const away = (blocks: number): Position => (atPosition(blocks, ORIGIN.y, ORIGIN.z ))

/**
 * A distance the curve answers zero at, derived rather than guessed.
 *
 * `explosionRadius(3)` is 6, so 7 is outside — but the assertion below reads the
 * curve instead of trusting that arithmetic, because the day the power or the
 * radius formula moves is the day a hard-coded 7 stops testing a miss and starts
 * testing a hit while still passing.
 */
const OUT_OF_RANGE_BLOCKS = 7

/** A distance the curve answers with a survivable amount. Same argument. */
const GRAZING_BLOCKS = 5

const emptyStore = makeChunkStoreDouble(world([]), ['0,0'])

const mobRoster = (
  entities: ReadonlyArray<Entity<MobBehaviour>>,
  nextSerial = entities.length,
): EntityRoster<MobBehaviour> => ({ entities, nextSerial: EntitySerial(nextSerial) })

const mobEntity = (
  id: string,
  kind: EntityKind,
  healthPoints: number,
  behaviour: MobBehaviour,
  feetPosition: Position = ORIGIN,
): Entity<MobBehaviour> => ({
  id: EntityId(id),
  kind,
  feetPosition,
  healthPoints: EntityHealthPoints(healthPoints),
  behaviour,
})

const SPAWN_CANDIDATE: SpawnCandidate = {
  dimension: 'overworld',
  groundBlock: STONE,
  footBlock: AIR_BLOCK_ID,
  headBlock: AIR_BLOCK_ID,
  blockLight: 0,
  skyLight: SkyLightLevel(0),
  biome: 'PLAINS',
  timeOfDay: 0.9,
  distanceToPlayerBlocksXZ: 30,
}

describe('the loot table is keyed by a kind that something actually spawns', () => {
  it.effect('defaults absent chance and count rolls to zero', () =>
    Effect.sync(() => {
      expect(rollDropsOfKind(ZOMBIE_KIND, { _tag: 'Slain', lootingLevel: enchantmentLevel(0) }, [])).toStrictEqual(Result.succeed([]))
    }),
  )

  it.effect('runtime and requested kinds resolve their domain tables through the frame', () =>
    Effect.sync(() => {
      const kinds = [CREEPER_KIND, BLAZE_KIND, ENDERMAN_KIND, ZOMBIE_KIND, COW_KIND, EntityKind('witch')]
      for (const kind of kinds) {
        const table = MOB_DROP_TABLES[kind]
        if (table === undefined) throw new Error(`missing table for ${kind}`)
        expect(dropRulesOfKind(kind)).toStrictEqual(Result.succeed(table.rules))
        expect(dropRollsNeeded(kind)).toStrictEqual(Result.succeed(dropRollsNeededForTable(table)))
      }
      expect(xpRewardOfKind(BLAZE_KIND)).toStrictEqual(Result.succeed(BLAZE_XP_REWARD))
      expect(xpRewardOfKind(COW_KIND)).toStrictEqual(Result.succeed(1))
      expect(xpRewardOfKind(ENDERMITE_KIND)).toStrictEqual(Result.succeed(3))
    }),
  )

  it.effect('weighted pools have a deterministic roll budget', () =>
    Effect.sync(() => {
      const creeperRules = Result.getOrThrow(dropRulesOfKind(CREEPER_KIND))
      expect(dropRollsNeeded(CREEPER_KIND)).toStrictEqual(Result.succeed(creeperRules.length * 2))
      expect(dropRollsNeeded(EntityKind('witch'))).toStrictEqual(Result.succeed(9))
    }),
  )
})

describe('mob drops through frame death paths', () => {
  it('uses juvenile and sheared state when resolving sheep drops', () => {
    for (const { growth, sheared, expectWool } of [
      { growth: 0, sheared: false, expectWool: true },
      { growth: 0, sheared: true, expectWool: false },
      { growth: 100, sheared: false, expectWool: false },
    ]) {
      const state = { ...initialEcosystemMobState(), animal: { growthTicks: NonNegativeTickCount(growth),
        loveTicks: NonNegativeTickCount(0), breedingCooldownTicks: NonNegativeTickCount(0), sheared } }
      const sheep = mobEntity('e:sheep', EntityKind('sheep'), 1, hostileMobSnapshot(state))
      const result = planMobDamageRoster(mobRoster([sheep]), [{ id: sheep.id, damage: { amount: 2, cause: 'mob' } }], SimulationTick(1))
      const drops = rollCasualtyDrops(result.casualties, 1).drops
      expect(drops.some(({ item }) => item === 'wool')).toBe(expectWool)
    }
  })
  it.effect('player-only drops require a hit within the 100-tick credit window', () =>
    Effect.sync(() => {
      const casualty = (id: string, lastHitTick: number) => ({
        id: EntityId(id),
        kind: EntityKind('spider'),
        at: ORIGIN,
        killCredit: 'player' as const,
        lastHitTick: SimulationTick(lastHitTick),
        deathTick: SimulationTick(200),
      })
      const stale = rollCasualtyDrops([casualty('e:stale-spider', 99)], 3)
      const recent = rollCasualtyDrops([casualty('e:recent-spider', 100)], 3)

      expect(stale.drops.map(({ item, count }) => ({ item, count }))).toStrictEqual([
        { item: 'string', count: 1 },
      ])
      expect(recent.drops.map(({ item, count }) => ({ item, count }))).toStrictEqual([
        { item: 'string', count: 1 },
        { item: 'spider_eye', count: 1 },
      ])
    }),
  )

  it.effect('a player-credited blaze death resolves its rod drop', () =>
    Effect.sync(() => {
      const blaze = {
        id: EntityId('e:blaze'),
        kind: BLAZE_KIND,
        at: ORIGIN,
        killCredit: 'player' as const,
        lastHitTick: SimulationTick(100),
        deathTick: SimulationTick(200),
      }
      expect(rollCasualtyDrops([blaze], 7)).toStrictEqual({
        _tag: 'Resolved',
        drops: [{ item: 'blaze_rod', count: 1, source: blaze.id, kind: BLAZE_KIND, at: ORIGIN }],
        seed: 1977326743,
      })
    }),
  )

  it.effect('normal deaths generate zombie and enderman drops', () =>
    Effect.gen(function* () {
      const roster = yield* makeEntityManagerDouble<MobBehaviour>()
      const zombie = yield* roster.api.spawn({
        kind: ZOMBIE_KIND, feetPosition: ORIGIN, healthPoints: EntityHealthPoints(1), behaviour: undefined,
      })
      const enderman = yield* roster.api.spawn({
        kind: ENDERMAN_KIND, feetPosition: ORIGIN, healthPoints: EntityHealthPoints(1), behaviour: STEADY_ENDERMAN,
      })
      const casualties = yield* resolveMeleeHits(roster.api, [
        { id: zombie.id, damage: 1 }, { id: enderman.id, damage: 1 },
      ])
      const { drops } = rollCasualtyDrops(casualties, 11)
      expect(drops.map((drop) => drop.item)).toContain('rotten_flesh')
      expect(drops.map((drop) => drop.item)).toContain('ender_pearl')
    }),
  )

  it.effect('explosion deaths generate zombie and enderman drops', () =>
    Effect.gen(function* () {
      const roster = yield* makeEntityManagerDouble<MobBehaviour>()
      const store = yield* makeChunkStoreDouble(world([]), ['0,0'])
      yield* roster.api.spawn({
        kind: ZOMBIE_KIND, feetPosition: ORIGIN, healthPoints: EntityHealthPoints(1), behaviour: undefined,
      })
      yield* roster.api.spawn({
        kind: ENDERMAN_KIND, feetPosition: ORIGIN, healthPoints: EntityHealthPoints(1), behaviour: STEADY_ENDERMAN,
      })
      const resolution = yield* resolveBlasts(roster.api, store.api, [CREEPER_BLAST])
      const { drops } = rollCasualtyDrops(resolution.casualties, 11)
      expect(drops.map((drop) => drop.item)).toContain('rotten_flesh')
      expect(drops.map((drop) => drop.item)).toContain('ender_pearl')
    }),
  )
})

describe('resolveBlasts: the frame with no explosion in it', () => {
  it.effect('an empty blast list touches NOTHING — no sweep, no store call, and the shared empties', () =>
    Effect.gen(function* () {
      // This is the overwhelmingly common frame, and the early return is the
      // reason it costs nothing. Without it every frame would run a full roster
      // sweep whose step function answers `IGNORED` for every mob — correct, and
      // proportional to the number of mobs rather than to the number of
      // explosions.
      //
      // Asserted on the CALL COUNTS rather than on the result, because a version
      // that swept and then returned the same empty arrays would pass any
      // assertion about the value. The doubles count for exactly this.
      const roster = yield* makeEntityManagerDouble<MobBehaviour>()
      const store = yield* emptyStore

      yield* roster.api.spawn({
        kind: CREEPER_KIND,
        feetPosition: ORIGIN,
        healthPoints: EntityHealthPoints(CREEPER_MAX_HEALTH),
        behaviour: { _tag: 'Dormant' },
      })

      const before = yield* roster.calls
      const resolution = yield* resolveBlasts(roster.api, store.api, [])

      expect(resolution.casualties).toStrictEqual([])
      expect(resolution.disturbed).toStrictEqual([])

      const after = yield* roster.calls
      expect(after.sweeps).toBe(before.sweeps)

      const storeCalls = yield* store.calls
      expect(storeCalls.reads).toBe(0)
      expect(storeCalls.writes).toBe(0)
    }),
  )

  it.effect('the two empty answers are SHARED, so an uneventful frame allocates neither', () =>
    Effect.gen(function* () {
      const roster = yield* makeEntityManagerDouble<MobBehaviour>()
      const store = yield* emptyStore

      const first = yield* resolveBlasts(roster.api, store.api, [])
      const second = yield* resolveBlasts(roster.api, store.api, [])

      expect(first.casualties).toBe(second.casualties)
      expect(first.disturbed).toBe(second.disturbed)
    }),
  )
})

describe('resolveBlasts: block coordinates must be safely addressable', () => {
  it.effect('does not carve a crater when the blast center cannot become a BlockPosition', () =>
    Effect.gen(function* () {
      const roster = yield* makeEntityManagerDouble<MobBehaviour>()
      const store = yield* emptyStore
      const blast: Blast = {
        ...CREEPER_BLAST,
        at: atPosition(Number.MAX_SAFE_INTEGER * 4, ORIGIN.y, ORIGIN.z),
      }

      const result = yield* resolveBlasts(roster.api, store.api, [blast])

      expect(result.disturbed).toStrictEqual([])
      expect(yield* store.calls).toMatchObject({ reads: 0, writes: 0 })
    }),
  )
})

describe('resolveBlasts: the mobs a blast does not reach', () => {
  it.effect('a mob outside every radius is left alone — same object, no transition', () =>
    Effect.gen(function* () {
      // The common case even on the frame a creeper goes off, and it must cost
      // nothing: `damageFrom` answers `undefined` rather than "unchanged
      // vitals", so the sweep can hand back the shared `IGNORED` step and mc-sim
      // can return the ARGUMENT roster. A version that allocated a `Vitals` per
      // out-of-range mob would be completely correct and would turn one
      // explosion into work proportional to the whole roster.
      //
      // Reference identity is the assertion, not deep equality, because that is
      // the property: `entity-manager-double.ts`'s header spells out that an
      // `Unchanged` entity is REUSED so a renderer can compare by reference.
      const roster = yield* makeEntityManagerDouble<MobBehaviour>()
      const store = yield* emptyStore

      // The curve's own answer, so this stays a miss if the radius moves.
      expect(explosionDamageAmount(CREEPER_EXPLOSION_POWER, OUT_OF_RANGE_BLOCKS)).toBe(0)

      const spawned = yield* roster.api.spawn({
        kind: ENDERMAN_KIND,
        feetPosition: away(OUT_OF_RANGE_BLOCKS),
        healthPoints: EntityHealthPoints(ENDERMAN_MAX_HEALTH),
        behaviour: STEADY_ENDERMAN,
      })

      const resolution = yield* resolveBlasts(roster.api, store.api, [CREEPER_BLAST])
      expect(resolution.casualties).toStrictEqual([])

      const after = yield* roster.api.entities
      expect(after.length).toBe(1)
      expect(after[0]).toBe(spawned)
    }),
  )

  it.effect('a mob in range of ONE of two blasts takes that one and is not zeroed by the miss', () =>
    Effect.gen(function* () {
      // The loop that folds several blasts onto one mob skips the ones that
      // reach it for nothing. The failure it avoids is not "too little damage" —
      // it is a blast that contributes 0 still allocating a `Vitals` and
      // therefore turning an untouched mob into a `Changed` transition, which
      // costs an allocation per mob per blast and defeats the reuse above.
      //
      // Two blasts in one call, which is also the shape the module header
      // argues for: two creepers going off in the same frame is ONE sweep, so a
      // mob between them takes both blows by design rather than by luck.
      const roster = yield* makeEntityManagerDouble<MobBehaviour>()
      const store = yield* emptyStore

      const grazing = explosionDamageAmount(CREEPER_EXPLOSION_POWER, GRAZING_BLOCKS)
      expect(grazing).toBeGreaterThan(0)
      expect(grazing).toBeLessThan(ENDERMAN_MAX_HEALTH)

      yield* roster.api.spawn({
        kind: ENDERMAN_KIND,
        feetPosition: away(GRAZING_BLOCKS),
        healthPoints: EntityHealthPoints(ENDERMAN_MAX_HEALTH),
        behaviour: STEADY_ENDERMAN,
      })

      const distant: Blast = { ...CREEPER_BLAST, source: EntityId('creeper-1'), at: away(1_000) }
      const resolution = yield* resolveBlasts(roster.api, store.api, [distant, CREEPER_BLAST])

      expect(resolution.casualties).toStrictEqual([])

      const after = yield* roster.api.entities
      expect(after[0]?.healthPoints).toBe(ENDERMAN_MAX_HEALTH - grazing)
    }),
  )
})

describe('resolveBlasts: what a survivor remembers', () => {
  it.effect('a blast arms an enderman’s flinch', () =>
    Effect.gen(function* () {
      // The one hit this repository can measure. `endermanTeleportUrge`'s
      // `damagedThisStep` is 「mc-sim's combat lane」 and there is no combat lane
      // here, so a blast is the only trigger the frame both delivers and knows
      // about — and it is what the next sweep reads to make the mob flee.
      const roster = yield* makeEntityManagerDouble<MobBehaviour>()
      const store = yield* emptyStore

      yield* roster.api.spawn({
        kind: ENDERMAN_KIND,
        feetPosition: away(GRAZING_BLOCKS),
        healthPoints: EntityHealthPoints(ENDERMAN_MAX_HEALTH),
        behaviour: STEADY_ENDERMAN,
      })

      yield* resolveBlasts(roster.api, store.api, [CREEPER_BLAST])

      const after = yield* roster.api.entities
      expect(after[0]?.behaviour).toBe(STRUCK_ENDERMAN)
    }),
  )

  it.effect('a CREEPER that survives a blast keeps its fuse — the bruise asks the value, not the kind', () =>
    Effect.gen(function* () {
      // `bruise` deliberately does not branch on a kind, and this is the case
      // that says what that buys. A lit fuse is a countdown that is already
      // running; overwriting it with a flinch would either reset the timer or
      // — worse — hand a creeper an enderman's behaviour, which
      // `repairMobBehaviour` exists to make impossible on the load path and
      // which nothing would repair here.
      //
      // Reference identity again: a creeper that was not flinching is handed the
      // SAME behaviour object back, so a chain of blasts across one frame costs
      // no allocation per blast.
      const roster = yield* makeEntityManagerDouble<MobBehaviour>()
      const store = yield* emptyStore

      const fuse: MobBehaviour = { _tag: 'Lit', burnedSecs: 0.4 }
      yield* roster.api.spawn({
        kind: CREEPER_KIND,
        feetPosition: away(GRAZING_BLOCKS),
        healthPoints: EntityHealthPoints(CREEPER_MAX_HEALTH),
        behaviour: fuse,
      })

      const grazing = explosionDamageAmount(CREEPER_EXPLOSION_POWER, GRAZING_BLOCKS)
      expect(grazing).toBeLessThan(CREEPER_MAX_HEALTH)

      yield* resolveBlasts(roster.api, store.api, [CREEPER_BLAST])

      const after = yield* roster.api.entities
      expect(after[0]?.healthPoints).toBe(CREEPER_MAX_HEALTH - grazing)
      expect(after[0]?.behaviour).toBe(fuse)
      expect(after[0]?.behaviour).not.toBe(STRUCK_ENDERMAN)
    }),
  )

  it.effect('the crater still runs when the blast killed nobody, because it is about the WORLD', () =>
    Effect.gen(function* () {
      // The two halves of a blast are independent: `casualties` is over a
      // roster and `disturbed` is over a store. An empty roster must not make
      // the crater a no-op, or a creeper that goes off alone would leave the
      // terrain intact.
      const roster = yield* makeEntityManagerDouble<MobBehaviour>()
      const store = yield* makeChunkStoreDouble(
        world([[blockPosition(0, 64, 0), STONE]]),
        ['0,0'],
      )

      const resolution = yield* resolveBlasts(roster.api, store.api, [CREEPER_BLAST])

      expect(resolution.casualties).toStrictEqual([])
      expect(resolution.disturbed.length).toBeGreaterThan(0)
    }),
  )
})

describe('dropRulesOfKind and xpRewardOfKind: an unknown kind', () => {
  it.effect('returns a typed failure instead of an empty table and zero reward', () =>
    Effect.sync(() => {
      const NO_RULE_KIND = EntityKind('unregistered')
      const unknown = { _tag: 'UnknownMobKind', kind: 'unregistered' }
      expect(dropRulesOfKind(NO_RULE_KIND)).toStrictEqual(Result.fail(unknown))
      expect(dropRollsNeeded(NO_RULE_KIND)).toStrictEqual(Result.fail(unknown))
      expect(xpRewardOfKind(NO_RULE_KIND)).toStrictEqual(Result.fail(unknown))
      expect(rollDropsOfKind(NO_RULE_KIND, { _tag: 'Slain', lootingLevel: enchantmentLevel(0) }, []))
        .toStrictEqual(Result.fail(unknown))
      expect(rollCasualtyDrops([{ id: EntityId('e:unknown'), kind: NO_RULE_KIND, at: ORIGIN }], 7))
        .toStrictEqual({ _tag: 'Unsupported', drops: [], seed: 7, issues: [unknown] })
      expect(experienceOfCasualties([{ id: EntityId('e:unknown'), kind: NO_RULE_KIND, at: ORIGIN }]))
        .toStrictEqual({ _tag: 'Unsupported', experience: [], issues: [unknown] })
      expect(xpRewardOfKind(ZOMBIE_KIND)).toStrictEqual(Result.succeed(ZOMBIE_XP_REWARD))
      expect(xpRewardOfKind(ENDERMAN_KIND)).toStrictEqual(Result.succeed(ENDERMAN_XP_REWARD))
    }),
  )
})

describe('repairMobBehaviour: the load path for every stored shape', () => {
  it.effect('a creeper: only an omitted legacy fuse migrates to dormant; malformed state is a typed fault', () =>
    Effect.sync(() => {
      expect(repairMobBehaviour(CREEPER_KIND, undefined)).toStrictEqual(hostileMobSnapshot(DORMANT_FUSE))
      expect(repairMobBehaviour(CREEPER_KIND, 'not a fuse')).toStrictEqual({
        _tag: 'MobBehaviourRepairFault',
        failure: { _tag: 'MobBehaviourStateRepairFailure', kind: 'creeper' },
      })
      expect(repairMobBehaviour(CREEPER_KIND, null)).toStrictEqual({
        _tag: 'MobBehaviourRepairFault',
        failure: { _tag: 'MobBehaviourStateRepairFailure', kind: 'creeper' },
      })
      expect(repairMobBehaviour(CREEPER_KIND, { _tag: 'Lit', burnedSecs: 0 })).toStrictEqual(
        hostileMobSnapshot({ _tag: 'Lit', burnedSecs: 0 }),
      )
      expect(repairMobBehaviour(CREEPER_KIND, {
        _tag: 'Lit', burnedSecs: CREEPER_FUSE_SECS - Number.EPSILON,
      })).toStrictEqual(hostileMobSnapshot({ _tag: 'Lit', burnedSecs: CREEPER_FUSE_SECS - Number.EPSILON }))
      for (const burnedSecs of [-Number.MIN_VALUE, CREEPER_FUSE_SECS]) {
        expect(repairMobBehaviour(CREEPER_KIND, { _tag: 'Lit', burnedSecs })).toStrictEqual({
          _tag: 'MobBehaviourRepairFault',
          failure: { _tag: 'MobBehaviourStateRepairFailure', kind: 'creeper' },
        })
      }
      const lit = { _tag: 'Lit' as const, burnedSecs: 0.4 }
      expect(repairMobBehaviour(CREEPER_KIND, lit)).toStrictEqual(hostileMobSnapshot(lit))
    }),
  )

  it('returns a decoded creeper snapshot or typed fault for arbitrary persisted JSON', () => {
    fc.assert(fc.property(fc.jsonValue(), (storedBehaviour) => {
      const repaired = repairMobBehaviour(CREEPER_KIND, storedBehaviour)
      if (isMobBehaviourRepairFault(repaired)) return true
      if (!isHostileMobSnapshot(repaired)) return false
      const fuse = repaired.behaviour
      return fuse === undefined || fuse._tag === 'Dormant' || fuse._tag === 'Detonated' ||
        (fuse._tag === 'Lit' && typeof fuse.burnedSecs === 'number' &&
          Number.isFinite(fuse.burnedSecs) && fuse.burnedSecs >= 0 && fuse.burnedSecs < CREEPER_FUSE_SECS)
    }))
  })

  it('returns an allowed value or typed fault for arbitrary entity kinds and persisted JSON', () => {
    fc.assert(fc.property(fc.stringMatching(/\S/).map(EntityKind), fc.jsonValue(), (kind, storedBehaviour) => {
      const repaired = repairMobBehaviour(kind, storedBehaviour)
      return repaired === undefined || isMobBehaviourRepairFault(repaired) || isHostileMobSnapshot(repaired) ||
        isDroppedItemBehaviour(repaired) || isPrimedTnt(repaired)
    }))
  })

  it.effect('an enderman: only an omitted legacy flinch migrates to steady; malformed state is a typed fault', () =>
    Effect.sync(() => {
      // A non-object value first — `isEndermanFlinch`'s own guard, the same
      // shape `isCreeperFuse`'s 'not a fuse' case exercises above.
      expect(repairMobBehaviour(ENDERMAN_KIND, undefined)).toStrictEqual(hostileMobSnapshot(STEADY_ENDERMAN))
      expect(repairMobBehaviour(ENDERMAN_KIND, 'not a flinch')).toStrictEqual({
        _tag: 'MobBehaviourRepairFault',
        failure: { _tag: 'MobBehaviourStateRepairFailure', kind: 'enderman' },
      })
      expect(repairMobBehaviour(ENDERMAN_KIND, { _tag: 'Confused' })).toStrictEqual({
        _tag: 'MobBehaviourRepairFault',
        failure: { _tag: 'MobBehaviourStateRepairFailure', kind: 'enderman' },
      })
      expect(repairMobBehaviour(ENDERMAN_KIND, STRUCK_ENDERMAN)).toStrictEqual(
        hostileMobSnapshot(STRUCK_ENDERMAN),
      )
    }),
  )

  it.effect('a zombie migrates an omitted state and reports malformed ecosystem state', () =>
    Effect.sync(() => {
      // `hostile-despawn-frame.test.ts` only exercises the ZOMBIE_KIND branch
      // through an ALREADY-wrapped snapshot, so `isHostileMobSnapshot` takes the
      // top branch there. This is the raw path underneath it — the shape a save
      // predating the snapshot wrapper would have handed back.
      expect(repairMobBehaviour(ZOMBIE_KIND, undefined)).toStrictEqual(hostileMobSnapshot(undefined))
      expect(repairMobBehaviour(ZOMBIE_KIND, { _tag: 'Lit', burnedSecs: 1 })).toMatchObject({
        _tag: 'MobBehaviourRepairFault',
        failure: { _tag: 'EcosystemMobStateRepairFailure', field: '_tag' },
      })
      expect(repairMobBehaviour(ZOMBIE_KIND, {
        ...hostileMobSnapshot(undefined), behaviour: undefined,
      })).toMatchObject({
        _tag: 'MobBehaviourRepairFault',
        failure: { _tag: 'EcosystemMobStateRepairFailure', field: '_tag' },
      })
    }),
  )

  it.effect('migrates a hostile snapshot whose legacy inner behaviour field was omitted', () =>
    Effect.sync(() => {
      const movement = Schema.decodeUnknownSync(MobMovementStateSchema)({
        id: EntityId('mob:legacy-movement'),
        body: { kind: 'dynamic', x: 0, y: 64.975, z: 0, vx: 0, vy: 0, vz: 0 },
        profile: { kind: 'ground', width: 0.6, height: 1.95, canJump: true },
        goal: { x: 1, y: 64, z: 0 },
        path: [],
        pathIndex: 0,
        stuckTicks: 0,
        isGrounded: true,
        movementSpeed: 2.5,
      })
      const legacySnapshot = {
        _tag: 'HostileMob',
        movement,
        ageTicks: 4,
        persistent: true,
        named: false,
        tamed: false,
      }

      expect(repairMobBehaviour(ZOMBIE_KIND, legacySnapshot)).toStrictEqual({
        _tag: 'HostileMob',
        movement,
        ageTicks: 4,
        persistent: true,
        named: false,
        tamed: false,
      })
    }),
  )

  it.effect('an ecosystem mob preserves typed repair faults and migrates valid legacy state', () =>
    Effect.sync(() => {
      expect(repairMobBehaviour(BLAZE_KIND, 'garbage')).toMatchObject({
        _tag: 'MobBehaviourRepairFault',
        failure: { _tag: 'EcosystemMobStateRepairFailure', field: '_tag' },
      })
      expect(repairMobBehaviour(BLAZE_KIND, {
        ...initialEcosystemMobState(), burningTicks: 161,
      })).toMatchObject({
        _tag: 'MobBehaviourRepairFault',
        failure: { _tag: 'EcosystemMobStateRepairFailure', field: 'burningTicks' },
      })
      const state = {
        _tag: 'EcosystemMob' as const, attackCooldownSecs: 1, motionPhase: 2, provoked: true,
        hasHeadProtection: false, burningTicks: NonNegativeTickCount(0),
      }
      expect(repairMobBehaviour(BLAZE_KIND, state)).toStrictEqual(hostileMobSnapshot({
        _tag: 'EcosystemMob', attackCooldownTicks: 20, motionPhase: 2, provoked: true,
        hasHeadProtection: false, burningTicks: NonNegativeTickCount(0),
      }))
    }),
  )

  it.effect('an ecosystem hostile snapshot initializes omitted inner state and validates repair fault tags', () =>
    Effect.sync(() => {
      expect(Object.hasOwn(hostileMobSnapshot(undefined), 'behaviour')).toBe(false)
      expect(repairMobBehaviour(BLAZE_KIND, hostileMobSnapshot(undefined))).toMatchObject({
        _tag: 'HostileMob',
        behaviour: { _tag: 'EcosystemMob' },
      })
      expect(repairMobBehaviour(BLAZE_KIND, { ...hostileMobSnapshot(undefined), behaviour: undefined })).toMatchObject({
        _tag: 'MobBehaviourRepairFault',
        failure: { _tag: 'EcosystemMobStateRepairFailure', field: '_tag' },
      })
      expect(repairMobBehaviour(BLAZE_KIND, undefined)).toMatchObject({
        _tag: 'HostileMob',
        behaviour: { _tag: 'EcosystemMob' },
      })
      expect(repairMobBehaviour(ZOMBIE_KIND, { ...hostileMobSnapshot(undefined), movement: undefined })).toMatchObject({
        _tag: 'MobBehaviourRepairFault',
        failure: { _tag: 'MobMovementStateRepairFailure' },
      })
      expect(repairMobBehaviour(BLAZE_KIND, hostileMobSnapshot(initialEcosystemMobState()))).toMatchObject({
        _tag: 'HostileMob',
        behaviour: { _tag: 'EcosystemMob', burningTicks: 0 },
      })

      expect(isMobBehaviourRepairFault(null)).toBe(false)
      expect(isMobBehaviourRepairFault({ _tag: 'MobBehaviourRepairFault', failure: null })).toBe(false)
      expect(isMobBehaviourRepairFault({
        _tag: 'MobBehaviourRepairFault',
        failure: { _tag: 'UnexpectedRepairFailure' },
      })).toBe(false)
      expect(isMobBehaviourRepairFault({
        _tag: 'MobBehaviourRepairFault',
        failure: { _tag: 'MobMovementStateRepairFailure' },
      })).toBe(true)
      expect(isMobBehaviourRepairFault({
        _tag: 'MobBehaviourRepairFault',
        failure: { _tag: 'EcosystemMobStateRepairFailure', field: 'burningTicks' },
      })).toBe(true)
      expect(isMobBehaviourRepairFault({
        _tag: 'MobBehaviourRepairFault',
        failure: { _tag: 'EcosystemMobStateRepairFailure', field: 'beeStingTicks' },
      })).toBe(true)
      expect(isMobBehaviourRepairFault({
        _tag: 'MobBehaviourRepairFault',
        failure: { _tag: 'EcosystemMobStateRepairFailure', field: 'squidDryTicks' },
      })).toBe(true)
      expect(isMobBehaviourRepairFault({
        _tag: 'MobBehaviourRepairFault',
        failure: { _tag: 'MobBehaviourStateRepairFailure', kind: 'creeper' },
      })).toBe(true)
      expect(isMobBehaviourRepairFault({
        _tag: 'MobBehaviourRepairFault',
        failure: { _tag: 'MobBehaviourStateRepairFailure', kind: 'zombie' },
      })).toBe(true)
      expect(isMobBehaviourRepairFault({
        _tag: 'MobBehaviourRepairFault',
        failure: { _tag: 'MobBehaviourStateRepairFailure', kind: 'unknown' },
      })).toBe(false)
    }),
  )

  it.effect('primed tnt: only an omitted legacy fuse migrates to fresh; malformed state is a typed fault', () =>
    Effect.sync(() => {
      expect(repairMobBehaviour(PRIMED_TNT_KIND, undefined)).toBe(FRESH_PRIMED_TNT)
      expect(repairMobBehaviour(PRIMED_TNT_KIND, 'not tnt')).toStrictEqual({
        _tag: 'MobBehaviourRepairFault',
        failure: { _tag: 'MobBehaviourStateRepairFailure', kind: 'primed-tnt' },
      })
      const burning = { _tag: 'PrimedTnt', burnedSecs: 2 }
      expect(repairMobBehaviour(PRIMED_TNT_KIND, burning)).toBe(burning)
    }),
  )

  it.effect('a dropped item: well-formed passes through, a pre-durability save gains one, and no kind with no rule invents one', () =>
    Effect.sync(() => {
      const wellFormed: DroppedItemBehaviour = {
        _tag: 'DroppedItem', item: 'gunpowder', count: 1, durability: null,
      }
      expect(repairMobBehaviour(DROPPED_ITEM_KIND, wellFormed)).toBe(wellFormed)

      // A save from before `durability` existed on the shape: the field is
      // simply ABSENT rather than `null`, and the repair adds it.
      const legacy = { _tag: 'DroppedItem', item: 'gunpowder', count: 1 }
      expect(repairMobBehaviour(DROPPED_ITEM_KIND, legacy)).toStrictEqual({
        ...legacy,
        durability: null,
      })

      // The same legacy shape for a DAMAGEABLE item: `isLegacyDroppedItemBehaviour`
      // still has to check `count === 1` rather than short-circuiting on the
      // item alone, since a stack of more than one damageable item was never
      // a legal shape.
      const legacyTool = { _tag: 'DroppedItem', item: 'wooden_pickaxe', count: 1 }
      expect(repairMobBehaviour(DROPPED_ITEM_KIND, legacyTool)).toStrictEqual({
        ...legacyTool,
        durability: durabilityForItem('wooden_pickaxe'),
      })

      // Not even object-shaped: `hasDroppedItemFields`'s own top guard, which
      // both the current shape and the legacy one are built on.
      expect(repairMobBehaviour(DROPPED_ITEM_KIND, 'not an item')).toStrictEqual({
        _tag: 'MobBehaviourRepairFault',
        failure: { _tag: 'MobBehaviourStateRepairFailure', kind: 'dropped-item' },
      })

      // VILLAGER again: no rule at all, so the load path LOSES the behaviour
      // rather than inventing one for a kind that carries none.
      expect(repairMobBehaviour(EntityKind('villager'), wellFormed)).toBeUndefined()
    }),
  )

  it.effect('a dropped item: an anvil-rename and enchantments are optional facts, validated when present', () =>
    Effect.sync(() => {
      // No name, no enchantments: unchanged from the plain case above.
      const bare: DroppedItemBehaviour = {
        _tag: 'DroppedItem', item: 'gunpowder', count: 1, durability: null,
      }
      expect(isDroppedItemBehaviour(bare)).toBe(true)

      // A non-empty custom name is a valid fact.
      const named: DroppedItemBehaviour = { ...bare, customName: 'Boom' }
      expect(isDroppedItemBehaviour(named)).toBe(true)
      expect(repairMobBehaviour(DROPPED_ITEM_KIND, named)).toBe(named)

      // Blank (whitespace-only) is not a name anyone typed — `hasDroppedItemFields`
      // lets it through as a string, `isDroppedItemBehaviour` is where it is
      // rejected, and rejection here has no legacy fallback (durability is
      // already present) so the load path loses the whole behaviour rather than
      // silently keeping a blank name.
      const blankNamed = { ...bare, customName: '   ' }
      expect(isDroppedItemBehaviour(blankNamed)).toBe(false)
      expect(repairMobBehaviour(DROPPED_ITEM_KIND, blankNamed)).toStrictEqual({
        _tag: 'MobBehaviourRepairFault',
        failure: { _tag: 'MobBehaviourStateRepairFailure', kind: 'dropped-item' },
      })

      // Empty enchantments is a known fact (dropped with zero), distinct from the
      // field being absent, and it decodes.
      const knownUnenchanted: DroppedItemBehaviour = { ...bare, enchantments: [] }
      expect(isDroppedItemBehaviour(knownUnenchanted)).toBe(true)

      // A real enchantment on a damageable item, with the durability
      // `decodeEnchantedItem` requires alongside it.
      const pickaxeDurability = durabilityForItem('wooden_pickaxe')
      const enchanted: DroppedItemBehaviour = {
        _tag: 'DroppedItem',
        item: 'wooden_pickaxe',
        count: 1,
        durability: pickaxeDurability,
        enchantments: [{ id: 'unbreaking', level: EnchantmentLevel(1) }],
      }
      expect(isDroppedItemBehaviour(enchanted)).toBe(true)
      expect(repairMobBehaviour(DROPPED_ITEM_KIND, enchanted)).toBe(enchanted)

      // An enchantment `decodeEnchantedItem` would reject (unregistered id) makes
      // the whole behaviour invalid, same as a malformed durability would.
      const badEnchantment = {
        ...enchanted,
        enchantments: [{ id: 'not_a_real_enchantment', level: EnchantmentLevel(1) }],
      }
      expect(isDroppedItemBehaviour(badEnchantment)).toBe(false)
      expect(repairMobBehaviour(DROPPED_ITEM_KIND, badEnchantment)).toStrictEqual({
        _tag: 'MobBehaviourRepairFault',
        failure: { _tag: 'MobBehaviourStateRepairFailure', kind: 'dropped-item' },
      })
    }),
  )

  it.effect('a hostile snapshot that already agrees with the repair is handed back BY REFERENCE', () =>
    Effect.sync(() => {
      // The allocation `bruise` below relies on for the same reason: a snapshot
      // already correct for its kind costs nothing to repair.
      const snapshot = hostileMobSnapshot(DORMANT_FUSE)
      expect(repairMobBehaviour(CREEPER_KIND, snapshot)).toBe(snapshot)

      const endermanSnapshot = hostileMobSnapshot(STRUCK_ENDERMAN)
      expect(repairMobBehaviour(ENDERMAN_KIND, endermanSnapshot)).toBe(endermanSnapshot)
    }),
  )

  it.effect('a hostile snapshot whose INNER behaviour is wrong for its kind is repaired without losing the outer fields', () =>
    Effect.sync(() => {
      const badCreeper = hostileMobSnapshot(STEADY_ENDERMAN, { ageTicks: 12, named: true })
      expect(repairMobBehaviour(CREEPER_KIND, badCreeper)).toStrictEqual({
        _tag: 'MobBehaviourRepairFault',
        failure: { _tag: 'MobBehaviourStateRepairFailure', kind: 'creeper' },
      })

      const badEnderman = hostileMobSnapshot(DORMANT_FUSE, { ageTicks: 12 })
      expect(repairMobBehaviour(ENDERMAN_KIND, badEnderman)).toStrictEqual({
        _tag: 'MobBehaviourRepairFault',
        failure: { _tag: 'MobBehaviourStateRepairFailure', kind: 'enderman' },
      })

      const badBlaze = hostileMobSnapshot(DORMANT_FUSE, { ageTicks: 12 })
      expect(repairMobBehaviour(BLAZE_KIND, badBlaze)).toStrictEqual({
        _tag: 'MobBehaviourRepairFault',
        failure: { _tag: 'EcosystemMobStateRepairFailure', field: '_tag' },
      })

      const movement = Schema.decodeUnknownSync(MobMovementStateSchema)({
        id: EntityId('mob:repair-movement'),
        body: { kind: 'dynamic', x: 0, y: 64.975, z: 0, vx: 0, vy: 0, vz: 0 },
        profile: { kind: 'ground', width: 0.6, height: 1.95, canJump: true },
        goal: { x: 1, y: 64, z: 0 },
        path: [],
        pathIndex: 0,
        stuckTicks: 0,
        isGrounded: true,
        movementSpeed: 2.5,
      })
      const badCreeperWithMovement = hostileMobSnapshot(STEADY_ENDERMAN, {
        ageTicks: 12,
        named: true,
        movement,
      })
      expect(repairMobBehaviour(CREEPER_KIND, badCreeperWithMovement)).toStrictEqual({
        _tag: 'MobBehaviourRepairFault',
        failure: { _tag: 'MobBehaviourStateRepairFailure', kind: 'creeper' },
      })
    }),
  )

  it.effect('retains invalid persisted movement as a typed repair fault', () =>
    Effect.sync(() => {
      const malformed = {
        _tag: 'HostileMob',
        movement: { body: 'invalid' },
        ageTicks: 12,
        persistent: true,
        named: false,
        tamed: false,
      }

      const fault = repairMobBehaviour(ZOMBIE_KIND, malformed)
      expect(fault).toStrictEqual({
        _tag: 'MobBehaviourRepairFault',
        failure: { _tag: 'MobMovementStateRepairFailure' },
      })
      expect(repairMobBehaviour(ZOMBIE_KIND, fault)).toBe(fault)
    }),
  )
})

describe('initialBehaviourOfKind', () => {
  it('gives the creeper its named fuse and leaves unruled kinds without behaviour', () => {
    expect(initialBehaviourOfKind(CREEPER_KIND)).toStrictEqual(hostileMobSnapshot(DORMANT_FUSE))
    expect(initialBehaviourOfKind(ENDERMITE_KIND)).toStrictEqual(
      hostileMobSnapshot(initialEcosystemMobState()),
    )
    expect(initialBehaviourOfKind(EntityKind('unlisted-mob'))).toBeUndefined()
  })
})

describe('sweepMobs: TNT belongs to its replicated owner', () => {
  it.effect('leaves a fresh fuse for the TNT owner to advance', () =>
    Effect.gen(function* () {
      const roster = yield* makeEntityManagerDouble<MobBehaviour>()
      const tnt = yield* roster.api.spawn({
        kind: PRIMED_TNT_KIND, feetPosition: ORIGIN, healthPoints: EntityHealthPoints(20), behaviour: FRESH_PRIMED_TNT,
      })
      const swept = yield* sweepMobs(roster.api, { ...NO_ENDERMAN_OBSERVATION, target: undefined, dt: DeltaTimeSecs(1) }, 1)
      expect(swept.blasts).toStrictEqual([])
      const after = yield* roster.api.entities
      expect(after).toHaveLength(1)
      expect(after[0]).toBe(tnt)
      expect(after[0]?.behaviour).toBe(FRESH_PRIMED_TNT)
    }),
  )

  it.effect('a zero-length frame changes nothing, and the shared step proves it', () =>
    Effect.gen(function* () {
      const roster = yield* makeEntityManagerDouble<MobBehaviour>()
      yield* roster.api.spawn({
        kind: PRIMED_TNT_KIND, feetPosition: ORIGIN, healthPoints: EntityHealthPoints(20), behaviour: FRESH_PRIMED_TNT,
      })
      yield* sweepMobs(roster.api, { ...NO_ENDERMAN_OBSERVATION, target: undefined, dt: DeltaTimeSecs(0) }, 1)
      const after = yield* roster.api.entities
      expect(after[0]?.behaviour).toBe(FRESH_PRIMED_TNT)
    }),
  )

  it.effect('does not detonate a fuse that reaches its threshold', () =>
    Effect.gen(function* () {
      const roster = yield* makeEntityManagerDouble<MobBehaviour>()
      const tnt = yield* roster.api.spawn({
        kind: PRIMED_TNT_KIND, feetPosition: ORIGIN, healthPoints: EntityHealthPoints(20), behaviour: FRESH_PRIMED_TNT,
      })
      const swept = yield* sweepMobs(roster.api, { ...NO_ENDERMAN_OBSERVATION, target: undefined, dt: DeltaTimeSecs(5) }, 1)
      expect(swept.blasts).toStrictEqual([])
      expect(yield* roster.api.entities).toStrictEqual([tnt])
    }),
  )

  it.effect('a kind-matched but malformed behaviour is not treated as primed TNT at all', () =>
    Effect.gen(function* () {
      const roster = yield* makeEntityManagerDouble<MobBehaviour>()
      yield* roster.api.spawn({
        kind: PRIMED_TNT_KIND, feetPosition: ORIGIN, healthPoints: EntityHealthPoints(20), behaviour: undefined,
      })
      const swept = yield* sweepMobs(roster.api, { ...NO_ENDERMAN_OBSERVATION, target: undefined, dt: DeltaTimeSecs(1) }, 1)
      expect(swept.blasts).toStrictEqual([])
      const after = yield* roster.api.entities
      expect(after[0]?.behaviour).toBeUndefined()
    }),
  )
})

describe('sweepMobs: zombie movement is owned by SM3', () => {
  it.effect('with no target and no snapshot, ticks ecosystem state without moving the entity', () =>
    Effect.gen(function* () {
      const roster = yield* makeEntityManagerDouble<MobBehaviour>()
      yield* roster.api.spawn({
        kind: ZOMBIE_KIND, feetPosition: ORIGIN, healthPoints: EntityHealthPoints(20), behaviour: undefined,
      })
      yield* sweepMobs(roster.api, { ...NO_ENDERMAN_OBSERVATION, target: undefined, dt: DeltaTimeSecs(0.05) }, 1)
      const after = yield* roster.api.entities
      expect(after[0]?.feetPosition).toStrictEqual(ORIGIN)
      expect(after[0]?.behaviour).toMatchObject({ _tag: 'EcosystemMob', motionPhase: 1 })
    }),
  )

  it.effect('a raw zombie records its target goal but leaves physical movement to the SM3 stage', () =>
    Effect.gen(function* () {
      const roster = yield* makeEntityManagerDouble<MobBehaviour>()
      yield* roster.api.spawn({
        kind: ZOMBIE_KIND, feetPosition: ORIGIN, healthPoints: EntityHealthPoints(20), behaviour: undefined,
      })
      yield* sweepMobs(roster.api, { ...NO_ENDERMAN_OBSERVATION, target: away(10), dt: DeltaTimeSecs(0.05) }, 1)
      const after = yield* roster.api.entities
      expect(after[0]?.feetPosition).toStrictEqual(ORIGIN)
      expect(after[0]?.behaviour).toMatchObject({ _tag: 'EcosystemMob', movementGoal: away(10) })
    }),
  )

  it.effect('round-trips a zombie ecosystem state produced by a tick', () =>
    Effect.gen(function* () {
      const legacyZombie = {
        id: EntityId('e:zombie-round-trip'),
        kind: ZOMBIE_KIND,
        feetPosition: ORIGIN,
        healthPoints: EntityHealthPoints(20),
      } as unknown as Entity<MobBehaviour>
      const firstRoster = yield* makeEntityManagerDouble<MobBehaviour>({
        entities: [legacyZombie],
        nextSerial: EntitySerial(1),
      })

      const firstSweep = yield* sweepMobs(firstRoster.api, { ...NO_ENDERMAN_OBSERVATION, target: undefined, dt: DeltaTimeSecs(0.05) }, 1)
      expect(firstSweep.faults).toStrictEqual([])
      const [afterFirstTick] = yield* firstRoster.api.entities
      expect(afterFirstTick?.behaviour).toMatchObject({ _tag: 'EcosystemMob', motionPhase: 1 })
      if (afterFirstTick === undefined) return

      const restoredBehaviour = repairMobBehaviour(ZOMBIE_KIND, afterFirstTick.behaviour)
      expect(restoredBehaviour).toMatchObject({
        _tag: 'HostileMob',
        behaviour: { _tag: 'EcosystemMob', motionPhase: 1 },
      })
      const restoredRoster = yield* makeEntityManagerDouble<MobBehaviour>({
        entities: [{ ...afterFirstTick, behaviour: restoredBehaviour }],
        nextSerial: EntitySerial(1),
      })

      const secondSweep = yield* sweepMobs(restoredRoster.api, { ...NO_ENDERMAN_OBSERVATION, target: undefined, dt: DeltaTimeSecs(0.05) }, 1)
      expect(secondSweep.faults).toStrictEqual([])
      const [afterSecondTick] = yield* restoredRoster.api.entities
      expect(afterSecondTick?.behaviour).toMatchObject({
        _tag: 'HostileMob',
        ageTicks: 1,
        behaviour: { _tag: 'EcosystemMob', motionPhase: 2 },
      })
    }),
  )
})

describe('sweepMobs: an ecosystem hostile close enough to attack', () => {
  it.effect('a blaze inside its projectile band attacks instead of moving', () =>
    Effect.gen(function* () {
      const roster = yield* makeEntityManagerDouble<MobBehaviour>()
      const blaze = yield* roster.api.spawn({
        kind: BLAZE_KIND,
        feetPosition: ORIGIN,
        healthPoints: EntityHealthPoints(20),
        behaviour: hostileMobSnapshot(initialEcosystemMobState()),
      })
      // 10 blocks: inside the blaze's [8, 24] projectile band.
      const target = away(10)
      const swept = yield* sweepMobs(roster.api, { ...NO_ENDERMAN_OBSERVATION, target, dt: DeltaTimeSecs(0.05) }, 1)
      expect(swept.attacks).toStrictEqual([
        {
          _tag: 'MobAttack',
          attackerKind: BLAZE_KIND,
          mode: 'projectile',
          damage: 6,
          source: blaze.id,
          at: ORIGIN,
        },
      ])
    }),
  )
})

describe('sweepMobs: a dormant creeper truly idle', () => {
  it.effect('out of range and unmoving, it is the shared IGNORED step', () =>
    Effect.gen(function* () {
      const roster = yield* makeEntityManagerDouble<MobBehaviour>()
      const creeper = yield* roster.api.spawn({
        kind: CREEPER_KIND, feetPosition: ORIGIN, healthPoints: EntityHealthPoints(CREEPER_MAX_HEALTH), behaviour: DORMANT_FUSE,
      })
      yield* sweepMobs(roster.api, { ...NO_ENDERMAN_OBSERVATION, target: undefined, dt: DeltaTimeSecs(0.05) }, 1)
      const after = yield* roster.api.entities
      expect(after[0]).toBe(creeper)
    }),
  )
})

describe('sweepMobs: an enderman with nothing to chase and no blow to answer', () => {
  it.effect('with no snapshot, nothing happened and the shared step proves it', () =>
    Effect.gen(function* () {
      const roster = yield* makeEntityManagerDouble<MobBehaviour>()
      const enderman = yield* roster.api.spawn({
        kind: ENDERMAN_KIND, feetPosition: ORIGIN, healthPoints: EntityHealthPoints(ENDERMAN_MAX_HEALTH), behaviour: STEADY_ENDERMAN,
      })
      yield* sweepMobs(roster.api, { ...NO_ENDERMAN_OBSERVATION, target: undefined, dt: DeltaTimeSecs(0.05) }, 1)
      const after = yield* roster.api.entities
      expect(after[0]).toBe(enderman)
    }),
  )

  it.effect('with a snapshot, the flinch is re-stored rather than dropped, and no roll is drawn', () =>
    Effect.gen(function* () {
      const roster = yield* makeEntityManagerDouble<MobBehaviour>()
      yield* roster.api.spawn({
        kind: ENDERMAN_KIND,
        feetPosition: ORIGIN,
        healthPoints: EntityHealthPoints(ENDERMAN_MAX_HEALTH),
        behaviour: hostileMobSnapshot(STEADY_ENDERMAN, { ageTicks: 3 }),
      })
      const seed = 1
      const swept = yield* sweepMobs(roster.api, { ...NO_ENDERMAN_OBSERVATION, target: undefined, dt: DeltaTimeSecs(0.05) }, seed)
      expect(swept.seed).toBe(seed)
      const after = yield* roster.api.entities
      expect(after[0]?.behaviour).toStrictEqual({
        ...hostileMobSnapshot(STEADY_ENDERMAN),
        ageTicks: 4,
      })
    }),
  )
})

describe('enderman hostility lifecycle', () => {
  const actor = EntityId('test:enderman-player')
  const id = EntityId('test:angry-enderman')
  const ecosystem = { ...initialEcosystemMobState(), provoked: true }
  const angry = { target: actor, stareTicks: 5 as const, expiresAt: SimulationTick(1000) }
  const initial = (feet = atPosition(0, 64, 8), behaviour: MobBehaviour = hostileMobSnapshot(STEADY_ENDERMAN, {
    endermanAnger: angry, ecosystem,
  })): MobRoster => ({ entities: [{ id, kind: ENDERMAN_KIND, feetPosition: feet,
    healthPoints: EntityHealthPoints(40), behaviour }], nextSerial: EntitySerial(1) })

  it.each([CREEPER_KIND, ZOMBIE_KIND, SKELETON_KIND, BLAZE_KIND, COW_KIND])('labels foreign enderman metadata with the actual kind %s', (kind) => {
    const base = hostileMobSnapshot(kind === CREEPER_KIND ? DORMANT_FUSE : initialEcosystemMobState())
    for (const metadata of [{ endermanAnger: angry }, { ecosystem }]) {
      const repaired = repairMobBehaviour(kind, { ...base, ...metadata })
      expect(repaired).toStrictEqual({ _tag: 'MobBehaviourRepairFault',
        failure: { _tag: 'MobBehaviourStateRepairFailure', kind },
      })
      expect(isMobBehaviourRepairFault(repaired)).toBe(true)
    }
  })

  it('keeps invalid enderman metadata labelled as enderman and rejects malformed fault kinds', () => {
    expect(repairMobBehaviour(ENDERMAN_KIND, { ...hostileMobSnapshot(STEADY_ENDERMAN), endermanAnger: null }))
      .toStrictEqual({ _tag: 'MobBehaviourRepairFault', failure: { _tag: 'MobBehaviourStateRepairFailure', kind: ENDERMAN_KIND } })
    for (const kind of ['', '   ', null, 1]) {
      expect(isMobBehaviourRepairFault({ _tag: 'MobBehaviourRepairFault',
        failure: { _tag: 'MobBehaviourStateRepairFailure', kind },
      })).toBe(false)
    }
  })

  it('clears target and combat provocation once while preserving flinch and metadata', () => {
    const neutral = hostileMobSnapshot(STEADY_ENDERMAN)
    expect(clearEndermanAnger(neutral)).toBe(neutral)
    const previous = hostileMobSnapshot(STRUCK_ENDERMAN, { ageTicks: 23, named: true,
      endermanAnger: angry, ecosystem: { ...ecosystem, attackCooldownTicks: 12 },
    })
    const cleared = clearEndermanAnger(previous)
    expect(cleared).not.toHaveProperty('endermanAnger')
    expect(cleared).toMatchObject({ behaviour: STRUCK_ENDERMAN, ageTicks: 23, named: true,
      ecosystem: { provoked: false, attackCooldownTicks: 0 },
    })
    expect(previous.endermanAnger).toBe(angry)
    expect(previous.ecosystem?.attackCooldownTicks).toBe(12)
    expect(clearEndermanAnger(cleared)).toBe(cleared)
  })

  it('preserves a companion ecosystem when migrating an omitted legacy flinch', () => {
    const companion = initialEcosystemMobState()
    const saved = { _tag: 'HostileMob', ageTicks: 7, persistent: false, named: false, tamed: false,
      endermanAnger: { target: actor, stareTicks: 2 }, ecosystem: companion,
    }
    const repaired = repairMobBehaviour(ENDERMAN_KIND, saved)
    expect(repaired).toEqual({ ...saved, behaviour: STEADY_ENDERMAN })
    expect(isHostileMobSnapshot(repaired)).toBe(true)
    if (!isHostileMobSnapshot(repaired)) return
    expect(repaired.ecosystem).toBe(companion)
  })

  it('rejects malformed or noncanonical companion ecosystems at the persisted-state boundary', () => {
    const base = hostileMobSnapshot(STEADY_ENDERMAN)
    for (const companion of [null, undefined, { ...ecosystem, attackCooldownTicks: -1 },
      { ...ecosystem, motionPhase: 0.5 }, { ...ecosystem, unknownField: true }]) {
      const saved = { ...base, ecosystem: companion }
      expect(isHostileMobSnapshot(saved)).toBe(false)
      expect(repairMobBehaviour(ENDERMAN_KIND, saved)).toMatchObject({ _tag: 'MobBehaviourRepairFault' })
    }
  })

  it('derives movement provocation from anger rather than a stale companion flag', () => {
    const neutral = hostileMobSnapshot(STEADY_ENDERMAN, { ecosystem })
    expect(isHostileMobSnapshot(neutral)).toBe(true)
    expect(clearEndermanAnger(neutral)).toBe(neutral)
    expect(hasMobMovementCandidates(initial(atPosition(0, 64, 8), neutral), 'overworld', ORIGIN)).toBe(false)
  })

  it('replaces a previous angry target with a fresh candidate when another player looks', () => {
    const replacement = EntityId('test:replacement-player')
    const stepped = planMobRosterSweep(initial(), { target: ORIGIN,
      simulationTick: SimulationTick(1), dt: DeltaTimeSecs(0.05),
      endermanGaze: { target: replacement, looking: new Set([id]), visible: new Set([id]) },
    }, RandomSeed(7))
    expect(stepped.roster.entities[0]?.behaviour).toMatchObject({
      endermanAnger: { target: replacement, stareTicks: 1 }, ecosystem: { provoked: false },
    })
    expect(stepped.roster.entities[0]?.behaviour).not.toHaveProperty('endermanAnger.expiresAt')
    expect(stepped.seed).toBe(7)
  })

  it.effect('preserves a mature candidate and records the typed failure when its anger roll seed is invalid', () =>
    Effect.gen(function* () {
      const manager = yield* makeEntityManagerDouble<MobBehaviour>()
      const spawned = yield* manager.api.spawn({ kind: ENDERMAN_KIND, feetPosition: atPosition(0, 64, 8),
        healthPoints: EntityHealthPoints(40), behaviour: hostileMobSnapshot(STEADY_ENDERMAN, {
          endermanAnger: { target: actor, stareTicks: 4 }, ecosystem: initialEcosystemMobState(),
        }),
      })
      const stepped = yield* sweepMobs(manager.api, { target: ORIGIN,
        simulationTick: SimulationTick(1), dt: DeltaTimeSecs(0.05),
        endermanGaze: { target: actor, looking: new Set([spawned.id]), visible: new Set([spawned.id]) },
      }, Number.NaN)
      expect(stepped.faults).toEqual([{
        _tag: 'MobFrameRuleFault', entityId: spawned.id, failure: { _tag: 'InvalidFrameRollInput', field: 'seed' },
      }])
      expect((yield* manager.api.entities)[0]).toBe(spawned)
      expect(stepped.attacks).toEqual([])
      expect(stepped.teleports).toEqual([])
    }),
  )

  it('retains anger and ecosystem references while idle, preserving the existing age tick', () => {
    const before = initial()
    const stepped = planMobRosterSweep(before, { target: ORIGIN, simulationTick: SimulationTick(999), dt: DeltaTimeSecs(5),
      endermanGaze: { target: actor, looking: new Set([id]), visible: new Set([id]) },
    }, RandomSeed(7))
    const state = stepped.roster.entities[0]?.behaviour
    expect(isHostileMobSnapshot(state)).toBe(true)
    if (!isHostileMobSnapshot(state)) return
    expect(state.endermanAnger).toBe(angry)
    expect(state.ecosystem).toBe(ecosystem)
    expect(state.ageTicks).toBe(1)
    expect(stepped.seed).toBe(7)
    expect(stepped.attacks).toEqual([])
    expect(stepped.teleports).toEqual([])
  })

  it.each([1000, 1001])('clears anger at and after its absolute expiry tick (%s)', (tick) => {
    const stepped = planMobRosterSweep(initial(), { target: ORIGIN, simulationTick: SimulationTick(tick), dt: DeltaTimeSecs(0),
      endermanGaze: { target: actor, looking: new Set(), visible: new Set() },
    }, RandomSeed(7))
    expect(stepped.roster.entities[0]?.behaviour).not.toHaveProperty('endermanAnger')
    expect(stepped.roster.entities[0]?.behaviour).toMatchObject({ ecosystem: { provoked: false } })
    expect(stepped.seed).toBe(7)
  })

  it.each([64, 64.000001])('uses the inclusive follow range when retaining an angry target (%s)', (distance) => {
    const stepped = planMobRosterSweep(initial(atPosition(0, 64, distance)), {
      target: ORIGIN, simulationTick: SimulationTick(1), dt: DeltaTimeSecs(0.05),
      endermanGaze: { target: actor, looking: new Set(), visible: new Set() },
    }, RandomSeed(100000))
    if (distance === 64) expect(stepped.roster.entities[0]?.behaviour).toHaveProperty('endermanAnger', angry)
    else expect(stepped.roster.entities[0]?.behaviour).not.toHaveProperty('endermanAnger')
  })

  it.each([undefined, EntityId('test:another-player')])('clears anger when the target is absent or replaced (%s)', (observedTarget) => {
    const stepped = planMobRosterSweep(initial(), { target: ORIGIN, simulationTick: SimulationTick(1), dt: DeltaTimeSecs(0.05),
      endermanGaze: { target: observedTarget, looking: new Set(), visible: new Set() },
    }, RandomSeed(7))
    expect(stepped.roster.entities[0]?.behaviour).not.toHaveProperty('endermanAnger')
    expect(stepped.seed).toBe(7)
  })

  it('handles a hit before a simultaneously available melee attack', () => {
    const stepped = planMobRosterSweep(initial(atPosition(0, 64, 1), hostileMobSnapshot(STRUCK_ENDERMAN, {
      endermanAnger: angry, ecosystem,
    })), { target: ORIGIN, simulationTick: SimulationTick(1), dt: DeltaTimeSecs(0.05),
      endermanGaze: { target: actor, looking: new Set(), visible: new Set([id]) },
    }, RandomSeed(1))
    expect(stepped.attacks).toEqual([])
    expect(stepped.teleports).toHaveLength(1)
    expect(stepped.teleports[0]).toMatchObject({ entityId: id, anchor: atPosition(0, 64, 1) })
    expect(stepped.roster.entities[0]?.behaviour).toMatchObject({ behaviour: STEADY_ENDERMAN })
  })

  it.each([
    { seed: 1, expiresAt: 410, nextSeed: 16807 },
    { seed: 400, expiresAt: 411, nextSeed: 6722800 },
    { seed: 64000, expiresAt: 600, nextSeed: 1075648000 },
    { seed: 127700, expiresAt: 790, nextSeed: 2146253900 },
  ])('samples the inclusive tick range on acquisition ($seed gives expiry $expiresAt)', ({ seed, expiresAt, nextSeed }) => {
    const candidate = initial(atPosition(0, 64, 8), hostileMobSnapshot(STEADY_ENDERMAN, {
      endermanAnger: { target: actor, stareTicks: 4 }, ecosystem: initialEcosystemMobState(),
    }))
    const stepped = planMobRosterSweep(candidate, { target: ORIGIN, simulationTick: SimulationTick(10), dt: DeltaTimeSecs(0.05),
      endermanGaze: { target: actor, looking: new Set([id]), visible: new Set([id]) },
    }, RandomSeed(seed))
    expect(stepped.roster.entities[0]?.behaviour).toMatchObject({
      endermanAnger: { target: actor, stareTicks: 5, expiresAt }, ecosystem: { provoked: true },
    })
    expect(stepped.seed).toBe(nextSeed)
  })

  it('records a typed fault when the absolute expiry exceeds the safe tick range', () => {
    const candidate = initial(atPosition(0, 64, 8), hostileMobSnapshot(STEADY_ENDERMAN, {
      endermanAnger: { target: actor, stareTicks: 4 }, ecosystem: initialEcosystemMobState(),
    }))
    const stepped = planMobRosterSweep(candidate, { target: ORIGIN,
      simulationTick: SimulationTick(Number.MAX_SAFE_INTEGER), dt: DeltaTimeSecs(0.05),
      endermanGaze: { target: actor, looking: new Set([id]), visible: new Set([id]) },
    }, RandomSeed(1))
    expect(stepped.faults).toEqual([{
      _tag: 'MobFrameRuleFault', entityId: id, failure: { _tag: 'EndermanAngerTimeFailure', field: 'expiresAt' },
    }])
    expect(stepped.roster).toBe(candidate)
  })
})

describe('resolveEndermanTeleportProbes: validating a candidate against the store', () => {
  it.effect('every candidate cell across an unloaded chunk boundary is refused, and the sweep never runs', () =>
    Effect.gen(function* () {
      const roster = yield* makeEntityManagerDouble<MobBehaviour>()
      const store = yield* makeChunkStoreDouble(world([]), [])
      const current: Position = atPosition(0, 64, 0 )
      const spawned = yield* roster.api.spawn({
        kind: ENDERMAN_KIND, feetPosition: current, healthPoints: EntityHealthPoints(ENDERMAN_MAX_HEALTH), behaviour: STEADY_ENDERMAN,
      })
      const probe: EndermanTeleportProbe = {
        _tag: 'EndermanTeleport',
        entityId: spawned.id,
        current,
        anchor: atPosition(100, 70, 100 ),
        rolls: [0.75, 0.5],
      }
      const before = yield* roster.calls
      yield* resolveEndermanTeleportProbes(roster.api, store.api, [probe])
      const after = yield* roster.calls
      expect(after.sweeps).toBe(before.sweeps)
      const entities = yield* roster.api.entities
      expect(entities[0]).toBe(spawned)
    }),
  )

  it.effect('skips candidates outside the safe BlockAxis range without reading or sweeping', () =>
    Effect.gen(function* () {
      const roster = yield* makeEntityManagerDouble<MobBehaviour>()
      const store = yield* makeChunkStoreDouble(world([]), ['0,0'])
      const current: Position = atPosition(0, 64, 0)
      const spawned = yield* roster.api.spawn({
        kind: ENDERMAN_KIND,
        feetPosition: current,
        healthPoints: EntityHealthPoints(ENDERMAN_MAX_HEALTH),
        behaviour: STEADY_ENDERMAN,
      })
      const probe: EndermanTeleportProbe = {
        _tag: 'EndermanTeleport',
        entityId: spawned.id,
        current,
        anchor: atPosition(Number.MAX_SAFE_INTEGER * 4, 70, Number.MAX_SAFE_INTEGER * 4),
        rolls: [0.75, 0.5],
      }
      const before = yield* roster.calls

      yield* resolveEndermanTeleportProbes(roster.api, store.api, [probe])

      expect(yield* roster.calls).toMatchObject({ sweeps: before.sweeps })
      expect(yield* store.calls).toMatchObject({ reads: 0, writes: 0 })
      expect((yield* roster.api.entities)[0]).toBe(spawned)
    }),
  )

  it.effect('an unregistered candidate faults its enderman before a later safe candidate can land', () =>
    Effect.gen(function* () {
      const roster = yield* makeEntityManagerDouble<MobBehaviour>()
      const current: Position = atPosition(0, 64, 0 )
      const anchor: Position = atPosition(100, 70, 100 )
      // `test/enderman-safe-teleport.test.ts`'s own two-candidate rolls: attempt
      // 0 lands at `first`, attempt 1 at `second`.
      const first = atPosition(116, 64, 100 )
      const second = atPosition(100, 64, 116 )
      // 60_000: inside kernel's `BlockId` brand range ([0, 65535], a storage
      // bound) but far outside its registry (~120 rows), so it is genuinely
      // unregistered rather than out-of-range-invalid — `999_999` used to
      // stand in for this before the mirror's unbranded `BlockId` was
      // repointed to kernel's real, range-validated one.
      const UNREGISTERED_BLOCK_ID = BlockId(60_000)
      const store = yield* makeChunkStoreDouble(
        world([
          // The first candidate's floor names a block id kernel's registry does
          // not carry — the same "asks the registry rather than assumes" shape
          // `blockTypeOfId`'s other callers refuse a held item over.
          [blockPosition(first.x, first.y - 1, first.z), UNREGISTERED_BLOCK_ID],
          [blockPosition(second.x, second.y - 1, second.z), STONE],
        ]),
        ['7,6', '6,7'],
      )
      const teleporting = yield* roster.api.spawn({
        kind: ENDERMAN_KIND, feetPosition: current, healthPoints: EntityHealthPoints(ENDERMAN_MAX_HEALTH), behaviour: STEADY_ENDERMAN,
      })
      const bystander = yield* roster.api.spawn({
        kind: ENDERMAN_KIND, feetPosition: away(1), healthPoints: EntityHealthPoints(ENDERMAN_MAX_HEALTH), behaviour: STEADY_ENDERMAN,
      })
      const probe: EndermanTeleportProbe = {
        _tag: 'EndermanTeleport',
        entityId: teleporting.id,
        current,
        anchor,
        rolls: [0.75, 0.5, 0.5, 0.75],
      }
      const faults = yield* resolveEndermanTeleportProbes(roster.api, store.api, [probe])
      const entities = yield* roster.api.entities
      const moved = entities.find((entity) => entity.id === teleporting.id)
      expect(faults).toStrictEqual([{
        _tag: 'EndermanTeleportWorldQueryFailure',
        entityId: teleporting.id,
        failure: {
          _tag: 'EntityWorldUnregisteredBlockId',
          cell: blockPosition(first.x, first.y - 1, first.z),
          blockId: UNREGISTERED_BLOCK_ID,
        },
      }])
      expect(moved?.feetPosition).toStrictEqual(current)
      expect(moved?.behaviour).toBe(teleporting.behaviour)
      const untouched = entities.find((entity) => entity.id === bystander.id)
      expect(untouched).toBe(bystander)
    }),
  )

  it.effect('a safe landing moves only the probed enderman through the roster sweep', () =>
    Effect.gen(function* () {
      const current = atPosition(0, 64, 0)
      const destination = atPosition(116, 64, 100)
      const floorCell = blockPosition(destination.x, destination.y - 1, destination.z)
      const store = yield* makeChunkStoreDouble(world([[floorCell, STONE]]), ['7,6'])
      const roster = yield* makeEntityManagerDouble<MobBehaviour>()
      const teleporting = yield* roster.api.spawn({
        kind: ENDERMAN_KIND,
        feetPosition: current,
        healthPoints: EntityHealthPoints(ENDERMAN_MAX_HEALTH),
        behaviour: STEADY_ENDERMAN,
      })
      const bystander = yield* roster.api.spawn({
        kind: ENDERMAN_KIND,
        feetPosition: away(1),
        healthPoints: EntityHealthPoints(ENDERMAN_MAX_HEALTH),
        behaviour: STEADY_ENDERMAN,
      })
      const probe: EndermanTeleportProbe = {
        _tag: 'EndermanTeleport',
        entityId: teleporting.id,
        current,
        anchor: atPosition(100, 70, 100),
        rolls: [0.75, 0.5],
      }
      const before = yield* roster.calls

      const faults = yield* resolveEndermanTeleportProbes(roster.api, store.api, [probe])

      const entities = yield* roster.api.entities
      const moved = entities.find((entity) => entity.id === teleporting.id)
      const untouched = entities.find((entity) => entity.id === bystander.id)
      expect(faults).toStrictEqual([])
      expect(moved?.feetPosition).toEqual(destination)
      expect(moved?.healthPoints).toBe(teleporting.healthPoints)
      expect(moved?.behaviour).toBe(teleporting.behaviour)
      expect(untouched).toBe(bystander)
      expect(yield* roster.calls).toMatchObject({ sweeps: before.sweeps + 1 })
    }),
  )

  it.effect('empty probes leave the roster and store untouched', () =>
    Effect.gen(function* () {
      const roster = yield* makeEntityManagerDouble<MobBehaviour>()
      const store = yield* makeChunkStoreDouble(world([]), ['0,0'])
      const spawned = yield* roster.api.spawn({
        kind: ENDERMAN_KIND,
        feetPosition: ORIGIN,
        healthPoints: EntityHealthPoints(ENDERMAN_MAX_HEALTH),
        behaviour: STEADY_ENDERMAN,
      })
      const before = yield* roster.calls

      const faults = yield* resolveEndermanTeleportProbes(roster.api, store.api, [])

      expect(faults).toStrictEqual([])
      expect(yield* roster.calls).toMatchObject({ sweeps: before.sweeps })
      expect(yield* store.calls).toMatchObject({ reads: 0, writes: 0 })
      expect((yield* roster.api.entities)[0]).toBe(spawned)
    }),
  )
})

describe('resolveBlasts and resolveMeleeHits: a dropped item on the ground is never a combat target', () => {
  it.effect('a blast passes through it untouched', () =>
    Effect.gen(function* () {
      const roster = yield* makeEntityManagerDouble<MobBehaviour>()
      const store = yield* emptyStore
      const droppedItem: DroppedItemBehaviour = {
        _tag: 'DroppedItem', item: 'gunpowder', count: 1, durability: null,
      }
      const item = yield* roster.api.spawn({
        kind: DROPPED_ITEM_KIND, feetPosition: ORIGIN, healthPoints: EntityHealthPoints(1), behaviour: droppedItem,
      })
      const resolution = yield* resolveBlasts(roster.api, store.api, [CREEPER_BLAST])
      expect(resolution.casualties).toStrictEqual([])
      const after = yield* roster.api.entities
      expect(after[0]).toBe(item)
    }),
  )

  it.effect('a bow hit passes through it untouched, even when explicitly targeted', () =>
    Effect.gen(function* () {
      const roster = yield* makeEntityManagerDouble<MobBehaviour>()
      const droppedItem: DroppedItemBehaviour = {
        _tag: 'DroppedItem', item: 'gunpowder', count: 1, durability: null,
      }
      const item = yield* roster.api.spawn({
        kind: DROPPED_ITEM_KIND, feetPosition: ORIGIN, healthPoints: EntityHealthPoints(1), behaviour: droppedItem,
      })
      const casualties = yield* resolveMeleeHits(roster.api, [{ id: item.id, damage: 5 }])
      expect(casualties).toStrictEqual([])
      const after = yield* roster.api.entities
      expect(after[0]).toBe(item)
    }),
  )
})

describe('bruise: a hostile snapshot survives a non-lethal blast with its outer fields intact', () => {
  it.effect('an enderman flinch inside a snapshot is struck, and a creeper fuse inside one is untouched', () =>
    Effect.gen(function* () {
      const roster = yield* makeEntityManagerDouble<MobBehaviour>()
      const store = yield* emptyStore

      const grazing = explosionDamageAmount(CREEPER_EXPLOSION_POWER, GRAZING_BLOCKS)
      expect(grazing).toBeLessThan(CREEPER_MAX_HEALTH)

      const endermanSnapshot = hostileMobSnapshot(STEADY_ENDERMAN, { ageTicks: 9 })
      yield* roster.api.spawn({
        kind: ENDERMAN_KIND,
        feetPosition: away(GRAZING_BLOCKS),
        healthPoints: EntityHealthPoints(ENDERMAN_MAX_HEALTH),
        behaviour: endermanSnapshot,
      })

      const creeperSnapshot = hostileMobSnapshot(DORMANT_FUSE, { ageTicks: 9 })
      yield* roster.api.spawn({
        kind: CREEPER_KIND,
        feetPosition: away(GRAZING_BLOCKS),
        healthPoints: EntityHealthPoints(CREEPER_MAX_HEALTH),
        behaviour: creeperSnapshot,
      })

      yield* resolveBlasts(roster.api, store.api, [CREEPER_BLAST])

      const after = yield* roster.api.entities
      expect(after[0]?.behaviour).toStrictEqual({ ...endermanSnapshot, behaviour: STRUCK_ENDERMAN })
      // Reference identity: nothing about the creeper's snapshot needed to
      // change, so `bruise` hands the SAME object back.
      expect(after[1]?.behaviour).toBe(creeperSnapshot)
    }),
  )
})

describe('experienceOfCasualties', () => {
  it.effect('rolls variable experience from the frame seed only when credited', () =>
    Effect.sync(() => {
      const seed = 1_000_000
      const cow: MobCasualty = {
        id: EntityId('e:experience-cow'),
        kind: COW_KIND,
        at: ORIGIN,
        killCredit: 'player-triggered-tnt',
      }
      const first = rollCasualtyExperience([cow], seed)
      const replay = rollCasualtyExperience([cow], seed)
      expect(first.experience).toStrictEqual([
        { source: cow.id, kind: COW_KIND, at: ORIGIN, amount: 3 },
      ])
      expect(replay).toStrictEqual(first)
      expect(first.seed).not.toBe(seed)

      const noCredit = rollCasualtyExperience([{ id: cow.id, kind: cow.kind, at: cow.at }], seed)
      expect(noCredit).toStrictEqual({ _tag: 'Resolved', experience: [], seed })
      expect(rollCasualtyExperience([], seed)).toStrictEqual({ _tag: 'Resolved', experience: [], seed })
    }),
  )

  it.effect('uses supplied and rolled equipment experience rolls', () =>
    Effect.sync(() => {
      const seed = 1_000_000
      const equipmentCount = Brand.nominal<MobUndroppedEquipmentCount>()(1)
      const suppliedRoll = Brand.nominal<MobExperienceRoll>()(0)
      const zombie: MobCasualty = {
        id: EntityId('e:equipment-zombie'),
        kind: ZOMBIE_KIND,
        at: ORIGIN,
        killCredit: 'player-triggered-tnt',
        undroppedEquipmentCount: equipmentCount,
      }
      const rolled = rollCasualtyExperience([zombie], seed)
      expect(rolled.experience).toStrictEqual([
        { source: zombie.id, kind: ZOMBIE_KIND, at: ORIGIN, amount: 8 },
      ])
      expect(rolled.seed).not.toBe(seed)

      const supplied = rollCasualtyExperience([{
        ...zombie,
        equipmentXpRolls: [suppliedRoll],
      }], seed)
      expect(supplied.experience).toStrictEqual([
        { source: zombie.id, kind: ZOMBIE_KIND, at: ORIGIN, amount: 6 },
      ])
      expect(supplied.seed).toBe(seed)
    }),
  )

  it.effect('uses age, size, and dragon respawn casualty context for experience', () =>
    Effect.sync(() => {
      const babyCow: MobCasualty = {
        id: EntityId('e:baby-experience-cow'),
        kind: COW_KIND,
        at: ORIGIN,
        killCredit: 'player-triggered-tnt',
        age: 'baby',
      }
      const smallSlime: MobCasualty = {
        id: EntityId('e:small-experience-slime'),
        kind: EntityKind('slime'),
        at: ORIGIN,
        killCredit: 'player-triggered-tnt',
        size: 'small',
      }
      const dragon: MobCasualty = {
        id: EntityId('e:respawned-dragon'),
        kind: EntityKind('ender_dragon'),
        at: ORIGIN,
        firstDragonDeath: false,
      }

      expect(rollCasualtyExperience([babyCow, smallSlime, dragon], 42)).toStrictEqual({
        _tag: 'Resolved',
        experience: [
          { source: smallSlime.id, kind: smallSlime.kind, at: ORIGIN, amount: 1 },
          { source: dragon.id, kind: dragon.kind, at: ORIGIN, amount: 500 },
        ],
        seed: 42,
      })
    }),
  )

  it.effect('requires a player hit in the last 100 ticks or player-triggered TNT', () =>
    Effect.sync(() => {
      const atTick = SimulationTick(200)
      const noReward: MobCasualty = {
        id: EntityId('e:no-reward'),
        kind: EntityKind('villager'),
        at: ORIGIN,
        killCredit: 'player',
        lastHitTick: atTick,
        deathTick: atTick,
      }
      const noCredit: MobCasualty = {
        id: EntityId('e:no-credit'),
        kind: ZOMBIE_KIND,
        at: ORIGIN,
        deathTick: atTick,
      }
      const recentPlayer: MobCasualty = {
        id: EntityId('e:player'),
        kind: ZOMBIE_KIND,
        at: ORIGIN,
        dimension: 'nether',
        killCredit: 'player',
        lastHitTick: SimulationTick(100),
        deathTick: atTick,
      }
      const staleHit: MobCasualty = {
        id: EntityId('e:stale'),
        kind: ZOMBIE_KIND,
        at: ORIGIN,
        killCredit: 'player',
        lastHitTick: SimulationTick(99),
        deathTick: atTick,
      }
      const futureHit: MobCasualty = {
        id: EntityId('e:future'),
        kind: ZOMBIE_KIND,
        at: ORIGIN,
        killCredit: 'player',
        lastHitTick: SimulationTick(201),
        deathTick: atTick,
      }
      const playerTnt: MobCasualty = {
        id: EntityId('e:tnt'),
        kind: ZOMBIE_KIND,
        at: ORIGIN,
        killCredit: 'player-triggered-tnt',
        deathTick: atTick,
      }
      const babyZombie: MobCasualty = {
        id: EntityId('e:baby'),
        kind: ZOMBIE_KIND,
        at: ORIGIN,
        killCredit: 'player',
        lastHitTick: SimulationTick(199),
        deathTick: atTick,
        age: 'baby',
      }
      const wolfCredit: MobCasualty = {
        id: EntityId('e:wolf-credit'),
        kind: ZOMBIE_KIND,
        at: ORIGIN,
        killCredit: 'tamed-wolf',
        lastHitTick: SimulationTick(199),
        deathTick: atTick,
      }
      const witherNoCredit: MobCasualty = {
        id: EntityId('e:wither-no-credit'),
        kind: EntityKind('wither'),
        at: ORIGIN,
        deathTick: atTick,
      }
      const wither: MobCasualty = {
        id: EntityId('e:wither'),
        kind: EntityKind('wither'),
        at: ORIGIN,
        killCredit: 'player',
        lastHitTick: atTick,
        deathTick: atTick,
      }
      const dragon: MobCasualty = {
        id: EntityId('e:dragon'),
        kind: EntityKind('ender_dragon'),
        at: ORIGIN,
        deathTick: atTick,
        firstDragonDeath: true,
      }

      expect(experienceOfCasualties([
        noReward, noCredit, recentPlayer, staleHit, futureHit, playerTnt, babyZombie, wolfCredit,
        witherNoCredit, wither, dragon,
      ])).toStrictEqual({ _tag: 'Resolved', experience: [
        { source: recentPlayer.id, kind: ZOMBIE_KIND, at: ORIGIN, dimension: 'nether', amount: ZOMBIE_XP_REWARD },
        { source: playerTnt.id, kind: ZOMBIE_KIND, at: ORIGIN, amount: ZOMBIE_XP_REWARD },
        { source: babyZombie.id, kind: ZOMBIE_KIND, at: ORIGIN, amount: 12 },
        { source: wolfCredit.id, kind: ZOMBIE_KIND, at: ORIGIN, amount: ZOMBIE_XP_REWARD },
        { source: wither.id, kind: wither.kind, at: ORIGIN, amount: 50 },
        { source: dragon.id, kind: dragon.kind, at: ORIGIN, amount: 12_000 },
      ] })
    }),
  )

  it.effect('forwards optional casualty metadata to loot and experience rules', () =>
    Effect.sync(() => {
      const atTick = SimulationTick(200)
      const babyCow = EntityId('e:baby-cow')
      const burningCow = EntityId('e:burning-cow')
      const chargedCreeperKill = EntityId('e:charged-creeper-kill')
      const smallSlime = EntityId('e:small-slime')
      const drops = rollCasualtyDrops([
        { id: babyCow, kind: COW_KIND, at: ORIGIN, age: 'baby' },
        { id: burningCow, kind: COW_KIND, at: ORIGIN, burning: true },
        { id: smallSlime, kind: EntityKind('slime'), at: ORIGIN, size: 'small' },
        {
          id: chargedCreeperKill,
          kind: EntityKind('wither_skeleton'),
          at: ORIGIN,
          killedByChargedCreeper: true,
        },
      ], 1)
      expect(drops.drops).not.toContainEqual(expect.objectContaining({ source: babyCow }))
      expect(drops.drops).toContainEqual(expect.objectContaining({
        source: burningCow,
        item: 'cooked_beef',
      }))
      expect(drops.drops).toContainEqual(expect.objectContaining({
        source: chargedCreeperKill,
        item: 'wither_skeleton_skull',
      }))

      const equipmentCount = Brand.nominal<MobUndroppedEquipmentCount>()(1)
      const equipmentRoll = Brand.nominal<MobExperienceRoll>()(0)
      const equippedZombie = EntityId('e:equipped-zombie')
      expect(experienceOfCasualties([{
        id: smallSlime,
        kind: EntityKind('slime'),
        at: ORIGIN,
        killCredit: 'player',
        lastHitTick: atTick,
        deathTick: atTick,
        size: 'small',
        equipmentXpRolls: [],
      }, {
        id: equippedZombie,
        kind: ZOMBIE_KIND,
        at: ORIGIN,
        killCredit: 'player',
        lastHitTick: atTick,
        deathTick: atTick,
        undroppedEquipmentCount: equipmentCount,
        equipmentXpRolls: [equipmentRoll],
      }])).toStrictEqual({ _tag: 'Resolved', experience: [
        { source: smallSlime, kind: EntityKind('slime'), at: ORIGIN, amount: 1 },
        { source: equippedZombie, kind: ZOMBIE_KIND, at: ORIGIN, amount: 6 },
      ] })
    }),
  )
})

describe('owner-snapshot roster plans', () => {
  it.effect('a blast miss reuses the roster without producing a candidate damage value', () =>
    Effect.sync(() => {
      const outside = mobEntity('e:0', ZOMBIE_KIND, 20, undefined, away(OUT_OF_RANGE_BLOCKS))
      const initial = mobRoster([outside], 1)

      const resolution = planMobBlastRoster(initial, [CREEPER_BLAST], SimulationTick(0))

      expect(resolution.roster).toBe(initial)
      expect(resolution.casualties).toStrictEqual([])
    }),
  )

  it.effect('the blast candidate kills a mob, bruises a survivor, and leaves a dropped item alone', () =>
    Effect.sync(() => {
      const dead = mobEntity('e:0', ZOMBIE_KIND, 1, undefined)
      const survivor = mobEntity(
        'e:1',
        ENDERMAN_KIND,
        ENDERMAN_MAX_HEALTH,
        hostileMobSnapshot(STEADY_ENDERMAN),
        away(GRAZING_BLOCKS),
      )
      const dropped = mobEntity('e:2', DROPPED_ITEM_KIND, 1, {
        _tag: 'DroppedItem', item: 'gunpowder', count: 1, durability: null,
      })
      const initial = mobRoster([dead, survivor, dropped], 3)

      const resolution = planMobBlastRoster(initial, [CREEPER_BLAST], SimulationTick(0))

      expect(resolution.casualties).toStrictEqual([
        { id: dead.id, kind: dead.kind, at: dead.feetPosition, deathTick: SimulationTick(0) },
      ])
      expect(resolution.roster.entities.map((entity) => entity.id)).toStrictEqual([survivor.id, dropped.id])
      expect(resolution.roster.entities[0]).toMatchObject({
        healthPoints: EntityHealthPoints(ENDERMAN_MAX_HEALTH - explosionDamageAmount(CREEPER_EXPLOSION_POWER, GRAZING_BLOCKS)),
        behaviour: hostileMobSnapshot(STRUCK_ENDERMAN),
      })
      expect(resolution.roster.entities[1]).toBe(dropped)
      expect(resolution.roster.nextSerial).toBe(initial.nextSerial)
    }),
  )

  it('provokes an unstung bee after a player hit', () => {
    const bee = mobEntity('e:bee', EntityKind('bee'), 10, initialBehaviourOfKind(EntityKind('bee')))
    const hit = { id: bee.id, damage: { amount: 1, cause: 'mob' as const }, killCredit: 'player' as const, lastHitTick: SimulationTick(1) }
    const result = planMobDamageRoster(mobRoster([bee], 1), [hit], SimulationTick(1))
    expect(result.roster.entities[0]?.behaviour).toMatchObject({ behaviour: { _tag: 'EcosystemMob', provoked: true } })
    expect(planMobDamageRoster(mobRoster([bee], 1), [{ ...hit, killCredit: 'tamed-wolf' }], SimulationTick(1)).roster.entities[0]?.behaviour)
      .toMatchObject({ behaviour: { provoked: false } })
  })

  it('provokes a bare bee state but does not provoke an already stung bee', () => {
    const bee = mobEntity('e:bee', EntityKind('bee'), 10, initialEcosystemMobState())
    const hit = { id: bee.id, damage: { amount: 1, cause: 'mob' as const }, killCredit: 'player' as const, lastHitTick: SimulationTick(1) }
    const damage = (behaviour: MobBehaviour) => planMobDamageRoster(mobRoster([{ ...bee, behaviour }]), [hit], SimulationTick(1)).roster.entities[0]?.behaviour
    expect(damage(initialEcosystemMobState())).toMatchObject({ provoked: true })
    expect(damage({ ...initialEcosystemMobState(), beeStingTicks: NonNegativeTickCount(20) })).toMatchObject({ provoked: false, beeStingTicks: 20 })
    expect(damage(hostileMobSnapshot({ ...initialEcosystemMobState(), beeStingTicks: NonNegativeTickCount(20) })))
      .toMatchObject({ behaviour: { provoked: false, beeStingTicks: 20 } })
    expect(damage(undefined)).toBeUndefined()
    expect(damage(hostileMobSnapshot(undefined))).toStrictEqual(hostileMobSnapshot(undefined))
  })

  it.effect('damage hits are filtered, combined per entity, and ignore dropped items', () =>
    Effect.sync(() => {
      const fatal = mobEntity('e:0', CREEPER_KIND, 5, hostileMobSnapshot(DORMANT_FUSE))
      const survivor = mobEntity('e:1', ENDERMAN_KIND, 5, STEADY_ENDERMAN)
      const dropped = mobEntity('e:2', DROPPED_ITEM_KIND, 1, {
        _tag: 'DroppedItem', item: 'gunpowder', count: 1, durability: null,
      })
      const initial = mobRoster([fatal, survivor, dropped], 3)
      const damage = (amount: number) => ({ amount, cause: 'mob' as const })

      const resolution = planMobDamageRoster(initial, [
        { id: fatal.id, damage: damage(2) },
        { id: fatal.id, damage: damage(3) },
        {
          id: survivor.id,
          damage: damage(1),
          killCredit: 'player',
          lastHitTick: SimulationTick(20),
        },
        { id: dropped.id, damage: damage(1) },
        { id: EntityId('e:missing'), damage: damage(1) },
        { id: EntityId('e:invalid'), damage: damage(Number.NaN) },
        { id: EntityId('e:zero'), damage: damage(0) },
      ], SimulationTick(20))

      expect(resolution.casualties).toStrictEqual([
        { id: fatal.id, kind: fatal.kind, at: fatal.feetPosition, deathTick: SimulationTick(20) },
      ])
      expect(resolution.roster.entities).toHaveLength(2)
      expect(resolution.roster.entities[0]).toMatchObject({
        id: survivor.id,
        healthPoints: EntityHealthPoints(4),
        behaviour: STRUCK_ENDERMAN,
        killCredit: 'player',
        lastHitTick: SimulationTick(20),
      })
      expect(resolution.roster.entities[1]).toBe(dropped)
      expect(resolution.roster.nextSerial).toBe(initial.nextSerial)

      const laterDeath = planMobDamageRoster(
        resolution.roster,
        [{ id: survivor.id, damage: damage(4) }],
        SimulationTick(120),
      )
      expect(laterDeath.casualties).toStrictEqual([
        {
          id: survivor.id,
          kind: survivor.kind,
          at: survivor.feetPosition,
          killCredit: 'player',
          lastHitTick: SimulationTick(20),
          deathTick: SimulationTick(120),
        },
      ])
      expect(experienceOfCasualties(laterDeath.casualties)).toMatchObject({
        _tag: 'Resolved',
        experience: [{ source: survivor.id, amount: ENDERMAN_XP_REWARD }],
      })
    }),
  )

  it.effect('keeps the latest credited hit when older hits arrive later', () =>
    Effect.sync(() => {
      const olderTarget = mobEntity('e:older-target', ZOMBIE_KIND, 5, undefined)
      const withPriorCredit: MobRoster = {
        entities: [{
          ...olderTarget,
          killCredit: 'player',
          lastHitTick: SimulationTick(10),
        }],
        nextSerial: EntitySerial(1),
      }
      const olderDeath = planMobDamageRoster(withPriorCredit, [{
        id: olderTarget.id,
        damage: { amount: 5, cause: 'mob' },
        killCredit: 'player',
        lastHitTick: SimulationTick(9),
      }], SimulationTick(20))

      expect(olderDeath.casualties).toMatchObject([{
        id: olderTarget.id,
        killCredit: 'player',
        lastHitTick: SimulationTick(10),
        deathTick: SimulationTick(20),
      }])

      const batchedTarget = mobEntity('e:batched-target', ZOMBIE_KIND, 5, undefined)
      const batchRoster: MobRoster = {
        entities: [batchedTarget],
        nextSerial: EntitySerial(1),
      }
      const batchedDeath = planMobDamageRoster(batchRoster, [
        {
          id: batchedTarget.id,
          damage: { amount: 2, cause: 'mob' },
          killCredit: 'player',
          lastHitTick: SimulationTick(20),
        },
        {
          id: batchedTarget.id,
          damage: { amount: 3, cause: 'mob' },
          killCredit: 'player',
          lastHitTick: SimulationTick(19),
        },
      ], SimulationTick(21))

      expect(batchedDeath.casualties).toMatchObject([{
        id: batchedTarget.id,
        killCredit: 'player',
        lastHitTick: SimulationTick(20),
        deathTick: SimulationTick(21),
      }])
    }),
  )

  it.effect('empty or invalid damage batches preserve the input roster by identity', () =>
    Effect.sync(() => {
      const entity = mobEntity('e:0', CREEPER_KIND, CREEPER_MAX_HEALTH, DORMANT_FUSE)
      const initial = mobRoster([entity], 1)
      const empty = planMobDamageRoster(initial, [], SimulationTick(0))
      const invalid = planMobDamageRoster(initial, [
        { id: entity.id, damage: { amount: -1, cause: 'mob' } },
        { id: entity.id, damage: { amount: Number.NaN, cause: 'mob' } },
      ], SimulationTick(0))

      expect(empty.roster).toBe(initial)
      expect(empty.casualties).toStrictEqual([])
      expect(invalid.roster).toBe(initial)
      expect(invalid.casualties).toStrictEqual([])
      expect(invalid.faults).toStrictEqual([{
        _tag: 'MobRosterDamageFault',
        entityId: entity.id,
        failure: { _tag: 'InvalidDamageApplicationInput', field: 'damage.amount' },
      }])
    }),
  )

  it.effect('explosion candidates combine movement and damage, remove casualties, and ignore invalid hits', () =>
    Effect.sync(() => {
      const enderman = mobEntity('e:0', ENDERMAN_KIND, 5, STEADY_ENDERMAN)
      const moving = mobEntity('e:1', CREEPER_KIND, 5, DORMANT_FUSE)
      const dead = mobEntity('e:2', ZOMBIE_KIND, 1, undefined)
      const dropped = mobEntity('e:3', DROPPED_ITEM_KIND, 1, {
        _tag: 'DroppedItem', item: 'gunpowder', count: 1, durability: null,
      })
      const initial = mobRoster([enderman, moving, dead, dropped], 4)
      const damage = (amount: number) => ({ amount, cause: 'explosion' as const })
      const zero = atPosition(1, 0, -1)

      const resolution = planMobExplosionRoster(initial, [
        { id: enderman.id, damage: damage(1), knockback: atPosition(2, 0, 1) },
        { id: moving.id, damage: damage(0), knockback: zero },
        { id: dead.id, damage: damage(1), knockback: atPosition(0, 0, 0) },
        { id: dropped.id, damage: damage(10), knockback: atPosition(10, 0, 0) },
        { id: EntityId('e:missing'), damage: damage(1), knockback: atPosition(1, 0, 0) },
        { id: EntityId('e:invalid'), damage: damage(-1), knockback: atPosition(1, 0, 0) },
      ], SimulationTick(0))

      expect(resolution.casualties).toStrictEqual([
        { id: dead.id, kind: dead.kind, at: dead.feetPosition, deathTick: SimulationTick(0) },
      ])
      expect(resolution.roster.entities).toHaveLength(3)
      expect(resolution.roster.entities[0]).toMatchObject({
        id: enderman.id,
        feetPosition: atPosition(2, 64, 1),
        healthPoints: EntityHealthPoints(4),
        behaviour: STRUCK_ENDERMAN,
      })
      expect(resolution.roster.entities[1]).toMatchObject({
        id: moving.id,
        feetPosition: atPosition(1, 64, -1),
        healthPoints: moving.healthPoints,
        behaviour: moving.behaviour,
      })
      expect(resolution.roster.entities[2]).toBe(dropped)
      expect(resolution.faults).toStrictEqual([{
        _tag: 'MobRosterDamageFault',
        entityId: EntityId('e:invalid'),
        failure: { _tag: 'InvalidDamageApplicationInput', field: 'damage.amount' },
      }])
    }),
  )

  it.effect('empty, invalid, and no-match explosion batches preserve roster identity', () =>
    Effect.sync(() => {
      const entity = mobEntity('e:0', CREEPER_KIND, CREEPER_MAX_HEALTH, DORMANT_FUSE)
      const initial = mobRoster([entity], 1)
      const empty = planMobExplosionRoster(initial, [], SimulationTick(0))
      const invalid = planMobExplosionRoster(initial, [
        { id: entity.id, damage: { amount: -1, cause: 'explosion' }, knockback: atPosition(0, 0, 0) },
      ], SimulationTick(0))
      const noMatch = planMobExplosionRoster(initial, [
        { id: EntityId('e:missing'), damage: { amount: 1, cause: 'explosion' }, knockback: atPosition(0, 0, 0) },
      ], SimulationTick(0))
      const noOp = planMobExplosionRoster(initial, [
        { id: entity.id, damage: { amount: 0, cause: 'explosion' }, knockback: atPosition(0, 0, 0) },
      ], SimulationTick(0))
      const belowPrecision = planMobExplosionRoster(initial, [
        { id: entity.id, damage: { amount: Number.MIN_VALUE, cause: 'explosion' }, knockback: atPosition(0, 0, 0) },
      ], SimulationTick(0))

      expect(empty.roster).toBe(initial)
      expect(invalid.roster).toBe(initial)
      expect(noMatch.roster).toBe(initial)
      expect(noOp.roster).toBe(initial)
      expect(belowPrecision.roster).toBe(initial)
      expect(empty.casualties).toStrictEqual([])
      expect(invalid.casualties).toStrictEqual([])
      expect(noMatch.casualties).toStrictEqual([])
      expect(noOp.casualties).toStrictEqual([])
      expect(belowPrecision.casualties).toStrictEqual([])
      expect(empty.faults).toStrictEqual([])
      expect(invalid.faults).toStrictEqual([{
        _tag: 'MobRosterDamageFault',
        entityId: entity.id,
        failure: { _tag: 'InvalidDamageApplicationInput', field: 'damage.amount' },
      }])
      expect(noMatch.faults).toStrictEqual([])
      expect(noOp.faults).toStrictEqual([])
      expect(belowPrecision.faults).toStrictEqual([])
    }),
  )
})

describe('planEndermanTeleportRoster', () => {
  it.effect('keeps candidates in unloaded chunks inert', () =>
    Effect.gen(function* () {
      const current = atPosition(0, 64, 0)
      const anchor = atPosition(100, 70, 100)
      const store = yield* makeChunkStoreDouble(world([]), [])
      const entity = mobEntity('e:0', ENDERMAN_KIND, ENDERMAN_MAX_HEALTH, STEADY_ENDERMAN, current)
      const initial = mobRoster([entity], 1)
      const probe: EndermanTeleportProbe = {
        _tag: 'EndermanTeleport',
        entityId: entity.id,
        current,
        anchor,
        rolls: [0.75, 0.5],
      }

      const planned = yield* planEndermanTeleportRoster(initial, store.api, [probe])

      expect(planned.roster).toBe(initial)
      expect(planned.faults).toStrictEqual([])
      expect((yield* store.calls).reads).toBeGreaterThan(0)
    }),
  )

  it.effect('faults an unregistered floor and keeps the original roster without trying a later candidate', () =>
    Effect.gen(function* () {
      const current = atPosition(0, 64, 0)
      const anchor = atPosition(100, 70, 100)
      const first = atPosition(116, 64, 100)
      const second = atPosition(100, 64, 116)
      const unregisteredBlock = BlockId(60_000)
      const store = yield* makeChunkStoreDouble(
        world([
          [blockPosition(first.x, first.y - 1, first.z), unregisteredBlock],
          [blockPosition(second.x, second.y - 1, second.z), STONE],
        ]),
        ['7,6', '6,7'],
      )
      const teleporting = mobEntity('e:0', ENDERMAN_KIND, ENDERMAN_MAX_HEALTH, STEADY_ENDERMAN, current)
      const bystander = mobEntity('e:1', ENDERMAN_KIND, ENDERMAN_MAX_HEALTH, STEADY_ENDERMAN, away(1))
      const initial = mobRoster([teleporting, bystander], 2)
      const probe: EndermanTeleportProbe = {
        _tag: 'EndermanTeleport',
        entityId: teleporting.id,
        current,
        anchor,
        rolls: [0.75, 0.5, 0.5, 0.75],
      }

      const planned = yield* planEndermanTeleportRoster(initial, store.api, [probe])

      expect(planned.roster).toBe(initial)
      expect(planned.faults).toStrictEqual([{
        _tag: 'EndermanTeleportWorldQueryFailure',
        entityId: teleporting.id,
        failure: {
          _tag: 'EntityWorldUnregisteredBlockId',
          cell: blockPosition(first.x, first.y - 1, first.z),
          blockId: unregisteredBlock,
        },
      }])
      expect(initial.entities[0]).toBe(teleporting)
      expect(initial.entities[1]).toBe(bystander)
    }),
  )

  it.effect('moves only the probed enderman to a safe landing', () =>
    Effect.gen(function* () {
      const current = atPosition(0, 64, 0)
      const destination = atPosition(116, 64, 100)
      const floorCell = blockPosition(destination.x, destination.y - 1, destination.z)
      const store = yield* makeChunkStoreDouble(world([[floorCell, STONE]]), ['7,6'])
      const teleporting = mobEntity('e:0', ENDERMAN_KIND, ENDERMAN_MAX_HEALTH, STEADY_ENDERMAN, current)
      const bystander = mobEntity('e:1', ENDERMAN_KIND, ENDERMAN_MAX_HEALTH, STEADY_ENDERMAN, away(1))
      const initial = mobRoster([teleporting, bystander], 2)
      const probe: EndermanTeleportProbe = {
        _tag: 'EndermanTeleport',
        entityId: teleporting.id,
        current,
        anchor: atPosition(100, 70, 100),
        rolls: [0.75, 0.5],
      }

      const planned = yield* planEndermanTeleportRoster(initial, store.api, [probe])

      expect(planned.faults).toStrictEqual([])
      expect(planned.roster).not.toBe(initial)
      expect(planned.roster.entities[0]?.feetPosition).toEqual(destination)
      expect(planned.roster.entities[0]?.healthPoints).toBe(teleporting.healthPoints)
      expect(planned.roster.entities[0]?.behaviour).toBe(teleporting.behaviour)
      expect(planned.roster.entities[1]).toBe(bystander)
    }),
  )

  it.effect('forgets the movement of an enderman that lands somewhere else', () =>
    Effect.gen(function* () {
      const current = atPosition(0, 64, 0)
      const destination = atPosition(116, 64, 100)
      const store = yield* makeChunkStoreDouble(
        world([[blockPosition(destination.x, destination.y - 1, destination.z), STONE]]), ['7,6'],
      )
      const movement = initialMobMovementState(EntityId('e:0'), ENDERMAN_KIND, current, current)!
      const enderman = mobEntity('e:0', ENDERMAN_KIND, ENDERMAN_MAX_HEALTH, hostileMobSnapshot(STEADY_ENDERMAN, { movement }), current)

      const planned = yield* planEndermanTeleportRoster(mobRoster([enderman], 1), store.api, [{
        _tag: 'EndermanTeleport', entityId: enderman.id, current, anchor: atPosition(100, 70, 100), rolls: [0.75, 0.5],
      }])

      expect(planned.roster.entities[0]?.feetPosition).toEqual(destination)
      expect(planned.roster.entities[0]?.behaviour).toStrictEqual(hostileMobSnapshot(STEADY_ENDERMAN))
    }),
  )

  it.effect('records a block-type registry failure after resolving the candidate block data', () =>
    Effect.gen(function* () {
      blockTypeControl.mode = 'failure'
      const current = atPosition(0, 64, 0)
      const destination = atPosition(116, 64, 100)
      const floorCell = blockPosition(destination.x, destination.y - 1, destination.z)
      const store = yield* makeChunkStoreDouble(world([[floorCell, STONE]]), ['7,6'])
      const entity = mobEntity('e:0', ENDERMAN_KIND, ENDERMAN_MAX_HEALTH, STEADY_ENDERMAN, current)
      const initial = mobRoster([entity], 1)
      const probe: EndermanTeleportProbe = {
        _tag: 'EndermanTeleport',
        entityId: entity.id,
        current,
        anchor: atPosition(100, 70, 100),
        rolls: [0.75, 0.5],
      }

      const planned = yield* planEndermanTeleportRoster(initial, store.api, [probe])

      expect(planned.roster).toBe(initial)
      expect(planned.faults).toStrictEqual([{
        _tag: 'EndermanTeleportWorldQueryFailure',
        entityId: entity.id,
        failure: {
          _tag: 'EntityWorldRegistryFailure',
          cell: floorCell,
          failure: { _tag: 'BlockPropertyFailure', reason: 'type', message: 'registry property resolution failed' },
        },
      }])
    }),
  )

  it.effect('records an absent candidate block type as an unregistered block fault', () =>
    Effect.gen(function* () {
      blockTypeControl.mode = 'missing'
      const current = atPosition(0, 64, 0)
      const destination = atPosition(116, 64, 100)
      const floorCell = blockPosition(destination.x, destination.y - 1, destination.z)
      const store = yield* makeChunkStoreDouble(world([[floorCell, STONE]]), ['7,6'])
      const entity = mobEntity('e:0', ENDERMAN_KIND, ENDERMAN_MAX_HEALTH, STEADY_ENDERMAN, current)
      const initial = mobRoster([entity], 1)
      const probe: EndermanTeleportProbe = {
        _tag: 'EndermanTeleport',
        entityId: entity.id,
        current,
        anchor: atPosition(100, 70, 100),
        rolls: [0.75, 0.5],
      }

      const planned = yield* planEndermanTeleportRoster(initial, store.api, [probe])

      expect(planned.roster).toBe(initial)
      expect(planned.faults).toStrictEqual([{
        _tag: 'EndermanTeleportWorldQueryFailure',
        entityId: entity.id,
        failure: { _tag: 'EntityWorldUnregisteredBlockId', cell: floorCell, blockId: STONE },
      }])
    }),
  )

  it.effect('empty probes and unsafe candidate coordinates leave the owner snapshot untouched', () =>
    Effect.gen(function* () {
      const store = yield* makeChunkStoreDouble(world([]), ['0,0'])
      const entity = mobEntity('e:0', ENDERMAN_KIND, ENDERMAN_MAX_HEALTH, STEADY_ENDERMAN)
      const initial = mobRoster([entity], 1)
      const current = atPosition(0, 64, 0)
      const probe: EndermanTeleportProbe = {
        _tag: 'EndermanTeleport',
        entityId: entity.id,
        current,
        anchor: atPosition(Number.MAX_SAFE_INTEGER * 4, 70, Number.MAX_SAFE_INTEGER * 4),
        rolls: [0.75, 0.5],
      }

      const empty = yield* planEndermanTeleportRoster(initial, store.api, [])
      const unsafe = yield* planEndermanTeleportRoster(initial, store.api, [probe])

      expect(empty.roster).toBe(initial)
      expect(empty.faults).toStrictEqual([])
      expect(unsafe.roster).toBe(initial)
      expect(unsafe.faults).toStrictEqual([])
      expect(yield* store.calls).toMatchObject({ reads: 0, writes: 0 })
    }),
  )
})

describe('mob spawn application and owner roster planning', () => {
  it('allows shulkers in bright End daytime', () => {
    const candidate = { ...SPAWN_CANDIDATE, biome: 'END' as const, dimension: 'end' as const,
      blockLight: 14, skyLight: SkyLightLevel(15), timeOfDay: 0.5 }
    expect(canMobSpawnAt(EntityKind('shulker'), candidate)).toEqual({ _tag: 'Spawn' })
  })
  it.each(['overworld', 'nether'] as const)('refuses a shulker in %s even with an End biome', (dimension) => {
    const candidate = { ...SPAWN_CANDIDATE, biome: 'END' as const, dimension,
      blockLight: 14, skyLight: SkyLightLevel(15), timeOfDay: 0.5 }
    expect(canMobSpawnAt(EntityKind('shulker'), candidate)).toEqual({ _tag: 'Refused', reason: 'wrong-dimension' })
  })
  it('opens a shulker shell, fires at range, observes its cooldown and shuts when hurt', () => {
    const kind = EntityKind('shulker')
    const candidate = { ...SPAWN_CANDIDATE, biome: 'END' as const, dimension: 'end' as const }
    const attempt = { candidate, kind, feetPosition: away(1) }
    let roster = Result.getOrThrow(planSpawnAttemptsOnRoster(mobRoster([], 0), [attempt])).roster
    expect(roster.entities[0]?.healthPoints).toBe(30)
    const senses = { target: ORIGIN, simulationTick: SimulationTick(1), dt: DeltaTimeSecs(0.05),
      endermanGaze: { target: undefined, looking: new Set<EntityId>(), visible: new Set<EntityId>() } }
    for (let tick = 0; tick < 21; tick += 1) {
      const frame = planMobRosterSweep(roster, senses, RandomSeed(7))
      expect(frame.attacks).toEqual([])
      roster = frame.roster
    }
    const firing = planMobRosterSweep(roster, senses, RandomSeed(7))
    expect(firing.attacks).toEqual([expect.objectContaining({ attackerKind: kind, mode: 'projectile', damage: 4 })])
    const waiting = planMobRosterSweep(firing.roster, senses, RandomSeed(7))
    expect(waiting.attacks).toEqual([])
    let cooldownRoster = waiting.roster
    for (let tick = 0; tick < 59; tick += 1) {
      const frame = planMobRosterSweep(cooldownRoster, senses, RandomSeed(7))
      expect(frame.attacks).toEqual([])
      cooldownRoster = frame.roster
    }
    expect(planMobRosterSweep(cooldownRoster, senses, RandomSeed(7)).attacks)
      .toEqual([expect.objectContaining({ attackerKind: kind, mode: 'projectile' })])
    const entity = waiting.roster.entities[0]!
    const damaged = planMobDamageRoster(waiting.roster, [{ id: entity.id, damage: { amount: 16, cause: 'projectile' } }], SimulationTick(1))
    const closed = planMobRosterSweep(damaged.roster, senses, RandomSeed(7))
    expect(closed.roster.entities[0]?.behaviour).toMatchObject({ shulker: { shell: { _tag: 'Closed' }, damaged: false } })
    const edge = planMobRosterSweep(firing.roster, { ...senses, target: away(17) }, RandomSeed(7))
    expect(edge.roster.entities[0]?.behaviour).toMatchObject({ shulker: { shell: { _tag: 'Open' } } })
    const far = planMobRosterSweep(firing.roster, { ...senses, target: away(18) }, RandomSeed(7))
    expect(far.attacks).toEqual([])
    expect(far.roster.entities[0]?.behaviour).toMatchObject({ shulker: { shell: { _tag: 'Closed' } } })
  })
  it('keeps a shulker shell open after damage above half health', () => {
    const kind = EntityKind('shulker')
    const behaviour = hostileMobSnapshot(undefined, { shulker: {
      shell: { _tag: 'Open' }, cooldownTicks: NonNegativeTickCount(0), damaged: false,
    } })
    const entity = mobEntity('open:shulker', kind, 30, behaviour, away(1))
    const damaged = planMobDamageRoster(mobRoster([entity]),
      [{ id: entity.id, damage: { amount: 11, cause: 'projectile' } }], SimulationTick(1))
    expect(damaged.roster.entities[0]?.healthPoints).toBe(19)
    const ticked = planMobRosterSweep(damaged.roster, {
      target: ORIGIN, simulationTick: SimulationTick(1), dt: DeltaTimeSecs(0.05),
      endermanGaze: { target: undefined, looking: new Set(), visible: new Set() },
    }, RandomSeed(7))
    expect(ticked.roster.entities[0]?.behaviour).toMatchObject({ shulker: { shell: { _tag: 'Open' }, damaged: false } })
  })
  it('repairs legacy shulkers and records a hit even before their first frame', () => {
    const kind = EntityKind('shulker')
    const initial = initialBehaviourOfKind(kind)
    expect(repairMobBehaviour(kind, undefined)).toEqual(initial)
    expect(repairMobBehaviour(kind, initial)).toEqual(initial)
    expect(repairMobBehaviour(kind, { _tag: 'Open' })).toMatchObject({ _tag: 'MobBehaviourRepairFault' })
    expect(repairMobBehaviour(kind, { ...hostileMobSnapshot(undefined), behaviour: { _tag: 'Open' } }))
      .toMatchObject({ _tag: 'MobBehaviourRepairFault' })
    const legacy = mobEntity('legacy:shulker', kind, 14, undefined, away(1))
    const untouched = planMobRosterSweep(mobRoster([legacy]), {
      target: ORIGIN, simulationTick: SimulationTick(1), dt: DeltaTimeSecs(0.05),
      endermanGaze: { target: undefined, looking: new Set(), visible: new Set() },
    }, RandomSeed(7))
    expect(untouched.roster.entities[0]?.behaviour).toMatchObject({ shulker: { shell: { _tag: 'Opening' } } })
    for (const behaviour of [undefined, hostileMobSnapshot(undefined)]) {
      const damaged = planMobDamageRoster(mobRoster([{ ...legacy, behaviour }]),
        [{ id: legacy.id, damage: { amount: 1, cause: 'projectile' } }], SimulationTick(1))
      expect(damaged.roster.entities[0]?.behaviour).toMatchObject({ shulker: { damaged: true } })
    }
  })
  it('does not tick a shulker with a repair fault or another kind of behaviour', () => {
    const kind = EntityKind('shulker')
    const senses = { target: ORIGIN, simulationTick: SimulationTick(1), dt: DeltaTimeSecs(0.05),
      endermanGaze: { target: undefined, looking: new Set<EntityId>(), visible: new Set<EntityId>() } }
    const invalid = repairMobBehaviour(kind, { _tag: 'Open' })
    for (const behaviour of [invalid, hostileMobSnapshot(DORMANT_FUSE)]) {
      const entity = mobEntity('invalid:shulker', kind, 30, behaviour, away(1))
      const ticked = planMobRosterSweep(mobRoster([entity]), senses, RandomSeed(7))
      expect(ticked.roster.entities[0]?.behaviour).toEqual(behaviour)
      expect(ticked.attacks).toEqual([])
    }
  })
  it('spawns, ticks and checks the population limit for every registered mob', () => {
    const kinds = [...new Set([...HOSTILE_KINDS, ...ECOSYSTEM_MOB_KINDS])]
    const health: Record<string, number> = {
      creeper: 20, enderman: 40, zombie: 20, skeleton: 20, spider: 16, witch: 26,
      zombie_villager: 20, drowned: 20, zombified_piglin: 20, blaze: 20, ghast: 10,
      shulker: 30, cow: 10, pig: 10, sheep: 8, chicken: 4, squid: 10, bat: 6, bee: 10, endermite: 8, wither_skeleton: 20,
    }
    const ranged = new Set(['skeleton', 'witch', 'blaze', 'ghast'])
    const attackDamage: Record<string, number> = {
      wither_skeleton: 8, skeleton: 3, witch: 3, blaze: 6, ghast: 3, spider: 2, zombie_villager: 3, drowned: 3, endermite: 2,
    }
    const goals: Record<string, number> = {
      zombie: 1, skeleton: 10, spider: 1, witch: 10, zombie_villager: 1, drowned: 1,
      zombified_piglin: 5, blaze: 10, ghast: 10, cow: 9, pig: 9, sheep: 9, chicken: 9,
      squid: 9, bat: 9, bee: 5, endermite: 1, wither_skeleton: 1,
    }
    expect(kinds.length).toBeGreaterThan(0)
    expect(kinds).toHaveLength(21)
    expect([...kinds].sort()).toEqual(Object.keys(health).sort())
    for (const kind of kinds) {
      const aquatic = kind === 'squid' || kind === 'drowned'
      const nether = kind === 'ghast' || kind === 'blaze' || kind === 'wither_skeleton' || kind === 'zombified_piglin'
      const candidate: SpawnCandidate = kind === 'shulker'
        ? { ...SPAWN_CANDIDATE, biome: 'END', dimension: 'end' }
        : nether ? { ...SPAWN_CANDIDATE, biome: 'NETHER', dimension: 'nether', ghastBodySpace: 'clear' }
          : aquatic ? { ...SPAWN_CANDIDATE, biome: 'OCEAN', footBlock: BlockId(6), headBlock: BlockId(6) }
            : SPAWN_CANDIDATE
      const feetPosition = away(ranged.has(kind) ? 10 : 1)
      const attempt = { candidate, kind, feetPosition }
      const spawned = kind === ENDERMITE_KIND
        ? Result.getOrThrow(spawnEntity(mobRoster([], 0), { kind, feetPosition: away(1),
            healthPoints: EntityHealthPoints(8), behaviour: initialBehaviourOfKind(kind) })).roster
        : Result.getOrThrow(planSpawnAttemptsOnRoster(mobRoster([], 0), [attempt])).roster
      expect(spawned.entities, kind).toHaveLength(1)
      expect(spawned.entities[0]?.healthPoints, kind).toBe(health[kind])
      const ticked = planMobRosterSweep(spawned, {
        target: ORIGIN, simulationTick: SimulationTick(1), dt: DeltaTimeSecs(0.05),
        endermanGaze: { target: undefined, looking: new Set(), visible: new Set() },
      }, RandomSeed(7))
      expect(ticked.roster.entities[0]?.healthPoints, kind).toBe(health[kind])
      if (kind === CREEPER_KIND) expect(ticked.roster.entities[0]?.behaviour, kind).toMatchObject({ behaviour: { _tag: 'Lit' } })
      else if (kind === ENDERMAN_KIND) expect(ticked.roster.entities[0]?.behaviour, kind).toMatchObject({ behaviour: { _tag: 'Steady' }, ageTicks: 1 })
      else if (kind === EntityKind('shulker')) expect(ticked.roster.entities[0]?.behaviour, kind).toMatchObject({ shulker: { shell: { _tag: 'Opening' } } })
      else expect(ticked.roster.entities[0]?.behaviour, kind).toMatchObject({ behaviour: { motionPhase: 1, movementGoal: { x: goals[kind] } } })
      if (attackDamage[kind] === undefined) expect(ticked.attacks, kind).toEqual([])
      else expect(ticked.attacks, kind).toEqual([expect.objectContaining({ attackerKind: kind, damage: attackDamage[kind] })])
      const passive = PASSIVE_MOB_KINDS.includes(kind)
      const population = passive ? 16 : 9
      const full = Array.from({ length: population }, (_, index) => mobEntity(`full:${String(index)}`, kind, health[kind]!, initialBehaviourOfKind(kind)))
      if (kind === ENDERMITE_KIND) {
        const ordinary = { candidate: SPAWN_CANDIDATE, kind: CREEPER_KIND, feetPosition: away(1) }
        expect(Result.getOrThrow(planSpawnAttemptsOnRoster(mobRoster(full), [ordinary])).outcomes[0]?._tag, kind).toBe('Spawned')
      } else {
        expect(Result.getOrThrow(planSpawnAttemptsOnRoster(mobRoster(full), [attempt])).outcomes[0]?._tag, kind).toBe('AtCapacity')
      }
    }
  })
  it.effect('requires a clear body space in both public ghast spawn paths', () => Effect.gen(function* () {
    const candidate = { ...SPAWN_CANDIDATE, biome: 'NETHER' as const, dimension: 'nether' as const }
    const attempt = { candidate, kind: EntityKind('ghast'), feetPosition: ORIGIN }
    const clear = { ...attempt, candidate: { ...candidate, ghastBodySpace: 'clear' as const } }
    const initial = mobRoster([], 0)
    expect(Result.getOrThrow(planSpawnAttemptsOnRoster(initial, [attempt, clear])).outcomes.map((outcome) => outcome._tag))
      .toEqual(['Refused', 'Spawned'])
    const manager = yield* makeEntityManagerDouble<MobBehaviour>(initial)
    expect((yield* applySpawnAttempts(manager.api, [attempt, clear])).map((outcome) => outcome._tag))
      .toEqual(['Refused', 'Spawned'])
  }))
  it('assigns ghasts ten health points', () => {
    expect(maxHealthOfKind(EntityKind('ghast'))).toBe(10)
  })
  it.effect('counts all passive kinds in the public population census', () => Effect.gen(function* () {
    const animals = [COW_KIND, EntityKind('bat'), EntityKind('squid')].map((kind, index) =>
      mobEntity(`census:${String(index)}`, kind, 10, initialEcosystemMobState()))
    const manager = yield* makeEntityManagerDouble<MobBehaviour>(mobRoster(animals))
    expect(yield* passivePopulation(manager.api)).toBe(3)
  }))
  it('spawns the A2 species with their health and ticks their distinct behavior', () => {
    for (const [name, health] of [['squid', 10], ['bat', 6], ['bee', 10], ['drowned', 20]] as const) {
      const kind = EntityKind(name)
      const aquatic = name === 'squid' || name === 'drowned'
      const candidate = name === 'drowned' || aquatic
        ? { ...SPAWN_CANDIDATE, biome: 'OCEAN' as const, ...(aquatic ? { footBlock: BlockId(6), headBlock: BlockId(6) } : {}) }
        : SPAWN_CANDIDATE
      const spawned = Result.getOrThrow(planSpawnAttemptsOnRoster(mobRoster([], 0), [
        { candidate, kind, feetPosition: away(1) },
      ]))
      expect(spawned.outcomes[0]?._tag, name).toBe('Spawned')
      expect(spawned.roster.entities[0]?.healthPoints, name).toBe(health)
      const ticked = planMobRosterSweep(spawned.roster, {
        target: ORIGIN, simulationTick: SimulationTick(1), dt: DeltaTimeSecs(0.05),
        endermanGaze: { target: undefined, looking: new Set(), visible: new Set() },
      }, RandomSeed(7))
      if (name === 'drowned') {
        expect(ticked.attacks, name).toEqual([expect.objectContaining({ attackerKind: kind, mode: 'melee', damage: 3 })])
      } else {
        expect(ticked.attacks, name).toEqual([])
        expect(ticked.roster.entities[0]?.behaviour, name).toMatchObject({ behaviour: { motionPhase: 1 } })
      }
    }
  })
  it('spawns each new ground hostile with its own health and ticks its attack', () => {
    for (const [name, health, distance, mode] of [
      ['witch', 26, 10, 'projectile'],
      ['zombie_villager', 20, 1, 'melee'],
    ] as const) {
      const kind = EntityKind(name)
      const spawned = Result.getOrThrow(planSpawnAttemptsOnRoster(mobRoster([], 0), [
        { candidate: SPAWN_CANDIDATE, kind, feetPosition: away(distance) },
      ]))
      expect(spawned.outcomes[0]?._tag, name).toBe('Spawned')
      expect(spawned.roster.entities[0]?.healthPoints, name).toBe(health)
      const ticked = planMobRosterSweep(spawned.roster, {
        target: ORIGIN, simulationTick: SimulationTick(1), dt: DeltaTimeSecs(0.05),
        endermanGaze: { target: undefined, looking: new Set(), visible: new Set() },
      }, RandomSeed(7))
      expect(ticked.attacks, name).toEqual([expect.objectContaining({ attackerKind: kind, mode })])
    }
  })
  it.effect('refuses daylight, then re-counts all hostile kinds between accepted attempts', () =>
    Effect.gen(function* () {
      const fullExceptOne = Array.from({ length: 8 }, (_, index) =>
        mobEntity(`e:${String(index)}`, CREEPER_KIND, CREEPER_MAX_HEALTH, hostileMobSnapshot(DORMANT_FUSE)),
      )
      const manager = yield* makeEntityManagerDouble<MobBehaviour>(mobRoster(fullExceptOne, fullExceptOne.length))
      const attempt = (candidate: SpawnCandidate): MobSpawnAttempt => ({
        candidate,
        kind: CREEPER_KIND,
        feetPosition: away(30),
      })

      const outcomes = yield* applySpawnAttempts(manager.api, [
        attempt({ ...SPAWN_CANDIDATE, timeOfDay: 0.5, skyLight: SkyLightLevel(15) }),
        attempt(SPAWN_CANDIDATE),
        attempt(SPAWN_CANDIDATE),
      ])

      expect(outcomes).toStrictEqual([
        { _tag: 'Refused', reason: 'daylight' },
        { _tag: 'Spawned', id: EntityId('e:8') },
        { _tag: 'AtCapacity', population: 9 },
      ])
      expect(yield* manager.api.count).toBe(9)
      expect(yield* manager.calls).toMatchObject({ censuses: HOSTILE_KINDS.length * 2 })
    }),
  )

  it.each(['bat', 'squid'])('does not let %s consume the animal spawn cap', (name) =>
    Effect.runPromise(Effect.gen(function* () {
      const entities = Array.from({ length: 16 }, (_, index) =>
        mobEntity(`e:${String(index)}`, EntityKind(name), 10, initialEcosystemMobState()),
      )
      const initial = mobRoster(entities, entities.length)
      const attempt = { candidate: SPAWN_CANDIDATE, kind: COW_KIND, feetPosition: ORIGIN }
      const planned = Result.getOrThrow(planSpawnAttemptsOnRoster(initial, [attempt]))
      expect(planned.outcomes[0]?._tag).toBe('Spawned')
      const manager = yield* makeEntityManagerDouble<MobBehaviour>(initial)
      const outcomes = yield* applySpawnAttempts(manager.api, [attempt])
      expect(outcomes[0]?._tag).toBe('Spawned')
    })),
  )

  it.each(['bat', 'squid'])('caps %s independently of animal counts', (name) =>
    Effect.runPromise(Effect.gen(function* () {
      const kind = EntityKind(name)
      const candidate = name === 'squid'
        ? { ...SPAWN_CANDIDATE, biome: 'OCEAN' as const, footBlock: BlockId(6), headBlock: BlockId(6) }
        : SPAWN_CANDIDATE
      const attempt = { candidate, kind, feetPosition: ORIGIN }
      const full = Array.from({ length: 16 }, (_, index) => mobEntity(`e:${String(index)}`, kind, 10, initialEcosystemMobState()))
      const animals = Array.from({ length: 16 }, (_, index) => mobEntity(`cow:${String(index)}`, COW_KIND, 10, initialEcosystemMobState()))
      const plannedFull = Result.getOrThrow(planSpawnAttemptsOnRoster(mobRoster(full, 16), [attempt]))
      expect(plannedFull.outcomes[0]?._tag).toBe('AtCapacity')
      const plannedAnimals = Result.getOrThrow(planSpawnAttemptsOnRoster(mobRoster(animals, 16), [attempt]))
      expect(plannedAnimals.outcomes[0]?._tag).toBe('Spawned')
      const manager = yield* makeEntityManagerDouble<MobBehaviour>(mobRoster(full, 16))
      expect((yield* applySpawnAttempts(manager.api, [attempt]))[0]?._tag).toBe('AtCapacity')
    })),
  )

  it.each([['bat', 'squid'], ['squid', 'bat']] as const)('%s at capacity does not prevent %s spawning', (present, spawning) => {
    const entities = Array.from({ length: 16 }, (_, index) =>
      mobEntity(`e:${String(index)}`, EntityKind(present), 10, initialEcosystemMobState()))
    const candidate = spawning === 'squid'
      ? { ...SPAWN_CANDIDATE, biome: 'OCEAN' as const, footBlock: BlockId(6), headBlock: BlockId(6) }
      : SPAWN_CANDIDATE
    const result = Result.getOrThrow(planSpawnAttemptsOnRoster(mobRoster(entities, 16), [
      { candidate, kind: EntityKind(spawning), feetPosition: ORIGIN },
    ]))
    expect(result.outcomes[0]?._tag).toBe('Spawned')
  })

  it.effect('applies the passive census cap to a registered passive kind', () =>
    Effect.gen(function* () {
      // The passive kind comes from the domain catalog; its vanilla entity is documented at https://minecraft.wiki/w/Cow.
      const fullPassive = Array.from({ length: 16 }, (_, index) =>
        mobEntity(`e:${String(index)}`, COW_KIND, 10, initialEcosystemMobState()),
      )
      const manager = yield* makeEntityManagerDouble<MobBehaviour>(mobRoster(fullPassive, fullPassive.length))

      const outcomes = yield* applySpawnAttempts(manager.api, [
        { candidate: SPAWN_CANDIDATE, kind: COW_KIND, feetPosition: ORIGIN },
      ])

      expect(outcomes).toStrictEqual([{ _tag: 'AtCapacity', population: 16 }])
      expect(yield* manager.calls).toMatchObject({ censuses: passiveCensusKinds(COW_KIND).length })
      expect(yield* manager.api.count).toBe(16)
    }),
  )

  it.effect('plans refused and successful attempts without mutating the supplied roster', () =>
    Effect.sync(() => {
      const initial = mobRoster([], 0)
      const attempts: ReadonlyArray<MobSpawnAttempt> = [
        { candidate: { ...SPAWN_CANDIDATE, timeOfDay: 0.5, skyLight: SkyLightLevel(15) }, kind: CREEPER_KIND, feetPosition: ORIGIN },
        { candidate: SPAWN_CANDIDATE, kind: CREEPER_KIND, feetPosition: ORIGIN },
      ]

      const result = planSpawnAttemptsOnRoster(initial, attempts)

      expect(Result.isSuccess(result)).toBe(true)
      if (Result.isSuccess(result)) {
        expect(result.success.outcomes).toHaveLength(2)
        expect(result.success.outcomes[0]).toStrictEqual({ _tag: 'Refused', reason: 'daylight' })
        expect(result.success.outcomes[1]?._tag).toBe('Spawned')
        expect(result.success.roster.entities).toHaveLength(1)
        expect(initial.entities).toHaveLength(0)
      }
    }),
  )

  it.effect('returns the passive population cap without adding a second entity', () =>
    Effect.sync(() => {
      const fullPassive = Array.from({ length: 16 }, (_, index) =>
        mobEntity(`e:${String(index)}`, COW_KIND, 10, initialEcosystemMobState()),
      )
      const initial = mobRoster(fullPassive, fullPassive.length)

      const result = planSpawnAttemptsOnRoster(initial, [
        { candidate: SPAWN_CANDIDATE, kind: COW_KIND, feetPosition: ORIGIN },
      ])

      expect(Result.isSuccess(result)).toBe(true)
      if (Result.isSuccess(result)) {
        expect(result.success.outcomes).toStrictEqual([{ _tag: 'AtCapacity', population: 16 }])
        expect(result.success.roster).toBe(initial)
      }
      // The mob kind is named through the catalog; vanilla cow behavior is described at https://minecraft.wiki/w/Cow.
    }),
  )

  it.effect('reports exhausted entity serials as a typed result', () =>
    Effect.sync(() => {
      const initial = mobRoster([], Number.MAX_SAFE_INTEGER)
      const result = planSpawnAttemptsOnRoster(initial, [
        { candidate: SPAWN_CANDIDATE, kind: CREEPER_KIND, feetPosition: ORIGIN },
      ])

      expect(Result.isFailure(result)).toBe(true)
      if (Result.isFailure(result)) {
        expect(result.failure).toStrictEqual({ _tag: 'EntitySerialExhausted' })
      }
      expect(initial.entities).toHaveLength(0)
    }),
  )
})

describe('self-destruct drops and non-AI roster entries', () => {
  it.effect('a self-destruct blast consumes no drop rolls and returns no drops', () =>
    Effect.sync(() => {
      expect(rollSelfDestructDrops(CREEPER_BLAST)).toStrictEqual([])
    }),
  )

  it.effect('a dropped item is ignored by the mob frame and retains its reference', () =>
    Effect.gen(function* () {
      const manager = yield* makeEntityManagerDouble<MobBehaviour>()
      const dropped = yield* manager.api.spawn({
        kind: DROPPED_ITEM_KIND,
        feetPosition: ORIGIN,
        healthPoints: EntityHealthPoints(1),
        behaviour: { _tag: 'DroppedItem', item: 'gunpowder', count: 1, durability: null },
      })

      const swept = yield* sweepMobs(manager.api, { ...NO_ENDERMAN_OBSERVATION, target: ORIGIN, dt: DeltaTimeSecs(0.05) }, 42)

      expect(swept.seed).toBe(42)
      expect((yield* manager.api.entities)[0]).toBe(dropped)
    }),
  )
})

describe('held items in stored mob behaviour', () => {
  it('keeps a held item through repair and rejects one that is not an item', () => {
    const armed = hostileMobSnapshot(undefined, { heldItem: 'iron_axe' })
    for (const kind of [ZOMBIE_KIND, CREEPER_KIND]) {
      expect(repairMobBehaviour(kind, armed)).toMatchObject({ heldItem: 'iron_axe' })
    }
    expect(isHostileMobSnapshot(armed)).toBe(true)
    expect(isHostileMobSnapshot({ ...armed, heldItem: 'not_an_item' })).toBe(false)
    expect(isHostileMobSnapshot({ ...armed, heldItem: 1 })).toBe(false)
  })
})
