export type SpyglassUseState = Readonly<{ active: boolean }>

export type SpyglassUseEvent =
  | Readonly<{ kind: 'press'; holdingSpyglass: boolean }>
  | Readonly<{ kind: 'release' | 'change-item' | 'death' | 'focus-loss' | 'world-end' }>

export const initialSpyglassUse = (): SpyglassUseState => ({ active: false })

export const advanceSpyglassUse = (
  _current: SpyglassUseState,
  event: SpyglassUseEvent,
): SpyglassUseState => ({
  active: event.kind === 'press' && event.holdingSpyglass,
})
