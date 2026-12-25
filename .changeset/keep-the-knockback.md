---
'@nerima-games/mx-gameplay': minor
---

Move a mob that is hit, and keep it where the hit pushed it.

- The entity simulation applies melee and bow knockback to the mob's own movement, so the next step no longer takes the mob back. A push stops at a solid block.
- `requestMobKnockback` queues a push for a hit that the host resolves itself, such as its own arrows.
- Breaking for hosts: `drainBowKnockbacks`, `drainMeleeKnockbacks`, `BowKnockback` and `MeleeKnockback` are removed. Delete the code that drained them and moved the mob.
