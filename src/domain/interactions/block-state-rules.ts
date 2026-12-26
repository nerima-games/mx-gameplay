import { Brand, Effect, Option, Result, Schema } from 'effect'
import {
  BlockAxis,
  BlockStateAgeSchema,
  BlockPositionSchema,
  BlockStateStageSchema,
  adjacentBlockPosition,
  blockIdOf,
  blockPosition,
  blockTypeOfId,
  capabilityOfBlockId,
  defaultBlockState,
  type BlockFace,
  type BlockId,
  type BlockPosition,
  type BlockStateAge,
  type BlockStateDelay,
  type BlockStateFacing,
  type BlockStateHalf,
  type BlockStateHinge,
  type BlockStateShape,
  type BlockStateStage,
  type BlockStateValues,
  type BlockType,
} from '@nerima-games/mc-kernel'
import type { ChunkStoreApi } from '@nerima-games/mc-worldgen'
import { END_PORTAL_BLOCK, END_PORTAL_FRAME_OFFSETS, TREE_CROWN_RADIUS } from '@nerima-games/mc-worldgen'
import type { ReplicatedOwnerCandidate } from '@nerima-games/mc-sim'
import { drawRolls } from '../frame-rolls.js'

export type BlockStateCell = Readonly<{
  block: BlockId
  state: BlockStateValues
}>

export type BlockStateEdit = Readonly<{
  position: BlockPosition
  block: BlockId
  /** Absent for a block that has no state: the world refuses even an empty one there. */
  state?: BlockStateValues
}>

export const blockStateEdit = (position: BlockPosition, { block, state }: BlockStateCell): BlockStateEdit =>
  Object.keys(state).length === 0 ? { position, block } : { position, block, state }

export type BlockStateRead =
  | Readonly<{ _tag: 'Found'; cell: BlockStateCell }>
  | Readonly<{ _tag: 'Unavailable'; reason: 'ChunkNotLoaded' | 'OutOfWorld' }>
  | Readonly<{ _tag: 'Unsupported'; operation: 'readState'; block?: BlockId }>

export type BlockStateWrite =
  | Readonly<{ _tag: 'Written' }>
  | Readonly<{ _tag: 'Unsupported'; operation: 'writeState' }>

export type BlockStateWorldPort = Readonly<{
  read: (position: BlockPosition) => Effect.Effect<BlockStateRead>
  write: (
    edits: ReadonlyArray<BlockStateEdit>,
    ownerChanges?: ReadonlyArray<ReplicatedOwnerCandidate>,
  ) => Effect.Effect<BlockStateWrite>
}>

export type EndPortalEyeCount = number & Brand.Brand<'EndPortalEyeCount'>
export type EndPortalEyeCountEncoded = number
export const EndPortalEyeCountSchema: Schema.Codec<EndPortalEyeCount, EndPortalEyeCountEncoded> = Schema.Int
  .check(Schema.isBetween({ minimum: 0, maximum: 12 }))
  .pipe(Schema.brand('EndPortalEyeCount'))
export type BlockObservation =
  | Readonly<{ kind: 'crop'; age: BlockStateAge }>
  | Readonly<{ kind: 'end-frame'; eye: boolean }>
  | Readonly<{ kind: 'other' | 'invalid-state' | 'invalid-input' | 'unloaded' | 'out-of-world' | 'unsupported' }>
export type BlockObservationEncoded =
  | Readonly<{ kind: 'crop'; age: typeof BlockStateAgeSchema.Encoded }>
  | Exclude<BlockObservation, Readonly<{ kind: 'crop' }>>
export const BlockObservationSchema: Schema.Codec<BlockObservation, BlockObservationEncoded> = Schema.Union([
  Schema.Struct({ kind: Schema.Literal('crop'), age: BlockStateAgeSchema }),
  Schema.Struct({ kind: Schema.Literal('end-frame'), eye: Schema.Boolean }),
  Schema.Struct({ kind: Schema.Literals(['other', 'invalid-state', 'invalid-input', 'unloaded', 'out-of-world', 'unsupported']) }),
])
export type EndPortalEyesObservation =
  | Readonly<{ kind: 'complete'; eyes: EndPortalEyeCount }>
  | Readonly<{ kind: 'invalid-input' | 'unloaded' | 'out-of-world' | 'unsupported' }>
export type EndPortalEyesObservationEncoded =
  | Readonly<{ kind: 'complete'; eyes: EndPortalEyeCountEncoded }>
  | Exclude<EndPortalEyesObservation, Readonly<{ kind: 'complete' }>>
export const EndPortalEyesObservationSchema: Schema.Codec<EndPortalEyesObservation, EndPortalEyesObservationEncoded> = Schema.Union([
  Schema.Struct({ kind: Schema.Literal('complete'), eyes: EndPortalEyeCountSchema }),
  Schema.Struct({ kind: Schema.Literals(['invalid-input', 'unloaded', 'out-of-world', 'unsupported']) }),
])

export const observeBlockState = (port: BlockStateWorldPort, input: unknown): Effect.Effect<BlockObservation> =>
  Effect.gen(function* () {
    const position = Schema.decodeUnknownResult(BlockPositionSchema)(input)
    if (Result.isFailure(position)) return { kind: 'invalid-input' }
    const read = yield* port.read(position.success)
    if (read._tag === 'Unsupported') return { kind: 'unsupported' }
    if (read._tag === 'Unavailable') return { kind: read.reason === 'ChunkNotLoaded' ? 'unloaded' : 'out-of-world' }
    if (read.cell.block === END_PORTAL_BLOCK.FRAME_EMPTY) return { kind: 'end-frame', eye: false }
    if (read.cell.block === END_PORTAL_BLOCK.FRAME_FILLED) return { kind: 'end-frame', eye: true }
    const type = Result.getOrUndefined(blockTypeOfId(read.cell.block))
    if (type !== 'wheat_crop' && type !== 'potato_crop' && type !== 'nether_wart_crop') return { kind: 'other' }
    const age = read.cell.state.age
    if (age === undefined || age > (type === 'nether_wart_crop' ? NETHER_WART_MAX_AGE : CROP_MAX_AGE[type])) return { kind: 'invalid-state' }
    return { kind: 'crop', age }
  })

