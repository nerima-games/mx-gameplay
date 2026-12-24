---
'@nerima-games/mx-gameplay': patch
---

Mobs no longer freeze when a path search fails: they keep falling, wander goals follow the terrain height, walkers that already have a path keep moving once the per-tick search budget is spent, the search budget is 1,024 nodes, and mobs spawn in the middle of a block column so that physics cannot push them into a neighbouring block.
