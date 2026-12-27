import { NonNegativeTickCount, PositionAxis, StackCount, blockTypeOfId, position } from '@nerima-games/mc-kernel'
import { craftGrid } from '@nerima-games/mc-sim'
import { END_PORTAL_FRAME_OFFSETS } from '@nerima-games/mc-worldgen'
import { Result } from 'effect'
import { GoalStageId } from '../../domain/goal-catalog.js'
import type { AutopilotDecision, AutopilotMemory } from '../decide.js'
import type { AutopilotObservation } from '../observation.js'
import { betterWeapon } from './a.js'
import { decideGroupC } from './c.js'

const eyeOfEnder = Result.getOrThrow(craftGrid(2, 1, ['ender_pearl', 'blaze_powder']))
export const ENDER_EYE_GOAL: StackCount = StackCount(13)
const STRONGHOLD_STEP = 24
const RING_WALK_RADIUS = 4
const RING_WALK_STEP_RADIANS = Math.PI / 4
/** How far from the throw point the bot walks along the bearing before giving up. */
export const STRONGHOLD_SEARCH_LIMIT: PositionAxis = PositionAxis(1152)

type Block = AutopilotObservation['blocks'][number]
type Center = Readonly<{ x: number; y: number; z: number }>
const counterKey = (x: number, z: number) => `${x},${z}`

const ringCenter = (frames: ReadonlyArray<Block>, blocks: ReadonlyArray<Block>, feet: AutopilotObservation['pose']['feetPosition'], end: AutopilotMemory['end']): Center => {
  const playersCellX = Math.floor(feet.x)
  const playersCellZ = Math.floor(feet.z)
  const present = new Map(blocks.map((block) => [`${block.position.x},${block.position.y},${block.position.z}`, Result.getOrUndefined(blockTypeOfId(block.block))]))
  const candidates = new Map<string, Center & { readonly hits: number }>()
  for (const frame of frames) for (const offset of END_PORTAL_FRAME_OFFSETS) {
    const x = frame.position.x - offset.dx
    const z = frame.position.z - offset.dz
    const key = counterKey(x, z)
    const existing = candidates.get(key)
    if (existing === undefined) candidates.set(key, { x, y: frame.position.y, z, hits: 1 })
    else candidates.set(key, { ...existing, hits: existing.hits + 1 })
  }
  const valid = [...candidates.values()].filter((candidate) => {
    if (END_PORTAL_FRAME_OFFSETS.some((offset) => candidate.x + offset.dx === playersCellX && candidate.z + offset.dz === playersCellZ)) return false
    return END_PORTAL_FRAME_OFFSETS.every((offset) => {
      const type = present.get(`${candidate.x + offset.dx},${candidate.y},${candidate.z + offset.dz}`)
      return type === undefined || type === 'end_portal_frame' || type === 'end_portal_frame_filled'
    })
  })
  const bearing = end?.bearing
  const origin = end?.origin
  const lineOffset = (candidate: Center) => bearing === undefined || origin === undefined ? 0 : Math.abs((candidate.x - origin.x) * bearing.z - (candidate.z - origin.z) * bearing.x)
  const outside = (candidate: Center) => Math.abs(feet.x - (candidate.x + 0.5)) > 2.5 || Math.abs(feet.z - (candidate.z + 0.5)) > 2.5
  const score = (candidate: Center & { readonly hits: number }) => candidate.hits * 1024 - lineOffset(candidate) * 4 + (outside(candidate) ? 1 : 0)
  const best = valid.reduce((chosen, candidate) => score(candidate) > score(chosen) ? candidate : chosen)
  return { x: best.x, y: best.y, z: best.z }
}

