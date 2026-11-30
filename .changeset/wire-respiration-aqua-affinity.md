---
"@nerima-games/mx-gameplay": minor
---

Wire the previously unused Respiration and Aqua Affinity enchantment effects into their effect calculations.

`advancePlayerSwimming` accepts an optional `respiration` enchantment source (defaults to none). While fully submerged, oxygen now drains at the per-tick consumption chance `1 / (level + 1)` instead of the full rate; while surfacing, oxygen recovers up to an extended ceiling of `15 + 15 * level` seconds.

`miningSpeedWithEnchantments` accepts an optional `underwater` flag (defaults to `false`), forwarded through `effectiveMiningSpeed`, `miningSpeedForBlock`, and `advanceMiningProgress`. When `underwater` is set and the source has no Aqua Affinity, the speed is divided by 5.

Both changes are additive: the new inputs are optional and default to the previous behavior. A new parity test pins the reference implementation's 24 enchantment ids against the exported `ENCHANTMENT_IDS` and `ENCHANTMENT_REGISTRY`.
