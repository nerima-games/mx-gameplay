import { expect, it } from '@effect/vitest'
import { Deferred, Effect, Option, Ref, Result } from 'effect'
import { BlockAxis, EntityHealthPoints, EntityKind, PositionAxis, RandomSeed, StackCount, blockIdOf, blockPosition, position, type BlockId } from '@nerima-games/mc-kernel'
import { itemStack } from '@nerima-games/mc-sim'
import { makeInMemoryWorld } from '../src/domain/in-memory-world.js'
import { hostileMobSnapshot, initialBehaviourOfKind, type MobBehaviour } from '../src/domain/entities/mob-frame.js'
import { ZOMBIE_KIND } from '../src/domain/mob/hostile-combat.js'
import { GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema } from '../src/stages/gameplay-owner-registrations.js'
import { makeHeadlessRuntime, type HeadlessInput, type HeadlessRuntime } from '../src/headless/runtime.js'
import { makeOwnerPlayer } from '../src/headless/owner-player.js'
import { constructShelter, isShelterSealed } from '../scripts/balance/shelter.js'
import { emptySlots } from './support/inventory-service-double.js'
import { fleeFrom, interruptOf, runFullRun } from '../apps/progression-bot/full-run.js'
import { runProgressionBot } from '../apps/progression-bot/main.js'
import { GoalStageId } from '../src/domain/goal-catalog.js'
import { enterMob } from './support/late-mob.js'

const block = (name: 'dirt' | 'stone' | 'cobblestone' | 'water') => Option.getOrThrow(blockIdOf(name))
const stack = (item: 'stone_pickaxe' | 'cobblestone', count: number) => Result.getOrThrow(itemStack(item, StackCount(count)))
const kit = emptySlots().map((slot, index) => index === 0 ? stack('stone_pickaxe', 1) : index === 1 ? stack('cobblestone', 8) : slot)

type Terrain = Readonly<{ fill: 'dirt' | 'stone'; from?: number; size?: 'chunk' | 'platform' | 'field'; inventory?: typeof kit; ticks?: number; spawn?: readonly [number, number, number]; edits?: ReadonlyArray<readonly [string, BlockId | undefined]> }>

/** Flat ground with its surface at y 63. A platform is the single column under the player and its walls. */
const open = ({ fill, from = 59, size = 'chunk', inventory, ticks, spawn = [8.5, 64, 8.5], edits = [] }: Terrain) => Effect.gen(function* () {
  const blocks = new Map<string, BlockId>()
  const [low, high] = size === 'chunk' ? [0, 15] : size === 'platform' ? [7, 9] : [-32, 47]
  for (let x = low; x <= high; x += 1) for (let z = low; z <= high; z += 1) for (let y = from; y <= 63; y += 1) blocks.set(`${x},${y},${z}`, block(fill))
  for (const [key, value] of edits) {
    if (value === undefined) blocks.delete(key)
    else blocks.set(key, value)
  }
  const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: size === 'field' ? [-2, -1, 0, 1, 2].flatMap((x) => [-2, -1, 0, 1, 2].map((z) => `${x},${z}`)) : ['0,0'] }, spawnPose: { feetPosition: position(PositionAxis(spawn[0]), PositionAxis(spawn[1]), PositionAxis(spawn[2])), yawRadians: 0, pitchRadians: 0 }, ...(inventory === undefined ? {} : { inventory }) })
  if (ticks !== undefined) yield* world.time.restore({ ticks, dayLengthTicks: 24000 })
  const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
  return { world, runtime, store: world.chunkStore }
})

const build = (terrain: Terrain) => Effect.gen(function* () {
  const opened = yield* open(terrain)
  return { ...opened, result: yield* constructShelter(opened.runtime, opened.store) }
})

const blockAt = (store: Effect.Success<ReturnType<typeof open>>['store'], x: number, y: number, z: number) => Effect.map(
  store.getBlock(blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z))),
  (reading) => reading._tag === 'Block' ? reading.block : undefined,
)

const shallowWater = (lastX: number) => Array.from({ length: lastX + 33 }, (_, i) => i - 32).flatMap((x) => Array.from({ length: 80 }, (_, i) => [`${x},63,${i - 32}`, block('water')] as const))

it.effect('continues towards the only dry shore when it is on the threatened side', () => Effect.gen(function* () {
  const { runtime: real, store } = yield* open({ fill: 'dirt', size: 'field', inventory: kit, spawn: [9.36, 63.55, 8.5], edits: shallowWater(9) })
  const first = yield* Deferred.make<HeadlessInput>()
  const tick: HeadlessRuntime['tick'] = (input) => Deferred.succeed(first, input).pipe(Effect.asVoid)
  const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick } })
  const input = yield* Effect.raceFirst(
    Effect.map(constructShelter(runtime, store, { finishAfterDusk: true, landingAllowed: () => false }), () => undefined),
    Deferred.await(first),
  )
  expect(input?.jump).toBe(true)
  expect(input?.viewpoint?.yawRadians).toBeCloseTo(-Math.PI / 2, 2)
}))

it.effect('retains unpreferred probe directions without spending their budget', () => Effect.gen(function* () {
  const { runtime: real, store } = yield* open({ fill: 'dirt', size: 'field', inventory: kit, spawn: [8.95, 63.9, 8.5], edits: shallowWater(47) })
  const headings: number[] = []
  const tick: HeadlessRuntime['tick'] = (input) => Effect.sync(() => {
    const yaw = input.viewpoint?.yawRadians
    if (yaw !== undefined && (headings.length === 0 || Math.abs(yaw - headings[headings.length - 1]!) > 0.1)) headings.push(yaw)
  })
  const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick } })
  const result = yield* constructShelter(runtime, store, { finishAfterDusk: true, landingAllowed: (feet, target) => target.x < feet.x })
  expect(result).toMatchObject({ status: 'unmeasurable', reason: 'no reachable dry shore' })
  expect(result.operations).toHaveLength(800)
  expect(headings).toHaveLength(8)
  for (const [index, angle] of [3 * Math.PI / 4, Math.PI / 2, Math.PI / 4, -Math.PI / 2, -3 * Math.PI / 4, -Math.PI, 0, -Math.PI / 4].entries()) {
    expect(headings[index]).toBeCloseTo(angle, 2)
  }
}))

