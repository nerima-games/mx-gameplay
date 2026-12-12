import { PROGRESSION_GOALS, type ProgressionResults } from './progression.js'

export type ProgressionStatusMetadata = Readonly<{
  runId: number
  commit: string
  version: string
  startedAt: string
  finishedAt: string
  evidencePath: string
}>

export type ProgressionStatus = Readonly<{
  schema: 'status/v1'
  repo: string
  workflow: string
  runId: number
  runUrl: string
  commit: string
  version: string
  startedAt: string
  finishedAt: string
  environment: Readonly<{ tier: 'T0'; browser: string }>
  stateChangingQaCommands: number
  checks: ReadonlyArray<Readonly<{
    id: string
    title: string
    group: 'progression'
    owner: string
    verdict: 'pass' | 'fail' | 'unmeasurable'
    reason: string
    evidence: ReadonlyArray<Readonly<{ kind: 'json'; path: string; caption: string }>>
    testRef: Readonly<{ file: string }>
    measuredAt: string
  }>>
}>

export const progressionStatus = (results: ProgressionResults, metadata: ProgressionStatusMetadata): ProgressionStatus => ({
  schema: 'status/v1' as const,
  repo: 'nerima-games/mx-gameplay',
  workflow: 'progression',
  runId: metadata.runId,
  runUrl: `https://github.com/nerima-games/mx-gameplay/actions/runs/${metadata.runId}`,
  commit: metadata.commit,
  version: metadata.version,
  startedAt: metadata.startedAt,
  finishedAt: metadata.finishedAt,
  environment: { tier: 'T0' as const, browser: 'headless' },
  stateChangingQaCommands: 0,
  checks: PROGRESSION_GOALS.map((goal) => ({
    id: `progression/${goal}`,
    title: goal,
    group: 'progression' as const,
    owner: 'mx-gameplay',
    verdict: results[goal].verdict,
    reason: `${results[goal].reason}; manual measurement; link points to CI for the measured commit`,
    evidence: [{ kind: 'json' as const, path: metadata.evidencePath, caption: 'Manual measurement; link points to CI for the measured commit' }],
    testRef: { file: 'test/progression.test.ts' },
    measuredAt: metadata.finishedAt,
  })),
})
