---
"@nerima-games/mx-gameplay": minor
---

Bump mc-kernel to 0.18.0, whose `hardness` is the vanilla Java Edition destroy time. Mining durations now follow `ceil(hardness * divisor / speed) / 20` with vanilla values, so bare-hand stone takes 7.5 s instead of 125 s, and a chest is mined faster with an axe because the kernel now gives it the axe category. Tests derive their expected tick counts from the registry hardness.
