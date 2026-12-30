import { BlockAxis, DeltaTimeSecs, EpochMillis, FixedClockLayer, MonotonicTimeSecs, PositionAxis, RandomSeed, SimulationTick, WorldIdSchema, blockPosition, blockTypeOfId, position } from '@nerima-games/mc-kernel'
import {
  DomainEventBus, makeCropService, makeProjectileService, makeSimFrameState, makeSimInputPort, makeWorldCommitCoordinator, PlayerStorageSnapshotSchema, PROJECTILE_REPLICATED_OWNER_ID, simStages, WorldCommitCoordinator,
  type MovementIntent, type PlayerPose, type PlayerServiceApi, type TimeState, type SimFrameState, type SimPhysicsConfig,
  type WorldCommitCoordinatorApi,
} from '@nerima-games/mc-sim'
import { Effect, Option, Ref, Result, Schema, Stream, type Brand } from 'effect'
import { BlockLength, BlocksPerSecond } from '@nerima-games/mc-physics'
import type { ChunkStoreRegistryApi, NoiseSeed } from '@nerima-games/mc-worldgen'
import { chunkCoordsAround, openChunkWindow } from '../domain/chunk-window.js'
import { advancePlayerSwimming, initialPlayerSwimmingState } from '../domain/player-swimming.js'
import { PLAYER_WALK_SPEED } from '../domain/player-movement-constants.js'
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
import { getPlayerMovementSpeedMultiplier, makeGameplayFrameStateForOwner, requestBlockMining, resolveTargetedBlock, type GameplayFrameState } from '../stages/registration-core.js'
import type { GameplayOwnerRegistrationFailure } from '../stages/gameplay-owner-registrations.js'
import type { VelocityVector } from '@nerima-games/mc-physics'
import { makeOwnerPlayer } from './owner-player.js'
import { runtimeBlockStateWorld, runtimePhysics } from './world.js'
import { makeHeadlessBedPort, type HeadlessBedPort } from './bed.js'
import { makeHeadlessFurnacePort } from './furnace.js'
import { recordGoalFact } from '../stages/goal-progress-stage.js'
import { makeHeadlessPortalHandler, type HeadlessPortalArrivalFailure } from './portal.js'
import { makeHeadlessEndPort, type HeadlessEndPort } from './end.js'

const TICK = DeltaTimeSecs(1 / 20)
const WORLD = Schema.decodeUnknownSync(WorldIdSchema)('headless-runtime')
export type HeadlessInput = Readonly<{ movement: MovementIntent; jump: boolean; sneak: boolean; sprint: boolean; mine?: boolean; viewpoint?: Pick<PlayerPose, 'yawRadians' | 'pitchRadians'> }>
export type HeadlessRuntime = Readonly<{
  tick: (input: HeadlessInput) => Effect.Effect<void, HeadlessPortalArrivalFailure | Brand.BrandError | SurvivalHungerError | Effect.Error<ReturnType<PlayerServiceApi['moveTo']>> | Effect.Error<ReturnType<typeof resolveTargetedBlock>> | Effect.Error<ReturnType<ReturnType<typeof makeHeadlessFurnacePort>['advance']>>>
  observe: Effect.Effect<Readonly<{ pose: PlayerPose; time: TimeState; velocity: VelocityVector; grounded: boolean; tick: SimulationTick; seed: RandomSeed; furnaces: Effect.Success<ReturnType<typeof makeHeadlessFurnacePort>['port']['snapshot']> }>>
  coordinator: WorldCommitCoordinatorApi
  furnace: ReturnType<typeof makeHeadlessFurnacePort>['port']
  bed: HeadlessBedPort
  end: HeadlessEndPort
  state: GameplayFrameState
  sim: SimFrameState
  physics: SimPhysicsConfig
}>

