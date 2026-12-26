---
'@nerima-games/mx-gameplay': minor
---

Target all mob bodies using their Java Edition dimensions for melee and bow hits, including when the eye is inside the body. Terrain checks stop at the near face. Correct the default bow direction on the north-south axis.

Use half-sized attack hitboxes for growing animals and preserve their state in autopilot observations.
Export `entityHitboxDimensionsOf` from the package root for consumers that resolve projectile hits.

`ShotCandidate` now requires `kind` to select body dimensions. The unused `BOW_TARGET_CENTER_Y_OFFSET` export is removed.
