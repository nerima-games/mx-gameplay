---
'@nerima-games/mx-gameplay': minor
---

`requestFoodUse` now requires the inventory slot being eaten from as its fifth argument, `{ _tag: 'Inventory', slotIndex }`. Eating takes the item from that slot; before, it took it from the last slot holding the same item. A slot that no longer holds the item gives `missingItem` and changes nothing. `requestPotatoFoodUse` is unchanged.
