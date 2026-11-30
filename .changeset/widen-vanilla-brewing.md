---
"@nerima-games/mx-gameplay": minor
---

Widen the brewing union types to cover every vanilla brewing recipe in `@nerima-games/mc-kernel`: `BREWING_INGREDIENTS` gains `glistering_melon_slice`, `glowstone_dust`, and `redstone_dust`, and `POTION_TYPES` gains `speed_ii`, `speed_long`, `healing`, and `healing_ii`. The four new potions can be brewed and bottled. The interactions stage's drink path rejects them with `PotionDrinkNotDrinkable` until mc-sim's `potionEffectFor` defines them. The widening is non-breaking.