/** Group d: the stronghold search, the End portal and the way to the End. */
export const decideGroupD = (memory: AutopilotMemory, observation: AutopilotObservation, searchLimit: PositionAxis = STRONGHOLD_SEARCH_LIMIT): AutopilotDecision => {
  const feet = observation.pose.feetPosition
  const slots = observation.storage.inventory.slots
  const count = (item: string) => slots.reduce((sum, slot) => sum + (slot?.item === item ? slot.count : 0), 0)
  const selected = memory.selected?._tag === 'Inventory' ? slots[memory.selected.slotIndex]?.item : undefined
  const action = (intent: Extract<AutopilotDecision, { readonly _tag: 'Continue' }>['intent']): AutopilotDecision => ({ _tag: 'Continue', memory, intent })
  const hold = (item: string): AutopilotDecision | undefined => selected === item ? undefined : action({ _tag: 'Select', location: { _tag: 'Inventory', slotIndex: slots.findIndex((slot) => slot?.item === item) } })
  const finished = (): AutopilotDecision => ({ _tag: 'Finished', memory })
  const decideWithLimit = (nextMemory: AutopilotMemory, nextObservation: AutopilotObservation): AutopilotDecision => decideGroupD(nextMemory, nextObservation, searchLimit)
  const prerequisite = (target: string, decide: (nextMemory: AutopilotMemory, nextObservation: AutopilotObservation) => AutopilotDecision = decideWithLimit): AutopilotDecision => {
    const result = decide({ ...memory, objective: { ...memory.objective, end: GoalStageId(target) } }, observation)
    return { ...result, memory: { ...result.memory, objective: memory.objective } }
  }
  const type = (block: Block) => Result.getOrUndefined(blockTypeOfId(block.block))
  const isFrame = (name: string | undefined) => name === 'end_portal_frame' || name === 'end_portal_frame_filled'
  const distance = (block: Block) => Math.hypot(block.position.x + 0.5 - feet.x, block.position.y + 0.5 - feet.y, block.position.z + 0.5 - feet.z)
  const nearest = (name: string) => observation.blocks.filter((block) => type(block) === name).sort((a, b) => distance(a) - distance(b))[0]
  const walkTo = (x: number, y: number, z: number): AutopilotDecision => action({ _tag: 'Walk', destination: position(PositionAxis(x), PositionAxis(y), PositionAxis(z)) })
  const end = memory.objective.end

  if (end === 'return-portal') {
    if (feet.dimension === 'overworld' && memory.end?.dragonDefeated === true) return finished()
    if (memory.end?.dragonDefeated !== true) {
      const result = prerequisite('defeat-dragon')
      return result._tag === 'Finished' ? { _tag: 'Continue', memory: result.memory, intent: { _tag: 'Wait', ticks: NonNegativeTickCount(1) } } : result
    }
    const portal = nearest('end_portal')
    return portal === undefined ? prerequisite('defeat-dragon') : action({ _tag: 'UseBlock', target: portal.position })
  }
  if (end === 'defeat-dragon') {
    if (feet.dimension !== 'end') return prerequisite('enter-end')
    if (nearest('end_portal') !== undefined) return { _tag: 'Finished', memory: { ...memory, end: { ...memory.end, dragonDefeated: true } } }
    const dragon = observation.entities.find((entity) => entity.kind === 'ender_dragon')
    if (dragon !== undefined) {
      const weapon = betterWeapon(memory, observation)
      return weapon === undefined ? action({ _tag: 'Attack', target: dragon.id }) : action({ _tag: 'Select', location: weapon })
    }
    return Math.hypot(feet.x, feet.z) > 0.35 ? walkTo(0, feet.y, 0) : action({ _tag: 'Wait', ticks: NonNegativeTickCount(20) })
  }

  if ((end === 'throw-eye' || end === 'stronghold' || end === 'insert-eye' || end === 'enter-end') && feet.dimension === 'nether') {
    const returned = prerequisite('ender-eyes')
    return returned._tag === 'Finished' ? { _tag: 'GaveUp', memory, reason: 'NoVisibleMob' } : returned
  }

  if (end === 'enter-end') {
    if (feet.dimension === 'end') return finished()
    const portal = nearest('end_portal')
    return portal === undefined ? prerequisite('insert-eye') : action({ _tag: 'UseBlock', target: portal.position })
  }
  if (end === 'insert-eye') {
    if (nearest('end_portal') !== undefined) return finished()
    const frames = observation.blocks.filter((block) => isFrame(type(block)))
    const empty = frames.filter((block) => type(block) === 'end_portal_frame').sort((a, b) => distance(a) - distance(b))[0]
    if (empty !== undefined) return count('eye_of_ender') === 0 ? prerequisite('ender-eyes') : (hold('eye_of_ender') ?? action({ _tag: 'UseBlock', target: empty.position }))
    if (frames.length === 0) return prerequisite('stronghold')
    const center = ringCenter(frames, observation.blocks, feet, memory.end)
    const bearingFromCenter = Math.atan2(feet.z - (center.z + 0.5), feet.x - (center.x + 0.5))
    // Stop on exact multiples of the step: the side points see the middle frames, and only the diagonals see past the frames into the portal.
    const angle = (Math.round(bearingFromCenter / RING_WALK_STEP_RADIANS) + 1) * RING_WALK_STEP_RADIANS
    return walkTo(center.x + 0.5 + Math.cos(angle) * RING_WALK_RADIUS, feet.y, center.z + 0.5 + Math.sin(angle) * RING_WALK_RADIUS)
  }
  if (end === 'stronghold') {
    if (observation.blocks.some((block) => isFrame(type(block)))) return finished()
    const bearing = memory.end?.bearing
    if (bearing === undefined) return prerequisite('throw-eye')
    const origin = memory.end?.origin ?? { x: feet.x, z: feet.z }
    if (Math.hypot(feet.x - origin.x, feet.z - origin.z) >= searchLimit) return { _tag: 'GaveUp', memory, reason: 'NoVisibleStronghold' }
    const along = (feet.x - origin.x) * bearing.x + (feet.z - origin.z) * bearing.z
    const next = along + STRONGHOLD_STEP
    const nextMemory: AutopilotMemory = memory.end?.origin === undefined ? { ...memory, end: { ...memory.end, origin } } : memory
    return { _tag: 'Continue', memory: nextMemory, intent: { _tag: 'Walk', destination: position(PositionAxis(origin.x + bearing.x * next), PositionAxis(feet.y), PositionAxis(origin.z + bearing.z * next)) } }
  }
  if (end === 'throw-eye') {
    if (memory.end?.bearing !== undefined) return finished()
    // The eye flies from where it was thrown, and is still so near that sliding on since would turn its bearing.
    const origin = memory.end?.origin ?? { x: feet.x, z: feet.z }
    const eye = observation.entities
      .filter((entity) => entity.kind === 'eye_of_ender')
      .map((entity) => ({ x: entity.position.x - origin.x, z: entity.position.z - origin.z }))
      .filter(({ x, z }) => Math.hypot(x, z) > 0)
      .sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z))[0]
    if (eye !== undefined) {
      const length = Math.hypot(eye.x, eye.z)
      const updated: AutopilotMemory = { ...memory, end: { ...memory.end, bearing: { x: PositionAxis(eye.x / length), z: PositionAxis(eye.z / length) }, origin } }
      return { _tag: 'Continue', memory: updated, intent: { _tag: 'Wait', ticks: NonNegativeTickCount(1) } }
    }
    if (count('eye_of_ender') < ENDER_EYE_GOAL) return prerequisite('ender-eyes')
    return hold('eye_of_ender') ?? { _tag: 'Continue', memory: { ...memory, end: { ...memory.end, origin: { x: feet.x, z: feet.z } } }, intent: { _tag: 'UseItem' } }
  }
  if (end === 'ender-eyes') {
    if (feet.dimension === 'nether') {
      if (count('eye_of_ender') < ENDER_EYE_GOAL && count('blaze_powder') === 0) return prerequisite('blaze-powder', decideGroupC)
      const portal = nearest('nether_portal')
      if (portal !== undefined) {
        if (observation.blocks.some((block) => type(block) === 'nether_portal' && block.position.x === Math.floor(feet.x) && block.position.z === Math.floor(feet.z) && (block.position.y === Math.floor(feet.y) || block.position.y === Math.floor(feet.y) + 1))) return action({ _tag: 'Wait', ticks: NonNegativeTickCount(20) })
        const lowest = Math.min(...observation.blocks.filter((block) => type(block) === 'nether_portal' && block.position.x === portal.position.x && block.position.z === portal.position.z).map((block) => block.position.y))
        return walkTo(portal.position.x + 0.5, lowest, portal.position.z + 0.5)
      }
    }
    if (count('eye_of_ender') >= ENDER_EYE_GOAL) return finished()
    if (count('ender_pearl') === 0) return prerequisite('ender-pearls', decideGroupC)
    if (count('blaze_powder') === 0) return prerequisite('blaze-powder', decideGroupC)
    return action({ _tag: 'Craft', grid: eyeOfEnder })
  }
  return { _tag: 'GaveUp', memory, reason: 'UnsupportedObjective' }
}