export const observeEndPortalEyes = (port: BlockStateWorldPort, input: unknown): Effect.Effect<EndPortalEyesObservation> =>
  Effect.gen(function* () {
    const center = Schema.decodeUnknownResult(BlockPositionSchema)(input)
    if (Result.isFailure(center)) return { kind: 'invalid-input' }
    let eyes = 0
    for (const offset of END_PORTAL_FRAME_OFFSETS) {
      const position = Schema.decodeUnknownResult(BlockPositionSchema)({ x: center.success.x + offset.dx, y: center.success.y, z: center.success.z + offset.dz })
      if (Result.isFailure(position)) return { kind: 'out-of-world' }
      const read = yield* port.read(position.success)
      if (read._tag === 'Unsupported') return { kind: 'unsupported' }
      if (read._tag === 'Unavailable') return { kind: read.reason === 'ChunkNotLoaded' ? 'unloaded' : 'out-of-world' }
      if (read.cell.block === END_PORTAL_BLOCK.FRAME_FILLED) eyes += 1
    }
    return { kind: 'complete', eyes: Schema.decodeUnknownSync(EndPortalEyeCountSchema)(eyes) }
  })

// ChunkStoreApi stores block IDs only, so this adapter cannot return a stateful cell.
type ChunkStoreBlockStateRead = Exclude<BlockStateRead, Readonly<{ _tag: 'Found' }>>

/** One uniform random draw in [0, 1), as produced by the frame roll stream. */
export type BlockStateRandomRoll = number & Brand.Brand<'BlockStateRandomRoll'>
export const BlockStateRandomRollSchema: Schema.Codec<BlockStateRandomRoll, number> = Schema.Finite
  .check(Schema.isGreaterThanOrEqualTo(0))
  .check(Schema.isLessThan(1))
  .pipe(Schema.brand('BlockStateRandomRoll'))

/** The crop growth speed level of the vanilla random-tick formula, 1 to 10. */
export type CropGrowthSpeedLevel = number & Brand.Brand<'CropGrowthSpeedLevel'>
export const CropGrowthSpeedLevelSchema: Schema.Codec<CropGrowthSpeedLevel, number> = Schema.Finite
  .check(Schema.isBetween({ minimum: 1, maximum: 10 }))
  .pipe(Schema.brand('CropGrowthSpeedLevel'))

/** Chance that one random tick advances a crop, derived from its speed level. */
export type CropGrowthProbability = number & Brand.Brand<'CropGrowthProbability'>
const CropGrowthProbabilitySchema: Schema.Codec<CropGrowthProbability, number> = Schema.Finite
  .check(Schema.isBetween({ minimum: 0, maximum: 1 }))
  .pipe(Schema.brand('CropGrowthProbability'))

/** Crop stages one bone meal use adds, 2 to 5. */
export type BoneMealCropStages = number & Brand.Brand<'BoneMealCropStages'>
export const BoneMealCropStagesSchema: Schema.Codec<BoneMealCropStages, number> = Schema.Int
  .check(Schema.isBetween({ minimum: 2, maximum: 5 }))
  .pipe(Schema.brand('BoneMealCropStages'))

/** Height of a side-face hit within the clicked block, in [0, 1]. */
export type StairHitHeight = number & Brand.Brand<'StairHitHeight'>
export const StairHitHeightSchema: Schema.Codec<StairHitHeight, number> = Schema.Finite
  .check(Schema.isGreaterThanOrEqualTo(0))
  .check(Schema.isLessThanOrEqualTo(1))
  .pipe(Schema.brand('StairHitHeight'))

/** Host-provided correlation key for one block-state rule request. */
export type BlockStateRuleRequestId = string

export type BlockStateRuleRequest = Readonly<{
  requestId: BlockStateRuleRequestId
  position: BlockPosition
  operation:
    | Readonly<{ _tag: 'ToggleDoor' }>
    | Readonly<{
        _tag: 'PlaceDoor'
        facing: HorizontalBlockStateFacing
        hinge: BlockStateHinge
      }>
    | Readonly<{ _tag: 'PlaceBed'; facing: HorizontalBlockStateFacing }>
    | Readonly<{
        _tag: 'PlaceStairs'
        block: 'oak_stairs' | 'purpur_stairs'
        facing: HorizontalBlockStateFacing
        hitFace: BlockFace
        hitY: StairHitHeight
      }>
    | Readonly<{ _tag: 'RefreshStairShapes' }>
    | Readonly<{ _tag: 'PlaceRedstoneComponent'; block: RedstoneComponentType; facing: BlockStateFacing }>
    | Readonly<{ _tag: 'CycleRepeaterDelay' }>
    | Readonly<{ _tag: 'ToggleComparatorMode' }>
    | Readonly<{ _tag: 'CropRandomTick'; speedLevel?: CropGrowthSpeedLevel; roll: BlockStateRandomRoll }>
    | Readonly<{
        /** Sampled roll for a light-eligible random tick; the caller handles the light gate. */
        _tag: 'SaplingGrowthAttempt'
        roll: BlockStateRandomRoll
        treeSpace: SaplingTreeSpaceResult
      }>
    | Readonly<{
        _tag: 'BoneMeal'
        cropStages: BoneMealCropStages
        saplingRoll: BlockStateRandomRoll
        treeSpaceAvailable: boolean
      }>
}>

/**
 * The components whose direction redstone reads from block state. `facing` is
 * mx-redstone's: the output side of a repeater, comparator, piston, dispenser,
 * dropper and hopper, the watched side of an observer, and the side of a wall
 * torch away from its wall.
 */
export const REDSTONE_COMPONENT_TYPES = [
  'piston',
  'sticky_piston',
  'repeater',
  'comparator',
  'observer',
  'dispenser',
  'dropper',
  'hopper',
  'redstone_wall_torch',
] as const
export type RedstoneComponentType = typeof REDSTONE_COMPONENT_TYPES[number]

export const isRedstoneComponentType = (type: BlockType): type is RedstoneComponentType =>
  (REDSTONE_COMPONENT_TYPES as ReadonlyArray<BlockType>).includes(type)

type PlaceRedstoneComponentOperation = Extract<BlockStateRuleRequest['operation'], { _tag: 'PlaceRedstoneComponent' }>
type PlaceDoorOperation = Extract<BlockStateRuleRequest['operation'], { _tag: 'PlaceDoor' }>
type PlaceBedOperation = Extract<BlockStateRuleRequest['operation'], { _tag: 'PlaceBed' }>
type PlaceStairsOperation = Extract<BlockStateRuleRequest['operation'], { _tag: 'PlaceStairs' }>
type BoneMealOperation = Extract<BlockStateRuleRequest['operation'], { _tag: 'BoneMeal' }>