it.effect('does not resume landing towards a threat after a flight gives up', () => Effect.gen(function* () {
  const edits = Array.from({ length: 4 }, (_, i) => i + 7).flatMap((x) => Array.from({ length: 80 }, (_, i) => [`${x},63,${i - 32}`, block('water')] as const))
  const { world, store } = yield* open({ fill: 'dirt', size: 'field', inventory: kit, spawn: [9.5, 63.9, 8.5], edits })
  yield* world.entities.spawn({ kind: EntityKind('creeper'), feetPosition: position(PositionAxis(15.5), PositionAxis(64), PositionAxis(8.5)), healthPoints: EntityHealthPoints(20), behaviour: hostileMobSnapshot(undefined) })
  const stores = { forDimension: () => store }
  const real = yield* makeHeadlessRuntime(world, RandomSeed(206), stores)
  const resumed = yield* Deferred.make<void>()
  let phase: 'landing' | 'flight' | 'resumed' = 'landing'
  let firstAfter: HeadlessInput | undefined
  const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
    if (phase === 'flight') return
    if (phase === 'resumed') {
      firstAfter = input
      yield* Deferred.succeed(resumed, undefined)
      return
    }
    yield* real.tick(input)
  })
  const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick } })
  const end = GoalStageId('cook-meat')
  const objective = { start: end, end }
  let outcome: string | undefined
  let menaced = false
  yield* Effect.raceFirst(constructShelter(runtime, store, {
    finishAfterDusk: true,
    landingAllowed: (feet, target) => outcome !== 'GaveUp' || !menaced || (target.x - feet.x) * (15.5 - feet.x) + (target.z - feet.z) * (8.5 - feet.z) <= 0,
    onTick: () => Effect.succeed(phase === 'landing'),
    onInterrupt: () => Effect.gen(function* () {
      phase = 'flight'
      const initial = yield* runProgressionBot(runtime, stores, objective, RandomSeed(206), () => true, { distant: true })
      if (initial._tag !== 'Stopped') return
      const fled = yield* runProgressionBot(runtime, stores, objective, RandomSeed(206), (observation, memory) => {
        menaced = interruptOf(observation, memory) === 'flee'
        return false
      }, { decide: fleeFrom(initial.observation), distant: true })
      outcome = fled._tag
      phase = 'resumed'
    }),
  }), Deferred.await(resumed))
  expect(outcome).toBe('GaveUp')
  expect(menaced).toBe(true)
  expect(firstAfter?.movement.forward).toBeGreaterThan(0)
  expect(firstAfter?.viewpoint?.yawRadians).toBeCloseTo(-Math.PI, 10)
}))

it.effect('keeps the flight avoidance when the full run resumes shelter landing', () => Effect.gen(function* () {
  const edits = Array.from({ length: 4 }, (_, i) => i + 7).flatMap((x) => Array.from({ length: 80 }, (_, i) => [`${x},63,${i - 32}`, block('water')] as const))
  const { world, runtime: real, store } = yield* open({ fill: 'dirt', size: 'field', inventory: kit, spawn: [9.5, 63.9, 8.5], ticks: 19000, edits })
  const stores = { forDimension: () => store }
  const resumed = yield* Deferred.make<void>()
  let phase: 'landing' | 'flight' | 'resumed' = 'landing'
  let spawned = false
  let looks = 0
  let firstAfter: HeadlessInput | undefined
  const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
    if (phase === 'flight') return
    if (phase === 'resumed') {
      firstAfter = input
      yield* Deferred.succeed(resumed, undefined)
      return
    }
    yield* real.tick(input)
    if (!spawned && input.movement.forward > 0) {
      spawned = true
      yield* enterMob(world, real, { kind: EntityKind('creeper'), feetPosition: position(PositionAxis(15.5), PositionAxis(64), PositionAxis(8.5)), healthPoints: EntityHealthPoints(20), behaviour: hostileMobSnapshot(undefined) })
    }
  })
  const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick } })
  yield* Effect.raceFirst(runFullRun(runtime, stores, RandomSeed(206), {
    through: 'first-night',
    note: (record) => { if (record['type'] === 'shelter-interrupt' && record['interrupt'] === 'flee') phase = 'flight' },
    watch: () => { if (phase === 'flight' && ++looks === 4) phase = 'resumed' },
  }), Deferred.await(resumed))
  expect(spawned).toBe(true)
  expect(looks).toBe(4)
  expect(firstAfter?.movement.forward).toBeGreaterThan(0)
  expect(firstAfter?.viewpoint?.yawRadians).toBeCloseTo(-Math.PI, 10)
}))

it.effect('compares the same threat and health after choosing a landing direction', () => Effect.gen(function* () {
  const compare = (avoid: boolean) => Effect.gen(function* () {
    const edits = Array.from({ length: 4 }, (_, i) => i + 7).flatMap((x) => Array.from({ length: 80 }, (_, i) => [`${x},63,${i - 32}`, block('water')] as const))
    const { world, store } = yield* open({ fill: 'dirt', size: 'field', inventory: kit, spawn: [9.5, 63.9, 8.5], edits })
    const creeper = yield* world.entities.spawn({ kind: EntityKind('creeper'), feetPosition: position(PositionAxis(12.3), PositionAxis(64), PositionAxis(8.5)), healthPoints: EntityHealthPoints(20), behaviour: initialBehaviourOfKind(EntityKind('creeper')) })
    const real = yield* makeHeadlessRuntime(world, RandomSeed(206), { forDimension: () => store })
    const done = yield* Deferred.make<void>()
    let resumed = false
    let ticks = 0
    let first: HeadlessInput | undefined
    const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
      if (resumed) { first ??= input; ticks += 1 }
      yield* real.tick(input)
      if (ticks >= 160 || (yield* real.state.survivalHunger.snapshot).vitals.healthPoints <= 0) yield* Deferred.succeed(done, undefined)
    })
    const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick } })
    yield* Effect.raceFirst(constructShelter(runtime, store, {
      finishAfterDusk: true,
      maxInterruptions: 1,
      onTick: () => Effect.succeed(!resumed),
      onInterrupt: () => Effect.sync(() => { resumed = true }),
      landingAllowed: (feet, target) => !avoid || !resumed || (target.x - feet.x) * (12.3 - feet.x) + (target.z - feet.z) * (8.5 - feet.z) <= 0,
    }), Deferred.await(done))
    const player = (yield* real.observe).pose.feetPosition
    const enemy = (yield* real.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)).state.entities.find((entity) => entity.id === creeper.id)?.feetPosition
    return { first, ticks, health: (yield* real.state.survivalHunger.snapshot).vitals.healthPoints, player, enemy }
  })
  const toward = yield* compare(false)
  const away = yield* compare(true)
  expect(toward.first?.viewpoint?.yawRadians).toBeCloseTo(-Math.PI / 2, 10)
  expect(away.first?.viewpoint?.yawRadians).toBeCloseTo(-Math.PI, 10)
  expect(away.health, JSON.stringify({ toward, away })).toBeGreaterThan(toward.health)
}))

