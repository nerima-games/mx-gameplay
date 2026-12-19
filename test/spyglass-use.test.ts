import { describe, expect, it } from '@effect/vitest'
import { Effect } from 'effect'
import {
  advanceSpyglassUse,
  initialSpyglassUse,
  type SpyglassUseEvent,
} from '../src/domain/interactions/spyglass-use'

const press: SpyglassUseEvent = { kind: 'press', holdingSpyglass: true }

describe('spyglass use', () => {
  it.effect('starts on press and stops on release, including repeated events', () =>
    Effect.sync(() => {
      const first = advanceSpyglassUse(initialSpyglassUse(), press)
      const repeated = advanceSpyglassUse(first, press)
      const released = advanceSpyglassUse(repeated, { kind: 'release' })
      expect(first.active).toBe(true)
      expect(repeated.active).toBe(true)
      expect(released.active).toBe(false)
      expect(advanceSpyglassUse(released, { kind: 'release' }).active).toBe(false)
      expect(advanceSpyglassUse(released, press).active).toBe(true)
    }),
  )

  it.effect('does not start without a spyglass', () =>
    Effect.sync(() => {
      expect(advanceSpyglassUse(initialSpyglassUse(), {
        kind: 'press',
        holdingSpyglass: false,
      }).active).toBe(false)
    }),
  )

  it.effect('stops on item change, death, focus loss, or world end', () =>
    Effect.sync(() => {
      const active = advanceSpyglassUse(initialSpyglassUse(), press)
      for (const kind of ['change-item', 'death', 'focus-loss', 'world-end'] as const) {
        expect(advanceSpyglassUse(active, { kind }).active).toBe(false)
      }
    }),
  )

  it.effect('starts inactive after restoration', () =>
    Effect.sync(() => {
      expect(advanceSpyglassUse(initialSpyglassUse(), press).active).toBe(true)
      expect(initialSpyglassUse().active).toBe(false)
    }),
  )
})