export type BlockStateRuleFailure = Readonly<{
  _tag: 'Unsupported'
  operation: 'readState' | 'writeState' | 'treePlacement' | 'vegetationSpread'
  position: BlockPosition
}> | Readonly<{
  _tag: 'PortUnavailable'
  position: BlockPosition
}> | Readonly<{
  _tag: 'Unavailable'
  position: BlockPosition
  reason: 'ChunkNotLoaded' | 'OutOfWorld'
}> | Readonly<{
  _tag: 'InvalidInput'
  reason: 'cropSpeedLevel' | 'cropAge'
}> | Readonly<{
  _tag: 'InvalidState'
  position: BlockPosition
}> | BlockIdDecodeFailure

export type BlockIdDecodeFailure = Readonly<{
  _tag: 'BlockTypeDecodeFailed'
  position: BlockPosition
  block: BlockId
  failure: Readonly<{ _tag: 'UnregisteredBlockId' }>
}>

export type SaplingTreeSpaceStatus = Readonly<
  | { _tag: 'Available' }
  | { _tag: 'Blocked' }
  | { _tag: 'OutOfWorld' }
  | { _tag: 'ChunkNotLoaded' }
>

export type SaplingTreeSpaceResult = SaplingTreeSpaceStatus | BlockIdDecodeFailure

export type BlockStateRuleOutcome =
  | Readonly<{ _tag: 'Applied'; edits: ReadonlyArray<BlockStateEdit> }>
  | Readonly<{
      _tag: 'NoChange'
      reason: 'growthMiss' | 'mature' | 'blocked' | 'outOfWorld' | 'chunkNotLoaded' | 'unchanged'
    }>
  | Readonly<{ _tag: 'NotApplicable'; block: BlockType }>
  | BlockStateRuleFailure

export type BlockStateRuleResult = Readonly<{
  requestId: BlockStateRuleRequestId
  outcome: BlockStateRuleOutcome
}>

export type HorizontalBlockStateFacing = Extract<BlockStateFacing, 'north' | 'east' | 'south' | 'west'>

const MATURE_CROP_AGE = Schema.decodeUnknownSync(BlockStateAgeSchema)(7)
const CROP_MAX_AGE: Readonly<Record<'wheat_crop' | 'potato_crop', BlockStateAge>> & Readonly<Partial<Record<BlockType, BlockStateAge>>> = {
  wheat_crop: MATURE_CROP_AGE,
  potato_crop: MATURE_CROP_AGE,
}
const NETHER_WART_MAX_AGE = Schema.decodeUnknownSync(BlockStateAgeSchema)(3)
const NETHER_WART_RANDOM_TICK_CHANCE = 10 / 100
const SAPLING_GROWTH_CHANCE = 1 / 7
const SAPLING_BONE_MEAL_CHANCE = 0.45
const OAK_MIN_TRUNK_HEIGHT = 4
const OAK_MAX_TRUNK_HEIGHT = 6
const VEGETATION_RADIUS = 3
const SAPLING_STAGE_ONE = Schema.decodeUnknownSync(BlockStateStageSchema)(1)

// Callers advance only an age below a BlockStateAge maximum, so the result never
// exceeds that maximum and is always a valid BlockStateAge.
const advancedCropAge = (age: number): BlockStateAge => Schema.decodeUnknownSync(BlockStateAgeSchema)(age)

type TypedBlockStateCell = Readonly<{ cell: BlockStateCell; type: BlockType }>

type BlockStateAccess =
  | Readonly<{ _tag: 'Found' } & TypedBlockStateCell>
  | Readonly<{ _tag: 'Failed'; failure: BlockStateRuleFailure }>

const readAccess = (position: BlockPosition, reading: BlockStateRead): BlockStateAccess => {
  if (reading._tag === 'Found') {
    const { cell } = reading
    // Ports return validated BlockIds; blockTypeOfId fails only when the fixed
    // registry itself cannot be built, which would fail every id alike.
    const type = Result.getOrThrow(blockTypeOfId(cell.block))
    if (type === undefined) {
      return {
        _tag: 'Failed',
        failure: { _tag: 'BlockTypeDecodeFailed', position, block: cell.block, failure: { _tag: 'UnregisteredBlockId' } },
      }
    }
    return { _tag: 'Found', cell, type }
  }
  if (reading._tag === 'Unsupported') {
    return { _tag: 'Failed', failure: { _tag: 'Unsupported', operation: reading.operation, position } }
  }
  return { _tag: 'Failed', failure: { _tag: 'Unavailable', position, reason: reading.reason } }
}

const writeEdits = (
  port: BlockStateWorldPort,
  edits: ReadonlyArray<BlockStateEdit>,
  position: BlockPosition,
): Effect.Effect<BlockStateRuleOutcome> =>
  Effect.map(port.write(edits), (result) => result._tag === 'Written'
    ? { _tag: 'Applied', edits }
    : { _tag: 'Unsupported', operation: result.operation, position },
  )

export const blockStateWorldPortForChunkStore = (store: ChunkStoreApi): Readonly<{
  read: (position: BlockPosition) => Effect.Effect<ChunkStoreBlockStateRead>
  write: BlockStateWorldPort['write']
}> => ({
  read: (position) => Effect.map(store.getBlock(position), (reading): ChunkStoreBlockStateRead =>
    reading._tag === 'Block'
      ? { _tag: 'Unsupported', operation: 'readState', block: reading.block }
      : { _tag: 'Unavailable', reason: reading._tag },
  ),
  write: () => Effect.succeed({ _tag: 'Unsupported', operation: 'writeState' }),
})

// A speed level in [1, 10] gives 1 / (floor(25 / speedLevel) + 1), inside [1/26, 1/3].
export const cropGrowthProbability = (speedLevel: CropGrowthSpeedLevel): CropGrowthProbability =>
  Schema.decodeUnknownSync(CropGrowthProbabilitySchema)(1 / (Math.floor(25 / speedLevel) + 1))

export const cropAgeAfterRandomTick = (
  age: BlockStateAge,
  maximumAge: BlockStateAge,
  speedLevel: CropGrowthSpeedLevel,
  roll: BlockStateRandomRoll,
): Readonly<{ _tag: 'Grew'; age: BlockStateAge } | { _tag: 'NoChange'; reason: 'growthMiss' | 'mature' } | { _tag: 'InvalidInput' }> => {
  if (age > maximumAge) return { _tag: 'InvalidInput' }
  if (age === maximumAge) return { _tag: 'NoChange', reason: 'mature' }
  return roll < cropGrowthProbability(speedLevel)
    ? { _tag: 'Grew', age: advancedCropAge(age + 1) }
    : { _tag: 'NoChange', reason: 'growthMiss' }
}

