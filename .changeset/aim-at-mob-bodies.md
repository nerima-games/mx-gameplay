---
'@nerima-games/mx-gameplay': patch
---

Target mob bodies for melee and bow hits, including when the eye is inside the body. Terrain checks stop at the near face. Correct the default bow direction on the north-south axis.

`ShotCandidate` now requires `kind` to select body dimensions. The unused `BOW_TARGET_CENTER_Y_OFFSET` export is removed.
