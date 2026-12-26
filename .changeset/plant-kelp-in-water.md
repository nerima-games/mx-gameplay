---
'@nerima-games/mx-gameplay': minor
---

Kelp and seagrass can only be placed in a water source, as in vanilla. Placing them on land or in flowing water is refused and keeps the item.

`PlaceOutcome` gains `NotInWaterSource`. `planPlaceBlock` can now fail with `BlockStateCodecFailure`, and `BlockPlacementCommandOutcome`'s `WorldDataFailed` can carry it as its reason.
