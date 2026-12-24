import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, ChunkAxis, EntityHealthPoints, InterpolationFraction, RandomSeed, StackCount, blockIdOf, blockPosition, chunkCoord } from '@nerima-games/mc-kernel'
import { EntityKind, itemStack } from '@nerima-games/mc-sim'
import { Effect, Option, Ref, Result } from 'effect'
import { runShelterPolicy } from '../../apps/progression-bot/night-branches.js'
import { observeNight } from '../../scripts/balance/observation.js'
import { constructShelter, isShelterSealed } from '../../scripts/balance/shelter.js'
import { initialBehaviourOfKind, type MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { makeGeneratedWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'
import { emptySlots } from '../support/inventory-service-double.js'
import { position } from '../support/coordinate-fixtures.js'
import { openPlainsWorld, plainsFlatSource } from '../support/plains-flat-source.js'
import { idle, spawn, type World } from '../support/night-shelter-reach.js'

/** Jumps from dusk to just before dawn, so a test does not simulate a whole night. */
const shortNight = (world: World): World => {
  let ticks = 0
  return { ...world, runtime: { ...world.runtime, tick: (input: Parameters<World['runtime']['tick']>[0]) => Effect.gen(function* () {
    yield* world.runtime.tick(input)
    ticks += 1
    if (ticks === 200) yield* Effect.orDie(world.world.time.setTimeOfDay(InterpolationFraction(0.749)))
    if (ticks === 230) yield* Effect.orDie(world.world.time.setTimeOfDay(InterpolationFraction(0.249)))
  }) } }
}

/** Stone ground, so the shelter is roofed and plugged with the cobblestone the player carries. */
const openStoneWorld = (holes: ReadonlyArray<readonly [number, number]> = []) => Effect.gen(function* () {
  const stone = Option.getOrThrow(blockIdOf('stone')) as unknown as number
  const { source, surface } = plainsFlatSource(1)
  const chunkSource: typeof source = (coord) => Effect.map(source(coord), (chunk) => ({ ...chunk, blocks: chunk.blocks.map((block) => block === 0 ? 0 : stone) }))
  const inventory = emptySlots().map((slot, index) => index === 0 ? Result.getOrThrow(itemStack('stone_pickaxe', StackCount(1))) : index === 1 ? Result.getOrThrow(itemStack('cobblestone', StackCount(8))) : slot)
  const generated = yield* makeGeneratedWorld<MobBehaviour>({ seed: 1, chunkSource, inventory })
  for (let x = -3; x <= 2; x += 1) for (let z = -3; z <= 2; z += 1) yield* generated.chunkStore.load(chunkCoord(ChunkAxis(x), ChunkAxis(z)))
  const stores = { forDimension: () => generated.chunkStore }
  const runtime = yield* makeHeadlessRuntime(generated, RandomSeed(1), stores)
  const feet = (yield* runtime.observe).pose.feetPosition
  // Offsets are from the cell under the player: [sideways, below the surface].
  for (const [dx, depth] of holes) yield* generated.chunkStore.setBlock(blockPosition(BlockAxis(Math.floor(feet.x) + dx), BlockAxis(surface + 1 - depth), BlockAxis(Math.floor(feet.z))), Option.getOrThrow(blockIdOf('air')))
  return { world: generated, runtime, stores, store: generated.chunkStore }
})

/** A pocket behind the shaft wall, from one to three cells east, two cells high at the bottom. */
const POCKET = [1, 2, 3].flatMap((dx) => [[dx, 2], [dx, 3]] as const)

describe('shelter reach', () => {
  for (const [kind, dx] of [['zombie', 3], ['skeleton', 10], ['creeper', 1], ['spider', 3]] as const) {
    it.effect(`keeps ${kind} at offset ${dx} from getting through a cobblestone roof`, () => Effect.gen(function* () {
      const world = yield* openStoneWorld()
      const shelter = yield* constructShelter(world.runtime, world.store)
      if (shelter.status !== 'closed') return yield* Effect.fail(new Error(shelter.reason))
      const p = shelter.position
      expect(yield* world.store.getBlock(blockPosition(BlockAxis(p.x), BlockAxis(p.y + 2), BlockAxis(p.z)))).toMatchObject({ block: Option.getOrThrow(blockIdOf('cobblestone')) })
      yield* world.world.time.setTimeOfDay(InterpolationFraction(0.6))
      yield* spawn(world, { kind: EntityKind(kind), feetPosition: position(p.x + dx + 0.5, p.y + 3, p.z + 0.5), healthPoints: EntityHealthPoints(20), behaviour: initialBehaviourOfKind(EntityKind(kind)) })
      for (let i = 0; i < 400; i += 1) yield* world.runtime.tick(idle)
      expect(yield* Ref.get(world.runtime.state.playerDamages)).toHaveLength(0)
      expect(yield* isShelterSealed(world.store, p)).toBe(true)
    }), 900_000)
  }
  for (const kind of ['zombie', 'skeleton', 'spider'] as const) {
    it.effect(`keeps ${kind} behind a plugged wall from reaching the player`, () => Effect.gen(function* () {
      const world = yield* openStoneWorld(POCKET)
      const shelter = yield* constructShelter(world.runtime, world.store)
      if (shelter.status !== 'closed') return yield* Effect.fail(new Error(shelter.reason))
      const p = shelter.position
      for (const level of [p.y, p.y + 1]) expect(yield* world.store.getBlock(blockPosition(BlockAxis(p.x + 1), BlockAxis(level), BlockAxis(p.z)))).toMatchObject({ block: Option.getOrThrow(blockIdOf('cobblestone')) })
      yield* world.world.time.setTimeOfDay(InterpolationFraction(0.6))
      yield* spawn(world, { kind: EntityKind(kind), feetPosition: position(p.x + 2.5, p.y, p.z + 0.5), healthPoints: EntityHealthPoints(20), behaviour: initialBehaviourOfKind(EntityKind(kind)) })
      for (let i = 0; i < 400; i += 1) yield* world.runtime.tick(idle)
      expect(yield* Ref.get(world.runtime.state.playerDamages)).toHaveLength(0)
      expect(yield* isShelterSealed(world.store, p)).toBe(true)
    }), 900_000)
  }
  for (const [kind, dx] of [['zombie', 0], ['zombie', 3], ['skeleton', 10], ['creeper', 0], ['creeper', 1]] as const) {
    it.effect(`keeps ${kind} at offset ${dx} from reaching the player`, () => Effect.gen(function* () {
      const world = yield* openPlainsWorld(1)
      const shelter = yield* constructShelter(world.runtime, world.store)
      if (shelter.status !== 'closed') return yield* Effect.fail(new Error(shelter.reason))
      const p = shelter.position
      yield* world.world.time.setTimeOfDay(InterpolationFraction(0.6))
      yield* spawn(world, { kind: EntityKind(kind), feetPosition: position(p.x + dx + 0.5, p.y + 3, p.z + 0.5), healthPoints: EntityHealthPoints(20), behaviour: initialBehaviourOfKind(EntityKind(kind)) })
      for (let i = 0; i < 400; i += 1) yield* world.runtime.tick(idle)
      expect(yield* Ref.get(world.runtime.state.playerDamages)).toHaveLength(0)
      expect(yield* isShelterSealed(world.store, p)).toBe(true)
    }), 900_000)
  }
  it.effect('exposes an open player to a zombie', () => Effect.gen(function* () {
    const world = yield* openPlainsWorld(1)
    const p = (yield* world.runtime.observe).pose.feetPosition
    yield* world.world.time.setTimeOfDay(InterpolationFraction(0.6))
    yield* spawn(world, { kind: EntityKind('zombie'), feetPosition: position(p.x + 3, p.y, p.z), healthPoints: EntityHealthPoints(20), behaviour: initialBehaviourOfKind(EntityKind('zombie')) })
    for (let i = 0; i < 400; i += 1) yield* world.runtime.tick(idle)
    expect((yield* Ref.get(world.runtime.state.playerDamages)).some((damage) => damage._tag === 'HostileContact')).toBe(true)
  }), 900_000)
  it.effect('excludes damage recorded before the shelter policy', () => Effect.gen(function* () {
    const source = yield* openPlainsWorld(1)
    const p = (yield* source.runtime.observe).pose.feetPosition
    yield* source.world.time.setTimeOfDay(InterpolationFraction(0.6))
    yield* spawn(source, { kind: EntityKind('zombie'), feetPosition: position(p.x + 3, p.y, p.z), healthPoints: EntityHealthPoints(20), behaviour: initialBehaviourOfKind(EntityKind('zombie')) })
    for (let i = 0; i < 400; i += 1) yield* source.runtime.tick(idle)
    const damages = yield* Ref.get(source.runtime.state.playerDamages)
    expect(damages.length).toBeGreaterThan(0)
    const world = yield* openPlainsWorld(1)
    yield* Ref.set(world.runtime.state.playerDamages, damages)
    const result = yield* runShelterPolicy(shortNight(world))
    expect(result.death).toEqual({ status: 'observed', value: false })
    expect(result.nightEnd?.status).toBe('observed')
    expect(result.hostileDamages).toBe(0)
  }), 900_000)
  it.effect('exposes the open corner to a zombie', () => Effect.gen(function* () {
    const world = yield* openPlainsWorld(1)
    const shelter = yield* constructShelter(world.runtime, world.store)
    if (shelter.status !== 'closed') return yield* Effect.fail(new Error(shelter.reason))
    const p = shelter.position
    yield* world.store.setBlock(blockPosition(BlockAxis(p.x + 1), BlockAxis(p.y), BlockAxis(p.z + 1)), Option.getOrThrow(blockIdOf('air')))
    yield* world.world.time.setTimeOfDay(InterpolationFraction(0.6))
    yield* spawn(world, { kind: EntityKind('zombie'), feetPosition: position(p.x + 1.5, p.y, p.z + 1.5), healthPoints: EntityHealthPoints(20), behaviour: initialBehaviourOfKind(EntityKind('zombie')) })
    for (let i = 0; i < 400; i += 1) yield* world.runtime.tick(idle)
    expect((yield* Ref.get(world.runtime.state.playerDamages)).some((damage) => damage._tag === 'HostileContact')).toBe(true)
    expect(yield* isShelterSealed(world.store, p)).toBe(false)
  }), 900_000)
  it.effect('records death after a creeper inside breaks the shelter during policy observation', () => Effect.gen(function* () {
    const world = yield* openPlainsWorld(1)
    let placed = false
    let dawning = false
    let nightTicks = 0
    let p = { x: 0, y: 0, z: 0 }
    const creeper = () => spawn(world, { kind: EntityKind('creeper'), feetPosition: position(p.x + 0.5, p.y, p.z + 0.5), healthPoints: EntityHealthPoints(20), behaviour: initialBehaviourOfKind(EntityKind('creeper')) })
    const runtime = {
      ...world.runtime,
      tick: (input: Parameters<World['runtime']['tick']>[0]) => Effect.gen(function* () {
        if (!placed) {
          const feet = (yield* world.runtime.observe).pose.feetPosition
          p = { x: Math.floor(feet.x), y: Math.floor(feet.y), z: Math.floor(feet.z) }
          if (yield* isShelterSealed(world.store, p)) {
            placed = true
            yield* world.world.time.setTimeOfDay(InterpolationFraction(0.749))
            yield* creeper()
          }
        }
        yield* world.runtime.tick(input)
        if (!placed || dawning) return
        if ((yield* world.runtime.state.survivalHunger.snapshot).vitals.healthPoints <= 0) {
          dawning = true
          yield* world.world.time.setTimeOfDay(InterpolationFraction(0.249))
        } else if (++nightTicks % 200 === 0) yield* creeper()
      }).pipe(Effect.orDie),
    }
    const outcome = yield* runShelterPolicy({ ...world, runtime })
    expect(placed).toBe(true)
    expect((yield* Ref.get(world.runtime.state.playerDamages)).some((damage) => damage._tag === 'Explosion')).toBe(true)
    expect(outcome.shelter?.closedAtEnd).toBe(false)
    expect(outcome.shelter?.brokenAt).toBeGreaterThan(0)
    expect(outcome.nightEnd?.status).toBe('observed')
    expect(outcome.death).toEqual({ status: 'observed', value: true })
  }), 900_000)
  it.effect('continues the night after a creeper inside breaks the shelter', () => Effect.gen(function* () {
    const world = yield* openPlainsWorld(1)
    const shelter = yield* constructShelter(world.runtime, world.store)
    if (shelter.status !== 'closed') return yield* Effect.fail(new Error(shelter.reason))
    const p = shelter.position
    yield* world.world.time.setTimeOfDay(InterpolationFraction(0.749))
    yield* spawn(world, { kind: EntityKind('creeper'), feetPosition: position(p.x + 0.5, p.y, p.z + 0.5), healthPoints: EntityHealthPoints(20), behaviour: initialBehaviourOfKind(EntityKind('creeper')) })
    const night = yield* observeNight(world.runtime, 24000)
    expect((yield* Ref.get(world.runtime.state.playerDamages)).filter((damage) => damage._tag === 'Explosion').length).toBeGreaterThanOrEqual(1)
    expect(yield* isShelterSealed(world.store, p)).toBe(false)
    expect(night.nightDeath.status).toBe('observed')
    if (night.died) expect(night.nightDeath).toEqual({ status: 'observed', value: true })
    else expect(night.nightEnd.status).toBe('observed')
  }), 900_000)
})