export const netherWartAgeAfterRandomTick = (
  age: BlockStateAge,
  roll: BlockStateRandomRoll,
): Readonly<{
  _tag: 'Grew'
  age: BlockStateAge
} | {
  _tag: 'NoChange'
  reason: 'growthMiss' | 'mature'
} | {
  _tag: 'InvalidInput'
}> => {
  if (age > NETHER_WART_MAX_AGE) return { _tag: 'InvalidInput' }
  if (age === NETHER_WART_MAX_AGE) return { _tag: 'NoChange', reason: 'mature' }
  return roll < NETHER_WART_RANDOM_TICK_CHANCE
    ? { _tag: 'Grew', age: advancedCropAge(age + 1) }
    : { _tag: 'NoChange', reason: 'growthMiss' }
}

export const cropAgeAfterBoneMeal = (
  age: BlockStateAge,
  maximumAge: BlockStateAge,
  stages: BoneMealCropStages,
): Readonly<{ _tag: 'Grew'; age: BlockStateAge } | { _tag: 'NoChange'; reason: 'mature' } | { _tag: 'InvalidInput' }> => {
  if (age > maximumAge) return { _tag: 'InvalidInput' }
  if (age === maximumAge) return { _tag: 'NoChange', reason: 'mature' }
  return { _tag: 'Grew', age: advancedCropAge(Math.min(maximumAge, age + stages)) }
}

export const doorOpenAfterToggle = (open: boolean): boolean => !open

export const doorPlacementState = (
  facing: HorizontalBlockStateFacing,
  hinge: BlockStateHinge,
  half: Extract<BlockStateHalf, 'lower' | 'upper'>,
): BlockStateValues => ({ facing, hinge, half, open: false, powered: false })

export const stairPlacementState = (
  facing: HorizontalBlockStateFacing,
  hitFace: BlockFace,
  hitY: StairHitHeight,
): Readonly<{ facing: HorizontalBlockStateFacing; half: Extract<BlockStateHalf, 'top' | 'bottom'> }> => {
  const half = hitFace === 'down'
    ? 'top'
    : hitFace === 'up'
      ? 'bottom'
      : hitY > 0.5
        ? 'top'
        : 'bottom'
  return { facing, half }
}

type StairHalf = Extract<BlockStateHalf, 'top' | 'bottom'>
type StairState = Readonly<{ facing: HorizontalBlockStateFacing; half: StairHalf }>
type StairCellState =
  | Readonly<{ _tag: 'NotStair' }>
  | Readonly<{ _tag: 'Stair'; facing: HorizontalBlockStateFacing; half: StairHalf }>
  | Readonly<{ _tag: 'Invalid'; position: BlockPosition }>

const NEXT_REPEATER_DELAY = { 1: 2, 2: 3, 3: 4, 4: 1 } as const satisfies Readonly<Record<BlockStateDelay, BlockStateDelay>>

const CARDINAL_FACINGS: ReadonlyArray<HorizontalBlockStateFacing> = ['north', 'east', 'south', 'west']

const OPPOSITE_FACING = {
  north: 'south',
  east: 'west',
  south: 'north',
  west: 'east',
} as const satisfies Readonly<Record<HorizontalBlockStateFacing, HorizontalBlockStateFacing>>

const COUNTER_CLOCKWISE_FACING = {
  north: 'west',
  east: 'north',
  south: 'east',
  west: 'south',
} as const satisfies Readonly<Record<HorizontalBlockStateFacing, HorizontalBlockStateFacing>>

const oppositeFacing = (facing: HorizontalBlockStateFacing): HorizontalBlockStateFacing => OPPOSITE_FACING[facing]

const counterClockwiseFacing = (facing: HorizontalBlockStateFacing): HorizontalBlockStateFacing =>
  COUNTER_CLOCKWISE_FACING[facing]

const isHorizontalFacing = (facing: BlockStateFacing | undefined): facing is HorizontalBlockStateFacing =>
  facing === 'north' || facing === 'east' || facing === 'south' || facing === 'west'

const isStairType = (block: BlockType): boolean =>
  block === 'oak_stairs' || block === 'purpur_stairs'

const OPPOSITE_BLOCK_FACE = {
  ...OPPOSITE_FACING,
  up: 'down',
  down: 'up',
} as const satisfies Readonly<Record<BlockFace, BlockStateFacing>>

/**
 * Which way a newly placed component faces. `facing` is the player's horizontal
 * look, `verticalLook` is set when they look steeply up or down, and `hitFace`
 * is the face of the clicked block.
 */
export const redstonePlacementFacing = (
  block: RedstoneComponentType,
  aim: Readonly<{ facing: HorizontalBlockStateFacing; hitFace: BlockFace; verticalLook?: 'up' | 'down' }>,
): BlockStateFacing => {
  switch (block) {
    case 'repeater':
    case 'comparator':
      return aim.facing
    case 'observer':
      return aim.verticalLook ?? aim.facing
    case 'piston':
    case 'sticky_piston':
    case 'dispenser':
    case 'dropper':
      return OPPOSITE_BLOCK_FACE[aim.verticalLook ?? aim.facing]
    case 'hopper':
      return aim.hitFace === 'up' || aim.hitFace === 'down' ? 'down' : OPPOSITE_FACING[aim.hitFace]
    default:
      return aim.hitFace
  }
}

const PLAYER_FACING_BLOCKS: ReadonlyArray<BlockType> = ['furnace', 'smoker', 'blast_furnace', 'chest', 'ender_chest']

/** The state that turns a container's front toward the player placing it. Undefined for every other block. */
export const playerFacingState = (type: BlockType, look: HorizontalBlockStateFacing): BlockStateValues | undefined => {
  if (!PLAYER_FACING_BLOCKS.includes(type)) return undefined
  const defaults = Result.getOrThrow(defaultBlockState(Option.getOrThrow(blockIdOf(type))))
  return { ...defaults, facing: OPPOSITE_FACING[look] }
}

const stairCellState = (position: BlockPosition, { cell, type }: TypedBlockStateCell): StairCellState => {
  if (!isStairType(type)) return { _tag: 'NotStair' }
  const facing = cell.state.facing
  const half = cell.state.half
  return isHorizontalFacing(facing) && (half === 'top' || half === 'bottom')
    ? { _tag: 'Stair', facing, half }
    : { _tag: 'Invalid', position }
}

const positionKey = (position: BlockPosition): string => `${position.x},${position.y},${position.z}`

const adjacent = (
  position: BlockPosition,
  facing: HorizontalBlockStateFacing,
): BlockPosition | undefined => Result.getOrUndefined(adjacentBlockPosition(position, facing))

