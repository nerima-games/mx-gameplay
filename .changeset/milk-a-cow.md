---
'@nerima-games/mx-gameplay': minor
---

Milk an adult cow with the new `MilkAnimal` action of `requestAnimalItemUse`: it turns one `bucket` in the held slot into a `milk_bucket`, or answers `InventoryFull` and changes nothing. Drinking a `milk_bucket` through `EatFood` works at full hunger, removes every status effect and returns the `bucket`. The `consume` outcome of `resolveFoodUse` gains `clearsEffects`.
