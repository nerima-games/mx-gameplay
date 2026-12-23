---
'@nerima-games/mx-gameplay': minor
---

Add seed-generic planting, return food containers, and add the void damage rule. Existing exports are unchanged.

- `requestCropPlanting` and `requestTargetedCropPlanting` plant wheat seeds, potatoes and nether wart. The targeted request returns none and enqueues nothing when the held item cannot be planted there. Results use the `PlantCrop` action.
- Eating a stew, soup or honey bottle returns the bowl or glass bottle. It goes to the inventory, or drops at the player's feet when the inventory is full.
- `resolveVoidDamage` deals 4 `void` damage below y -64, at most once per 0.5 s, to game modes that take damage.