const readFromSnapshot = (
  port: BlockStateWorldPort,
  snapshot: Map<string, TypedBlockStateCell>,
  position: BlockPosition,
): Effect.Effect<BlockStateAccess> => Effect.gen(function* () {
  const cached = snapshot.get(positionKey(position))
  if (cached !== undefined) return { _tag: 'Found', ...cached }
  const access = readAccess(position, yield* port.read(position))
  if (access._tag === 'Found') snapshot.set(positionKey(position), { cell: access.cell, type: access.type })
  return access
})

type StairCornerResult =
  | Readonly<{ _tag: 'Skip' }>
  | Readonly<{ _tag: 'Blocked' }>
  | Readonly<{ _tag: 'Shape'; shape: BlockStateShape }>
  | Readonly<{ _tag: 'Failed'; failure: BlockStateRuleFailure }>

const stairCornerAt = (
  port: BlockStateWorldPort,
  snapshot: Map<string, TypedBlockStateCell>,
  position: BlockPosition,
  subject: StairState,
  side: 'front' | 'back',
): Effect.Effect<StairCornerResult> => Effect.gen(function* () {
  const direction = side === 'front' ? subject.facing : oppositeFacing(subject.facing)
  const candidatePosition = adjacent(position, direction)
  if (candidatePosition === undefined) {
    return { _tag: 'Failed', failure: { _tag: 'InvalidState', position } }
  }
  const candidateAccess = yield* readFromSnapshot(port, snapshot, candidatePosition)
  if (candidateAccess._tag === 'Failed') return { _tag: 'Failed', failure: candidateAccess.failure }
  const candidate = stairCellState(candidatePosition, candidateAccess)
  if (candidate._tag === 'Invalid') {
    return { _tag: 'Failed', failure: { _tag: 'InvalidState', position: candidate.position } }
  }
  if (candidate._tag !== 'Stair' || candidate.half !== subject.half ||
      candidate.facing === subject.facing || candidate.facing === oppositeFacing(subject.facing)) {
    return { _tag: 'Skip' }
  }

  const checkedSideDirection = side === 'front' ? oppositeFacing(candidate.facing) : candidate.facing
  const checkedSidePosition = adjacent(position, checkedSideDirection)
  if (checkedSidePosition === undefined) {
    return { _tag: 'Failed', failure: { _tag: 'InvalidState', position } }
  }
  const checkedSideAccess = yield* readFromSnapshot(port, snapshot, checkedSidePosition)
  if (checkedSideAccess._tag === 'Failed') return { _tag: 'Failed', failure: checkedSideAccess.failure }
  const checkedSide = stairCellState(checkedSidePosition, checkedSideAccess)
  if (checkedSide._tag === 'Invalid') {
    return { _tag: 'Failed', failure: { _tag: 'InvalidState', position: checkedSide.position } }
  }
  if (checkedSide._tag === 'Stair' && checkedSide.facing === subject.facing && checkedSide.half === subject.half) {
    return { _tag: 'Blocked' }
  }

  const left = candidate.facing === counterClockwiseFacing(subject.facing)
  const shape: BlockStateShape = side === 'front'
    ? left ? 'outer_left' : 'outer_right'
    : left ? 'inner_left' : 'inner_right'
  return { _tag: 'Shape', shape }
})

const stairShapeAt = (
  port: BlockStateWorldPort,
  snapshot: Map<string, TypedBlockStateCell>,
  position: BlockPosition,
  subject: StairState,
): Effect.Effect<BlockStateShape | BlockStateRuleFailure> => Effect.gen(function* () {
  const front = yield* stairCornerAt(port, snapshot, position, subject, 'front')
  if (front._tag === 'Failed') return front.failure
  if (front._tag === 'Shape') return front.shape

  const back = yield* stairCornerAt(port, snapshot, position, subject, 'back')
  if (back._tag === 'Failed') return back.failure
  if (back._tag === 'Shape') return back.shape
  return 'straight'
})

type AdjacentStairEdits =
  | Readonly<{ _tag: 'Ready'; edits: ReadonlyArray<BlockStateEdit> }>
  | Readonly<{ _tag: 'Failed'; failure: BlockStateRuleFailure }>

const adjacentStairShapeEdits = (
  port: BlockStateWorldPort,
  snapshot: Map<string, TypedBlockStateCell>,
  position: BlockPosition,
): Effect.Effect<AdjacentStairEdits> => Effect.gen(function* () {
  const edits: Array<BlockStateEdit> = []
  for (const facing of CARDINAL_FACINGS) {
    const neighborPosition = adjacent(position, facing)
    if (neighborPosition === undefined) {
      return { _tag: 'Failed', failure: { _tag: 'InvalidState', position } }
    }
    const access = yield* readFromSnapshot(port, snapshot, neighborPosition)
    if (access._tag === 'Failed') return { _tag: 'Failed', failure: access.failure }
    const stair = stairCellState(neighborPosition, access)
    if (stair._tag === 'Invalid') {
      return { _tag: 'Failed', failure: { _tag: 'InvalidState', position: stair.position } }
    }
    if (stair._tag === 'NotStair') continue

    const shape = yield* stairShapeAt(port, snapshot, neighborPosition, stair)
    if (typeof shape !== 'string') return { _tag: 'Failed', failure: shape }
    if (access.cell.state.shape !== shape) {
      edits.push({
        position: neighborPosition,
        block: access.cell.block,
        state: { ...access.cell.state, shape },
      })
    }
  }
  return { _tag: 'Ready', edits }
})

type SaplingStageTransition = Readonly<
  | { _tag: 'Advanced'; stage: BlockStateStage }
  | { _tag: 'TreeRequired' }
  | { _tag: 'NoChange'; reason: 'growthMiss' | 'blocked' | 'outOfWorld' | 'chunkNotLoaded' }
>

export const saplingStageAfterGrowthAttempt = (
  stage: BlockStateStage,
  roll: BlockStateRandomRoll,
  treeSpace: SaplingTreeSpaceStatus,
): SaplingStageTransition => {
  if (treeSpace._tag === 'OutOfWorld') return { _tag: 'NoChange', reason: 'outOfWorld' }
  if (treeSpace._tag === 'ChunkNotLoaded') return { _tag: 'NoChange', reason: 'chunkNotLoaded' }
  if (roll >= SAPLING_GROWTH_CHANCE) return { _tag: 'NoChange', reason: 'growthMiss' }
  if (stage === 0) return { _tag: 'Advanced', stage: SAPLING_STAGE_ONE }
  if (treeSpace._tag === 'Available') return { _tag: 'TreeRequired' }
  return { _tag: 'NoChange', reason: 'blocked' }
}