it.effect('keeps the consumed viewpoint after a dry settling interruption', () => Effect.gen(function* () {
  const { runtime: real, store } = yield* open({ fill: 'stone', size: 'platform', inventory: kit, edits: [['8,61,8', block('water')]] })
  yield* Ref.set(real.sim.isGrounded, true)
  const resumed = yield* Deferred.make<void>()
  const headings: number[] = []
  let interruptions = 0
  const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
    if (input.movement.forward > 0 && input.viewpoint !== undefined) {
      headings.push(input.viewpoint.yawRadians)
      if (interruptions > 0) yield* Deferred.succeed(resumed, undefined)
    } else if (interruptions > 0) yield* Ref.set(real.sim.isGrounded, true)
  })
  const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick } })
  yield* Effect.raceFirst(constructShelter(runtime, store, {
    onTick: () => Effect.succeed(interruptions === 0 && headings.length === 101),
    onInterrupt: () => Effect.gen(function* () { interruptions += 1; yield* Ref.set(real.sim.isGrounded, false) }),
  }), Deferred.await(resumed))
  expect(interruptions).toBe(1)
  expect(headings).toHaveLength(102)
  expect(headings[100]).toBeCloseTo(-3 * Math.PI / 4, 2)
  expect(headings[101]).toBeCloseTo(headings[100]!, 2)
}))

it.effect('does not mine from an old shaft position after a failed stair walk', () => Effect.gen(function* () {
  const { runtime: real, store } = yield* open({ fill: 'dirt', from: 54 })
  const stale = yield* Deferred.make<void>()
  const player = makeOwnerPlayer(real.coordinator)
  let interruptions = 0
  let displaced = false
  const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
    if (displaced) {
      if ((yield* Ref.get(real.state.pendingBlockMiningAttempt)) !== null) yield* Deferred.succeed(stale, undefined)
      return
    }
    yield* real.tick(input)
    if (interruptions > 0 && input.movement.forward > 0) {
      displaced = true
      yield* player.moveTo(position(PositionAxis(12.5), PositionAxis(80), PositionAxis(8.5)))
      yield* Ref.set(real.sim.isGrounded, false)
    }
  })
  const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick } })
  const outcome = yield* Effect.raceFirst(Effect.map(constructShelter(runtime, store, {
    onTick: () => Effect.map(real.observe, (frame) => interruptions === 0 && frame.pose.feetPosition.y <= 61),
    onInterrupt: () => Effect.sync(() => { interruptions += 1 }),
  }), (result) => ({ tag: 'ended' as const, result })), Effect.map(Deferred.await(stale), () => ({ tag: 'stale' as const })))
  expect(displaced).toBe(true)
  expect(outcome.tag).toBe('ended')
  if (outcome.tag === 'ended') expect(outcome.result).toMatchObject({ status: 'unmeasurable', reason: 'dry footing could not be confirmed' })
}))

it.effect('counts vertical progress on the last tick before a landing stall', () => Effect.gen(function* () {
  const { runtime: real, store } = yield* open({ fill: 'dirt', size: 'field', inventory: kit, spawn: [9.36, 63.55, 8.5], edits: shallowWater(9) })
  const player = makeOwnerPlayer(real.coordinator)
  const observed = yield* Deferred.make<void>()
  const headings: number[] = []
  const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
    if (input.viewpoint !== undefined) headings.push(input.viewpoint.yawRadians)
    if (headings.length === 100) yield* player.moveTo(position(PositionAxis(9.36), PositionAxis(63.8), PositionAxis(8.5)))
    if (headings.length >= 101) yield* Deferred.succeed(observed, undefined)
  })
  const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick } })
  yield* Effect.raceFirst(constructShelter(runtime, store, { finishAfterDusk: true }), Deferred.await(observed))
  expect(headings).toHaveLength(101)
  expect(headings[0]).toBeCloseTo(-Math.PI / 2, 2)
  expect(headings[100]).toBeCloseTo(headings[0]!, 2)
}))

it.effect('uses one interruption slot when a creeper approaches during a hook interruption', () => Effect.gen(function* () {
  const { world, store } = yield* open({ fill: 'dirt', size: 'field', inventory: kit, spawn: [8.95, 63.9, 8.5], edits: shallowWater(47) })
  const creeper = yield* world.entities.spawn({ kind: EntityKind('creeper'), feetPosition: position(PositionAxis(14.5), PositionAxis(64), PositionAxis(8.5)), healthPoints: EntityHealthPoints(20), behaviour: hostileMobSnapshot(undefined) })
  const real = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => store })
  const finished = yield* Deferred.make<void>()
  let interruptions = 0
  let ticks = 0
  let moved = false
  const tick: HeadlessRuntime['tick'] = () => Effect.gen(function* () {
    ticks += 1
    if (ticks >= 4) yield* Deferred.succeed(finished, undefined)
  })
  const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick } })
  yield* Effect.raceFirst(constructShelter(runtime, store, {
    finishAfterDusk: true,
    maxInterruptions: 2,
    onTick: () => Effect.gen(function* () {
      if (!moved) {
        moved = true
        const roster = yield* real.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
        yield* real.coordinator.commit({ expectedRevision: roster.revision, expectedDimensions: [], changes: [{ ownerId: GAMEPLAY_ENTITIES_OWNER_ID, state: { ...roster.state, entities: roster.state.entities.map((entity) => entity.id === creeper.id ? { ...entity, feetPosition: position(PositionAxis(12.5), PositionAxis(64), PositionAxis(8.5)) } : entity) } }] })
      }
      return interruptions < 2
    }),
    onInterrupt: () => Effect.gen(function* () {
      interruptions += 1
      if (interruptions === 2) yield* Deferred.succeed(finished, undefined)
    }),
  }), Deferred.await(finished))
  expect(interruptions).toBe(2)
}))

