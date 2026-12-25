---
'@nerima-games/mx-gameplay': minor
---

Keep doors and beds whole, and stop solid blocks from being placed into mobs.

- A bed takes two cells, the foot in the targeted cell and the head beyond it. It needs targeting, like a door. `PlaceBed` is the new block state rule.
- Breaking either half of a door or bed removes both and drops one item. A bed saved as one cell still breaks alone.
- A solid block that would overlap a mob is refused with `InsideEntity`. Doors and beds are checked in both cells. `PlaceRequest.alsoFills` names the second one.
- `decideAutopilot` places blocks clear of the mobs it sees.
- `targetedRightClickRoute` looks past cells outside the world instead of returning `OutOfWorld`, so blocks on the top layer can be used from above.
