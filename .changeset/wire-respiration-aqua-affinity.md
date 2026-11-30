---
"@nerima-games/mx-gameplay": minor
---

Wire the previously unused Respiration and Aqua Affinity enchantment effects into their effect calculations.

`advancePlayerSwimming` accepts an optional `respiration` enchantment source (defaults to none). While fully submerged, oxygen drains at the full rate; while surfacing, oxygen recovers up to an extended ceiling of `15 + 15 * level` seconds, and never shrinks when that ceiling drops (such as when the helmet is removed).

`advanceMiningProgress` accepts optional `underwater` and `aquaAffinity` inputs (both default to `false`), forwarded through `miningSpeedForBlock`, `effectiveMiningSpeed`, and `miningSpeedWithEnchantments`. When `underwater` is set and Aqua Affinity is absent, the mining speed is divided by 5, including bare-hand and unsuitable-tool mining. The interactions stage now passes the player's eye-in-water reading and the helmet's Aqua Affinity.

Both changes are additive: the new inputs are optional and default to the previous behavior. A new parity test pins the reference implementation's 24 enchantment ids against the exported `ENCHANTMENT_IDS` and `ENCHANTMENT_REGISTRY`.