it.effect('does not retry a direction after a stalled landing probe', () => Effect.gen(function* () {
  const { runtime: real, store } = yield* open({ fill: 'dirt', size: 'field', inventory: kit, spawn: [8.95, 63.9, 8.5], edits: shallowWater(47) })
  const repeated = yield* Deferred.make<void>()
  const headings: number[] = []
  const tick: HeadlessRuntime['tick'] = (input) => Effect.sync(() => {
    if (input.viewpoint !== undefined && (headings.length === 0 || Math.abs(input.viewpoint.yawRadians - headings[headings.length - 1]!) > 0.1)) headings.push(input.viewpoint.yawRadians)
  }).pipe(Effect.andThen(Effect.suspend(() => headings.length > 8 ? Deferred.succeed(repeated, undefined).pipe(Effect.asVoid) : Effect.void)))
  const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick } })
  const outcome = yield* Effect.raceFirst(Effect.map(constructShelter(runtime, store, { finishAfterDusk: true }), (result) => ({ tag: 'ended' as const, result })), Effect.map(Deferred.await(repeated), () => ({ tag: 'repeated' as const })))
  expect(outcome.tag).toBe('ended')
  if (outcome.tag === 'ended') {
    expect(outcome.result).toMatchObject({ status: 'unmeasurable', reason: 'no reachable dry shore', columns: [] })
    expect(outcome.result.operations.length).toBeLessThanOrEqual(8 * 100)
  }
}))

it.effect.each(['landed', 'unlanded', 'interrupted'] as const)('checks landing on the last available tick (%s)', (mode) => Effect.gen(function* () {
  const { runtime: real, store } = yield* open({ fill: 'dirt', size: 'field', inventory: kit, spawn: [8.95, 63.9, 8.5], edits: shallowWater(47) })
  const beyond = yield* Deferred.make<void>()
  const player = makeOwnerPlayer(real.coordinator)
  let ticks = 0
  let interruptions = 0
  const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
    ticks += 1
    const frame = yield* real.observe
    const yaw = input.viewpoint?.yawRadians ?? 0
    const { x, y, z } = frame.pose.feetPosition
    if (ticks === 3200 && mode === 'landed') {
      const cx = Math.floor(x), cz = Math.floor(z)
      yield* Effect.orDie(store.setBlock(blockPosition(BlockAxis(cx), BlockAxis(63), BlockAxis(cz)), block('dirt')))
      yield* Effect.orDie(player.moveTo(position(PositionAxis(cx + 0.5), PositionAxis(64), PositionAxis(cz + 0.5))))
      yield* Ref.set(real.sim.isGrounded, true)
    } else {
      yield* Effect.orDie(player.moveTo(position(PositionAxis(x - Math.sin(yaw) * 0.003), PositionAxis(y), PositionAxis(z - Math.cos(yaw) * 0.003))))
    }
    if (ticks > 3200) yield* Deferred.succeed(beyond, undefined)
  })
  const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick } })
  const outcome = yield* Effect.raceFirst(Effect.map(constructShelter(runtime, store, {
    finishAfterDusk: true,
    ...(mode === 'interrupted' ? {
      onTick: () => Effect.succeed(ticks === 3200 && interruptions === 0),
      onInterrupt: () => Effect.gen(function* () {
        interruptions += 1
        yield* player.moveTo(position(PositionAxis(20.95), PositionAxis(63.9), PositionAxis(8.5)))
      }),
    } : {}),
  }), (result) => ({ tag: 'ended' as const, result })), Effect.map(Deferred.await(beyond), () => ({ tag: 'continued' as const })))
  expect(outcome.tag).toBe(mode === 'landed' ? 'continued' : 'ended')
  expect(interruptions).toBe(mode === 'interrupted' ? 1 : 0)
  if (mode !== 'landed' && outcome.tag === 'ended') expect(outcome.result).toMatchObject({ status: 'unmeasurable', reason: 'shelter landing budget exhausted', columns: [] })
}))

it.effect.each([3100, 3200] as const)('keeps the landing budget after an interruption on the final land walk tick (%s)', (landingLimit) => Effect.gen(function* () {
  const { runtime: real, store } = yield* open({ fill: 'dirt', size: 'field', inventory: kit, spawn: [8.95, 63.9, 8.5], edits: shallowWater(47) })
  const player = makeOwnerPlayer(real.coordinator)
  let phase: 'water' | 'land' | 'returned' = 'water'
  let landingTicks = 0
  let returnedTicks = 0
  let landWalkTicks = 0
  let interruptions = 0
  const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
    if (phase === 'land') {
      landWalkTicks += 1
      yield* Effect.orDie(player.moveTo(position(PositionAxis(20.5), PositionAxis(64), PositionAxis(8.5))))
      yield* Ref.set(real.sim.isGrounded, true)
      return
    }
    if (phase === 'returned') returnedTicks += 1
    else landingTicks += 1
    if (phase === 'water' && landingTicks === landingLimit) {
      for (let x = 18; x <= 23; x += 1) for (let z = 6; z <= 11; z += 1) {
        yield* Effect.orDie(store.setBlock(blockPosition(BlockAxis(x), BlockAxis(63), BlockAxis(z)), block('dirt')))
      }
      yield* Effect.orDie(player.moveTo(position(PositionAxis(20.05), PositionAxis(64), PositionAxis(8.5))))
      yield* Ref.set(real.sim.isGrounded, true)
      phase = 'land'
      return
    }
    const frame = yield* real.observe
    const yaw = input.viewpoint?.yawRadians ?? 0
    yield* Effect.orDie(player.moveTo(position(PositionAxis(frame.pose.feetPosition.x - Math.sin(yaw) * 0.003), PositionAxis(frame.pose.feetPosition.y), PositionAxis(frame.pose.feetPosition.z - Math.cos(yaw) * 0.003))))
  })
  const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick } })
  const result = yield* constructShelter(runtime, store, {
    finishAfterDusk: true,
    onTick: () => Effect.map(real.observe, (frame) => phase === 'land' && landWalkTicks === 1 && frame.grounded && Math.abs(frame.pose.feetPosition.x - 20.5) <= 0.15 && Math.hypot(frame.velocity.x, frame.velocity.z) < 0.1),
    onInterrupt: () => Effect.gen(function* () {
      interruptions += 1
      phase = 'returned'
      yield* player.moveTo(position(PositionAxis(8.95), PositionAxis(63.9), PositionAxis(8.5)))
      yield* Ref.set(real.sim.isGrounded, false)
    }),
  })
  expect(interruptions).toBe(1)
  expect(landWalkTicks).toBe(1)
  expect(returnedTicks).toBe(3200 - landingLimit)
  expect(result).toMatchObject({ status: 'unmeasurable', reason: 'shelter landing budget exhausted', columns: [] })
  expect(result.operations.some((entry) => entry.intent === 'mine')).toBe(false)
}))

