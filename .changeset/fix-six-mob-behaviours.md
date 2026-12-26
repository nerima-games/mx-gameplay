---
'@nerima-games/mx-gameplay': minor
---

Fix six mob behaviours: farm animals and bees are no longer despawned for being far from the player, spiders leave the player alone in bright places until hit and climb walls, endermen teleport out of water, daylight and a close stare, zombified piglins anger together, a closed shulker shell absorbs arrows and melee, and water slows walkers instead of blocking them.

- The stage counts only animals within 128 blocks of the player, in the same dimension, against the passive cap. `planSpawnAttemptsOnRoster` takes an optional `PassiveCensusArea` for this.
- New exports: `PERSISTENT_MOB_KINDS`, `ENDERMAN_STARE_TELEPORT_DISTANCE_BLOCKS`.
- `EndermanSenses` gains an optional `staredAtClose`, the teleport reason gains `'stared'`, and `MobFrameSenses.undeadDaylight` entries gain an optional `bright`.

A mob standing in an unloaded chunk no longer moves or takes path searches.

Hostile walkers with nobody in follow range now wander like farm animals instead of standing where they spawned. Flying and water mobs are unchanged.

Endermen stay where they stand until angered. In daylight they now teleport on about 4% of ticks, as in Java, instead of on every tick. Spiders judge the light at their own eye height and no longer climb into cactus.
