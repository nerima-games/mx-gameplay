import { type EntityId, type EntityKind, WorldPositionSchema } from '@nerima-games/mc-kernel'
import { PlayerServiceSnapshotSchema, type ReplicatedOwnerUnknown } from '@nerima-games/mc-sim'
import type { ChunkStoreRegistryApi } from '@nerima-games/mc-worldgen'
import { Effect, Schema } from 'effect'
import { ExplorationDistance } from '../../src/trial-autopilot/explore.js'
import { guard, Halted, rules } from '../../src/trial-autopilot/probe-rules.js'
import { HEALED as WELL } from '../../src/trial-autopilot/chores.js'
import { trace } from './main.js'
import { observeDistant } from '../../src/trial-autopilot/observation.js'
import { HOSTILE_KINDS } from '../../src/domain/entities/mob-frame.js'
import { ValidatedStatusEffectStateSchema } from '../../src/domain/status-effect.js'
import type { HeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_ENTITIES_OWNER_ID, GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_STATUS_EFFECTS_OWNER_ID, GameplayEntityRosterSchema } from '../../src/stages/gameplay-owner-registrations.js'

/** What an enderman takes at a blow, once a second: three of them kill. */
const HEAVY_BLOW = 7
/** What a spider takes from a player without armour, the least of all that strike; hunger takes less at a time. */
const LIGHT_BLOW = 2
/** What may be healed in the tick a blow falls. */
const HEALED = 1
/** A skeleton shoots from as far off as this. */
const SHOT_DISTANCE = ExplorationDistance(16)

/** The mobs of these kinds the player can see within a distance. */
export const mobsInSight = (runtime: Pick<HeadlessRuntime, 'coordinator'>, stores: ChunkStoreRegistryApi, kinds: ReadonlyArray<EntityKind>, within: ExplorationDistance): Effect.Effect<ReadonlyArray<EntityId>, Schema.SchemaError | ReplicatedOwnerUnknown> => Effect.gen(function* () {
  const { pose } = (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)).state
  const feet = pose.feetPosition
  const near = (yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)).state.entities
    .filter(({ kind, dimension, feetPosition: at }) => kinds.includes(kind) && dimension === feet.dimension && Math.hypot(at.x - feet.x, at.z - feet.z) <= within)
  if (near.length === 0) return []
  const entities = yield* Effect.forEach(near, ({ id, kind, dimension, feetPosition }) => Effect.map(Schema.decodeUnknownEffect(WorldPositionSchema)({ ...feetPosition, dimension }), (position) => ({ id, kind, position })))
  return (yield* observeDistant({ pose, entities, getBlock: stores.forDimension(feet.dimension).getBlock, blocks: [] })).entities.map(({ id }) => id)
})

const healthOf = (runtime: Pick<HeadlessRuntime, 'state'>): Effect.Effect<number> =>
  runtime.state.survivalHunger.snapshot.pipe(Effect.map(({ vitals }): number => vitals.healthPoints), Effect.orElseSucceed(() => 0))

const isHeavy = (lost: number): boolean => lost >= HEAVY_BLOW - HEALED

/** Whether health lost in one tick was lost to a blow. */
const isBlow = (runtime: Pick<HeadlessRuntime, 'coordinator'>, stores: ChunkStoreRegistryApi, lost: number): Effect.Effect<boolean> =>
  lost <= 0 || lost >= LIGHT_BLOW ? Effect.succeed(lost > 0)
    : mobsInSight(runtime, stores, HOSTILE_KINDS, SHOT_DISTANCE).pipe(Effect.map((seen) => seen.length > 0), Effect.orElseSucceed(() => true))

/** Asked once a tick, tells whether a heavy blow has fallen since it was last asked. Health that cannot be read counts as lost. */
export const watchForHeavyBlows = (runtime: Pick<HeadlessRuntime, 'state'>): Effect.Effect<Effect.Effect<boolean>> => Effect.gen(function* () {
  let last = yield* healthOf(runtime)
  return Effect.map(healthOf(runtime), (now) => {
    const struck = isHeavy(last - now)
    last = now
    return struck
  })
})

/**
 * Asked once a tick, tells whether any blow has fallen since it was last asked.
 * Armour lets as little through as hunger takes, so any loss with an attacker in
 * sight is a blow, and so is one too great for hunger with none.
 */
export const watchForBlows = (runtime: Pick<HeadlessRuntime, 'state' | 'coordinator'>, stores: ChunkStoreRegistryApi): Effect.Effect<Effect.Effect<boolean>> => Effect.gen(function* () {
  let last = yield* healthOf(runtime)
  return Effect.gen(function* () {
    const now = yield* healthOf(runtime)
    const lost = last - now
    last = now
    return yield* isBlow(runtime, stores, lost)
  })
})

/** The same runtime, with the heavy blows that fall in its ticks counted, and whether the player is poisoned after the last of them, as the icon on their screen tells them. */
const SHOOTERS = [['ghast', 32], ['witch', 16], ['skeleton', 16], ['blaze', 24]] as const
export const countBlows = (runtime: HeadlessRuntime, stores: ChunkStoreRegistryApi): Effect.Effect<Readonly<{ runtime: HeadlessRuntime; blows: () => number; poisoned: () => boolean }>> => Effect.gen(function* () {
  let last = yield* healthOf(runtime)
  let count = 0
  let poisoned = false
  const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
    yield* runtime.tick(input)
    const health = yield* healthOf(runtime)
    const lost = last - health
    last = health
    if (isHeavy(lost)) count += 1
    poisoned = (yield* Effect.orDie(runtime.coordinator.snapshot(GAMEPLAY_STATUS_EFFECTS_OWNER_ID, ValidatedStatusEffectStateSchema))).state.effects.some(({ type }) => type === 'poison')
    const { tick: now, grounded } = yield* runtime.observe
    if (!rules.on && now >= rules.from) { rules.on = true; trace(`rules on at ${now}`) }
    if (!rules.on) return
    const hurt = yield* isBlow(runtime, stores, lost)
    if (!hurt && health >= WELL && !guard.pending) return
    const seen = (yield* Effect.orDie(Effect.forEach(SHOOTERS, ([kind, range]) => Effect.map(mobsInSight(runtime, stores, HOSTILE_KINDS.filter((other) => other === kind), ExplorationDistance(range)), (ids) => ids.map((id) => `${kind}#${id}`))))).flat()
    if (hurt) trace(`struck ${now} hp${health} active=${guard.active} known=${guard.known} seen=${seen.join()}`)
    if (!guard.active) return
    guard.pending ||= hurt || (seen.length > 0 && health < WELL && !guard.known)
    if (guard.pending && grounded) { trace(`halted ${now} hp${health} hurt=${hurt} seen=${seen.join()}`); return yield* Effect.die(new Halted(now)) }
  })
  const counted: HeadlessRuntime = Object.create(runtime, { tick: { value: tick, enumerable: true } })
  return { runtime: counted, blows: () => count, poisoned: () => poisoned }
})
