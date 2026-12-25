---
'@nerima-games/mx-gameplay': minor
---

Fix six mob behaviours: farm animals and bees are no longer despawned for being far from the player, spiders leave the player alone in bright places until hit and climb walls, endermen teleport out of water, daylight and a close stare, zombified piglins anger together, a closed shulker shell absorbs arrows and melee, and water slows walkers instead of blocking them.

- New exports: `PERSISTENT_MOB_KINDS`, `ENDERMAN_STARE_TELEPORT_DISTANCE_BLOCKS`.
- `EndermanSenses` gains an optional `staredAtClose`, the teleport reason gains `'stared'`, and `MobFrameSenses.undeadDaylight` entries gain an optional `bright`.