it.effect('gives up on unconfirmed footing after twenty settling ticks', () => Effect.gen(function* () {
  const { runtime: real, store } = yield* open({ fill: 'dirt', spawn: [8.5, 80, 8.5] })
  const limit = yield* Deferred.make<void>()
  let ticks = 0
  const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
    yield* real.tick(input)
    ticks += 1
    if (ticks >= 21) yield* Deferred.succeed(limit, undefined)
  })
  const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick } })
  const outcome = yield* Effect.raceFirst(Effect.map(constructShelter(runtime, store), (result) => ({ tag: 'ended' as const, result })), Effect.map(Deferred.await(limit), () => ({ tag: 'continued' as const })))
  expect(outcome.tag).toBe('ended')
  if (outcome.tag === 'ended') {
    expect(outcome.result).toMatchObject({ status: 'unmeasurable', reason: 'dry footing could not be confirmed', columns: [] })
    expect(outcome.result.operations.some((entry) => entry.intent === 'mine')).toBe(false)
  }
}))

it.effect('rechecks unknown footing after an interruption at the end of a walk', () => Effect.gen(function* () {
  const { runtime: real, store } = yield* open({ fill: 'dirt', spawn: [8.05, 64, 8.5] })
  const limit = yield* Deferred.make<void>()
  let interruptions = 0
  let afterTicks = 0
  const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
    yield* real.tick(input)
    if (interruptions > 0 && ++afterTicks >= 21) yield* Deferred.succeed(limit, undefined)
  })
  const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick } })
  const outcome = yield* Effect.raceFirst(Effect.map(constructShelter(runtime, store, {
    onTick: () => Effect.map(real.observe, (frame) => interruptions === 0 && frame.grounded && Math.abs(frame.pose.feetPosition.x - 8.5) <= 0.15),
    onInterrupt: () => Effect.gen(function* () {
      interruptions += 1
      yield* makeOwnerPlayer(real.coordinator).moveTo(position(PositionAxis(80.5), PositionAxis(80), PositionAxis(80.5)))
    }),
  }), (result) => ({ tag: 'ended' as const, result })), Effect.map(Deferred.await(limit), () => ({ tag: 'continued' as const })))
  expect(interruptions).toBe(1)
  expect(outcome.tag).toBe('ended')
  if (outcome.tag === 'ended') {
    expect(outcome.result).toMatchObject({ status: 'unmeasurable', reason: 'dry footing could not be confirmed', columns: [] })
    expect(outcome.result.operations.some((entry) => entry.intent === 'mine')).toBe(false)
  }
}))

it.effect('resumes landing after an interruption moves the player into water', () => Effect.gen(function* () {
  const edits: Array<readonly [string, BlockId | undefined]> = [...shallowWater(47), ['8,63,8', block('dirt')]]
  const { runtime: real, store } = yield* open({ fill: 'dirt', size: 'field', inventory: kit, spawn: [8.05, 64, 8.5], edits })
  const observed = yield* Deferred.make<void>()
  const headings: number[] = []
  let interruptions = 0
  const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
    if (interruptions > 0 && input.viewpoint !== undefined && input.movement.forward > 0) {
      headings.push(input.viewpoint.yawRadians)
      if (headings.length >= 110) yield* Deferred.succeed(observed, undefined)
    }
    yield* real.tick(input)
  })
  const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick } })
  yield* Effect.raceFirst(constructShelter(runtime, store, {
    finishAfterDusk: true,
    onTick: () => Effect.map(real.observe, (frame) => interruptions === 0 && frame.grounded && Math.abs(frame.pose.feetPosition.x - 8.5) <= 0.15),
    onInterrupt: () => Effect.gen(function* () {
      interruptions += 1
      yield* makeOwnerPlayer(real.coordinator).moveTo(position(PositionAxis(20.95), PositionAxis(63.9), PositionAxis(8.5)))
    }),
  }), Deferred.await(observed))
  expect(interruptions).toBe(1)
  expect(headings.length).toBeGreaterThanOrEqual(110)
  for (const heading of headings.slice(0, 110)) expect(heading).toBeCloseTo(-Math.PI / 2, 1)
}))

it.effect('keeps progressing east from offshore until it reaches dry footing', () => Effect.gen(function* () {
  const edits: Array<readonly [string, BlockId | undefined]> = []
  for (let x = -32; x <= 47; x += 1) for (let z = -32; z <= 47; z += 1) {
    edits.push([`${x},63,${z}`, undefined], [`${x},62,${z}`, x <= 20 ? block('water') : undefined])
    if (x <= 20) edits.push([`${x},61,${z}`, block('water')])
  }
  const { runtime: real, store } = yield* open({ fill: 'dirt', from: 58, size: 'field', inventory: kit, spawn: [8.5, 62.88, 8.5], edits })
  expect(yield* blockAt(store, 8, Math.floor(62.88 + 0.1), 8)).toBe(block('water'))
  expect(yield* blockAt(store, 8, Math.floor(62.88 + 1.62), 8)).not.toBe(block('water'))
  expect(yield* blockAt(store, 8, Math.floor(62.96), 8)).toBe(block('water'))
  expect(yield* blockAt(store, 8, Math.floor(62.96 + 0.1), 8)).not.toBe(block('water'))
  let movementTicks = 0
  let firstAfter: { x: number; y: number } | undefined
  let checkedMining = false
  const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
    const before = yield* real.observe
    if (!checkedMining && (yield* Ref.get(real.state.pendingBlockMiningAttempt)) !== null) {
      const { x, y, z } = before.pose.feetPosition
      const cell = { x: Math.floor(x), y: Math.floor(y + 0.01), z: Math.floor(z) }
      expect(before.grounded).toBe(true)
      expect(yield* blockAt(store, cell.x, cell.y - 1, cell.z)).toBe(block('dirt'))
      expect(yield* blockAt(store, cell.x, cell.y, cell.z)).not.toBe(block('water'))
      expect(yield* blockAt(store, cell.x, cell.y + 1, cell.z)).not.toBe(block('water'))
      checkedMining = true
    }
    if (input.movement.forward > 0 && input.viewpoint !== undefined && before.pose.feetPosition.x < 16.5) {
      expect(input.viewpoint.yawRadians).toBeCloseTo(-Math.PI / 2, 1)
      movementTicks += 1
    }
    yield* real.tick(input)
    if (firstAfter === undefined) {
      const after = yield* real.observe
      firstAfter = { x: after.pose.feetPosition.x - before.pose.feetPosition.x, y: after.pose.feetPosition.y - before.pose.feetPosition.y }
    }
  })
  const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick } })
  const result = yield* constructShelter(runtime, store, { finishAfterDusk: true })
  expect(firstAfter?.x).toBeCloseTo(0.01075, 4)
  expect(firstAfter?.y).toBeCloseTo(0.027, 3)
  expect(movementTicks).toBeGreaterThan(100)
  expect(result.status, JSON.stringify({ reason: result.reason, columns: result.columns, last: result.operations.at(-1) })).toBe('closed')
  expect(checkedMining).toBe(true)
  if (result.status === 'closed') expect(yield* isShelterSealed(store, result.position)).toBe(true)
}))

