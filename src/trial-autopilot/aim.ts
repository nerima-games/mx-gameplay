import { PositionAxis, position } from '@nerima-games/mc-kernel'
import { entityHitboxDimensionsOf } from '../domain/entities/entity-dimensions.js'
import { EYE_LEVEL_OFFSET } from '../domain/in-memory-player.js'
import { shotTargetWithCandidate } from '../domain/interactions/bow-shot.js'
import { DEFAULT_MELEE_REACH } from '../domain/interactions/melee-attack.js'
import type { AutopilotObservation } from './observation.js'

type Mob = AutopilotObservation['entities'][number]

/** Which of the mobs given a blow aimed at this one lands on: a nearer one in the line of the blow takes it. */
export const struckBy = ({ feetPosition: feet }: AutopilotObservation['pose'], mobs: ReadonlyArray<Mob>, mob: Mob): Mob | undefined => shotTargetWithCandidate(
  mobs.map((entity) => ({ ...entity, feetPosition: entity.position })),
  position(feet.x, PositionAxis(feet.y + EYE_LEVEL_OFFSET), feet.z),
  { x: mob.position.x - feet.x, y: mob.position.y + entityHitboxDimensionsOf(mob.kind, mob.behaviour).height / 2 - feet.y - EYE_LEVEL_OFFSET, z: mob.position.z - feet.z },
  DEFAULT_MELEE_REACH,
)?.candidate
