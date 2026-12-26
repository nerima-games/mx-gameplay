const { RULES_FROM, NIGHT_HUNT, GR3E_HEAD } = (globalThis as Readonly<{ process?: Readonly<{ env: Readonly<Record<string, string | undefined>> }> }>).process?.env ?? {}

/** Probe only: whether a rule under trial holds at this tick, so that a run is the same as before it up to RULES_FROM. */
export const inForce = (tick: number): boolean => tick >= Number(RULES_FROM || 0)

/** Probe only: hunt above ground in a night that never ends, healed all the while, to count what is met. */
export const nightHunt: boolean = NIGHT_HUNT === '1'

/** Probe only: look for a wall to hide in at the height of the head alone. */
export const headOnly: boolean = GR3E_HEAD === '1'
