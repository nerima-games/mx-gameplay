---
'@nerima-games/mx-gameplay': minor
---

An empty bucket now takes water and lava sources only. Flowing and falling cells carry their kernel `level`, and whether a flow stays is read from the world, so collecting a source drains its flows even after a reload. Flows saved by earlier versions hold `level` 0 and behave as sources.

Breaking: `useBucket` now takes `(coordinator, store, fluidFrontier, request)`, and the four-argument legacy form and the `CommitContextMissing` bucket outcome are removed. `FluidWorkItem` holds only `key`, `kind` and `deferred`; `FluidCell`, `FluidProbe` and the `transitionFluidCell` input describe cells by `level`. The frontier keeps one entry per position and fluid. New: `isBucketCollectTarget`.
