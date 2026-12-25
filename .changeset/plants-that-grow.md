---
'@nerima-games/mx-gameplay': minor
---

Let plants grow, and let bone meal work on saplings and grass.

- A sapling grows into an oak, by itself or with bone meal.
- Bone meal on a grass block brings up grass and flowers. When bone meal changes nothing, the result is the new `noGrowth` outcome and the item is kept.
- Sugar cane and cactus grow to three blocks, and mushrooms spread in the dark.
- Crops on farmland with water within four blocks grow 13/7 times as fast. Other crops keep their speed.
- `BlockStateEdit.state` is now optional. It is absent for blocks that have no state, such as flowers and mushrooms.
