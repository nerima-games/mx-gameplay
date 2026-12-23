---
'@nerima-games/mx-gameplay': minor
---

`requestPotatoFoodUse` and the `EatPotato` item use request and result are removed. This is a breaking change with no known caller; use `requestFoodUse(state, requestId, 'potato', vitals, slot)`.
