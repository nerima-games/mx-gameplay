const { RULES_FROM } = (globalThis as Readonly<{ process?: Readonly<{ env: Readonly<Record<string, string | undefined>> }> }>).process?.env ?? {}

/** Probe only: whether a rule under trial holds at this tick, so that a run is the same as before it up to RULES_FROM. */
export const inForce = (tick: number): boolean => tick >= Number(RULES_FROM || 0)
