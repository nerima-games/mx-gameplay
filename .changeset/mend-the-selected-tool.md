---
'@nerima-games/mx-gameplay': patch
---

Mending now repairs the tool in `selectedHotbarSlot` instead of always repairing inventory slot 0. While `selectedHotbarSlot` is `undefined`, no main-hand item is mended.
