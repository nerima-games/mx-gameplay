import { Brand } from 'effect'

/** The least simulation time between two hits of one damage source, in seconds. */
export type DamageCadenceSecs = number & Brand.Brand<'DamageCadenceSecs'>
export const DamageCadenceSecs: Brand.Constructor<DamageCadenceSecs> = Brand.nominal<DamageCadenceSecs>()

/**
 * Whether a repeated hit is still too soon.
 *
 * No previous hit, or a clock that went back before it, starts a new cycle.
 * Both times must come from the same clock.
 */
export const withinDamageCadence = <ElapsedSecs extends number>(
  lastDamageElapsedSecs: ElapsedSecs | undefined,
  simulationElapsedSecs: ElapsedSecs,
  cadenceSecs: DamageCadenceSecs,
): boolean =>
  lastDamageElapsedSecs !== undefined &&
  simulationElapsedSecs >= lastDamageElapsedSecs &&
  simulationElapsedSecs - lastDamageElapsedSecs < cadenceSecs