export const makeHeadlessRuntime = (world: InMemoryWorld<MobBehaviour>, seed: RandomSeed, stores: ChunkStoreRegistryApi, options?: { worldSeed?: NoiseSeed }): Effect.Effect<HeadlessRuntime, GameplayOwnerRegistrationFailure> => Effect.gen(function* () {
  const [playerPose, dimension, playerStorage, entities] = yield* Effect.all([
    world.player.pose, world.player.dimension, world.inventory.storageSnapshot, world.entities.snapshot,
  ])
  const owners = yield* Effect.fromResult(gameplayOwnerRegistrations({ playerPose, dimension, playerStorage, entities }))
  const coordinator = yield* Effect.orDie(makeWorldCommitCoordinator({
    world: WORLD, owners, chunkStores: stores,
  }))
  const player = makeOwnerPlayer(coordinator)
  const state = yield* makeGameplayFrameStateForOwner({ coordinator, vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID })
  const furnace = makeHeadlessFurnacePort(coordinator, stores, (item) => recordGoalFact(state, `Smelted:${item}`))
  const portal = makeHeadlessPortalHandler({ state, stores, coordinator, player })
  const end = makeHeadlessEndPort({ state, stores, coordinator, player, worldSeed: options?.worldSeed })
  yield* Ref.set(state.rollSeed, seed)
  const sim = yield* makeSimFrameState
  const simInput = makeSimInputPort(sim)
  const swimming = yield* Ref.make(initialPlayerSwimmingState())
  const physicsOptions = { stepHeight: BlockLength(0.6), walkSpeed: BlocksPerSecond(PLAYER_WALK_SPEED), jumpSpeed: BlocksPerSecond(5) }
  const initialWindow = yield* openChunkWindow(stores.forDimension(dimension), chunkCoordsAround(playerPose.feetPosition, 3))
  let physics = runtimePhysics(initialWindow, physicsOptions)
  yield* Ref.set(sim.physicsConfig, Option.some(physics))
  const crops = yield* makeCropService()
  const projectileService = yield* makeProjectileService().pipe(
    Effect.provideService(WorldCommitCoordinator, coordinator),
    Effect.provideService(DomainEventBus, { publish: () => Effect.void, events: Stream.empty }),
  )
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
    projectileOwnerId: PROJECTILE_REPLICATED_OWNER_ID,
    projectileService,
  }
  const simulationStages = simStages(sim, world.time, player, crops)
  const blockStateWorld = runtimeBlockStateWorld(stores, coordinator)
  const stagesByStore = new Map<ReturnType<ChunkStoreRegistryApi['forDimension']>, ReturnType<typeof gameplayStages>>()
  const stagesFor = (store: ReturnType<ChunkStoreRegistryApi['forDimension']>) => {
    let stages = stagesByStore.get(store)
    if (stages === undefined) {
      stages = gameplayStages(state, store, world.entities, undefined, undefined, world.time,
        undefined, { droppedItemPickup: false, mobSimulation: true }, commit, blockStateWorld)
      stagesByStore.set(store, stages)
    }
    return stages
  }
  const gameplayStageCount = stagesFor(stores.forDimension(dimension)).length
  const tick = (input: HeadlessInput) => Effect.gen(function* () {
    if (input.viewpoint !== undefined) {
      const current = yield* player.pose
      yield* player.look(input.viewpoint.yawRadians - current.yawRadians, input.viewpoint.pitchRadians - current.pitchRadians)
    }
    yield* simInput.setMovementIntent(input.movement)
    const movement = yield* Ref.get(sim.movementIntent)
    const pose = yield* player.pose
    const velocityBefore = yield* Ref.get(sim.velocity)
    const multiplier = yield* getPlayerMovementSpeedMultiplier(state)
    const radius = 3 + TICK * (Math.max(Math.abs(velocityBefore.x), Math.abs(velocityBefore.z)) + 5.612 * Math.abs(multiplier))
    const currentDimension = yield* player.dimension
    const store = stores.forDimension(currentDimension)
    if (input.mine !== undefined) {
      const target = input.mine ? yield* resolveTargetedBlock(store, commit) : Option.none()
      yield* requestBlockMining(state, Option.isSome(target) ? {
        position: blockPosition(BlockAxis(target.value.position.x), BlockAxis(target.value.position.y), BlockAxis(target.value.position.z)), dimension: currentDimension,
      } : null)
    }
    const window = yield* openChunkWindow(store, chunkCoordsAround(pose.feetPosition, radius))
    physics = runtimePhysics(window, physicsOptions)
    const vitals = (yield* state.survivalHunger.snapshot).vitals
    const waterAt = (y: number) => Effect.map(store.getBlock(blockPosition(
      BlockAxis(Math.floor(pose.feetPosition.x)), BlockAxis(Math.floor(y)), BlockAxis(Math.floor(pose.feetPosition.z)),
    )), (reading) => reading._tag === 'Block' && Result.getOrThrow(blockTypeOfId(reading.block)) === 'water')
    const dead = vitals.healthPoints <= 0
    const previousSwimming = yield* Ref.get(swimming)
    const feetInWater = !dead && (yield* waterAt(pose.feetPosition.y + 0.1))
    const eyesInWater = !dead && (yield* waterAt(pose.feetPosition.y + EYE_LEVEL_OFFSET))
    const boots = feetInWater || eyesInWater
      ? (yield* Effect.orDie(coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema))).state.equipment.slots.feet
      : null
    const swimmingTick = advancePlayerSwimming(previousSwimming, {
      feetInWater,
      eyesInWater,
      dead,
      horizontalInput: {
        x: -Math.sin(pose.yawRadians) * movement.forward + Math.cos(pose.yawRadians) * movement.strafe,
        z: -Math.cos(pose.yawRadians) * movement.forward - Math.sin(pose.yawRadians) * movement.strafe,
      },
      verticalInput: Number(input.jump) - Number(input.sneak),
      deltaSecs: TICK,
      depthStrider: boots?.components?.enchantments ?? [],
    })
    yield* Ref.set(swimming, swimmingTick.state)
    yield* Ref.set(sim.movementIntent, swimmingTick.state.active ? { forward: 0, strafe: 0 } : movement)
    yield* Ref.set(sim.jumpIntent, input.jump)
    yield* Ref.set(sim.sneakIntent, input.sneak)
    const speed = input.sprint && movement.forward > 0 ? 5.612 : PLAYER_WALK_SPEED
    yield* Ref.set(sim.physicsConfig, dead || swimmingTick.state.active ? Option.none() : Option.some({ ...physics, walkSpeed: speed * multiplier }))
    yield* Ref.set(state.timeOfDay, yield* world.time.timeOfDay)
    yield* Ref.set(state.weatherAdvanced, undefined)
    const elapsed = (yield* Ref.get(state.tickCount)) / 20
    const clock = FixedClockLayer({ monotonicSecs: MonotonicTimeSecs(elapsed), wallClockEpochMillis: EpochMillis((yield* Ref.get(state.tickCount)) * 50) })
    const pearlOutcomesBefore = yield* Ref.get(state.enderPearlOutcomes)
    for (const stage of simulationStages) yield* Effect.provide(stage.run(TICK), clock)
    for (let index = 0; index < gameplayStageCount; index += 1) {
      const currentStore = stores.forDimension(yield* player.dimension)
      yield* Effect.provide(stagesFor(currentStore)[index]!.run(TICK), clock)
    }
    yield* furnace.advance(TICK)
    yield* portal.apply(radius)
    const destinationDimension = yield* player.dimension
    if (destinationDimension !== currentDimension) {
      const destinationPose = yield* player.pose
      const destinationWindow = yield* openChunkWindow(stores.forDimension(destinationDimension), chunkCoordsAround(destinationPose.feetPosition, radius))
      physics = runtimePhysics(destinationWindow, physicsOptions)
      yield* Ref.set(swimming, initialPlayerSwimmingState())
    }
    if (swimmingTick.state.active && destinationDimension === currentDimension) {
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
    if (swimmingTick.drowningDamagePoints > 0 && destinationDimension === currentDimension) {
      const damage = yield* state.survivalHunger.damage({ amount: swimmingTick.drowningDamagePoints, cause: 'generic' })
      console.log(JSON.stringify({ type: 'diagnostic-drowning', tick: yield* Ref.get(state.tickCount), amount: swimmingTick.drowningDamagePoints, health: damage.vitals.healthPoints }))
    }
    const weather = yield* Ref.get(state.weatherAdvanced)
    if (weather !== undefined) yield* Ref.set(state.weather, weather)
    yield* end.apply(TICK)
  })
  const observe = Effect.all({
    pose: player.pose,
    time: world.time.snapshot,
    velocity: Ref.get(sim.velocity),
    grounded: Ref.get(sim.isGrounded),
    tick: Effect.map(Ref.get(state.tickCount), SimulationTick),
    seed: Effect.map(Ref.get(state.rollSeed), RandomSeed),
    furnaces: furnace.port.snapshot,
  })
  const bed = makeHeadlessBedPort({ coordinator, stores, time: world.time, weather: state.weather, tick })
  return { tick, observe, coordinator, furnace: furnace.port, bed, end: end.port, state, sim, get physics() { return physics } }
})
