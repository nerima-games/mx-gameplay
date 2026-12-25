---
'@nerima-games/mx-gameplay': minor
---

Reach 4.5 blocks in survival instead of 5.

- `DEFAULT_BLOCK_REACH` is 4.5. Every targeting helper uses it when no distance is given.
- `CREATIVE_BLOCK_REACH` is new and is 5. A host has to pass it for creative players, who would otherwise reach only 4.5 blocks.
- `requestTargetedCropPlanting` accepts the distance as its last argument, typed as the new `BlockReach`.
- The autopilot places blocks only on floors it can reach, and pours water only into cells it can reach.