export const saplingStageAfterBoneMeal = (
  stage: BlockStateStage,
  roll: BlockStateRandomRoll,
  treeSpaceAvailable: boolean,
): SaplingStageTransition => {
  if (roll >= SAPLING_BONE_MEAL_CHANCE) return { _tag: 'NoChange', reason: 'growthMiss' }
  if (stage === 0) return { _tag: 'Advanced', stage: SAPLING_STAGE_ONE }
  return treeSpaceAvailable ? { _tag: 'TreeRequired' } : { _tag: 'NoChange', reason: 'blocked' }
}

const defaultCell = (type: BlockType): BlockStateCell => {
  const block = Option.getOrThrow(blockIdOf(type))
  return { block, state: Result.getOrThrow(defaultBlockState(block)) }
}

const growthFailure = (failure: BlockStateRuleFailure): BlockStateRuleOutcome =>
  failure._tag === 'Unavailable'
    ? { _tag: 'NoChange', reason: failure.reason === 'OutOfWorld' ? 'outOfWorld' : 'chunkNotLoaded' }
    : failure

const TREE_LEAVES: ReadonlySet<string> = new Set(['oak_leaves', 'spruce_leaves', 'jungle_leaves', 'acacia_leaves'])

/** Turn the sapling into an oak. `heightShare` in [0, 1] picks the trunk height. */
const growOak = (
  port: BlockStateWorldPort,
  sapling: BlockPosition,
  heightShare: number,
): Effect.Effect<BlockStateRuleOutcome> => Effect.gen(function* () {
  const log = defaultCell('oak_log')
  const leaves = defaultCell('oak_leaves')
  const heights = OAK_MAX_TRUNK_HEIGHT - OAK_MIN_TRUNK_HEIGHT + 1
  const height = Math.min(OAK_MAX_TRUNK_HEIGHT, OAK_MIN_TRUNK_HEIGHT + Math.floor(heightShare * heights))
  const edits: Array<BlockStateEdit> = [{ position: sapling, ...log }]
  for (let rise = 1; rise < height; rise += 1) {
    const position = blockPosition(sapling.x, BlockAxis(sapling.y + rise), sapling.z)
    const access = readAccess(position, yield* port.read(position))
    if (access._tag === 'Failed') return growthFailure(access.failure)
    if (access.type !== 'air' && !TREE_LEAVES.has(access.type)) return { _tag: 'NoChange', reason: 'blocked' }
    edits.push({ position, ...log })
  }
  for (let dx = -TREE_CROWN_RADIUS; dx <= TREE_CROWN_RADIUS; dx += 1) {
    for (let dz = -TREE_CROWN_RADIUS; dz <= TREE_CROWN_RADIUS; dz += 1) {
      const fromTrunk = Math.abs(dx) + Math.abs(dz)
      if (fromTrunk === 0 || fromTrunk === 2 * TREE_CROWN_RADIUS) continue
      const position = blockPosition(
        BlockAxis(sapling.x + dx),
        BlockAxis(sapling.y + height - 1),
        BlockAxis(sapling.z + dz),
      )
      const access = readAccess(position, yield* port.read(position))
      if (access._tag === 'Failed') return growthFailure(access.failure)
      if (access.type === 'air') edits.push({ position, ...leaves })
    }
  }
  return yield* writeEdits(port, edits, sapling)
})

const vegetationFor = (roll: number): BlockType | undefined => {
  if (roll < 0.25) return 'tall_grass'
  if (roll < 0.28) return 'dandelion'
  return roll < 0.31 ? 'poppy' : undefined
}

/** Bring up plants on the grass around `centre`, and always one on `centre` itself when there is room. */
const growVegetation = (
  port: BlockStateWorldPort,
  centre: BlockPosition,
  roll: BlockStateRandomRoll,
): Effect.Effect<BlockStateRuleOutcome> => Effect.gen(function* () {
  const width = 2 * VEGETATION_RADIUS + 1
  const { rolls } = Result.getOrThrow(drawRolls(Math.floor(roll * 2 ** 31), width * width))
  const edits: Array<BlockStateEdit> = []
  for (const [index, plantRoll] of rolls.entries()) {
    const dx = index % width - VEGETATION_RADIUS
    const dz = Math.floor(index / width) - VEGETATION_RADIUS
    const plant = dx === 0 && dz === 0 ? 'tall_grass' : vegetationFor(plantRoll)
    if (plant === undefined) continue
    for (const dy of [0, 1, -1]) {
      const ground = blockPosition(BlockAxis(centre.x + dx), BlockAxis(centre.y + dy), BlockAxis(centre.z + dz))
      const position = blockPosition(ground.x, BlockAxis(ground.y + 1), ground.z)
      const soil = readAccess(ground, yield* port.read(ground))
      const room = readAccess(position, yield* port.read(position))
      if (soil._tag === 'Found' && soil.type === 'grass_block' && room._tag === 'Found' && room.type === 'air') {
        edits.push(blockStateEdit(position, defaultCell(plant)))
        break
      }
    }
  }
  if (edits.length === 0) return { _tag: 'NoChange', reason: 'blocked' }
  return yield* writeEdits(port, edits, centre)
})

const outcomeForSapling = (
  port: BlockStateWorldPort,
  position: BlockPosition,
  cell: BlockStateCell,
  transition: SaplingStageTransition,
  heightShare: number,
): Effect.Effect<BlockStateRuleOutcome> => {
  if (transition._tag === 'Advanced') {
    return writeEdits(port, [{ position, block: cell.block, state: { ...cell.state, stage: transition.stage } }], position)
  }
  if (transition._tag === 'TreeRequired') {
    return growOak(port, position, heightShare)
  }
  return Effect.succeed({ _tag: 'NoChange', reason: transition.reason })
}

