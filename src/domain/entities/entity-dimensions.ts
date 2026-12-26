import type { EntityKind, MobPathProfile } from '@nerima-games/mc-sim'
import { BlockLength } from '@nerima-games/mc-physics'
import { ENTITY_TYPES } from '@nerima-games/mc-kernel'

type EntityBodyDimensions = Pick<MobPathProfile, 'width' | 'height'>
type EntityEyeDimensions = EntityBodyDimensions & Readonly<{ eyeHeight: BlockLength }>
export const PLAYER_DIMENSIONS: EntityEyeDimensions = {
  width: BlockLength(0.6), height: BlockLength(1.8), eyeHeight: BlockLength(1.62),
}
export const ENDERMAN_DIMENSIONS: EntityEyeDimensions = {
  width: BlockLength(0.6), height: BlockLength(2.9), eyeHeight: BlockLength(2.55),
}

export const entityDimensionsOf = (kind: EntityKind): EntityBodyDimensions => {
  if (kind === 'spider') return { width: BlockLength(1.4), height: BlockLength(0.9) }
  if (kind === 'squid') return { width: BlockLength(0.8), height: BlockLength(0.8) }
  if (kind === 'bat') return { width: BlockLength(0.5), height: BlockLength(0.9) }
  if (kind === 'bee') return { width: BlockLength(0.7), height: BlockLength(0.6) }
  if (kind === 'ghast') return { width: BlockLength(4), height: BlockLength(4) }
  if (kind === 'shulker') return { width: BlockLength(1), height: BlockLength(1) }
  if (kind === 'chicken') return { width: BlockLength(0.4), height: BlockLength(0.7) }
  if (kind === 'cow' || kind === 'sheep') return { width: BlockLength(0.9), height: BlockLength(1.4) }
  if (kind === 'pig') return { width: BlockLength(0.9), height: BlockLength(0.9) }
  if (kind === 'enderman') return ENDERMAN_DIMENSIONS
  return PLAYER_DIMENSIONS
}

export const entityMovementDimensionsOf = (kind: EntityKind): EntityBodyDimensions => {
  const dimensions = entityDimensionsOf(kind)
  return kind === 'zombie' || kind === 'zombie_villager' || kind === 'drowned' || kind === 'witch' || kind === 'skeleton' || kind === 'zombified_piglin'
    ? { ...dimensions, height: BlockLength(1.95) }
    : dimensions
}

type UntilProjectile<T extends readonly string[], Acc extends string = never> = T extends readonly [infer Head extends string, ...infer Tail extends readonly string[]]
  ? Head extends 'arrow' ? Acc : UntilProjectile<Tail, Acc | Head>
  : Acc
type MobKind = UntilProjectile<typeof ENTITY_TYPES extends readonly ['player', ...infer Rest extends readonly string[]] ? Rest : never>

// Java Edition 1.21.4: https://github.com/PrismarineJS/minecraft-data/blob/master/data/pc/1.21.4/entities.json
const MOB_HITBOXES = {
  allay: [0.35, 0.6], armadillo: [0.7, 0.65], axolotl: [0.75, 0.42], bat: [0.5, 0.9],
  camel: [1.7, 2.375], cat: [0.6, 0.7], chicken: [0.4, 0.7], cod: [0.5, 0.3],
  cow: [0.9, 1.4], dolphin: [0.9, 0.6], donkey: [1.3964844, 1.5], fox: [0.6, 0.7],
  frog: [0.5, 0.5], glow_squid: [0.8, 0.8], horse: [1.3964844, 1.6], mooshroom: [0.9, 1.4],
  mule: [1.3964844, 1.6], ocelot: [0.6, 0.7], parrot: [0.5, 0.9], pig: [0.9, 0.9],
  pufferfish: [0.7, 0.7], rabbit: [0.4, 0.5], salmon: [0.7, 0.4], sheep: [0.9, 1.3],
  skeleton_horse: [1.3964844, 1.6], sniffer: [1.9, 1.75], squid: [0.8, 0.8], strider: [0.9, 1.7],
  tadpole: [0.4, 0.3], tropical_fish: [0.5, 0.4], turtle: [1.2, 0.4], villager: [0.6, 1.95],
  wandering_trader: [0.6, 1.95], zombie_horse: [1.3964844, 1.6], bee: [0.7, 0.6], cave_spider: [0.7, 0.5],
  enderman: [0.6, 2.9], goat: [0.9, 1.3], iron_golem: [1.4, 2.7], llama: [0.9, 1.87],
  trader_llama: [0.9, 1.87], panda: [1.3, 1.25], piglin: [0.6, 1.95], polar_bear: [1.4, 1.4],
  snow_golem: [0.7, 1.9], spider: [1.4, 0.9], wolf: [0.6, 0.85], zombified_piglin: [0.6, 1.95],
  blaze: [0.6, 1.8], bogged: [0.6, 1.99], breeze: [0.6, 1.77], creeper: [0.6, 1.7],
  drowned: [0.6, 1.95], elder_guardian: [1.9975, 1.9975], endermite: [0.4, 0.3], evoker: [0.6, 1.95],
  ghast: [4, 4], giant: [3.6, 12], guardian: [0.85, 0.85], hoglin: [1.3964844, 1.4],
  husk: [0.6, 1.95], magma_cube: [0.52, 0.52], phantom: [0.9, 0.5], piglin_brute: [0.6, 1.95],
  pillager: [0.6, 1.95], ravager: [1.95, 2.2], shulker: [1, 1], silverfish: [0.4, 0.3],
  skeleton: [0.6, 1.99], slime: [0.52, 0.52], stray: [0.6, 1.99], vex: [0.4, 0.8],
  vindicator: [0.6, 1.95], warden: [0.9, 2.9], witch: [0.6, 1.95], wither_skeleton: [0.7, 2.4],
  zoglin: [1.3964844, 1.4], zombie: [0.6, 1.95], zombie_villager: [0.6, 1.95],
  ender_dragon: [16, 8], wither: [0.9, 3.5],
} as const satisfies Record<MobKind, readonly [number, number]>

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null

export const entityHitboxDimensionsOf = (kind: EntityKind, behaviour?: unknown): EntityBodyDimensions => {
  if (!Object.hasOwn(MOB_HITBOXES, kind)) return entityDimensionsOf(kind)
  const [width, height] = MOB_HITBOXES[kind as MobKind]
  const body = isRecord(behaviour) && behaviour['_tag'] === 'HostileMob' ? behaviour['behaviour'] : behaviour
  const animal = isRecord(body) && body['_tag'] === 'EcosystemMob' ? body['animal'] : undefined
  const scale = isRecord(animal) && typeof animal['growthTicks'] === 'number' && animal['growthTicks'] > 0 ? 0.5 : 1
  return { width: BlockLength(width * scale), height: BlockLength(height * scale) }
}