it.effect('swims towards dry ground before digging a sealed shelter', () => Effect.gen(function* () {
  const water = shallowWater(9)
  const { runtime: real, store } = yield* open({ fill: 'dirt', size: 'field', inventory: kit, spawn: [8.95, 63.9, 8.5], edits: water })
  const inputs: HeadlessInput[] = []
  const tick: HeadlessRuntime['tick'] = (input) => { inputs.push(input); return real.tick(input) }
  const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick } })
  const result = yield* constructShelter(runtime, store)
  expect(inputs[0]?.viewpoint?.yawRadians).toBeCloseTo(-Math.PI / 2)
  expect(inputs[0]?.jump).toBe(false)
  expect(result.status, result.reason).toBe('closed')
  if (result.status !== 'closed') return
  expect(result.position.x).toBeGreaterThanOrEqual(10)
  expect(yield* isShelterSealed(store, result.position)).toBe(true)
}))

it.effect('does not dig while no dry shore is reachable', () => Effect.gen(function* () {
  const { runtime: real, store } = yield* open({ fill: 'dirt', size: 'field', inventory: kit, spawn: [8.95, 63.9, 8.5], edits: shallowWater(47) })
  let feet = (yield* real.observe).pose.feetPosition
  let ticks = 0
  let observations = 0
  const getBlock: typeof store.getBlock = (at) => {
    if (at.x === Math.floor(feet.x) - 5 && at.y === Math.floor(feet.y + 1.62) - 5 && at.z === Math.floor(feet.z) - 5) observations += 1
    return store.getBlock(at)
  }
  const observedStore = Object.create(store, { getBlock: { value: getBlock } })
  const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
    yield* real.tick(input)
    ticks += 1
    feet = (yield* real.observe).pose.feetPosition
  })
  const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick } })
  const started = Date.now()
  const result = yield* constructShelter(runtime, observedStore, { finishAfterDusk: true })
  process.stdout.write(`shoreless landing: ${ticks} ticks, ${observations} observations, ${Date.now() - started} ms\n`)
  expect(result.status).toBe('unmeasurable')
  expect(result.reason).toMatch(/^(no reachable dry shore|shelter landing budget exhausted)$/)
  expect(result.columns).toHaveLength(0)
  expect(result.operations.some((entry) => entry.intent === 'mine')).toBe(false)
  expect(ticks).toBe(result.operations.length)
  expect(ticks).toBeGreaterThan(0)
  expect(ticks).toBeLessThanOrEqual(3200)
  expect(result.operations.filter((entry) => entry.intent === 'move')).toHaveLength(0)
}))

it.effect('rechecks the water after an interruption moves the player', () => Effect.gen(function* () {
  const { runtime: real, store } = yield* open({ fill: 'dirt', size: 'field', inventory: kit, spawn: [8.95, 63.9, 8.5], edits: shallowWater(9) })
  const after: HeadlessInput[] = []
  let interruptions = 0
  let swimmingAfter: boolean | undefined
  const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
    if (interruptions > 0) {
      if (swimmingAfter === undefined) {
        const { x, y, z } = (yield* real.observe).pose.feetPosition
        const foot = yield* blockAt(store, Math.floor(x), Math.floor(y + 0.1), Math.floor(z))
        const eye = yield* blockAt(store, Math.floor(x), Math.floor(y + 1.62), Math.floor(z))
        swimmingAfter = foot === block('water') || eye === block('water')
      }
      after.push(input)
    }
    yield* real.tick(input)
  })
  const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick } })
  const result = yield* constructShelter(runtime, store, {
    onTick: () => Effect.succeed(interruptions === 0),
    onInterrupt: () => Effect.gen(function* () {
      interruptions += 1
      for (let step = 0; step < 4; step += 1) yield* real.tick({ movement: { forward: 1, strafe: 0 }, jump: true, sneak: false, sprint: false, viewpoint: { yawRadians: Math.PI / 2, pitchRadians: 0 } })
    }),
  })
  expect(interruptions).toBe(1)
  expect(after[0]?.viewpoint?.yawRadians).toBeCloseTo(-Math.PI / 2, 1)
  expect(after[0]?.jump).toBe(swimmingAfter)
  expect(result.status, result.reason).toBe('closed')
  if (result.status === 'closed') expect(yield* isShelterSealed(store, result.position)).toBe(true)
}))

it.effect('interrupts shelter movement when an already visible creeper gets closer', () => Effect.gen(function* () {
  const every = (from: number, to: number) => Array.from({ length: Math.floor((to - from) / 3) + 1 }, (_, index) => from + index * 3)
  const wet = every(-30, 18).flatMap((x) => every(-30, 45).map((z) => [`${x},61,${z}`, block('water')] as const))
  const { world, store } = yield* open({ fill: 'stone', size: 'field', inventory: kit, edits: wet })
  yield* world.entities.spawn({ kind: EntityKind('creeper'), feetPosition: position(PositionAxis(15.5), PositionAxis(64), PositionAxis(8.5)), healthPoints: EntityHealthPoints(20), behaviour: hostileMobSnapshot(undefined) })
  const real = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => store })
  const done = yield* Deferred.make<void>()
  let interruptions = 0
  const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
    yield* real.tick(input)
    if ((yield* real.observe).pose.feetPosition.x > 10.5) yield* Deferred.succeed(done, undefined)
  })
  const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick, enumerable: true } })
  yield* Effect.raceFirst(constructShelter(runtime, store, { onTick: () => Effect.succeed(false), onInterrupt: () => Effect.sync(() => { interruptions += 1 }) }), Deferred.await(done))
  expect(interruptions).toBeGreaterThan(0)
}))