const toggleDoor = (
  port: BlockStateWorldPort,
  position: BlockPosition,
): Effect.Effect<BlockStateRuleOutcome> =>
  Effect.gen(function* () {
    const lowerRead = yield* port.read(position)
    const lowerAccess = readAccess(position, lowerRead)
    if (lowerAccess._tag === 'Failed') return lowerAccess.failure
    const lowerCell = lowerAccess.cell
    const blockType = lowerAccess.type
    if (blockType !== 'door' && blockType !== 'door_open') return { _tag: 'NotApplicable', block: blockType }

    const half = lowerCell.state.half
    if (half !== 'lower' && half !== 'upper') return { _tag: 'InvalidState', position }
    const otherPosition = Result.getOrUndefined(adjacentBlockPosition(position, half === 'lower' ? 'up' : 'down'))
    if (otherPosition === undefined) return { _tag: 'InvalidState', position }
    const otherRead = yield* port.read(otherPosition)
    const otherAccess = readAccess(otherPosition, otherRead)
    if (otherAccess._tag === 'Failed') return otherAccess.failure
    const otherCell = otherAccess.cell

    const otherType = otherAccess.type
    const otherHalf = otherCell.state.half
    const expectedOtherHalf = half === 'lower' ? 'upper' : 'lower'
    if ((otherType !== 'door' && otherType !== 'door_open') || otherHalf !== expectedOtherHalf) {
      return { _tag: 'InvalidState', position: otherPosition }
    }
    const facing = lowerCell.state.facing
    const hinge = lowerCell.state.hinge
    if (facing === undefined || hinge === undefined || facing === 'up' || facing === 'down') {
      return { _tag: 'InvalidState', position }
    }
    if (otherCell.state.facing !== facing || otherCell.state.hinge !== hinge) {
      return { _tag: 'InvalidState', position: otherPosition }
    }

    const doorId = Option.getOrThrow(blockIdOf('door'))
    const open = blockType === 'door_open' || lowerCell.state.open === true
    const nextOpen = doorOpenAfterToggle(open)
    const edits = [lowerCell, otherCell].map((cell): BlockStateEdit => ({
      position: cell === lowerCell ? position : otherPosition,
      block: doorId,
      state: { ...cell.state, open: nextOpen },
    }))
    return yield* writeEdits(port, edits, position)
  })

const placeDoor = (
  port: BlockStateWorldPort,
  position: BlockPosition,
  operation: PlaceDoorOperation,
): Effect.Effect<BlockStateRuleOutcome> =>
  Effect.gen(function* () {
    const upper = Result.getOrUndefined(adjacentBlockPosition(position, 'up'))
    if (upper === undefined) return { _tag: 'InvalidState', position }
    const lowerRead = yield* port.read(position)
    const lowerAccess = readAccess(position, lowerRead)
    if (lowerAccess._tag === 'Failed') return lowerAccess.failure
    const upperRead = yield* port.read(upper)
    const upperAccess = readAccess(upper, upperRead)
    if (upperAccess._tag === 'Failed') return upperAccess.failure
    if (lowerAccess.type !== 'air' || upperAccess.type !== 'air') {
      return { _tag: 'InvalidState', position }
    }
    const door = Option.getOrThrow(blockIdOf('door'))
    return yield* writeEdits(port, [
      {
        position,
        block: door,
        state: doorPlacementState(operation.facing, operation.hinge, 'lower'),
      },
      {
        position: upper,
        block: door,
        state: doorPlacementState(operation.facing, operation.hinge, 'upper'),
      },
    ], position)
  })

/** The foot goes in the requested cell and the head in the cell beyond it. */
const placeBed = (
  port: BlockStateWorldPort,
  foot: BlockPosition,
  { facing }: PlaceBedOperation,
): Effect.Effect<BlockStateRuleOutcome> =>
  Effect.gen(function* () {
    const footAccess = readAccess(foot, yield* port.read(foot))
    if (footAccess._tag === 'Failed') return footAccess.failure
    const head = Result.getOrThrow(adjacentBlockPosition(foot, facing))
    const headAccess = readAccess(head, yield* port.read(head))
    if (headAccess._tag === 'Failed') return headAccess.failure
    for (const { cell } of [footAccess, headAccess]) {
      if (!Result.getOrThrow(capabilityOfBlockId(cell.block, 'replaceable'))) return { _tag: 'InvalidState', position: foot }
    }
    const block = Option.getOrThrow(blockIdOf('bed'))
    return yield* writeEdits(port, [
      { position: foot, block, state: { facing, occupied: false, part: 'foot' } },
      { position: head, block, state: { facing, occupied: false, part: 'head' } },
    ], foot)
  })

const placeStairs = (
  port: BlockStateWorldPort,
  position: BlockPosition,
  operation: PlaceStairsOperation,
): Effect.Effect<BlockStateRuleOutcome> => Effect.gen(function* () {
  const placement = stairPlacementState(operation.facing, operation.hitFace, operation.hitY)
  const block = Option.getOrThrow(blockIdOf(operation.block))
  const defaults = Result.getOrThrow(defaultBlockState(block))

  const snapshot = new Map<string, TypedBlockStateCell>()
  const targetAccess = yield* readFromSnapshot(port, snapshot, position)
  if (targetAccess._tag === 'Failed') return targetAccess.failure
  const targetType = targetAccess.type
  if (targetType !== 'air' && targetType !== 'water') return { _tag: 'InvalidState', position }

  const initialState: BlockStateValues = {
    ...defaults,
    ...placement,
    shape: 'straight',
    waterlogged: targetType === 'water' && targetAccess.cell.state.level === 0,
  }
  snapshot.set(positionKey(position), { cell: { block, state: initialState }, type: operation.block })

  const shape = yield* stairShapeAt(port, snapshot, position, placement)
  if (typeof shape !== 'string') return shape
  const placedState = { ...initialState, shape }
  snapshot.set(positionKey(position), { cell: { block, state: placedState }, type: operation.block })

  const adjacentEdits = yield* adjacentStairShapeEdits(port, snapshot, position)
  if (adjacentEdits._tag === 'Failed') return adjacentEdits.failure
  return yield* writeEdits(port, [{
    position,
    block,
    state: placedState,
  }, ...adjacentEdits.edits], position)
})

const placeRedstoneComponent = (
  port: BlockStateWorldPort,
  position: BlockPosition,
  operation: PlaceRedstoneComponentOperation,
): Effect.Effect<BlockStateRuleOutcome> => Effect.gen(function* () {
  const access = readAccess(position, yield* port.read(position))
  if (access._tag === 'Failed') return access.failure
  if (Result.getOrUndefined(capabilityOfBlockId(access.cell.block, 'replaceable')) !== true) {
    return { _tag: 'InvalidState', position }
  }
  const block = Option.getOrThrow(blockIdOf(operation.block))
  const defaults = Result.getOrThrow(defaultBlockState(block))
  return yield* writeEdits(port, [{ position, block, state: { ...defaults, facing: operation.facing } }], position)
})

const cycleRepeaterDelay = (
  port: BlockStateWorldPort,
  position: BlockPosition,
): Effect.Effect<BlockStateRuleOutcome> => Effect.gen(function* () {
  const access = readAccess(position, yield* port.read(position))
  if (access._tag === 'Failed') return access.failure
  if (access.type !== 'repeater') return { _tag: 'NotApplicable', block: access.type }
  const { delay } = access.cell.state
  if (delay === undefined) return { _tag: 'InvalidState', position }
  return yield* writeEdits(port, [{
    position,
    block: access.cell.block,
    state: { ...access.cell.state, delay: NEXT_REPEATER_DELAY[delay] },
  }], position)
})

