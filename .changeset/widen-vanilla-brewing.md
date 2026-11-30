---
"@nerima-games/mx-gameplay": minor
---

Widen the brewing union types and the bottle and drink paths to cover every vanilla brewing recipe in `@nerima-games/mc-kernel`: `BREWING_INGREDIENTS` gains `glistering_melon_slice`, `glowstone_dust`, and `redstone_dust`, and `POTION_TYPES` gains `speed_ii`, `speed_long`, `healing`, and `healing_ii`. The ingredient and potion sets are derived from kernel data, the new potions drink to `NoEffect` (matching mc-sim), and the widening is non-breaking.
