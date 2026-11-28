---
"@nerima-games/mx-gameplay": minor
---

Give every dropped item that the gameplay stages spawn a 10-tick pickup delay, and merge nearby identical dropped items.

Block and crop overflow, mob loot (melee, TNT, explosions, fire, projectiles, Thorns) and player death drops now carry `eligibleFromFrame = tick + 10`; overflow drops used a one-tick delay and mob loot had none. Items thrown with the drop request keep their 40-tick delay.

At the end of each entities tick, stationary dropped items of the same item, dimension, durability, custom name, item components and enchantments within 0.75 blocks merge into the earlier stack, up to the stack limit. The merged stack keeps the earlier item's id, moves to the count-weighted position and takes the later pickup delay; any excess stays as its own item. Items that are moving never merge; a thrown item that has landed keeps a `velocity` field, and counts as at rest when every velocity component is within 1e-6 per axis (drag shrinks it for over a thousand ticks before it reaches exactly 0); the merge target keeps its own near-zero velocity. Thrown items carry item components that mob and block drops lack, so they only merge with other thrown stacks. Dropped items now store the `dimension` they spawned in (`DroppedItemSpawn` gains an optional `dimension`, which only owner records use), and records without a dimension, such as saves from before this change, never merge, so identical drops at the same coordinates in different dimensions stay separate. Pickup requests of the same tick are settled before merging. The public API surface and the roster-based `spawnDroppedItem` helpers are unchanged.

The pickup tick counter restarts with each session, so `droppedItemOwnerRegistration`, `droppedItemPickupOwnerRegistrations` and `gameplayOwnerRegistrations` now discard `eligibleFromFrame` from every dropped item in the initial state they receive. Saved drops can be picked up from the first tick of the new session instead of waiting for the counter to catch up. The save format and schemas are unchanged.
