---
'@nerima-games/mx-gameplay': patch
---

`makeHeadlessRuntime` now passes `sneak` on to walking: a sneaking player goes at a slower pace and stops at the edge of what it stands on instead of falling. Before, `sneak` only made it sink in water. The progression bot uses this to lean out and lay the floor beside its own.
