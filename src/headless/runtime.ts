import { BlockAxis, DeltaTimeSecs, EpochMillis, FixedClockLayer, MonotonicTimeSecs, PositionAxis, WorldIdSchema, blockPosition, blockTypeOfId, position, type StageRegistration } from '@nerima-games/mc-kernel'
import {
  makeCropService, makeSimFrameState, makeWorldCommitCoordinator, simStages,
  type MovementIntent, type PlayerPose, type PlayerServiceApi, type TimeState, type SimFrameState, type SimPhysicsConfig,
  type WorldCommitCoordinatorApi,
} from '@nerima-games/mc-sim'
import { Effect, Option, Ref, Result, Schema, type Brand } from 'effect'
import { BlockLength, BlocksPerSecond } from '@nerima-games/mc-physics'
import { chunkCoordsAround, openChunkWindow } from '../domain/chunk-window.js'
import { advancePlayerSwimming, initialPlayerSwimmingState } from '../domain/player-swimming.js'
import { EYE_LEVEL_OFFSET } from '../domain/in-memory-player.js'
import type { InMemoryWorld } from '../domain/in-memory-world.js'
import type { SurvivalHungerError } from '../domain/survival-hunger.js'
import type { MobBehaviour } from '../domain/entities/mob-frame.js'
import {
  GAMEPLAY_BREWING_OWNER_ID, GAMEPLAY_CROPS_OWNER_ID, GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
  GAMEPLAY_ENTITIES_OWNER_ID, GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
  GAMEPLAY_STATUS_EFFECTS_OWNER_ID, GAMEPLAY_VILLAGER_TRADES_OWNER_ID, GAMEPLAY_VITALS_OWNER_ID,
  gameplayOwnerRegistrations,
} from '../stages/gameplay-owner-registrations.js'
import { gameplayStages } from '../stages/gameplay-stages.js'
import { getPlayerMovementSpeedMultiplier, makeGameplayFrameStateForOwner, type GameplayFrameState } from '../stages/registration-core.js'
import type { GameplayOwnerRegistrationFailure } from '../stages/gameplay-owner-registrations.js'
import type { VelocityVector } from '@nerima-games/mc-physics'
import { makeOwnerPlayer } from './owner-player.js'
import { runtimeBlockStateWorld, runtimePhysics } from './world.js'

const TICK = DeltaTimeSecs(1 / 20)
const WORLD = Schema.decodeUnknownSync(WorldIdSchema)('headless-runtime')
const STAGE_ORDER = [
  'sim:physics', 'gameplay:vehicles', 'gameplay:interactions', 'gameplay:block-state-rules',
  'gameplay:fire', 'gameplay:survival-hunger', 'gameplay:entities', 'gameplay:ender-dragon',
  'gameplay:fluids', 'gameplay:time-weather',
] as const

type StageRosterFailure = Readonly<{ _tag: 'UnexpectedStageRoster'; id: string }>

const orderStages = (stages: ReadonlyArray<StageRegistration>): Effect.Effect<ReadonlyArray<StageRegistration>, StageRosterFailure> =>
  Effect.forEach(STAGE_ORDER, (id) => {
    const matches = stages.filter((stage) => stage.id === id)
    const match = matches[0]
    return matches.length !== 1 || stages.length !== STAGE_ORDER.length || match === undefined
      ? Effect.fail({ _tag: 'UnexpectedStageRoster', id } as const)
      : Effect.succeed(match)
  })

type HeadlessInput = Readonly<{ movement: MovementIntent; jump: boolean; sneak: boolean; sprint: boolean }>
type HeadlessRuntime = Readonly<{
  tick: (input: HeadlessInput) => Effect.Effect<void, Brand.BrandError | SurvivalHungerError | Effect.Error<ReturnType<PlayerServiceApi['moveTo']>>>
  observe: Effect.Effect<Readonly<{ pose: PlayerPose; time: TimeState; velocity: VelocityVector; grounded: boolean; tick: number; seed: number }>>
  coordinator: WorldCommitCoordinatorApi
  state: GameplayFrameState
  sim: SimFrameState
  physics: SimPhysicsConfig
}>