it.effect.each(['no hook', 'interruption limit'] as const)('continues shelter movement without creeper lookout after %s', (mode) => Effect.gen(function* () {
  const every = (from: number, to: number) => Array.from({ length: Math.floor((to - from) / 3) + 1 }, (_, index) => from + index * 3)
  const wet = every(-30, 18).flatMap((x) => every(-30, 45).map((z) => [`${x},61,${z}`, block('water')] as const))
  const { world, store } = yield* open({ fill: 'stone', size: 'field', inventory: kit, edits: wet })
  yield* world.entities.spawn({ kind: EntityKind('creeper'), feetPosition: position(PositionAxis(15.5), PositionAxis(64), PositionAxis(8.5)), healthPoints: EntityHealthPoints(20), behaviour: hostileMobSnapshot(undefined) })
  const real = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => store })
  const done = yield* Deferred.make<void>()
  let interruptions = 0
  let rosterReads = 0
  const snapshot = (...args: Parameters<typeof real.coordinator.snapshot>) => {
    if (args[0] === GAMEPLAY_ENTITIES_OWNER_ID) rosterReads += 1
    return real.coordinator.snapshot(...args)
  }
  const coordinator = Object.create(real.coordinator, { snapshot: { value: snapshot } })
  const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
    yield* real.tick(input)
    if ((yield* real.observe).pose.feetPosition.x > 10.5) yield* Deferred.succeed(done, undefined)
  })
  const runtime: HeadlessRuntime = Object.create(real, { coordinator: { value: coordinator }, tick: { value: tick, enumerable: true } })
  const options = mode === 'no hook' ? {} : { maxInterruptions: 1, onTick: () => Effect.sync(() => interruptions === 0), onInterrupt: () => Effect.sync(() => { interruptions += 1; rosterReads = 0 }) }
  const result = yield* Effect.raceFirst(Effect.map(constructShelter(runtime, store, options), () => 'ended' as const), Effect.map(Deferred.await(done), () => 'continued' as const))
  expect(result).toBe('continued')
  expect(interruptions).toBe(mode === 'no hook' ? 0 : 1)
  expect(rosterReads).toBe(0)
}))

it.effect('builds a closed shelter by mining and placing owned blocks', () => Effect.gen(function* () {
  const { store, result } = yield* build({ fill: 'dirt' })
  expect(result.status, result.reason).toBe('closed')
  expect(result.operations.some((entry) => entry.intent === 'mine')).toBe(true)
  expect(result.operations.some((entry) => entry.intent === 'place')).toBe(true)
  if (result.status !== 'closed') return
  expect(result.position).toEqual({ x: 8, y: 61, z: 8 })
  expect(yield* isShelterSealed(store, result.position)).toBe(true)
}))

it.effect('digs stone with a pickaxe and roofs it with cobblestone', () => Effect.gen(function* () {
  const { store, result } = yield* build({ fill: 'stone', inventory: kit })
  expect(result.status, result.reason).toBe('closed')
  if (result.status !== 'closed') return
  const { x, y, z } = result.position
  expect(yield* blockAt(store, x, y + 2, z)).toBe(block('cobblestone'))
}))

it.effect('plugs the holes in the walls of the only column it has', () => Effect.gen(function* () {
  const { store, result } = yield* build({ fill: 'stone', size: 'platform', inventory: kit, edits: [['9,61,8', undefined], ['9,62,8', undefined], ['8,61,9', undefined]] })
  expect(result.status, result.reason).toBe('closed')
  if (result.status !== 'closed') return
  expect(result.position).toEqual({ x: 8, y: 61, z: 8 })
  for (const [x, y, z] of [[9, 61, 8], [9, 62, 8], [8, 61, 9]] as const) expect(yield* blockAt(store, x, y, z)).toBe(block('cobblestone'))
  expect(yield* isShelterSealed(store, result.position)).toBe(true)
}))

it.effect('does not dig a column over a cavity', () => Effect.gen(function* () {
  for (const hole of ['8,62,8', '8,60,8']) {
    const { result } = yield* build({ fill: 'stone', inventory: kit, edits: [[hole, undefined]] })
    expect(result.status, result.reason).toBe('closed')
    if (result.status !== 'closed') return
    expect([result.position.x, result.position.z], hole).not.toEqual([8, 8])
  }
}))

it.effect('does not dig a column that opens onto water', () => Effect.gen(function* () {
  const { result } = yield* build({ fill: 'stone', inventory: kit, edits: [['9,61,8', block('water')]] })
  expect(result.status, result.reason).toBe('closed')
  if (result.status !== 'closed') return
  expect(Math.max(Math.abs(result.position.x - 9), Math.abs(result.position.z - 8))).toBeGreaterThan(1)
}))

it.effect('walks past water-logged ground to a dry column', () => Effect.gen(function* () {
  // Water every third block below ground, up to x 18, rules out every column up to x 19.
  const every = (from: number, to: number) => Array.from({ length: Math.floor((to - from) / 3) + 1 }, (_, index) => from + index * 3)
  const wet = every(-30, 18).flatMap((x) => every(-30, 45).map((z) => [`${x},61,${z}`, block('water')] as const))
  const { result } = yield* build({ fill: 'stone', size: 'field', inventory: kit, edits: wet })
  expect(result.status, result.reason).toBe('closed')
  if (result.status !== 'closed') return
  expect(result.position.x).toBeGreaterThanOrEqual(20)
}))

it.effect('gives up after three failed attempts', () => Effect.gen(function* () {
  // Bare hands mine two stone blocks within the digging limit, never three.
  const { result } = yield* build({ fill: 'stone', from: 40 })
  expect(result.status).toBe('unmeasurable')
  expect(result.reason.split('; '), JSON.stringify({ reason: result.reason, columns: result.columns, last: result.operations.at(-1) })).toHaveLength(3)
  if (result.status !== 'unmeasurable') return
  expect(result.reason).toBe('could not dig shelter; could not dig shelter; could not dig shelter')
  expect(new Set(result.columns.map((column) => `${column.x},${column.z}`)).size).toBe(3)
}))

it.effect('fails when night begins before the shelter is closed', () => Effect.gen(function* () {
  const { result } = yield* build({ fill: 'dirt', ticks: 17990 })
  expect(result).toMatchObject({ status: 'unmeasurable', reason: 'night began before the shelter was closed' })
}))