const toggleComparatorMode = (
  port: BlockStateWorldPort,
  position: BlockPosition,
): Effect.Effect<BlockStateRuleOutcome> => Effect.gen(function* () {
  const access = readAccess(position, yield* port.read(position))
  if (access._tag === 'Failed') return access.failure
  if (access.type !== 'comparator') return { _tag: 'NotApplicable', block: access.type }
  const { mode } = access.cell.state
  if (mode === undefined) return { _tag: 'InvalidState', position }
  return yield* writeEdits(port, [{
    position,
    block: access.cell.block,
    state: { ...access.cell.state, mode: mode === 'compare' ? 'subtract' : 'compare' },
  }], position)
})

const refreshStairShapes = (
  port: BlockStateWorldPort,
  position: BlockPosition,
): Effect.Effect<BlockStateRuleOutcome> => Effect.gen(function* () {
  const edits = yield* adjacentStairShapeEdits(port, new Map(), position)
  if (edits._tag === 'Failed') return edits.failure
  if (edits.edits.length === 0) return { _tag: 'NoChange', reason: 'unchanged' }
  return yield* writeEdits(port, edits.edits, position)
})

const growCrop = (
  port: BlockStateWorldPort,
  position: BlockPosition,
  speedLevel: CropGrowthSpeedLevel | undefined,
  roll: BlockStateRandomRoll,
): Effect.Effect<BlockStateRuleOutcome> =>
  Effect.gen(function* () {
    const reading = yield* port.read(position)
    const access = readAccess(position, reading)
    if (access._tag === 'Failed') return access.failure
    const cell = access.cell
    const block = access.type
    const isNetherWart = block === 'nether_wart_crop'
    const maximumAge = isNetherWart ? NETHER_WART_MAX_AGE : CROP_MAX_AGE[block]
    if (maximumAge === undefined) return { _tag: 'NotApplicable', block }
    const age = cell.state.age
    if (age === undefined) return { _tag: 'InvalidState', position }
    const transition = isNetherWart
      ? netherWartAgeAfterRandomTick(age, roll)
      : speedLevel === undefined
        ? { _tag: 'InvalidInput' as const }
        : cropAgeAfterRandomTick(age, maximumAge, speedLevel, roll)
    if (transition._tag === 'InvalidInput') {
      return { _tag: 'InvalidInput', reason: !isNetherWart && speedLevel === undefined ? 'cropSpeedLevel' : 'cropAge' }
    }
    if (transition._tag === 'NoChange') return { _tag: 'NoChange', reason: transition.reason }
    return yield* writeEdits(port, [{
      position,
      block: cell.block,
      state: { ...cell.state, age: transition.age },
    }], position)
  })

const applyBoneMeal = (
  port: BlockStateWorldPort,
  position: BlockPosition,
  operation: BoneMealOperation,
): Effect.Effect<BlockStateRuleOutcome> =>
  Effect.gen(function* () {
    const { cropStages, saplingRoll, treeSpaceAvailable } = operation
    const reading = yield* port.read(position)
    const access = readAccess(position, reading)
    if (access._tag === 'Failed') return access.failure
    const cell = access.cell
    const block = access.type

    if (block === 'sapling') {
      const stage = cell.state.stage
      if (stage === undefined) return { _tag: 'InvalidState', position }
      return yield* outcomeForSapling(
        port,
        position,
        cell,
        saplingStageAfterBoneMeal(stage, saplingRoll, treeSpaceAvailable),
        saplingRoll / SAPLING_BONE_MEAL_CHANCE,
      )
    }

    const maximumAge = CROP_MAX_AGE[block]
    if (maximumAge !== undefined) {
      const age = cell.state.age
      if (age === undefined) return { _tag: 'InvalidState', position }
      const transition = cropAgeAfterBoneMeal(age, maximumAge, cropStages)
      if (transition._tag === 'NoChange') return { _tag: 'NoChange', reason: transition.reason }
      if (transition._tag === 'InvalidInput') {
        return { _tag: 'InvalidInput', reason: 'cropAge' }
      }
      return yield* writeEdits(port, [{
        position,
        block: cell.block,
        state: { ...cell.state, age: transition.age },
      }], position)
    }

    if (block === 'grass_block') {
      return yield* growVegetation(port, position, saplingRoll)
    }
    return { _tag: 'NotApplicable', block }
  })

export const applyBlockStateRule = (
  port: BlockStateWorldPort,
  request: BlockStateRuleRequest,
): Effect.Effect<BlockStateRuleOutcome> => {
  const { operation } = request
  if (operation._tag === 'ToggleDoor') return toggleDoor(port, request.position)
  if (operation._tag === 'PlaceDoor') return placeDoor(port, request.position, operation)
  if (operation._tag === 'PlaceBed') return placeBed(port, request.position, operation)
  if (operation._tag === 'PlaceStairs') return placeStairs(port, request.position, operation)
  if (operation._tag === 'RefreshStairShapes') return refreshStairShapes(port, request.position)
  if (operation._tag === 'PlaceRedstoneComponent') return placeRedstoneComponent(port, request.position, operation)
  if (operation._tag === 'CycleRepeaterDelay') return cycleRepeaterDelay(port, request.position)
  if (operation._tag === 'ToggleComparatorMode') return toggleComparatorMode(port, request.position)
  if (operation._tag === 'CropRandomTick') {
    return growCrop(port, request.position, operation.speedLevel, operation.roll)
  }
  if (operation._tag === 'SaplingGrowthAttempt') {
    const { roll, treeSpace } = operation
    if (treeSpace._tag === 'BlockTypeDecodeFailed') return Effect.succeed(treeSpace)
    return Effect.gen(function* () {
      const reading = yield* port.read(request.position)
      const access = readAccess(request.position, reading)
      if (access._tag === 'Failed') return access.failure
      const cell = access.cell
      if (access.type !== 'sapling') return { _tag: 'NotApplicable', block: access.type }
      const stage = cell.state.stage
      if (stage === undefined) return { _tag: 'InvalidState', position: request.position }
      return yield* outcomeForSapling(
        port,
        request.position,
        cell,
        saplingStageAfterGrowthAttempt(stage, roll, treeSpace),
        roll / SAPLING_GROWTH_CHANCE,
      )
    })
  }
  return applyBoneMeal(port, request.position, operation)
}
