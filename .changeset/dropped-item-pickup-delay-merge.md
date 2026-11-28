---
"@nerima-games/mx-gameplay": minor
---

Give every dropped item that the gameplay stages spawn a 10-tick pickup delay, and merge nearby identical dropped items.

Block and crop overflow, mob loot (melee, TNT, explosions, fire, projectiles, Thorns) and player death drops now carry `eligibleFromFrame = tick + 10`; overflow drops used a one-tick delay and mob loot had none. Items thrown with the drop request keep their 40-tick delay.

At the end of each entities tick, stationary dropped items of the same item, dimension, durability, custom name, item components and enchantments within 0.75 blocks merge into the earlier stack, up to the stack limit. The merged stack keeps the earlier item's id, moves to the count-weighted position and takes the later pickup delay; any excess stays as its own item. Moving (thrown) items never merge. Pickup requests of the same tick are settled before merging. The public API surface and the roster-based `spawnDroppedItem` helpers are unchanged.
