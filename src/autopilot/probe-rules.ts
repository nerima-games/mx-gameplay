/** Measurement only: the rules under trial, which take over from the tick given in `RULES_FROM`. */
const asked = process.env['RULES_FROM'] ?? ''
export const rules: { on: boolean; readonly from: number } = { on: false, from: asked === '' ? Number.POSITIVE_INFINITY : Number(asked) }

/** What is thrown out of a tick to stop the action it belongs to. */
export class Halted {
  readonly tick: number
  constructor(tick: number) { this.tick = tick }
}

/** Whether the action under way is to be stopped for a danger it was not begun in sight of. */
export const guard = { active: false, known: false, pending: false }