it.effect('keeps a pursuing zombie outside the constructed shelter', () => Effect.gen(function* () {
  const { world } = yield* open({ fill: 'dirt' })
  const zombie = yield* world.entities.spawn({ kind: ZOMBIE_KIND, feetPosition: position(PositionAxis(8.5), PositionAxis(64), PositionAxis(14.5)), healthPoints: EntityHealthPoints(20), behaviour: hostileMobSnapshot(undefined) })
  // The runtime takes the entity roster it starts with, so it is made after the spawn.
  const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
  const result = yield* constructShelter(runtime, world.chunkStore)
  expect(result.status, result.reason).toBe('closed')
  for (let tick = 0; tick < 100; tick += 1) yield* runtime.tick({ movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false })
  const roster = yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
  const positionAfter = roster.state.entities.find((entity) => entity.id === zombie.id)?.feetPosition
  expect(positionAfter).toBeDefined()
  expect(positionAfter!.z).toBeLessThan(14.5)
  if (result.status !== 'closed') return
  const { x, y, z } = result.position
  expect(positionAfter!.x >= x && positionAfter!.x < x + 1 && positionAfter!.y >= y && positionAfter!.y < y + 2 && positionAfter!.z >= z && positionAfter!.z < z + 1).toBe(false)
  expect(yield* Ref.get(runtime.state.playerDamages)).toEqual([])
}))

it.effect('observes every construction tick when a hook is supplied', () => Effect.gen(function* () {
  const { runtime, store } = yield* open({ fill: 'dirt' })
  let observations = 0
  const result = yield* constructShelter(runtime, store, { onTick: () => Effect.sync(() => { observations += 1; return false }) })
  expect(result.status, result.reason).toBe('closed')
  expect(observations).toBe(result.operations.length)
  expect(observations).toBeGreaterThan(0)
}))

it.effect('resumes from a shaft without digging below its original floor', () => Effect.gen(function* () {
  const { runtime, store } = yield* open({ fill: 'dirt', from: 54 })
  let interruptions = 0
  const result = yield* constructShelter(runtime, store, {
    onTick: () => Effect.map(runtime.observe, (frame) => interruptions === 0 && frame.pose.feetPosition.y <= 61),
    onInterrupt: () => Effect.sync(() => { interruptions += 1 }),
  })
  expect(interruptions).toBe(1)
  expect(result.status, result.reason).toBe('closed')
  expect(Math.min(...result.operations.map((operation) => operation.position.y))).toBeGreaterThanOrEqual(61)
}))

it.effect('stops interrupting after the limit and completes the shelter', () => Effect.gen(function* () {
  const { runtime, store } = yield* open({ fill: 'dirt', from: 54 })
  let interruptions = 0
  let inShaft = false
  const result = yield* constructShelter(runtime, store, {
    maxInterruptions: 100,
    onTick: () => Effect.map(runtime.observe, (frame) => {
      inShaft ||= frame.pose.feetPosition.y <= 61
      return inShaft
    }),
    onInterrupt: () => Effect.sync(() => { interruptions += 1 }),
  })
  expect(interruptions).toBe(100)
  expect(result.status, JSON.stringify({ reason: result.reason, columns: result.columns, last: result.operations.slice(-5) })).toBe('closed')
  expect(Math.min(...result.operations.map((operation) => operation.position.y))).toBeGreaterThanOrEqual(61)
}))

it.effect('keeps the surface height when interrupted on the stair out of a shaft', () => Effect.gen(function* () {
  const { runtime, store } = yield* open({ fill: 'dirt', from: 54 })
  let interruptions = 0
  const result = yield* constructShelter(runtime, store, {
    onTick: () => Effect.map(runtime.observe, ({ pose }) => {
      const { x, y, z } = pose.feetPosition
      return interruptions === 0 ? y <= 61 : interruptions === 1 && y < 64 && (Math.floor(x) !== 8 || Math.floor(z) !== 8)
    }),
    onInterrupt: () => Effect.sync(() => { interruptions += 1 }),
  })
  expect(interruptions).toBe(2)
  expect(result.status, result.reason).toBe('closed')
  expect(Math.min(...result.operations.map((operation) => operation.position.y))).toBeGreaterThanOrEqual(61)
}))

it.effect('retains the shaft surface after the response moves sideways underground', () => Effect.gen(function* () {
  const { runtime, store } = yield* open({ fill: 'dirt', from: 54, edits: [['9,61,8', undefined], ['9,62,8', undefined]] })
  let interruptions = 0
  let moved = false
  const result = yield* constructShelter(runtime, store, {
    onTick: () => Effect.map(runtime.observe, (frame) => interruptions === 0 && frame.pose.feetPosition.y <= 61),
    onInterrupt: () => Effect.gen(function* () {
      interruptions += 1
      for (let tick = 0; tick < 10; tick += 1) {
        yield* runtime.tick({ movement: { forward: 1, strafe: 0 }, jump: false, sneak: false, sprint: false, viewpoint: { yawRadians: -Math.PI / 2, pitchRadians: 0 } })
      }
      moved = Math.floor((yield* runtime.observe).pose.feetPosition.x) === 9
    }),
  })
  expect(interruptions).toBe(1)
  expect(moved).toBe(true)
  expect(result.status, result.reason).toBe('closed')
  expect(Math.min(...result.operations.map((operation) => operation.position.y))).toBeGreaterThanOrEqual(61)
}))

it.effect('returns to the same viewpoint after an interruption on the way', () => Effect.gen(function* () {
  const { runtime: real, store } = yield* open({ fill: 'stone', size: 'platform', inventory: kit, edits: [['8,61,8', block('water')]] })
  const directions: number[] = []
  let interruptions = 0
  const resumed = yield* Deferred.make<void>()
  const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
    if (input.movement.forward > 0 && input.viewpoint !== undefined) {
      directions.push(input.viewpoint.yawRadians)
      if (interruptions === 1) yield* Deferred.succeed(resumed, undefined)
    }
    yield* real.tick(input)
  })
  const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick, enumerable: true } })
  yield* Effect.raceFirst(constructShelter(runtime, store, {
    onTick: () => Effect.sync(() => directions.length === 1 && interruptions === 0),
    onInterrupt: () => Effect.sync(() => { interruptions += 1 }),
  }), Deferred.await(resumed))
  expect(interruptions).toBe(1)
  expect(directions).toHaveLength(2)
  expect(directions[0]).toBeCloseTo(-Math.PI / 2, 4)
  expect(directions[1]).toBeCloseTo(-Math.PI / 2, 2)
}))