const createHeadlessRuntime = (world: InMemoryWorld<MobBehaviour>, seed: number): Effect.Effect<HeadlessRuntime, GameplayOwnerRegistrationFailure | StageRosterFailure> => Effect.gen(function* () {
  const [playerPose, dimension, playerStorage, entities] = yield* Effect.all([
    world.player.pose, world.player.dimension, world.inventory.storageSnapshot, world.entities.snapshot,
  ])
  const owners = yield* Effect.fromResult(gameplayOwnerRegistrations({ playerPose, dimension, playerStorage, entities }))
  const coordinator = yield* Effect.orDie(makeWorldCommitCoordinator({
    world: WORLD, owners, chunkStores: { forDimension: () => world.chunkStore },
  }))
  const player = makeOwnerPlayer(coordinator)
  const state = yield* makeGameplayFrameStateForOwner({ coordinator, vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID })
  yield* Ref.set(state.rollSeed, seed)
  const sim = yield* makeSimFrameState
  const swimming = yield* Ref.make(initialPlayerSwimmingState())
  const physicsOptions = { stepHeight: BlockLength(0.6), walkSpeed: BlocksPerSecond(4.3), jumpSpeed: BlocksPerSecond(5) }
  const initialWindow = yield* openChunkWindow(world.chunkStore, chunkCoordsAround(playerPose.feetPosition, 3))
  let physics = runtimePhysics(initialWindow, physicsOptions)
  yield* Ref.set(sim.physicsConfig, Option.some(physics))
  const crops = yield* makeCropService()
  const commit = {
    coordinator,
    playerOwnerId: GAMEPLAY_PLAYER_OWNER_ID,
    playerStorageOwnerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
    cropOwnerId: GAMEPLAY_CROPS_OWNER_ID,
    droppedItemsOwnerId: GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
    entitiesOwnerId: GAMEPLAY_ENTITIES_OWNER_ID,
    vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID,
    statusEffectsOwnerId: GAMEPLAY_STATUS_EFFECTS_OWNER_ID,
    villagerTradesOwnerId: GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
    brewingOwnerId: GAMEPLAY_BREWING_OWNER_ID,
  }
  const stages = yield* orderStages([
    ...simStages(sim, world.time, player, crops),
    ...gameplayStages(state, world.chunkStore, world.entities, undefined, undefined, world.time,
      undefined, { droppedItemPickup: false, mobSimulation: true }, commit,
      runtimeBlockStateWorld(world.chunkStore, coordinator)),
  ])
  const tick = (input: Readonly<{ movement: MovementIntent; jump: boolean; sneak: boolean; sprint: boolean }>) => Effect.gen(function* () {
    const pose = yield* player.pose
    const velocityBefore = yield* Ref.get(sim.velocity)
    const multiplier = yield* getPlayerMovementSpeedMultiplier(state)
    const radius = 3 + TICK * (Math.max(Math.abs(velocityBefore.x), Math.abs(velocityBefore.z)) + 5.612 * Math.abs(multiplier))
    const window = yield* openChunkWindow(world.chunkStore, chunkCoordsAround(pose.feetPosition, radius))
    physics = runtimePhysics(window, physicsOptions)
    const vitals = (yield* state.survivalHunger.snapshot).vitals
    const waterAt = (y: number) => Effect.map(world.chunkStore.getBlock(blockPosition(
      BlockAxis(Math.floor(pose.feetPosition.x)), BlockAxis(Math.floor(y)), BlockAxis(Math.floor(pose.feetPosition.z)),
    )), (reading) => reading._tag === 'Block' && Result.getOrThrow(blockTypeOfId(reading.block)) === 'water')
    const dead = vitals.healthPoints <= 0
    const previousSwimming = yield* Ref.get(swimming)
    const swimmingTick = advancePlayerSwimming(previousSwimming, {
      feetInWater: !dead && (yield* waterAt(pose.feetPosition.y + 0.1)),
      eyesInWater: !dead && (yield* waterAt(pose.feetPosition.y + EYE_LEVEL_OFFSET)),
      dead,
      horizontalInput: {
        x: -Math.sin(pose.yawRadians) * input.movement.forward + Math.cos(pose.yawRadians) * input.movement.strafe,
        z: -Math.cos(pose.yawRadians) * input.movement.forward - Math.sin(pose.yawRadians) * input.movement.strafe,
      },
      verticalInput: Number(input.jump) - Number(input.sneak),
      deltaSecs: TICK,
    })
    yield* Ref.set(swimming, swimmingTick.state)
    yield* Ref.set(sim.movementIntent, swimmingTick.state.active ? { forward: 0, strafe: 0 } : input.movement)
    yield* Ref.set(sim.jumpIntent, input.jump)
    const speed = input.sprint && input.movement.forward > 0 ? 5.612 : 4.3
    yield* Ref.set(sim.physicsConfig, dead || swimmingTick.state.active ? Option.none() : Option.some({ ...physics, walkSpeed: speed * multiplier }))
    yield* Ref.set(state.timeOfDay, yield* world.time.timeOfDay)
    yield* Ref.set(state.weatherAdvanced, undefined)
    const elapsed = (yield* Ref.get(state.tickCount)) / 20
    const clock = FixedClockLayer({ monotonicSecs: MonotonicTimeSecs(elapsed), wallClockEpochMillis: EpochMillis(elapsed * 1000) })
    const pearlOutcomesBefore = yield* Ref.get(state.enderPearlOutcomes)
    for (const stage of stages) yield* Effect.provide(stage.run(TICK), clock)
    if (swimmingTick.state.active) {
      const velocity = swimmingTick.state.velocity
      yield* Ref.set(sim.velocity, { x: BlocksPerSecond(velocity.x), y: BlocksPerSecond(velocity.y), z: BlocksPerSecond(velocity.z) })
      const pearlOutcomesAfter = yield* Ref.get(state.enderPearlOutcomes)
      if (pearlOutcomesAfter.length === pearlOutcomesBefore.length) {
        yield* player.moveTo(position(
          PositionAxis(pose.feetPosition.x + velocity.x * TICK),
          PositionAxis(pose.feetPosition.y + velocity.y * TICK),
          PositionAxis(pose.feetPosition.z + velocity.z * TICK),
        ))
      }
    } else if (previousSwimming.active) {
      yield* Ref.set(sim.velocity, { x: BlocksPerSecond(0), y: BlocksPerSecond(0), z: BlocksPerSecond(0) })
    }
    if (swimmingTick.drowningDamagePoints > 0) {
      yield* state.survivalHunger.damage({ amount: swimmingTick.drowningDamagePoints, cause: 'generic' })
    }
    const weather = yield* Ref.get(state.weatherAdvanced)
    if (weather !== undefined) yield* Ref.set(state.weather, weather)
  })
  const observe = Effect.all({
    pose: player.pose,
    time: world.time.snapshot,
    velocity: Ref.get(sim.velocity),
    grounded: Ref.get(sim.isGrounded),
    tick: Ref.get(state.tickCount),
    seed: Ref.get(state.rollSeed),
  })
  return { tick, observe, coordinator, state, sim, get physics() { return physics } }
})

export const makeHeadlessRuntime: typeof createHeadlessRuntime = createHeadlessRuntime
